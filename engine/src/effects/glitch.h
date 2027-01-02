// The glitch: for a moment at a change of section. It sits on a track that is silent the rest of the time, waits
// for a sound after silence, and does one of three things to it:
//
//   - repeat: the first slice of the sound (a note value at the song's tempo) is played, and then again and again
//     for as long as sound goes in. Each pass ends and begins in a fade of 2 ms, so the seam does not click.
//   - tapeStop: the sound slows down to a standstill, like a tape whose motor is switched off: its speed falls in
//     a straight line from 1 to 0 over a number of beats, and its pitch with it. What is heard is the first half
//     of what went in over that time. After that nothing comes out until the sound that goes in has ended.
//   - crush: every sample is rounded to a few bits and held for several samples, so the sound gets coarse and
//     gritty. This one needs no beginning: it is what it is for as long as sound goes in.
//
//   - A sound begins where a sample is not zero after 2 ms in which every sample was. A track that plays nothing
//     gives exact zeros, so the sound of a clip begins where the clip does. A repeat ends where 2 ms of zeros have
//     gone in: a recording with true silence between its notes starts a new repeat at each note.
//   - With nothing going in, nothing comes out: there is no tail. A repeat ends where its sound does, in a fade of
//     2 ms. For that it has to know 2 ms ahead that the sound is ending, and be sure of it 2 ms after: so all of
//     what the glitch does comes out 4 ms late, which is reported, and the engine puts it back in its place.
#pragma once

#include "effect.h"

#include <vector>

namespace gk
{

class Glitch : public Effect
{
public:
    /// The most of a sound that is kept: the slice of a repeat, and half of the time a tape takes to stop.
    static constexpr double longestSeconds = 8.0;
    static constexpr double fadeMs = 2.0;
    /// Silence is a sample under this: 120 dB under full scale.
    static constexpr float silence = 1.0e-6f;

    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;
    bool followsTempo() const override { return true; }
    void tempo (double bpm) override;
    int latencyFrames() const override { return rate > 0 ? static_cast<int> (2 * fadeFrames) : 0; }

private:
    enum class Mode { repeat, tapeStop, crush };

    Mode mode = Mode::repeat;
    double sliceQuarters = 0.25, stopBeats = 1, bits = 6, holdHz = 6000;
    double bpm = 120, rate = 0;

    std::vector<std::vector<float>> kept;   // what went in since the sound began, for each channel
    long long since = -1;                   // how many samples ago the sound began. -1: waiting for one
    long long quiet = 0;                    // how many samples in a row were silence
    long long sliceFrames = 1, stopFrames = 1, fadeFrames = 1, waitFrames = 1;
    double read = 0;                        // the tape: where in what was kept it is
    double held[2] = {}, phase = 1;         // the crush: the sample that is held, and how far to the next
    std::vector<std::vector<float>> late;   // what was made of the last 4 ms, on its way out
    std::size_t lateAt = 0;
    long long fadeLeft = 0;                 // how much of a repeat's last fade is still to come out
};

} // namespace gk
