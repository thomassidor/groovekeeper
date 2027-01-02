// The glitch and the filter sweep: what each does to a sound while its number says so, measured on the effect by itself.
#include "effects/effect.h"
#include "project_commands.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <limits>
#include <memory>
#include <random>
#include <vector>

using Catch::Approx;
using nlohmann::json;

namespace
{
    const double rate = 48000;
    // A beat at 120 quarter notes a minute
    const int beat = 24000;

    // An effect with its numbers, so that one of them can be moved while it plays
    struct Device
    {
        std::unique_ptr<gk::Effect> effect;
        const json* table = nullptr;
        json values;

        void set (const char* id, const json& value)
        {
            REQUIRE (values.contains (id));
            values[id] = value;
            effect->set (gk::Parameters (*table, values));
        }
    };

    Device made (const std::string& type, const json& set, int channels = 1, double bpm = 120)
    {
        Device one;
        one.table = gk::bundledEffect (type);
        REQUIRE (one.table != nullptr);
        one.values = json::object();

        for (const auto& row : (*one.table)["parameters"])
            one.values[row["id"].get<std::string>()] = row["default"];

        for (const auto& [id, value] : set.items())
        {
            REQUIRE (one.values.contains (id));
            one.values[id] = value;
        }

        one.effect = gk::makeEffect (type);
        REQUIRE (one.effect != nullptr);
        one.effect->set (gk::Parameters (*one.table, one.values));
        one.effect->prepare (rate, channels);
        one.effect->tempo (bpm);
        return one;
    }

    // How late the glitch is, which it says: 2 ms, 96 samples
    const int late = 96;

    Device glitch (const json& set, int channels = 1, double bpm = 120)
    {
        auto one = made ("glitch", set, channels, bpm);
        REQUIRE (one.effect->latencyFrames() == late);
        return one;
    }

    // One number of a device at a sample: from there on it is that
    struct At { int frame; double value; };

    // What comes out, put back in its place as the engine does for an effect that is late. The number `id` is moved
    // at the samples given, which are samples of what goes in.
    std::vector<float> through (Device& d, std::vector<float> mono, const char* id = nullptr, std::vector<At> moves = {}, int block = 512)
    {
        const auto by = d.effect->latencyFrames();
        mono.resize (mono.size() + static_cast<std::size_t> (by), 0.0f);
        std::size_t next = 0;

        for (std::size_t at = 0; at < mono.size();)
        {
            while (next < moves.size() && static_cast<std::size_t> (moves[next].frame) <= at)
                d.set (id, moves[next++].value);

            auto length = std::min (mono.size() - at, static_cast<std::size_t> (block));

            if (next < moves.size())
                length = std::min (length, static_cast<std::size_t> (moves[next].frame) - at);

            float* channels[] = { mono.data() + at };
            d.effect->process (channels, 1, static_cast<int> (length));
            at += length;
        }

        mono.erase (mono.begin(), mono.begin() + by);
        return mono;
    }

    // On from one sample to another
    std::vector<At> on (int from, int to) { return { { from, 1.0 }, { to, 0.0 } }; }

    // Silence, then noise that is never zero, then silence
    std::vector<float> burst (int before, int frames, int after, unsigned seed = 3)
    {
        std::mt19937 random (seed);
        std::uniform_real_distribution<float> level (0.05f, 0.5f);
        std::vector<float> all (static_cast<std::size_t> (before + frames + after), 0.0f);

        for (int i = 0; i < frames; ++i)
            all[static_cast<std::size_t> (before + i)] = (random() % 2 == 0 ? 1.0f : -1.0f) * level (random);

        return all;
    }

    std::vector<float> tone (int before, int frames, int after, double hz)
    {
        std::vector<float> all (static_cast<std::size_t> (before + frames + after), 0.0f);

        for (int i = 0; i < frames; ++i)
            all[static_cast<std::size_t> (before + i)] = static_cast<float> (0.5 * std::sin (2.0 * 3.14159265358979 * hz * (i + 0.5) / rate));

        return all;
    }

