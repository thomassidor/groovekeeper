// The reverb: a room made of sixteen delays that feed each other.
//
//   - Sixteen delay lines of different lengths, none a multiple of another (each is a prime number of samples).
//     What comes out of them is mixed, every line into every line with the same strength and changing signs (a
//     Hadamard matrix), and goes back in. Mixed like that, no sound is lost or gained by the mixing itself, so
//     how fast the room dies away is set in one place only:
//   - each line turns its sound down by exactly what its length is of the decay time. A sound in the room is then
//     60 dB down after the decay time, whichever way it took. That is why the decay time is the time that is set.
//   - Above the damping frequency each line turns down more, as much as makes the decay there shorter by the
//     damping: a room loses its highs first.
//   - The size is the length of the lines: from a quarter to all of 30 to 110 ms. Small rooms have their first
//     echoes close together and a colour of their own; large ones are smoother.
//   - Before the lines, the sound waits for the pre-delay and is smeared by four short all-pass filters on each
//     side, so that a click is a cloud when it reaches the lines and the first echoes are not sixteen clicks.
//   - Left goes into every second line and right into the others; each side is read from all sixteen with signs
//     of its own, so the two sides of the room differ even for a sound from the middle.
//   - How loud the room is, is not made to be the same at every decay time: a longer one holds more sound. It is
//     set so that at the default settings a steady sound comes out of the room about as loud as it went in.
#pragma once

#include "effect.h"

#include <array>
#include <vector>

namespace gk
{

class Reverb : public Effect
{
public:
    static constexpr int lines = 16;
    static constexpr double shortestMs = 30.0, longestMs = 110.0;

    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;

    /// The lengths of the lines in samples, for the tests.
    std::array<int, lines> lengths() const;

private:
    /// A delay that holds the last samples and gives back the one from `length` samples ago.
    struct Line
    {
        void size (std::size_t most)      { held.assign (std::max<std::size_t> (most, 2), 0.0f); next = 0; }
        void clear()                      { std::fill (held.begin(), held.end(), 0.0f); next = 0; }
        double read (int back) const      { const auto n = held.size(); return held[(next + n - static_cast<std::size_t> (back)) % n]; }
        void write (double value)         { held[next] = static_cast<float> (value); next = next + 1 == held.size() ? 0 : next + 1; }

        std::vector<float> held;
        std::size_t next = 0;
    };

    struct One
    {
        Line line;
        int length = 1;
        double low = 0, highPart = 1;     // how much it turns down, and how much of that the highs get on top
        double before = 0, smoothed = 0;  // the damping's low-pass: the sample before, and what it gave
    };

    struct Smear
    {
        Line line;
        int length = 1;
    };

    void work();

    double preDelayMs = 20, decaySeconds = 2, sizePercent = 50, dampingFrequencyHz = 5000, dampingPercent = 50, mixPercent = 30;
    double wet = 0, dry = 1;
    double rate = 0;
    int channelsIn = 0;
    int preDelay = 0;
    double dampA = 0, dampB = 0;          // the damping's low-pass
    bool sized = false;
    double sizedFor = -1;

    std::array<One, lines> all;
    std::array<std::array<Smear, 4>, 2> smears;
    std::array<Line, 2> waits;            // the pre-delay
};

} // namespace gk
