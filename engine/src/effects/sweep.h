// The filter sweep: for a moment at a change of section. It sits on a track that is silent the rest of the time.
// From where a sound begins after silence, a low-pass filter closes over a number of beats, so that the sound gets
// duller and duller, or opens, so that it begins dull and clears.
//
//   - The filter takes 12 dB an octave above where it is, with a small rise just under it, which is what makes a
//     sweep heard as one. Where it is moves evenly in pitch, not in Hz: an octave takes as long at the top as at
//     the bottom.
//   - Open is 20 kHz, or as far up as the sample rate goes. Closed is a frequency of its own.
//   - A sound begins where a sample is not zero after 2 ms in which every sample was, as for the glitch: a track
//     that plays nothing gives exact zeros, so the sound of a clip begins where the clip does.
//   - When its beats are over it stays where it got to, until the next sound begins.
#pragma once

#include "effect.h"

namespace gk
{

class Sweep : public Effect
{
public:
    /// Silence is a sample under this: 120 dB under full scale.
    static constexpr float silence = 1.0e-6f;

    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;
    bool followsTempo() const override { return true; }
    void tempo (double bpm) override;

private:
    bool closes = true;
    double beats = 4, lowHz = 250;
    double bpm = 120, rate = 0;
    int sides = 0;
    double a[2] = {}, b[2] = {};   // what the filter keeps of each side
    long long since = -1;          // how many samples ago the sound began. -1: none has yet
    long long quiet = 0;           // how many samples in a row were silence
    long long waitFrames = 1, sweepFrames = 1;
};

} // namespace gk
