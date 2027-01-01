// From sound to the answers of the analysis commands (measure.h).
#include "measure.h"

#include "project.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

using Catch::Approx;
using json = nlohmann::json;

namespace
{
    const double pi = 3.14159265358979323846;

    json track (const std::string& id, const std::string& kind, json output = nullptr, json sends = json::array())
    {
        return { { "id", id }, { "kind", kind }, { "name", id }, { "colour", nullptr }, { "locked", false }, { "volumeDb", -3.0 }, { "pan", 0.25 }, { "mute", false },
                 { "solo", false }, { "outputTrackId", output }, { "partId", nullptr }, { "sends", sends }, { "clips", json::array() },
                 { "plugins", json::array ({ { { "id", "plg_1" }, { "type", "eq" } } }) }, { "automation", json::array ({ { { "target", "volume" } } }) } };
    }

    // Drums and a bass into a bus, a voice beside it, two returns, a master with an effect
    json song()
    {
        const json toHall = json::array ({ { { "toTrackId", "trk_hall" }, { "levelDb", -6.0 } } });
        const json toBoth = json::array ({ { { "toTrackId", "trk_hall" }, { "levelDb", -6.0 } }, { { "toTrackId", "trk_echo" }, { "levelDb", -9.0 } } });
        return { { "sampleRate", 48000 }, { "revision", 7 }, { "name", "A song" },
                 { "tempoMap", json::array ({ { { "beat", 0.0 }, { "bpm", 120.0 } } }) }, { "timeSignature", { { "numerator", 4 }, { "denominator", 4 } } },
                 { "assets", json::array ({ { { "id", "ast_1" }, { "file", "audio/one.wav" }, { "bytes", 1000 }, { "lengthSeconds", 2.0 }, { "name", "one" } } }) },
                 { "sections", json::array ({ { { "id", "sec_1" }, { "name", "Verse" }, { "startBar", 1 }, { "lengthBars", 2 }, { "choices", json::array() } },
                                              { { "id", "sec_2" }, { "name", "Chorus" }, { "startBar", 3 }, { "lengthBars", 2 }, { "choices", json::array() } } }) },
                 { "tracks", json::array ({ track ("trk_drums", "audio", "trk_rhythm", toHall), track ("trk_bass", "audio", "trk_rhythm"), track ("trk_rhythm", "bus", nullptr, toHall),
                                            track ("trk_voice", "audio", nullptr, toBoth), track ("trk_hall", "return"), track ("trk_echo", "return"), track ("trk_master", "master") }) } };
    }

    std::vector<std::string> ids (const json& state)
    {
        std::vector<std::string> out;

        for (const auto& t : state["tracks"])
            out.push_back (t["id"].get<std::string>());

        return out;
    }

    const json& of (const json& state, const std::string& id)
    {
        for (const auto& t : state["tracks"])
            if (t["id"] == id)
                return t;

        FAIL ("no track " + id);
        return state;
    }

    std::vector<float> stereo (double seconds, const std::function<double (double)>& f, double rate = 48000.0)
    {
        std::vector<float> samples;

        for (long long n = 0; n < std::llround (seconds * rate); ++n)
        {
            const auto value = static_cast<float> (f (static_cast<double> (n) / rate));
            samples.push_back (value);
            samples.push_back (value);
        }

        return samples;
    }

    gk::Sound soundOf (const std::vector<float>& samples, double rate = 48000.0)
    {
        return { samples.data(), static_cast<long long> (samples.size()) / 2, 2, rate };
    }

    std::size_t band (double hz)
    {
        const auto& centres = gk::bandCentres();
        return static_cast<std::size_t> (std::find (centres.begin(), centres.end(), hz) - centres.begin());
    }
}

