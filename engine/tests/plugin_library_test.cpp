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
        return { "VST3-" + name + "-" + std::to_string (std::hash<std::string>{} (file) % 100000) + "-1", name, "Nobody & Sons", "<PLUGIN name=\"" + name + "\"/>" };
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
        CHECK (listed["plugins"][2] == json { { "id", made ("Verb", verb).id }, { "name", "Verb" }, { "maker", "Nobody & Sons" }, { "format", "vst3" }, { "file", verb } });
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

        for (const std::string content : { "not json at all", "{\"version\":1,\"files\":{\"x\":{\"stamp\":3}},\"blocked\":{}}", "{\"version\":2,\"files\":{},\"blocked\":{}}", "[]" })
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
