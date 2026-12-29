// The effects that make space: the reverb and the delay.
#include "effects/delay.h"
#include "effects/dynamics.h"
#include "effects/effect.h"
#include "effects/reverb.h"
#include "project_commands.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <array>
#include <cmath>
#include <string>
#include <vector>

using Catch::Approx;
using json = nlohmann::json;

namespace
{
    const double pi = 3.14159265358979323846;

    double db (double factor) { return 20.0 * std::log10 (std::max (factor, 1.0e-15)); }

    std::unique_ptr<gk::Effect> effect (const std::string& type, const json& set, double rate, int channels = 2)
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

        auto made = gk::makeEffect (type);
        REQUIRE (made != nullptr);
        made->set (gk::Parameters (*table, values));
        made->prepare (rate, channels);
        return made;
    }

    struct Sides { std::vector<float> left, right; };

    void play (gk::Effect& e, Sides& sound, int block = 512)
    {
        for (std::size_t at = 0; at < sound.left.size(); at += static_cast<std::size_t> (block))
        {
            float* both[] = { sound.left.data() + at, sound.right.data() + at };
            e.process (both, 2, static_cast<int> (std::min<std::size_t> (static_cast<std::size_t> (block), sound.left.size() - at)));
        }
    }

    std::vector<float> noise (std::size_t frames, unsigned seed, float peak)
    {
        std::vector<float> all (frames);
        std::uint32_t state = seed * 2654435761u + 12345u;

        for (auto& sample : all)
        {
            state = state * 1664525u + 1013904223u;
            sample = (static_cast<float> (state >> 8) / 8388608.0f - 1.0f) * peak;
        }

        return all;
    }

    double rms (const std::vector<float>& samples, std::size_t from, std::size_t to)
    {
        double sum = 0;

        for (std::size_t i = from; i < to; ++i)
            sum += static_cast<double> (samples[i]) * samples[i];

        return std::sqrt (sum / static_cast<double> (to - from));
    }

    // How long a room takes to die away by 60 dB, read off what it makes of one click: the sound still to come is
    // added up from the end (Schroeder's way), and a straight line is laid through that from 5 to 35 dB down.
    double decayOf (const std::vector<float>& answer, double rate)
    {
        std::vector<double> toCome (answer.size());
        double sum = 0;

        for (std::size_t i = answer.size(); i-- > 0;)
        {
            sum += static_cast<double> (answer[i]) * answer[i];
            toCome[i] = sum;
        }

        double n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;

        for (std::size_t i = 0; i < answer.size(); ++i)
        {
            const auto down = 10.0 * std::log10 (std::max (toCome[i], 1.0e-300) / toCome[0]);

            if (down > -5.0)
                continue;

            if (down < -35.0)
                break;

            const auto t = static_cast<double> (i) / rate;
            n += 1; sx += t; sy += down; sxx += t * t; sxy += t * down;
        }

        const auto slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);   // dB a second
        return -60.0 / slope;
    }

    Sides click (std::size_t frames)
    {
        Sides sound { std::vector<float> (frames, 0.0f), std::vector<float> (frames, 0.0f) };
        sound.left[0] = sound.right[0] = 1.0f;
        return sound;
    }
}

//==============================================================================
// The reverb

TEST_CASE ("the reverb dies away in the time that is set")
{
    for (const double rate : { 44100.0, 96000.0 })
        for (const double size : { 0.0, 50.0, 100.0 })
            for (const double decay : { 0.5, 2.0, 8.0 })
            {
                auto made = effect ("reverb", { { "decaySeconds", decay }, { "sizePercent", size }, { "dampingPercent", 0 }, { "mixPercent", 100 }, { "preDelayMs", 0 } }, rate);
                auto sound = click (static_cast<std::size_t> (rate * decay * 1.6));
                play (*made, sound);
                INFO ("a decay of " << decay << " s at size " << size << " %, at " << rate << " Hz");
                CHECK (decayOf (sound.left, rate) == Approx (decay).epsilon (0.03));
                CHECK (decayOf (sound.right, rate) == Approx (decay).epsilon (0.03));
            }
}

