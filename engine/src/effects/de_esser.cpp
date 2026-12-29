#include "de_esser.h"

#include <algorithm>
#include <cmath>

namespace gk
{

void DeEsser::set (const Parameters& p)
{
    frequencyHz = p.number ("frequencyHz");
    thresholdDb = p.number ("thresholdDb");
    maxReductionDb = p.number ("maxReductionDb");
    work();
}

void DeEsser::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    prepared = std::max (0, channels);
    heard.assign (static_cast<std::size_t> (prepared), {});
    kept.assign (static_cast<std::size_t> (prepared), {});
    power.assign (static_cast<std::size_t> (prepared), 0.0);
    work();
    reset();
}

void DeEsser::work()
{
    if (rate > 0)
    {
        const double pi = 3.14159265358979323846;
        listen.set (rate, frequencyHz);
        const auto turn = 2.0 * pi * std::min (frequencyHz, 0.49 * rate) / rate;
        cosine = std::cos (turn);
        alpha = std::sin (turn) / 2.0 * std::sqrt (2.0);   // a shelf as steep as it gets without a bump
    }

    powerKeep = dynamics::keepFor (loudnessMs, rate);
    attackKeep = dynamics::keepFor (attackMs, rate);
    releaseKeep = dynamics::keepFor (releaseMs, rate);
}

void DeEsser::reset()
{
    std::fill (heard.begin(), heard.end(), dynamics::HighPass::Kept());
    std::fill (kept.begin(), kept.end(), dynamics::HighPass::Kept());
    std::fill (power.begin(), power.end(), 0.0);
    held = smoothed = 0;
}

// Robert Bristow-Johnson's cookbook high shelf, turned down by `reductionDb`
DeEsser::Shelf DeEsser::shelfFor (double reductionDb) const
{
    if (reductionDb <= 0)
        return {};

    const auto a = std::pow (10.0, -reductionDb / 40.0), root = 2.0 * std::sqrt (a) * alpha;
    const auto a0 = (a + 1.0) - (a - 1.0) * cosine + root;
    return { a * ((a + 1.0) + (a - 1.0) * cosine + root) / a0,
             -2.0 * a * ((a - 1.0) + (a + 1.0) * cosine) / a0,
             a * ((a + 1.0) + (a - 1.0) * cosine - root) / a0,
             2.0 * ((a - 1.0) - (a + 1.0) * cosine) / a0,
             ((a + 1.0) - (a - 1.0) * cosine - root) / a0 };
}

double DeEsser::heardDb (double hz) const
{
    return rate > 0 ? dynamics::toDb (listen.gainAt (hz, rate)) : 0.0;
}

double DeEsser::shelfDb (double hz, double reductionDb) const
{
    if (rate <= 0)
        return 0.0;

    const auto f = shelfFor (reductionDb);
    dynamics::HighPass same;
    same.b0 = f.b0; same.b1 = f.b1; same.b2 = f.b2; same.a1 = f.a1; same.a2 = f.a2;
    return dynamics::toDb (same.gainAt (hz, rate));
}

void DeEsser::process (float* const* channels, int count, int frames)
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

        // Something that is no number counts as silence: it is not passed on, and does not get into what is kept
        for (int channel = 0; channel < used; ++channel)
        {
            const auto c = static_cast<std::size_t> (channel);
            const auto top = listen.pass (numbers ? channels[channel][i] : 0.0, heard[c]);
            power[c] = powerKeep * power[c] + (1.0 - powerKeep) * top * top;
            loudest = std::max (loudest, power[c]);
        }

        // A tone of amplitude 1 has a mean square of one half, and is at 0 dB
        const auto wanted = std::clamp (dynamics::toDb (std::sqrt (2.0 * loudest)) - thresholdDb, 0.0, maxReductionDb);
        held = std::max (wanted, releaseKeep * held + (1.0 - releaseKeep) * wanted);
        smoothed = attackKeep * smoothed + (1.0 - attackKeep) * held;

        // So close to nothing that it is nothing: from here on the sound passes as it is, to the last bit
        if (smoothed < 1.0e-9)
            smoothed = 0;

        const auto f = shelfFor (smoothed);

        for (int channel = 0; channel < used; ++channel)
        {
            auto& k = kept[static_cast<std::size_t> (channel)];
            const double x = numbers ? channels[channel][i] : 0.0;
            const auto y = f.b0 * x + k.one;
            k.one = f.b1 * x - f.a1 * y + k.two;
            k.two = f.b2 * x - f.a2 * y;
            channels[channel][i] = static_cast<float> (y);
        }
    }

    dynamics::flush (held);
    dynamics::flush (smoothed);

    for (auto& one : power)
        dynamics::flush (one);

    for (auto* list : { &heard, &kept })
        for (auto& one : *list)
        {
            dynamics::flush (one.one);
            dynamics::flush (one.two);
        }
}

} // namespace gk
