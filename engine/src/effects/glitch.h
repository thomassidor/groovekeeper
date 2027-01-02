// The glitch: for a moment at a change of section. It stands first among a track's effects and lets the sound pass
// as it is, until its number On is above a half: drawn as automation, that is one beat or one bar before a section.
// While it is on it does one of three things to what goes in:
//
//   - repeat: the first slice after it came on (a note value at the song's tempo) is played, and then again and
//     again. Each pass ends and begins in a fade of 2 ms, so the seam does not click.
//   - tapeStop: the sound slows down to a standstill, like a tape whose motor is switched off: its speed falls in
//     a straight line from 1 to 0 over a number of beats, and its pitch with it. What is heard is the first half
//     of what went in over that time. After that nothing comes out until it goes off.
//   - crush: every sample is rounded to a few bits and held for several samples, so the sound gets coarse and
//     gritty.
//
//   - Since it is in the track itself, what it makes goes through the track's other effects, its fader and its pan,
//     as the sound it is made of would.
//   - Where it goes off, the sound itself is there again at once and whole: the first sound of the section is not
//     faded. For that, what the glitch made fades into the sound over the 2 ms before: so everything comes out 2 ms
//     late, which is reported, and the engine puts it back in its place.
//   - It begins where it comes on. Played from the middle of such a moment, it begins there: and again after a
//     move to another place or the turn of a loop. While the song stands still it is off, or a repeat would go on
//     sounding with nothing going in.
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

    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;
    bool followsTempo() const override { return true; }
    bool followsSong() const override { return true; }
    void song (bool playing, bool goesOn) override;
    void tempo (double bpm) override;
    int latencyFrames() const override { return rate > 0 ? static_cast<int> (fadeFrames) : 0; }

private:
    enum class Mode { repeat, tapeStop, crush };

    Mode mode = Mode::repeat;
    bool on = false, was = false;
    bool rolling = true;                    // the song plays: standing still, the glitch is off
    double sliceQuarters = 0.25, stopBeats = 1, bits = 6, holdHz = 6000;
    double bpm = 120, rate = 0;

    std::vector<std::vector<float>> kept;   // what went in since it came on, for each channel
    long long since = -1;                   // how many samples ago it came on. -1: it is off
    long long sliceFrames = 1, stopFrames = 1, fadeFrames = 1;
    double read = 0;                        // the tape: where in what was kept it is
    double held[2] = {}, phase = 1;         // the crush: the sample that is held, and how far to the next
    // The last 2 ms on their way out: what was made of them, and the sound itself
    std::vector<std::vector<float>> late, plain;
    std::size_t lateAt = 0;
};

} // namespace gk
