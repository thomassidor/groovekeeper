// The list of what the scans found, and the blocklist: kept in a file, read again, and forgiving about a bad file.
#include "plugin_library.h"
#include "project_fixture.h"

#include <catch2/catch_test_macros.hpp>

#include <fstream>

using gk::PluginLibrary;
using namespace gkt;

namespace
{
    fs::path pathOf (const std::string& utf8)
    {
        return fs::path (std::u8string (utf8.begin(), utf8.end()));
    }

    PluginLibrary::Found made (const std::string& name, const std::string& file)
    {
        // Two made-up parameters: a drive the engine guessed to matter, and a switch it guessed not to
        const json parameters = json::array ({
            { { "id", "p1" }, { "name", "Drive" }, { "unit", "dB" }, { "kind", "number" }, { "steps", 0 }, { "default", 0.5 }, { "matters", true },
              { "texts", json::array ({ { { "value", 0.0 }, { "text", "0.0 dB" } }, { { "value", 1.0 }, { "text", "24.0 dB" } } }) } },
            { { "id", "p2" }, { "name", "Oversampling" }, { "unit", "" }, { "kind", "toggle" }, { "steps", 2 }, { "default", 0.0 }, { "matters", false },
              { "texts", json::array ({ { { "value", 0.0 }, { "text", "Off" } }, { { "value", 1.0 }, { "text", "On" } } }) } } });
        return { "VST3-" + name + "-" + std::to_string (std::hash<std::string>{} (file) % 100000) + "-1", name, "Nobody & Sons", "<PLUGIN name=\"" + name + "\"/>", parameters };
    }

    fs::path pretendPluginFile (const fs::path& file, const std::string& content = "a plugin")
    {
        fs::create_directories (file.parent_path());
        std::ofstream (file, std::ios::binary) << content;
        return file;
    }
}

