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
                                              { "aiMayUse", false }, { "aiMayLook", false }, { "listened", false }, { "parameters", 2 } });
        CHECK (library.all()[1].description == "<PLUGIN name=\"Tape\"/>");
        // The engine adds each plugin's kind, which it reads from the description; with it this is what plugin.list gives
        auto withKinds = listed["plugins"];

        for (auto& plugin : withKinds)
            plugin["kind"] = "effect";

        CHECK_FALSE (sharedSchemas().checkResult ("plugin.list", { { "effects", json::array() }, { "plugins", withKinds }, { "blocked", listed["blocked"] } }).has_value());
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

    SECTION ("the list is small: each plugin's parameters are in a file of their own, read when they are asked for")
    {
        const auto file = scratch.path / "settings" / "plugins.json", folder = scratch.path / "settings" / "plugins";
        const auto tapeId = made ("Tape", tape).id, verbId = made ("Verb", verb).id;
        std::string problem, unknown;
        const auto filesIn = [] (const fs::path& where)
        {
            int count = 0;

            for (const auto& entry : fs::directory_iterator (where))
                count += entry.is_regular_file() ? 1 : 0;

            return count;
        };

        {
            PluginLibrary library (file);
            library.found (tape, "7", { made ("Tape", tape) });
            library.found (verb, "8", { made ("Verb", verb) });
            REQUIRE (library.save (problem));
            CHECK_FALSE (library.olderKind());
        }

        // The list says how many parameters there are, and holds none of them
        const auto list = json::parse (std::ifstream (file, std::ios::binary));
        CHECK (list["version"] == 3);
        CHECK (list["files"][tape]["plugins"][0]["parameters"] == 2);
        CHECK (list.dump().find ("Oversampling") == std::string::npos);
        CHECK (filesIn (folder) == 2);

        {
            PluginLibrary again (file);
            CHECK (again.listed()["plugins"][0]["parameters"] == 2);
            const auto profile = *again.profile (tapeId);
            REQUIRE (profile["parameters"].size() == 2);
            CHECK (profile["parameters"][1]["name"] == "Oversampling");
            CHECK_FALSE (sharedSchemas().checkResult ("plugin.getProfile", { { "profile", profile } }).has_value());

            // What the user says is checked against them, and keeping it leaves their files alone
            const auto before = fs::last_write_time (folder / fs::directory_iterator (folder)->path().filename());
            CHECK (again.choose (verbId, true, { { "p2", true } }, unknown));
            CHECK_FALSE (again.choose (verbId, {}, { { "p9", true } }, unknown));
            CHECK (unknown == "p9");
            REQUIRE (again.save (problem));
            CHECK (filesIn (folder) == 2);
            // (compared first: the test library cannot print a file's time on macOS)
            const bool untouched = fs::last_write_time (folder / fs::directory_iterator (folder)->path().filename()) == before;
            CHECK (untouched);
        }

        // A copy made while nothing has been read yet reads for itself
        {
            const PluginLibrary first (file);
            const PluginLibrary copy = first;
            CHECK ((*copy.profile (verbId))["parameters"][1]["matters"] == true);
            CHECK ((*first.profile (verbId))["aiMayUse"] == true);
        }

        // A plugin that has gone takes its parameters with it at the next save, and no other's
        {
            PluginLibrary again (file);
            fs::remove (pathOf (verb));
            CHECK (again.forgetMissing() == 1);
            REQUIRE (again.save (problem));
            CHECK (filesIn (folder) == 1);
            CHECK ((*PluginLibrary (file).profile (tapeId))["parameters"].size() == 2);
        }

        // A file of parameters that is lost or spoiled: the plugin is still known, with none. A scan fills it again.
        {
            for (const auto& entry : fs::directory_iterator (folder))
                std::ofstream (entry.path(), std::ios::binary | std::ios::trunc) << "{\"plugin\":\"another\",\"parameters\":[{\"id\":\"p1\"}]}";

            PluginLibrary spoiled (file);
            CHECK (spoiled.listed()["plugins"].size() == 1);
            CHECK ((*spoiled.profile (tapeId))["parameters"].empty());
            CHECK_FALSE (spoiled.choose (tapeId, {}, { { "p1", false } }, unknown));
            spoiled.found (tape, "7", { made ("Tape", tape) });
            REQUIRE (spoiled.save (problem));
            CHECK ((*PluginLibrary (file).profile (tapeId))["parameters"].size() == 2);
        }
    }

    SECTION ("a file of the version before, with everything in it, is read whole and written as it is kept now")
    {
        const auto file = scratch.path / "plugins.json";
        const auto one = made ("Tape", tape);
        const json before = { { "version", 2 },
                              { "files", { { tape, { { "stamp", PluginLibrary::stampOf (pathOf (tape)) }, { "plugins", json::array ({ { { "id", one.id }, { "name", one.name }, { "maker", one.maker },
                                                                                                                             { "description", one.description }, { "parameters", one.parameters } } }) } } } } },
                              { "blocked", { { bad, { { "stamp", "9" }, { "reason", "It hung." }, { "since", "2026-12-29T10:00:00Z" } } } } },
                              { "choices", { { one.id, { { "aiMayUse", true }, { "matters", { { "p2", true } } }, { "words", "Mine." } } } } } };
        { std::ofstream (file, std::ios::binary) << before.dump(); }
        std::string problem;

        PluginLibrary library (file);
        CHECK (library.olderKind());
        const auto profile = *library.profile (one.id);
        CHECK (profile["parameters"].size() == 2);
        CHECK (profile["parameters"][1]["matters"] == true);
        CHECK (profile["aiMayUse"] == true);
        CHECK (profile["words"] == "Mine.");
        CHECK (library.isBlocked (bad, "9"));

        REQUIRE (library.save (problem));
        CHECK_FALSE (library.olderKind());
        CHECK (json::parse (std::ifstream (file, std::ios::binary))["version"] == 3);

        PluginLibrary again (file);
        CHECK_FALSE (again.olderKind());
        CHECK (*again.profile (one.id) == profile);
        CHECK (again.listed() == library.listed());
    }

    SECTION ("a file that is no library, half of one, or of a later kind counts as empty, and is written over")
    {
        const auto file = scratch.path / "plugins.json";

        for (const std::string content : { "not json at all", "{\"version\":2,\"files\":{\"x\":{\"stamp\":3}},\"blocked\":{},\"choices\":{}}",
                                           "{\"version\":2,\"files\":{\"x\":{\"stamp\":\"3\",\"plugins\":[{\"id\":\"a\",\"name\":\"a\",\"maker\":\"a\",\"description\":\"a\"}]}},\"blocked\":{},\"choices\":{}}",
                                           "{\"version\":1,\"files\":{},\"blocked\":{}}", "{\"version\":4,\"files\":{},\"blocked\":{},\"choices\":{}}",
                                           "{\"version\":3,\"files\":{\"x\":{\"stamp\":\"3\",\"plugins\":[{\"id\":\"a\",\"name\":\"a\",\"maker\":\"a\",\"description\":\"a\",\"parameters\":[]}]}},\"blocked\":{},\"choices\":{}}", "[]" })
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

TEST_CASE ("the plugin library: a file that someone changed by hand into something else is no library, and never a fault")
{
    Scratch scratch;
    const auto tape = text (pretendPluginFile (scratch.path / "vst3" / "Tape.vst3"));
    const auto file = scratch.path / "library.json";
    const auto id = made ("Tape", tape).id;
    std::string problem;
    {
        PluginLibrary library (file);
        library.found (tape, "1", { made ("Tape", tape) });
        REQUIRE (library.save (problem));
    }

    const auto read = [] (const fs::path& path)
    {
        std::ifstream in (path, std::ios::binary);
        return json::parse (in);
    };
    const auto write = [] (const fs::path& path, const json& value) { std::ofstream (path, std::ios::binary | std::ios::trunc) << value.dump(); };
    const auto kept = read (file);

    SECTION ("a version that is text")
    {
        auto changed = kept;
        changed["version"] = std::to_string (kept["version"].get<int>());
        write (file, changed);
        PluginLibrary library (file);
        CHECK (library.all().empty());
    }

    SECTION ("parameters that are not objects")
    {
        // The plugin's own file of parameters, found by what is in it
        fs::path ofPlugin;

        for (const auto& entry : fs::recursive_directory_iterator (scratch.path))
            if (entry.is_regular_file() && entry.path() != file && entry.path().extension() == ".json")
                if (const auto one = read (entry.path()); one.is_object() && one.value ("plugin", std::string()) == id)
                    ofPlugin = entry.path();

        REQUIRE_FALSE (ofPlugin.empty());
        auto changed = read (ofPlugin);
        REQUIRE (changed["parameters"].size() >= 1);
        changed["parameters"].push_back ("not a parameter");
        write (ofPlugin, changed);

        // Read as a plugin without parameters: everything that asks about them gets an answer
        PluginLibrary library (file);
        REQUIRE (library.profile (id).has_value());
        CHECK ((*library.profile (id))["parameters"].empty());
        std::string unknown;
        CHECK_FALSE (library.choose (id, true, { { "p1", true } }, unknown));
        CHECK (unknown == "p1");
        CHECK (library.choose (id, true, {}, unknown));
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
