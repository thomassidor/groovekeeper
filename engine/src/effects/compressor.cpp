#include "compressor.h"

#include <algorithm>
#include <cmath>

namespace gk
{

namespace
{
    // Below this the level counts as silence. It keeps the logarithm away from zero.
    const double quietest = 1.0e-7;   // -140 dB
}

void Compressor::set (const Parameters& p)
{
    thresholdDb = p.number ("thresholdDb");
    ratio = p.number ("ratio");
    kneeDb = p.number ("kneeDb");
    attackMs = p.number ("attackMs");
    releaseMs = p.number ("releaseMs");
    makeupGainDb = p.number ("makeupGainDb");
    mixPercent = p.number ("mixPercent");
    work();
}

void Compressor::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    prepared = std::max (0, channels);
    work();
    reset();
}

void Compressor::reset()
{
    held = 0;
    smoothed = 0;
}

void Compressor::work()
{
    if (rate > 0)
    {
        attackKeep = std::exp (-1.0 / (attackMs * 0.001 * rate));
        releaseKeep = std::exp (-1.0 / (releaseMs * 0.001 * rate));
    }

    makeup = std::pow (10.0, makeupGainDb / 20.0);
    wet = mixPercent / 100.0;
    dry = 1.0 - wet;
}

double Compressor::reductionDb (double levelDb) const
{
    const auto over = levelDb - thresholdDb;
    const auto slope = 1.0 / ratio - 1.0;   // 0 for a ratio of 1, towards -1 for a high one

    // Below the knee nothing happens, above it the ratio holds, and within it the one bends into the other
    if (2.0 * over <= -kneeDb)
        return 0.0;

    if (2.0 * over >= kneeDb)
        return slope * over;

    return slope * (over + kneeDb / 2.0) * (over + kneeDb / 2.0) / (2.0 * kneeDb);
}

void Compressor::process (float* const* channels, int count, int frames)
{
    processListeningTo (channels, count, channels, count, frames);
}

void Compressor::processListeningTo (float* const* channels, int count, const float* const* heard, int heardCount, int frames)
{
    const auto used = std::min (count, prepared);

    if (used <= 0 || frames <= 0 || rate <= 0)
        return;

    for (int i = 0; i < frames; ++i)
    {
        double level = 0;
        bool numbers = true;

        for (int channel = 0; channel < used; ++channel)
            numbers = numbers && std::isfinite (channels[channel][i]);

        for (int channel = 0; channel < heardCount; ++channel)
        {
            const auto size = std::abs (static_cast<double> (heard[channel][i]));

            // What is no number in the sound it listens to counts as silence there
            if (std::isfinite (size))
                level = std::max (level, size);
        }

        // Something that is no number is not passed on, and does not get into what is kept from sample to sample
        if (! numbers)
        {
            for (int channel = 0; channel < used; ++channel)
                channels[channel][i] = 0.0f;

            continue;
        }

        const auto wanted = -reductionDb (20.0 * std::log10 (std::max (level, quietest)));

        held = std::max (wanted, releaseKeep * held + (1.0 - releaseKeep) * wanted);
        smoothed = attackKeep * smoothed + (1.0 - attackKeep) * held;

        const auto gain = wet * makeup * std::pow (10.0, -smoothed / 20.0) + dry;

        for (int channel = 0; channel < used; ++channel)
            channels[channel][i] = static_cast<float> (channels[channel][i] * gain);
    }

    // Numbers too small to matter slow some processors down a great deal
    if (held < 1.0e-30)
        held = 0;

    if (smoothed < 1.0e-30)
        smoothed = 0;
}

} // namespace gk