TEST_CASE ("the reverb dies away evenly, and is gone when it should be")
{
    const double rate = 48000, decay = 1.5;
    auto made = effect ("reverb", { { "decaySeconds", decay }, { "dampingPercent", 0 }, { "mixPercent", 100 }, { "preDelayMs", 0 } }, rate);
    Sides sound { noise (static_cast<std::size_t> (rate * 6), 9, 0.5f), noise (static_cast<std::size_t> (rate * 6), 10, 0.5f) };

    // Noise for one second, then nothing
    for (std::size_t i = static_cast<std::size_t> (rate); i < sound.left.size(); ++i)
        sound.left[i] = sound.right[i] = 0.0f;

    play (*made, sound);
    const auto levelAt = [&] (double seconds) { const auto from = static_cast<std::size_t> (rate * seconds); return db (rms (sound.left, from, from + 2400)); };
    const auto start = levelAt (1.1);

    // Each half second takes the same number of dB: 60 dB over the decay time
    for (const double after : { 0.5, 1.0, 1.5, 2.0, 2.5 })
    {
        INFO (after << " s on");
        CHECK (levelAt (1.1 + after) - start == Approx (-60.0 * after / decay).margin (2.5));
    }

    // And in the end nothing at all is left
    CHECK (rms (sound.left, sound.left.size() - 4800, sound.left.size()) < 1.0e-7);
}

TEST_CASE ("damping: above its frequency the reverb dies away faster, by what is set")
{
    const double rate = 48000, decay = 3.0;

    for (const double damping : { 50.0, 80.0 })
    {
        auto made = effect ("reverb", { { "decaySeconds", decay }, { "dampingFrequencyHz", 2000 }, { "dampingPercent", damping }, { "mixPercent", 100 }, { "preDelayMs", 0 } }, rate);
        auto sound = click (static_cast<std::size_t> (rate * decay * 1.6));
        play (*made, sound);

        // The lows of it, well under the frequency, and the highs, well over it
        gk::dynamics::LowPass low;
        low.set (rate, 300);
        gk::dynamics::HighPass high;
        high.set (rate, 12000);
        gk::dynamics::HighPass::Kept keptLow[2], keptHigh[2];
        std::vector<float> lows (sound.left.size()), highs (sound.left.size());

        for (std::size_t i = 0; i < sound.left.size(); ++i)
        {
            lows[i] = static_cast<float> (low.pass (low.pass (sound.left[i], keptLow[0]), keptLow[1]));
            highs[i] = static_cast<float> (high.pass (high.pass (sound.left[i], keptHigh[0]), keptHigh[1]));
        }

        INFO ("damping " << damping << " %");
        CHECK (decayOf (lows, rate) == Approx (decay).epsilon (0.05));
        CHECK (decayOf (highs, rate) == Approx (decay * (1.0 - damping / 100.0)).epsilon (0.1));
    }
}

TEST_CASE ("the reverb's pre-delay, its mix, and where its first sound comes from")
{
    const double rate = 48000;

    SECTION ("nothing of the room before the pre-delay and the shortest way through it")
    {
        auto made = effect ("reverb", { { "preDelayMs", 100 }, { "mixPercent", 100 } }, rate);
        const auto shortest = static_cast<std::size_t> (dynamic_cast<gk::Reverb&> (*made).lengths().front());
        auto sound = click (48000);
        play (*made, sound);
        const std::size_t first = 4800 + shortest;
        bool silent = true;

        for (std::size_t i = 0; i < first; ++i)
            silent = silent && sound.left[i] == 0.0f && sound.right[i] == 0.0f;

        CHECK (silent);
        CHECK (sound.left[first] != 0.0f);
    }

    SECTION ("at a mix of 0 the sound is as it went in")
    {
        auto made = effect ("reverb", { { "mixPercent", 0 } }, rate);
        const Sides source { noise (9600, 11, 0.5f), noise (9600, 12, 0.5f) };
        auto sound = source;
        play (*made, sound);
        CHECK (sound.left == source.left);
        CHECK (sound.right == source.right);
    }

    SECTION ("in between, the sound and the room are added in those parts")
    {
        const json room = { { "mixPercent", 100 } }, some = { { "mixPercent", 25 } };
        auto all = effect ("reverb", room, rate);
        auto part = effect ("reverb", some, rate);
        const Sides source { noise (9600, 13, 0.5f), noise (9600, 14, 0.5f) };
        auto wet = source, mixed = source;
        play (*all, wet);
        play (*part, mixed);
        double worst = 0;

        for (std::size_t i = 0; i < source.left.size(); ++i)
            worst = std::max (worst, std::abs (mixed.left[i] - (0.75 * source.left[i] + 0.25 * wet.left[i])));

        CHECK (worst < 1.0e-6);
    }
}

