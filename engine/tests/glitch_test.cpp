// The glitch and the filter sweep: what each does to a sound that begins after silence, measured on the effect by itself.
#include "effects/effect.h"
#include "project_commands.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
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

    std::unique_ptr<gk::Effect> made (const std::string& type, const json& set, int channels = 1);

    std::unique_ptr<gk::Effect> glitch (const json& set, int channels = 1)
    {
        auto one = made ("glitch", set, channels);
        // What it does comes out 4 ms late, which it says: 192 samples
        REQUIRE (one->latencyFrames() == 192);
        return one;
    }

    std::unique_ptr<gk::Effect> made (const std::string& type, const json& set, int channels)
    {
        const auto* table = gk::bundledEffect (type);
        REQUIRE (table != nullptr);
        json values = json::object();

        for (const auto& row : (*table)["parameters"])
            values[row["id"].get<std::string>()] = row["default"];

        for (const auto& [id, value] : set.items())
        {
            REQUIRE (values.contains (id));
            values[id] = value;
        }

        auto one = gk::makeEffect (type);
        REQUIRE (one != nullptr);
        one->set (gk::Parameters (*table, values));
        one->prepare (rate, channels);
        one->tempo (120);
        return one;
    }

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

    // How late the glitch is: what the tests with two sides take off by hand
    const int late = 192;

    // What comes out, put back in its place as the engine does for an effect that is late
    std::vector<float> through (gk::Effect& e, std::vector<float> mono, int block = 512)
    {
        const auto by = e.latencyFrames();
        mono.resize (mono.size() + static_cast<std::size_t> (by), 0.0f);

        for (std::size_t at = 0; at < mono.size(); at += static_cast<std::size_t> (block))
        {
            float* channels[] = { mono.data() + at };
            e.process (channels, 1, static_cast<int> (std::min (mono.size() - at, static_cast<std::size_t> (block))));
        }

        mono.erase (mono.begin(), mono.begin() + by);
        return mono;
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

TEST_CASE ("the glitch repeats the first slice of a sound for as long as sound goes in, and is silent otherwise")
{
    // A sixteenth at 120 is 6000 samples; the fades at a pass's ends are 2 ms, 96 samples
    const int slice = 6000, fade = 96, before = 1000;
    const auto in = burst (before, beat, 5000);
    const auto out = through (*glitch ({ { "mode", "repeat" }, { "slice", "1/16" } }), in);

    // Nothing before the sound
    CHECK (peak (out, 0, before) == 0.0);

    // The first pass is the sound itself, fading out over its last 2 ms
    for (int j = 0; j < slice - fade; j += 7)
        CHECK (out[static_cast<std::size_t> (before + j)] == in[static_cast<std::size_t> (before + j)]);

    CHECK (std::abs (out[static_cast<std::size_t> (before + slice - 1)]) == Approx (std::abs (in[static_cast<std::size_t> (before + slice - 1)]) / fade).margin (1.0e-6));

    // The three passes after it are the first slice again, and not what went in there
    for (int pass = 1; pass < 4; ++pass)
    {
        for (int j = fade; j < slice - fade; j += 11)
            CHECK (out[static_cast<std::size_t> (before + pass * slice + j)] == in[static_cast<std::size_t> (before + j)]);

        // Each begins in a fade, so the seam does not click
        CHECK (std::abs (out[static_cast<std::size_t> (before + pass * slice)]) < 0.01);
    }

    // The sound that went in is over, and with it the repeat: there is no tail
    CHECK (peak (out, before + beat - 2 * fade, before + beat - fade) > 0.1);
    CHECK (peak (out, before + beat, static_cast<int> (out.size())) == 0.0);

    SECTION ("a sound that ends in the middle of a pass: the repeat ends there too, in a fade of 2 ms")
    {
        // 3000 samples short of the beat: half a slice into the fourth pass
        const auto shortIn = burst (before, beat - 3000, 5000);
        const auto heard = through (*glitch ({ { "mode", "repeat" }, { "slice", "1/16" } }), shortIn);
        const auto end = before + beat - 3000;
        // Up to 2 ms before the end it is the slice as it is
        CHECK (heard[static_cast<std::size_t> (end - fade - 1)] == shortIn[static_cast<std::size_t> (before + 3000 - fade - 1)]);
        // Then it falls in a straight line to nothing
        CHECK (heard[static_cast<std::size_t> (end - fade / 2)] == Approx (0.5 * shortIn[static_cast<std::size_t> (before + 3000 - fade / 2)]).margin (0.02));
        CHECK (std::abs (heard[static_cast<std::size_t> (end - 1)]) < 0.01);
        CHECK (peak (heard, end, static_cast<int> (heard.size())) == 0.0);
    }

    SECTION ("it is the same in blocks of any length")
    {
        CHECK (through (*glitch ({ { "mode", "repeat" }, { "slice", "1/16" } }), in, 37) == out);
        CHECK (through (*glitch ({ { "mode", "repeat" }, { "slice", "1/16" } }), in, 4096) == out);
    }

    SECTION ("the slice is a note value at the tempo of the song")
    {
        auto slow = glitch ({ { "mode", "repeat" }, { "slice", "1/16" } });
        slow->tempo (60);
        const auto heard = through (*slow, in);

        // At 60 a sixteenth is 12000 samples: the second 6000 are still the sound itself
        for (int j = slice; j < 2 * slice - fade; j += 13)
            CHECK (heard[static_cast<std::size_t> (before + j)] == in[static_cast<std::size_t> (before + j)]);

        for (int j = fade; j < slice; j += 13)
            CHECK (heard[static_cast<std::size_t> (before + 2 * slice + j)] == in[static_cast<std::size_t> (before + j)]);
    }

    SECTION ("a sound that begins after silence is a new beginning, with a slice of its own")
    {
        auto twice = in;
        const auto second = burst (0, beat, 2000, 9);
        twice.insert (twice.end(), second.begin(), second.end());
        const auto heard = through (*glitch ({ { "mode", "repeat" }, { "slice", "1/8" } }), twice);
        const auto start = static_cast<int> (in.size());

        for (int j = fade; j < 12000 - fade; j += 17)
            CHECK (heard[static_cast<std::size_t> (start + 12000 + j)] == second[static_cast<std::size_t> (j)]);
    }

    SECTION ("both sides are one sound: the repeat begins where either does")
    {
        auto two = glitch ({ { "mode", "repeat" }, { "slice", "1/16" } }, 2);
        auto left = in;
        // The right side begins half a slice later
        std::vector<float> right (in.size(), 0.0f);
        std::copy (in.begin() + before, in.begin() + before + beat - 3000, right.begin() + before + 3000);
        const auto rightIn = right;
        left.resize (left.size() + late, 0.0f);
        right.resize (right.size() + late, 0.0f);
        float* channels[] = { left.data(), right.data() };
        two->process (channels, 2, static_cast<int> (left.size()));
        left.erase (left.begin(), left.begin() + late);
        right.erase (right.begin(), right.begin() + late);
        CHECK (left == out);

        for (int j = 3000 + fade; j < slice - fade; j += 19)
            CHECK (right[static_cast<std::size_t> (before + 2 * slice + j)] == rightIn[static_cast<std::size_t> (before + j)]);
    }
}

TEST_CASE ("the glitch stops a sound like a tape: its pitch falls to nothing over a number of beats")
{
    // A tone of 1000 Hz for two beats; the tape stops over one
    const int before = 500;
    const auto in = tone (before, 2 * beat, 4000, 1000.0);
    const auto out = through (*glitch ({ { "mode", "tapeStop" }, { "stopBeats", 1 } }), in);

    CHECK (peak (out, 0, before) == 0.0);
    // It begins as the sound itself
    CHECK (out[static_cast<std::size_t> (before)] == in[static_cast<std::size_t> (before)]);
    CHECK (out[static_cast<std::size_t> (before + 20)] == Approx (in[static_cast<std::size_t> (before + 20)]).margin (0.01));

    // The speed falls in a straight line: over the first quarter it is 0.875 of what it was on average, over the
    // third quarter 0.375. A tone crosses zero twice a cycle: 1000 Hz for an eighth of a second are 250 crossings.
    CHECK (crossings (out, before, before + beat / 4) == Approx (0.875 * 250).margin (4));
    CHECK (crossings (out, before + beat / 2, before + 3 * beat / 4) == Approx (0.375 * 250).margin (4));
    // It is as loud for most of the way, and fades where it is nearly still
    CHECK (peak (out, before + beat / 2, before + 3 * beat / 4) == Approx (0.5).margin (0.01));
    CHECK (peak (out, before + beat - 240, before + beat) < 0.06);

    // Then it stands still, though the sound goes on going in
    CHECK (peak (out, before + beat, static_cast<int> (out.size())) == 0.0);

    SECTION ("it is the same in blocks of any length, and nothing in it is not a number")
    {
        CHECK (through (*glitch ({ { "mode", "tapeStop" }, { "stopBeats", 1 } }), in, 61) == out);

        for (const auto sample : out)
            REQUIRE (std::isfinite (sample));
    }

    SECTION ("the next sound after silence is played from the start again")
    {
        auto twice = in;
        const auto second = tone (0, beat, 100, 1000.0);
        twice.insert (twice.end(), second.begin(), second.end());
        const auto heard = through (*glitch ({ { "mode", "tapeStop" }, { "stopBeats", 1 } }), twice);
        const auto start = static_cast<int> (in.size());
        CHECK (heard[static_cast<std::size_t> (start)] == second[0]);
        CHECK (crossings (heard, start, start + beat / 4) == Approx (0.875 * 250).margin (4));
    }

    SECTION ("a stop that would take longer than it can keep is as long as it can keep")
    {
        // Eight beats at 20 are 24 seconds: it keeps 8, so it stops over 16
        auto slow = glitch ({ { "mode", "tapeStop" }, { "stopBeats", 8 } });
        slow->tempo (20);
        const auto longIn = tone (100, static_cast<int> (17 * rate), 0, 200.0);
        const auto heard = through (*slow, longIn, 4096);
        CHECK (peak (heard, static_cast<int> (8 * rate), static_cast<int> (9 * rate)) > 0.4);
        CHECK (peak (heard, static_cast<int> (16.2 * rate), static_cast<int> (17 * rate)) == 0.0);
    }
}

TEST_CASE ("the glitch makes a sound coarse: few bits, and each sample held for several")
{
    const auto in = tone (300, beat, 2000, 220.0);
    // Four bits are sixteen levels: steps of an eighth. 6000 Hz at 48000 is every eighth sample.
    const auto out = through (*glitch ({ { "mode", "crush" }, { "bits", 4 }, { "holdHz", 6000 } }), in);

    CHECK (peak (out, 0, 300) == 0.0);

    for (std::size_t i = 300; i < 300 + static_cast<std::size_t> (beat); ++i)
        REQUIRE (std::abs (out[i] * 8.0f - std::round (out[i] * 8.0f)) < 1.0e-6f);

    // Held: in a stretch of eight samples there is one value, and the next stretch has its own
    int changes = 0;

    for (std::size_t i = 301; i < 300 + static_cast<std::size_t> (beat); ++i)
        changes += out[i] != out[i - 1] ? 1 : 0;

    CHECK (changes <= beat / 8);
    CHECK (changes > beat / 80);
    CHECK (peak (out, 300, 300 + beat) == Approx (0.5).margin (0.01));
    // Nothing goes in any more: nothing comes out, from one hold later on
    CHECK (peak (out, 300 + beat + 8, static_cast<int> (out.size())) == 0.0);

    SECTION ("with all its bits and every sample it is the sound itself")
    {
        const auto plain = through (*glitch ({ { "mode", "crush" }, { "bits", 16 }, { "holdHz", 48000 } }), in);

        for (std::size_t i = 0; i < in.size(); i += 5)
            CHECK (plain[i] == Approx (in[i]).margin (1.0 / 32768.0));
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
}

TEST_CASE ("the filter sweep closes over its beats from where a sound begins, or opens")
{
    const int before = 700;
    const auto hiss = burst (before, beat, 3000);

    SECTION ("closing: noise gets duller and quieter, all the way")
    {
        const auto out = through (*made ("sweep", { { "direction", "close" }, { "beats", 1 }, { "lowHz", 250 } }), hiss);
        CHECK (peak (out, 0, before) == 0.0);
        // Open, it is nearly the sound itself; at the end what is left is what noise has under 250 Hz
        CHECK (rms (out, before, before + 1500) == Approx (rms (hiss, before, before + 1500)).epsilon (0.2));
        CHECK (rms (out, before + beat - 1500, before + beat) < 0.2 * rms (hiss, before, before + 1500));
        CHECK (crossings (out, before, before + 3000) > 8 * crossings (out, before + beat - 3000, before + beat));
        // And in between it is in between
        CHECK (crossings (out, before + 10500, before + 13500) < crossings (out, before, before + 3000));
        CHECK (crossings (out, before + 10500, before + 13500) > crossings (out, before + beat - 3000, before + beat));
        // In blocks of any length it is the same
        CHECK (through (*made ("sweep", { { "direction", "close" }, { "beats", 1 }, { "lowHz", 250 } }), hiss, 53) == out);
    }

    SECTION ("opening: it begins dull and ends as the sound")
    {
        const auto out = through (*made ("sweep", { { "direction", "open" }, { "beats", 1 }, { "lowHz", 250 } }), hiss);
        CHECK (rms (out, before, before + 1500) < 0.25 * rms (hiss, before, before + 1500));
        CHECK (rms (out, before + beat - 1500, before + beat) == Approx (rms (hiss, before + beat - 1500, before + beat)).epsilon (0.2));
        CHECK (crossings (out, before + beat - 3000, before + beat) > 8 * crossings (out, before, before + 3000));
    }

    SECTION ("where it is moves evenly in pitch, over beats at the song's tempo")
    {
        // A tone of 1000 Hz for two beats. Closed at 250 Hz the filter is two octaves under it: 24 dB down,
        // from the end of the first beat on.
        const auto in = tone (before, 2 * beat, 2000, 1000.0);
        const auto closed = through (*made ("sweep", { { "direction", "close" }, { "beats", 1 }, { "lowHz", 250 } }), in);
        CHECK (peak (closed, before, before + 2000) == Approx (0.5).margin (0.03));
        CHECK (peak (closed, before + beat + 2000, before + 2 * beat) == Approx (0.5 * std::pow (10.0, -24.0 / 20.0)).margin (0.004));
        // Half way through the beat it is at about 2.2 kHz, and the tone is as it was
        CHECK (peak (closed, before + beat / 2 - 500, before + beat / 2) > 0.45);

        // At 60 a beat is twice as long: after the same time it is half way, at about 2.2 kHz, and the tone passes
        auto slow = made ("sweep", { { "direction", "close" }, { "beats", 1 }, { "lowHz", 250 } });
        slow->tempo (60);
        const auto half = through (*slow, in);
        CHECK (peak (half, before + beat - 1000, before + beat) > 0.4);
    }

    SECTION ("the next sound after silence begins it again, and it stays where it got to until then")
    {
        auto twice = burst (before, 2 * beat, 1000);
        const auto second = burst (0, beat, 500, 11);
        twice.insert (twice.end(), second.begin(), second.end());
        const auto out = through (*made ("sweep", { { "direction", "close" }, { "beats", 1 }, { "lowHz", 250 } }), twice);
        // The first sound is two beats long: through the second beat it stays closed
        CHECK (rms (out, before + beat + 3000, before + 2 * beat) < 0.2 * rms (twice, before, before + 1500));
        // The second sound begins open again
        const auto start = before + 2 * beat + 1000;
        CHECK (rms (out, start, start + 1500) == Approx (rms (twice, start, start + 1500)).epsilon (0.2));
    }
}

