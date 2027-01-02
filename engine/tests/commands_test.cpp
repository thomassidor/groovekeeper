// Every command that changes a project: a valid case, an invalid one, a locked track, a conflict, and undo
// (SPEC section 16). Then what each group of commands does in detail.
#include "project_commands.h"
#include "project_fixture.h"

#include <catch2/catch_approx.hpp>

#include <cstring>
#include <fstream>
#include <set>

using namespace gkt;
using Catch::Approx;

namespace
{
    // Ids the tests choose themselves, so the cases below can name them
    const std::string A = "ast_aaaaaaaaaaaa", M = "ast_mmmmmmmmmmmm", T1 = "trk_111111111111", T2 = "trk_222222222222",
                      B1 = "trk_bbbbbbbbbbbb", R1 = "trk_rrrrrrrrrrrr", C1 = "clp_111111111111", C2 = "clp_222222222222",
                      P1 = "prt_111111111111", P2 = "prt_222222222222", V1 = "var_111111111111", V2 = "var_222222222222", S1 = "sec_111111111111",
                      E1 = "plg_111111111111", E2 = "plg_222222222222", X1 = "plg_xxxxxxxxxxxx", tape = "VST3-Made Up Tape-1a2b3c4d-5e6f7a8b";

    // A small project: a 12.5 second stereo file and a 3 second mono one; two audio tracks, a bus and a return.
    // On the first track one clip, from 4 to 8 seconds (beat 8 to 16 at 120 bpm), which starts 1 second into its file.
    // Two parts with one variant each: "Bass" of the first file, and "Shaker" of the second, which the second track belongs to.
    // Two EQs on the first track, the second with one band switched on. The second track's pan is automated.
    struct Song
    {
        Song() : host (schemas, withProbe())
        {
            run ("project.create", { { "folder", text (scratch.path / "song") }, { "name", "Song" } });
            run ("asset.import", { { "path", text (pretendAudio (scratch.path / "in" / "bass take.wav", 12.5)) }, { "id", A } });
            run ("asset.import", { { "path", text (pretendAudio (scratch.path / "in" / "shaker.wav", 3.0, 1, 44100)) }, { "id", M } });
            run ("track.create", { { "kind", "audio" }, { "name", "Bass" }, { "id", T1 } });
            run ("track.create", { { "kind", "audio" }, { "name", "Shaker" }, { "id", T2 } });
            run ("track.create", { { "kind", "bus" }, { "name", "Rhythm" }, { "id", B1 } });
            run ("track.create", { { "kind", "return" }, { "name", "Room" }, { "id", R1 } });
            run ("clip.add", { { "trackId", T1 }, { "assetId", A }, { "at", { { "beats", 8 } } }, { "offsetSeconds", 1 }, { "lengthSeconds", 4 }, { "id", C1 } });
            run ("part.create", { { "name", "Bass" }, { "role", "bass" }, { "id", P1 } });
            run ("part.create", { { "name", "Shaker" }, { "id", P2 } });
            run ("section.create", { { "name", "Verse" }, { "startBar", 1 }, { "lengthBars", 8 }, { "id", S1 } });
            run ("part.assignVariant", { { "partId", P1 }, { "assetId", A }, { "id", V1 } });
            run ("part.assignVariant", { { "partId", P2 }, { "assetId", M }, { "id", V2 } });
            run ("track.update", { { "trackId", T2 }, { "partId", P2 } });
            run ("plugin.insert", { { "trackId", T1 }, { "type", "eq" }, { "id", E1 } });
            run ("plugin.insert", { { "trackId", T1 }, { "type", "eq" }, { "parameters", { { "band1.on", true }, { "band1.gainDb", 3 } } }, { "id", E2 } });
            run ("automation.setPoints", { { "trackId", T2 }, { "target", { { "kind", "pan" } } }, { "points", json::array ({ { { "beat", 0 }, { "value", -0.5 } }, { { "beat", 16 }, { "value", 0.5 } } }) } });
            // A third-party plugin on the bus, and a file with settings of it in the project
            run ("plugin.insert", { { "trackId", B1 }, { "type", "vst3" }, { "plugin", tape }, { "id", X1 } });
            fs::create_directories (scratch.path / "song" / "plugin-state");
            { std::ofstream (scratch.path / "song" / "plugin-state" / "one.bin", std::ios::binary) << "12345"; }
            master = host.state()["tracks"].back()["id"].get<std::string>();
        }

        gk::Outcome run (const std::string& command, json params, const json& meta = user)
        {
            return host.execute (command, with (std::move (params), meta));
        }

        const json& track (const std::string& id) const
        {
            for (const auto& t : host.state()["tracks"])
                if (t["id"] == id)
                    return t;

            FAIL ("no track " << id);
            return host.state();
        }

        json clip (const std::string& id)
        {
            return run ("clip.find", { { "clipId", id } }).result["clip"];
        }

        long long revision() const { return host.state()["revision"].get<long long>(); }

        const gk::Schemas& schemas = gkt::sharedSchemas();
        Scratch scratch;
        gk::ProjectHost host;
        std::string master;
    };

    struct Case
    {
        std::string command;
        json valid;
        json invalid;
        std::string invalidAt;
        // The track to mark "leave as is" for the locked case. Empty: the command touches no track.
        std::string locks;
        // A change by the user that this command, based on the revision before it, conflicts with. Null: nothing can.
        json conflictCommand, conflictParams;
    };

    std::vector<Case> cases (const Song& song)
    {
        const json volume = { { "trackId", T1 }, { "volumeDb", -3 } }, gain = { { "clipId", C1 }, { "gainDb", -2 } },
                   band = { { "pluginId", E1 }, { "parameters", { { "band5.gainDb", -2 } } } };
        const auto file = text (song.scratch.path / "in" / "bass take.wav");

        return {
            { "project.setTempo", { { "bpm", 100 } }, json::object(), "", "", "project.setTempo", { { "bpm", 90 } } },
            { "project.setKey", { { "key", { { "tonic", "C" }, { "mode", "major" } } } }, { { "key", { { "tonic", "H" }, { "mode", "major" } } } }, "/key", "", "project.setKey", { { "key", { { "tonic", "D" }, { "mode", "minor" } } } } },
            { "project.setBrief", { { "brief", "Dry and close." } }, { { "brief", 5 } }, "/brief", "", "project.setBrief", { { "brief", "Wide." } } },
            { "project.setImportReport", { { "report", { { "carriedOver", json::array ({ { { "kind", "track" }, { "name", "Bass" }, { "note", "" } } }) }, { "changed", json::array() }, { "leftOut", json::array() } } } },
              { { "report", { { "carriedOver", json::array() } } } }, "/report", "", "project.setImportReport",
              { { "report", { { "carriedOver", json::array() }, { "changed", json::array() }, { "leftOut", json::array ({ { { "kind", "track" }, { "name", "Keys" }, { "note", "MIDI" } } }) } } } } },
            { "section.create", { { "name", "Chorus" }, { "startBar", 9 }, { "lengthBars", 8 } }, { { "name", "Chorus" }, { "startBar", 0 }, { "lengthBars", 8 } }, "/startBar", "", nullptr, nullptr },
            { "section.delete", { { "sectionId", S1 } }, { { "sectionId", "sec_000000000000" } }, "/sectionId", "", "section.choose", { { "sectionId", S1 }, { "partId", P2 }, { "variantId", V2 } } },
            { "section.choose", { { "sectionId", S1 }, { "partId", P1 }, { "variantId", V1 } }, { { "sectionId", S1 }, { "partId", P1 }, { "variantId", V2 } }, "/variantId", "", "section.choose", { { "sectionId", S1 }, { "partId", P2 }, { "variantId", V2 } } },
            { "asset.import", { { "path", file } }, { { "path", "bass take.wav" } }, "/path", "", nullptr, nullptr },
            { "asset.make", { { "recipe", { { "kind", "riser" }, { "seconds", 2.0 }, { "bright", 0.7 }, { "toneHz", 0 }, { "seed", 1 } } } },
              { { "recipe", { { "kind", "whoosh" }, { "seconds", 2.0 }, { "bright", 0.7 }, { "toneHz", 0 }, { "seed", 1 } } } }, "/recipe/kind", "", nullptr, nullptr },
            { "part.create", { { "name", "Keys" }, { "role", "keys" } }, { { "name", "" } }, "/name", "", nullptr, nullptr },
            { "part.update", { { "partId", P1 }, { "name", "Bass DI" } }, { { "partId", P1 } }, "", "", "part.update", { { "partId", P1 }, { "role", "sub" } } },
            { "part.delete", { { "partId", P2 } }, { { "partId", "prt_000000000000" } }, "/partId", T2, "part.update", { { "partId", P2 }, { "role", "percussion" } } },
            { "part.assignVariant", { { "partId", P1 }, { "assetId", A }, { "name", "second half" }, { "offsetSeconds", 6 } }, { { "partId", P1 }, { "assetId", A }, { "offsetSeconds", 20 } }, "/offsetSeconds", "",
              "part.update", { { "partId", P1 }, { "role", "sub" } } },
            { "part.removeVariant", { { "variantId", V1 } }, { { "variantId", "var_000000000000" } }, "/variantId", "", "part.linkVariantSet", { { "variantIds", { V1, V2 } } } },
            { "part.linkVariantSet", { { "variantIds", { V1, V2 } } }, { { "variantIds", { V1 } } }, "/variantIds", "", "part.linkVariantSet", { { "variantIds", { V1, V2 } } } },
            { "track.create", { { "kind", "audio" }, { "name", "Keys" } }, { { "kind", "audio" }, { "name", "Keys" }, { "index", 99 } }, "/index", "", nullptr, nullptr },
            { "track.update", { { "trackId", T1 }, { "name", "Bass DI" }, { "colour", "#3a7bd5" } }, { { "trackId", T1 } }, "", T1, "track.setVolume", volume },
            { "track.delete", { { "trackId", T1 } }, { { "trackId", song.master } }, "/trackId", T1, "track.setVolume", volume },
            { "track.setVolume", { { "trackId", T1 }, { "volumeDb", -6 } }, { { "trackId", T1 }, { "volumeDb", 50 } }, "/volumeDb", T1, "track.setVolume", volume },
            { "track.setPan", { { "trackId", T1 }, { "pan", -0.5 } }, { { "trackId", T1 }, { "pan", 2 } }, "/pan", T1, "track.setVolume", volume },
            { "track.setMute", { { "trackId", T1 }, { "mute", true } }, { { "trackId", T1 }, { "mute", "yes" } }, "/mute", T1, "track.setVolume", volume },
            { "track.setSolo", { { "trackId", T1 }, { "solo", true } }, { { "trackId", song.master }, { "solo", true } }, "/trackId", T1, "track.setVolume", volume },
            { "track.setLocked", { { "trackId", T2 }, { "locked", true } }, { { "trackId", "trk_000000000000" }, { "locked", true } }, "/trackId", T2, nullptr, nullptr },
            { "track.routeTo", { { "trackId", T1 }, { "outputTrackId", B1 } }, { { "trackId", T1 }, { "outputTrackId", R1 } }, "/outputTrackId", T1, "track.setVolume", volume },
            { "track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", -12 } }, { { "trackId", T1 }, { "toTrackId", B1 }, { "levelDb", -12 } }, "/toTrackId", T1, "track.setVolume", volume },
            { "clip.add", { { "trackId", T1 }, { "assetId", A }, { "at", { { "bar", 9 } } } }, { { "trackId", T1 }, { "assetId", A }, { "at", { { "bar", 9 } } }, { "lengthSeconds", 100 } }, "/lengthSeconds", T1, "track.setVolume", volume },
            { "clip.move", { { "clipId", C1 }, { "at", { { "beats", 32 } } } }, { { "clipId", C1 } }, "", T1, "clip.setGain", gain },
            { "clip.trim", { { "clipId", C1 }, { "end", { { "seconds", 6 } } } }, { { "clipId", C1 }, { "start", { { "seconds", 2 } } } }, "/start", T1, "clip.setGain", gain },
            { "clip.split", { { "clipId", C1 }, { "at", { { "seconds", 5 } } } }, { { "clipId", C1 }, { "at", { { "seconds", 9 } } } }, "/at", T1, "clip.setGain", gain },
            { "clip.delete", { { "clipId", C1 } }, { { "clipId", "clp_000000000000" } }, "/clipId", T1, "clip.setGain", gain },
            { "clip.setGain", { { "clipId", C1 }, { "gainDb", -3 } }, { { "clipId", C1 }, { "gainDb", 99 } }, "/gainDb", T1, "clip.setGain", gain },
            { "clip.setFades", { { "clipId", C1 }, { "fadeInSeconds", 0.5 }, { "fadeOutSeconds", 1 } }, { { "clipId", C1 }, { "fadeInSeconds", 100 } }, "/fadeInSeconds", T1, "clip.setGain", gain },
            { "clip.setStretch", { { "clipId", C1 }, { "stretch", { { "timeRatio", 1.5 } } } },
              { { "clipId", C1 }, { "stretch", { { "timeRatio", 1.5 }, { "markers", json::array ({ { { "seconds", 0 }, { "beats", 0 } }, { { "seconds", 1 }, { "beats", 2 } } }) } } } }, "/stretch", T1,
              "clip.setGain", gain },
            { "clip.setReversed", { { "clipId", C1 }, { "reversed", true } }, { { "clipId", "clp_000000000000" }, { "reversed", true } }, "/clipId", T1, "clip.setGain", gain },
            { "plugin.insert", { { "trackId", T1 }, { "type", "eq" }, { "parameters", { { "band3.on", true }, { "band3.gainDb", -4 } } } },
              { { "trackId", T1 }, { "type", "eq" }, { "parameters", { { "band3.gainDb", 40 } } } }, "/parameters/band3.gainDb", T1, "track.setVolume", volume },
            { "plugin.remove", { { "pluginId", E1 } }, { { "pluginId", "plg_000000000000" } }, "/pluginId", T1, "plugin.setParameters", band },
            { "plugin.reorder", { { "pluginId", E1 }, { "index", 1 } }, { { "pluginId", E1 }, { "index", 2 } }, "/index", T1, "plugin.bypass", { { "pluginId", E1 }, { "bypass", true } } },
            { "plugin.bypass", { { "pluginId", E1 }, { "bypass", true } }, { { "pluginId", "plg_000000000000" }, { "bypass", true } }, "/pluginId", T1, "plugin.setParameters", band },
            { "plugin.setParameters", { { "pluginId", E1 }, { "parameters", { { "band2.on", true }, { "band2.frequencyHz", 220 } } } },
              { { "pluginId", E1 }, { "parameters", { { "band2.frequencyHz", 5 } } } }, "/parameters/band2.frequencyHz", T1, "plugin.setParameters", band },
            { "plugin.setState", { { "pluginId", X1 }, { "state", { { "file", "plugin-state/one.bin" }, { "bytes", 5 } } } },
              { { "pluginId", X1 }, { "state", { { "file", "plugin-state/not-there.bin" }, { "bytes", 5 } } } }, "/state/file", B1, "plugin.bypass", { { "pluginId", X1 }, { "bypass", true } } },
            { "automation.setPoints", { { "trackId", T1 }, { "target", { { "kind", "volume" } } }, { "points", json::array ({ { { "beat", 0 }, { "value", -6 } }, { { "beat", 8 }, { "value", 0 } } }) } },
              { { "trackId", T1 }, { "target", { { "kind", "volume" } } }, { "points", json::array ({ { { "beat", 0 }, { "value", 20 } } }) } }, "/points/0/value", T1, "track.setVolume", volume },
            { "automation.clear", { { "trackId", T2 }, { "target", { { "kind", "pan" } } } }, { { "trackId", T2 }, { "target", { { "kind", "volume" } } } }, "/target", T2,
              "track.setVolume", { { "trackId", T2 }, { "volumeDb", -3 } } },
        };
    }
}