TEST_CASE ("the plugin library: what was found, what is blocked, and what a file says of itself")
{
    Scratch scratch;
    const auto tape = text (pretendPluginFile (scratch.path / "vst3" / "Tape.vst3")), verb = text (pretendPluginFile (scratch.path / "vst3" / "Verb.vst3")),
               bad = text (pretendPluginFile (scratch.path / "vst3" / "Bad.vst3"));

    SECTION ("empty at first, and plugins come out in the order of their names")
    {
        PluginLibrary library;
        CHECK (library.listed() == json { { "plugins", json::array() }, { "blocked", json::array() } });

        library.found (verb, "1", { made ("Verb", verb) });
        library.found (tape, "1", { made ("Tape", tape), made ("Another Tape", tape) });
        const auto listed = library.listed();
        REQUIRE (listed["plugins"].size() == 3);
        CHECK (listed["plugins"][0]["name"] == "Another Tape");
        CHECK (listed["plugins"][1]["name"] == "Tape");
        CHECK (listed["plugins"][2] == json { { "id", made ("Verb", verb).id }, { "name", "Verb" }, { "maker", "Nobody & Sons" }, { "format", "vst3" }, { "file", verb },
                                              { "aiMayUse", false }, { "parameters", 2 } });
        CHECK (library.all()[1].description == "<PLUGIN name=\"Tape\"/>");
        CHECK_FALSE (sharedSchemas().checkResult ("plugin.list", { { "effects", json::array() }, { "plugins", listed["plugins"] }, { "blocked", listed["blocked"] } }).has_value());
    }

    SECTION ("a file on the blocklist stays there while it is as it was, and is forgiven when it has changed or is found well")
    {
        PluginLibrary library;
        const auto stamp = PluginLibrary::stampOf (pathOf (bad));
        REQUIRE_FALSE (stamp.empty());
        library.found (bad, stamp, { made ("Bad", bad) });
        library.block (bad, stamp, "Its scan stopped without a result (exit code 70).", "2026-12-29T10:00:00Z");

        CHECK (library.isBlocked (bad, stamp));
        CHECK_FALSE (library.isBlocked (tape, stamp));
        CHECK (library.listed()["plugins"].empty());   // what was known of it is gone
        CHECK (library.listed()["blocked"] == json::array ({ { { "file", bad }, { "reason", "Its scan stopped without a result (exit code 70)." }, { "since", "2026-12-29T10:00:00Z" } } }));

        // The file is written again, larger: another stamp, another try
        pretendPluginFile (pathOf (bad), "a plugin that was mended");
        const auto after = PluginLibrary::stampOf (pathOf (bad));
        CHECK (after != stamp);
        CHECK_FALSE (library.isBlocked (bad, after));

        library.found (bad, after, { made ("Bad", bad) });
        CHECK (library.listed()["blocked"].empty());
        CHECK (library.listed()["plugins"].size() == 1);
    }

    SECTION ("a plugin's profile: its parameters as they were read, and what the user says of them, which a new scan leaves alone")
    {
        const auto file = scratch.path / "plugins.json";
        const auto id = made ("Tape", tape).id;
        std::string problem, unknown;

        {
            PluginLibrary library (file);
            CHECK_FALSE (library.profile (id).has_value());
            CHECK_FALSE (library.choose (id, true, {}, unknown));   // not known yet
            library.found (tape, "1", { made ("Tape", tape) });

            const auto first = *library.profile (id);
            CHECK_FALSE (sharedSchemas().checkResult ("plugin.getProfile", { { "profile", first } }).has_value());
            CHECK (first["plugin"] == id);
            CHECK (first["name"] == "Tape");
            CHECK (first["aiMayUse"] == false);
            REQUIRE (first["parameters"].size() == 2);
            CHECK (first["parameters"][0]["matters"] == true);
            CHECK (first["parameters"][1]["matters"] == false);
            CHECK (first["parameters"][0]["texts"][1]["text"] == "24.0 dB");
            CHECK_FALSE (library.aiMayUse (id));

            // The user lets an agent use it, and says the switch matters and the drive does not
            REQUIRE (library.choose (id, true, { { "p1", false }, { "p2", true } }, unknown));
            CHECK (library.aiMayUse (id));
            CHECK ((*library.profile (id))["aiMayUse"] == true);
            CHECK ((*library.profile (id))["parameters"][0]["matters"] == false);
            CHECK ((*library.profile (id))["parameters"][1]["matters"] == true);
            CHECK (library.listed()["plugins"][0]["aiMayUse"] == true);

            // One thing at a time, and the rest stays
            REQUIRE (library.choose (id, {}, { { "p1", true } }, unknown));
            CHECK ((*library.profile (id))["aiMayUse"] == true);
            CHECK ((*library.profile (id))["parameters"][0]["matters"] == true);
            CHECK ((*library.profile (id))["parameters"][1]["matters"] == true);

            // A parameter it does not have: nothing is changed, and it is named
            CHECK_FALSE (library.choose (id, false, { { "p2", false }, { "p9", true } }, unknown));
            CHECK (unknown == "p9");
            CHECK (library.aiMayUse (id));
            CHECK ((*library.profile (id))["parameters"][1]["matters"] == true);

            // Pictures of its window are another word of the user's than its use
            CHECK ((*library.profile (id))["aiMayLook"] == false);
            CHECK_FALSE (library.aiMayLook (id));
            REQUIRE (library.letLook (id, true));
            CHECK (library.aiMayLook (id));
            CHECK ((*library.profile (id))["aiMayLook"] == true);
            CHECK (library.aiMayUse (id));
            CHECK_FALSE (library.letLook ("vst3_0000000000000000", true));

            // The user's own words, on the plugin and on a parameter of it. Without any, the profile has none.
            CHECK_FALSE ((*library.profile (id)).contains ("words"));
            CHECK_FALSE ((*library.profile (id))["parameters"][0].contains ("words"));
            REQUIRE (library.say (id, std::string ("A tape machine. For the drums."), { { "p1", "Not past 12 dB" } }, unknown));
            CHECK ((*library.profile (id))["words"] == "A tape machine. For the drums.");
            CHECK ((*library.profile (id))["parameters"][0]["words"] == "Not past 12 dB");
            CHECK_FALSE ((*library.profile (id))["parameters"][1].contains ("words"));
            // One thing at a time, and the rest stays
            REQUIRE (library.say (id, {}, { { "p2", "Leave it on" } }, unknown));
            CHECK ((*library.profile (id))["words"] == "A tape machine. For the drums.");
            CHECK ((*library.profile (id))["parameters"][0]["words"] == "Not past 12 dB");
            CHECK ((*library.profile (id))["parameters"][1]["words"] == "Leave it on");
            // Empty words take earlier ones away
            REQUIRE (library.say (id, {}, { { "p2", "" } }, unknown));
            CHECK_FALSE ((*library.profile (id))["parameters"][1].contains ("words"));
            // A parameter it does not have: nothing is changed, and it is named
            unknown.clear();
            CHECK_FALSE (library.say (id, std::string ("Other words"), { { "p9", "No such" } }, unknown));
            CHECK (unknown == "p9");
            CHECK ((*library.profile (id))["words"] == "A tape machine. For the drums.");
            CHECK_FALSE (library.say ("vst3_0000000000000000", std::string ("Words"), {}, unknown));
            CHECK_FALSE (sharedSchemas().checkResult ("plugin.getProfile", { { "profile", *library.profile (id) } }).has_value());
            REQUIRE (library.save (problem));
        }

        // Read again, and scanned again: what the user said is still there
        PluginLibrary again (file);
        CHECK (again.aiMayUse (id));
        CHECK (again.aiMayLook (id));
        CHECK ((*again.profile (id))["parameters"][1]["matters"] == true);
        CHECK ((*again.profile (id))["words"] == "A tape machine. For the drums.");
        CHECK ((*again.profile (id))["parameters"][0]["words"] == "Not past 12 dB");
        again.found (tape, "2", { made ("Tape", tape) });
        CHECK ((*again.profile (id))["parameters"][0]["words"] == "Not past 12 dB");
        CHECK (again.aiMayUse (id));
        CHECK (again.aiMayLook (id));
        CHECK ((*again.profile (id))["parameters"][1]["matters"] == true);

        // On the blocklist it is nobody's to use; found well again, the user's word holds
        again.block (tape, "3", "It did not answer within 2 seconds. Its scan was stopped.", "2026-12-29T10:00:00Z");
        CHECK_FALSE (again.aiMayUse (id));
        CHECK_FALSE (again.aiMayLook (id));
        CHECK_FALSE (again.profile (id).has_value());
        again.found (tape, "4", { made ("Tape", tape) });
        CHECK (again.aiMayUse (id));
    }

    SECTION ("a bundle, which is a folder, is stamped by what is in it; what is not there has no stamp")
    {
        const auto bundle = scratch.path / "vst3" / "Bundle.vst3";
        pretendPluginFile (bundle / "Contents" / "x86_64-win" / "Bundle.vst3", "one");
        const auto first = PluginLibrary::stampOf (bundle);
        CHECK_FALSE (first.empty());
        CHECK (PluginLibrary::stampOf (bundle) == first);
        pretendPluginFile (bundle / "Contents" / "x86_64-win" / "Bundle.vst3", "one and more");
        CHECK (PluginLibrary::stampOf (bundle) != first);
        CHECK (PluginLibrary::stampOf (scratch.path / "vst3" / "Nothing.vst3").empty());
    }

    SECTION ("kept in its file and read again; files that are gone are forgotten")
    {
        const auto file = scratch.path / "settings" / "deep" / "plugins.json";
        std::string problem;

        {
            PluginLibrary library (file);
            library.found (tape, "7", { made ("Tape", tape) });
            library.found (verb, "8", { made ("Verb \xC3\xB8", verb) });
            library.block (bad, "9", "It did not answer within 2 seconds. Its scan was stopped.", "2026-12-29T10:00:00Z");
            REQUIRE (library.save (problem));
            CHECK (problem.empty());
        }

        PluginLibrary again (file);
        CHECK (again.listed()["plugins"].size() == 2);
        CHECK (again.listed()["plugins"][1]["name"] == "Verb \xC3\xB8");
        CHECK (again.all()[0].description == "<PLUGIN name=\"Tape\"/>");
        CHECK (again.isBlocked (bad, "9"));

        fs::remove (pathOf (verb));
        fs::remove (pathOf (bad));
        CHECK (again.forgetMissing() == 2);
        CHECK (again.listed()["plugins"].size() == 1);
        CHECK (again.listed()["blocked"].empty());
        REQUIRE (again.save (problem));
        CHECK (PluginLibrary (file).listed() == again.listed());
        CHECK_FALSE (fs::exists (scratch.path / "settings" / "deep" / "plugins.json.new"));
    }

    SECTION ("a file that is no library, half of one, or of a later kind counts as empty, and is written over")
    {
        const auto file = scratch.path / "plugins.json";

        for (const std::string content : { "not json at all", "{\"version\":2,\"files\":{\"x\":{\"stamp\":3}},\"blocked\":{},\"choices\":{}}",
                                           "{\"version\":2,\"files\":{\"x\":{\"stamp\":\"3\",\"plugins\":[{\"id\":\"a\",\"name\":\"a\",\"maker\":\"a\",\"description\":\"a\"}]}},\"blocked\":{},\"choices\":{}}",
                                           "{\"version\":1,\"files\":{},\"blocked\":{}}", "{\"version\":3,\"files\":{},\"blocked\":{},\"choices\":{}}", "[]" })
        {
            CAPTURE (content);
            { std::ofstream (file, std::ios::binary) << content; }
            PluginLibrary library (file);
            CHECK (library.listed()["plugins"].empty());
            library.found (tape, "7", { made ("Tape", tape) });
            std::string problem;
            REQUIRE (library.save (problem));
            CHECK (PluginLibrary (file).listed()["plugins"].size() == 1);
        }

        // No file at all: nothing is written anywhere
        PluginLibrary inMemory;
        std::string problem;
        CHECK (inMemory.save (problem));
    }
}

