// The bus compressor: holds a group or the whole mix together.
//
// It differs from the compressor in what it measures and in how little there is to set:
//   - It measures loudness, not peaks: the mean of the squared sound over 10 ms. Levels are those of a steady tone:
//     a full-scale tone is at 0 dB. A single short peak moves it little. Because of those 10 ms it can't react
//     faster than that, whatever the attack.
//   - What it measures passes a 12 dB high-pass first ("reacts above"), so that a bass drum need not make the
//     whole mix duck. The sound itself does not pass that filter.
//   - The knee is always 6 dB wide. Both sides get the same gain: the louder side decides.
//   - It can't listen to another track.
#pragma once

#include "dynamics.h"
#include "effect.h"

#include <vector>

namespace gk
{

class BusCompressor : public Effect
{
public:
    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;

    /// How far a steady tone at that level is turned down, in dB (0 or less), before make-up gain and mix.
    double reductionDb (double levelDb) const;
    /// How much of a steady tone is in what it measures, in dB (0: all of it).
    double heardDb (double hz) const;

private:
    void work();

    static constexpr double kneeDb = 6.0, loudnessMs = 10.0;

    double thresholdDb = -12, ratio = 2, attackMs = 10, releaseMs = 300, reactsAboveHz = 20, makeupGainDb = 0, mixPercent = 100;

    double rate = 0;
    int prepared = 0;
    dynamics::HighPass listen;
    std::vector<dynamics::HighPass::Kept> kept;   // one for each channel
    std::vector<double> power;                    // the mean of the squared sound, one for each channel
    double powerKeep = 0, attackKeep = 0, releaseKeep = 0;
    double makeup = 1, wet = 1, dry = 0;
    double held = 0, smoothed = 0;                // dB of reduction, 0 or more
};

} // namespace gk
