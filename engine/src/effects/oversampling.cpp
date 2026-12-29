#include "oversampling.h"

#include <algorithm>
#include <cmath>

namespace gk
{

namespace
{
    const double pi = 3.14159265358979323846;

    // The modified Bessel function of the first kind, order zero: what a Kaiser window is made of
    double bessel (double x)
    {
        double sum = 1.0, term = 1.0;

        for (int k = 1; k < 60; ++k)
        {
            term *= (x / (2.0 * k)) * (x / (2.0 * k));
            sum += term;

            if (term < sum * 1.0e-18)
                break;
        }

        return sum;
    }
}

// A low-pass at a quarter of the rate it runs at: half of what there is after a doubling
HalfFilter::HalfFilter (int length, double stopDb)
{
    const auto beta = 0.1102 * (stopDb - 8.7);
    const auto middle = (length - 1) / 2.0;
    taps.resize (static_cast<std::size_t> (length));

    for (int i = 0; i < length; ++i)
    {
        const auto from = i - middle;
        const auto sinc = std::abs (from) < 1.0e-9 ? 0.5 : std::sin (pi * from / 2.0) / (pi * from);
        const auto across = from / (middle > 0 ? middle : 1.0);
        taps[static_cast<std::size_t> (i)] = sinc * bessel (beta * std::sqrt (std::max (0.0, 1.0 - across * across))) / bessel (beta);
    }

    // Every tone far below the cutoff passes at exactly one
    double sum = 0;

    for (const auto tap : taps)
        sum += tap;

    for (auto& tap : taps)
        tap /= sum;

    // With an odd number of taps, every second one beside the middle is zero by its making. Those are left out.
    for (int i = 0; i < length; ++i)
        if (std::abs (taps[static_cast<std::size_t> (i)]) > 1.0e-13)
            phase[static_cast<std::size_t> (i % 2)].push_back ({ i / 2, taps[static_cast<std::size_t> (i)] });
        else
            taps[static_cast<std::size_t> (i)] = 0.0;
}

double HalfFilter::gainAt (double turn) const
{
    double real = 0, imaginary = 0;

    for (std::size_t i = 0; i < taps.size(); ++i)
    {
        real += taps[i] * std::cos (2.0 * pi * turn * static_cast<double> (i));
        imaginary -= taps[i] * std::sin (2.0 * pi * turn * static_cast<double> (i));
    }

    return std::sqrt (real * real + imaginary * imaginary);
}

const HalfFilter& Oversampler::firstFilter()   { static const HalfFilter f (139, 100.0); return f; }
const HalfFilter& Oversampler::secondUp()      { static const HalfFilter f (27, 100.0); return f; }
const HalfFilter& Oversampler::secondDown()    { static const HalfFilter f (28, 100.0); return f; }

// At twice the rate: 69 up and 69 down through the first filter, and what the second step takes there.
// At four times the rate the second step takes 13 up, one and a half for what is done there and 13 and a half
// down: 28, which is 14 at twice the rate.
int Oversampler::latencyFrames()          { return (69 + 69 + 14) / 2; }
int Oversampler::upLatencyAtFourfold()    { return 69 * 2 + 13; }

Oversampler::Oversampler()
{
    upFirst.size (firstFilter().taps.size() / 2 + 1);
    upSecond.size (secondUp().taps.size() / 2 + 1);
    downSecond.size (secondDown().taps.size());
    downFirst.size (firstFilter().taps.size());
}

void Oversampler::reset()
{
    upFirst.clear();
    upSecond.clear();
    downSecond.clear();
    downFirst.clear();
}

void Oversampler::up (double in, double* four)
{
    // Doubling: between every two samples a zero is thought, and the filter fills it in. Each of the two samples
    // that come out needs only every second tap, and twice the weight to make up for the zeros.
    const auto doubled = [] (const HalfFilter& filter, const Line& line, int which)
    {
        double sum = 0;

        for (const auto& tap : filter.phase[static_cast<std::size_t> (which)])
            sum += tap.weight * line.at (tap.back);

        return 2.0 * sum;
    };

    upFirst.push (in);

    for (int i = 0; i < 2; ++i)
    {
        upSecond.push (doubled (firstFilter(), upFirst, i));
        four[i * 2] = doubled (secondUp(), upSecond, 0);
        four[i * 2 + 1] = doubled (secondUp(), upSecond, 1);
    }
}

double Oversampler::down (const double* four)
{
    // Halving: the filter takes away what the lower rate can't hold, and every second sample is kept
    const auto filtered = [] (const HalfFilter& filter, const Line& line)
    {
        double sum = 0;

        for (int which = 0; which < 2; ++which)
            for (const auto& tap : filter.phase[static_cast<std::size_t> (which)])
                sum += tap.weight * line.at (tap.back * 2 + which);

        return sum;
    };

    double out = 0;

    for (int i = 0; i < 2; ++i)
    {
        downSecond.push (four[i * 2]);
        const auto half = filtered (secondDown(), downSecond);
        downSecond.push (four[i * 2 + 1]);

        downFirst.push (half);

        if (i == 0)
            out = filtered (firstFilter(), downFirst);
    }

    return out;
}

} // namespace gk