TEST_CASE ("a track alone")
{
    SECTION ("an audio track plays straight to a master that does nothing, without its sends")
    {
        const auto alone = gk::trackAlone (song(), "trk_voice", false);
        CHECK (ids (alone) == std::vector<std::string> { "trk_voice", "trk_master" });
        CHECK (of (alone, "trk_voice")["sends"].empty());
        CHECK (of (alone, "trk_voice")["volumeDb"] == -3.0);
        CHECK (of (alone, "trk_voice")["plugins"].size() == 1);
        CHECK (of (alone, "trk_master")["plugins"].empty());
        CHECK (of (alone, "trk_master")["volumeDb"] == 0.0);
        CHECK (of (alone, "trk_master")["automation"].empty());
    }

    SECTION ("a track that plays into a bus is heard without the bus; muted, it is measured all the same")
    {
        auto state = song();
        state["tracks"][0]["mute"] = true;
        const auto alone = gk::trackAlone (state, "trk_drums", false);
        CHECK (ids (alone) == std::vector<std::string> { "trk_drums", "trk_master" });
        CHECK (of (alone, "trk_drums")["outputTrackId"].is_null());
        CHECK (of (alone, "trk_drums")["mute"] == false);
    }

    SECTION ("a bus is heard with what plays into it")
    {
        const auto alone = gk::trackAlone (song(), "trk_rhythm", false);
        CHECK (ids (alone) == std::vector<std::string> { "trk_drums", "trk_bass", "trk_rhythm", "trk_master" });
        CHECK (of (alone, "trk_drums")["outputTrackId"] == "trk_rhythm");
        CHECK (of (alone, "trk_drums")["sends"].empty());
        CHECK (of (alone, "trk_drums")["plugins"].size() == 1);
    }

    SECTION ("before its effects: nothing of its own is on it")
    {
        const auto alone = gk::trackAlone (song(), "trk_rhythm", true);
        CHECK (of (alone, "trk_rhythm")["plugins"].empty());
        CHECK (of (alone, "trk_rhythm")["automation"].empty());
        CHECK (of (alone, "trk_rhythm")["volumeDb"] == 0.0);
        CHECK (of (alone, "trk_rhythm")["pan"] == 0.0);
        // What plays into it keeps what it has
        CHECK (of (alone, "trk_bass")["plugins"].size() == 1);
    }

    SECTION ("a return is heard with what is sent to it, and nothing else")
    {
        const auto alone = gk::trackAlone (song(), "trk_hall", false);
        CHECK (ids (alone) == std::vector<std::string> { "trk_drums", "trk_bass", "trk_rhythm", "trk_voice", "trk_hall", "trk_measured00sink", "trk_master" });
        CHECK (of (alone, "trk_voice")["sends"].size() == 1);
        CHECK (of (alone, "trk_voice")["sends"][0]["toTrackId"] == "trk_hall");
        CHECK (of (alone, "trk_voice")["outputTrackId"] == "trk_measured00sink");
        CHECK (of (alone, "trk_rhythm")["outputTrackId"] == "trk_measured00sink");
        CHECK (of (alone, "trk_drums")["outputTrackId"] == "trk_rhythm");
        CHECK (of (alone, "trk_measured00sink")["volumeDb"] == -100.0);
        CHECK (of (alone, "trk_hall")["outputTrackId"].is_null());
    }

    SECTION ("the master and a track that is not there are refused")
    {
        try
        {
            gk::trackAlone (song(), "trk_master", false);
            FAIL ("not refused");
        }
        catch (const gk::CommandError& refusal)
        {
            CHECK (refusal.code == "INVALID");
            CHECK (refusal.data["at"] == "/trackId");
        }

        try
        {
            gk::trackAlone (song(), "trk_nothing", false);
            FAIL ("not refused");
        }
        catch (const gk::CommandError& refusal)
        {
            CHECK (refusal.code == "NOT_FOUND");
        }
    }
}

