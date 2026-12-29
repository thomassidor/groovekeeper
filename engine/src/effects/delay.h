// The delay: echoes, at a note's length in the song's tempo or at a time in milliseconds.
//
//   - With "follows the tempo" on, the time between echoes is a note value (an eighth, a dotted quarter) at the
//     tempo of the place in the song that is playing. The engine says what that tempo is before each block.
//     Otherwise it is the time in milliseconds.
//   - The time is a whole number of samples: the nearest one. An echo is at most half a sample from where the
//     arithmetic puts it, and it is the sound itself, not something read between two samples.
//   - Feedback: each echo is fed back in, that much quieter. A low cut and a high cut sit where the sound goes
//     into the delay, so each echo is thinner and duller than the one before. At the ends of their ranges they
//     are out of the way and an echo is the sound to the last bit.
//   - Ping-pong: both sides go in as one, and the echoes come from the left and the right in turn.
//   - When the time changes (the tempo does, or a setting), the echoes do not jump or slide in pitch: over 30 ms
//     the old ones fade out and those at the new time fade in.
#pragma once

#include "dynamics.h"
#include "effect.h"

#include <string>
#include <vector>

namespace gk
{

class Delay : public Effect
{
public:
    /// The longest time between echoes: a half note at 20 quarter notes a minute.
    static constexpr double longestSeconds = 6.0;
    static constexpr double fadeMs = 30.0;

    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;
    bool followsTempo() const override { return true; }
    void tempo (double bpm) override;

    /// How many quarter notes a note value is long ("1/8 dotted": 0.75), or 0 for none that it knows.
    static double quarterNotes (const std::string& note);
    /// The time between echoes right now, in samples.
    int timeInSamples() const;

private:
    struct Channel
    {
        std::vector<float> line;
        dynamics::HighPass::Kept lowCutKept, highCutKept;
    };

    void work();
    double readFrom (const Channel&, int back) const;

    bool sync = true, pingPong = false;
    double noteQuarters = 1.0, timeMs = 250, feedbackPercent = 35, lowCutHz = 20, highCutHz = 20000, mixPercent = 30;
    double bpm = 120;
    double feedback = 0, wet = 0, dry = 1;
    bool lowCutOn = false, highCutOn = false;
    dynamics::HighPass lowCut;
    dynamics::LowPass highCut;
    double rate = 0;

    std::vector<Channel> all;
    std::size_t next = 0;        // where in each line the next sample goes
    int now = 1, coming = 1;     // the time between echoes, and the one it is on its way to
    int faded = 0, fade = 1;     // how far that way it is, in samples, and how long the way is
    bool fresh = true;           // nothing has gone in since reset()
};

} // namespace gk