    int crossings (const std::vector<float>& samples, int from, int to)
    {
        int count = 0;

        for (int i = from + 1; i < to; ++i)
            count += (samples[static_cast<std::size_t> (i)] < 0) != (samples[static_cast<std::size_t> (i - 1)] < 0) ? 1 : 0;

        return count;
    }

    double peak (const std::vector<float>& samples, int from, int to)
    {
        double most = 0;

        for (int i = from; i < to; ++i)
            most = std::max (most, static_cast<double> (std::abs (samples[static_cast<std::size_t> (i)])));

        return most;
    }
}

TEST_CASE ("the glitch lets the sound pass as it is until it is on, and repeats the first slice from there")
{
    // A sixteenth at 120 is 6000 samples; the fades at a pass's ends are 2 ms, 96 samples
    const int slice = 6000, fade = 96, before = 1000;
    // Sound all the way: before the beat, through it and after
    const auto in = burst (0, before + beat + 5000, 0);
    const json set = { { "mode", "repeat" }, { "slice", "1/16" } };
    auto device = glitch (set);
    const auto out = through (device, in, "on", on (before, before + beat));

    // Before it is on, the sound itself
    for (int j = 0; j < before; j += 3)
        REQUIRE (out[static_cast<std::size_t> (j)] == in[static_cast<std::size_t> (j)]);

    // The first pass is the sound itself, fading out over its last 2 ms
    for (int j = 0; j < slice - fade; j += 7)
        CHECK (out[static_cast<std::size_t> (before + j)] == in[static_cast<std::size_t> (before + j)]);

    CHECK (std::abs (out[static_cast<std::size_t> (before + slice - 1)]) == Approx (std::abs (in[static_cast<std::size_t> (before + slice - 1)]) / fade).margin (1.0e-6));

    // The three passes after it are the first slice again, and not what went in there
    for (int pass = 1; pass < 4; ++pass)
    {
        for (int j = fade; j < slice - 2 * fade; j += 11)
            CHECK (out[static_cast<std::size_t> (before + pass * slice + j)] == in[static_cast<std::size_t> (before + j)]);

        // Each begins in a fade, so the seam does not click
        CHECK (std::abs (out[static_cast<std::size_t> (before + pass * slice)]) < 0.01);
    }

    // Where it goes off the sound itself is there again, whole and at once
    for (int j = 0; j < 5000; j += 3)
        REQUIRE (out[static_cast<std::size_t> (before + beat + j)] == in[static_cast<std::size_t> (before + beat + j)]);

    // Over the 2 ms before that, what the glitch made fades into the sound: half way it is half of each
    // (What it made is the end of a pass there, which fades too: half of a half)
    const auto half = static_cast<std::size_t> (before + beat - 48);
    CHECK (out[half] == Approx ((47.0 / 96.0) * 0.5 * in[static_cast<std::size_t> (before + slice - 48)] + (49.0 / 96.0) * in[half]).margin (1.0e-5));

    SECTION ("while it is off it does nothing at all")
    {
        auto off = glitch (set);
        CHECK (through (off, in) == in);
    }

    SECTION ("it is the same in blocks of any length")
    {
        auto small = glitch (set);
        CHECK (through (small, in, "on", on (before, before + beat), 37) == out);
        auto large = glitch (set);
        CHECK (through (large, in, "on", on (before, before + beat), 4096) == out);
    }

    SECTION ("the slice is a note value at the tempo of the song")
    {
        auto slow = glitch (set, 1, 60);
        const auto heard = through (slow, in, "on", on (before, before + beat));

        // At 60 a sixteenth is 12000 samples: the second 6000 are still the sound itself
        for (int j = slice; j < 2 * slice - fade; j += 13)
            CHECK (heard[static_cast<std::size_t> (before + j)] == in[static_cast<std::size_t> (before + j)]);

        for (int j = fade; j < slice; j += 13)
            CHECK (heard[static_cast<std::size_t> (before + 2 * slice + j)] == in[static_cast<std::size_t> (before + j)]);
    }

    SECTION ("on a second time it begins again, with a slice of its own")
    {
        auto twice = glitch ({ { "mode", "repeat" }, { "slice", "1/8" } });
        const auto longer = burst (0, before + 3 * beat, 0, 9);
        const int again = before + 2 * beat;
        const auto heard = through (twice, longer, "on", { { before, 1.0 }, { before + beat, 0.0 }, { again, 1.0 }, { again + beat, 0.0 } });

        for (int j = fade; j < 12000 - 2 * fade; j += 17)
        {
            CHECK (heard[static_cast<std::size_t> (before + 12000 + j)] == longer[static_cast<std::size_t> (before + j)]);
            CHECK (heard[static_cast<std::size_t> (again + 12000 + j)] == longer[static_cast<std::size_t> (again + j)]);
        }

        // Between the two it is the sound
        CHECK (heard[static_cast<std::size_t> (before + beat + 700)] == longer[static_cast<std::size_t> (before + beat + 700)]);
    }

    SECTION ("on from the first sample, as when the song is started in the middle of such a moment: it begins there")
    {
        auto from = glitch ({ { "mode", "repeat" }, { "slice", "1/16" }, { "on", 1 } });
        const auto heard = through (from, in);

        for (int j = fade; j < slice - fade; j += 23)
            CHECK (heard[static_cast<std::size_t> (2 * slice + j)] == in[static_cast<std::size_t> (j)]);
    }

    SECTION ("each side repeats its own sound")
    {
        auto two = glitch (set, 2);
        auto left = in;
        auto right = burst (0, static_cast<int> (in.size()), 0, 21);
        const auto rightIn = right;
        left.resize (left.size() + late, 0.0f);
        right.resize (right.size() + late, 0.0f);
        float* start[] = { left.data(), right.data() };
        two.effect->process (start, 2, before);
        two.set ("on", 1);
        float* middle[] = { left.data() + before, right.data() + before };
        two.effect->process (middle, 2, beat);
        two.set ("on", 0);
        float* rest[] = { left.data() + before + beat, right.data() + before + beat };
        two.effect->process (rest, 2, static_cast<int> (left.size()) - before - beat);
        left.erase (left.begin(), left.begin() + late);
        right.erase (right.begin(), right.begin() + late);
        CHECK (left == out);

        for (int j = fade; j < slice - 2 * fade; j += 19)
            CHECK (right[static_cast<std::size_t> (before + 2 * slice + j)] == rightIn[static_cast<std::size_t> (before + j)]);
    }
}