TEST_CASE ("automation: a lane for a track's volume, its pan, a send or a number of an effect")
{
    Song song;   // with the pan of the second track automated
    const json volume = { { "kind", "volume" } }, pan = { { "kind", "pan" } }, send = { { "kind", "send" }, { "toTrackId", R1 } };
    const auto gain = [] (const std::string& plugin, const std::string& id = "band1.gainDb") { return json { { "kind", "parameter" }, { "pluginId", plugin }, { "parameterId", id } }; };
    const auto points = [] (std::initializer_list<std::pair<double, double>> all)
    {
        json list = json::array();

        for (const auto& [beat, value] : all)
            list.push_back ({ { "beat", beat }, { "value", value } });

        return list;
    };
    const auto set = [&] (const std::string& track, const json& target, const json& list, const json& meta = user)
    {
        return song.run ("automation.setPoints", { { "trackId", track }, { "target", target }, { "points", list } }, meta);
    };
    const auto lanes = [&] (const std::string& track) { return song.track (track)["automation"]; };

    SECTION ("a lane is set whole, replaced whole, read and taken away")
    {
        CHECK (lanes (T1).empty());
        set (T1, volume, points ({ { 0, -6 }, { 8, 0 } }));
        REQUIRE (lanes (T1).size() == 1);
        CHECK (lanes (T1)[0] == json ({ { "target", volume }, { "points", points ({ { 0, -6 }, { 8, 0 } }) } }));

        // Again for the same thing: the points are replaced, not added to
        set (T1, volume, points ({ { 4, -12 } }));
        REQUIRE (lanes (T1).size() == 1);
        CHECK (lanes (T1)[0]["points"] == points ({ { 4, -12 } }));

        // Another thing is another lane
        set (T1, pan, points ({ { 0, -1 }, { 0, 1 } }));   // two at one beat: a jump
        song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", -12 } });
        set (T1, send, points ({ { 0, -100 }, { 16, 6 } }));
        set (T1, gain (E2), points ({ { 0, 0 }, { 2.5, -3 } }));
        CHECK (lanes (T1).size() == 4);

        const auto all = song.run ("automation.get", { { "trackId", T1 } }).result;
        CHECK (all["trackId"] == T1);
        CHECK (all["lanes"] == lanes (T1));
        const auto one = song.run ("automation.get", { { "trackId", T1 }, { "target", pan } }).result["lanes"];
        REQUIRE (one.size() == 1);
        CHECK (one[0]["points"] == points ({ { 0, -1 }, { 0, 1 } }));
        CHECK (song.run ("automation.get", { { "trackId", B1 } }).result["lanes"].empty());
        CHECK (song.run ("automation.get", { { "trackId", B1 }, { "target", pan } }).result["lanes"].empty());
        CHECK (refusal ([&] { song.run ("automation.get", { { "trackId", "trk_zzzzzzzzzzzz" } }); }).code == "NOT_FOUND");

        song.run ("automation.clear", { { "trackId", T1 }, { "target", pan } });
        CHECK (lanes (T1).size() == 3);
        const auto again = refusal ([&] { song.run ("automation.clear", { { "trackId", T1 }, { "target", pan } }); });
        CHECK (again.code == "NOT_FOUND");
        CHECK (again.data["at"] == "/target");
        CHECK (again.data["options"] == json::array ({ volume, send, gain (E2) }));

        // The master and a bus have a volume and a pan too
        CHECK_NOTHROW (set (song.master, volume, points ({ { 0, 0 }, { 64, -100 } })));
        CHECK_NOTHROW (set (B1, pan, points ({ { 0, 0.25 } })));
    }

    SECTION ("values outside what the thing takes, and points out of order, are refused with where and why")
    {
        const auto refused = [&] (const std::string& track, const json& target, const json& list) { return refusal ([&] { set (track, target, list); }); };

        const auto loud = refused (T1, volume, points ({ { 0, 0 }, { 4, 6.5 } }));
        CHECK (loud.code == "INVALID");
        CHECK (loud.data["at"] == "/points/1/value");
        CHECK (loud.data["range"] == json ({ { "min", -100.0 }, { "max", 6.0 } }));
        CHECK (loud.message.find ("6.5") != std::string::npos);
        CHECK (refused (T1, volume, points ({ { 0, -101 } })).data["at"] == "/points/0/value");
        CHECK (refused (T1, pan, points ({ { 0, 1.5 } })).data["range"] == json ({ { "min", -1.0 }, { "max", 1.0 } }));
        // An effect's number in its own range: a band's gain goes from -24 to 24
        CHECK (refused (T1, gain (E2), points ({ { 0, 30 } })).data["range"] == json ({ { "min", -24.0 }, { "max", 24.0 } }));
        CHECK_NOTHROW (set (T1, gain (E2), points ({ { 0, 24 }, { 1, -24 } })));

        const auto back = refused (T1, volume, points ({ { 0, 0 }, { 8, -6 }, { 4, 0 } }));
        CHECK (back.code == "INVALID");
        CHECK (back.data["at"] == "/points/2/beat");
        const auto three = refused (T1, volume, points ({ { 4, 0 }, { 4, -6 }, { 4, -3 } }));
        CHECK (three.data["at"] == "/points/2/beat");
        CHECK (three.message.find ("jump") != std::string::npos);

        // What the schema catches
        CHECK (refused (T1, volume, json::array()).data["at"] == "/points");
        CHECK (refused (T1, volume, points ({ { -1, 0 } })).data["at"] == "/points/0/beat");
        CHECK (refused (T1, { { "kind", "tempo" } }, points ({ { 0, 0 } })).data["at"] == "/target");
        CHECK (refused (T1, { { "kind", "send" } }, points ({ { 0, 0 } })).data["at"] == "/target");

        // Nothing of all that was kept
        CHECK (lanes (T1).size() == 1);
    }

    SECTION ("what can't be automated: a send that is not there, an effect elsewhere, a switch, a number that can't")
    {
        const auto refused = [&] (const std::string& track, const json& target) { return refusal ([&] { set (track, target, points ({ { 0, 0 } })); }); };

        const auto noSend = refused (T1, send);
        CHECK (noSend.code == "NOT_FOUND");
        CHECK (noSend.data["at"] == "/target/toTrackId");
        CHECK (noSend.message.find ("track.setSend") != std::string::npos);

        // The effect is on the first track
        const auto elsewhere = refused (T2, gain (E1));
        CHECK (elsewhere.code == "INVALID");
        CHECK (elsewhere.data["at"] == "/trackId");
        CHECK (elsewhere.data["trackId"] == T1);
        CHECK (refused (T1, gain ("plg_zzzzzzzzzzzz")).code == "NOT_FOUND");

        const auto aSwitch = refused (T1, gain (E1, "band1.on"));
        CHECK (aSwitch.code == "INVALID");
        CHECK (aSwitch.data["at"] == "/target/parameterId");
        // Of the EQ's 47 parameters, the numbers that take every value: three for each of eight bands, the two
        // filters' frequencies and the output gain
        CHECK (aSwitch.data["options"].size() == 27);
        CHECK (refused (T1, gain (E1, "band1.shape")).code == "INVALID");
        CHECK (refused (T1, gain (E1, "highPass.slopeDbPerOctave")).code == "INVALID");   // only some values
        const auto none = refused (T1, gain (E1, "band9.gainDb"));
        CHECK (none.code == "NOT_FOUND");
        CHECK (none.data["options"].size() == 27);

        // The size of a room and its pre-delay are marked as numbers that can't: a change of either is a jump in the sound
        const auto room = song.run ("plugin.insert", { { "trackId", R1 }, { "type", "reverb" } }).result["plugin"]["id"].get<std::string>();
        const auto size = refused (R1, gain (room, "sizePercent"));
        CHECK (size.code == "INVALID");
        CHECK (size.data["options"] == json::array ({ "decaySeconds", "dampingFrequencyHz", "dampingPercent", "mixPercent" }));
        CHECK (refused (R1, gain (room, "preDelayMs")).code == "INVALID");
        CHECK_NOTHROW (set (R1, gain (room, "decaySeconds"), points ({ { 0, 1 }, { 8, 4 } })));
    }

    SECTION ("while a lane is there, the plain value of the same thing can't be set")
    {
        set (T1, volume, points ({ { 0, -6 } }));
        const auto plain = refusal ([&] { song.run ("track.setVolume", { { "trackId", T1 }, { "volumeDb", -3 } }); });
        CHECK (plain.code == "INVALID");
        CHECK (plain.data["at"] == "/volumeDb");
        CHECK (plain.data["target"] == volume);
        CHECK (plain.message.find ("automation.clear") != std::string::npos);
        CHECK_NOTHROW (song.run ("track.setPan", { { "trackId", T1 }, { "pan", 0.2 } }));   // the pan is not

        CHECK (refusal ([&] { song.run ("track.setPan", { { "trackId", T2 }, { "pan", 0 } }); }).data["at"] == "/pan");

        song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", -12 } });
        set (T1, send, points ({ { 0, -20 } }));
        CHECK (refusal ([&] { song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", -6 } }); }).data["at"] == "/levelDb");

        set (T1, gain (E2), points ({ { 0, 1 } }));
        const auto number = refusal ([&] { song.run ("plugin.setParameters", { { "pluginId", E2 }, { "parameters", { { "band1.frequencyHz", 300 }, { "band1.gainDb", 2 } } } }); });
        CHECK (number.data["at"] == "/parameters/band1.gainDb");
        CHECK (song.track (T1)["plugins"][1]["parameters"]["band1.frequencyHz"] != 300);   // none of the command was done
        CHECK_NOTHROW (song.run ("plugin.setParameters", { { "pluginId", E2 }, { "parameters", { { "band1.frequencyHz", 300 } } } }));
        CHECK_NOTHROW (song.run ("plugin.setParameters", { { "pluginId", E1 }, { "parameters", { { "band1.gainDb", 2 } } } }));   // the other EQ's is not

        // With the lane gone the plain value can be set again, and is what it was
        song.run ("automation.clear", { { "trackId", T1 }, { "target", volume } });
        CHECK (song.track (T1)["volumeDb"] == 0);
        CHECK_NOTHROW (song.run ("track.setVolume", { { "trackId", T1 }, { "volumeDb", -3 } }));
    }

    SECTION ("a lane goes with what it automates, and comes back with it on undo")
    {
        song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", -12 } });
        set (T1, send, points ({ { 0, -20 } }));
        set (T1, gain (E2), points ({ { 0, 1 } }));
        set (T1, gain (E1), points ({ { 0, 2 } }));
        set (T1, volume, points ({ { 0, -6 } }));
        CHECK (lanes (T1).size() == 4);

        // The effect
        song.run ("plugin.remove", { { "pluginId", E2 } });
        CHECK (lanes (T1) == json::array ({ { { "target", send }, { "points", points ({ { 0, -20 } }) } }, { { "target", gain (E1) }, { "points", points ({ { 0, 2 } }) } },
                                            { { "target", volume }, { "points", points ({ { 0, -6 } }) } } }));
        song.run ("history.undo", json::object());
        CHECK (lanes (T1).size() == 4);
        CHECK (song.track (T1)["plugins"].size() == 2);

        // The send
        song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", nullptr } });
        CHECK (lanes (T1).size() == 3);
        song.run ("history.undo", json::object());
        CHECK (lanes (T1).size() == 4);

        // The track the send goes to
        song.run ("track.delete", { { "trackId", R1 } });
        CHECK (lanes (T1).size() == 3);
        CHECK (song.track (T1)["sends"].empty());
        song.run ("history.undo", json::object());
        CHECK (lanes (T1).size() == 4);
        CHECK (song.track (T1)["sends"].size() == 1);

        // Moving an effect along its track leaves its lane alone
        song.run ("plugin.reorder", { { "pluginId", E2 }, { "index", 0 } });
        CHECK (lanes (T1).size() == 4);

        // And undo of setting and of clearing
        set (T1, volume, points ({ { 0, -9 }, { 4, -3 } }));
        song.run ("history.undo", json::object());
        CHECK (lanes (T1)[3]["points"] == points ({ { 0, -6 } }));
        song.run ("automation.clear", { { "trackId", T1 }, { "target", volume } });
        song.run ("history.undo", json::object());
        CHECK (lanes (T1).size() == 4);
        song.run ("history.redo", json::object());
        CHECK (lanes (T1).size() == 3);
    }

    SECTION ("a track that is left as it is: not for the agent or MCP, also where a lane would go with something else")
    {
        song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", -12 } });
        set (T1, send, points ({ { 0, -20 } }));
        song.run ("track.setLocked", { { "trackId", T1 }, { "locked", true } });

        for (const auto* source : { "agent", "mcp" })
        {
            const json meta = { { "source", source } };
            CHECK (refusal ([&] { set (T1, volume, points ({ { 0, -6 } }), meta); }).code == "LOCKED");
            CHECK (refusal ([&] { song.run ("automation.clear", { { "trackId", T1 }, { "target", send } }, meta); }).code == "LOCKED");
            // Deleting the return would take the lane on the locked track with it
            CHECK (refusal ([&] { song.run ("track.delete", { { "trackId", R1 } }, meta); }).code == "LOCKED");
            // Reading is not changing
            CHECK (song.run ("automation.get", { { "trackId", T1 } }, meta).result["lanes"].size() == 1);
        }

        CHECK_NOTHROW (set (T1, volume, points ({ { 0, -6 } })));   // the user may
    }

    SECTION ("a project with lanes is the same after it is closed and opened")
    {
        set (T1, volume, points ({ { 0, -6 }, { 8, 0 } }));
        set (T1, gain (E2), points ({ { 0, 1 }, { 3, -2 } }));
        const auto before = song.host.state()["tracks"];
        gk::ProjectHost again (song.schemas, withProbe());
        again.execute ("project.open", with ({ { "folder", text (song.scratch.path / "song") } }, user));
        CHECK (again.state()["tracks"] == before);
    }
}

TEST_CASE ("sections are named runs of bars that do not overlap, and an import's report is kept with the project")
{
    Song song;   // with the section "Verse" in bars 1 to 8
    const auto chorus = song.run ("section.create", { { "name", "Chorus" }, { "startBar", 9 }, { "lengthBars", 8 } }).result["section"];
    CHECK (chorus["choices"].empty());
    song.run ("section.create", { { "name", "Outro" }, { "startBar", 33 }, { "lengthBars", 4 } });
    song.run ("section.create", { { "name", "Verse 2" }, { "startBar", 17 }, { "lengthBars", 16 } });

    // Kept in the order of their bars
    std::vector<std::string> names;

    for (const auto& section : song.host.state()["sections"])
        names.push_back (section["name"].get<std::string>());

    CHECK (names == std::vector<std::string> { "Verse", "Chorus", "Verse 2", "Outro" });

    // Running into another one is refused, with the one it runs into
    const auto over = refusal ([&] { song.run ("section.create", { { "name", "Bridge" }, { "startBar", 16 }, { "lengthBars", 2 } }); });
    CHECK (over.code == "INVALID");
    CHECK (over.data["at"] == "/startBar");
    CHECK (over.data["current"]["name"] == "Chorus");
    CHECK (refusal ([&] { song.run ("section.create", { { "name", "Whole" }, { "startBar", 1 }, { "lengthBars", 100 } }); }).code == "INVALID");
    CHECK (refusal ([&] { song.run ("section.create", { { "name", "Again" }, { "startBar", 60 }, { "lengthBars", 1 }, { "id", S1 } }); }).code == "EXISTS");

    song.run ("section.delete", { { "sectionId", chorus["id"] } });
    CHECK (song.host.state()["sections"].size() == 3);
    const auto gone = refusal ([&] { song.run ("section.delete", { { "sectionId", chorus["id"] } }); });
    CHECK (gone.code == "NOT_FOUND");
    CHECK (gone.data["options"].size() == 3);
    CHECK_NOTHROW (song.run ("section.create", { { "name", "Bridge" }, { "startBar", 9 }, { "lengthBars", 8 } }));

    const json report = { { "carriedOver", json::array ({ { { "kind", "track" }, { "name", "Bass" }, { "note", "" } } }) }, { "changed", json::array() },
                          { "leftOut", json::array ({ { { "kind", "device" }, { "name", "Bass" }, { "note", "Only runs inside Live." } } }) } };
    CHECK (song.host.state()["importReport"].is_null());
    song.run ("project.setImportReport", { { "report", report } }, { { "source", "import" } });
    CHECK (song.host.state()["importReport"] == report);
    song.run ("history.undo", json::object());
    CHECK (song.host.state()["importReport"].is_null());
}

TEST_CASE ("every command that changes a project has a valid, an invalid, a locked, a conflict and an undo case")
{
    // The table covers every such command the protocol has: a new command without cases fails here
    {
        Song song;
        std::set<std::string> covered, expected;

        for (const auto& c : cases (song))
            covered.insert (c.command);

        for (const auto& name : song.schemas.commands())
            if (song.schemas.changesProject (name) && name != "project.create" && name != "batch.apply" && name.rfind ("history.", 0) != 0)
                expected.insert (name);

        REQUIRE (covered == expected);
    }

    // The names once for each pass through this test case: a project made for every name would cost most of the run
    const auto names = []
    {
        Song song;
        std::vector<std::string> all;

        for (const auto& c : cases (song))
            all.push_back (c.command);

        return all;
    }();

    for (std::size_t i = 0; i < names.size(); ++i)
    {
        const auto& command = names[i];

        DYNAMIC_SECTION (command << ": valid, then undone")
        {
            Song song;
            const auto c = cases (song)[i];
            const auto before = song.host.state();
            const auto outcome = song.run (c.command, c.valid);
            CHECK (outcome.changed);
            CHECK (outcome.revision == before["revision"].get<long long>() + 1);
            CHECK (body (song.host.state()) != body (before));
            const auto problem = song.schemas.checkResult (c.command, outcome.result);
            INFO ((problem ? problem->at + " " + problem->message : std::string()) << "\n" << outcome.result.dump());
            CHECK_FALSE (problem.has_value());
            json copy = before;
            CHECK (copy.patch (outcome.patch) == song.host.state());

            song.run ("history.undo", json::object());
            CHECK (body (song.host.state()) == body (before));
            song.run ("history.redo", json::object());
            CHECK (body (song.host.state()) == body (json (before).patch (outcome.patch)));
        }

        DYNAMIC_SECTION (command << ": invalid")
        {
            Song song;
            const auto c = cases (song)[i];
            const auto before = song.host.state();
            const auto error = refusal ([&] { song.run (c.command, c.invalid); });
            INFO (error.code << ": " << error.message << " " << error.data.dump());
            CHECK ((error.code == "INVALID" || error.code == "NOT_FOUND"));
            CHECK (error.data.value ("at", "?") == c.invalidAt);
            CHECK_FALSE (error.message.empty());
            CHECK (song.host.state() == before);
        }

        DYNAMIC_SECTION (command << ": locked")
        {
            Song song;
            const auto c = cases (song)[i];

            if (c.locks.empty())
            {
                // Touches no track: a lock elsewhere does not stop the agent
                song.run ("track.setLocked", { { "trackId", T1 }, { "locked", true } });
                CHECK_NOTHROW (song.run (c.command, c.valid, agent));
            }
            else
            {
                song.run ("track.setLocked", { { "trackId", c.locks }, { "locked", true } });
                const auto before = song.host.state();

                for (const auto* source : { "agent", "mcp" })
                {
                    const auto error = refusal ([&] { song.run (c.command, c.valid, { { "source", source } }); });
                    INFO (source << ": " << error.code << ": " << error.message);
                    CHECK (error.code == "LOCKED");
                    CHECK (song.host.state() == before);
                }

                // The user's own hand is not held back by the lock
                if (c.command != "track.setLocked")
                    CHECK_NOTHROW (song.run (c.command, c.valid));
            }
        }

        DYNAMIC_SECTION (command << ": conflict")
        {
            Song song;
            const auto c = cases (song)[i];
            const auto seen = song.revision();
            json based = agent;
            based["baseRevision"] = seen;

            if (c.conflictCommand.is_null())
            {
                // Nothing this command builds on can change behind its back
                song.run ("project.setBrief", { { "brief", "Something else changed." } });
                song.run ("track.setVolume", { { "trackId", T1 }, { "volumeDb", -1 } });

                if (c.command == "track.setLocked")
                    CHECK_NOTHROW (song.run (c.command, c.valid, { { "source", "user" }, { "baseRevision", seen } }));
                else
                    CHECK_NOTHROW (song.run (c.command, c.valid, based));
            }
            else
            {
                song.run (c.conflictCommand.get<std::string>(), c.conflictParams);
                const auto before = song.host.state();
                const auto error = refusal ([&] { song.run (c.command, c.valid, based); });
                INFO (error.code << ": " << error.message);
                CHECK (error.code == "CONFLICT");
                CHECK (error.data.contains ("current"));
                CHECK (error.data["revision"] == before["revision"]);
                CHECK (song.host.state() == before);

                // Having seen the change, the same command goes through
                based["baseRevision"] = song.revision();
                CHECK_NOTHROW (song.run (c.command, c.valid, based));
            }
        }
    }
}

TEST_CASE ("places on the timeline: beats, seconds, bars")
{
    json state = { { "tempoMap", json::array ({ { { "beat", 0 }, { "bpm", 120 } } }) }, { "timeSignature", { { "numerator", 4 }, { "denominator", 4 } } } };

    SECTION ("one tempo, four four")
    {
        const gk::Timeline t (state);
        CHECK (t.secondsAt (8) == Approx (4.0));
        CHECK (t.beatsAt (4.0) == Approx (8.0));
        CHECK (t.beatsOf ({ { "beats", 3.5 } }) == Approx (3.5));
        CHECK (t.beatsOf ({ { "seconds", 1.5 } }) == Approx (3.0));
        CHECK (t.beatsOf ({ { "bar", 1 } }) == Approx (0.0));
        CHECK (t.beatsOf ({ { "bar", 3 } }) == Approx (8.0));
        CHECK (t.beatsOf ({ { "bar", 3 }, { "beat", 2.5 } }) == Approx (9.5));
        CHECK (t.place (9.5) == json ({ { "beats", 9.5 }, { "seconds", 4.75 }, { "bar", 3 }, { "beat", 2.5 } }));
    }

    SECTION ("six eight: a bar is three quarter notes, and its beats are eighths")
    {
        state["timeSignature"] = { { "numerator", 6 }, { "denominator", 8 } };
        const gk::Timeline t (state);
        CHECK (t.beatsOf ({ { "bar", 2 } }) == Approx (3.0));
        CHECK (t.beatsOf ({ { "bar", 2 }, { "beat", 4 } }) == Approx (4.5));
        CHECK (t.place (4.5)["bar"] == 2);
        CHECK (t.place (4.5)["beat"].get<double>() == Approx (4.0));
    }

    SECTION ("a tempo that changes: 120 for 8 beats, then 60")
    {
        state["tempoMap"].push_back ({ { "beat", 8 }, { "bpm", 60 } });
        const gk::Timeline t (state);
        CHECK (t.secondsAt (8) == Approx (4.0));
        CHECK (t.secondsAt (10) == Approx (6.0));
        CHECK (t.beatsAt (6.0) == Approx (10.0));
        CHECK (t.beatsAt (3.0) == Approx (6.0));

        // There and back, at many places
        for (double beats = 0; beats < 40; beats += 0.37)
            CHECK (t.beatsAt (t.secondsAt (beats)) == Approx (beats).margin (1.0e-9));
    }
}

TEST_CASE ("an imported file is copied into the project, kept as it is, and named so that nothing is overwritten")
{
    Song song;
    const auto folder = song.host.folder();
    const auto& first = song.host.state()["assets"][0];
    CHECK (first == json ({ { "id", A }, { "file", "audio/bass take.wav" }, { "name", "bass take" }, { "sampleRate", 48000.0 }, { "channels", 2 }, { "lengthSeconds", 12.5 }, { "bytes", fs::file_size (folder / "audio" / "bass take.wav") } }));

    // The copy can't be written to
    {
        std::ofstream attempt (folder / "audio" / "bass take.wav", std::ios::app);
        CHECK_FALSE (attempt.good());
    }

    // The same name again, from another folder and in other letter case: a name of its own
    const auto again = song.run ("asset.import", { { "path", text (pretendAudio (song.scratch.path / "other" / "Bass Take.WAV", 2.0)) }, { "name", "Bass, second day" } }).result["asset"];
    CHECK (again["file"] == "audio/Bass Take 2.wav");
    CHECK (again["name"] == "Bass, second day");
    CHECK (again["lengthSeconds"] == 2.0);
    CHECK (fs::exists (folder / "audio" / "Bass Take 2.wav"));
    CHECK (song.run ("asset.list", json::object()).result["assets"].size() == 3);

    SECTION ("a name with letters outside ASCII, and with characters a file name can't hold")
    {
        const auto odd = song.run ("asset.import", { { "path", text (pretendAudio (song.scratch.path / "in" / fs::path (u8"Bløde trommer 音.wav"), 1.0)) } }).result["asset"];
        CHECK (odd["file"] == "audio/Bløde trommer 音.wav");
        CHECK (fs::exists (folder / "audio" / fs::path (u8"Bløde trommer 音.wav")));
        CHECK_FALSE (song.schemas.checkProject (song.host.state()).has_value());
    }

    SECTION ("what is not audio, or has too many channels, is refused and leaves no file behind")
    {
        const auto before = song.host.state();
        std::ofstream (song.scratch.path / "in" / "notes.txt") << "not audio";
        CHECK (refusal ([&] { song.run ("asset.import", { { "path", text (song.scratch.path / "in" / "notes.txt") } }); }).code == "UNSUPPORTED");
        const auto surround = refusal ([&] { song.run ("asset.import", { { "path", text (pretendAudio (song.scratch.path / "in" / "surround.wav", 4.0, 6)) } }); });
        CHECK (surround.code == "UNSUPPORTED");
        CHECK (surround.data["options"] == json::array ({ 1, 2 }));
        CHECK (refusal ([&] { song.run ("asset.import", { { "path", text (song.scratch.path / "in" / "missing.wav") } }); }).code == "NOT_FOUND");
        CHECK (song.host.state() == before);
        CHECK_FALSE (fs::exists (folder / "audio" / "notes.txt"));
        CHECK_FALSE (fs::exists (folder / "audio" / "surround.wav"));
    }

    SECTION ("a batch that fails takes the files it copied away again")
    {
        const auto file = text (pretendAudio (song.scratch.path / "in" / "pad.wav", 5.0));
        const auto error = refusal ([&] { song.run ("batch.apply", { { "commands", json::array ({ { { "command", "asset.import" }, { "params", { { "path", file } } } },
                                                                                                  { { "command", "track.setVolume" }, { "params", { { "trackId", "trk_000000000000" }, { "volumeDb", 0 } } } } }) } }); });
        CHECK (error.code == "NOT_FOUND");
        CHECK_FALSE (fs::exists (folder / "audio" / "pad.wav"));

        // And one that goes through keeps them
        song.run ("batch.apply", { { "commands", json::array ({ { { "command", "asset.import" }, { "params", { { "path", file } } } } }) } });
        CHECK (fs::exists (folder / "audio" / "pad.wav"));
    }

    SECTION ("an id that is taken is refused")
    {
        const auto error = refusal ([&] { song.run ("asset.import", { { "path", text (song.scratch.path / "in" / "shaker.wav") }, { "id", A } }); });
        CHECK (error.code == "EXISTS");
        CHECK (error.data["at"] == "/id");
        CHECK_FALSE (fs::exists (folder / "audio" / "shaker 2.wav"));
    }
}

namespace
{
    // The samples of a sound the engine made, as its file holds them: the left side and the right by turns
    std::vector<float> madeSamples (const fs::path& file)
    {
        std::ifstream in (file, std::ios::binary);
        std::vector<char> all ((std::istreambuf_iterator<char> (in)), std::istreambuf_iterator<char>());
        REQUIRE (all.size() > 44);
        REQUIRE (std::string (all.data(), 4) == "RIFF");
        std::vector<float> samples ((all.size() - 44) / sizeof (float));
        std::memcpy (samples.data(), all.data() + 44, samples.size() * sizeof (float));
        return samples;
    }

    // How loud a stretch is, in dB: both sides together
    double levelOf (const std::vector<float>& samples, double fromSeconds, double toSeconds)
    {
        double sum = 0;
        const auto from = static_cast<std::size_t> (fromSeconds * 48000) * 2, to = std::min (samples.size(), static_cast<std::size_t> (toSeconds * 48000) * 2);

        for (auto i = from; i < to; ++i)
            sum += static_cast<double> (samples[i]) * samples[i];

        return 10.0 * std::log10 (sum / static_cast<double> (std::max<std::size_t> (1, to - from)) + 1.0e-12);
    }

    // How often a stretch crosses zero, a second: more when it is brighter
    double crossingsOf (const std::vector<float>& samples, double fromSeconds, double toSeconds)
    {
        int count = 0;
        const auto from = static_cast<std::size_t> (fromSeconds * 48000), to = std::min (samples.size() / 2, static_cast<std::size_t> (toSeconds * 48000));

        for (auto i = from + 1; i < to; ++i)
            count += (samples[i * 2] < 0) != (samples[(i - 1) * 2] < 0) ? 1 : 0;

        return count / (toSeconds - fromSeconds);
    }
}

TEST_CASE ("a sound the engine makes: from a recipe, the same every time, and made again when its file is gone")
{
    Song song;
    const auto folder = song.scratch.path / "song";
    const auto recipe = [] (const char* kind, double seconds, double toneHz = 0, int seed = 1)
    {
        return json { { "kind", kind }, { "seconds", seconds }, { "bright", 0.8 }, { "toneHz", toneHz }, { "seed", seed } };
    };

    const auto riser = song.run ("asset.make", { { "recipe", recipe ("riser", 4.0) } }).result["asset"];
    CHECK (riser["file"] == "audio/Riser.wav");
    CHECK (riser["name"] == "Riser");
    CHECK (riser["lengthSeconds"] == 4.0);
    CHECK (riser["sampleRate"] == 48000);
    CHECK (riser["channels"] == 2);
    CHECK (riser["made"] == recipe ("riser", 4.0));
    const auto up = madeSamples (folder / "audio" / "Riser.wav");
    CHECK (up.size() == 4 * 48000 * 2);
    CHECK (static_cast<std::size_t> (riser["bytes"].get<long long>()) == 44 + up.size() * 4);

    SECTION ("a riser gets louder and brighter to its end, and its top is 3 dB under full scale")
    {
        CHECK (levelOf (up, 3.5, 4.0) > levelOf (up, 0.0, 0.5) + 20);
        CHECK (levelOf (up, 3.5, 4.0) > levelOf (up, 1.75, 2.25) + 8);
        CHECK (crossingsOf (up, 3.5, 4.0) > 3 * crossingsOf (up, 0.2, 0.7));
        float top = 0;
        std::size_t topAt = 0;

        for (std::size_t i = 0; i < up.size(); ++i)
            if (std::abs (up[i]) > top)
            {
                top = std::abs (up[i]);
                topAt = i / 2;
            }

        CHECK (top == Approx (0.7079).margin (0.0005));
        CHECK (topAt > 3.5 * 48000);
        // The two sides are not the same hiss: it is wide
        double same = 0, power = 0;

        for (std::size_t i = 0; i + 1 < up.size(); i += 2)
        {
            same += static_cast<double> (up[i]) * up[i + 1];
            power += static_cast<double> (up[i]) * up[i];
        }

        CHECK (std::abs (same / power) < 0.2);
        // No click at either end
        CHECK (std::abs (up[0]) < 0.001f);
        CHECK (std::abs (up[up.size() - 2]) < 0.01f);
    }

    SECTION ("a downer is the other way round, an impact is loudest at once, and a sub drop is a low note that falls")
    {
        song.run ("asset.make", { { "recipe", recipe ("downer", 4.0) } });
        const auto down = madeSamples (folder / "audio" / "Downer.wav");
        CHECK (levelOf (down, 0.0, 0.5) > levelOf (down, 3.5, 4.0) + 20);
        CHECK (crossingsOf (down, 0.1, 0.6) > 3 * crossingsOf (down, 3.3, 3.8));

        song.run ("asset.make", { { "recipe", recipe ("impact", 2.0) } });
        const auto hit = madeSamples (folder / "audio" / "Impact.wav");
        CHECK (levelOf (hit, 0.0, 0.2) > levelOf (hit, 1.0, 1.2) + 15);
        CHECK (levelOf (hit, 0.0, 0.2) > levelOf (hit, 1.8, 2.0) + 30);

        song.run ("asset.make", { { "recipe", recipe ("subDrop", 2.0) } });
        const auto sub = madeSamples (folder / "audio" / "Sub drop.wav");
        // From about 90 Hz down to about 36: a note crosses zero twice a cycle
        CHECK (crossingsOf (sub, 0.05, 0.35) == Approx (2 * 84).margin (14));
        CHECK (crossingsOf (sub, 1.6, 1.9) == Approx (2 * 41).margin (10));
        CHECK (crossingsOf (sub, 0.05, 0.35) > crossingsOf (sub, 1.6, 1.9) + 40);

        // Low notes are in the middle: the two sides are the same
        for (std::size_t i = 0; i + 1 < sub.size(); i += 2002)
            CHECK (sub[i] == sub[i + 1]);
    }

    SECTION ("a tone is on the song's note, and climbs an octave with a riser")
    {
        // The A of 110 Hz: it is the loudest thing near the start, and almost an octave up near the end
        song.run ("asset.make", { { "recipe", recipe ("riser", 4.0, 440.0) }, { "name", "Riser in A" } });
        const auto tone = madeSamples (folder / "audio" / "Riser in A.wav");
        const auto strength = [&] (double hz, double fromSeconds)
        {
            double re = 0, im = 0;

            for (std::size_t i = static_cast<std::size_t> (fromSeconds * 48000); i < static_cast<std::size_t> ((fromSeconds + 0.1) * 48000); ++i)
            {
                re += tone[i * 2] * std::cos (2.0 * 3.14159265358979 * hz * static_cast<double> (i) / 48000.0);
                im += tone[i * 2] * std::sin (2.0 * 3.14159265358979 * hz * static_cast<double> (i) / 48000.0);
            }

            return std::sqrt (re * re + im * im);
        };
        // A tenth of the way in, the note is 2^0.1 above where it began; near the end, almost an octave up
        CHECK (strength (110.0 * std::pow (2.0, 0.1125), 0.4) > 4 * strength (165.0, 0.4));
        CHECK (strength (110.0 * std::pow (2.0, 0.9625), 3.8) > 4 * strength (165.0, 3.8));
    }

    SECTION ("the same recipe gives the same sound, another seed another hiss, and the recipe is held to what the engine can make")
    {
        const auto again = song.run ("asset.make", { { "recipe", recipe ("riser", 4.0) } }).result["asset"];
        CHECK (again["file"] == "audio/Riser 2.wav");
        CHECK (madeSamples (folder / "audio" / "Riser 2.wav") == up);
        song.run ("asset.make", { { "recipe", recipe ("riser", 4.0, 0, 2) } });
        CHECK (madeSamples (folder / "audio" / "Riser 3.wav") != up);
        CHECK (refusal ([&] { song.run ("asset.make", { { "recipe", recipe ("riser", 0.05) } }); }).code == "INVALID");
        CHECK (refusal ([&] { song.run ("asset.make", { { "recipe", recipe ("riser", 90.0) } }); }).code == "INVALID");
        CHECK (refusal ([&] { song.run ("asset.make", { { "recipe", { { "kind", "riser" } } } }); }).code == "INVALID");
        // Undone, the sound is no longer the project's
        song.run ("history.undo", json::object());
        CHECK (song.run ("asset.list", json::object()).result["assets"].size() == 4);
    }

    SECTION ("a made sound whose file is gone is made again when the project is opened")
    {
        fs::remove (folder / "audio" / "Riser.wav");
        REQUIRE_FALSE (fs::exists (folder / "audio" / "Riser.wav"));
        gk::ProjectHost again (song.schemas, withProbe());
        again.execute ("project.open", with ({ { "folder", text (folder) } }, user));
        CHECK (madeSamples (folder / "audio" / "Riser.wav") == up);
        CHECK (again.state()["assets"].size() == 3);
    }
}

TEST_CASE ("tracks: order, the master, routes and sends")
{
    Song song;
    const auto names = [&]
    {
        std::vector<std::string> all;

        for (const auto& t : song.host.state()["tracks"])
            all.push_back (t["name"].get<std::string>());

        return all;
    };

    CHECK (names() == std::vector<std::string> { "Bass", "Shaker", "Rhythm", "Room", "Master" });

    SECTION ("a new track goes before the master, or where it is asked to")
    {
        song.run ("track.create", { { "kind", "audio" }, { "name", "Keys" } });
        song.run ("track.create", { { "kind", "audio" }, { "name", "Intro" }, { "index", 0 } });
        CHECK (names() == std::vector<std::string> { "Intro", "Bass", "Shaker", "Rhythm", "Room", "Keys", "Master" });

        song.run ("track.update", { { "trackId", T2 }, { "index", 0 } });
        CHECK (names() == std::vector<std::string> { "Shaker", "Intro", "Bass", "Rhythm", "Room", "Keys", "Master" });
        song.run ("track.update", { { "trackId", T2 }, { "index", 5 } });
        CHECK (names().back() == "Master");
        CHECK (names()[5] == "Shaker");

        const auto tooFar = refusal ([&] { song.run ("track.update", { { "trackId", T2 }, { "index", 6 } }); });
        CHECK (tooFar.data["range"] == json ({ { "min", 0 }, { "max", 5 } }));
        CHECK (refusal ([&] { song.run ("track.update", { { "trackId", song.master }, { "index", 0 } }); }).code == "INVALID");
        CHECK (refusal ([&] { song.run ("track.create", { { "kind", "audio" }, { "name", "x" }, { "partId", "prt_000000000000" } }); }).code == "NOT_FOUND");
    }

    SECTION ("a track that is not there is answered with the tracks that are")
    {
        const auto error = refusal ([&] { song.run ("track.setVolume", { { "trackId", "trk_000000000000" }, { "volumeDb", 0 } }); });
        CHECK (error.code == "NOT_FOUND");
        CHECK (error.data["options"].size() == 5);
        CHECK (error.data["options"][0] == json ({ { "id", T1 }, { "name", "Bass" }, { "kind", "audio" } }));
    }

    SECTION ("routes go to buses, never in a loop")
    {
        song.run ("track.create", { { "kind", "bus" }, { "name", "All drums" }, { "id", "trk_cccccccccccc" } });
        song.run ("track.routeTo", { { "trackId", T1 }, { "outputTrackId", B1 } });
        song.run ("track.routeTo", { { "trackId", B1 }, { "outputTrackId", "trk_cccccccccccc" } });
        CHECK (song.track (T1)["outputTrackId"] == B1);

        const auto loop = refusal ([&] { song.run ("track.routeTo", { { "trackId", "trk_cccccccccccc" }, { "outputTrackId", B1 } }); });
        CHECK (loop.code == "INVALID");
        CHECK (loop.message.find ("loop") != std::string::npos);
        CHECK (refusal ([&] { song.run ("track.routeTo", { { "trackId", B1 }, { "outputTrackId", B1 } }); }).code == "INVALID");

        const auto notBus = refusal ([&] { song.run ("track.routeTo", { { "trackId", T1 }, { "outputTrackId", T2 } }); });
        CHECK (notBus.data["options"].size() == 2);
        CHECK (refusal ([&] { song.run ("track.routeTo", { { "trackId", song.master }, { "outputTrackId", B1 } }); }).code == "INVALID");

        song.run ("track.routeTo", { { "trackId", T1 }, { "outputTrackId", nullptr } });
        CHECK (song.track (T1)["outputTrackId"].is_null());
    }

    SECTION ("a send is set, changed and removed")
    {
        song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", -12 } });
        song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", -9 } });
        CHECK (song.track (T1)["sends"] == json::array ({ { { "toTrackId", R1 }, { "levelDb", -9 } } }));
        song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", nullptr } });
        CHECK (song.track (T1)["sends"].empty());
        CHECK (refusal ([&] { song.run ("track.setSend", { { "trackId", R1 }, { "toTrackId", R1 }, { "levelDb", 0 } }); }).data["at"] == "/trackId");
    }

    SECTION ("removing a bus or a return sets right what pointed at it")
    {
        song.run ("track.routeTo", { { "trackId", T1 }, { "outputTrackId", B1 } });
        song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", -12 } });
        song.run ("track.setSend", { { "trackId", T2 }, { "toTrackId", R1 }, { "levelDb", -20 } });
        const auto before = song.host.state();

        song.run ("track.delete", { { "trackId", B1 } });
        CHECK (song.track (T1)["outputTrackId"].is_null());
        song.run ("track.delete", { { "trackId", R1 } });
        CHECK (song.track (T1)["sends"].empty());
        CHECK (song.track (T2)["sends"].empty());
        CHECK (names() == std::vector<std::string> { "Bass", "Shaker", "Master" });

        song.run ("history.undo", json::object());
        song.run ("history.undo", json::object());
        CHECK (body (song.host.state()) == body (before));

        // The agent may not remove a bus that a "leave as is" track plays into: that would change the track
        song.run ("track.setLocked", { { "trackId", T1 }, { "locked", true } });
        const auto locked = refusal ([&] { song.run ("track.delete", { { "trackId", B1 } }, agent); });
        CHECK (locked.code == "LOCKED");
        CHECK (locked.data["trackId"] == T1);
        CHECK (refusal ([&] { song.run ("track.delete", { { "trackId", R1 } }, agent); }).code == "LOCKED");
    }

    SECTION ("the agent can neither lock nor unlock")
    {
        song.run ("track.setLocked", { { "trackId", T1 }, { "locked", true } });
        CHECK (refusal ([&] { song.run ("track.setLocked", { { "trackId", T1 }, { "locked", false } }, agent); }).code == "LOCKED");
        CHECK (refusal ([&] { song.run ("track.setLocked", { { "trackId", T2 }, { "locked", true } }, { { "source", "mcp" } }); }).code == "LOCKED");
        CHECK (song.track (T1)["locked"] == true);
        CHECK (song.track (T2)["locked"] == false);

        // A batch from the agent with one command on a locked track: none of it applies
        const auto before = song.host.state();
        const auto error = refusal ([&] { song.run ("batch.apply", { { "commands", json::array ({ { { "command", "track.setVolume" }, { "params", { { "trackId", T2 }, { "volumeDb", -3 } } } },
                                                                                                  { { "command", "clip.setGain" }, { "params", { { "clipId", C1 }, { "gainDb", -3 } } } } }) } }, agent); });
        CHECK (error.code == "LOCKED");
        CHECK (error.data["index"] == 1);
        CHECK (song.host.state() == before);
    }
}

TEST_CASE ("clips: add, move, trim, split, fades")
{
    Song song;
    CHECK (song.clip (C1) == json ({ { "id", C1 }, { "assetId", A }, { "startBeats", 8.0 }, { "offsetSeconds", 1.0 }, { "lengthSeconds", 4.0 }, { "gainDb", 0.0 },
                                     { "fadeInSeconds", 0.0 }, { "fadeOutSeconds", 0.0 }, { "stretch", nullptr } }));

    SECTION ("a new clip plays to the end of its file unless told otherwise, and stays inside the file")
    {
        const auto whole = song.run ("clip.add", { { "trackId", T2 }, { "assetId", M }, { "at", { { "bar", 2 } } } }).result["clip"];
        CHECK (whole["startBeats"] == 4.0);
        CHECK (whole["lengthSeconds"] == 3.0);
        const auto tail = song.run ("clip.add", { { "trackId", T2 }, { "assetId", M }, { "at", { { "seconds", 10 } } }, { "offsetSeconds", 2.25 } }).result["clip"];
        CHECK (tail["lengthSeconds"] == Approx (0.75));
        CHECK (tail["startBeats"] == Approx (20.0));

        const auto tooLong = refusal ([&] { song.run ("clip.add", { { "trackId", T2 }, { "assetId", M }, { "at", { { "beats", 0 } } }, { "offsetSeconds", 1 }, { "lengthSeconds", 2.5 } }); });
        CHECK (tooLong.data["at"] == "/lengthSeconds");
        CHECK (tooLong.data["range"]["max"] == Approx (2.0));
        CHECK (refusal ([&] { song.run ("clip.add", { { "trackId", T2 }, { "assetId", M }, { "at", { { "beats", 0 } } }, { "offsetSeconds", 3 } }); }).data["at"] == "/offsetSeconds");

        const auto onBus = refusal ([&] { song.run ("clip.add", { { "trackId", B1 }, { "assetId", M }, { "at", { { "beats", 0 } } } }); });
        CHECK (onBus.code == "INVALID");
        CHECK (onBus.data["options"].size() == 2);
        const auto noAsset = refusal ([&] { song.run ("clip.add", { { "trackId", T2 }, { "assetId", "ast_000000000000" }, { "at", { { "beats", 0 } } } }); });
        CHECK (noAsset.code == "NOT_FOUND");
        CHECK (noAsset.data["options"].size() == 2);

        // Clips on a track are kept in the order they sound in
        song.run ("clip.add", { { "trackId", T2 }, { "assetId", M }, { "at", { { "beats", 0 } } } });
        std::vector<double> starts;

        for (const auto& clip : song.track (T2)["clips"])
            starts.push_back (clip["startBeats"].get<double>());

        CHECK (starts == std::vector<double> { 0.0, 4.0, 20.0 });
    }

    SECTION ("a clip moves in time, to another track, or both")
    {
        song.run ("clip.move", { { "clipId", C1 }, { "at", { { "bar", 5 } } } });
        CHECK (song.clip (C1)["startBeats"] == 16.0);
        song.run ("clip.move", { { "clipId", C1 }, { "trackId", T2 }, { "at", { { "seconds", 1 } } } });
        CHECK (song.track (T1)["clips"].empty());
        CHECK (song.track (T2)["clips"][0]["id"] == C1);
        CHECK (song.clip (C1)["startBeats"] == Approx (2.0));
        CHECK (song.clip (C1)["offsetSeconds"] == 1.0);

        CHECK (refusal ([&] { song.run ("clip.move", { { "clipId", C1 }, { "trackId", R1 } }); }).code == "INVALID");

        // A place too far out to be a number any more is refused, in every unit: written down, it would be no
        // number at all, and the project could not be opened again
        const auto before = song.host.state();

        for (const json far : { json { { "seconds", 1.0e308 } }, json { { "beats", 1.0e308 } }, json { { "bar", 10000001 } }, json { { "bar", 1 }, { "beat", 1.0e300 } } })
        {
            CAPTURE (far.dump());
            const auto error = refusal ([&] { song.run ("clip.move", { { "clipId", C1 }, { "at", far } }); });
            CHECK (error.code == "INVALID");
            CHECK (error.data["at"].get<std::string>().rfind ("/at", 0) == 0);
        }

        CHECK (song.host.state() == before);
        // The furthest place there is, is a place
        song.run ("clip.move", { { "clipId", C1 }, { "at", { { "seconds", 1.0e7 } } } });
        CHECK_FALSE (song.schemas.checkProject (song.host.state()).has_value());
        song.run ("history.undo", json::object());

        // The agent may not move a clip onto a "leave as is" track, nor off one
        song.run ("track.setLocked", { { "trackId", T1 }, { "locked", true } });
        CHECK (refusal ([&] { song.run ("clip.move", { { "clipId", C1 }, { "trackId", T1 } }, agent); }).code == "LOCKED");
        song.run ("clip.move", { { "clipId", C1 }, { "trackId", T1 } });
        CHECK (refusal ([&] { song.run ("clip.move", { { "clipId", C1 }, { "trackId", T2 } }, agent); }).code == "LOCKED");
    }

    SECTION ("trimming moves the edges and leaves the audio where it is")
    {
        // The clip runs from 4 to 8 seconds and starts 1 second into a 12.5 second file:
        // the file itself lies from 3 to 15.5 seconds on the timeline
        auto trimmed = song.run ("clip.trim", { { "clipId", C1 }, { "start", { { "seconds", 5 } } } }).result["clip"];
        CHECK (trimmed["startBeats"] == Approx (10.0));
        CHECK (trimmed["offsetSeconds"] == Approx (2.0));
        CHECK (trimmed["lengthSeconds"] == Approx (3.0));

        trimmed = song.run ("clip.trim", { { "clipId", C1 }, { "start", { { "seconds", 3 } } }, { "end", { { "bar", 8 } } } }).result["clip"];
        CHECK (trimmed["startBeats"] == Approx (6.0));
        CHECK (trimmed["offsetSeconds"] == Approx (0.0));
        CHECK (trimmed["lengthSeconds"] == Approx (11.0));   // bar 8 begins at 14 seconds

        const auto early = refusal ([&] { song.run ("clip.trim", { { "clipId", C1 }, { "start", { { "seconds", 2.5 } } } }); });
        CHECK (early.data["at"] == "/start");
        CHECK (early.data["range"]["earliestStart"]["seconds"] == Approx (3.0));
        CHECK (early.data["range"]["latestEnd"]["seconds"] == Approx (15.5));
        CHECK (early.data["range"]["latestEnd"]["bar"] == 8);
        CHECK (refusal ([&] { song.run ("clip.trim", { { "clipId", C1 }, { "end", { { "seconds", 16 } } } }); }).data["at"] == "/end");
        CHECK (refusal ([&] { song.run ("clip.trim", { { "clipId", C1 }, { "end", { { "seconds", 3 } } } }); }).data["at"] == "/end");
        CHECK (refusal ([&] { song.run ("clip.trim", { { "clipId", C1 } }); }).data["at"] == "");
    }

    SECTION ("fades fit inside the clip, and are shortened when the clip is")
    {
        song.run ("clip.setFades", { { "clipId", C1 }, { "fadeInSeconds", 1.5 }, { "fadeOutSeconds", 2.5 } });
        CHECK (song.clip (C1)["fadeInSeconds"] == 1.5);
        CHECK (song.clip (C1)["fadeOutSeconds"] == 2.5);

        const auto tooLong = refusal ([&] { song.run ("clip.setFades", { { "clipId", C1 }, { "fadeInSeconds", 2 } }); });
        CHECK (tooLong.data["at"] == "/fadeInSeconds");
        CHECK (tooLong.data["range"]["max"] == Approx (1.5));   // 4 seconds, less the fade out of 2.5
        CHECK (refusal ([&] { song.run ("clip.setFades", { { "clipId", C1 } }); }).data["at"] == "");

        song.run ("clip.trim", { { "clipId", C1 }, { "end", { { "seconds", 6 } } } });
        CHECK (song.clip (C1)["fadeInSeconds"] == 1.5);
        CHECK (song.clip (C1)["fadeOutSeconds"] == Approx (0.5));
    }

    SECTION ("a stretch at one rate makes the clip longer or shorter, and its edges still trim and cut in the right place")
    {
        // The clip starts at 4 seconds, 1 second into its file, and plays 4 seconds of it
        auto answer = song.run ("clip.setStretch", { { "clipId", C1 }, { "stretch", { { "timeRatio", 1.5 } } } }).result;
        CHECK (answer["playedSeconds"] == Approx (6.0));
        CHECK (answer["clip"]["stretch"] == json ({ { "timeRatio", 1.5 }, { "pitchSemitones", 0.0 } }));
        CHECK (answer["clip"]["startBeats"] == 8.0);
        CHECK (answer["clip"]["offsetSeconds"] == 1.0);
        CHECK (answer["clip"]["lengthSeconds"] == 4.0);   // of the file: that did not change

        // Fades are in seconds as played: 6 of them now
        song.run ("clip.setFades", { { "clipId", C1 }, { "fadeInSeconds", 2 }, { "fadeOutSeconds", 4 } });
        CHECK (refusal ([&] { song.run ("clip.setFades", { { "clipId", C1 }, { "fadeInSeconds", 2.5 } }); }).data["range"]["max"] == Approx (2.0));

        // The file lies from 2.5 to 21.25 seconds on the timeline now. Trimming the start to 5.5 is 1 second of the file later
        auto trimmed = song.run ("clip.trim", { { "clipId", C1 }, { "start", { { "seconds", 5.5 } } } }).result["clip"];
        CHECK (trimmed["startBeats"] == Approx (11.0));
        CHECK (trimmed["offsetSeconds"] == Approx (2.0));
        CHECK (trimmed["lengthSeconds"] == Approx (3.0));
        CHECK (trimmed["fadeInSeconds"] == Approx (2.0));
        CHECK (trimmed["fadeOutSeconds"] == Approx (2.5));   // 4.5 seconds are played now
        const auto early = refusal ([&] { song.run ("clip.trim", { { "clipId", C1 }, { "start", { { "seconds", 2 } } } }); });
        CHECK (early.data["range"]["earliestStart"]["seconds"] == Approx (2.5));
        CHECK (early.data["range"]["latestEnd"]["seconds"] == Approx (21.25));

        // A cut at 7 seconds is 1.5 seconds into what is played, which is 1 second of the file
        const auto parts = song.run ("clip.split", { { "clipId", C1 }, { "at", { { "seconds", 7 } } }, { "newId", C2 } }).result["clips"];
        CHECK (parts[0]["lengthSeconds"] == Approx (1.0));
        CHECK (parts[1]["offsetSeconds"] == Approx (3.0));
        CHECK (parts[1]["lengthSeconds"] == Approx (2.0));
        CHECK (parts[1]["startBeats"] == Approx (14.0));
        CHECK (parts[1]["stretch"] == parts[0]["stretch"]);

        // Taking the stretch away: null, or a stretch that changes nothing
        CHECK (song.run ("clip.setStretch", { { "clipId", C1 }, { "stretch", nullptr } }).result["clip"]["stretch"].is_null());
        CHECK (song.run ("clip.setStretch", { { "clipId", C2 }, { "stretch", { { "timeRatio", 1 }, { "pitchSemitones", 0 } } } }).result["clip"]["stretch"].is_null());
        // The fade out of the second half no longer fits its 2 seconds whole... it does: 2.5 became what is left
        CHECK (song.clip (C2)["fadeOutSeconds"].get<double>() <= 2.0);

        // Only the pitch: the length stays
        answer = song.run ("clip.setStretch", { { "clipId", C1 }, { "stretch", { { "pitchSemitones", -2 } } } }).result;
        CHECK (answer["clip"]["stretch"] == json ({ { "timeRatio", 1.0 }, { "pitchSemitones", -2.0 } }));
        CHECK (answer["playedSeconds"] == Approx (1.0));
    }

    SECTION ("a stretch through markers ties the file to beats, and follows the tempo")
    {
        // 120 beats a minute. The file was played at 100: its beats are 0.6 seconds apart. Marked at its beats 0 and 10.
        const json markers = json::array ({ { { "seconds", 0 }, { "beats", 0 } }, { { "seconds", 6 }, { "beats", 10 } } });
        auto answer = song.run ("clip.setStretch", { { "clipId", C1 }, { "stretch", { { "markers", markers } } } }).result;
        CHECK (answer["clip"]["stretch"] == json ({ { "markers", markers }, { "pitchSemitones", 0.0 } }));
        // 4 seconds of the file are 6.67 of its beats, which take 3.33 seconds at 120
        CHECK (answer["playedSeconds"] == Approx (4.0 * 100.0 / 120.0));

        // A cut on a beat of the timeline falls on a beat of the file: 2 beats in, 1.2 seconds of the file
        const auto parts = song.run ("clip.split", { { "clipId", C1 }, { "at", { { "beats", 10 } } }, { "newId", C2 } }).result["clips"];
        CHECK (parts[0]["lengthSeconds"] == Approx (1.2));
        CHECK (parts[1]["offsetSeconds"] == Approx (2.2));
        CHECK (parts[1]["lengthSeconds"] == Approx (2.8));
        CHECK (parts[1]["stretch"]["markers"] == markers);   // the markers belong to the audio, not to the clip's place

        // Trimming the start back by a beat is 0.6 seconds of the file earlier
        const auto trimmed = song.run ("clip.trim", { { "clipId", C2 }, { "start", { { "beats", 9 } } } }).result["clip"];
        CHECK (trimmed["offsetSeconds"] == Approx (1.6));
        CHECK (trimmed["lengthSeconds"] == Approx (3.4));

        // At another tempo the clip is as many beats long as before, and so another number of seconds
        song.run ("project.setTempo", { { "bpm", 100 } });
        const auto same = song.run ("clip.setStretch", { { "clipId", C2 }, { "stretch", { { "markers", markers } } } }).result;
        CHECK (same["playedSeconds"] == Approx (3.4));   // at the file's own tempo it plays as recorded

        // Markers have to go forward in both, and stay inside the file
        const auto bad = [&] (json list) { return refusal ([&] { song.run ("clip.setStretch", { { "clipId", C1 }, { "stretch", { { "markers", list } } } }); }); };
        CHECK (bad (json::array ({ { { "seconds", 0 }, { "beats", 0 } }, { { "seconds", 2 }, { "beats", 4 } }, { { "seconds", 1 }, { "beats", 8 } } })).data["at"] == "/stretch/markers/2/seconds");
        CHECK (bad (json::array ({ { { "seconds", 0 }, { "beats", 4 } }, { { "seconds", 2 }, { "beats", 4 } } })).data["at"] == "/stretch/markers/1/beats");
        // A marker beyond the file's end is fine: it says how fast the audio before it runs. Live writes such markers.
        CHECK_NOTHROW (song.run ("clip.setStretch", { { "clipId", C1 }, { "stretch", { { "markers", json::array ({ { { "seconds", 0 }, { "beats", 0 } }, { { "seconds", 15 }, { "beats", 25 } } }) } } } }));
        // And not ask for more than the stretcher is given: here 20 times as long
        const auto far = bad (json::array ({ { { "seconds", 0 }, { "beats", 0 } }, { { "seconds", 1 }, { "beats", 40 } } }));
        CHECK (far.data["at"] == "/stretch/markers");
        CHECK (far.data["range"]["max"] == 4);
    }

    SECTION ("a split gives two clips that play exactly what the one did")
    {
        song.run ("clip.setFades", { { "clipId", C1 }, { "fadeInSeconds", 0.5 }, { "fadeOutSeconds", 0.25 } });
        song.run ("clip.setGain", { { "clipId", C1 }, { "gainDb", -4 } });
        const auto parts = song.run ("clip.split", { { "clipId", C1 }, { "at", { { "seconds", 5.5 } } }, { "newId", C2 } }).result["clips"];

        CHECK (parts[0] == json ({ { "id", C1 }, { "assetId", A }, { "startBeats", 8.0 }, { "offsetSeconds", 1.0 }, { "lengthSeconds", 1.5 }, { "gainDb", -4 },
                                   { "fadeInSeconds", 0.5 }, { "fadeOutSeconds", 0.0 }, { "stretch", nullptr } }));
        CHECK (parts[1] == json ({ { "id", C2 }, { "assetId", A }, { "startBeats", 11.0 }, { "offsetSeconds", 2.5 }, { "lengthSeconds", 2.5 }, { "gainDb", -4 },
                                   { "fadeInSeconds", 0.0 }, { "fadeOutSeconds", 0.25 }, { "stretch", nullptr } }));
        CHECK (song.track (T1)["clips"].size() == 2);

        const auto outside = refusal ([&] { song.run ("clip.split", { { "clipId", C1 }, { "at", { { "seconds", 5.5 } } } }); });
        CHECK (outside.data["at"] == "/at");
        CHECK (outside.data["range"]["after"]["seconds"] == Approx (4.001));
        CHECK (refusal ([&] { song.run ("clip.split", { { "clipId", C2 }, { "at", { { "seconds", 6 } } }, { "newId", C1 } }); }).code == "EXISTS");

        // One undo makes it one clip again
        song.run ("history.undo", json::object());
        CHECK (song.track (T1)["clips"].size() == 1);
        CHECK (song.clip (C1)["lengthSeconds"] == 4.0);
    }

    SECTION ("a clip stays on its bar when the tempo changes")
    {
        song.run ("project.setTempo", { { "bpm", 60 } });
        CHECK (song.clip (C1)["startBeats"] == 8.0);
        CHECK (song.clip (C1)["lengthSeconds"] == 4.0);
        // ...so the same place in seconds is now another beat
        song.run ("clip.move", { { "clipId", C1 }, { "at", { { "seconds", 4 } } } });
        CHECK (song.clip (C1)["startBeats"] == Approx (4.0));
    }
}

TEST_CASE ("a conflict is about the thing itself, not about everything near it")
{
    Song song;
    const auto seen = song.revision();
    const json based = { { "source", "agent" }, { "baseRevision", seen } };

    // The user turns the track down. The agent, who has not seen that, may still change the clip on it...
    song.run ("track.setVolume", { { "trackId", T1 }, { "volumeDb", -6 } });
    CHECK_NOTHROW (song.run ("clip.setGain", { { "clipId", C1 }, { "gainDb", -1 } }, based));
    // ...and the other track
    CHECK_NOTHROW (song.run ("track.setVolume", { { "trackId", T2 }, { "volumeDb", -2 } }, based));
    // ...but not the track's own settings
    CHECK (refusal ([&] { song.run ("track.setPan", { { "trackId", T1 }, { "pan", 0.3 } }, based); }).code == "CONFLICT");

    // The user changes a clip. That is not a change to the track's settings...
    const auto later = song.revision();
    const json basedLater = { { "source", "agent" }, { "baseRevision", later } };
    song.run ("clip.setGain", { { "clipId", C1 }, { "gainDb", -5 } });
    CHECK_NOTHROW (song.run ("track.setPan", { { "trackId", T1 }, { "pan", 0.1 } }, basedLater));
    const auto conflict = refusal ([&] { song.run ("clip.setFades", { { "clipId", C1 }, { "fadeInSeconds", 0.1 } }, basedLater); });
    CHECK (conflict.code == "CONFLICT");
    CHECK (conflict.data["current"]["gainDb"] == -5);

    // The user takes a clip off the track: the track's clips are not what the agent saw
    const auto beforeDelete = song.revision();
    song.run ("clip.delete", { { "clipId", C1 } });
    const auto gone = refusal ([&] { song.run ("clip.add", { { "trackId", T1 }, { "assetId", A }, { "at", { { "beats", 0 } } } }, { { "source", "agent" }, { "baseRevision", beforeDelete } }); });
    CHECK (gone.code == "CONFLICT");
    CHECK_FALSE (gone.data["current"].contains ("clips"));
}

TEST_CASE ("parts hold variants: stretches of imported files that are one role's alternatives")
{
    Song song;

    SECTION ("a new part has the role unknown until someone says, and a variant is named after its file")
    {
        const auto part = song.run ("part.create", { { "name", "Something" } }).result["part"];
        CHECK (part["role"] == "unknown");
        CHECK (part["variants"].empty());
        const auto variant = song.run ("part.assignVariant", { { "partId", part["id"] }, { "assetId", M } }).result["variant"];
        CHECK (variant == json ({ { "id", variant["id"] }, { "assetId", M }, { "offsetSeconds", 0.0 }, { "lengthSeconds", 3.0 }, { "name", "shaker" }, { "notes", "" }, { "variantSetId", nullptr } }));
        CHECK (song.host.state()["parts"].back()["variants"] == json::array ({ variant }));
    }

    SECTION ("a variant is a stretch of its file and never more than the file holds")
    {
        const auto variant = song.run ("part.assignVariant", { { "partId", P1 }, { "assetId", A }, { "offsetSeconds", 2 }, { "lengthSeconds", 4 }, { "notes", "The quiet one." } }).result["variant"];
        CHECK (variant["lengthSeconds"] == 4.0);
        CHECK (variant["notes"] == "The quiet one.");
        CHECK (song.run ("part.assignVariant", { { "partId", P1 }, { "assetId", A }, { "offsetSeconds", 10 } }).result["variant"]["lengthSeconds"] == 2.5);

        const auto tooLong = refusal ([&] { song.run ("part.assignVariant", { { "partId", P1 }, { "assetId", A }, { "offsetSeconds", 10 }, { "lengthSeconds", 5 } }); });
        CHECK (tooLong.code == "INVALID");
        CHECK (tooLong.data["at"] == "/lengthSeconds");
        CHECK (tooLong.data["range"] == json ({ { "min", 0 }, { "max", 2.5 } }));
        CHECK (refusal ([&] { song.run ("part.assignVariant", { { "partId", P1 }, { "assetId", "ast_000000000000" } }); }).code == "NOT_FOUND");

        const auto noPart = refusal ([&] { song.run ("part.assignVariant", { { "partId", "prt_000000000000" }, { "assetId", A } }); });
        CHECK (noPart.code == "NOT_FOUND");
        CHECK (noPart.data["options"].size() == 2);   // the parts there are
    }

    SECTION ("removing a part leaves its tracks without one, and the files where they are")
    {
        song.run ("part.delete", { { "partId", P2 } });
        CHECK (song.host.state()["parts"].size() == 1);
        CHECK (song.track (T2)["partId"].is_null());
        CHECK (song.host.state()["assets"].size() == 2);
        song.run ("history.undo", json::object());
        CHECK (song.track (T2)["partId"] == P2);
        CHECK (song.host.state()["parts"][1]["variants"][0]["id"] == V2);
    }

    SECTION ("a track can only belong to a part that is there")
    {
        CHECK (refusal ([&] { song.run ("track.update", { { "trackId", T1 }, { "partId", "prt_000000000000" } }); }).code == "NOT_FOUND");
        song.run ("track.update", { { "trackId", T1 }, { "partId", P1 } });
        CHECK (song.track (T1)["partId"] == P1);
    }

    SECTION ("an id from outside has to be free, whatever it was used for")
    {
        CHECK (refusal ([&] { song.run ("part.assignVariant", { { "partId", P1 }, { "assetId", A }, { "id", V2 } }); }).code == "EXISTS");
        CHECK (refusal ([&] { song.run ("part.create", { { "name", "Again" }, { "id", P2 } }); }).code == "EXISTS");
    }
}

TEST_CASE ("a section says which variant of a part plays in it, and a linked variant brings its set")
{
    Song song;
    const auto choices = [&] { return song.host.state()["sections"][0]["choices"]; };
    CHECK (choices().empty());

    const auto chosen = song.run ("section.choose", { { "sectionId", S1 }, { "partId", P1 }, { "variantId", V1 } }).result["section"];
    CHECK (chosen["choices"] == json::array ({ { { "partId", P1 }, { "variantId", V1 } } }));

    // Another variant of the same part takes the place of the first
    const auto second = song.run ("part.assignVariant", { { "partId", P1 }, { "assetId", A }, { "name", "second half" }, { "offsetSeconds", 6 } }).result["variant"]["id"].get<std::string>();
    song.run ("section.choose", { { "sectionId", S1 }, { "partId", P1 }, { "variantId", second } });
    CHECK (choices() == json::array ({ { { "partId", P1 }, { "variantId", second } } }));

    // A variant that is in a set is chosen with the others of its set, each for its own part
    song.run ("part.linkVariantSet", { { "variantIds", { V1, V2 } } });
    song.run ("section.choose", { { "sectionId", S1 }, { "partId", P2 }, { "variantId", V2 } });
    CHECK (choices() == json::array ({ { { "partId", P2 }, { "variantId", V2 } }, { { "partId", P1 }, { "variantId", V1 } } }));

    // None chosen for a part
    song.run ("section.choose", { { "sectionId", S1 }, { "partId", P1 }, { "variantId", nullptr } });
    CHECK (choices() == json::array ({ { { "partId", P2 }, { "variantId", V2 } } }));

    // A variant of another part, a part and a section that are not there
    const auto wrong = refusal ([&] { song.run ("section.choose", { { "sectionId", S1 }, { "partId", P1 }, { "variantId", V2 } }); });
    CHECK (wrong.code == "INVALID");
    CHECK (wrong.data["at"] == "/variantId");
    CHECK (wrong.data["options"].size() == 2);
    CHECK (refusal ([&] { song.run ("section.choose", { { "sectionId", S1 }, { "partId", "prt_000000000000" }, { "variantId", V1 } }); }).data["at"] == "/partId");
    CHECK (refusal ([&] { song.run ("section.choose", { { "sectionId", "sec_000000000000" }, { "partId", P1 }, { "variantId", V1 } }); }).code == "NOT_FOUND");

    // It is a step like any other: undo gives the choices from before, and a variant that is taken away is no longer chosen
    song.run ("history.undo", json::object());
    CHECK (choices().size() == 2);
    song.run ("part.removeVariant", { { "variantId", V2 } });
    CHECK (choices() == json::array ({ { { "partId", P1 }, { "variantId", V1 } } }));
}

TEST_CASE ("variants of different parts are linked into a set, and a set of one is none")
{
    Song song;
    const auto variantSet = [&] (const std::string& id)
    {
        for (const auto& part : song.host.state()["parts"])
            for (const auto& variant : part["variants"])
                if (variant["id"] == id)
                    return variant["variantSetId"];

        return json ("no such variant");
    };

    const auto set = song.run ("part.linkVariantSet", { { "variantIds", { V1, V2 } } }).result["variantSetId"];
    REQUIRE (set.is_string());
    CHECK (song.schemas.checkDefinition ("VariantSetId", set) == std::nullopt);
    CHECK (variantSet (V1) == set);
    CHECK (variantSet (V2) == set);

    SECTION ("a third part's variant joins the set by its id")
    {
        song.run ("part.create", { { "name", "Room" }, { "id", "prt_333333333333" } });
        song.run ("part.assignVariant", { { "partId", "prt_333333333333" }, { "assetId", A }, { "id", "var_333333333333" } });
        CHECK (song.run ("part.linkVariantSet", { { "variantIds", { "var_333333333333" } }, { "variantSetId", set } }).result["variantSetId"] == set);
        CHECK (variantSet ("var_333333333333") == set);
    }

    SECTION ("two variants of one part can't be in one set")
    {
        const auto other = song.run ("part.assignVariant", { { "partId", P1 }, { "assetId", A }, { "offsetSeconds", 6 } }).result["variant"]["id"];
        const auto before = song.host.state();
        const auto error = refusal ([&] { song.run ("part.linkVariantSet", { { "variantIds", { other } }, { "variantSetId", set } }); });
        CHECK (error.code == "INVALID");
        CHECK (error.data["partId"] == P1);
        CHECK (song.host.state() == before);
    }

    SECTION ("taking one of two out ends the set")
    {
        CHECK (song.run ("part.linkVariantSet", { { "variantIds", { V1 } }, { "variantSetId", nullptr } }).result["variantSetId"].is_null());
        CHECK (variantSet (V1).is_null());
        CHECK (variantSet (V2).is_null());
    }

    SECTION ("so does removing a variant, or its part")
    {
        song.run ("part.removeVariant", { { "variantId", V1 } });
        CHECK (variantSet (V2).is_null());
        song.run ("history.undo", json::object());
        CHECK (variantSet (V2) == set);
        song.run ("part.delete", { { "partId", P1 } });
        CHECK (variantSet (V2).is_null());
    }

    SECTION ("a set by an id from outside is made when it is new, and needs two members")
    {
        song.run ("part.linkVariantSet", { { "variantIds", { V1 } }, { "variantSetId", nullptr } });
        CHECK (song.run ("part.linkVariantSet", { { "variantIds", { V1, V2 } }, { "variantSetId", "set_aaaaaaaaaaaa" } }).result["variantSetId"] == "set_aaaaaaaaaaaa");
        CHECK (variantSet (V2) == "set_aaaaaaaaaaaa");
        song.run ("part.linkVariantSet", { { "variantIds", { V1 } }, { "variantSetId", nullptr } });
        CHECK (refusal ([&] { song.run ("part.linkVariantSet", { { "variantIds", { V1 } }, { "variantSetId", "set_bbbbbbbbbbbb" } }); }).code == "INVALID");
        CHECK (refusal ([&] { song.run ("part.linkVariantSet", { { "variantIds", { V1, V2 } }, { "variantSetId", T1 } }); }).code == "INVALID");   // the schema: not a set id
    }
}

TEST_CASE ("effects on a track: where they go, what their parameters take, and what comes back")
{
    Song song;

    const auto ids = [&] (const std::string& trackId)
    {
        std::vector<std::string> all;

        for (const auto& plugin : song.track (trackId)["plugins"])
            all.push_back (plugin["id"].get<std::string>());

        return all;
    };

    SECTION ("the list of effects needs no project, and every effect's table fits the protocol")
    {
        gk::ProjectHost empty (song.schemas);
        const auto list = empty.execute ("plugin.list", with (json::object(), user)).result;
        CHECK_FALSE (song.schemas.checkResult ("plugin.list", list).has_value());
        REQUIRE (list["effects"].size() >= 1);

        const auto& eq = list["effects"][0];
        CHECK (eq["type"] == "eq");
        CHECK (eq["parameters"].size() == 47);   // a high-pass and a low-pass of 3, eight bands of 5, and the output gain
        CHECK (song.run ("plugin.list", json::object()).result["effects"] == list["effects"]);
    }

    SECTION ("a new effect has every parameter, the given ones as given and the others at their defaults")
    {
        const auto made = song.run ("plugin.insert", { { "trackId", T2 }, { "type", "eq" }, { "parameters", { { "highPass.on", true }, { "highPass.frequencyHz", 120.5 }, { "band4.shape", "highShelf" } } } }).result["plugin"];
        CHECK (made["parameters"].size() == 47);
        CHECK (made["parameters"]["highPass.on"] == true);
        CHECK (made["parameters"]["highPass.frequencyHz"] == 120.5);
        CHECK (made["parameters"]["highPass.slopeDbPerOctave"] == 12);
        CHECK (made["parameters"]["band4.shape"] == "highShelf");
        CHECK (made["parameters"]["band4.gainDb"] == 0);
        CHECK (made["bypass"] == false);
        CHECK (made["state"].is_null());
        CHECK (song.track (T2)["plugins"][0] == made);

        const auto asked = song.run ("plugin.getParameters", { { "pluginId", made["id"] } }).result;
        CHECK (asked["trackId"] == T2);
        CHECK (asked["plugin"] == made);
        CHECK (asked["parameters"].size() == 47);
        CHECK (song.host.summary()["counts"]["plugins"] == 4);   // two EQs and a third-party plugin were there
    }

    SECTION ("an effect goes where it is asked to, and moves")
    {
        const auto first = song.run ("plugin.insert", { { "trackId", T1 }, { "type", "eq" }, { "index", 0 } }).result["plugin"]["id"].get<std::string>();
        const auto middle = song.run ("plugin.insert", { { "trackId", T1 }, { "type", "eq" }, { "index", 2 }, { "bypass", true } }).result["plugin"]["id"].get<std::string>();
        CHECK (ids (T1) == std::vector<std::string> { first, E1, middle, E2 });
        CHECK (song.track (T1)["plugins"][2]["bypass"] == true);

        song.run ("plugin.reorder", { { "pluginId", E2 }, { "index", 0 } });
        CHECK (ids (T1) == std::vector<std::string> { E2, first, E1, middle });
        song.run ("plugin.reorder", { { "pluginId", E2 }, { "index", 3 } });
        CHECK (ids (T1) == std::vector<std::string> { first, E1, middle, E2 });
        CHECK_FALSE (song.run ("plugin.reorder", { { "pluginId", E2 }, { "index", 3 } }).changed);

        const auto beyond = refusal ([&] { song.run ("plugin.insert", { { "trackId", T1 }, { "type", "eq" }, { "index", 5 } }); });
        CHECK (beyond.data["range"] == json ({ { "min", 0 }, { "max", 4 } }));

        song.run ("plugin.remove", { { "pluginId", E1 } });
        CHECK (ids (T1) == std::vector<std::string> { first, middle, E2 });
        song.run ("history.undo", json::object());
        CHECK (ids (T1) == std::vector<std::string> { first, E1, middle, E2 });
    }

    SECTION ("every kind of track takes effects, up to sixteen")
    {
        for (const auto& id : { T2, B1, R1, song.master })
            CHECK_NOTHROW (song.run ("plugin.insert", { { "trackId", id }, { "type", "eq" } }));

        for (int i = 1; i < 16; ++i)
            song.run ("plugin.insert", { { "trackId", T2 }, { "type", "eq" } });

        const auto full = refusal ([&] { song.run ("plugin.insert", { { "trackId", T2 }, { "type", "eq" } }); });
        CHECK (full.code == "INVALID");
        CHECK (full.data["at"] == "/trackId");
        CHECK (song.track (T2)["plugins"].size() == 16);
    }

    SECTION ("a value that does not fit is refused with what fits")
    {
        const auto set = [&] (json parameters) { return refusal ([&] { song.run ("plugin.setParameters", { { "pluginId", E1 }, { "parameters", std::move (parameters) } }); }); };

        const auto unknownEffect = refusal ([&] { song.run ("plugin.insert", { { "trackId", T1 }, { "type", "flanger" } }); });
        CHECK (unknownEffect.code == "INVALID");
        CHECK (unknownEffect.data["at"] == "/type");
        CHECK (unknownEffect.data["options"][0]["type"] == "eq");

        const auto unknown = set ({ { "band9.gainDb", 1 } });
        CHECK (unknown.data["at"] == "/parameters/band9.gainDb");
        CHECK (unknown.data["options"].size() == 47);

        const auto high = set ({ { "band1.gainDb", 24.5 } });
        CHECK (high.data["range"] == json ({ { "min", -24 }, { "max", 24 } }));
        CHECK (high.message.find ("-24 to 24 dB") != std::string::npos);
        CHECK (set ({ { "band1.q", 0.05 } }).data["range"]["min"] == 0.1);

        CHECK (set ({ { "band1.on", 1 } }).data["options"] == json ({ true, false }));
        CHECK (set ({ { "band1.gainDb", "loud" } }).data["at"] == "/parameters/band1.gainDb");
        CHECK (set ({ { "band1.gainDb", true } }).code == "INVALID");
        CHECK (set ({ { "band1.shape", "notch" } }).data["options"] == json ({ "bell", "lowShelf", "highShelf" }));
        CHECK (set ({ { "band1.shape", 2 } }).code == "INVALID");
        CHECK (set ({ { "highPass.slopeDbPerOctave", 18 } }).data["options"] == json ({ 12, 24 }));
        CHECK (set (json::object()).data["at"] == "/parameters");

        // All of them, or none
        const auto before = song.host.state();
        CHECK (set ({ { "band1.gainDb", 2 }, { "band2.gainDb", 99 } }).data["at"] == "/parameters/band2.gainDb");
        CHECK (song.host.state() == before);

        // The ends of a range are inside it
        const auto ends = song.run ("plugin.setParameters", { { "pluginId", E1 }, { "parameters", { { "band1.gainDb", -24 }, { "band1.frequencyHz", 20000 }, { "lowPass.slopeDbPerOctave", 24 } } } }).result["plugin"];
        CHECK (ends["parameters"]["band1.gainDb"] == -24);
        CHECK (ends["parameters"]["band2.gainDb"] == 0);
    }

    SECTION ("the user's hand on one effect does not hold the agent back from another, nor from the track")
    {
        json based = agent;
        based["baseRevision"] = song.revision();
        song.run ("plugin.setParameters", { { "pluginId", E1 }, { "parameters", { { "band1.gainDb", 2 } } } });

        CHECK_NOTHROW (song.run ("plugin.setParameters", { { "pluginId", E2 }, { "parameters", { { "band1.gainDb", -2 } } } }, based));
        CHECK_NOTHROW (song.run ("track.setVolume", { { "trackId", T1 }, { "volumeDb", -4 } }, based));

        const auto same = refusal ([&] { song.run ("plugin.setParameters", { { "pluginId", E1 }, { "parameters", { { "band1.gainDb", 5 } } } }, based); });
        CHECK (same.code == "CONFLICT");
        CHECK (same.data["current"]["parameters"]["band1.gainDb"] == 2);
    }

    SECTION ("a batch puts an effect on a track it has just made, and is taken back as one step")
    {
        const auto before = song.host.state();
        const std::string track = "trk_cccccccccccc", eq = "plg_cccccccccccc";
        song.run ("batch.apply", { { "commands", json::array ({
            { { "command", "track.create" }, { "params", { { "kind", "bus" }, { "name", "Drums" }, { "id", track } } } },
            { { "command", "plugin.insert" }, { "params", { { "trackId", track }, { "type", "eq" }, { "id", eq } } } },
            { { "command", "plugin.setParameters" }, { "params", { { "pluginId", eq }, { "parameters", { { "highPass.on", true }, { "highPass.frequencyHz", 35 } } } } } } }) } });
        CHECK (song.track (track)["plugins"][0]["parameters"]["highPass.frequencyHz"] == 35);

        // One bad value in a batch, and none of it happens
        const auto bad = refusal ([&] { song.run ("batch.apply", { { "commands", json::array ({
            { { "command", "plugin.bypass" }, { "params", { { "pluginId", eq }, { "bypass", true } } } },
            { { "command", "plugin.setParameters" }, { "params", { { "pluginId", eq }, { "parameters", { { "highPass.frequencyHz", 5 } } } } } } }) } }); });
        CHECK (bad.code == "INVALID");
        CHECK (song.track (track)["plugins"][0]["bypass"] == false);

        song.run ("history.undo", json::object());
        CHECK (body (song.host.state()) == body (before));
    }

    SECTION ("an effect goes with its track, and comes back with it")
    {
        const auto before = song.host.state();
        song.run ("track.delete", { { "trackId", T1 } });
        CHECK (refusal ([&] { song.run ("plugin.bypass", { { "pluginId", E1 }, { "bypass", true } }); }).code == "NOT_FOUND");
        song.run ("history.undo", json::object());
        CHECK (body (song.host.state()) == body (before));
        CHECK (refusal ([&] { song.run ("plugin.insert", { { "trackId", T2 }, { "type", "eq" }, { "id", E1 } }); }).code == "EXISTS");
    }
}

TEST_CASE ("a third-party plugin on a track: one a scan found, kept with its name, its settings a file of the project")
{
    Song song;
    const auto plugins = [&] (const std::string& track) { return song.track (track)["plugins"]; };

    SECTION ("plugin.list has them beside the bundled effects, with what is on the blocklist, also without a project")
    {
        gk::ProjectHost bare (song.schemas, withProbe());
        const auto listed = bare.execute ("plugin.list", with (json::object(), user)).result;
        CHECK (listed["effects"].size() == 11);
        REQUIRE (listed["plugins"].size() == 2);
        CHECK (listed["plugins"][0] == pretendPlugins()["plugins"][0]);
        REQUIRE (listed["blocked"].size() == 1);
        CHECK (listed["blocked"][0]["file"] == "/plugins/Falls Over.vst3");
        CHECK_FALSE (song.schemas.checkResult ("plugin.list", listed).has_value());

        // An engine that knows of none has two empty lists
        gk::ProjectHost none (song.schemas, {});
        const auto empty = none.execute ("plugin.list", with (json::object(), user)).result;
        CHECK (empty["plugins"].empty());
        CHECK (empty["blocked"].empty());
        CHECK_FALSE (song.schemas.checkResult ("plugin.list", empty).has_value());
    }

    SECTION ("it is put on a track by its id, and the project keeps what it is called")
    {
        const auto there = plugins (B1)[0];
        CHECK (there == json { { "id", X1 }, { "type", "vst3" }, { "plugin", { { "id", tape }, { "name", "Made Up Tape" }, { "maker", "Nobody & Sons" } } }, { "bypass", false },
                               { "parameters", json::object() }, { "state", nullptr } });

        const auto made = song.run ("plugin.insert", { { "trackId", T1 }, { "type", "vst3" }, { "plugin", "VST3-Made Up Verb-0badcafe-12345678" }, { "index", 1 }, { "bypass", true } }).result["plugin"];
        CHECK (made["plugin"]["name"] == "Made Up Verb");
        CHECK (made["bypass"] == true);
        REQUIRE (plugins (T1).size() == 3);
        CHECK (plugins (T1)[1]["id"] == made["id"]);
        CHECK (plugins (T1)[0]["id"] == E1);   // the bundled ones are around it as they were

        // A place far beyond the list, one that would wrap round to before its start if read as a small number,
        // is refused like any place that is not there
        for (const auto far : { 4294967295ULL, 4294967296ULL, 9223372036854775807ULL })
        {
            CAPTURE (far);
            const auto in = refusal ([&] { song.run ("plugin.insert", { { "trackId", T1 }, { "type", "eq" }, { "index", far } }); });
            CHECK (in.code == "INVALID");
            CHECK (in.data["at"] == "/index");
            CHECK (in.data["range"]["max"] == 3);
            const auto to = refusal ([&] { song.run ("plugin.reorder", { { "pluginId", made["id"] }, { "index", far } }); });
            CHECK (to.code == "INVALID");
            CHECK (to.data["range"]["max"] == 2);
        }

        CHECK (plugins (T1).size() == 3);

        // It is moved, switched off and taken away like any effect, and undo brings it back as it was
        song.run ("plugin.reorder", { { "pluginId", made["id"] }, { "index", 0 } });
        CHECK (plugins (T1)[0]["id"] == made["id"]);
        song.run ("plugin.bypass", { { "pluginId", made["id"] }, { "bypass", false } });
        song.run ("plugin.remove", { { "pluginId", made["id"] } });
        CHECK (plugins (T1).size() == 2);
        song.run ("history.undo", json::object());
        CHECK (plugins (T1)[0]["plugin"]["id"] == "VST3-Made Up Verb-0badcafe-12345678");
        CHECK (plugins (T1)[0]["bypass"] == false);
    }

    SECTION ("one nobody scanned, a name without an id, parameters: each refused with what to do")
    {
        const auto insert = [&] (json more)
        {
            more["trackId"] = T1;
            return refusal ([&] { song.run ("plugin.insert", more); });
        };

        const auto unknown = insert ({ { "type", "vst3" }, { "plugin", "VST3-Never Seen-00000000-00000000" } });
        CHECK (unknown.code == "NOT_FOUND");
        CHECK (unknown.data["at"] == "/plugin");
        CHECK (unknown.message.find ("plugin.scan") != std::string::npos);
        REQUIRE (unknown.data["options"].size() == 2);
        CHECK (unknown.data["options"][0] == json { { "id", tape }, { "name", "Made Up Tape" }, { "maker", "Nobody & Sons" } });

        // An agent takes only what the user has let agents use, and is told which those are
        const auto notAllowed = refusal ([&] { song.run ("plugin.insert", { { "trackId", T1 }, { "type", "vst3" }, { "plugin", "VST3-Made Up Verb-0badcafe-12345678" } }, agent); });
        CHECK (notAllowed.code == "UNSUPPORTED");
        CHECK (notAllowed.data["at"] == "/plugin");
        CHECK (notAllowed.message.find ("has not let agents use \"Made Up Verb\"") != std::string::npos);
        REQUIRE (notAllowed.data["options"].size() == 1);
        CHECK (notAllowed.data["options"][0]["name"] == "Made Up Tape");
        CHECK (plugins (T1).size() == 2);
        CHECK_NOTHROW (song.run ("plugin.insert", { { "trackId", T1 }, { "type", "vst3" }, { "plugin", tape } }, agent));
        song.run ("history.undo", json::object());

        const auto nameless = insert ({ { "type", "vst3" } });
        CHECK (nameless.code == "INVALID");
        CHECK (nameless.data["at"] == "/plugin");

        const auto withValues = insert ({ { "type", "vst3" }, { "plugin", tape }, { "parameters", { { "drive", 3 } } } });
        CHECK (withValues.code == "INVALID");
        CHECK (withValues.data["at"] == "/parameters");

        const auto wrongKind = insert ({ { "type", "eq" }, { "plugin", tape } });
        CHECK (wrongKind.code == "INVALID");
        CHECK (wrongKind.data["at"] == "/plugin");
        CHECK (plugins (T1).size() == 2);

        // An engine that knows of no plugins says where they come from
        gk::ProjectHost none (song.schemas, [] { gk::ProjectOptions o; o.probeAudio = probe; return o; }());
        none.execute ("project.open", with ({ { "folder", text (song.scratch.path / "song") } }, user));
        const auto nothing = refusal ([&] { none.execute ("plugin.insert", with ({ { "trackId", T1 }, { "type", "vst3" }, { "plugin", tape } }, user)); });
        CHECK (nothing.code == "NOT_FOUND");
        CHECK (nothing.message.find ("No third-party plugin is known") != std::string::npos);
    }

    SECTION ("its parameters are in the plugin, not in the project: here, without an engine that has it loaded, they are not set, and they are never automated")
    {
        const auto set = refusal ([&] { song.run ("plugin.setParameters", { { "pluginId", X1 }, { "parameters", { { "drive", 3 } } } }); });
        CHECK (set.code == "UNSUPPORTED");
        CHECK (set.data["at"] == "/pluginId");
        CHECK (set.message.find ("Made Up Tape") != std::string::npos);
        CHECK (set.message.find ("kept in the plugin, not in the project") != std::string::npos);

        const auto lane = refusal ([&] { song.run ("automation.setPoints", { { "trackId", B1 }, { "target", { { "kind", "parameter" }, { "pluginId", X1 }, { "parameterId", "drive" } } },
                                                                             { "points", json::array ({ { { "beat", 0 }, { "value", 1 } } }) } }); });
        CHECK (lane.code == "UNSUPPORTED");
        CHECK (lane.data["at"] == "/target/pluginId");

        const auto asked = song.run ("plugin.getParameters", { { "pluginId", X1 } }).result;
        CHECK (asked["plugin"]["plugin"]["name"] == "Made Up Tape");
        CHECK (asked["parameters"].empty());
        CHECK_FALSE (song.schemas.checkResult ("plugin.getParameters", asked).has_value());
    }

    SECTION ("an agent gives other settings only to a plugin the user has let agents use")
    {
        // The fixture's plugin is the tape, which the user allowed
        CHECK_NOTHROW (song.run ("plugin.setState", { { "pluginId", X1 }, { "state", nullptr }, { "changed", { "Drive: 0.0 dB" } } }, agent));
        CHECK (song.run ("plugin.getParameters", { { "pluginId", X1 } }).result["plugin"]["state"].is_null());

        // The reverb is not allowed: by hand it goes on a track, and there an agent leaves it be
        const auto verb = song.run ("plugin.insert", { { "trackId", T1 }, { "type", "vst3" }, { "plugin", "VST3-Made Up Verb-0badcafe-12345678" } }).result["plugin"]["id"].get<std::string>();
        const auto notAllowed = refusal ([&] { song.run ("plugin.setState", { { "pluginId", verb }, { "state", nullptr } }, agent); });
        CHECK (notAllowed.code == "UNSUPPORTED");
        CHECK (notAllowed.data["at"] == "/pluginId");
        CHECK (notAllowed.message.find ("has not let agents use \"Made Up Verb\"") != std::string::npos);
        CHECK_NOTHROW (song.run ("plugin.setState", { { "pluginId", verb }, { "state", nullptr } }));
    }

    SECTION ("an instrument is never the agent's to use, whatever a choice from before that rule says")
    {
        // As a list of plugins can still hold it: switched on for the AI when that was still offered
        const std::string synth = "VST3-Made Up Synth-0c0ffee0-87654321";
        auto options = withProbe();
        options.scannedPlugins = [&]
        {
            auto all = pretendPlugins();
            all["plugins"].push_back ({ { "id", synth }, { "name", "Made Up Synth" }, { "maker", "Nobody & Sons" }, { "format", "vst3" }, { "file", "/plugins/Made Up Synth.vst3" },
                                        { "kind", "instrument" }, { "aiMayUse", true }, { "aiMayLook", true }, { "listened", false }, { "parameters", 40 } });
            return all;
        };

        song.host.close();
        gk::ProjectHost host (song.schemas, options);
        host.execute ("project.open", with ({ { "folder", text (song.scratch.path / "song") } }, user));

        const auto refused = refusal ([&] { host.execute ("plugin.insert", with ({ { "trackId", T1 }, { "type", "vst3" }, { "plugin", synth } }, agent)); });
        CHECK (refused.code == "UNSUPPORTED");
        CHECK (refused.message.find ("\"Made Up Synth\" is an instrument") != std::string::npos);
        REQUIRE (refused.data["options"].size() == 1);
        CHECK (refused.data["options"][0]["name"] == "Made Up Tape");

        // By hand it goes on a track, and there an agent leaves its settings be
        const auto there = host.execute ("plugin.insert", with ({ { "trackId", T1 }, { "type", "vst3" }, { "plugin", synth } }, user)).result["plugin"]["id"].get<std::string>();
        CHECK (refusal ([&] { host.execute ("plugin.setState", with ({ { "pluginId", there }, { "state", nullptr } }, agent)); }).code == "UNSUPPORTED");
        CHECK (refusal ([&] { host.execute ("plugin.setState", with ({ { "pluginId", there }, { "state", nullptr } }, { { "source", "mcp" } })); }).code == "UNSUPPORTED");
        CHECK_NOTHROW (host.execute ("plugin.setState", with ({ { "pluginId", there }, { "state", nullptr } }, user)));
    }

    SECTION ("its settings are a file in the project's plugin-state folder, which has to be there and as long as said")
    {
        const json one = { { "file", "plugin-state/one.bin" }, { "bytes", 5 } };
        song.run ("plugin.setState", { { "pluginId", X1 }, { "state", one } });
        CHECK (plugins (B1)[0]["state"] == one);

        const auto set = [&] (const std::string& id, json state) { return refusal ([&] { song.run ("plugin.setState", { { "pluginId", id }, { "state", std::move (state) } }); }); };
        const auto missing = set (X1, { { "file", "plugin-state/two.bin" }, { "bytes", 5 } });
        CHECK (missing.code == "NOT_FOUND");
        CHECK (missing.data["at"] == "/state/file");
        const auto shorter = set (X1, { { "file", "plugin-state/one.bin" }, { "bytes", 6 } });
        CHECK (shorter.code == "INVALID");
        CHECK (shorter.data["at"] == "/state/bytes");
        const auto outside = set (X1, { { "file", "../song/plugin-state/one.bin" }, { "bytes", 5 } });
        CHECK (outside.code == "INVALID");   // the schema: nothing outside the folder can be named
        const auto bundled = set (E1, one);
        CHECK (bundled.code == "INVALID");
        CHECK (bundled.data["at"] == "/pluginId");
        CHECK (plugins (B1)[0]["state"] == one);

        // null is as it came; undo goes back through the files, which stay where they are
        song.run ("plugin.setState", { { "pluginId", X1 }, { "state", nullptr } });
        CHECK (plugins (B1)[0]["state"].is_null());
        song.run ("history.undo", json::object());
        CHECK (plugins (B1)[0]["state"] == one);
        song.run ("history.undo", json::object());
        CHECK (plugins (B1)[0]["state"].is_null());
        CHECK (fs::exists (song.scratch.path / "song" / "plugin-state" / "one.bin"));

        // Taken off its track and brought back, it has its settings
        song.run ("history.redo", json::object());
        song.run ("plugin.remove", { { "pluginId", X1 } });
        CHECK (plugins (B1).empty());
        song.run ("history.undo", json::object());
        CHECK (plugins (B1)[0]["state"] == one);
    }

    SECTION ("a project with a third-party plugin opens on a computer that has none, with everything kept")
    {
        const json one = { { "file", "plugin-state/one.bin" }, { "bytes", 5 } };
        song.run ("plugin.setState", { { "pluginId", X1 }, { "state", one } });
        const auto before = body (song.host.state());

        gk::ProjectHost elsewhere (song.schemas, [] { gk::ProjectOptions o; o.probeAudio = probe; return o; }());
        elsewhere.execute ("project.open", with ({ { "folder", text (song.scratch.path / "song") } }, user));
        CHECK (body (elsewhere.state()) == before);
        // And it can still be switched off or taken away there
        CHECK_NOTHROW (elsewhere.execute ("plugin.bypass", with ({ { "pluginId", X1 }, { "bypass", true } }, user)));
        CHECK_NOTHROW (elsewhere.execute ("plugin.remove", with ({ { "pluginId", X1 } }, user)));
    }
}

TEST_CASE ("an effect that listens to another track: which ones it can, and what follows from it")
{
    Song song;
    const std::string at = "/parameters/sidechainTrackId";
    const auto made = song.run ("plugin.insert", { { "trackId", T1 }, { "type", "compressor" }, { "parameters", { { "sidechainTrackId", T2 }, { "ratio", 8 } } } }).result["plugin"];
    const auto id = made["id"].get<std::string>();
    CHECK (made["parameters"].size() == 8);
    CHECK (made["parameters"]["sidechainTrackId"] == T2);
    CHECK (made["parameters"]["ratio"] == 8);
    CHECK (made["parameters"]["thresholdDb"] == -18);

    const auto listenTo = [&] (const std::string& pluginId, json value) { return song.run ("plugin.setParameters", { { "pluginId", pluginId }, { "parameters", { { "sidechainTrackId", std::move (value) } } } }); };
    const auto refused = [&] (const std::string& pluginId, json value) { return refusal ([&] { listenTo (pluginId, std::move (value)); }); };
    const auto names = [] (const json& options)
    {
        std::set<std::string> all;

        for (const auto& option : options)
            all.insert (option["name"].get<std::string>());

        return all;
    };

    SECTION ("a new one listens to none; none, a bus and a return can be named")
    {
        const auto plain = song.run ("plugin.insert", { { "trackId", T2 }, { "type", "compressor" } }).result["plugin"];
        CHECK (plain["parameters"]["sidechainTrackId"].is_null());

        CHECK (listenTo (id, nullptr).result["plugin"]["parameters"]["sidechainTrackId"].is_null());
        CHECK (listenTo (id, B1).result["plugin"]["parameters"]["sidechainTrackId"] == B1);
        CHECK (listenTo (id, R1).result["plugin"]["parameters"]["sidechainTrackId"] == R1);
        // The other values stay as they were
        CHECK (song.track (T1)["plugins"][2]["parameters"]["ratio"] == 8);

        // What the table says of it
        const auto asked = song.run ("plugin.getParameters", { { "pluginId", id } }).result;
        CHECK (asked["parameters"].back() == json ({ { "id", "sidechainTrackId" }, { "name", "Sidechain" }, { "kind", "track" }, { "default", nullptr } }));
    }

    SECTION ("what it can't be: its own track, a track that is not there, something that is no id")
    {
        const auto own = refused (id, T1);
        CHECK (own.code == "INVALID");
        CHECK (own.data["at"] == at);
        CHECK (names (own.data["options"]) == std::set<std::string> { "Shaker", "Rhythm", "Room" });

        const auto gone = refused (id, "trk_zzzzzzzzzzzz");
        CHECK (gone.code == "NOT_FOUND");
        CHECK (gone.data["at"] == at);

        CHECK (refused (id, 3).code == "INVALID");
        CHECK (refused (id, true).data["at"] == at);
        CHECK (song.track (T1)["plugins"][2]["parameters"]["sidechainTrackId"] == T2);

        // On insert the same holds, and nothing is put on the track
        const auto onInsert = refusal ([&] { song.run ("plugin.insert", { { "trackId", T2 }, { "type", "compressor" }, { "parameters", { { "sidechainTrackId", T2 } } } }); });
        CHECK (onInsert.data["at"] == at);
        CHECK (song.track (T2)["plugins"].empty());

        // An effect that listens to nothing has no such parameter
        CHECK (refusal ([&] { song.run ("plugin.setParameters", { { "pluginId", E1 }, { "parameters", { { "sidechainTrackId", T2 } } } }); }).data["options"].size() == 47);
    }

    SECTION ("the sound must not come back to where it started")
    {
        // The Bass listens to the Shaker: the Shaker can't listen to the Bass, nor to anything the Bass gets to
        const auto back = refusal ([&] { song.run ("plugin.insert", { { "trackId", T2 }, { "type", "compressor" }, { "parameters", { { "sidechainTrackId", T1 } } } }); });
        CHECK (back.code == "INVALID");
        CHECK (back.message.find ("loop") != std::string::npos);
        CHECK (back.message.find ("Bass") != std::string::npos);
        // What the Shaker could listen to: what it does not get to. It gets to the Bass, and through it to the master.
        CHECK (names (back.data["options"]) == std::set<std::string> { "Rhythm", "Room" });

        song.run ("track.routeTo", { { "trackId", T1 }, { "outputTrackId", B1 } });
        song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", -6 } });
        const auto onShaker = song.run ("plugin.insert", { { "trackId", T2 }, { "type", "compressor" } }).result["plugin"]["id"].get<std::string>();
        CHECK (refused (onShaker, B1).message.find ("Rhythm") != std::string::npos);
        CHECK (refused (onShaker, R1).message.find ("Room") != std::string::npos);
        // Everything gets to the master: nothing listens to it
        CHECK (refused (onShaker, song.master).message.find ("loop") != std::string::npos);
        CHECK (refused (id, song.master).message.find ("loop") != std::string::npos);

        // The master can listen to anything
        const auto onMaster = song.run ("plugin.insert", { { "trackId", song.master }, { "type", "compressor" }, { "parameters", { { "sidechainTrackId", T2 } } } }).result["plugin"];
        CHECK (onMaster["parameters"]["sidechainTrackId"] == T2);
        CHECK (names (refused (onMaster["id"].get<std::string>(), song.master).data["options"]) == std::set<std::string> { "Bass", "Shaker", "Rhythm", "Room" });
    }

    SECTION ("a route or a send that would close a loop through a listening effect is refused")
    {
        // A second bus listens to the first: the second can't play into the first, which it would then hear itself in
        song.run ("track.create", { { "kind", "bus" }, { "name", "All drums" }, { "id", "trk_cccccccccccc" } });
        song.run ("plugin.insert", { { "trackId", "trk_cccccccccccc" }, { "type", "compressor" }, { "parameters", { { "sidechainTrackId", B1 } } } });
        const auto route = refusal ([&] { song.run ("track.routeTo", { { "trackId", "trk_cccccccccccc" }, { "outputTrackId", B1 } }); });
        CHECK (route.code == "INVALID");
        CHECK (route.data["at"] == "/outputTrackId");
        CHECK (route.message.find ("loop") != std::string::npos);
        CHECK (route.message.find ("Rhythm") != std::string::npos);
        // The other way round there is none: the first plays into the second, which listens to it as well
        CHECK_NOTHROW (song.run ("track.routeTo", { { "trackId", B1 }, { "outputTrackId", "trk_cccccccccccc" } }));

        // The Bass listens to the return: it can't send to it
        listenTo (id, R1);
        const auto send = refusal ([&] { song.run ("track.setSend", { { "trackId", T1 }, { "toTrackId", R1 }, { "levelDb", -6 } }); });
        CHECK (send.code == "INVALID");
        CHECK (send.data["at"] == "/toTrackId");
        CHECK (send.message.find ("Room") != std::string::npos);
        CHECK (song.track (T1)["sends"].empty());
        // The Shaker can
        CHECK_NOTHROW (song.run ("track.setSend", { { "trackId", T2 }, { "toTrackId", R1 }, { "levelDb", -6 } }));
        // A send that is there already can be changed and taken away
        CHECK_NOTHROW (song.run ("track.setSend", { { "trackId", T2 }, { "toTrackId", R1 }, { "levelDb", -3 } }));
        CHECK_NOTHROW (song.run ("track.setSend", { { "trackId", T2 }, { "toTrackId", R1 }, { "levelDb", nullptr } }));
    }

    SECTION ("a bus that sends to a return which plays back into the bus is a loop too")
    {
        song.run ("track.setSend", { { "trackId", B1 }, { "toTrackId", R1 }, { "levelDb", -6 } });
        CHECK (refusal ([&] { song.run ("track.routeTo", { { "trackId", R1 }, { "outputTrackId", B1 } }); }).message.find ("loop") != std::string::npos);
        song.run ("track.setSend", { { "trackId", B1 }, { "toTrackId", R1 }, { "levelDb", nullptr } });
        song.run ("track.routeTo", { { "trackId", R1 }, { "outputTrackId", B1 } });
        CHECK (refusal ([&] { song.run ("track.setSend", { { "trackId", B1 }, { "toTrackId", R1 }, { "levelDb", -6 } }); }).message.find ("loop") != std::string::npos);
    }

    SECTION ("the track it listens to is removed: it listens to none, and undo brings both back")
    {
        song.run ("track.delete", { { "trackId", T2 } });
        CHECK (song.track (T1)["plugins"][2]["parameters"]["sidechainTrackId"].is_null());
        CHECK (song.track (T1)["plugins"][2]["parameters"]["ratio"] == 8);
        song.run ("history.undo", json::object());
        CHECK (song.track (T1)["plugins"][2]["parameters"]["sidechainTrackId"] == T2);
        CHECK (song.track (T2)["name"] == "Shaker");
    }

    SECTION ("removing a track that a track marked \"leave as is\" listens to is not the agent's to do")
    {
        song.run ("track.setLocked", { { "trackId", T1 }, { "locked", true } });
        const auto locked = refusal ([&] { song.run ("track.delete", { { "trackId", T2 } }, agent); });
        CHECK (locked.code == "LOCKED");
        CHECK (locked.data["name"] == "Bass");
        CHECK_NOTHROW (song.run ("track.delete", { { "trackId", T2 } }));
    }
}
