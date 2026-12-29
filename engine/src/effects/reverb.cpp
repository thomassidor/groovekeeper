#include "reverb.h"

#include "dynamics.h"

#include <algorithm>
#include <cmath>

namespace gk
{

namespace
{
    const double pi = 3.14159265358979323846;

    bool isPrime (int n)
    {
        if (n < 2)
            return false;

        for (int d = 2; d * d <= n; ++d)
            if (n % d == 0)
                return false;

        return true;
    }

    // How strongly the all-pass filters before the lines smear, and how long they are at a size of 100 %, in ms.
    // Left and right differ a little, so that the two sides are smeared differently.
    const double smearStrength = 0.6;
    const double smearMs[2][4] = { { 4.77, 3.60, 12.73, 9.31 }, { 5.10, 3.37, 11.90, 9.97 } };

    // Which lines are read with which sign for the left and for the right. The two rows have nothing in common
    // (as many places agree as differ), and neither has anything in common with the row the sound goes in by.
    const int leftSign[Reverb::lines]  = { 1, 1, -1, -1, 1, 1, -1, -1, 1, 1, -1, -1, 1, 1, -1, -1 };
    const int rightSign[Reverb::lines] = { 1, -1, -1, 1, 1, -1, -1, 1, 1, -1, -1, 1, 1, -1, -1, 1 };

    // Sets how loud the room is: see the header
    const double level = 0.149;
}

void Reverb::set (const Parameters& p)
{
    preDelayMs = p.number ("preDelayMs");
    decaySeconds = p.number ("decaySeconds");
    sizePercent = p.number ("sizePercent");
    dampingFrequencyHz = p.number ("dampingFrequencyHz");
    dampingPercent = p.number ("dampingPercent");
    mixPercent = p.number ("mixPercent");
    work();
}

void Reverb::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    channelsIn = channels;
    const auto most = [this] (double ms) { return static_cast<std::size_t> (std::ceil (ms / 1000.0 * std::max (0.0, rate))) + 64; };

    for (auto& one : all)
        one.line.size (most (longestMs) + 512);   // room for the way to the next prime

    for (auto& side : smears)
        for (auto& smear : side)
            smear.line.size (most (13.0));

    for (auto& wait : waits)
        wait.size (most (250.0));

    sized = false;
    work();
    reset();
}

std::array<int, Reverb::lines> Reverb::lengths() const
{
    std::array<int, lines> found {};

    for (int i = 0; i < lines; ++i)
        found[static_cast<std::size_t> (i)] = all[static_cast<std::size_t> (i)].length;

    return found;
}

void Reverb::work()
{
    wet = mixPercent / 100.0;
    dry = 1.0 - wet;

    if (rate <= 0)
        return;

    const auto scale = 0.25 + 0.75 * sizePercent / 100.0;

    // The lines' lengths: spread evenly by ratio from the shortest to the longest, each the nearest prime that no
    // line before it has
    if (! sized || sizedFor != sizePercent)
    {
        int last = 1;

        for (int i = 0; i < lines; ++i)
        {
            const auto ms = shortestMs * std::pow (longestMs / shortestMs, static_cast<double> (i) / (lines - 1)) * scale;
            auto length = std::max (last + 1, static_cast<int> (std::lround (ms / 1000.0 * rate)));

            while (! isPrime (length))
                ++length;

            auto& one = all[static_cast<std::size_t> (i)];
            one.length = last = std::min (length, static_cast<int> (one.line.held.size()) - 2);
        }

        for (std::size_t side = 0; side < 2; ++side)
            for (std::size_t k = 0; k < 4; ++k)
                smears[side][k].length = std::max (1, static_cast<int> (std::lround (smearMs[side][k] * scale / 1000.0 * rate)));

        // Lines of another length hold sound that belongs to the old room
        if (sized)
            reset();

        sized = true;
        sizedFor = sizePercent;
    }

    preDelay = static_cast<int> (std::lround (preDelayMs / 1000.0 * rate));

    // Each line turns down by what its length is of the decay time: 60 dB over the whole of it
    const auto highSeconds = decaySeconds * (1.0 - dampingPercent / 100.0);

    for (auto& one : all)
    {
        one.low = std::pow (10.0, -3.0 * one.length / (decaySeconds * rate));
        const auto high = std::pow (10.0, -3.0 * one.length / (std::max (highSeconds, 0.01) * rate));
        one.highPart = high / one.low;
    }

    // A first-order low-pass at the damping frequency, with nothing left at half the sample rate
    const auto k = std::tan (pi * std::min (dampingFrequencyHz, 0.49 * rate) / rate);
    dampB = k / (1.0 + k);
    dampA = (k - 1.0) / (k + 1.0);
}

void Reverb::reset()
{
    for (auto& one : all)
    {
        one.line.clear();
        one.before = one.smoothed = 0;
    }

    for (auto& side : smears)
        for (auto& smear : side)
            smear.line.clear();

    for (auto& wait : waits)
        wait.clear();
}

void Reverb::process (float* const* channels, int count, int frames)
{
    // Left and right; more channels than that pass as they are
    const auto used = std::min ({ count, channelsIn, 2 });

    if (used <= 0 || frames <= 0 || rate <= 0)
        return;

    for (int i = 0; i < frames; ++i)
    {
        // Something that is no number counts as silence
        double in[2];
        in[0] = std::isfinite (channels[0][i]) ? channels[0][i] : 0.0;
        in[1] = used > 1 ? (std::isfinite (channels[1][i]) ? channels[1][i] : 0.0) : in[0];

        // The wait, then the smearing
        double fed[2];

        for (std::size_t side = 0; side < 2; ++side)
        {
            waits[side].write (in[side]);
            auto value = waits[side].read (preDelay + 1);

            for (auto& smear : smears[side])
            {
                const auto old = smear.line.read (smear.length);
                const auto goes = value + smearStrength * old;
                smear.line.write (goes);
                value = old - smearStrength * goes;
            }

            fed[side] = value;
        }

        // What the lines give, turned down by each line's share, the highs by more
        double out[lines];
        double left = 0, right = 0;

        for (int k = 0; k < lines; ++k)
        {
            auto& one = all[static_cast<std::size_t> (k)];
            const auto came = one.line.read (one.length);
            left += leftSign[k] * came;
            right += rightSign[k] * came;

            one.smoothed = dampB * (came + one.before) - dampA * one.smoothed;
            one.before = came;
            out[k] = one.low * (one.highPart * came + (1.0 - one.highPart) * one.smoothed);
        }

        // Every line into every line
        for (int step = 1; step < lines; step *= 2)
            for (int start = 0; start < lines; start += 2 * step)
                for (int k = start; k < start + step; ++k)
                {
                    const auto a = out[k], b = out[k + step];
                    out[k] = a + b;
                    out[k + step] = a - b;
                }

        for (int k = 0; k < lines; ++k)
            all[static_cast<std::size_t> (k)].line.write (0.25 * out[k] + fed[k % 2]);

        channels[0][i] = static_cast<float> (dry * in[0] + wet * level * (used > 1 ? left : 0.5 * (left + right)));

        if (used > 1)
            channels[1][i] = static_cast<float> (dry * in[1] + wet * level * right);
    }

    for (auto& one : all)
    {
        dynamics::flush (one.before);
        dynamics::flush (one.smoothed);
    }
}

} // namespace gk
