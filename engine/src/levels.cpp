#include "levels.h"

#include "loudness.h"

#include <algorithm>
#include <cmath>
#include <vector>

namespace gk
{

namespace
{
    const double pi = 3.14159265358979323846;

    // How many taps each of the in-between places is worked out from. The standard's own filter has 12; twice that
    // reads a tone near the top of the band closer.
    const int tapsEach = 24;

    // How much denser the sound is made: the standard's four times up to 48 kHz, less where the rate itself is
    // already that dense.
    int densityFor (double rate)
    {
        return rate < 70000.0 ? 4 : rate < 140000.0 ? 2 : 1;
    }

    double bessel0 (double x)
    {
        double sum = 1, term = 1;

        for (int k = 1; k < 40; ++k)
        {
            term *= (x / (2.0 * k)) * (x / (2.0 * k));
            sum += term;
        }

        return sum;
    }

    // A low-pass at half the old rate, cut into `density` sets of taps: set p gives the sound p/density of a sample
    // on. Each set adds up to 1, so a steady level stays what it is.
    std::vector<std::vector<double>> interpolator (int density)
    {
        const auto length = tapsEach * density;
        // On a whole tap, so that the sets stand at 0, 1/density, 2/density... of a sample: the first is the
        // sample itself, and at four times the third is the place halfway between two samples
        const auto centre = static_cast<double> (length / 2);
        const double beta = 8.0;
        std::vector<std::vector<double>> sets (static_cast<std::size_t> (density), std::vector<double> (static_cast<std::size_t> (tapsEach)));

        for (int i = 0; i < length; ++i)
        {
            const auto t = (i - centre) / density;
            const auto sinc = std::abs (t) < 1.0e-12 ? 1.0 : std::sin (pi * t) / (pi * t);
            const auto r = (i - centre) / (centre + 1.0);
            const auto window = bessel0 (beta * std::sqrt (std::max (0.0, 1.0 - r * r))) / bessel0 (beta);
            sets[static_cast<std::size_t> (i % density)][static_cast<std::size_t> (i / density)] = sinc * window;
        }

        for (auto& set : sets)
        {
            double sum = 0;

            for (const auto tap : set)
                sum += tap;

            for (auto& tap : set)
                tap /= sum;
        }

        return sets;
    }

    std::optional<double> db (double level)
    {
        return level > 1.0e-10 ? std::optional<double> (20.0 * std::log10 (level)) : std::nullopt;
    }
}

struct PeakMeter::Impl
{
    struct Channel
    {
        std::vector<double> last;   // the newest samples, as a ring
        int at = 0;
        double sum = 0;
        int atFull = 0;             // how many samples in a row stand at full scale
        double flat = 0;            // the value they stand at
    };

    std::vector<std::vector<double>> sets;
    std::vector<Channel> channels;
    double samplePeak = 0, truePeak = 0, squares = 0;
    long long samples = 0, frames = 0, clipped = 0;
};

PeakMeter::PeakMeter (int channels, double sampleRate) : impl (std::make_unique<Impl>())
{
    impl->sets = interpolator (densityFor (sampleRate > 0 ? sampleRate : 48000.0));
    impl->channels.resize (static_cast<std::size_t> (std::max (0, channels)));

    for (auto& channel : impl->channels)
        channel.last.assign (static_cast<std::size_t> (tapsEach), 0.0);
}

PeakMeter::~PeakMeter() = default;

void PeakMeter::add (const float* const* channels, int frames)
{
    auto& s = *impl;

    for (std::size_t c = 0; c < s.channels.size(); ++c)
    {
        auto& channel = s.channels[c];

        for (int f = 0; f < frames; ++f)
        {
            const auto x = static_cast<double> (channels[c][f]);
            const auto size = std::abs (x);
            s.samplePeak = std::max (s.samplePeak, size);
            s.squares += x * x;
            channel.sum += x;

            // Three or more in a row at full scale and all the same is a flat top. The top of a wave that just
            // reaches full scale is not: its samples differ.
            if (size >= 0.9999 && (channel.atFull == 0 || std::abs (x - channel.flat) < 1.0e-5))
            {
                channel.flat = x;

                if (++channel.atFull == 3)
                    s.clipped += 3;
                else if (channel.atFull > 3)
                    ++s.clipped;
            }
            else
            {
                channel.atFull = size >= 0.9999 ? 1 : 0;
                channel.flat = x;
            }

            channel.last[static_cast<std::size_t> (channel.at)] = x;
            channel.at = (channel.at + 1) % tapsEach;

            if (s.sets.size() > 1)
                for (const auto& set : s.sets)
                {
                    double y = 0;

                    // The newest sample goes with the first tap
                    for (int k = 0; k < tapsEach; ++k)
                        y += set[static_cast<std::size_t> (k)] * channel.last[static_cast<std::size_t> ((channel.at - 1 - k + 2 * tapsEach) % tapsEach)];

                    s.truePeak = std::max (s.truePeak, std::abs (y));
                }
        }
    }

    s.samples += static_cast<long long> (frames) * static_cast<long long> (s.channels.size());
    s.frames += frames;
}

double PeakMeter::samplePeak() const
{
    return impl->samplePeak;
}

double PeakMeter::truePeak() const
{
    return std::max (impl->samplePeak, impl->truePeak);
}

double PeakMeter::meanSquare() const
{
    return impl->samples > 0 ? impl->squares / static_cast<double> (impl->samples) : 0.0;
}

double PeakMeter::offset() const
{
    double most = 0;

    if (impl->frames > 0)
        for (const auto& channel : impl->channels)
            if (const auto mean = channel.sum / static_cast<double> (impl->frames); std::abs (mean) > std::abs (most))
                most = mean;

    return most;
}

long long PeakMeter::clippedSamples() const
{
    return impl->clipped;
}

Levels levelsOf (const float* interleaved, long long frames, int channels, double sampleRate)
{
    Levels levels;

    if (interleaved == nullptr || frames <= 0 || channels < 1 || channels > 2 || ! (sampleRate > 0))
        return levels;

    WeightedPower power (channels, sampleRate);
    PeakMeter peaks (channels, sampleRate);
    std::vector<float> left (4096), right (4096);
    const float* both[2] = { left.data(), right.data() };

    for (long long done = 0; done < frames;)
    {
        const auto now = static_cast<int> (std::min<long long> (4096, frames - done));

        for (int f = 0; f < now; ++f)
        {
            left[static_cast<std::size_t> (f)] = interleaved[(done + f) * channels];

            if (channels == 2)
                right[static_cast<std::size_t> (f)] = interleaved[(done + f) * channels + 1];
        }

        power.add (both, now);
        peaks.add (both, now);
        done += now;
    }

    levels.integratedLufs = loudnessOf (power.tenths());
    levels.rangeLu = loudnessRange (power.tenths());
    levels.momentaryMaxLufs = loudestWindow (power.hundredths(), 0.4);
    levels.shortTermMaxLufs = loudestWindow (power.hundredths(), 3.0);
    levels.samplePeakDb = db (peaks.samplePeak());
    levels.truePeakDb = db (peaks.truePeak());
    levels.rmsDb = db (std::sqrt (peaks.meanSquare()));

    if (levels.samplePeakDb && levels.rmsDb)
        levels.crestDb = *levels.samplePeakDb - *levels.rmsDb;

    if (levels.truePeakDb && levels.integratedLufs)
        levels.peakToLoudnessDb = *levels.truePeakDb - *levels.integratedLufs;

    return levels;
}

} // namespace gk
