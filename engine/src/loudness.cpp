#include "loudness.h"

#include <algorithm>
#include <cmath>

namespace gk
{

namespace
{
    struct Biquad
    {
        double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
        double z1 = 0, z2 = 0;

        double run (double x)
        {
            const auto y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            return y;
        }
    };

    const double pi = 3.14159265358979323846;

    // The standard gives the two filters of the K-weighting as numbers for 48 kHz. These are the same two filters
    // for any rate: the shelf and the high-pass those numbers come from, as they are commonly worked back
    // (frequency, gain and Q below), made anew for the rate at hand. At 48 kHz they give the standard's own
    // coefficients, which the tests hold them to.
    Biquad shelf (double rate)
    {
        const double f0 = 1681.974450955533, gainDb = 3.999843853973347, q = 0.7071752369554196;
        const auto k = std::tan (pi * f0 / rate), vh = std::pow (10.0, gainDb / 20.0), vb = std::pow (vh, 0.4996667741545416);
        const auto a0 = 1.0 + k / q + k * k;
        return { (vh + vb * k / q + k * k) / a0, 2.0 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0, 2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0 };
    }

    Biquad highPass (double rate)
    {
        const double f0 = 38.13547087602444, q = 0.5003270373238773;
        const auto k = std::tan (pi * f0 / rate);
        const auto a0 = 1.0 + k / q + k * k;
        return { 1.0, -2.0, 1.0, 2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0 };
    }

    double lufs (double power)
    {
        return -0.691 + 10.0 * std::log10 (power);
    }
}

struct WeightedPower::Impl
{
    std::vector<Biquad> first, second;
    std::vector<double> tenths;
    long long tenth = 4800, inTenth = 0;
    double sum = 0;
};

WeightedPower::WeightedPower (int channels, double sampleRate) : impl (std::make_unique<Impl>())
{
    const auto count = static_cast<std::size_t> (std::max (0, channels));
    const auto rate = sampleRate > 0 ? sampleRate : 48000.0;
    impl->first.assign (count, shelf (rate));
    impl->second.assign (count, highPass (rate));
    impl->tenth = std::max (1LL, static_cast<long long> (std::llround (rate / 10.0)));
}

WeightedPower::~WeightedPower() = default;

void WeightedPower::add (const float* const* channels, int frames)
{
    auto& s = *impl;

    for (int f = 0; f < frames; ++f)
    {
        for (std::size_t c = 0; c < s.first.size(); ++c)
        {
            const auto weighted = s.second[c].run (s.first[c].run (channels[c][f]));
            s.sum += weighted * weighted;
        }

        if (++s.inTenth == s.tenth)
        {
            s.tenths.push_back (s.sum / static_cast<double> (s.tenth));
            s.sum = 0;
            s.inTenth = 0;
        }
    }
}

const std::vector<double>& WeightedPower::tenths() const
{
    return impl->tenths;
}

std::optional<double> loudnessOf (const std::vector<double>& tenths, std::size_t first, std::size_t count)
{
    if (first >= tenths.size())
        return {};

    const auto end = first + std::min (count, tenths.size() - first);

    // Blocks of 0.4 seconds, each 0.1 seconds on from the one before
    std::vector<double> blocks;

    for (auto i = first; i + 4 <= end; ++i)
        blocks.push_back ((tenths[i] + tenths[i + 1] + tenths[i + 2] + tenths[i + 3]) / 4.0);

    // The gate: first what is below -70 LUFS goes, then what is more than 10 LU below the mean of the rest
    const auto meanAbove = [&] (double gate) -> std::optional<double>
    {
        double total = 0;
        long long counted = 0;

        for (const auto power : blocks)
            if (power > 0 && lufs (power) > gate)
            {
                total += power;
                ++counted;
            }

        return counted > 0 ? std::optional<double> (total / static_cast<double> (counted)) : std::nullopt;
    };

    const auto absolute = meanAbove (-70.0);

    if (! absolute)
        return {};

    const auto relative = meanAbove (std::max (-70.0, lufs (*absolute) - 10.0));
    return relative ? std::optional<double> (lufs (*relative)) : std::nullopt;
}

std::optional<double> integratedLoudness (const float* interleaved, long long frames, int channels, double sampleRate)
{
    if (interleaved == nullptr || frames <= 0 || channels < 1 || channels > 2 || ! (sampleRate > 0))
        return {};

    WeightedPower power (channels, sampleRate);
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
        done += now;
    }

    return loudnessOf (power.tenths());
}

} // namespace gk
