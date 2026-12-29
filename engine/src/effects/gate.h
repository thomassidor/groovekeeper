// The gate: turns down what is quieter than a threshold. With a high ratio it shuts (a gate), with a low one it
// turns down gently (an expander). It never takes away more than its range.
//
//   - The level is the larger of the two sides, sample by sample, in dB. Both sides get the same gain.
//   - What is under the threshold by x dB comes out under it by x times the ratio, and at most `range` dB down.
//   - It opens as fast as the attack says. Once the level falls, it stays as open as it was for the hold time, and
//     then closes with the release time. A hold longer than half a wave of the lowest note keeps it from closing
//     between one wave's peak and the next.
//   - It starts closed.
#pragma once

#include "effect.h"

namespace gk
{

class Gate : public Effect
{
public:
    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;

    /// How far a steady sound at that peak level is turned down, in dB (0 or less).
    double reductionDb (double levelDb) const;

private:
    void work();

    double thresholdDb = -40, ratio = 10, rangeDb = 40, attackMs = 1, holdMs = 50, releaseMs = 150;

    double rate = 0;
    int prepared = 0;
    double attackKeep = 0, releaseKeep = 0;
    long long holdFrames = 0;

    double held = 0, smoothed = 0;   // dB of reduction, 0 or more
    long long holding = 0;           // frames left before it may begin to close
};

} // namespace gk
