// The compressor: turns down what is louder than a threshold, by a ratio, and can mix the untouched sound back in.
//
// How it works, after Giannoulis, Massberg and Reiss, "Digital Dynamic Range Compressor Design" (JAES, 2012):
//   - The level is the larger of the two sides, sample by sample, in dB. Both sides get the same gain, so the
//     picture between them does not move. With a sidechain, the level is that of another sound, and the gain
//     is put on this one.
//   - From the level, the threshold, the ratio and the knee follows how far to turn down (the "static curve").
//   - That amount is held at its peaks and let go with the release time, then smoothed with the attack time.
//     Held like this, a steady tone is turned down by what the curve says for its peak level, and the gain does not
//     follow each single wave.
//
// Attack and release are time constants: after that time, 63 % of the way is covered. The fall after a loud
// passage takes the release time and the attack time together.
#pragma once

#include "effect.h"

#include <vector>

namespace gk
{

class Compressor : public Effect
{
public:
    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;
    bool listens() const override { return true; }
    void processListeningTo (float* const* channels, int count, const float* const* heard, int heardCount, int frames) override;

    /// How far a steady sound at that peak level is turned down, in dB (0 or less), before make-up gain and mix.
    double reductionDb (double levelDb) const;

private:
    void work();

    double thresholdDb = -18, ratio = 4, kneeDb = 6, attackMs = 10, releaseMs = 120, makeupGainDb = 0, mixPercent = 100;

    double rate = 0;
    int prepared = 0;
    double attackKeep = 0, releaseKeep = 0;   // how much of the old value is kept from one sample to the next
    double makeup = 1, wet = 1, dry = 0;
    double held = 0, smoothed = 0;            // dB of reduction, 0 or more
};

} // namespace gk
