#include "gate.h"

#include "dynamics.h"

#include <algorithm>
#include <cmath>

namespace gk
{

void Gate::set (const Parameters& p)
{
    thresholdDb = p.number ("thresholdDb");
    ratio = p.number ("ratio");
    rangeDb = p.number ("rangeDb");
    attackMs = p.number ("attackMs");
    holdMs = p.number ("holdMs");
    releaseMs = p.number ("releaseMs");
    work();
}

void Gate::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    prepared = std::max (0, channels);
    work();
    reset();
}

void Gate::work()
{
    attackKeep = dynamics::keepFor (attackMs, rate);
    releaseKeep = dynamics::keepFor (releaseMs, rate);
    holdFrames = std::llround (holdMs * 0.001 * rate);
}

void Gate::reset()
{
    // Closed: as far down as silence puts it
    held = smoothed = -reductionDb (dynamics::toDb (0.0));
    holding = 0;
}

double Gate::reductionDb (double levelDb) const
{
    const auto under = thresholdDb - levelDb;
    return under <= 0 ? 0.0 : -std::min (rangeDb, under * (ratio - 1.0));
}

void Gate::process (float* const* channels, int count, int frames)
{
    const auto used = std::min (count, prepared);

    if (used <= 0 || frames <= 0 || rate <= 0)
        return;

    for (int i = 0; i < frames; ++i)
    {
        double level = 0;
        bool numbers = true;

        for (int channel = 0; channel < used; ++channel)
        {
            const auto size = std::abs (static_cast<double> (channels[channel][i]));
            numbers = numbers && std::isfinite (size);
            level = std::max (level, std::isfinite (size) ? size : 0.0);
        }

        // Something that is no number is not passed on, and does not get into what is kept from sample to sample
        if (! numbers)
        {
            for (int channel = 0; channel < used; ++channel)
                channels[channel][i] = 0.0f;

            continue;
        }

        const auto wanted = -reductionDb (dynamics::toDb (level));

        if (wanted <= held)
        {
            // Louder than what it is open for: open further, and count the hold from here
            held = wanted;
            holding = holdFrames;
        }
        else if (holding > 0)
        {
            --holding;
        }
        else
        {
            held = releaseKeep * held + (1.0 - releaseKeep) * wanted;
        }

        smoothed = attackKeep * smoothed + (1.0 - attackKeep) * held;

        // Fully open, the sound passes as it is, to the last bit
        if (smoothed < 1.0e-9)
            continue;

        const auto gain = dynamics::fromDb (-smoothed);

        for (int channel = 0; channel < used; ++channel)
            channels[channel][i] = static_cast<float> (channels[channel][i] * gain);
    }

    dynamics::flush (held);
    dynamics::flush (smoothed);
}

} // namespace gk