TEST_CASE ("a name for a sound")
{
    const auto key = gk::soundKey (song(), 0, 8, nullptr);
    CHECK (key.size() == 32);
    CHECK (key == gk::soundKey (song(), 0, 8, nullptr));

    SECTION ("what is not heard does not change it")
    {
        auto state = song();
        state["revision"] = 99;
        state["name"] = "Another name";
        state["tracks"][0]["name"] = "Kit";
        state["tracks"][0]["colour"] = "#ff0000";
        state["tracks"][0]["locked"] = true;
        state["sections"] = json::array();
        CHECK (gk::soundKey (state, 0, 8, nullptr) == key);
    }

    SECTION ("what is heard does")
    {
        auto level = song(), effect = song(), tempo = song(), file = song();
        level["tracks"][1]["volumeDb"] = -3.5;
        effect["tracks"][3]["plugins"][0]["type"] = "compressor";
        tempo["tempoMap"][0]["bpm"] = 121.0;
        file["assets"][0]["bytes"] = 1001;

        for (const auto& changed : { level, effect, tempo, file })
            CHECK (gk::soundKey (changed, 0, 8, nullptr) != key);

        CHECK (gk::soundKey (song(), 0, 7, nullptr) != key);
        CHECK (gk::soundKey (song(), 1, 8, nullptr) != key);
        CHECK (gk::soundKey (song(), 0, 8, { { "sections", 2 } }) != key);
        CHECK (gk::soundKey (gk::trackAlone (song(), "trk_voice", false), 0, 8, nullptr) != gk::soundKey (gk::trackAlone (song(), "trk_voice", true), 0, 8, nullptr));
    }

    SECTION ("an audio file by its place and size")
    {
        const auto asset = song()["assets"][0];
        auto other = asset;
        other["bytes"] = 2000;
        auto renamed = asset;
        renamed["name"] = "two";
        CHECK (gk::assetKey (asset) != gk::assetKey (other));
        CHECK (gk::assetKey (asset) == gk::assetKey (renamed));
        CHECK (gk::assetKey (asset) != key);
    }
}

TEST_CASE ("the sections that lie in a stretch of the song")
{
    // 120 bpm in four-four: a bar is two seconds. Verse 0 to 4, chorus 4 to 8.
    const auto all = gk::sectionsIn (song(), 0, 100);
    REQUIRE (all.size() == 2);
    CHECK (all[0].id == "sec_1");
    CHECK (all[0].name == "Verse");
    CHECK (all[0].fromSeconds == Approx (0.0));
    CHECK (all[0].toSeconds == Approx (4.0));
    CHECK (all[1].fromSeconds == Approx (4.0));
    CHECK (all[1].toSeconds == Approx (8.0));

    // From the third second: the verse's last second, and the chorus from one second into the render
    const auto part = gk::sectionsIn (song(), 3, 6);
    REQUIRE (part.size() == 2);
    CHECK (part[0].fromSeconds == Approx (0.0));
    CHECK (part[0].toSeconds == Approx (1.0));
    CHECK (part[1].fromSeconds == Approx (1.0));
    CHECK (part[1].toSeconds == Approx (3.0));

    // Half a second of a section is not measured as one
    CHECK (gk::sectionsIn (song(), 3.5, 8).size() == 1);
}

TEST_CASE ("the bars of the song in a stretch, and how loud each of them is")
{
    // 120 bpm in four-four: a bar is two seconds
    const auto all = gk::barsIn (song(), 0, 8);
    CHECK (all.first == 1);
    REQUIRE (all.edges.size() == 5);
    CHECK (all.edges[0] == Approx (0.0));
    CHECK (all.edges[1] == Approx (2.0));
    CHECK (all.edges[4] == Approx (8.0));

    // From the third second: the first bar that begins there is the third, one second in. The last one that
    // begins before the ninth second ends after it.
    const auto part = gk::barsIn (song(), 3, 9);
    CHECK (part.first == 3);
    REQUIRE (part.edges.size() == 4);
    CHECK (part.edges[0] == Approx (1.0));
    CHECK (part.edges[3] == Approx (7.0));

    // No bar begins in it
    CHECK (gk::barsIn (song(), 0.5, 1.2).edges.size() < 2);
    // Never more than asked for, however long the stretch
    CHECK (gk::barsIn (song(), 0, 1.0e9, 16).edges.size() == 17);

    // A bar with nothing in it, a quiet one, one 12 dB louder, a quiet one again, and a quarter of a fifth
    const auto samples = stereo (8.5, [] (double t) { return t < 2.0 ? 0.0 : (t >= 4.0 && t < 6.0 ? 0.4 : 0.1) * std::sin (2.0 * pi * 1000.0 * t); });
    const auto reading = gk::readingOf (soundOf (samples), {}, false, gk::barsIn (song(), 0, 1.0e9));
    REQUIRE (reading.contains ("bars"));
    CHECK (reading["bars"]["first"] == 1);
    const auto& lufs = reading["bars"]["lufs"];
    REQUIRE (lufs.size() == 4);
    CHECK (lufs[0].is_null());
    // A sine of 0.1 on both sides at 1 kHz, which is what the measure is set by: -20 LUFS
    CHECK (lufs[1].get<double>() == Approx (-20.0).margin (0.3));
    CHECK (lufs[2].get<double>() - lufs[1].get<double>() == Approx (12.0).margin (0.3));
    CHECK (lufs[3].get<double>() == Approx (lufs[1].get<double>()).margin (0.3));

    // Without bars asked for there are none in the answer: a track, a recording
    CHECK_FALSE (gk::readingOf (soundOf (samples), {}, false).contains ("bars"));
    CHECK_FALSE (gk::analysisOf (gk::readingOf (soundOf (samples), {}, false, gk::barsIn (song(), 0, 8))).value ("bars", json()).is_null());
}