TEST_CASE ("the glitch is off while the song stands still, and begins again where the song goes on from another place")
{
    const int slice = 6000, fade = 96;
    const auto in = burst (0, 4 * beat, 0, 5);
    const auto feed = [&] (gk::Effect& effect, std::vector<float>& sound, int from, int frames)
    {
        float* channels[] = { sound.data() + from };
        effect.process (channels, 1, frames);
    };

    SECTION ("a repeat does not go on sounding when the song is stopped in it")
    {
        auto device = glitch ({ { "mode", "repeat" }, { "slice", "1/16" }, { "on", 1 } });
        auto sound = in;
        device.effect->song (true, false);
        feed (*device.effect, sound, 0, beat);
        // Stopped: nothing goes in any more, and after the 2 ms that were on their way nothing comes out
        std::fill (sound.begin() + beat, sound.end(), 0.0f);
        device.effect->song (false, false);
        feed (*device.effect, sound, beat, beat);
        CHECK (peak (sound, beat + late, 2 * beat) == 0.0);
    }

    SECTION ("a tape that stood still runs again at the turn of a loop")
    {
        auto device = glitch ({ { "mode", "tapeStop" }, { "stopBeats", 1 }, { "on", 1 } });
        auto sound = in;
        device.effect->song (true, false);
        feed (*device.effect, sound, 0, 2 * beat);
        device.effect->song (true, true);
        // It stands still through the second beat
        CHECK (peak (sound, beat + late + 200, 2 * beat) == 0.0);
        // The loop turns: the block does not go on from the last one
        device.effect->song (true, false);
        feed (*device.effect, sound, 2 * beat, 2 * beat);
        // What was on its way out is gone, and the tape begins with the sound as it goes in there
        CHECK (sound[static_cast<std::size_t> (2 * beat + late)] == in[static_cast<std::size_t> (2 * beat)]);
        CHECK (peak (sound, 2 * beat + late, 2 * beat + 6000) > 0.2);
    }

    SECTION ("a repeat takes a new slice after a move to another place, and goes on undisturbed otherwise")
    {
        auto device = glitch ({ { "mode", "repeat" }, { "slice", "1/16" }, { "on", 1 } });
        auto sound = in;
        device.effect->song (true, false);
        feed (*device.effect, sound, 0, beat);
        device.effect->song (true, true);
        feed (*device.effect, sound, beat, beat);
        // Going on, the fifth pass is still the first slice (all of it comes out 2 ms late here)
        CHECK (sound[static_cast<std::size_t> (beat + late + 3000)] == in[3000]);
        device.effect->song (true, false);
        feed (*device.effect, sound, 2 * beat, 2 * beat);
        // After the move the slice is the one that begins there
        CHECK (sound[static_cast<std::size_t> (2 * beat + late + slice + fade + 500)] == in[static_cast<std::size_t> (2 * beat + fade + 500)]);
    }
}

