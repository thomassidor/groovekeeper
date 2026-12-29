// Automation on its own: a lane's points read as values over time, through a tempo map, and what the audio thread
// does with them, which takes no memory.
#include "automation.h"
#include "effects/effect.h"
#include "project_commands.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <cstdlib>
#include <new>
#include <random>
#include <string>
#include <vector>

using Catch::Approx;
using json = nlohmann::json;

// Every piece of memory this program takes is counted while `counting` is set: the way to hold "takes no memory" to
// its word. These replace the ones of the standard library for the whole test program.
namespace
{
    std::atomic<bool> counting { false };
    std::atomic<long long> taken { 0 };
}

void* operator new (std::size_t size)
{
    if (counting.load (std::memory_order_relaxed))
        ++taken;

    if (auto* memory = std::malloc (size > 0 ? size : 1))
        return memory;

    throw std::bad_alloc();
}

void operator delete (void* memory) noexcept                { std::free (memory); }
void operator delete (void* memory, std::size_t) noexcept   { std::free (memory); }

namespace
{
    json points (std::initializer_list<std::pair<double, double>> all)
    {
        json list = json::array();

        for (const auto& [beat, value] : all)
            list.push_back ({ { "beat", beat }, { "value", value } });

        return list;
    }

    json song (json tempoMap, int denominator = 4)
    {
        return { { "tempoMap", std::move (tempoMap) }, { "timeSignature", { { "numerator", 4 }, { "denominator", denominator } } } };
    }

    const json steady = json::array ({ { { "beat", 0 }, { "bpm", 120 } } });
}

TEST_CASE ("a lane: its points, straight lines between them, and the ends held")
{
    const gk::Timeline timeline (song (steady));   // a beat is half a second

    SECTION ("one point is one value everywhere")
    {
        const gk::Lane lane (points ({ { 4, -6 } }), timeline);
        CHECK (! lane.empty());
        CHECK (lane.at (-1) == -6);
        CHECK (lane.at (0) == -6);
        CHECK (lane.at (2) == -6);
        CHECK (lane.at (1000) == -6);
        CHECK (gk::Lane().empty());
        CHECK (gk::Lane().at (1) == 0);
    }

    SECTION ("between two points the value is on the line; before the first and after the last it stays")
    {
        const gk::Lane lane (points ({ { 2, 0 }, { 6, -12 } }), timeline);
        REQUIRE (lane.points().size() == 2);
        CHECK (lane.points()[0].seconds == 1.0);
        CHECK (lane.points()[1].seconds == 3.0);
        CHECK (lane.at (0.5) == 0);
        CHECK (lane.at (1.0) == 0);
        CHECK (lane.at (1.5) == Approx (-3));
        CHECK (lane.at (2.0) == Approx (-6));
        CHECK (lane.at (3.0) == -12);
        CHECK (lane.at (9.0) == -12);
    }

    SECTION ("two points at one beat are a jump: before it the first value, on it and after it the second")
    {
        const gk::Lane lane (points ({ { 0, 1 }, { 2, 1 }, { 2, 5 }, { 4, 7 } }), timeline);
        CHECK (lane.at (0.999999) == 1);
        CHECK (lane.at (1.0) == 5);
        CHECK (lane.at (1.5) == Approx (6));

        // Also when the lane starts or ends with one
        const gk::Lane ends (points ({ { 2, 0 }, { 2, 3 }, { 4, 3 }, { 4, 9 } }), timeline);
        CHECK (ends.at (0.5) == 0);
        CHECK (ends.at (1.0) == 3);
        CHECK (ends.at (1.999999) == 3);
        CHECK (ends.at (2.0) == 9);
        CHECK (ends.at (5.0) == 9);
    }

    SECTION ("read on from where the last reading was, forwards, backwards and in leaps: the same value as read afresh")
    {
        json all = json::array();
        std::mt19937 random (7);
        double beat = 0;

        for (int i = 0; i < 300; ++i)
        {
            beat += random() % 4 == 0 ? 0.0 : static_cast<double> (random() % 1000) / 250.0;
            all.push_back ({ { "beat", beat }, { "value", static_cast<double> (random() % 2001) / 100.0 - 10.0 } });
        }

        // No more than two at one beat, as the command layer has it
        for (std::size_t i = 2; i < all.size(); ++i)
            if (all[i]["beat"] == all[i - 2]["beat"])
                all[i]["beat"] = all[i]["beat"].get<double>() + 0.125;

        for (std::size_t i = 1; i < all.size(); ++i)
            if (all[i]["beat"].get<double>() < all[i - 1]["beat"].get<double>())
                all[i]["beat"] = all[i - 1]["beat"];

        const gk::Lane lane (all, timeline);
        const auto end = lane.points().back().seconds + 5.0;
        std::size_t near = 0;
        double seconds = -1.0;

        // Forwards in small steps, as playing does
        for (; seconds < end; seconds += 0.0137)
            REQUIRE (lane.at (seconds, near) == lane.at (seconds));

        // Anywhere
        for (int i = 0; i < 20000; ++i)
        {
            seconds = static_cast<double> (random() % 100000) / 100000.0 * (end + 2.0) - 1.0;
            REQUIRE (lane.at (seconds, near) == lane.at (seconds));
        }

        // A place to read on from that is no place in this lane
        near = 100000;
        CHECK (lane.at (1.0, near) == lane.at (1.0));
    }
}

