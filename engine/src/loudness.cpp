#include "loudness.h"

#include <algorithm>
#include <cmath>
#include <limits>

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
    std::vector<double> tenths, hundredths;
    long long hundredth = 480, inHundredth = 0;
    double sum = 0;
};

WeightedPower::WeightedPower (int channels, double sampleRate) : impl (std::make_unique<Impl>())
{
    const auto count = static_cast<std::size_t> (std::max (0, channels));
    const auto rate = sampleRate > 0 ? sampleRate : 48000.0;
    impl->first.assign (count, shelf (rate));
    impl->second.assign (count, highPass (rate));
    impl->hundredth = std::max (1LL, static_cast<long long> (std::llround (rate / 100.0)));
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

        if (++s.inHundredth == s.hundredth)
        {
            s.hundredths.push_back (s.sum / static_cast<double> (s.hundredth));
            s.sum = 0;
            s.inHundredth = 0;

            // A tenth is ten of them
            if (const auto n = s.hundredths.size(); n % 10 == 0)
            {
                double ten = 0;

                for (auto i = n - 10; i < n; ++i)
                    ten += s.hundredths[i];

                s.tenths.push_back (ten / 10.0);
            }
        }
    }
}

const std::vector<double>& WeightedPower::tenths() const
{
    return impl->tenths;
}

const std::vector<double>& WeightedPower::hundredths() const
{
    return impl->hundredths;
}

std::optional<double> loudestWindow (const std::vector<double>& hundredths, double seconds, std::size_t first, std::size_t count)
{
    const auto wide = static_cast<std::size_t> (std::max (1.0, std::round (seconds * 100.0)));

    if (first >= hundredths.size())
        return {};

    const auto end = first + std::min (count, hundredths.size() - first);

    if (end - first < wide)
        return {};

    double sum = 0, most = 0;

    for (auto i = first; i < end; ++i)
    {
        sum += hundredths[i];

        if (i >= first + wide)
            sum -= hundredths[i - wide];

        if (i + 1 >= first + wide)
            most = std::max (most, sum);
    }

    // A running sum drifts a little; what is left of it over silence is not a loudness
    const auto power = most / static_cast<double> (wide);
    return power > 1.0e-12 ? std::optional<double> (lufs (power)) : std::nullopt;
}

std::vector<double> loudnessOverTime (const std::vector<double>& tenths, std::size_t tenthsWide, std::size_t first, std::size_t count)
{
    std::vector<double> out;

    if (first >= tenths.size() || tenthsWide == 0)
        return out;

    const auto end = first + std::min (count, tenths.size() - first);

    for (auto i = first; i + tenthsWide <= end; ++i)
    {
        double sum = 0;

        for (std::size_t k = 0; k < tenthsWide; ++k)
            sum += tenths[i + k];

        const auto power = sum / static_cast<double> (tenthsWide);
        out.push_back (power > 0 ? lufs (power) : -std::numeric_limits<double>::infinity());
    }

    return out;
}

std::optional<double> loudnessRange (const std::vector<double>& tenths, std::size_t first, std::size_t count)
{
    if (first >= tenths.size())
        return {};

    const auto end = first + std::min (count, tenths.size() - first);

    // The power of each stretch of 3 seconds, one for every tenth of a second
    std::vector<double> powers;

    for (auto i = first; i + 30 <= end; ++i)
    {
        double sum = 0;

        for (std::size_t k = 0; k < 30; ++k)
            sum += tenths[i + k];

        if (const auto power = sum / 30.0; power > 0 && lufs (power) > -70.0)
            powers.push_back (power);
    }

    if (powers.empty())
        return {};

    double total = 0;

    for (const auto power : powers)
        total += power;

    const auto gate = lufs (total / static_cast<double> (powers.size())) - 20.0;
    std::vector<double> kept;

    for (const auto power : powers)
        if (lufs (power) >= gate)
            kept.push_back (lufs (power));

    if (kept.empty())
        return {};

    std::sort (kept.begin(), kept.end());
    const auto at = [&] (double part) { return kept[static_cast<std::size_t> (std::llround (part * static_cast<double> (kept.size() - 1)))]; };
    return at (0.95) - at (0.10);
}

std::optional<double> plainLoudness (const std::vector<double>& hundredths, std::size_t first, std::size_t count)
{
    if (first >= hundredths.size() || count == 0)
        return {};

    const auto end = first + std::min (count, hundredths.size() - first);
    double sum = 0;

    for (auto i = first; i < end; ++i)
        sum += hundredths[i];

    const auto mean = sum / static_cast<double> (end - first);

    if (mean <= 0 || lufs (mean) < -70.0)
        return {};

    return lufs (mean);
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