TEST_CASE ("the glitch stops a sound like a tape: its pitch falls to nothing over a number of beats")
{
    // A tone of 1000 Hz all the way; the tape stops over one beat, and it is on for two
    const int before = 480;
    const auto in = tone (0, before + 3 * beat, 0, 1000.0);
    const json set = { { "mode", "tapeStop" }, { "stopBeats", 1 } };
    auto device = glitch (set);
    const auto out = through (device, in, "on", on (before, before + 2 * beat));

    // It begins as the sound itself
    CHECK (out[static_cast<std::size_t> (before - 1)] == in[static_cast<std::size_t> (before - 1)]);
    CHECK (out[static_cast<std::size_t> (before)] == in[static_cast<std::size_t> (before)]);
    CHECK (out[static_cast<std::size_t> (before + 20)] == Approx (in[static_cast<std::size_t> (before + 20)]).margin (0.01));

    // The speed falls in a straight line: over the first quarter it is 0.875 of what it was on average, over the
    // third quarter 0.375. A tone crosses zero twice a cycle: 1000 Hz for an eighth of a second are 250 crossings.
    CHECK (crossings (out, before, before + beat / 4) == Approx (0.875 * 250).margin (4));
    CHECK (crossings (out, before + beat / 2, before + 3 * beat / 4) == Approx (0.375 * 250).margin (4));
    // It is as loud for most of the way, and fades where it is nearly still
    CHECK (peak (out, before + beat / 2, before + 3 * beat / 4) == Approx (0.5).margin (0.01));
    CHECK (peak (out, before + beat - 240, before + beat) < 0.06);

    // Then it stands still for as long as it is on, though the sound goes on going in
    CHECK (peak (out, before + beat, before + 2 * beat - late) == 0.0);
    // And where it goes off the sound is there again
    CHECK (out[static_cast<std::size_t> (before + 2 * beat)] == in[static_cast<std::size_t> (before + 2 * beat)]);
    CHECK (out[static_cast<std::size_t> (before + 2 * beat + 777)] == in[static_cast<std::size_t> (before + 2 * beat + 777)]);

    SECTION ("it is the same in blocks of any length, and nothing in it is not a number")
    {
        auto other = glitch (set);
        CHECK (through (other, in, "on", on (before, before + 2 * beat), 61) == out);

        for (const auto sample : out)
            REQUIRE (std::isfinite (sample));
    }

    SECTION ("on again, it plays from there and stops again")
    {
        auto twice = glitch (set);
        const int again = before + 2 * beat + 4800;
        const auto heard = through (twice, in, "on", { { before, 1.0 }, { before + 2 * beat, 0.0 }, { again, 1.0 } });
        CHECK (heard[static_cast<std::size_t> (again)] == in[static_cast<std::size_t> (again)]);
        CHECK (crossings (heard, again, again + beat / 4) == Approx (0.875 * 250).margin (4));
    }

    SECTION ("a stop that would take longer than it can keep is as long as it can keep")
    {
        // Eight beats at 20 are 24 seconds: it keeps 8, so it stops over 16
        auto slow = glitch ({ { "mode", "tapeStop" }, { "stopBeats", 8 }, { "on", 1 } }, 1, 20);
        const auto longIn = tone (0, static_cast<int> (17 * rate), 0, 200.0);
        const auto heard = through (slow, longIn, nullptr, {}, 4096);
        CHECK (peak (heard, static_cast<int> (8 * rate), static_cast<int> (9 * rate)) > 0.4);
        CHECK (peak (heard, static_cast<int> (16.2 * rate), static_cast<int> (17 * rate)) == 0.0);
    }
}