TEST_CASE ("the reverb's two sides differ, and a sound on one side fills the room on both")
{
    const double rate = 48000;
    const auto frames = static_cast<std::size_t> (rate * 4);
    const auto alike = [] (const Sides& sound, std::size_t from)
    {
        double l = 0, r = 0, both = 0;

        for (std::size_t i = from; i < sound.left.size(); ++i)
        {
            l += static_cast<double> (sound.left[i]) * sound.left[i];
            r += static_cast<double> (sound.right[i]) * sound.right[i];
            both += static_cast<double> (sound.left[i]) * sound.right[i];
        }

        return both / std::sqrt (l * r);
    };

    // The same sound on both sides: a sound from the middle
    auto made = effect ("reverb", { { "mixPercent", 100 } }, rate);
    const auto same = noise (frames, 15, 0.5f);
    Sides middle { same, same };
    play (*made, middle);
    CHECK (std::abs (alike (middle, frames / 2)) < 0.1);
    CHECK (db (rms (middle.left, frames / 2, frames) / rms (middle.right, frames / 2, frames)) == Approx (0).margin (1.0));

    // And the two sides added up are not less for it: the room does not go away in mono
    std::vector<float> mono (frames);

    for (std::size_t i = 0; i < frames; ++i)
        mono[i] = 0.5f * (middle.left[i] + middle.right[i]);

    CHECK (db (rms (mono, frames / 2, frames) / rms (middle.left, frames / 2, frames)) == Approx (-3.0).margin (1.0));

    // A sound on the left alone
    made->reset();
    Sides left { same, std::vector<float> (frames, 0.0f) };
    play (*made, left);
    CHECK (db (rms (left.left, frames / 2, frames) / rms (left.right, frames / 2, frames)) == Approx (0).margin (1.5));
}

TEST_CASE ("how loud the reverb is")
{
    const double rate = 48000;
    const auto loudness = [&] (double decay, double size)
    {
        auto made = effect ("reverb", { { "decaySeconds", decay }, { "sizePercent", size }, { "mixPercent", 100 } }, rate);
        const auto frames = static_cast<std::size_t> (rate * (decay * 2 + 2));
        Sides sound { noise (frames, 3, 0.5f), noise (frames, 4, 0.5f) };
        const auto in = rms (sound.left, 0, frames);
        play (*made, sound);
        return db (rms (sound.left, frames - 96000, frames) / in);
    };

    // At the default settings a steady sound comes out of the room about as loud as it went in
    CHECK (loudness (2.0, 50) == Approx (0).margin (0.5));
    // A room that holds its sound four times as long holds four times as much of it: 6 dB
    CHECK (loudness (8.0, 50) - loudness (2.0, 50) == Approx (6.0).margin (1.0));
    CHECK (loudness (0.5, 50) - loudness (2.0, 50) == Approx (-6.0).margin (3.0));
    // And a smaller one is louder for the same decay
    CHECK (loudness (2.0, 0) > loudness (2.0, 100) + 3.0);
}

TEST_CASE ("the reverb's lines: each a prime number of samples, longer with the size")
{
    for (const double rate : { 44100.0, 48000.0, 96000.0, 192000.0 })
    {
        std::array<int, gk::Reverb::lines> before {};

        for (const double size : { 0.0, 50.0, 100.0 })
        {
            auto made = effect ("reverb", { { "sizePercent", size } }, rate);
            const auto lengths = dynamic_cast<gk::Reverb&> (*made).lengths();

            for (std::size_t i = 0; i < lengths.size(); ++i)
            {
                bool prime = lengths[i] > 1;

                for (int d = 2; d * d <= lengths[i]; ++d)
                    prime = prime && lengths[i] % d != 0;

                CHECK (prime);
                CHECK (lengths[i] > before[i]);

                if (i > 0)
                    CHECK (lengths[i] > lengths[i - 1]);
            }

            const auto scale = 0.25 + 0.75 * size / 100.0;
            CHECK (lengths.front() == Approx (0.030 * scale * rate).epsilon (0.02));
            CHECK (lengths.back() == Approx (0.110 * scale * rate).epsilon (0.02));
            before = lengths;
        }
    }
}

//==============================================================================
// The delay

namespace
{
    gk::Delay& asDelay (gk::Effect& e) { return dynamic_cast<gk::Delay&> (e); }
}

