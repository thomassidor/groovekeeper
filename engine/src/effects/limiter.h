// The limiter: holds the sound under a ceiling, counted between the samples too.
//
//   - A sound can be higher between two samples than at either of them: by 3 dB for a tone at a quarter of the
//     sample rate that is sampled beside its tops, and by more for some. That height, the true peak, is what a
//     converter or a lossy encoder has to carry. So the limiter looks at the sound at four times the sample rate
//     (see oversampling.h), and between those points with a parabola through three of them, which reads a tone at
//     half the sample rate within 0.1 dB.
//   - It looks ahead: the sound comes out 5 ms later than the limiter has seen it, and the gain is brought down
//     over those 5 ms, so that it is down when the peak comes and nothing is cut off.
//       1. For each sample: the gain that would put its surroundings at the ceiling, or 1.
//       2. The lowest of those over the 5 ms to come.
//       3. Let go of with the release time, never above 2.
//       4. The mean of 3 over 5 ms: this is what makes the way down a slope and not a step.
//     The gain a sample gets is a mean of values that are each at most its own from step 1, so it is never more.
//   - One gain for all channels, so that the picture between left and right stays where it is.
//   - It is late by the lookahead and by the time the look at four times the rate takes: `latencyFrames`.
//   - With nothing over the ceiling the sound comes out as it went in, to the last bit.
#pragma once

#include "effect.h"
#include "oversampling.h"

#include <array>
#include <vector>

namespace gk
{

class Limiter : public Effect
{
public:
    static constexpr double lookaheadMs = 5.0;
    /// How many samples it takes until all of a sample's surroundings at four times the rate are known.
    static constexpr int seenLate = 38;

    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;
    int latencyFrames() const override { return window > 0 ? seenLate + window - 1 : 0; }

    /// The gain that puts a peak of this height at the ceiling, as a factor: for the tests.
    double gainFor (double peak) const { return peak > ceiling ? ceiling / peak : 1.0; }

private:
    struct Channel
    {
        Oversampler oversampler;
        std::array<double, 12> seen {};    // the last three samples at four times the rate, oldest first
        std::vector<float> late;           // the sound, held back until its gain is known
    };

    /// The lowest of the last `window` values.
    struct Lowest
    {
        void size (int length);
        void clear();
        double push (double value);

        std::vector<double> values;
        std::vector<long long> places;
        std::size_t first = 0, count = 0;
        long long now = 0;
        int window = 0;
    };

    void work();

    double gainDb = 0, ceilingDb = -1, releaseMs = 100;
    double gain = 1, ceiling = 1, keep = 0;
    double rate = 0;
    int window = 0;

    std::vector<Channel> all;
    std::size_t next = 0;                  // where in `late` and in `slope` the next sample goes
    Lowest lowest;
    double let = 1;                        // step 3
    std::vector<double> slope;             // the last `window` values of step 3
    std::size_t slopeNext = 0;
    double sum = 0;
    int below = 0;                         // how many of them are under 1
};

} // namespace gk
