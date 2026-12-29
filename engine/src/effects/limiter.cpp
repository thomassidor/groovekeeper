#include "limiter.h"

#include "dynamics.h"

#include <algorithm>
#include <cmath>

namespace gk
{

namespace
{
    // The height of the sound around one point at four times the rate, from that point and its two neighbours:
    // where the point is higher than both, the top of the parabola through the three.
    double heightAt (double before, double here, double after)
    {
        const auto a = std::abs (before), b = std::abs (here), c = std::abs (after);

        if (b < a || b < c)
            return b;

        const auto bend = a - 2.0 * b + c;
        return bend < -1.0e-12 ? b - 0.125 * (a - c) * (a - c) / bend : b;
    }
}

void Limiter::Lowest::size (int length)
{
    window = std::max (1, length);
    values.assign (static_cast<std::size_t> (window) + 1, 1.0);
    places.assign (values.size(), 0);
    clear();
}

void Limiter::Lowest::clear()
{
    first = count = 0;
    now = 0;
}

double Limiter::Lowest::push (double value)
{
    const auto size = values.size();

    // Whatever is waiting and is not lower than the new one can never be the lowest again
    while (count > 0 && values[(first + count - 1) % size] >= value)
        --count;

    const auto at = (first + count) % size;
    values[at] = value;
    places[at] = now;
    ++count;

    if (places[first] <= now - window)
    {
        first = (first + 1) % size;
        --count;
    }

    ++now;
    return values[first];
}

void Limiter::set (const Parameters& p)
{
    gainDb = p.number ("gainDb");
    ceilingDb = p.number ("ceilingDb");
    releaseMs = p.number ("releaseMs");
    work();
}

void Limiter::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    window = rate > 0 ? std::max (1, static_cast<int> (std::lround (lookaheadMs / 1000.0 * rate))) : 0;
    all.resize (static_cast<std::size_t> (std::max (0, channels)));

    for (auto& channel : all)
        channel.late.assign (static_cast<std::size_t> (std::max (1, latencyFrames())), 0.0f);

    lowest.size (window);
    slope.assign (static_cast<std::size_t> (std::max (1, window)), 1.0);
    work();
    reset();
}

void Limiter::work()
{
    gain = dynamics::fromDb (gainDb);
    ceiling = dynamics::fromDb (ceilingDb);
    keep = rate > 0 ? dynamics::keepFor (releaseMs, rate) : 0.0;
}

void Limiter::reset()
{
    for (auto& channel : all)
    {
        channel.oversampler.reset();
        channel.seen.fill (0.0);
        std::fill (channel.late.begin(), channel.late.end(), 0.0f);
    }

    next = 0;
    lowest.clear();
    let = 1;
    std::fill (slope.begin(), slope.end(), 1.0);
    slopeNext = 0;
    sum = static_cast<double> (slope.size());
    below = 0;
}

void Limiter::process (float* const* channels, int count, int frames)
{
    const auto used = std::min (count, static_cast<int> (all.size()));

    if (used <= 0 || frames <= 0 || rate <= 0 || window <= 0)
        return;

    const auto held = all.front().late.size();

    for (int i = 0; i < frames; ++i)
    {
        // 1. How high the sound is around the sample whose surroundings are now all known
        double peak = 0;

        for (int index = 0; index < used; ++index)
        {
            auto& c = all[static_cast<std::size_t> (index)];
            // Something that is no number counts as silence
            const auto sample = channels[index][i];
            const auto loud = std::isfinite (sample) ? static_cast<double> (sample) * gain : 0.0;
            const auto kept = static_cast<float> (loud);
            channels[index][i] = kept;

            std::copy (c.seen.begin() + 4, c.seen.end(), c.seen.begin());
            c.oversampler.up (static_cast<double> (kept), c.seen.data() + 8);

            for (std::size_t at = 4; at <= 10; ++at)
                peak = std::max (peak, heightAt (c.seen[at - 1], c.seen[at], c.seen[at + 1]));
        }

        // 2 and 3
        const auto wanted = lowest.push (gainFor (peak));
        auto risen = let + (1.0 - let) * (1.0 - keep);

        if (risen > 1.0 - 1.0e-9)
            risen = 1.0;

        let = std::min (wanted, risen);

        // 4
        const auto leaving = slope[slopeNext];
        slope[slopeNext] = let;
        slopeNext = slopeNext + 1 == slope.size() ? 0 : slopeNext + 1;
        below += (let < 1.0 ? 1 : 0) - (leaving < 1.0 ? 1 : 0);
        sum += let - leaving;

        if (below == 0)
            sum = static_cast<double> (slope.size());   // exactly, whatever the adding up has left over

        const auto now = below == 0 ? 1.0 : std::min (1.0, sum / static_cast<double> (slope.size()));

        for (int index = 0; index < used; ++index)
        {
            auto& late = all[static_cast<std::size_t> (index)].late;
            const auto out = late[next];
            late[next] = channels[index][i];
            channels[index][i] = static_cast<float> (static_cast<double> (out) * now);
        }

        next = next + 1 == held ? 0 : next + 1;
    }
}

} // namespace gk
