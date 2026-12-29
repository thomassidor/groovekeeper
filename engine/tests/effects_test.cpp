// The bundled effects on their own, without the rest of the engine: what each does to sound, measured.
// (SPEC section 16: measured response against its curve, silence, extreme settings, no NaN or infinity.)
#include "effects/effect.h"
#include "project_commands.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <complex>
#include <limits>
#include <memory>
#include <random>
#include <set>
#include <string>
#include <vector>

using Catch::Approx;
using nlohmann::json;

namespace
{
    const double pi = 3.14159265358979323846;

    json defaultsOf (const json& effect)
    {
        json values = json::object();

        for (const auto& row : effect["parameters"])
            values[row["id"].get<std::string>()] = row["default"];

        return values;
    }

    // An effect of the protocol with some of its values set, ready to play
    std::unique_ptr<gk::Effect> effect (const std::string& type, const json& set, double rate, int channels = 1)
    {
        const auto* table = gk::bundledEffect (type);
        REQUIRE (table != nullptr);
        auto values = defaultsOf (*table);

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

    std::vector<float> noise (int frames, unsigned seed, float peak = 0.5f)
    {
        std::mt19937 random (seed);
        std::uniform_real_distribution<float> level (-peak, peak);
        std::vector<float> all (static_cast<std::size_t> (frames));

        for (auto& sample : all)
            sample = level (random);

        return all;
    }

    void play (gk::Effect& e, std::vector<float>& mono, int block = 512)
    {
        for (std::size_t at = 0; at < mono.size(); at += static_cast<std::size_t> (block))
        {
            float* channels[] = { mono.data() + at };
            e.process (channels, 1, static_cast<int> (std::min (mono.size() - at, static_cast<std::size_t> (block))));
        }
    }

    bool allFinite (const std::vector<float>& samples)
    {
        for (const auto sample : samples)
            if (! std::isfinite (sample))
                return false;

        return true;
    }

    double peakOf (const std::vector<float>& samples, std::size_t from = 0)
    {
        double peak = 0;

        for (std::size_t i = from; i < samples.size(); ++i)
            peak = std::max (peak, static_cast<double> (std::abs (samples[i])));

        return peak;
    }

    // What the effect does to a tone of each frequency, measured: one click goes in, and what comes out is held
    // against a tone of that frequency
    std::vector<double> measuredDb (gk::Effect& e, double rate, const std::vector<double>& frequencies, double seconds)
    {
        std::vector<float> heard (static_cast<std::size_t> (rate * seconds), 0.0f);
        heard[0] = 0.5f;
        e.reset();
        play (e, heard);
        std::vector<double> all;

        for (const auto hz : frequencies)
        {
            const auto step = std::polar (1.0, -2.0 * pi * hz / rate);
            std::complex<double> sum = 0, turn = 1;

            for (const auto sample : heard)
            {
                sum += static_cast<double> (sample) * turn;
                turn *= step;
            }

            all.push_back (20.0 * std::log10 (std::max (std::abs (sum) / 0.5, 1.0e-15)));
        }

        return all;
    }

    // From 20 Hz to nearly half the rate, evenly by pitch
    std::vector<double> tones (double rate, int count = 36)
    {
        std::vector<double> all;

        for (int i = 0; i < count; ++i)
            all.push_back (20.0 * std::pow (0.45 * rate / 20.0, static_cast<double> (i) / (count - 1)));

        return all;
    }

    double curve (const gk::Effect& e, double hz)
    {
        const auto db = e.responseDb (hz);
        REQUIRE (db.has_value());
        return *db;
    }
}

TEST_CASE ("every bundled effect of the protocol can be made, and reads each of its parameters")
{
    REQUIRE (gk::bundledEffects().size() >= 1);

    for (const auto& table : gk::bundledEffects())
    {
        INFO (table["type"]);
        auto made = gk::makeEffect (table["type"].get<std::string>());
        REQUIRE (made != nullptr);

        const auto values = defaultsOf (table);
        const gk::Parameters parameters (table, values);
        made->set (parameters);

        std::set<std::string> all;

        for (const auto& row : table["parameters"])
            all.insert (row["id"].get<std::string>());

        CHECK (parameters.asked() == all);
    }

    CHECK (gk::makeEffect ("flanger") == nullptr);
}

TEST_CASE ("values from a project file are not trusted")
{
    const auto& table = *gk::bundledEffect ("eq");
    const json values = { { "band1.gainDb", 400 }, { "band2.gainDb", "loud" }, { "band3.q", -1 }, { "band1.on", "yes" }, { "band1.shape", "notch" },
                          { "highPass.slopeDbPerOctave", 19 }, { "lowPass.slopeDbPerOctave", 1000 }, { "band4.shape", "lowShelf" }, { "band4.on", true } };
    const gk::Parameters p (table, values);

    CHECK (p.number ("band1.gainDb") == 24);        // the nearest it can be
    CHECK (p.number ("band2.gainDb") == 0);         // not a number: the default
    CHECK (p.number ("band3.q") == 0.1);
    CHECK (p.number ("band5.frequencyHz") == 2500); // not there: the default
    CHECK (p.on ("band1.on") == false);
    CHECK (p.on ("band4.on") == true);
    CHECK (p.choice ("band1.shape") == "bell");
    CHECK (p.choice ("band4.shape") == "lowShelf");
    CHECK (p.number ("highPass.slopeDbPerOctave") == 24);
    CHECK (p.number ("lowPass.slopeDbPerOctave") == 24);

    // A name the table does not have, or one asked for as what it is not, is a fault in the effect's own code
    CHECK_THROWS_AS (p.number ("band9.gainDb"), std::logic_error);
    CHECK_THROWS_AS (p.on ("band1.gainDb"), std::logic_error);

    // Values that are no object at all read as the defaults
    const json none = nullptr;
    CHECK (gk::Parameters (table, none).number ("band1.q") == 0.71);
}

TEST_CASE ("the EQ with nothing switched on leaves the sound exactly as it is")
{
    for (const json& set : { json::object(), json ({ { "band1.gainDb", 12 }, { "band2.shape", "lowShelf" }, { "highPass.frequencyHz", 500 }, { "lowPass.frequencyHz", 300 } }),
                             json ({ { "band3.on", true }, { "band3.gainDb", 0 } }) })
    {
        auto eq = effect ("eq", set, 48000);
        const auto before = noise (4800, 1);
        auto after = before;
        play (*eq, after);
        CHECK (after == before);

        for (const auto hz : tones (48000, 8))
            CHECK (curve (*eq, hz) == 0.0);
    }
}

TEST_CASE ("what the EQ does to a tone is what its curve says")
{
    const std::vector<json> settings = {
        { { "band1.on", true }, { "band1.frequencyHz", 1000 }, { "band1.gainDb", 6 }, { "band1.q", 1.4 } },
        { { "band1.on", true }, { "band1.frequencyHz", 80 }, { "band1.gainDb", -12 }, { "band1.q", 4 },
          { "band5.on", true }, { "band5.frequencyHz", 3000 }, { "band5.gainDb", 9 }, { "band5.q", 0.5 } },
        { { "band2.on", true }, { "band2.shape", "lowShelf" }, { "band2.frequencyHz", 200 }, { "band2.gainDb", -9 },
          { "band7.on", true }, { "band7.shape", "highShelf" }, { "band7.frequencyHz", 8000 }, { "band7.gainDb", 4 }, { "outputGainDb", -3 } },
        { { "highPass.on", true }, { "highPass.frequencyHz", 100 }, { "lowPass.on", true }, { "lowPass.frequencyHz", 9000 } },
        { { "highPass.on", true }, { "highPass.frequencyHz", 40 }, { "highPass.slopeDbPerOctave", 24 },
          { "lowPass.on", true }, { "lowPass.frequencyHz", 15000 }, { "lowPass.slopeDbPerOctave", 24 }, { "outputGainDb", 5 } },
        { { "band8.on", true }, { "band8.frequencyHz", 20000 }, { "band8.gainDb", 12 }, { "band8.q", 2 },
          { "band1.on", true }, { "band1.frequencyHz", 20 }, { "band1.gainDb", 12 }, { "band1.q", 2 } },
    };

    for (const double rate : { 44100.0, 48000.0, 96000.0 })
        for (std::size_t s = 0; s < settings.size(); ++s)
        {
            auto eq = effect ("eq", settings[s], rate);
            const auto frequencies = tones (rate);
            const auto measured = measuredDb (*eq, rate, frequencies, 2.0);
            double furthest = 0;

            for (std::size_t i = 0; i < frequencies.size(); ++i)
            {
                const auto expected = curve (*eq, frequencies[i]);

                // Far down, what a click leaves is too small to measure in 32-bit samples
                if (expected > -80.0)
                    furthest = std::max (furthest, std::abs (measured[i] - expected));
            }

            INFO ("settings " << s << " at " << rate << " Hz");
            CHECK (furthest < 0.01);
        }
}

TEST_CASE ("the EQ's curves are the ones their names promise")
{
    const double rate = 48000;

    SECTION ("a bell has its gain at its frequency, half of it at the edges of its width, and nothing far away")
    {
        for (const double gainDb : { 6.0, -6.0, 18.0 })
            for (const double q : { 0.7, 1.4, 6.0 })
            {
                auto eq = effect ("eq", { { "band3.on", true }, { "band3.frequencyHz", 1000 }, { "band3.gainDb", gainDb }, { "band3.q", q } }, rate);
                INFO (gainDb << " dB, Q " << q);
                CHECK (curve (*eq, 1000) == Approx (gainDb).margin (0.001));
                CHECK (std::abs (curve (*eq, 20)) < 0.2);
                CHECK (std::abs (curve (*eq, 23000)) < 0.2);

                // Q is the frequency over the width between the two places where half the gain (in dB) is left
                const auto edge = std::sqrt (1.0 + 1.0 / (4.0 * q * q));
                CHECK (curve (*eq, 1000 * (edge - 1.0 / (2.0 * q))) == Approx (gainDb / 2).margin (0.15));
                CHECK (curve (*eq, 1000 * (edge + 1.0 / (2.0 * q))) == Approx (gainDb / 2).margin (0.15));
            }
    }

    SECTION ("a cut takes back exactly what the same boost gave")
    {
        auto eq = effect ("eq", { { "band1.on", true }, { "band1.frequencyHz", 700 }, { "band1.gainDb", 9 }, { "band1.q", 2 },
                                  { "band2.on", true }, { "band2.frequencyHz", 700 }, { "band2.gainDb", -9 }, { "band2.q", 2 },
                                  { "band3.on", true }, { "band3.shape", "highShelf" }, { "band3.frequencyHz", 4000 }, { "band3.gainDb", 5 },
                                  { "band4.on", true }, { "band4.shape", "highShelf" }, { "band4.frequencyHz", 4000 }, { "band4.gainDb", -5 } }, rate);

        for (const auto hz : tones (rate))
            CHECK (std::abs (curve (*eq, hz)) < 1.0e-9);

        auto heard = noise (48000, 3);
        const auto before = heard;
        play (*eq, heard);
        double furthest = 0;

        for (std::size_t i = 0; i < heard.size(); ++i)
            furthest = std::max (furthest, static_cast<double> (std::abs (heard[i] - before[i])));

        CHECK (furthest < 1.0e-5);
    }

    SECTION ("a shelf has its gain at its end, half of it at its frequency, and nothing at the other end")
    {
        auto low = effect ("eq", { { "band1.on", true }, { "band1.shape", "lowShelf" }, { "band1.frequencyHz", 200 }, { "band1.gainDb", -9 } }, rate);
        CHECK (curve (*low, 1) == Approx (-9).margin (0.01));
        CHECK (curve (*low, 200) == Approx (-4.5).margin (0.01));
        CHECK (std::abs (curve (*low, 20000)) < 0.01);

        auto high = effect ("eq", { { "band8.on", true }, { "band8.shape", "highShelf" }, { "band8.frequencyHz", 6000 }, { "band8.gainDb", 4 } }, rate);
        CHECK (curve (*high, 23990) == Approx (4).margin (0.01));
        CHECK (curve (*high, 6000) == Approx (2).margin (0.01));
        CHECK (std::abs (curve (*high, 20)) < 0.01);

        // With the Q it starts at, a shelf goes from one level to the other without a bump on the way
        double lowest = 0, highest = -100;

        for (const auto hz : tones (rate, 200))
        {
            lowest = std::min (lowest, curve (*low, hz));
            highest = std::max (highest, curve (*high, hz));
        }

        CHECK (lowest > -9.01);
        CHECK (highest < 4.01);
    }

    SECTION ("a pass is 3 dB down at its frequency and falls by its slope beyond it")
    {
        // Two octaves beyond the corner, a slope of 12 dB an octave has taken off 24 dB, and one of 24 has taken off 48:
        // to the hundredth, what the filter of that order, flat up to its corner, leaves there
        for (const int slope : { 12, 24 })
        {
            INFO (slope << " dB an octave");
            const auto twoOctavesOn = -10.0 * std::log10 (1.0 + std::pow (4.0, slope / 3.0));
            CHECK (twoOctavesOn == Approx (-2.0 * slope).margin (0.2));
            auto high = effect ("eq", { { "highPass.on", true }, { "highPass.frequencyHz", 400 }, { "highPass.slopeDbPerOctave", slope } }, rate);
            CHECK (curve (*high, 400) == Approx (-3.01).margin (0.01));
            CHECK (curve (*high, 100) == Approx (twoOctavesOn).margin (0.1));
            CHECK (std::abs (curve (*high, 10000)) < 0.01);
            CHECK (curve (*high, 3) < -80);

            // Low down, where a digital filter's curve is still the analogue one: towards half the rate it falls faster
            auto low = effect ("eq", { { "lowPass.on", true }, { "lowPass.frequencyHz", 250 }, { "lowPass.slopeDbPerOctave", slope } }, rate);
            CHECK (curve (*low, 250) == Approx (-3.01).margin (0.01));
            CHECK (curve (*low, 1000) == Approx (twoOctavesOn).margin (0.1));
            CHECK (std::abs (curve (*low, 30)) < 0.01);

            // Flat up to the corner: nowhere above the level it lets through
            for (const auto hz : tones (rate, 200))
            {
                CHECK (curve (*high, hz) < 0.001);
                CHECK (curve (*low, hz) < 0.001);
            }
        }
    }

    SECTION ("the output gain moves everything by that much")
    {
        auto eq = effect ("eq", { { "outputGainDb", -6 } }, rate);

        for (const auto hz : tones (rate, 6))
            CHECK (curve (*eq, hz) == Approx (-6).margin (1.0e-9));

        auto heard = noise (1000, 4);
        const auto before = heard;
        play (*eq, heard);

        for (std::size_t i = 0; i < heard.size(); ++i)
            CHECK (heard[i] == Approx (before[i] * std::pow (10.0, -6.0 / 20.0)).margin (1.0e-7));
    }
}

TEST_CASE ("the EQ gives the same sound however it is cut into blocks, and each channel is its own")
{
    const json set = { { "highPass.on", true }, { "band2.on", true }, { "band2.gainDb", 8 }, { "band6.on", true }, { "band6.shape", "highShelf" }, { "band6.gainDb", -5 }, { "outputGainDb", 2 } };
    const auto source = noise (10000, 5);

    auto whole = source;
    play (*effect ("eq", set, 44100), whole, 10000);

    for (const int block : { 1, 7, 512, 4096 })
    {
        auto cut = source;
        play (*effect ("eq", set, 44100), cut, block);
        INFO ("blocks of " << block);
        CHECK (cut == whole);
    }

    // Left as before, right silent: the right stays silent, and the left is what it is alone
    auto left = source;
    std::vector<float> right (source.size(), 0.0f);
    auto stereo = effect ("eq", set, 44100, 2);
    float* both[] = { left.data(), right.data() };
    stereo->process (both, 2, static_cast<int> (source.size()));
    CHECK (left == whole);
    CHECK (peakOf (right) == 0.0);

    // After reset() it has heard nothing
    auto again = source;
    float* one[] = { again.data() };
    stereo->reset();
    stereo->process (one, 1, static_cast<int> (again.size()));
    CHECK (again == whole);

    // More channels than it was prepared for: the ones beyond are left alone, and nothing is written outside
    auto third = source;
    float* three[] = { left.data(), right.data(), third.data() };
    stereo->process (three, 3, 100);
    CHECK (third == source);
}

TEST_CASE ("silence into the EQ is silence out of it, and a sound that ends dies away")
{
    const json everything = { { "highPass.on", true }, { "lowPass.on", true }, { "band1.on", true }, { "band1.gainDb", 12 }, { "band2.on", true }, { "band2.gainDb", -12 },
                              { "band3.on", true }, { "band3.shape", "lowShelf" }, { "band3.gainDb", 6 }, { "band8.on", true }, { "band8.gainDb", 24 }, { "band8.q", 18 }, { "outputGainDb", 24 } };
    auto eq = effect ("eq", everything, 48000);

    std::vector<float> silence (48000, 0.0f);
    play (*eq, silence);
    CHECK (peakOf (silence) == 0.0);

    // One second of noise, then four of nothing
    auto heard = noise (48000, 6);
    heard.resize (48000 * 5, 0.0f);
    play (*eq, heard);
    CHECK (allFinite (heard));
    CHECK (peakOf (heard, 0) > 0.1);
    CHECK (peakOf (heard, 48000 * 4) < 1.0e-6);   // below -120 dB
}

TEST_CASE ("the EQ at its extremes stays within numbers")
{
    const auto all = [] (double hz, double gainDb, double q, const char* shape)
    {
        json set = { { "outputGainDb", gainDb } };

        for (int i = 1; i <= 8; ++i)
        {
            const auto band = "band" + std::to_string (i) + ".";
            set[band + "on"] = true;
            set[band + "frequencyHz"] = hz;
            set[band + "gainDb"] = gainDb;
            set[band + "q"] = q;
            set[band + "shape"] = shape;
        }

        return set;
    };

    std::vector<json> settings;

    for (const double hz : { 20.0, 20000.0 })
        for (const double gainDb : { 24.0, -24.0 })
            for (const double q : { 0.1, 18.0 })
                for (const char* shape : { "bell", "lowShelf", "highShelf" })
                    settings.push_back (all (hz, gainDb, q, shape));

    // Passes that cross: nearly nothing is left
    settings.push_back ({ { "highPass.on", true }, { "highPass.frequencyHz", 2000 }, { "highPass.slopeDbPerOctave", 24 },
                          { "lowPass.on", true }, { "lowPass.frequencyHz", 200 }, { "lowPass.slopeDbPerOctave", 24 } });
    settings.push_back ({ { "highPass.on", true }, { "highPass.frequencyHz", 20 }, { "highPass.slopeDbPerOctave", 24 },
                          { "lowPass.on", true }, { "lowPass.frequencyHz", 20000 }, { "lowPass.slopeDbPerOctave", 24 } });

    for (const double rate : { 44100.0, 96000.0 })
        for (std::size_t s = 0; s < settings.size(); ++s)
        {
            auto eq = effect ("eq", settings[s], rate);
            // Full scale, and a click on top
            auto heard = noise (static_cast<int> (rate), 7 + static_cast<unsigned> (s), 1.0f);
            heard[100] = 1.0f;
            play (*eq, heard);
            INFO ("settings " << s << " at " << rate << " Hz: " << settings[s].dump());
            CHECK (allFinite (heard));

            for (const auto hz : tones (rate, 12))
                CHECK (std::isfinite (curve (*eq, hz)));
        }
}

TEST_CASE ("something that is no number, coming in, does not stay in the EQ")
{
    const json set = { { "band4.on", true }, { "band4.gainDb", 6 }, { "highPass.on", true } };
    const auto source = noise (2048, 9);

    for (const float bad : { std::numeric_limits<float>::quiet_NaN(), std::numeric_limits<float>::infinity(), -std::numeric_limits<float>::infinity() })
    {
        auto eq = effect ("eq", set, 48000);
        auto first = source;
        first[700] = bad;
        play (*eq, first, 2048);

        // That block is silent rather than wrong
        CHECK (allFinite (first));
        CHECK (peakOf (first) == 0.0);

        // And the next one sounds as if nothing had been before it
        auto next = source, fresh = source;
        play (*eq, next, 2048);
        play (*effect ("eq", set, 48000), fresh, 2048);
        CHECK (next == fresh);
    }
}
