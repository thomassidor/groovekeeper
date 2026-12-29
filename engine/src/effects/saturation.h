// Saturation: rounds off the tops of the waves.
//
//   - The curve is the hyperbolic tangent: a straight line for quiet sound, bending from about 12 dB under full
//     scale, and never more than full scale out. The drive is a gain before it.
//   - Bending a wave makes overtones, and those above half the sample rate would come back down as tones that
//     were never played. So the curve is applied at four times the sample rate (see oversampling.h).
//   - That alone is not enough with much drive, where the wave is nearly square and its overtones fall off slowly.
//     So the curve is also not read off sample by sample: each sample is the curve's mean over the stretch from
//     the sample before to this one, worked out exactly from the curve's integral, ln cosh. (This is known as
//     antiderivative anti-aliasing: Parker, Zavalishin and Le Bivic, "Reducing the aliasing of nonlinear
//     waveshaping using continuous-time convolution", DAFx 2016.) It takes away most of what would still fold back.
//   - Taking a mean over one sample is half a sample late and dulls the very top a little: half a dB at 20 kHz.
//     Three taps after it lift that back, to within 0.03 dB.
//   - All of it is 76 samples late, which is reported, and the untouched sound for the mix is held back as long.
#pragma once

#include "effect.h"
#include "oversampling.h"

#include <vector>

namespace gk
{

class Saturation : public Effect
{
public:
    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;
    int latencyFrames() const override { return Oversampler::latencyFrames(); }

private:
    struct Channel
    {
        Oversampler oversampler;
        double before = 0, integralBefore = 0;   // the last sample that went into the curve, and ln cosh of it
        double one = 0, two = 0;                 // the last two that came out of it, for the three taps
        std::vector<float> late;                 // the untouched sound, held back
        std::size_t next = 0;
    };

    void work();

    double driveDb = 6, outputGainDb = 0, mixPercent = 100;
    double drive = 1, wet = 1, dry = 0;
    double rate = 0;
    std::vector<Channel> all;
};

} // namespace gk