TEST_CASE ("a lane over a change of tempo is straight in beats")
{
    // 120 bpm, 60 from beat 4 on, 240 from beat 8 on: beat 4 is at 2 s, beat 8 at 6 s
    const gk::Timeline timeline (song (json::array ({ { { "beat", 0 }, { "bpm", 120 } }, { { "beat", 4 }, { "bpm", 60 } }, { { "beat", 8 }, { "bpm", 240 } } })));
    const gk::Lane lane (points ({ { 2, 0 }, { 10, 16 }, { 12, 0 } }), timeline);

    // A point where the tempo changes under a line, with the line's value there
    REQUIRE (lane.points().size() == 5);
    CHECK (lane.points()[1].seconds == Approx (2.0));
    CHECK (lane.points()[1].value == Approx (4.0));
    CHECK (lane.points()[2].seconds == Approx (6.0));
    CHECK (lane.points()[2].value == Approx (12.0));

    for (double beat = 0; beat < 14; beat += 0.01)
    {
        const auto expected = beat <= 2 ? 0.0 : beat <= 10 ? (beat - 2) * 2.0 : beat <= 12 ? 16.0 - (beat - 10) * 8.0 : 0.0;
        CAPTURE (beat);
        REQUIRE (lane.at (timeline.secondsAt (beat)) == Approx (expected).margin (1.0e-9));
    }

    // A change of tempo right on a point, or outside the lane, adds nothing
    CHECK (gk::Lane (points ({ { 4, 0 }, { 8, 1 } }), timeline).points().size() == 2);
    CHECK (gk::Lane (points ({ { 9, 0 }, { 20, 1 } }), timeline).points().size() == 2);
    // And a jump at a change of tempo stays a jump
    const gk::Lane jump (points ({ { 4, 0 }, { 4, 1 } }), timeline);
    CHECK (jump.at (1.999) == 0);
    CHECK (jump.at (2.0) == 1);
}

TEST_CASE ("which parameters of the bundled effects can be automated")
{
    int can = 0, cannot = 0;

    for (const auto& effect : gk::bundledEffects())
        for (const auto& row : effect["parameters"])
        {
            const auto yes = gk::canBeAutomated (row);
            (yes ? can : cannot)++;
            CAPTURE (effect["type"], row["id"]);

            // Only a number with a lowest and a highest value
            if (yes)
            {
                CHECK (row["kind"] == "number");
                CHECK (row.contains ("min"));
                CHECK (row.contains ("max"));
                CHECK (! row.contains ("values"));
            }

            if (row["kind"] != "number")
                CHECK (! yes);
        }

    CHECK (can > 50);
    CHECK (cannot > 20);

    // The two that are numbers and still can't: a change of either is a jump in the sound
    const auto* reverb = gk::bundledEffect ("reverb");
    REQUIRE (reverb != nullptr);

    for (const auto& row : (*reverb)["parameters"])
        CHECK (gk::canBeAutomated (row) == (row["id"] != "sizePercent" && row["id"] != "preDelayMs"));
}

