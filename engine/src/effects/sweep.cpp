#include "sweep.h"

#include <algorithm>
#include <cmath>

namespace gk
{

void Sweep::set (const Parameters& p)
{
    closes = p.choice ("direction") != "open";
    beats = p.number ("beats");
    lowHz = p.number ("lowHz");
}

void Sweep::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    sides = std::clamp (channels, 0, 2);
    waitFrames = std::max<long long> (1, std::llround (0.002 * rate));
    reset();
}

void Sweep::reset()
{
    since = -1;
    // What comes first after a reset is a beginning: the song was started, or moved to another place
    quiet = waitFrames;
    a[0] = a[1] = b[0] = b[1] = 0;
}

void Sweep::tempo (double now)
{
    if (now > 0)
        bpm = now;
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

    for (int i = 0; i < frames; ++i)
    {
        bool sounding = false;

        for (std::size_t c = 0; c < used; ++c)
        {
            if (! std::isfinite (channels[c][i]))
                channels[c][i] = 0.0f;

            sounding = sounding || std::abs (channels[c][i]) > silence;
        }

        if (sounding && quiet >= waitFrames)
        {
            // A sound begins: the sweep starts over
            since = 0;
            sweepFrames = std::max<long long> (1, std::llround (beats * 60.0 / bpm * rate));
        }

        quiet = sounding ? 0 : quiet + 1;

        // How far the sweep is, from 0 to 1, and how far closed the filter is with that
        const auto gone = since < 0 ? 0.0 : std::min (1.0, static_cast<double> (since) / static_cast<double> (sweepFrames));
        const auto shut = closes ? gone : 1.0 - gone;
        const auto hz = open * std::pow (closed / open, shut);
        const auto g = std::tan (pi * hz / rate);
        const auto d = 1.0 / (1.0 + g * (g + k));

        for (std::size_t c = 0; c < used; ++c)
        {
            // A filter that stays steady while it moves (Zavalishin, "The Art of VA Filter Design", the
            // state-variable filter by trapezoidal integration)
            const auto v1 = (a[c] + g * (static_cast<double> (channels[c][i]) - b[c])) * d;
            const auto v2 = b[c] + g * v1;
            a[c] = 2.0 * v1 - a[c];
            b[c] = 2.0 * v2 - b[c];
            channels[c][i] = static_cast<float> (v2);
        }

        if (since >= 0)
            ++since;
    }
}

} // namespace gk