TEST_CASE ("everything that is measured on one sound")
{
    // A quiet verse at 200 Hz and a chorus 12 dB louder at 2 kHz
    const auto samples = stereo (8.0, [] (double t) { return t < 4.0 ? 0.1 * std::sin (2.0 * pi * 200.0 * t) : 0.4 * std::sin (2.0 * pi * 2000.0 * t); });
    const auto reading = gk::readingOf (soundOf (samples), gk::sectionsIn (song(), 0, 8), false);

    CHECK (reading["seconds"] == 8.0);
    CHECK (reading["channels"] == 2);
    CHECK (reading["peaks"]["sampleDb"].get<double>() == Approx (-8.0).margin (0.11));
    CHECK (reading["peaks"]["trueDb"].get<double>() >= reading["peaks"]["sampleDb"].get<double>());
    CHECK (reading["loudness"]["integratedLufs"].is_number());
    CHECK (reading["loudness"]["shortTermMaxLufs"].get<double>() > reading["loudness"]["integratedLufs"].get<double>());
    CHECK (reading["dynamics"]["crestDb"].get<double>() > 3.0);
    CHECK (reading["spectrum"].size() == 30);
    CHECK (reading["stereo"]["correlation"] == 1.0);
    CHECK (reading["stereo"]["monoLossDb"] == 0.0);
    CHECK (reading["stereo"]["widthByBand"].size() == 30);
    CHECK (reading["problems"].empty());
    CHECK_FALSE (reading.contains ("tempo"));
    CHECK (reading["bands"]["rows"].size() == 16);

    REQUIRE (reading["sections"].size() == 2);
    const auto& verse = reading["sections"][0];
    const auto& chorus = reading["sections"][1];
    CHECK (verse["sectionId"] == "sec_1");
    CHECK (verse["name"] == "Verse");
    CHECK (chorus["fromSeconds"] == 4.0);
    // 12 dB more level, and the weighting gives 2 kHz some 3 dB more than 200 Hz
    CHECK (chorus["integratedLufs"].get<double>() - verse["integratedLufs"].get<double>() == Approx (15.4).margin (0.5));
    CHECK (verse["spectrum"][band (200.0)].get<double>() > -20.0);
    // The last third of a second of a section is measured in a piece that reaches into the next one
    CHECK (verse["spectrum"][band (2000.0)].get<double>() < -25.0);
    CHECK (chorus["spectrum"][band (200.0)].get<double>() < -40.0);
    CHECK (chorus["spectrum"][band (2000.0)].get<double>() > -10.0);

    SECTION ("what is answered has no bands over time, and says which bands the numbers are of")
    {
        const auto analysis = gk::analysisOf (reading);
        CHECK_FALSE (analysis.contains ("bands"));
        CHECK (analysis["bandsHz"].size() == 30);
        CHECK (analysis["bandsHz"][17] == 1250.0);
        // Small enough for an agent to read: SPEC's limit is 2,000 tokens for a measurement, some 8,000 letters
        CHECK (analysis.dump().size() < 6000);
    }

    SECTION ("with tempo and key for a recording: a low confidence is to be confirmed")
    {
        const auto clicks = stereo (12.0, [] (double t)
        {
            const auto since = std::fmod (t, 0.5);
            return since < 0.03 ? 0.8 * std::exp (-since * 200.0) * std::sin (2.0 * pi * 1800.0 * since) : 0.0;
        });
        const auto recorded = gk::readingOf (soundOf (clicks), {}, true);
        CHECK (recorded["tempo"]["bpm"].get<double>() == Approx (120.0).margin (0.3));
        CHECK (recorded["tempo"]["toConfirm"] == false);
        // 24 clicks. The one the file starts with has no moment before it to rise against.
        CHECK (recorded["tempo"]["onsets"] == 23);
        CHECK (recorded["tempo"]["firstOnsets"].size() == 16);
        CHECK (recorded["key"].contains ("toConfirm"));
        CHECK (recorded["sections"].empty());

        const auto steady = gk::readingOf (soundOf (stereo (6.0, [] (double t) { return 0.2 * std::sin (2.0 * pi * 440.0 * t); })), {}, true);
        CHECK (steady["tempo"]["bpm"].is_null());
        CHECK (steady["tempo"]["toConfirm"] == false);
        CHECK (steady["tempo"]["firstBeatSeconds"].is_null());
    }

    SECTION ("silence is read without numbers that are not there, and no sound gives nothing")
    {
        const auto silent = gk::readingOf (soundOf (stereo (2.0, [] (double) { return 0.0; })), {}, true);
        CHECK (silent["loudness"]["integratedLufs"].is_null());
        CHECK (silent["peaks"]["trueDb"].is_null());
        CHECK (silent["dynamics"]["crestDb"].is_null());
        CHECK (silent["problems"][0]["kind"] == "silent");
        CHECK (silent["key"]["key"].is_null());
        CHECK (gk::readingOf ({ nullptr, 0, 2, 48000.0 }, {}, false).is_null());
    }
}

