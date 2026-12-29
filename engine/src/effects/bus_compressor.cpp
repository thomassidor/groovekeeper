#include "bus_compressor.h"

#include <algorithm>
#include <cmath>

namespace gk
{

void BusCompressor::set (const Parameters& p)
{
    thresholdDb = p.number ("thresholdDb");
    ratio = p.number ("ratio");
    attackMs = p.number ("attackMs");
    releaseMs = p.number ("releaseMs");
    reactsAboveHz = p.number ("reactsAboveHz");
    makeupGainDb = p.number ("makeupGainDb");
    mixPercent = p.number ("mixPercent");
    work();
}

void BusCompressor::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    prepared = std::max (0, channels);
    kept.assign (static_cast<std::size_t> (prepared), {});
    power.assign (static_cast<std::size_t> (prepared), 0.0);
    work();
    reset();
}

void BusCompressor::work()
{
    if (rate > 0)
        listen.set (rate, reactsAboveHz);

    powerKeep = dynamics::keepFor (loudnessMs, rate);
    attackKeep = dynamics::keepFor (attackMs, rate);
    releaseKeep = dynamics::keepFor (releaseMs, rate);
    makeup = dynamics::fromDb (makeupGainDb);
    wet = mixPercent / 100.0;
    dry = 1.0 - wet;
}

void BusCompressor::reset()
{
    std::fill (kept.begin(), kept.end(), dynamics::HighPass::Kept());
    std::fill (power.begin(), power.end(), 0.0);
    held = smoothed = 0;
}

double BusCompressor::reductionDb (double levelDb) const
{
    const auto over = levelDb - thresholdDb;
    const auto slope = 1.0 / ratio - 1.0;

    if (2.0 * over <= -kneeDb)
        return 0.0;

    if (2.0 * over >= kneeDb)
        return slope * over;

    return slope * (over + kneeDb / 2.0) * (over + kneeDb / 2.0) / (2.0 * kneeDb);
}

double BusCompressor::heardDb (double hz) const
{
    return rate > 0 ? dynamics::toDb (listen.gainAt (hz, rate)) : 0.0;
}

void BusCompressor::process (float* const* channels, int count, int frames)
{
    const auto used = std::min (count, prepared);

    if (used <= 0 || frames <= 0 || rate <= 0)
        return;

    for (int i = 0; i < frames; ++i)
    {
        double loudest = 0;
        bool numbers = true;

        for (int channel = 0; channel < used; ++channel)
            numbers = numbers && std::isfinite (channels[channel][i]);

        for (int channel = 0; channel < used; ++channel)
        {
            const auto c = static_cast<std::size_t> (channel);
            // Something that is no number counts as silence in what is measured
            const auto heard = listen.pass (numbers ? channels[channel][i] : 0.0, kept[c]);
            power[c] = powerKeep * power[c] + (1.0 - powerKeep) * heard * heard;
            loudest = std::max (loudest, power[c]);
        }

        // A tone of amplitude 1 has a mean square of one half, and is at 0 dB
        const auto wanted = -reductionDb (dynamics::toDb (std::sqrt (2.0 * loudest)));
        held = std::max (wanted, releaseKeep * held + (1.0 - releaseKeep) * wanted);
        smoothed = attackKeep * smoothed + (1.0 - attackKeep) * held;

        if (! numbers)
        {
            for (int channel = 0; channel < used; ++channel)
                channels[channel][i] = 0.0f;

            continue;
        }

        const auto gain = wet * makeup * dynamics::fromDb (-smoothed) + dry;

        for (int channel = 0; channel < used; ++channel)
            channels[channel][i] = static_cast<float> (channels[channel][i] * gain);
    }

    dynamics::flush (held);
    dynamics::flush (smoothed);

    for (auto& one : power)
        dynamics::flush (one);

    for (auto& one : kept)
    {
        dynamics::flush (one.one);
        dynamics::flush (one.two);
    }
}

} // namespace gk
