// The de-esser: turns down the top of a voice while its sibilance is loud.
//
//   - It listens to what a 12 dB high-pass at its frequency lets through, and measures how loud that is: the mean
//     of its square over 2 ms. Sibilance is noise, and so high that single samples say little about its peaks.
//     Levels are those of a steady tone: a full-scale tone is at 0 dB.
//   - What is over the threshold there, up to a most, is how far a high shelf at the same frequency is turned
//     down: far above the frequency by all of it, at the frequency by half of it (in dB), below it by nothing.
//     A shelf rather than a split of the sound in two, because two parts that are filtered apart do not add up
//     again to what was asked for: around the frequency they would even add up to more than came in.
//   - It reacts within a few milliseconds and lets go over 80 ms. Those are not settings.
//   - Both sides get the same shelf: the side with more sibilance decides.
#pragma once

#include "dynamics.h"
#include "effect.h"

#include <vector>

namespace gk
{

class DeEsser : public Effect
{
public:
    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;

    /// How much of a steady tone is in what it listens to, in dB (0: all of it).
    double heardDb (double hz) const;
    /// What it does to a steady tone at `hz` while it takes away `reductionDb` (0 or more), in dB (0 or less).
    double shelfDb (double hz, double reductionDb) const;

private:
    /// y = b0 x + b1 x[-1] + b2 x[-2] - a1 y[-1] - a2 y[-2]
    struct Shelf { double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0; };

    void work();
    Shelf shelfFor (double reductionDb) const;

    static constexpr double loudnessMs = 2.0, attackMs = 1.0, releaseMs = 80.0;

    double frequencyHz = 6000, thresholdDb = -30, maxReductionDb = 8;

    double rate = 0;
    int prepared = 0;
    dynamics::HighPass listen;
    double cosine = 0, alpha = 0;                    // of the shelf's frequency
    std::vector<dynamics::HighPass::Kept> heard;     // one for each channel: the high-pass it listens through
    std::vector<dynamics::HighPass::Kept> kept;      // one for each channel: the shelf
    std::vector<double> power;                       // one for each channel: the mean of the square of what it hears
    double powerKeep = 0, attackKeep = 0, releaseKeep = 0;
    double held = 0, smoothed = 0;                   // dB of reduction, 0 or more
};

} // namespace gk