TEST_CASE ("the delay's time: a note value at the tempo, or milliseconds")
{
    CHECK (gk::Delay::quarterNotes ("1/2") == 2.0);
    CHECK (gk::Delay::quarterNotes ("1/4") == 1.0);
    CHECK (gk::Delay::quarterNotes ("1/8") == 0.5);
    CHECK (gk::Delay::quarterNotes ("1/16") == 0.25);
    CHECK (gk::Delay::quarterNotes ("1/32") == 0.125);
    CHECK (gk::Delay::quarterNotes ("1/4 dotted") == 1.5);
    CHECK (gk::Delay::quarterNotes ("1/8 dotted") == 0.75);
    CHECK (gk::Delay::quarterNotes ("1/8 triplet") == Approx (1.0 / 3.0));
    CHECK (gk::Delay::quarterNotes ("1/3") == 0.0);
    CHECK (gk::Delay::quarterNotes ("1/8 swung") == 0.0);

    // Every note value the protocol offers is one it knows
    for (const auto& row : (*gk::bundledEffect ("delay"))["parameters"])
        if (row["id"] == "note")
            for (const auto& note : row["choices"])
                CHECK (gk::Delay::quarterNotes (note.get<std::string>()) > 0.0);

    const double rate = 48000;
    struct Case { const char* note; double bpm; int samples; };

    for (const auto& one : { Case { "1/4", 120, 24000 }, Case { "1/8", 120, 12000 }, Case { "1/8 triplet", 120, 8000 }, Case { "1/4 dotted", 90, 48000 },
                             Case { "1/16", 100, 7200 }, Case { "1/2", 20, 288000 }, Case { "1/32", 999, 360 } })
    {
        auto made = effect ("delay", { { "note", one.note } }, rate);
        made->tempo (one.bpm);
        INFO (one.note << " at " << one.bpm);
        CHECK (asDelay (*made).timeInSamples() == one.samples);
    }

    // Until it is told a tempo: 120
    auto made = effect ("delay", json::object(), rate);
    CHECK (asDelay (*made).timeInSamples() == 24000);
    // A tempo that is no tempo is not taken
    made->tempo (0);
    made->tempo (std::nan (""));
    CHECK (asDelay (*made).timeInSamples() == 24000);

    // Not following the tempo: the time in milliseconds, whatever the tempo
    auto free = effect ("delay", { { "sync", false }, { "timeMs", 333.3 } }, rate);
    free->tempo (77);
    CHECK (asDelay (*free).timeInSamples() == 15998);   // 15998.4, to the nearest sample
}

TEST_CASE ("the delay's echoes are the sound itself, at their places, each quieter by the feedback")
{
    const double rate = 48000;
    const int time = 12000;
    const auto source = noise (1000, 21, 0.5f);

    for (const double feedback : { 0.0, 50.0, 95.0 })
    {
        auto made = effect ("delay", { { "sync", false }, { "timeMs", 250 }, { "feedbackPercent", feedback }, { "mixPercent", 100 } }, rate);
        Sides sound { std::vector<float> (60000, 0.0f), std::vector<float> (60000, 0.0f) };

        for (std::size_t i = 0; i < source.size(); ++i)
        {
            sound.left[i] = source[i];
            sound.right[i] = -0.5f * source[i];
        }

        play (*made, sound, 333);
        double worst = 0;

        for (std::size_t i = 0; i < sound.left.size(); ++i)
        {
            const auto echo = i / static_cast<std::size_t> (time);   // which echo this is in: none, the first, …
            const auto within = i % static_cast<std::size_t> (time);
            const auto expected = echo >= 1 && within < source.size() ? std::pow (feedback / 100.0, static_cast<double> (echo - 1)) * source[within] : 0.0;
            worst = std::max ({ worst, std::abs (sound.left[i] - expected), std::abs (sound.right[i] + 0.5 * expected) });
        }

        INFO ("feedback " << feedback << " %");
        CHECK (worst < 1.0e-6);
    }

    SECTION ("the first echo is the sound to the last bit")
    {
        auto made = effect ("delay", { { "sync", false }, { "timeMs", 250 }, { "feedbackPercent", 0 }, { "mixPercent", 100 } }, rate);
        Sides sound { std::vector<float> (24000, 0.0f), std::vector<float> (24000, 0.0f) };
        std::copy (source.begin(), source.end(), sound.left.begin());
        play (*made, sound);
        CHECK (std::equal (source.begin(), source.end(), sound.left.begin() + time));
    }

    SECTION ("at a mix of 0 the sound is as it went in, and in between both are added in those parts")
    {
        auto none = effect ("delay", { { "mixPercent", 0 } }, rate);
        const Sides in { noise (30000, 22, 0.5f), noise (30000, 23, 0.5f) };
        auto sound = in;
        play (*none, sound);
        CHECK (sound.left == in.left);
        CHECK (sound.right == in.right);

        auto some = effect ("delay", { { "sync", false }, { "timeMs", 100 }, { "feedbackPercent", 0 }, { "mixPercent", 25 } }, rate);
        sound = in;
        play (*some, sound);
        double worst = 0;

        for (std::size_t i = 4800; i < in.left.size(); ++i)
            worst = std::max (worst, std::abs (sound.left[i] - (0.75 * in.left[i] + 0.25 * in.left[i - 4800])));

        CHECK (worst < 1.0e-6);
    }
}

