// The bundled effects on their own, without the rest of the engine: what each does to sound, measured.
// (SPEC section 16: measured response against its curve, silence, extreme settings, no NaN or infinity.)
#include "effects/bus_compressor.h"
#include "effects/compressor.h"
#include "effects/de_esser.h"
#include "effects/gate.h"
#include "effects/stereo_width.h"
#include "effects/effect.h"
#include "project_commands.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <complex>
#include <fstream>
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

        // Which track it listens to is not the effect's to know: it is handed that track's sound
        for (const auto& row : table["parameters"])
            if (row["kind"] != "track")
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

// The window draws the EQ's curve from the EQ's values by itself (apps/desktop/src/window/detail/eq.ts), and
// writes this table from it. That the engine's curve is the same one, here; that the engine's curve is what is
// heard, in the test above.
TEST_CASE ("the EQ's curve is the one the window draws: the table of curves")
{
    std::ifstream file (GK_EQ_CURVES);
    REQUIRE (file.good());
    const auto table = json::parse (file);
    REQUIRE (table.at ("cases").size() >= 10);

    for (const auto& one : table.at ("cases"))
    {
        INFO (one.at ("name").get<std::string>());
        const auto eq = effect ("eq", one.at ("parameters"), one.at ("rate").get<double>());
        REQUIRE (one.at ("curve").size() == 25);

        for (const auto& place : one.at ("curve"))
        {
            const auto hz = place.at (0).get<double>();
            INFO (hz << " Hz");
            CHECK (curve (*eq, hz) == Approx (place.at (1).get<double>()).margin (1.0e-6));
        }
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

//==============================================================================
// What holds for every bundled effect, whatever it is

namespace
{
    // Every parameter at one end of what it takes, or somewhere in between
    json settingsAt (const json& table, int which, std::mt19937& random)
    {
        json values = json::object();

        for (const auto& row : table["parameters"])
        {
            const auto id = row["id"].get<std::string>();
            const auto kind = row["kind"].get<std::string>();
            const auto pick = [&] (const json& list) { return which == 0 ? list.front() : which == 1 ? list.back() : list[random() % list.size()]; };

            if (kind == "track")
                values[id] = nullptr;
            else if (kind == "toggle")
                values[id] = which < 2 ? true : random() % 2 == 0;
            else if (kind == "choice")
                values[id] = pick (row["choices"]);
            else if (row.contains ("values"))
                values[id] = pick (row["values"]);
            else
            {
                const auto min = row["min"].get<double>(), max = row["max"].get<double>();
                values[id] = which == 0 ? min : which == 1 ? max : min + (max - min) * static_cast<double> (random() % 10001) / 10000.0;
            }
        }

        return values;
    }
}

TEST_CASE ("every bundled effect: silence stays silence, and the ends of every range give numbers")
{
    std::mt19937 random (11);

    for (const auto& table : gk::bundledEffects())
    {
        const auto type = table["type"].get<std::string>();

        // 0: every parameter at its lowest, 1: at its highest, from 2 on: anywhere
        for (int which = 0; which < 14; ++which)
        {
            const auto settings = settingsAt (table, which, random);
            INFO (type << ": " << settings.dump());

            for (const double rate : { 44100.0, 96000.0 })
            {
                auto made = gk::makeEffect (type);
                made->set (gk::Parameters (table, settings));
                made->prepare (rate, 2);

                // Silence
                std::vector<float> left (static_cast<std::size_t> (rate / 4), 0.0f), right = left;
                float* both[] = { left.data(), right.data() };
                made->process (both, 2, static_cast<int> (left.size()));
                CHECK (peakOf (left) == 0.0);
                CHECK (peakOf (right) == 0.0);

                // Full scale, a click on top, then nothing
                left = noise (static_cast<int> (rate / 2), 20 + static_cast<unsigned> (which), 1.0f);
                right = noise (static_cast<int> (rate / 2), 40 + static_cast<unsigned> (which), 1.0f);
                left[50] = 1.0f;
                right[50] = -1.0f;
                std::fill (left.begin() + static_cast<std::ptrdiff_t> (left.size() / 2), left.end(), 0.0f);
                std::fill (right.begin() + static_cast<std::ptrdiff_t> (right.size() / 2), right.end(), 0.0f);

                for (std::size_t at = 0; at < left.size(); at += 480)
                {
                    float* block[] = { left.data() + at, right.data() + at };
                    made->process (block, 2, static_cast<int> (std::min<std::size_t> (480, left.size() - at)));
                }

                CHECK (allFinite (left));
                CHECK (allFinite (right));
                CHECK (made->latencyFrames() >= 0);
            }
        }
    }
}

TEST_CASE ("every bundled effect gives the same sound however it is cut into blocks, and forgets on reset")
{
    std::mt19937 random (12);

    for (const auto& table : gk::bundledEffects())
    {
        const auto type = table["type"].get<std::string>();
        const auto settings = settingsAt (table, 5, random);
        INFO (type << ": " << settings.dump());
        const auto source = noise (9000, 13);

        const auto played = [&] (int block)
        {
            auto made = gk::makeEffect (type);
            made->set (gk::Parameters (table, settings));
            made->prepare (48000, 1);
            auto heard = source;
            play (*made, heard, block);
            return heard;
        };

        const auto whole = played (9000);
        CHECK (played (1) == whole);
        CHECK (played (64) == whole);
        CHECK (played (1000) == whole);

        auto made = gk::makeEffect (type);
        made->set (gk::Parameters (table, settings));
        made->prepare (48000, 1);
        auto first = source, again = source;
        play (*made, first);
        made->reset();
        play (*made, again);
        CHECK (again == whole);
    }
}

TEST_CASE ("every bundled effect: something that is no number, coming in, does not stay")
{
    std::mt19937 random (14);

    for (const auto& table : gk::bundledEffects())
    {
        const auto type = table["type"].get<std::string>();
        const auto settings = settingsAt (table, 3, random);
        INFO (type << ": " << settings.dump());

        for (const float bad : { std::numeric_limits<float>::quiet_NaN(), std::numeric_limits<float>::infinity(), -std::numeric_limits<float>::infinity() })
        {
            // Two sides, so that an effect that works on what differs between them has work to do
            auto made = gk::makeEffect (type);
            made->set (gk::Parameters (table, settings));
            made->prepare (48000, 2);

            auto first = noise (2048, 15), other = noise (2048, 17);
            first[700] = bad;
            float* both[] = { first.data(), other.data() };
            made->process (both, 2, 2048);
            CHECK (allFinite (first));
            CHECK (allFinite (other));

            // A second of ordinary sound later, nothing of it is left: what comes out is numbers again
            auto later = noise (48000, 16), laterOther = noise (48000, 18);
            float* after[] = { later.data(), laterOther.data() };
            made->process (after, 2, 48000);
            CHECK (allFinite (later));
            CHECK (allFinite (laterOther));
        }
    }
}

//==============================================================================
// The compressor

namespace
{
    // A steady tone that peaks at `levelDb`
    std::vector<float> toneAt (double levelDb, double hz, double seconds, double rate)
    {
        std::vector<float> all (static_cast<std::size_t> (seconds * rate));

        for (std::size_t i = 0; i < all.size(); ++i)
            all[i] = static_cast<float> (std::pow (10.0, levelDb / 20.0) * std::sin (2.0 * pi * hz * static_cast<double> (i) / rate));

        return all;
    }

    double peakDb (const std::vector<float>& samples, std::size_t from)
    {
        return 20.0 * std::log10 (std::max (peakOf (samples, from), 1.0e-12));
    }

    // What the static curve says, written out once more, apart from the compressor's own code
    double curveDb (double levelDb, double thresholdDb, double ratio, double kneeDb)
    {
        const auto over = levelDb - thresholdDb;

        if (over <= -kneeDb / 2)
            return levelDb;

        if (over >= kneeDb / 2)
            return thresholdDb + over / ratio;

        return levelDb + (1.0 / ratio - 1.0) * (over + kneeDb / 2) * (over + kneeDb / 2) / (2 * kneeDb);
    }
}

TEST_CASE ("a compressor that has nothing to do leaves the sound exactly as it is")
{
    const auto source = noise (4800, 21);

    for (const json& set : { json ({ { "ratio", 1 } }), json ({ { "mixPercent", 0 }, { "thresholdDb", -60 }, { "makeupGainDb", 12 } }), json ({ { "thresholdDb", 0 }, { "kneeDb", 0 } }) })
    {
        auto heard = source;
        play (*effect ("compressor", set, 48000), heard);
        INFO (set.dump());
        CHECK (heard == source);
    }
}

TEST_CASE ("a steady tone through the compressor comes out at the level its curve says")
{
    const double rate = 48000;

    for (const double ratio : { 2.0, 4.0, 20.0 })
        for (const double knee : { 0.0, 6.0, 18.0 })
            for (double level = -48; level <= 0; level += 4)
            {
                auto made = effect ("compressor", { { "thresholdDb", -24 }, { "ratio", ratio }, { "kneeDb", knee }, { "attackMs", 5 }, { "releaseMs", 100 } }, rate);
                auto heard = toneAt (level, 1000, 1.0, rate);
                play (*made, heard);
                INFO ("ratio " << ratio << ", knee " << knee << " dB, a tone at " << level << " dB");
                // The gain is let go a little between one wave's peak and the next: at most a twentieth of a dB here
                CHECK (peakDb (heard, heard.size() / 2) == Approx (curveDb (level, -24, ratio, knee)).margin (0.05));
            }

    // The places that say what the three numbers mean
    auto made = effect ("compressor", { { "thresholdDb", -20 }, { "ratio", 4 }, { "kneeDb", 0 } }, rate);
    const auto& compressor = dynamic_cast<gk::Compressor&> (*made);
    CHECK (compressor.reductionDb (-30) == 0.0);
    CHECK (compressor.reductionDb (-20) == 0.0);
    CHECK (compressor.reductionDb (-8) == Approx (-9));    // 12 dB over come out as 3 over
    CHECK (compressor.reductionDb (0) == Approx (-15));

    auto soft = effect ("compressor", { { "thresholdDb", -20 }, { "ratio", 4 }, { "kneeDb", 12 } }, rate);
    const auto& bent = dynamic_cast<gk::Compressor&> (*soft);
    CHECK (bent.reductionDb (-26) == 0.0);                 // where the knee begins
    CHECK (bent.reductionDb (-14) == Approx (-4.5));       // where it ends: the same as without a knee
    CHECK (bent.reductionDb (-20) == Approx (-1.125));     // at the threshold: a quarter of that
    CHECK (bent.reductionDb (-20) > bent.reductionDb (-19.9));
}

TEST_CASE ("the compressor's attack and release take the time they say")
{
    const double rate = 48000;
    // A level that does not move: half of full scale, then a thousandth
    const double loud = 0.5, quiet = 0.001;
    const double fullReduction = (20.0 * std::log10 (loud) + 30.0) * (1.0 - 1.0 / 20.0);

    const auto reductionAt = [] (const std::vector<float>& heard, std::size_t i, double in) { return -20.0 * std::log10 (static_cast<double> (heard[i]) / in); };

    SECTION ("attack: after that time, 63 % of the way down")
    {
        for (const double attackMs : { 1.0, 10.0, 100.0 })
        {
            auto made = effect ("compressor", { { "thresholdDb", -30 }, { "ratio", 20 }, { "kneeDb", 0 }, { "attackMs", attackMs }, { "releaseMs", 500 } }, rate);
            std::vector<float> heard (static_cast<std::size_t> (rate), static_cast<float> (loud));
            play (*made, heard);

            std::size_t reached = 0;

            while (reached < heard.size() && reductionAt (heard, reached, loud) < fullReduction * (1.0 - std::exp (-1.0)))
                ++reached;

            INFO ("attack " << attackMs << " ms");
            CHECK (static_cast<double> (reached) / rate * 1000.0 == Approx (attackMs).epsilon (0.02).margin (0.05));
            CHECK (reductionAt (heard, heard.size() - 1, loud) == Approx (fullReduction).margin (0.01));
        }
    }

    SECTION ("release: the fall takes the release time and the attack time together")
    {
        for (const double releaseMs : { 50.0, 200.0, 1000.0 })
        {
            const double attackMs = 5;
            auto made = effect ("compressor", { { "thresholdDb", -30 }, { "ratio", 20 }, { "kneeDb", 0 }, { "attackMs", attackMs }, { "releaseMs", releaseMs } }, rate);
            std::vector<float> heard (static_cast<std::size_t> (rate), static_cast<float> (loud));
            heard.resize (static_cast<std::size_t> (rate * 6), static_cast<float> (quiet));
            play (*made, heard);

            auto let = static_cast<std::size_t> (rate);

            while (let < heard.size() && reductionAt (heard, let, quiet) > fullReduction * std::exp (-1.0))
                ++let;

            INFO ("release " << releaseMs << " ms");
            CHECK ((static_cast<double> (let) / rate - 1.0) * 1000.0 == Approx (releaseMs + attackMs).epsilon (0.03));
            // Five seconds on, what is left is what that time leaves of it
            CHECK (reductionAt (heard, heard.size() - 1, quiet) == Approx (fullReduction * std::exp (-5000.0 / releaseMs)).margin (0.02));
        }
    }
}

TEST_CASE ("the compressor turns both sides down by the same amount, adds its make-up gain and mixes")
{
    const double rate = 48000;

    SECTION ("the louder side decides for both")
    {
        auto made = effect ("compressor", { { "thresholdDb", -24 }, { "ratio", 4 }, { "kneeDb", 0 } }, rate, 2);
        auto left = toneAt (-6, 1000, 1.0, rate), right = toneAt (-30, 1000, 1.0, rate);
        float* both[] = { left.data(), right.data() };
        made->process (both, 2, static_cast<int> (left.size()));
        // 18 dB over the threshold come out as 4.5 over: 13.5 dB down, on both sides
        CHECK (peakDb (left, left.size() / 2) == Approx (-19.5).margin (0.05));
        CHECK (peakDb (right, right.size() / 2) == Approx (-43.5).margin (0.05));
    }

    SECTION ("make-up gain comes after, and is not what the threshold sees")
    {
        auto made = effect ("compressor", { { "thresholdDb", -24 }, { "ratio", 4 }, { "kneeDb", 0 }, { "makeupGainDb", 9 } }, rate);
        auto heard = toneAt (-6, 1000, 1.0, rate);
        play (*made, heard);
        CHECK (peakDb (heard, heard.size() / 2) == Approx (-10.5).margin (0.05));

        auto below = toneAt (-40, 1000, 1.0, rate);
        play (*made, below);
        CHECK (peakDb (below, below.size() / 2) == Approx (-31).margin (0.05));
    }

    SECTION ("the mix adds the untouched sound to the compressed one")
    {
        auto made = effect ("compressor", { { "thresholdDb", -24 }, { "ratio", 4 }, { "kneeDb", 0 }, { "makeupGainDb", 6 }, { "mixPercent", 25 } }, rate);
        auto heard = toneAt (-6, 1000, 1.0, rate);
        play (*made, heard);
        // A quarter of the compressed sound (13.5 dB down, 6 up) and three quarters of what came in
        const auto expected = 0.25 * std::pow (10.0, (-6 - 13.5 + 6) / 20.0) + 0.75 * std::pow (10.0, -6 / 20.0);
        CHECK (peakDb (heard, heard.size() / 2) == Approx (20.0 * std::log10 (expected)).margin (0.05));
    }
}

TEST_CASE ("the compressor can listen to another sound than the one it turns down")
{
    const double rate = 48000;
    const json set = { { "thresholdDb", -24 }, { "ratio", 4 }, { "kneeDb", 0 } };
    auto made = effect ("compressor", set, rate, 2);
    CHECK (made->listens());
    CHECK_FALSE (effect ("eq", json::object(), rate)->listens());

    auto left = toneAt (-40, 1000, 1.0, rate), right = toneAt (-46, 1000, 1.0, rate);
    const auto heardLeft = toneAt (-12, 80, 1.0, rate), heardRight = toneAt (-30, 80, 1.0, rate);
    const auto kept = heardLeft;
    float* both[] = { left.data(), right.data() };
    const float* heard[] = { heardLeft.data(), heardRight.data() };

    SECTION ("the louder side of what it hears decides, and what it hears is left alone")
    {
        made->processListeningTo (both, 2, heard, 2, static_cast<int> (left.size()));
        // Far below the threshold themselves, and turned down by the 9 dB that 12 dB over come to
        CHECK (peakDb (left, left.size() / 2) == Approx (-49).margin (0.3));
        CHECK (peakDb (right, right.size() / 2) == Approx (-55).margin (0.3));
        CHECK (heardLeft == kept);
    }

    SECTION ("one side to hear is enough, and none is silence")
    {
        made->processListeningTo (both, 2, heard + 1, 1, static_cast<int> (left.size()));
        CHECK (peakDb (left, left.size() / 2) == Approx (-40).margin (0.01));   // 30 dB under full scale is below the threshold

        made->reset();
        auto loud = toneAt (-3, 1000, 0.5, rate);
        const auto before = loud;
        float* one[] = { loud.data() };
        made->processListeningTo (one, 1, nullptr, 0, static_cast<int> (loud.size()));
        CHECK (loud == before);
    }

    SECTION ("without another sound it hears its own, the same as before")
    {
        auto own = toneAt (-6, 1000, 0.5, rate), again = own;
        float* a[] = { own.data() };
        float* b[] = { again.data() };
        const float* self[] = { again.data() };
        made->process (a, 1, static_cast<int> (own.size()));
        made->reset();
        made->processListeningTo (b, 1, self, 1, static_cast<int> (again.size()));
        CHECK (own == again);
    }

    SECTION ("something that is no number in what it hears counts as silence there")
    {
        auto bad = heardLeft;
        bad[100] = std::numeric_limits<float>::quiet_NaN();
        bad[200] = std::numeric_limits<float>::infinity();
        const float* odd[] = { bad.data() };
        made->processListeningTo (both, 1, odd, 1, static_cast<int> (left.size()));
        CHECK (allFinite (left));
        CHECK (peakDb (left, left.size() / 2) == Approx (-49).margin (0.3));
    }
}

//==============================================================================
// The gate

namespace
{
    // How loud the part of a sound at one frequency is, as the peak of that tone in dB, from `from` on
    double toneDbAt (const std::vector<float>& samples, double hz, double rate, std::size_t from)
    {
        // Whole waves only, so that nothing is left over at the ends
        const auto waves = std::floor (static_cast<double> (samples.size() - from) * hz / rate);
        const auto count = static_cast<std::size_t> (std::llround (waves * rate / hz));
        double sine = 0, cosine = 0;

        for (std::size_t i = 0; i < count; ++i)
        {
            const auto turn = 2.0 * pi * hz * static_cast<double> (i) / rate;
            sine += samples[from + i] * std::sin (turn);
            cosine += samples[from + i] * std::cos (turn);
        }

        return 20.0 * std::log10 (std::max (2.0 * std::sqrt (sine * sine + cosine * cosine) / static_cast<double> (count), 1.0e-12));
    }

    std::vector<float> steadyAt (double level, double seconds, double rate)
    {
        return std::vector<float> (static_cast<std::size_t> (seconds * rate), static_cast<float> (level));
    }

    void append (std::vector<float>& to, const std::vector<float>& more)
    {
        to.insert (to.end(), more.begin(), more.end());
    }

    double downDb (const std::vector<float>& heard, const std::vector<float>& in, std::size_t i)
    {
        return -20.0 * std::log10 (static_cast<double> (heard[i]) / static_cast<double> (in[i]));
    }
}

TEST_CASE ("a gate that has nothing to do leaves the sound exactly as it is")
{
    const auto source = noise (4800, 31, 0.001f);   // far below the threshold

    for (const json& set : { json ({ { "ratio", 1 } }), json ({ { "rangeDb", 0 } }) })
    {
        auto heard = source;
        play (*effect ("gate", set, 48000), heard);
        INFO (set.dump());
        CHECK (heard == source);
    }
}

TEST_CASE ("a steady tone through the gate comes out at the level its curve says")
{
    const double rate = 48000;

    for (const double ratio : { 2.0, 4.0, 20.0 })
        for (const double range : { 20.0, 80.0 })
            for (double level = -70; level <= -10; level += 5)
            {
                // The hold is longer than half a wave: the gate does not close between one peak and the next
                auto made = effect ("gate", { { "thresholdDb", -30 }, { "ratio", ratio }, { "rangeDb", range }, { "holdMs", 20 }, { "releaseMs", 100 } }, rate);
                auto heard = toneAt (level, 1000, 1.0, rate);
                play (*made, heard);
                const auto under = std::max (0.0, -30 - level);
                INFO ("ratio " << ratio << ", range " << range << " dB, a tone at " << level << " dB");
                CHECK (peakDb (heard, heard.size() / 2) == Approx (level - std::min (range, under * (ratio - 1))).margin (0.05));
            }

    auto made = effect ("gate", { { "thresholdDb", -30 }, { "ratio", 3 }, { "rangeDb", 24 } }, rate);
    const auto& gate = dynamic_cast<gk::Gate&> (*made);
    CHECK (gate.reductionDb (-20) == 0.0);
    CHECK (gate.reductionDb (-30) == 0.0);
    CHECK (gate.reductionDb (-35) == Approx (-10));   // 5 dB under come out 15 under
    CHECK (gate.reductionDb (-60) == Approx (-24));   // never more than its range
}

TEST_CASE ("the gate starts closed, opens with its attack, holds, and closes with its release")
{
    const double rate = 48000;
    const double quiet = 0.0001, loud = 0.5;   // 80 and 6 dB under full scale
    const double range = 40;

    SECTION ("it starts closed: the first sample of a quiet sound is down by the range")
    {
        auto made = effect ("gate", { { "thresholdDb", -40 }, { "ratio", 20 }, { "rangeDb", range } }, rate);
        auto heard = steadyAt (quiet, 0.1, rate);
        const auto in = heard;
        play (*made, heard);
        CHECK (downDb (heard, in, 0) == Approx (range).margin (0.001));
        CHECK (downDb (heard, in, heard.size() - 1) == Approx (range).margin (0.001));
    }

    SECTION ("attack: after that time it is 63 % of the way open")
    {
        for (const double attackMs : { 1.0, 10.0, 50.0 })
        {
            auto made = effect ("gate", { { "thresholdDb", -40 }, { "ratio", 20 }, { "rangeDb", range }, { "attackMs", attackMs } }, rate);
            auto heard = steadyAt (loud, 1.0, rate);
            const auto in = heard;
            play (*made, heard);

            std::size_t reached = 0;

            while (reached < heard.size() && downDb (heard, in, reached) > range * std::exp (-1.0))
                ++reached;

            INFO ("attack " << attackMs << " ms");
            CHECK (static_cast<double> (reached) / rate * 1000.0 == Approx (attackMs).epsilon (0.02).margin (0.05));
            // And then it is open: the sound passes as it is
            CHECK (heard.back() == in.back());
        }
    }

    SECTION ("hold and release: it stays open for the hold, then closes")
    {
        for (const double releaseMs : { 50.0, 200.0 })
            for (const double holdMs : { 0.0, 100.0 })
            {
                const double attackMs = 1;
                auto made = effect ("gate", { { "thresholdDb", -40 }, { "ratio", 20 }, { "rangeDb", range }, { "attackMs", attackMs }, { "holdMs", holdMs }, { "releaseMs", releaseMs } }, rate);
                auto heard = steadyAt (loud, 0.5, rate);
                append (heard, steadyAt (quiet, 3.0, rate));
                const auto in = heard;
                play (*made, heard);
                const auto fell = static_cast<std::size_t> (0.5 * rate);

                INFO ("hold " << holdMs << " ms, release " << releaseMs << " ms");

                // Through the hold, the quiet sound passes as it is
                if (holdMs > 0)
                    CHECK (heard[fell + static_cast<std::size_t> (holdMs * 0.001 * rate) - 2] == in[fell]);

                auto closed = fell;

                while (closed < heard.size() && downDb (heard, in, closed) < range * (1.0 - std::exp (-1.0)))
                    ++closed;

                CHECK ((static_cast<double> (closed) / rate - 0.5) * 1000.0 == Approx (holdMs + releaseMs + attackMs).epsilon (0.03));
                CHECK (downDb (heard, in, heard.size() - 1) == Approx (range).margin (0.01));
            }
    }

    SECTION ("the louder side keeps it open for both")
    {
        auto made = effect ("gate", { { "thresholdDb", -40 }, { "ratio", 20 }, { "rangeDb", range }, { "holdMs", 20 } }, rate, 2);
        auto left = toneAt (-6, 1000, 1.0, rate), right = toneAt (-70, 1000, 1.0, rate);
        const auto was = right;
        float* both[] = { left.data(), right.data() };
        made->process (both, 2, static_cast<int> (left.size()));
        CHECK (peakDb (right, right.size() / 2) == Approx (-70).margin (0.001));
        CHECK (right.back() == was.back());
    }
}

//==============================================================================
// The de-esser

TEST_CASE ("a de-esser with nothing over its threshold leaves the sound exactly as it is")
{
    const double rate = 48000;

    // A loud low tone: almost nothing of it is in the part the de-esser listens to
    auto low = toneAt (-1, 200, 0.5, rate);
    const auto was = low;
    auto made = effect ("deEsser", { { "frequencyHz", 6000 }, { "thresholdDb", -30 } }, rate);
    CHECK (dynamic_cast<gk::DeEsser&> (*made).heardDb (200) < -55);
    play (*made, low);
    CHECK (low == was);

    // And a quiet top
    auto top = toneAt (-40, 9000, 0.5, rate);
    const auto wasTop = top;
    made->reset();
    play (*made, top);
    CHECK (top == wasTop);

    // With nothing it may take away
    auto loud = noise (4800, 41);
    const auto wasLoud = loud;
    play (*effect ("deEsser", { { "maxReductionDb", 0 }, { "thresholdDb", -60 } }, rate), loud);
    CHECK (loud == wasLoud);
}

TEST_CASE ("the de-esser brings the top down to its threshold, and never by more than its most")
{
    const double rate = 48000;

    for (const double level : { -25.0, -15.0, -5.0 })
        for (const double most : { 6.0, 24.0 })
        {
            // Far above the frequency, all of the tone is in what it listens to, and the shelf is all the way down
            auto made = effect ("deEsser", { { "frequencyHz", 2000 }, { "thresholdDb", -20 }, { "maxReductionDb", most } }, rate);
            const auto& deEsser = dynamic_cast<gk::DeEsser&> (*made);
            REQUIRE (deEsser.heardDb (12000) > -0.01);
            auto heard = toneAt (level, 12000, 1.0, rate);
            play (*made, heard);
            const auto taken = std::clamp (level + 20.0, 0.0, most);
            INFO ("a tone at " << level << " dB, at most " << most << " dB taken away");
            CHECK (toneDbAt (heard, 12000, rate, heard.size() / 2) == Approx (level - taken).margin (0.15));
            CHECK (deEsser.shelfDb (12000, taken) == Approx (-taken).margin (0.1));
        }
}

TEST_CASE ("the de-esser's shelf: all of it far above the frequency, half at it, nothing below")
{
    for (const double rate : { 44100.0, 96000.0 })
    {
        auto made = effect ("deEsser", { { "frequencyHz", 5000 } }, rate);
        const auto& deEsser = dynamic_cast<gk::DeEsser&> (*made);
        INFO ("at " << rate << " Hz");
        CHECK (deEsser.shelfDb (5000, 12) == Approx (-6).margin (0.05));
        CHECK (deEsser.shelfDb (500, 12) == Approx (0).margin (0.05));
        CHECK (deEsser.shelfDb (18000, 12) == Approx (-12).margin (0.2));
        CHECK (deEsser.shelfDb (5000, 0) == 0.0);
        CHECK (deEsser.heardDb (5000) == Approx (-3.01).margin (0.05));
        CHECK (deEsser.heardDb (1250) == Approx (-24.1).margin (1.0));   // two octaves below a 12 dB slope

        // Nowhere does it make anything louder
        for (double hz = 100; hz < rate * 0.45; hz *= 1.1)
            CHECK (deEsser.shelfDb (hz, 24) <= 1.0e-9);
    }
}

TEST_CASE ("what the de-esser does to a tone is what its shelf says, at any frequency")
{
    const double rate = 48000;

    for (const double hz : { 3000.0, 5000.0, 8000.0, 15000.0 })
    {
        auto made = effect ("deEsser", { { "frequencyHz", 5000 }, { "thresholdDb", -30 }, { "maxReductionDb", 24 } }, rate);
        const auto& deEsser = dynamic_cast<gk::DeEsser&> (*made);
        auto heard = toneAt (-10, hz, 1.0, rate);
        play (*made, heard);
        // What it listens to holds this much of the tone, and what is over the threshold there is how far the shelf goes
        const auto taken = std::clamp (-10 + deEsser.heardDb (hz) + 30.0, 0.0, 24.0);
        INFO ("a tone at " << hz << " Hz, the shelf " << taken << " dB down");
        CHECK (toneDbAt (heard, hz, rate, heard.size() / 2) == Approx (-10 + deEsser.shelfDb (hz, taken)).margin (0.15));
    }
}

TEST_CASE ("the de-esser turns down the top and leaves what is below it")
{
    const double rate = 48000;
    auto made = effect ("deEsser", { { "frequencyHz", 4000 }, { "thresholdDb", -24 }, { "maxReductionDb", 24 } }, rate);

    // A voice's body and its sibilance, as two tones
    auto heard = toneAt (-6, 200, 2.0, rate);
    const auto top = toneAt (-12, 10000, 2.0, rate);

    for (std::size_t i = 0; i < heard.size(); ++i)
        heard[i] += top[i];

    play (*made, heard);
    CHECK (toneDbAt (heard, 200, rate, heard.size() / 2) == Approx (-6).margin (0.02));
    // The top was 12 dB over the threshold. At two and a half times the frequency the shelf is nearly all the way down.
    CHECK (toneDbAt (heard, 10000, rate, heard.size() / 2) == Approx (-24).margin (0.5));

    SECTION ("when the sibilance is over it lets go, and the sound passes as it is again")
    {
        auto after = toneAt (-6, 200, 2.0, rate);
        const auto was = after;
        play (*made, after);
        CHECK (after.back() == was.back());
        CHECK (peakDb (after, after.size() / 2) == Approx (-6).margin (0.001));
    }

    SECTION ("both sides get the same: the side with the sibilance decides")
    {
        auto two = effect ("deEsser", { { "frequencyHz", 2000 }, { "thresholdDb", -20 }, { "maxReductionDb", 24 } }, rate, 2);
        auto left = toneAt (-8, 12000, 1.0, rate), right = toneAt (-30, 12000, 1.0, rate);
        float* both[] = { left.data(), right.data() };
        two->process (both, 2, static_cast<int> (left.size()));
        CHECK (toneDbAt (left, 12000, rate, left.size() / 2) == Approx (-20).margin (0.15));
        CHECK (toneDbAt (right, 12000, rate, right.size() / 2) == Approx (-42).margin (0.15));
    }
}

//==============================================================================
// The bus compressor

namespace
{
    // The bus compressor's curve, written out once more: a knee of 6 dB
    double busCurveDb (double levelDb, double thresholdDb, double ratio)
    {
        return curveDb (levelDb, thresholdDb, ratio, 6.0);
    }
}

TEST_CASE ("a bus compressor that has nothing to do leaves the sound exactly as it is")
{
    const auto source = noise (4800, 51, 0.05f);

    for (const json& set : { json ({ { "ratio", 1 }, { "thresholdDb", -40 } }), json ({ { "mixPercent", 0 }, { "thresholdDb", -40 }, { "makeupGainDb", 12 } }), json ({ { "thresholdDb", 0 } }) })
    {
        auto heard = source;
        play (*effect ("busCompressor", set, 48000), heard);
        INFO (set.dump());
        CHECK (heard == source);
    }
}

TEST_CASE ("a steady tone through the bus compressor comes out at the level its curve says")
{
    const double rate = 48000;

    for (const double ratio : { 2.0, 4.0, 10.0 })
        for (double level = -36; level <= 0; level += 3)
        {
            auto made = effect ("busCompressor", { { "thresholdDb", -18 }, { "ratio", ratio } }, rate);
            auto heard = toneAt (level, 1000, 2.0, rate);
            play (*made, heard);
            INFO ("ratio " << ratio << ", a tone at " << level << " dB");
            CHECK (peakDb (heard, heard.size() / 2) == Approx (busCurveDb (level, -18, ratio)).margin (0.1));
        }

    auto made = effect ("busCompressor", { { "thresholdDb", -20 }, { "ratio", 4 } }, rate);
    const auto& bus = dynamic_cast<gk::BusCompressor&> (*made);
    CHECK (bus.reductionDb (-23) == 0.0);                 // where the knee begins
    CHECK (bus.reductionDb (-17) == Approx (-2.25));      // where it ends
    CHECK (bus.reductionDb (-8) == Approx (-9));
}

TEST_CASE ("the bus compressor measures loudness, not peaks")
{
    const double rate = 48000;
    const json set = { { "thresholdDb", -20 }, { "ratio", 4 } };

    // A square wave and a tone with the same peak: the square is 3 dB louder, and is turned down by more
    auto tone = toneAt (-6, 1000, 2.0, rate);
    auto square = tone;

    for (auto& sample : square)
        sample = sample >= 0 ? 0.5f : -0.5f;

    play (*effect ("busCompressor", set, rate), tone);
    play (*effect ("busCompressor", set, rate), square);
    const auto peak = 20.0 * std::log10 (0.5);
    CHECK (peakDb (tone, tone.size() / 2) == Approx (busCurveDb (peak, -20, 4)).margin (0.1));
    CHECK (peakDb (square, square.size() / 2) == Approx (peak + (busCurveDb (peak + 3.01, -20, 4) - (peak + 3.01))).margin (0.1));

    // One sample at full scale is over before it has been measured: it passes as it is
    std::vector<float> click (4800, 0.0f);
    click[100] = 1.0f;
    const auto was = click;
    play (*effect ("busCompressor", set, rate), click);
    CHECK (click == was);
}

TEST_CASE ("the bus compressor can leave the low end out of what it reacts to")
{
    const double rate = 48000;
    const json set = { { "thresholdDb", -20 }, { "ratio", 4 }, { "releaseMs", 2000 } };

    // A bass drum's weight, as a loud tone at 50 Hz
    const auto source = toneAt (-6, 50, 3.0, rate);

    auto all = effect ("busCompressor", set, rate);
    auto heard = source;
    play (*all, heard);
    const auto measured = -6 + dynamic_cast<gk::BusCompressor&> (*all).heardDb (50);
    CHECK (measured == Approx (-6).margin (0.2));
    // So low, the loudness itself moves with each wave, and the compressor follows its top: up to 0.7 dB more
    CHECK (peakDb (heard, heard.size() / 2) == Approx (-6 + (busCurveDb (measured, -20, 4) - measured)).margin (0.6));

    auto json300 = set;
    json300["reactsAboveHz"] = 300;
    auto above = effect ("busCompressor", json300, rate);
    CHECK (dynamic_cast<gk::BusCompressor&> (*above).heardDb (50) < -30);
    heard = source;
    play (*above, heard);
    CHECK (heard == source);

    // What is above it is still heard: a tone at 1 kHz with the same setting is turned down
    auto high = toneAt (-6, 1000, 2.0, rate);
    above->reset();
    play (*above, high);
    CHECK (peakDb (high, high.size() / 2) == Approx (busCurveDb (-6, -20, 4)).margin (0.1));
}

TEST_CASE ("the bus compressor's attack and release, both sides, make-up gain and mix")
{
    const double rate = 48000;

    SECTION ("a longer attack lets more of the start through; in the end both are at the same level")
    {
        std::vector<double> early;

        for (const double attackMs : { 1.0, 30.0, 100.0 })
        {
            auto made = effect ("busCompressor", { { "thresholdDb", -24 }, { "ratio", 10 }, { "attackMs", attackMs } }, rate);
            auto heard = toneAt (-6, 1000, 2.0, rate);
            play (*made, heard);
            early.push_back (peakOf (std::vector<float> (heard.begin() + 1440, heard.begin() + 2400)));   // from 30 to 50 ms
            CHECK (peakDb (heard, heard.size() / 2) == Approx (busCurveDb (-6, -24, 10)).margin (0.1));
        }

        CHECK (early[0] < early[1]);
        CHECK (early[1] < early[2]);
    }

    SECTION ("after a loud passage it lets go within a few release times")
    {
        for (const double releaseMs : { 50.0, 300.0 })
        {
            auto made = effect ("busCompressor", { { "thresholdDb", -24 }, { "ratio", 10 }, { "releaseMs", releaseMs } }, rate);
            auto heard = toneAt (-6, 1000, 1.0, rate);
            append (heard, toneAt (-40, 1000, releaseMs * 0.012, rate));   // twelve release times
            const auto in = heard;
            play (*made, heard);
            const auto quietFrom = static_cast<std::size_t> (rate);

            // One release time (and the attack) after the fall, a good part of the reduction is still there
            const auto soon = quietFrom + static_cast<std::size_t> (releaseMs * 0.001 * rate);
            const auto downSoon = 20.0 * std::log10 (peakOf (std::vector<float> (in.begin() + static_cast<std::ptrdiff_t> (soon), in.begin() + static_cast<std::ptrdiff_t> (soon) + 96))
                                                    / peakOf (std::vector<float> (heard.begin() + static_cast<std::ptrdiff_t> (soon), heard.begin() + static_cast<std::ptrdiff_t> (soon) + 96)));
            const auto full = -6 - busCurveDb (-6, -24, 10);
            INFO ("release " << releaseMs << " ms");
            // The measuring itself takes 10 ms, and the attack as long again: more than the 37 % of a bare release
            CHECK (downSoon > full * 0.3);
            CHECK (downSoon < full * 0.75);
            CHECK (peakDb (heard, heard.size() - 960) == Approx (-40).margin (0.01));
        }
    }

    SECTION ("the louder side decides for both")
    {
        auto made = effect ("busCompressor", { { "thresholdDb", -24 }, { "ratio", 4 } }, rate, 2);
        auto left = toneAt (-6, 1000, 2.0, rate), right = toneAt (-30, 1000, 2.0, rate);
        float* both[] = { left.data(), right.data() };
        made->process (both, 2, static_cast<int> (left.size()));
        const auto down = -6 - busCurveDb (-6, -24, 4);
        CHECK (peakDb (left, left.size() / 2) == Approx (-6 - down).margin (0.1));
        CHECK (peakDb (right, right.size() / 2) == Approx (-30 - down).margin (0.1));
    }

    SECTION ("make-up gain comes after, and the mix adds the untouched sound")
    {
        auto made = effect ("busCompressor", { { "thresholdDb", -24 }, { "ratio", 4 }, { "makeupGainDb", 6 }, { "mixPercent", 25 } }, rate);
        auto heard = toneAt (-6, 1000, 2.0, rate);
        play (*made, heard);
        const auto expected = 0.25 * std::pow (10.0, (busCurveDb (-6, -24, 4) + 6) / 20.0) + 0.75 * std::pow (10.0, -6 / 20.0);
        CHECK (peakDb (heard, heard.size() / 2) == Approx (20.0 * std::log10 (expected)).margin (0.05));
    }
}

//==============================================================================
// Stereo width

namespace
{
    struct Sides { std::vector<float> left, right; };

    Sides playTwo (gk::Effect& e, Sides sound, int block = 512)
    {
        for (std::size_t at = 0; at < sound.left.size(); at += static_cast<std::size_t> (block))
        {
            float* both[] = { sound.left.data() + at, sound.right.data() + at };
            e.process (both, 2, static_cast<int> (std::min<std::size_t> (static_cast<std::size_t> (block), sound.left.size() - at)));
        }

        return sound;
    }

    std::vector<float> middleOf (const Sides& s)
    {
        std::vector<float> all (s.left.size());

        for (std::size_t i = 0; i < all.size(); ++i)
            all[i] = (s.left[i] + s.right[i]) * 0.5f;

        return all;
    }

    std::vector<float> sideOf (const Sides& s)
    {
        std::vector<float> all (s.left.size());

        for (std::size_t i = 0; i < all.size(); ++i)
            all[i] = (s.left[i] - s.right[i]) * 0.5f;

        return all;
    }
}

TEST_CASE ("stereo width at 100 % leaves the sound exactly as it is, and so does a sound with one channel")
{
    const Sides source { noise (4800, 61), noise (4800, 62) };
    const auto heard = playTwo (*effect ("stereoWidth", json::object(), 48000, 2), source);
    CHECK (heard.left == source.left);
    CHECK (heard.right == source.right);

    auto mono = source.left;
    play (*effect ("stereoWidth", { { "widthPercent", 0 }, { "monoBelow.on", true } }, 48000, 1), mono);
    CHECK (mono == source.left);
}

TEST_CASE ("stereo width is a gain on what differs between the sides, and leaves what they share")
{
    const double rate = 48000;
    const Sides source { noise (9600, 63), noise (9600, 64) };

    for (const double percent : { 0.0, 50.0, 100.0, 150.0, 200.0 })
    {
        const auto heard = playTwo (*effect ("stereoWidth", { { "widthPercent", percent } }, rate, 2), source);
        const auto middleBefore = middleOf (source), middleAfter = middleOf (heard), sideBefore = sideOf (source), sideAfter = sideOf (heard);
        double worstMiddle = 0, worstSide = 0;

        for (std::size_t i = 0; i < middleBefore.size(); ++i)
        {
            worstMiddle = std::max (worstMiddle, std::abs (static_cast<double> (middleAfter[i]) - middleBefore[i]));
            worstSide = std::max (worstSide, std::abs (static_cast<double> (sideAfter[i]) - sideBefore[i] * percent / 100.0));
        }

        INFO (percent << " %");
        CHECK (worstMiddle < 1.0e-7);
        CHECK (worstSide < 1.0e-7);
    }

    // At 0 % both sides are the same
    const auto mono = playTwo (*effect ("stereoWidth", { { "widthPercent", 0 } }, rate, 2), source);
    CHECK (mono.left == mono.right);

    // A sound that is the same on both sides passes whatever the width
    const Sides same { source.left, source.left };
    const auto still = playTwo (*effect ("stereoWidth", { { "widthPercent", 200 }, { "monoBelow.on", true } }, rate, 2), same);
    CHECK (still.left == same.left);
    CHECK (still.right == same.right);
}

TEST_CASE ("mono below a frequency: the low end goes to the middle, the rest stays where it was")
{
    for (const double rate : { 44100.0, 96000.0 })
    {
        auto made = effect ("stereoWidth", { { "monoBelow.on", true }, { "monoBelow.frequencyHz", 200 } }, rate, 2);
        const auto& width = dynamic_cast<gk::StereoWidth&> (*made);
        INFO ("at " << rate << " Hz");
        CHECK (width.sideDb (200) == Approx (-3.01).margin (0.05));
        CHECK (width.sideDb (50) == Approx (-24.1).margin (0.3));   // two octaves below a 12 dB slope
        CHECK (width.sideDb (5000) == Approx (0).margin (0.01));

        // A tone on the left only: half of it is middle, half is side
        for (const double hz : { 40.0, 100.0, 200.0, 1000.0, 8000.0 })
        {
            made->reset();
            Sides source { toneAt (-6, hz, 2.0, rate), std::vector<float> (static_cast<std::size_t> (2.0 * rate), 0.0f) };
            const auto heard = playTwo (*made, source);
            const auto from = heard.left.size() / 2;
            INFO ("a tone at " << hz << " Hz on the left");
            CHECK (toneDbAt (middleOf (heard), hz, rate, from) == Approx (-12.02).margin (0.01));
            CHECK (toneDbAt (sideOf (heard), hz, rate, from) == Approx (-12.02 + width.sideDb (hz)).margin (0.02));
        }
    }

    // Width and "mono below" together: the side is doubled above, and gone below
    auto both = effect ("stereoWidth", { { "widthPercent", 200 }, { "monoBelow.on", true }, { "monoBelow.frequencyHz", 300 } }, 48000, 2);
    const auto& width = dynamic_cast<gk::StereoWidth&> (*both);
    CHECK (width.sideDb (6000) == Approx (6.02).margin (0.01));
    CHECK (width.sideDb (30) < -30);
}