TEST_CASE ("the glitch makes a sound coarse: few bits, and each sample held for several")
{
    const int before = 300;
    const auto in = tone (0, before + beat + 2000, 0, 220.0);
    // Four bits are sixteen levels: steps of an eighth. 6000 Hz at 48000 is every eighth sample.
    auto device = glitch ({ { "mode", "crush" }, { "bits", 4 }, { "holdHz", 6000 } });
    const auto out = through (device, in, "on", on (before, before + beat));

    for (int j = 0; j < before; ++j)
        REQUIRE (out[static_cast<std::size_t> (j)] == in[static_cast<std::size_t> (j)]);

    // (Up to the 2 ms in which it fades back into the sound)
    const auto end = static_cast<std::size_t> (before + beat - late);

    for (std::size_t i = static_cast<std::size_t> (before); i < end; ++i)
        REQUIRE (std::abs (out[i] * 8.0f - std::round (out[i] * 8.0f)) < 1.0e-6f);

    // Held: in a stretch of eight samples there is one value, and the next stretch has its own
    int changes = 0;

    for (std::size_t i = static_cast<std::size_t> (before) + 1; i < end; ++i)
        changes += out[i] != out[i - 1] ? 1 : 0;

    CHECK (changes <= beat / 8);
    CHECK (changes > beat / 80);
    CHECK (peak (out, before, before + beat - late) == Approx (0.5).margin (0.01));

    for (int j = before + beat; j < before + beat + 2000; ++j)
        REQUIRE (out[static_cast<std::size_t> (j)] == in[static_cast<std::size_t> (j)]);

    SECTION ("with all its bits and every sample it is the sound itself")
    {
        auto fine = glitch ({ { "mode", "crush" }, { "bits", 16 }, { "holdHz", 48000 }, { "on", 1 } });
        const auto plain = through (fine, in);

        for (std::size_t i = 0; i < in.size(); i += 5)
            CHECK (plain[i] == Approx (in[i]).margin (1.0 / 32768.0));
    }

    SECTION ("silence stays silence")
    {
        auto quiet = glitch ({ { "mode", "crush" }, { "bits", 4 }, { "holdHz", 6000 }, { "on", 1 } });
        CHECK (peak (through (quiet, std::vector<float> (5000, 0.0f)), 0, 5000) == 0.0);
    }
}

namespace
{
    double rms (const std::vector<float>& samples, int from, int to)
    {
        double sum = 0;

        for (int i = from; i < to; ++i)
            sum += static_cast<double> (samples[static_cast<std::size_t> (i)]) * samples[static_cast<std::size_t> (i)];

        return std::sqrt (sum / std::max (1, to - from));
    }

    // A line of the amount from one value to another over a stretch, in steps of 64 samples as the engine gives it
    std::vector<At> line (int from, int to, double a, double b)
    {
        std::vector<At> moves;

        for (int at = from; at < to; at += 64)
            moves.push_back ({ at, a + (b - a) * (at - from) / static_cast<double> (to - from) });

        moves.push_back ({ to, b });
        return moves;
    }
}

