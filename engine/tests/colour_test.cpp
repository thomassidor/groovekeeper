// The effects that work above the song's sample rate: the saturation and the limiter.
#include "effects/effect.h"
#include "effects/oversampling.h"
#include "project_commands.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <vector>

using Catch::Approx;
using json = nlohmann::json;

namespace
{
    const double pi = 3.14159265358979323846;

    double db (double factor) { return 20.0 * std::log10 (std::max (factor, 1.0e-15)); }
    double amount (double decibels) { return std::pow (10.0, decibels / 20.0); }

    std::unique_ptr<gk::Effect> effect (const std::string& type, const json& set, double rate, int channels = 1)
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

    std::vector<float> tone (double levelDb, double hz, double seconds, double rate, double phase = 0)
    {
        std::vector<float> all (static_cast<std::size_t> (seconds * rate));

        for (std::size_t i = 0; i < all.size(); ++i)
            all[i] = static_cast<float> (amount (levelDb) * std::sin (2.0 * pi * hz * static_cast<double> (i) / rate + phase));

        return all;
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

    void play (gk::Effect& e, std::vector<float>& mono, int block = 512)
    {
        for (std::size_t at = 0; at < mono.size(); at += static_cast<std::size_t> (block))
        {
            float* channel[] = { mono.data() + at };
            e.process (channel, 1, static_cast<int> (std::min<std::size_t> (static_cast<std::size_t> (block), mono.size() - at)));
        }
    }

    double peakOf (const std::vector<float>& samples, std::size_t from = 0)
    {
        double peak = 0;

        for (std::size_t i = from; i < samples.size(); ++i)
            peak = std::max (peak, static_cast<double> (std::abs (samples[i])));

        return peak;
    }

    // How loud the part of a sound at one frequency is, as the peak of that tone, over `count` samples from `from`
    double toneIn (const std::vector<float>& samples, double hz, double rate, std::size_t from, std::size_t count)
    {
        double sine = 0, cosine = 0;

        for (std::size_t i = 0; i < count; ++i)
        {
            const auto turn = 2.0 * pi * hz * static_cast<double> (i) / rate;
            sine += samples[from + i] * std::sin (turn);
            cosine += samples[from + i] * std::cos (turn);
        }

        return 2.0 * std::sqrt (sine * sine + cosine * cosine) / static_cast<double> (count);
    }

    // Everything below 20 kHz in a bent tone that is neither the tone nor one of its overtones, added up, against
    // the tone. The tone has a whole number of waves in a second, so each of them falls on a frequency of its own.
    double foldedBackDb (const std::vector<float>& heard, double hz, double rate)
    {
        const auto second = static_cast<std::size_t> (rate);
        std::vector<bool> overtone (second, false), seen (second, false);

        for (int k = 1; k * hz < rate / 2; k += 2)
            overtone[static_cast<std::size_t> (k * hz)] = true;

        double sum = 0;

        // The overtones the curve makes are the odd ones. Those above half the rate land here:
        for (int k = 1; k < 2000; k += 2)
        {
            auto lands = std::fmod (k * hz, rate);

            if (lands > rate / 2)
                lands = rate - lands;

            const auto at = static_cast<std::size_t> (std::llround (lands));

            if (at == 0 || at >= 20000 || overtone[at] || seen[at])
                continue;

            seen[at] = true;
            const auto level = toneIn (heard, static_cast<double> (at), rate, second, second);
            sum += level * level;
        }

        const auto fundamental = toneIn (heard, hz, rate, second, second);
        return 10.0 * std::log10 (std::max (sum, 1.0e-30) / (fundamental * fundamental));
    }
}

//==============================================================================
// The saturation

TEST_CASE ("quiet sound passes the saturation as it is, 76 samples late")
{
    for (const double rate : { 44100.0, 48000.0, 96000.0 })
    {
        auto made = effect ("saturation", { { "driveDb", 0 } }, rate);
        REQUIRE (made->latencyFrames() == 76);
        REQUIRE (gk::Oversampler::latencyFrames() == 76);
        const auto second = static_cast<std::size_t> (rate);

        // 60 dB under full scale the curve is a straight line
        for (const double hz : { 20.0, 100.0, 1000.0, 5000.0, 10000.0, 15000.0, 18000.0, 20000.0 })
        {
            made->reset();
            auto heard = tone (-60, hz, 2.0, rate);
            play (*made, heard);
            INFO (hz << " Hz at " << rate << " Hz");
            CHECK (db (toneIn (heard, hz, rate, second, second)) == Approx (-60).margin (0.02));
        }

        // And sample by sample it is what went in, that much later
        made->reset();
        const auto source = tone (-60, 1000, 0.5, rate);
        auto heard = source;
        play (*made, heard);
        double worst = 0;

        for (std::size_t i = 2000; i < heard.size(); ++i)
            worst = std::max (worst, std::abs (static_cast<double> (heard[i]) - source[i - 76]));

        CHECK (worst < 1.0e-7);
    }
}

TEST_CASE ("the saturation's curve: a straight line for quiet sound, and never far over full scale")
{
    const double rate = 48000;

    // A low tone shows the curve itself: its top comes out at the hyperbolic tangent of what went in
    for (const double drive : { 0.0, 6.0, 12.0, 24.0 })
        for (double level = -36; level <= 0; level += 6)
        {
            auto made = effect ("saturation", { { "driveDb", drive } }, rate);
            auto heard = tone (level, 100, 1.0, rate);
            play (*made, heard);
            INFO ("drive " << drive << " dB, a tone at " << level << " dB");
            CHECK (db (peakOf (heard, heard.size() / 2)) == Approx (db (std::tanh (amount (level + drive)))).margin (0.05));
        }

    // With much drive a wave is nearly square, and a square wave that holds only what the sample rate can carry
    // goes over its own top: by 2.1 dB at the most, for a tone so high that only the tone itself is left of it
    double highest = 0, atTheStart = 0;

    for (const double hz : { 100.0, 997.0, 4999.0, 9973.0, 15000.0 })
        for (const double drive : { 12.0, 36.0 })
        {
            auto made = effect ("saturation", { { "driveDb", drive } }, rate);
            auto heard = tone (0, hz, 1.0, rate);
            play (*made, heard);
            highest = std::max (highest, peakOf (heard, heard.size() / 2));
            atTheStart = std::max (atTheStart, peakOf (heard));
        }

    CHECK (db (highest) < 2.3);
    CHECK (db (highest) > 1.5);

    // Where a tone sets in out of nothing, and in noise driven as hard as it goes, which jumps between the two ends
    // with no pattern, single peaks go further over: it is no limiter
    CHECK (db (atTheStart) < 5.0);
    auto made = effect ("saturation", { { "driveDb", 36 } }, rate);
    auto loud = noise (48000, 71, 1.0f);
    play (*made, loud);
    CHECK (db (peakOf (loud)) < 6.0);
}

TEST_CASE ("the saturation adds odd overtones and no even ones")
{
    const double rate = 48000;
    auto made = effect ("saturation", { { "driveDb", 12 } }, rate);
    auto heard = tone (-12, 1000, 2.0, rate);
    play (*made, heard);
    const auto second = static_cast<std::size_t> (rate);
    const auto first = toneIn (heard, 1000, rate, second, second);

    // What the hyperbolic tangent makes of a tone that peaks at 1: worked out here from the curve itself
    const auto expected = [] (int k)
    {
        double sum = 0;
        const int steps = 100000;

        for (int i = 0; i < steps; ++i)
        {
            const auto turn = 2.0 * pi * (i + 0.5) / steps;
            sum += std::tanh (std::sin (turn)) * std::sin (k * turn);
        }

        return std::abs (2.0 * sum / steps);
    };

    CHECK (db (first) == Approx (db (expected (1))).margin (0.01));
    CHECK (db (toneIn (heard, 3000, rate, second, second)) == Approx (db (expected (3))).margin (0.05));
    CHECK (db (toneIn (heard, 5000, rate, second, second)) == Approx (db (expected (5))).margin (0.05));
    CHECK (db (toneIn (heard, 2000, rate, second, second) / first) < -120);
    CHECK (db (toneIn (heard, 4000, rate, second, second) / first) < -120);
}

TEST_CASE ("what the saturation folds back below 20 kHz stays under a stated level")
{
    // "Push" is how far the drive puts the tone's top over full scale
    struct Case { double pushDb, underDb; };

    for (const double rate : { 44100.0, 48000.0 })
        for (const double hz : { 997.0, 4999.0, 9973.0 })
            for (const auto& one : { Case { 0, -120 }, Case { 12, -80 }, Case { 24, -45 }, Case { 36, -40 } })
            {
                auto made = effect ("saturation", { { "driveDb", one.pushDb } }, rate);
                auto heard = tone (0, hz, 2.0, rate);
                play (*made, heard);
                INFO ("a full-scale tone at " << hz << " Hz, " << one.pushDb << " dB of drive, at " << rate << " Hz");
                CHECK (foldedBackDb (heard, hz, rate) < one.underDb);
            }

    // What is typical in a mix is far from those ends: a tone 12 dB under full scale with the drive at its default
    auto made = effect ("saturation", json::object(), 44100);
    auto heard = tone (-12, 4999, 2.0, 44100);
    play (*made, heard);
    CHECK (foldedBackDb (heard, 4999, 44100) < -140);
}

TEST_CASE ("the saturation's output gain and mix")
{
    const double rate = 48000;
    const auto source = noise (9600, 72, 0.5f);

    SECTION ("at a mix of 0 what comes out is what went in, 76 samples late, to the last bit")
    {
        auto made = effect ("saturation", { { "mixPercent", 0 }, { "driveDb", 36 }, { "outputGainDb", 12 } }, rate);
        auto heard = source;
        play (*made, heard);

        for (std::size_t i = 0; i < 76; ++i)
            REQUIRE (heard[i] == 0.0f);

        bool same = true;

        for (std::size_t i = 76; i < heard.size(); ++i)
            same = same && heard[i] == source[i - 76];

        CHECK (same);
    }

    SECTION ("the output gain is on what was bent, and the mix adds the untouched sound in time with it")
    {
        auto plain = effect ("saturation", { { "driveDb", 12 } }, rate);
        auto mixed = effect ("saturation", { { "driveDb", 12 }, { "outputGainDb", -6 }, { "mixPercent", 25 } }, rate);
        const auto in = tone (-6, 440, 0.5, rate);
        auto bent = in, both = in;
        play (*plain, bent);
        play (*mixed, both);
        double worst = 0;

        for (std::size_t i = 76; i < in.size(); ++i)
            worst = std::max (worst, std::abs (both[i] - (0.25 * amount (-6) * bent[i] + 0.75 * in[i - 76])));

        CHECK (worst < 1.0e-6);
    }
}
