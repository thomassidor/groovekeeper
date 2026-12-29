// What the effects that work on level share: a level in dB, the time constants, and a high-pass to listen through.
#pragma once

#include <algorithm>
#include <cmath>

namespace gk::dynamics
{

/// Below this a level counts as silence. It keeps the logarithm away from zero.
constexpr double quietest = 1.0e-7;   // -140 dB

inline double toDb (double level)        { return 20.0 * std::log10 (std::max (level, quietest)); }
inline double fromDb (double decibels)   { return std::pow (10.0, decibels / 20.0); }

/// How much of the old value is kept from one sample to the next, for a time constant: after that time, 63 % of the
/// way to a new value is covered.
inline double keepFor (double milliseconds, double sampleRate)
{
    return milliseconds > 0 && sampleRate > 0 ? std::exp (-1.0 / (milliseconds * 0.001 * sampleRate)) : 0.0;
}

/// A second-order Butterworth high-pass (12 dB an octave), with the coefficients of Robert Bristow-Johnson's cookbook.
struct HighPass
{
    void set (double sampleRate, double hz)
    {
        const double pi = 3.14159265358979323846;
        const auto turn = 2.0 * pi * std::min (hz, 0.49 * sampleRate) / sampleRate;
        const auto cosine = std::cos (turn), alpha = std::sin (turn) / (2.0 * std::sqrt (0.5));
        const auto a0 = 1.0 + alpha;
        b0 = (1.0 + cosine) / 2.0 / a0;
        b1 = -(1.0 + cosine) / a0;
        b2 = b0;
        a1 = -2.0 * cosine / a0;
        a2 = (1.0 - alpha) / a0;
    }

    /// What is kept of one channel from sample to sample
    struct Kept { double one = 0, two = 0; };

    double pass (double x, Kept& kept) const
    {
        const auto y = b0 * x + kept.one;
        kept.one = b1 * x - a1 * y + kept.two;
        kept.two = b2 * x - a2 * y;
        return y;
    }

    /// How much of a steady tone gets through, as a factor
    double gainAt (double hz, double sampleRate) const
    {
        const double pi = 3.14159265358979323846;
        const auto w = 2.0 * pi * hz / sampleRate;
        const auto c1 = std::cos (w), s1 = std::sin (w), c2 = std::cos (2 * w), s2 = std::sin (2 * w);
        const auto topReal = b0 + b1 * c1 + b2 * c2, topImaginary = -(b1 * s1 + b2 * s2);
        const auto bottomReal = 1.0 + a1 * c1 + a2 * c2, bottomImaginary = -(a1 * s1 + a2 * s2);
        return std::sqrt ((topReal * topReal + topImaginary * topImaginary) / (bottomReal * bottomReal + bottomImaginary * bottomImaginary));
    }

    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
};

/// A second-order Butterworth low-pass (12 dB an octave), from the same cookbook. It is kept like a HighPass.
struct LowPass : HighPass
{
    void set (double sampleRate, double hz)
    {
        const double pi = 3.14159265358979323846;
        const auto turn = 2.0 * pi * std::min (hz, 0.49 * sampleRate) / sampleRate;
        const auto cosine = std::cos (turn), alpha = std::sin (turn) / (2.0 * std::sqrt (0.5));
        const auto a0 = 1.0 + alpha;
        b0 = (1.0 - cosine) / 2.0 / a0;
        b1 = (1.0 - cosine) / a0;
        b2 = b0;
        a1 = -2.0 * cosine / a0;
        a2 = (1.0 - alpha) / a0;
    }
};

/// Numbers too small to matter slow some processors down a great deal
inline void flush (double& value)
{
    if (std::abs (value) < 1.0e-30)
        value = 0;
}

} // namespace gk::dynamics