TEST_CASE ("the filter sweep is where its amount says: open at 0, closed at 1, evenly in pitch between")
{
    const int before = 704;
    const auto hiss = burst (0, before + beat + 3000, 0);
    const json set = { { "lowHz", 250 } };

    SECTION ("at 0 it does nothing at all")
    {
        auto open = made ("sweep", set);
        CHECK (open.effect->latencyFrames() == 0);
        CHECK (through (open, hiss) == hiss);
    }

    SECTION ("closing over a beat: noise gets duller and quieter, all the way, and is itself again after")
    {
        auto moves = line (before, before + beat, 0.0, 1.0);
        moves.push_back ({ before + beat, 0.0 });
        auto device = made ("sweep", set);
        const auto out = through (device, hiss, "amount", moves);

        for (int j = 0; j < before; j += 3)
            REQUIRE (out[static_cast<std::size_t> (j)] == hiss[static_cast<std::size_t> (j)]);

        // Nearly open it is nearly the sound itself; at the end what is left is what noise has under 250 Hz
        CHECK (rms (out, before, before + 1500) == Approx (rms (hiss, before, before + 1500)).epsilon (0.2));
        CHECK (rms (out, before + beat - 1500, before + beat) < 0.2 * rms (hiss, before, before + 1500));
        CHECK (crossings (out, before, before + 3000) > 8 * crossings (out, before + beat - 3000, before + beat));
        // And in between it is in between
        CHECK (crossings (out, before + 10500, before + 13500) < crossings (out, before, before + 3000));
        CHECK (crossings (out, before + 10500, before + 13500) > crossings (out, before + beat - 3000, before + beat));

        // Back at 0 it opens within a few milliseconds, and then it is out of the way
        CHECK (rms (out, before + beat + 480, before + beat + 1500) == Approx (rms (hiss, before + beat + 480, before + beat + 1500)).epsilon (0.1));

        for (int j = before + beat + 2000; j < before + beat + 3000; ++j)
            REQUIRE (out[static_cast<std::size_t> (j)] == hiss[static_cast<std::size_t> (j)]);

        // In blocks of any length it is the same
        auto other = made ("sweep", set);
        CHECK (through (other, hiss, "amount", moves, 53) == out);
    }

    SECTION ("opening: it begins dull and ends as the sound")
    {
        auto device = made ("sweep", set);
        const auto out = through (device, hiss, "amount", line (before, before + beat, 1.0, 0.0));
        CHECK (rms (out, before + 300, before + 1800) < 0.25 * rms (hiss, before + 300, before + 1800));
        CHECK (rms (out, before + beat - 1500, before + beat) == Approx (rms (hiss, before + beat - 1500, before + beat)).epsilon (0.2));
        CHECK (crossings (out, before + beat - 3000, before + beat) > 8 * crossings (out, before + 300, before + 3300));
    }

    SECTION ("a tone two octaves over where it is closed is 24 dB down; half way there the tone passes")
    {
        const auto in = tone (0, 2 * beat, 0, 1000.0);
        auto closed = made ("sweep", { { "lowHz", 250 }, { "amount", 1 } });
        const auto low = through (closed, in);
        CHECK (peak (low, 4000, 2 * beat) == Approx (0.5 * std::pow (10.0, -24.0 / 20.0)).margin (0.004));

        // Half way in pitch from 20 kHz to 250 Hz is about 2.2 kHz
        auto halfWay = made ("sweep", { { "lowHz", 250 }, { "amount", 0.5 } });
        const auto half = through (halfWay, in);
        CHECK (peak (half, 4000, 2 * beat) > 0.45);
        CHECK (peak (half, 4000, 2 * beat) < 0.6);
    }

    SECTION ("a jump of the amount is followed in a few milliseconds, and does not click")
    {
        const auto in = tone (0, beat, 0, 1000.0);
        auto device = made ("sweep", set);
        const auto out = through (device, in, "amount", { { 6000, 1.0 } });
        // Right at the jump it is still the sound
        CHECK (out[6000] == Approx (in[6000]).margin (0.02));
        double jump = 0;

        // From one sample to the next it never moves further than the tone itself does: 0.065
        for (std::size_t i = 5990; i < 6600; ++i)
            jump = std::max (jump, std::abs (static_cast<double> (out[i]) - out[i - 1]));

        CHECK (jump < 0.07);
        // And 10 ms on it is closed
        CHECK (peak (out, 6480, 12000) < 0.06);
    }

    SECTION ("nothing in it is not a number, whatever goes in")
    {
        auto odd = hiss;
        odd[900] = std::numeric_limits<float>::quiet_NaN();
        odd[901] = std::numeric_limits<float>::infinity();
        auto device = made ("sweep", { { "lowHz", 100 }, { "amount", 0.7 } });

        for (const auto sample : through (device, odd))
            REQUIRE (std::isfinite (sample));
    }
}
