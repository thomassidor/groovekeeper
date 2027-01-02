#include "sweep.h"

#include <algorithm>
#include <cmath>

namespace gk
{

void Sweep::set (const Parameters& p)
{
    amount = std::clamp (p.number ("amount"), 0.0, 1.0);
    lowHz = p.number ("lowHz");
}

void Sweep::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    sides = std::clamp (channels, 0, 2);
    reset();
}

void Sweep::reset()
{
    first = true;
    lastNow = -1;
    a[0] = a[1] = b[0] = b[1] = 0;
}

void Sweep::process (float* const* channels, int count, int frames)
{
    const auto used = static_cast<std::size_t> (std::min (std::max (0, count), sides));

    if (used == 0 || rate <= 0)
        return;

    const double pi = 3.14159265358979323846;
    const auto open = std::min (20000.0, 0.45 * rate);
    const auto closed = std::min (lowHz, open);
    // A small rise just under where the filter is
    const double k = 1.0;
    const auto follow = 1.0 - std::exp (-1.0 / (followMs / 1000.0 * rate));

    for (int i = 0; i < frames; ++i)
    {
        if (first)
        {
            now = amount;
            first = false;
        }
        else
        {
            now += (amount - now) * follow;

            // All the way open it is out of the way, and not nearly so for ever
            if (amount <= 0.0 && now < 1.0e-4)
                now = 0.0;
        }

        if (now != lastNow)
        {
            lastNow = now;
            const auto hz = open * std::pow (closed / open, now);
            g = std::tan (pi * hz / rate);
            d = 1.0 / (1.0 + g * (g + k));
        }

        for (std::size_t c = 0; c < used; ++c)
        {
            auto in = static_cast<double> (channels[c][i]);

            if (! std::isfinite (in))
            {
                in = 0.0;
                channels[c][i] = 0.0f;
            }

            // A filter that stays steady while it moves (Zavalishin, "The Art of VA Filter Design", the
            // state-variable filter by trapezoidal integration). It runs while it is open too, so that it is
            // ready where it begins to close: what comes out then is the sound itself, untouched.
            const auto v1 = (a[c] + g * (in - b[c])) * d;
            const auto v2 = b[c] + g * v1;
            a[c] = 2.0 * v1 - a[c];
            b[c] = 2.0 * v2 - b[c];

            // The first little of the way it comes in beside the sound, so that it is not there at a stroke
            if (now > 0.0)
                channels[c][i] = static_cast<float> (in + std::min (1.0, now / 0.02) * (v2 - in));
        }
    }
}

} // namespace gk