TEST_CASE ("which tracks cover which")
{
    const auto read = [] (const std::function<double (double)>& f) { return gk::readingOf (soundOf (stereo (6.0, f)), {}, false); };
    const auto voice = read ([] (double t) { return 0.1 * std::sin (2.0 * pi * 1000.0 * t); });
    const auto guitar = read ([] (double t) { return t < 3.0 ? 0.0 : 0.3 * std::sin (2.0 * pi * 1000.0 * t) + 0.3 * std::sin (2.0 * pi * 250.0 * t); });
    const auto bass = read ([] (double t) { return 0.4 * std::sin (2.0 * pi * 63.0 * t); });

    const auto masking = gk::maskingBetween ({ { "trk_voice", voice }, { "trk_guitar", guitar }, { "trk_bass", bass } });
    CHECK (masking["bandsHz"].size() == 30);
    CHECK (masking["leftOut"] == 0);
    // The voice is covered by the guitar in the second half. Nothing else covers anything by enough to say.
    REQUIRE (masking["pairs"].size() == 1);
    const auto& pair = masking["pairs"][0];
    CHECK (pair["coveredTrackId"] == "trk_voice");
    CHECK (pair["byTrackId"] == "trk_guitar");
    CHECK (pair["score"].get<double>() == Approx (0.5).margin (0.08));
    CHECK (pair["worstBands"][0]["hz"] == 1000.0);
    CHECK (pair["worstBands"][0]["score"].get<double>() == Approx (0.5).margin (0.08));
    CHECK (pair["worst"]["fromSeconds"].get<double>() >= 2.0);
    CHECK (pair["worst"]["score"].get<double>() > 0.7);

    SECTION ("only the worst are said, with how many were left out")
    {
        const auto two = gk::maskingBetween ({ { "trk_a", voice }, { "trk_b", voice }, { "trk_c", voice } }, 4);
        CHECK (two["pairs"].size() == 4);
        CHECK (two["leftOut"] == 2);
        CHECK (two["pairs"][0]["score"] == 1.0);
    }
}

