// The filter sweep: a low-pass filter whose place is one number, Amount. At 0 the sound passes as it is; at 1 the
// filter is closed, down to a frequency of its own; in between it moves evenly in pitch, so an octave takes as much
// of the number at the top as at the bottom. Drawn as automation over the last bar or two before a section, the
// sound gets duller and duller until the section lands, or begins dull and clears.
//
//   - It is in the track itself, before its other effects: what it lets through goes through them, the fader and
//     the pan.
//   - The filter takes 12 dB an octave above where it is, with a small rise just under it, which is what makes a
//     sweep heard as one. Open is 20 kHz, or as far up as the sample rate goes.
//   - Where it is depends on the place in the song alone: played from the middle of a sweep, it is where it would
//     be. A jump of the number is followed within a few milliseconds, not at once, so that it does not click.
#pragma once

#include "effect.h"

namespace gk
{

class Sweep : public Effect
{
public:
    /// How fast the filter follows its number: most of a jump is made in this time.
    static constexpr double followMs = 1.5;

    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;

private:
    double amount = 0, lowHz = 250;
    double rate = 0;
    int sides = 0;
    double a[2] = {}, b[2] = {};   // what the filter keeps of each side
    double now = 0;                // where the filter is, on its way to the amount
    bool first = true;             // nothing was heard yet: it is where its number is, without a way there
    double lastNow = -1, g = 0, d = 1;
};

} // namespace gk
