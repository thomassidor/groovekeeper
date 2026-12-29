#include "stretch.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <stdexcept>

#include <rubberband/RubberBandStretcher.h>

namespace gk
{

std::string stretcherName()
{
    // Rubber Band's version, and how it is called: offline, channels together, its finer ("R3") engine for one even
    // rate and its faster ("R2") engine when there are fixed places. Change the last number when the way it is called
    // changes what comes out.
    return "rubberband-" RUBBERBAND_VERSION "-offline-r3-even-r2-fixed-1";
}

std::vector<std::vector<float>> stretch (const StretchJob& job)
{
    using Stretcher = RubberBand::RubberBandStretcher;

    const auto channels = job.input.size();
    const auto inFrames = channels > 0 ? job.input.front().size() : 0;

    if (channels == 0 || inFrames == 0 || job.outFrames == 0)
        throw std::runtime_error ("There is nothing to stretch.");

    for (const auto& channel : job.input)
        if (channel.size() != inFrames)
            throw std::runtime_error ("The channels are not as long as each other.");

    const auto ratio = static_cast<double> (job.outFrames) / static_cast<double> (inFrames);

    // Offline: the whole input is known before any output is asked for, so the library can keep to the lengths it
    // is given and needs no padding at the start.
    // Channels together: the stereo picture is kept, at a small cost to each channel alone.
    // The finer engine is the better sounding of its two, and is used for one even rate. With fixed places in
    // between, it changes speed when it has read past a place, not when it plays it: measured here, bursts landed
    // more than 100 ms from where they were told to. The faster engine plans the whole stretch from the fixed places
    // before it starts, and keeps them. So that one is used when there are any.
    const auto engine = job.keyFrames.empty() ? Stretcher::OptionEngineFiner : Stretcher::OptionEngineFaster;
    Stretcher stretcher (static_cast<std::size_t> (std::lround (job.sampleRate)), channels,
                         Stretcher::OptionProcessOffline | engine | Stretcher::OptionChannelsTogether,
                         ratio, std::pow (2.0, job.pitchSemitones / 12.0));
    stretcher.setDebugLevel (0);
    stretcher.setExpectedInputDuration (inFrames);

    if (! job.keyFrames.empty())
    {
        std::map<std::size_t, std::size_t> fixed;
        std::size_t lastIn = 0, lastOut = 0;

        for (const auto& [in, out] : job.keyFrames)
        {
            if (in <= lastIn || out <= lastOut || in >= inFrames || out >= job.outFrames)
                throw std::runtime_error ("The fixed places of a stretch are out of order.");

            fixed[in] = out;
            lastIn = in;
            lastOut = out;
        }

        stretcher.setKeyFrameMap (fixed);
    }

    std::vector<const float*> in (channels);
    const std::size_t block = 16384;

    for (std::size_t at = 0; at < inFrames; at += block)
    {
        for (std::size_t c = 0; c < channels; ++c)
            in[c] = job.input[c].data() + at;

        const auto count = std::min (block, inFrames - at);
        stretcher.study (in.data(), count, at + count >= inFrames);
    }

    std::vector<std::vector<float>> out (channels);

    for (auto& channel : out)
        channel.reserve (job.outFrames + block);

    std::vector<std::vector<float>> got (channels, std::vector<float> (block));
    std::vector<float*> into (channels);

    const auto take = [&]
    {
        for (;;)
        {
            const auto ready = stretcher.available();

            if (ready <= 0)
                return;

            for (std::size_t c = 0; c < channels; ++c)
                into[c] = got[c].data();

            const auto count = stretcher.retrieve (into.data(), std::min (block, static_cast<std::size_t> (ready)));

            if (count == 0)
                return;

            for (std::size_t c = 0; c < channels; ++c)
                out[c].insert (out[c].end(), got[c].begin(), got[c].begin() + static_cast<std::ptrdiff_t> (count));
        }
    };

    for (std::size_t at = 0; at < inFrames; at += block)
    {
        for (std::size_t c = 0; c < channels; ++c)
            in[c] = job.input[c].data() + at;

        const auto count = std::min (block, inFrames - at);
        stretcher.process (in.data(), count, at + count >= inFrames);
        take();
    }

    take();

    // The library comes within a few frames of the length it was asked for. The clip is exactly as long as it says.
    for (auto& channel : out)
        channel.resize (job.outFrames, 0.0f);

    return out;
}

} // namespace gk