TEST_CASE ("what is different between two readings")
{
    const auto read = [] (const std::function<double (double)>& f) { return gk::readingOf (soundOf (stereo (6.0, f)), {}, false); };
    const auto before = read ([] (double t) { return 0.1 * std::sin (2.0 * pi * 200.0 * t) + 0.1 * std::sin (2.0 * pi * 4000.0 * t); });
    // 6 dB louder all over, and a further 6 dB at 4 kHz
    const auto after = read ([] (double t) { return 0.2 * std::sin (2.0 * pi * 200.0 * t) + 0.4 * std::sin (2.0 * pi * 4000.0 * t); });
    const auto compared = gk::differenceOf (before, after);
    const auto& difference = compared["difference"];

    CHECK (difference["truePeakDb"].get<double>() == Approx (9.5).margin (0.5));
    CHECK (difference["integratedLufs"].get<double>() > 6.0);
    CHECK (difference["spectrum"].size() == 30);
    CHECK (difference["spectrum"][band (200.0)].get<double>() == Approx (6.0).margin (0.2));
    CHECK (difference["spectrum"][band (4000.0)].get<double>() == Approx (12.0).margin (0.2));
    // A band that is empty in both is no difference
    CHECK (difference["spectrum"][band (1000.0)] == 0.0);
    CHECK (difference["correlation"] == 0.0);

    std::string all;

    for (const auto& line : compared["words"])
        all += line.get<std::string>() + "\n";

    CAPTURE (all);
    CHECK (all.find ("LU louder") != std::string::npos);
    CHECK (all.find ("true peak is") != std::string::npos);
    CHECK (all.find ("less around 200 Hz") != std::string::npos);

    SECTION ("the same twice is no difference")
    {
        const auto same = gk::differenceOf (before, before);
        CHECK (same["difference"]["integratedLufs"] == 0.0);
        REQUIRE (same["words"].size() == 1);
        CHECK (same["words"][0] == "Nothing that was measured is different by enough to say.");
    }

    SECTION ("against silence, what can't be compared is left empty")
    {
        const auto silent = read ([] (double) { return 0.0; });
        const auto against = gk::differenceOf (silent, after);
        CHECK (against["difference"]["integratedLufs"].is_null());
        CHECK (against["difference"]["truePeakDb"].is_null());
        CHECK (against["difference"]["spectrum"][band (4000.0)].is_number());
    }
}

TEST_CASE ("how long a song takes to measure")
{
    // Three minutes of a chord with noise under it, the sides a little apart
    std::vector<float> samples;
    samples.reserve (48000 * 180 * 2);
    std::uint32_t state = 7;

    for (long long n = 0; n < 48000LL * 180; ++n)
    {
        const auto t = static_cast<double> (n) / 48000.0;
        state = state * 1664525u + 1013904223u;
        const auto noise = 0.02 * (static_cast<double> (state >> 8) / 8388608.0 - 1.0);
        const auto beat = std::fmod (t, 0.5) < 0.05 ? 0.3 * std::sin (2.0 * pi * 90.0 * t) : 0.0;
        const auto chord = 0.1 * (std::sin (2.0 * pi * 220.0 * t) + std::sin (2.0 * pi * 277.2 * t) + std::sin (2.0 * pi * 329.6 * t));
        samples.push_back (static_cast<float> (chord + beat + noise));
        samples.push_back (static_cast<float> (chord + beat - noise));
    }

    const auto timed = [&] (bool timingAndKey)
    {
        const auto from = std::chrono::steady_clock::now();
        const auto reading = gk::readingOf (soundOf (samples), {}, timingAndKey);
        const auto ms = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now() - from).count();
        CHECK (reading["seconds"] == 180.0);
        return ms;
    };

    const auto mix = timed (false), file = timed (true);
    WARN ("three minutes of stereo sound: measured as a mix in " << mix << " ms, as a recording with tempo and key in " << file << " ms");
    // Seconds, not minutes: it runs beside the engine, and the person waits for the top bar
    CHECK (mix < 20000.0);
    CHECK (file < 30000.0);
}