TEST_CASE ("ping-pong: the echoes come from the left and the right in turn")
{
    const double rate = 48000;
    const std::size_t time = 6000;
    auto made = effect ("delay", { { "sync", false }, { "timeMs", 125 }, { "feedbackPercent", 50 }, { "pingPong", true }, { "mixPercent", 100 } }, rate);
    Sides sound { std::vector<float> (48000, 0.0f), std::vector<float> (48000, 0.0f) };
    sound.left[0] = 0.8f;    // more on the left than on the right: both go in as one
    sound.right[0] = 0.4f;
    play (*made, sound);

    for (std::size_t echo = 1; echo <= 6; ++echo)
    {
        const auto expected = 0.6 * std::pow (0.5, static_cast<double> (echo - 1));
        const auto& here = echo % 2 == 1 ? sound.left : sound.right;
        const auto& there = echo % 2 == 1 ? sound.right : sound.left;
        INFO ("echo " << echo);
        CHECK (here[echo * time] == Approx (expected).margin (1.0e-6));
        CHECK (there[echo * time] == 0.0f);
    }

    // With one channel there are no sides to go between
    auto mono = effect ("delay", { { "sync", false }, { "timeMs", 125 }, { "feedbackPercent", 50 }, { "pingPong", true }, { "mixPercent", 100 } }, rate, 1);
    std::vector<float> one (24000, 0.0f);
    one[0] = 1.0f;
    float* channel[] = { one.data() };
    mono->process (channel, 1, 24000);
    CHECK (one[time] == 1.0f);
    CHECK (one[2 * time] == 0.5f);
}

TEST_CASE ("the delay's cuts make each echo thinner and duller than the one before")
{
    const double rate = 48000;
    const std::size_t time = 24000;
    const auto levelOf = [&] (const std::vector<float>& samples, double hz, std::size_t from)
    {
        double sine = 0, cosine = 0;
        const std::size_t count = 9600;

        for (std::size_t i = 0; i < count; ++i)
        {
            const auto turn = 2.0 * pi * hz * static_cast<double> (from + i) / rate;
            sine += samples[from + i] * std::sin (turn);
            cosine += samples[from + i] * std::cos (turn);
        }

        return db (2.0 * std::sqrt (sine * sine + cosine * cosine) / static_cast<double> (count));
    };

    struct Case { double hz, lowCut, highCut; };

    for (const auto& one : { Case { 100, 400, 20000 }, Case { 8000, 20, 2000 }, Case { 1000, 400, 4000 } })
    {
        auto made = effect ("delay", { { "sync", false }, { "timeMs", 500 }, { "feedbackPercent", 80 }, { "lowCutHz", one.lowCut }, { "highCutHz", one.highCut }, { "mixPercent", 100 } }, rate);
        // A tone for 0.4 s, and its echoes
        Sides sound { std::vector<float> (4 * time, 0.0f), std::vector<float> (4 * time, 0.0f) };

        for (std::size_t i = 0; i < 19200; ++i)
            sound.left[i] = sound.right[i] = static_cast<float> (0.5 * std::sin (2.0 * pi * one.hz * static_cast<double> (i) / rate) * std::min (1.0, std::min (i, 19200 - i) / 480.0));

        const auto in = levelOf (sound.left, one.hz, 4800);
        play (*made, sound);

        gk::dynamics::HighPass lowCut;
        lowCut.set (rate, one.lowCut);
        gk::dynamics::LowPass highCut;
        highCut.set (rate, one.highCut);
        const auto once = (one.lowCut > 20 ? db (lowCut.gainAt (one.hz, rate)) : 0.0) + (one.highCut < 20000 ? db (highCut.gainAt (one.hz, rate)) : 0.0);

        INFO ("a tone at " << one.hz << " Hz, cuts at " << one.lowCut << " and " << one.highCut);
        CHECK (levelOf (sound.left, one.hz, time + 4800) - in == Approx (once).margin (0.1));
        CHECK (levelOf (sound.left, one.hz, 2 * time + 4800) - in == Approx (2 * once + db (0.8)).margin (0.2));
        CHECK (levelOf (sound.left, one.hz, 3 * time + 4800) - in == Approx (3 * once + 2 * db (0.8)).margin (0.3));
    }
}

