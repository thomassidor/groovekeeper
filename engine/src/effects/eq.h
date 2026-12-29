// The EQ: a high-pass, eight bands that are each a bell or a shelf, and a low-pass, then an output gain.
//
// Each of them is one second-order filter (two for a 24 dB slope), with the coefficients of Robert Bristow-Johnson's
// "Cookbook formulae for audio EQ biquad filter coefficients". Its curve, responseDb(), is worked out from the same
// coefficients, so what is drawn is what is heard, also near half the sample rate, where a digital filter's curve
// leaves the one an analogue filter would have.
//
// With nothing switched on and the output gain at 0 dB the sound passes through untouched, to the last bit.
#pragma once

#include "effect.h"

#include <array>
#include <vector>

namespace gk
{

class Eq : public Effect
{
public:
    static constexpr int bands = 8;

    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;
    std::optional<double> responseDb (double hz) const override;

private:
    enum class Shape { bell, lowShelf, highShelf };

    struct Pass { bool on = false; double hz = 1000; int slope = 12; };
    struct Band { bool on = false; Shape shape = Shape::bell; double hz = 1000, gainDb = 0, q = 0.71; };
    /// y = b0 x + b1 x[-1] + b2 x[-2] - a1 y[-1] - a2 y[-2]
    struct Section { double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0; };

    void work();

    Pass highPass, lowPass;
    std::array<Band, bands> band;
    double outputGainDb = 0;

    double rate = 0;
    int prepared = 0;                // channels
    static constexpr std::size_t mostSections = 12;   // two for each of the two filters, one for each band

    // Every filter has a place of its own, and keeps what it has heard there whichever others are on: a band whose
    // gain is automated through 0 dB leaves the others' sound alone
    std::array<Section, mostSections> sections;
    std::array<std::size_t, mostSections> used {};   // the places that are switched on, in the order the sound passes them
    std::size_t active = 0;                          // how many of them
    std::vector<double> state;                       // two numbers for each place of each channel
    double gain = 1;
    bool untouched = true;           // nothing is on and the gain is 1
};

} // namespace gk