TEST_CASE ("the plugin library: what listening to a plugin found is kept with it, and said to be old when the file has changed")
{
    Scratch scratch;
    const auto tape = text (pretendPluginFile (scratch.path / "vst3" / "Tape.vst3"));
    const auto file = scratch.path / "library.json";
    const auto id = made ("Tape", tape).id;
    const json learned = { { "method", "listening-1" }, { "at", "2026-12-31T15:00:00Z" }, { "atDefaults", "With everything at its defaults it changes nothing that was measured." },
                           { "heard", json::array ({ "level" }) }, { "left", 1 },
                           { "parameters", json::array ({ { { "id", "p1" }, { "heard", json::array ({ "level" }) }, { "does", "Level: 0.0 dB at \"0.0 dB\", +24.0 dB at \"24.0 dB\"." },
                                                          { "places", json::array ({ { { "text", "24.0 dB" }, { "levelDb", 24.0 }, { "toneDb", 0.0 }, { "dynamicsDb", 0.0 } } }) } } }) } };
    std::string unknown, problem;

    {
        PluginLibrary library (file);
        library.found (tape, "1", { made ("Tape", tape) });
        CHECK_FALSE (library.profile (id)->contains ("learned"));

        // Of a plugin no scan has found, or with a parameter the plugin does not have: nothing is kept
        CHECK_FALSE (library.learn ("VST3-Nothing-1-1", learned, unknown));
        CHECK (unknown.empty());
        auto wrong = learned;
        wrong["parameters"][0]["id"] = "p9";
        CHECK_FALSE (library.learn (id, wrong, unknown));
        CHECK (unknown == "p9");
        CHECK_FALSE (library.profile (id)->contains ("learned"));

        // Kept as given, with the engine's own word on whether it is old. What the caller says of that is not taken.
        auto given = learned;
        given["stale"] = true;
        unknown.clear();
        REQUIRE (library.learn (id, given, unknown));
        auto expected = learned;
        expected["stale"] = false;
        CHECK ((*library.profile (id))["learned"] == expected);
        CHECK_FALSE (sharedSchemas().checkResult ("plugin.getProfile", { { "profile", *library.profile (id) } }).has_value());
        REQUIRE (library.save (problem));
    }

    {
        // Read again: still there. What the user said of the plugin and what was learned of it do not disturb each other.
        PluginLibrary library (file);
        CHECK ((*library.profile (id))["learned"]["parameters"][0]["does"] == learned["parameters"][0]["does"]);
        REQUIRE (library.choose (id, true, {}, unknown));
        CHECK ((*library.profile (id))["aiMayUse"] == true);
        CHECK ((*library.profile (id))["learned"]["stale"] == false);

        // The file is another one now: found again with another stamp, what was learned is of the old one
        library.found (tape, "2", { made ("Tape", tape) });
        CHECK ((*library.profile (id))["learned"]["stale"] == true);

        // Listened to again: of this file. And forgotten with null.
        REQUIRE (library.learn (id, learned, unknown));
        CHECK ((*library.profile (id))["learned"]["stale"] == false);
        REQUIRE (library.learn (id, json(), unknown));
        CHECK_FALSE (library.profile (id)->contains ("learned"));
        CHECK ((*library.profile (id))["aiMayUse"] == true);
    }
}