TEST_CASE ("when the tempo changes, the echoes move to the new time without a click")
{
    const double rate = 48000;
    auto made = effect ("delay", { { "note", "1/8" }, { "feedbackPercent", 0 }, { "mixPercent", 100 } }, rate);
    made->tempo (120);

    // A steady low tone, so that any jump would show
    const std::size_t frames = 96000, change = 48000, block = 480;
    Sides sound { std::vector<float> (frames), std::vector<float> (frames) };

    for (std::size_t i = 0; i < frames; ++i)
        sound.left[i] = sound.right[i] = static_cast<float> (0.5 * std::sin (2.0 * pi * 100.0 * static_cast<double> (i) / rate));

    const auto source = sound.left;

    for (std::size_t at = 0; at < frames; at += block)
    {
        made->tempo (at < change ? 120.0 : 90.0);
        float* both[] = { sound.left.data() + at, sound.right.data() + at };
        made->process (both, 2, static_cast<int> (block));
    }

    // Before the change: an eighth at 120, which is 12000 samples. From 30 ms after it: an eighth at 90, 16000.
    const std::size_t fade = 1440;
    double before = 0, after = 0, largestStep = 0;

    for (std::size_t i = 12000; i < change; ++i)
        before = std::max (before, std::abs (static_cast<double> (sound.left[i]) - source[i - 12000]));

    for (std::size_t i = change + fade + 1; i < frames; ++i)
        after = std::max (after, std::abs (static_cast<double> (sound.left[i]) - source[i - 16000]));

    for (std::size_t i = 12001; i < frames; ++i)
        largestStep = std::max (largestStep, std::abs (static_cast<double> (sound.left[i]) - sound.left[i - 1]));

    CHECK (before == 0.0);
    CHECK (after == 0.0);
    // The tone itself moves by 0.0065 from one sample to the next at the most. Fading from one echo to the other
    // adds at the most a full swing over the 30 ms.
    CHECK (largestStep < 0.0065 + 1.0 / fade + 1.0e-4);

    // A change in the middle of a fade waits for the fade to end, and then goes where the tempo is by then
    made->tempo (60);
    float* both[] = { sound.left.data(), sound.right.data() };
    made->process (both, 2, 100);
    made->tempo (150);
    made->process (both, 2, 2000);
    made->process (both, 2, 2000);
    CHECK (asDelay (*made).timeInSamples() == 9600);
}

TEST_CASE ("the delay holds as long a time as it offers, and stays within numbers at the most feedback")
{
    const double rate = 44100;
    auto made = effect ("delay", { { "note", "1/2" }, { "feedbackPercent", 95 }, { "mixPercent", 100 } }, rate);
    made->tempo (20);
    const auto time = static_cast<std::size_t> (6 * rate);
    Sides sound { std::vector<float> (time * 3 + 10, 0.0f), std::vector<float> (time * 3 + 10, 0.0f) };
    sound.left[5] = 1.0f;
    play (*made, sound, 4096);
    CHECK (sound.left[time + 5] == 1.0f);
    CHECK (sound.left[2 * time + 5] == Approx (0.95).margin (1.0e-6));
    CHECK (sound.left[3 * time + 5] == Approx (0.9025).margin (1.0e-6));

    // A tempo slower than any the song can have: the longest time it has
    made->tempo (5);
    CHECK (asDelay (*made).timeInSamples() == static_cast<int> (time));

    // Loud noise for ten seconds at a short time and the most feedback: it adds up, to no more than 20 times
    auto loud = effect ("delay", { { "sync", false }, { "timeMs", 1 }, { "feedbackPercent", 95 }, { "mixPercent", 100 } }, rate);
    Sides much { noise (441000, 24, 1.0f), noise (441000, 25, 1.0f) };
    play (*loud, much);
    float highest = 0;

    for (const auto sample : much.left)
        highest = std::max (highest, std::abs (sample));

    CHECK (highest < 20.0f);
}