TEST_CASE ("an effect's values: a number is given another value, within its range")
{
    const auto* table = gk::bundledEffect ("compressor");
    REQUIRE (table != nullptr);
    gk::Parameters values (*table, json ({ { "thresholdDb", -20 }, { "ratio", 4 } }));
    const auto threshold = values.indexOf ("thresholdDb");
    REQUIRE (threshold >= 0);
    CHECK (values.number ("thresholdDb") == -20);

    values.put (threshold, -35.5);
    CHECK (values.number ("thresholdDb") == -35.5);
    CHECK (values.number ("ratio") == 4);

    // Outside its range it is the nearest it can be; what is no number changes nothing
    values.put (threshold, 1000);
    CHECK (values.number ("thresholdDb") == 0);
    values.put (threshold, -1000);
    CHECK (values.number ("thresholdDb") == -60);
    values.put (threshold, std::nan (""));
    CHECK (values.number ("thresholdDb") == -60);
    values.put (-1, 3);
    values.put (1000, 3);

    // Only numbers have a place for it
    CHECK (values.indexOf ("nothing") == -1);
    CHECK (values.indexOf ("sidechainTrackId") == -1);
    const auto* eq = gk::bundledEffect ("eq");
    REQUIRE (eq != nullptr);
    const gk::Parameters ofEq (*eq, json::object());
    CHECK (ofEq.indexOf ("band1.on") == -1);
    CHECK (ofEq.indexOf ("band1.shape") == -1);
    CHECK (ofEq.indexOf ("band8.gainDb") >= 0);

    // A copy is its own
    auto copy = values;
    copy.put (threshold, -10);
    CHECK (values.number ("thresholdDb") == -60);
    CHECK (copy.number ("thresholdDb") == -10);
}

TEST_CASE ("what automation does on the audio thread takes no memory, for every effect and every number of it")
{
    // The count counts: a list that is made is seen
    {
        taken = 0;
        counting = true;
        std::vector<int> list (static_cast<std::size_t> (gk::bundledEffects().size()) + 5, 1);
        counting = false;
        REQUIRE (list.back() == 1);
        REQUIRE (taken.load() >= 1);
    }

    for (const auto& table : gk::bundledEffects())
    {
        const auto type = table["type"].get<std::string>();
        CAPTURE (type);
        auto effect = gk::makeEffect (type);
        REQUIRE (effect != nullptr);
        gk::Parameters values (table, json::object());
        effect->set (values);
        effect->prepare (48000.0, 2);
        effect->reset();

        struct Ridden { int index; double min, max; gk::Lane lane; std::size_t near = 0; };
        std::vector<Ridden> ridden;
        const gk::Timeline timeline (song (steady));

        for (const auto& row : table["parameters"])
            if (gk::canBeAutomated (row))
            {
                const auto min = row["min"].get<double>(), max = row["max"].get<double>();
                ridden.push_back ({ values.indexOf (row["id"].get<std::string>()), min, max, gk::Lane (points ({ { 0, min }, { 1, max }, { 1, min }, { 3, (min + max) / 2 } }), timeline) });
                REQUIRE (ridden.back().index >= 0);
            }

        REQUIRE (! ridden.empty());
        std::vector<float> left (64), right (64);
        std::uint32_t state = 12345u;

        // Once before the count: what an effect sets up the first time it is run is not what is asked here
        float* both[] = { left.data(), right.data() };
        effect->process (both, 2, 64);

        taken = 0;
        counting = true;

        for (int step = 0; step < 1200; ++step)
        {
            for (auto& sample : left)
            {
                state = state * 1664525u + 1013904223u;
                sample = (static_cast<float> (state >> 8) / 16777216.0f - 0.5f) * 0.5f;
            }

            right = left;   // of the same size: nothing is taken for it

            for (auto& one : ridden)
                values.put (one.index, one.lane.at (step * 64 / 48000.0, one.near));

            effect->set (values);
            effect->tempo (100.0 + step % 50);
            effect->process (both, 2, 64);
        }

        counting = false;
        CHECK (taken.load() == 0);

        // And the sound is still sound
        for (const auto sample : left)
            REQUIRE (std::isfinite (sample));
    }
}
