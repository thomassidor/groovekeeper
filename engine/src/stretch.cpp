#include "stretch.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <memory>
#include <mutex>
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

void stretch (const StretchStream& job)
{
    using Stretcher = RubberBand::RubberBandStretcher;

    const auto channels = job.channels;
    const auto inFrames = job.inFrames;

    if (channels == 0 || inFrames == 0 || job.outFrames == 0 || ! job.read || ! job.write)
        throw std::runtime_error ("There is nothing to stretch.");

    const auto ratio = static_cast<double> (job.outFrames) / static_cast<double> (inFrames);

    // Offline: the whole input is known before any output is asked for, so the library can keep to the lengths it
    // is given and needs no padding at the start.
    // Channels together: the stereo picture is kept, at a small cost to each channel alone.
    // The finer engine is the better sounding of its two, and is used for one even rate. With fixed places in
    // between, it changes speed when it has read past a place, not when it plays it: measured here, bursts landed
    // more than 100 ms from where they were told to. The faster engine plans the whole stretch from the fixed places
    // before it starts, and keeps them. So that one is used when there are any.
    const auto engine = job.keyFrames.empty() ? Stretcher::OptionEngineFiner : Stretcher::OptionEngineFaster;
    // Made one at a time: the library settles some things of its own the first time one is made, and several
    // threads may come here together.
    static std::mutex making;
    std::unique_ptr<Stretcher> made;
    {
        const std::lock_guard<std::mutex> lock (making);
        made = std::make_unique<Stretcher> (static_cast<std::size_t> (std::lround (job.sampleRate)), channels,
                                            Stretcher::OptionProcessOffline | engine | Stretcher::OptionChannelsTogether,
                                            ratio, std::pow (2.0, job.pitchSemitones / 12.0));
    }
    auto& stretcher = *made;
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

    const std::size_t block = 16384;
    std::vector<std::vector<float>> piece (channels, std::vector<float> (block));
    std::vector<float*> into (channels);
    std::vector<const float*> from (channels);

    for (std::size_t c = 0; c < channels; ++c)
    {
        into[c] = piece[c].data();
        from[c] = piece[c].data();
    }

    const auto fetch = [&] (std::size_t at, std::size_t count)
    {
        if (! job.read (at, count, into.data()))
            throw std::runtime_error ("The audio to stretch could not be read.");
    };

    // Once through, for the library to look at
    for (std::size_t at = 0; at < inFrames; at += block)
    {
        const auto count = std::min (block, inFrames - at);
        fetch (at, count);
        stretcher.study (from.data(), count, at + count >= inFrames);
    }

    std::vector<std::vector<float>> got (channels, std::vector<float> (block));
    std::vector<float*> gotInto (channels);
    std::vector<const float*> gotFrom (channels);

    for (std::size_t c = 0; c < channels; ++c)
    {
        gotInto[c] = got[c].data();
        gotFrom[c] = got[c].data();
    }

    std::size_t written = 0;

    // The library comes within a few frames of the length it was asked for. The clip is exactly as long as it says:
    // what is over is dropped, what is missing is silence.
    const auto hand = [&] (std::size_t count)
    {
        count = std::min (count, job.outFrames - written);

        if (count > 0 && ! job.write (gotFrom.data(), count))
            throw std::runtime_error ("The stretched audio could not be written.");

        written += count;
    };

    const auto take = [&]
    {
        for (;;)
        {
            const auto ready = stretcher.available();

            if (ready <= 0)
                return;

            const auto count = stretcher.retrieve (gotInto.data(), std::min (block, static_cast<std::size_t> (ready)));

            if (count == 0)
                return;

            hand (count);
        }
    };

    // And once more, to stretch it
    for (std::size_t at = 0; at < inFrames; at += block)
    {
        const auto count = std::min (block, inFrames - at);
        fetch (at, count);
        stretcher.process (from.data(), count, at + count >= inFrames);
        take();
    }

    take();

    for (auto& channel : got)
        std::fill (channel.begin(), channel.end(), 0.0f);

    while (written < job.outFrames)
        hand (std::min (block, job.outFrames - written));
}

std::vector<std::vector<float>> stretch (const StretchJob& job)
{
    const auto channels = job.input.size();
    const auto inFrames = channels > 0 ? job.input.front().size() : 0;

    for (const auto& channel : job.input)
        if (channel.size() != inFrames)
            throw std::runtime_error ("The channels are not as long as each other.");

    std::vector<std::vector<float>> out (channels);

    for (auto& channel : out)
        channel.reserve (job.outFrames);

    StretchStream stream;
    stream.sampleRate = job.sampleRate;
    stream.channels = channels;
    stream.inFrames = inFrames;
    stream.outFrames = job.outFrames;
    stream.keyFrames = job.keyFrames;
    stream.pitchSemitones = job.pitchSemitones;
    stream.read = [&] (std::size_t from, std::size_t count, float* const* into)
    {
        for (std::size_t c = 0; c < channels; ++c)
            std::copy_n (job.input[c].data() + from, count, into[c]);

        return true;
    };
    stream.write = [&] (const float* const* from, std::size_t count)
    {
        for (std::size_t c = 0; c < channels; ++c)
            out[c].insert (out[c].end(), from[c], from[c] + count);

        return true;
    };

    stretch (stream);
    return out;
}

} // namespace gk
