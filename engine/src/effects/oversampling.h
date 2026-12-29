// Four times the sample rate and back, for what must not be done at the rate of the song: bending a wave makes new
// tones above it, and those that land above half the sample rate come back down as tones that were never played.
//
// Two steps of doubling, each a linear-phase filter made as a Kaiser-windowed sinc:
//   - from 1 to 2 times: 139 taps. At 44.1 kHz it passes everything up to 20 kHz and is 100 dB down from 24.1 kHz.
//   - from 2 to 4 times: 27 taps on the way up, 28 on the way down. There is nothing near half that rate to keep,
//     so it can be short.
// Half the taps of the first three are zero and are skipped.
//
// The way down has an even number of taps, which makes it half a sample late at the fourfold rate. That is on
// purpose: what is done in between (see Saturation) takes one and a half samples there, and together they make the
// whole trip a whole number of samples: `latencyFrames`. Whoever goes up and down must take that long in between.
#pragma once

#include <array>
#include <cstddef>
#include <vector>

namespace gk
{

/// One filter of the oversampler: its taps, and for each of its two phases which taps are not zero.
struct HalfFilter
{
    struct Tap { int back; double weight; };   // `back`: how many samples back in what it reads

    HalfFilter (int length, double stopDb);

    std::vector<double> taps;
    std::array<std::vector<Tap>, 2> phase;     // the taps at even places, and at odd ones
    /// How much of a steady tone it lets through, as a factor. `turn` is the tone's frequency as a part of the rate
    /// the filter runs at (0 to 0.5).
    double gainAt (double turn) const;
};

/// One channel, from the song's rate to four times that and back.
class Oversampler
{
public:
    static constexpr int factor = 4;
    /// Up, then one and a half samples of the fourfold rate for what is done there, then down: this many samples late.
    static int latencyFrames();
    /// Up alone, counted at the fourfold rate.
    static int upLatencyAtFourfold();

    Oversampler();
    void reset();

    /// One sample in, four out.
    void up (double in, double* four);
    /// Four samples in, one out.
    double down (const double* four);

    /// The filters, for those who measure them.
    static const HalfFilter& firstFilter();    // between 1 and 2 times, both ways
    static const HalfFilter& secondUp();       // from 2 to 4 times
    static const HalfFilter& secondDown();     // from 4 to 2 times

private:
    /// The last samples of a stream, newest first when read with at().
    struct Line
    {
        void size (std::size_t length)       { held.assign (length, 0.0); next = 0; }
        void clear()                         { std::fill (held.begin(), held.end(), 0.0); next = 0; }
        void push (double value)             { held[next] = value; next = next + 1 == held.size() ? 0 : next + 1; }
        double at (int back) const           { const auto n = held.size(); return held[(next + n - 1 - static_cast<std::size_t> (back)) % n]; }

        std::vector<double> held;
        std::size_t next = 0;
    };

    Line upFirst, upSecond, downSecond, downFirst;
};

} // namespace gk
