// The command layer: a project folder, its command log, undo, batches, checkpoints, and coming back after a crash.
#include "project.h"

#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <fstream>
#include <iostream>
#include <random>

using json = nlohmann::json;
namespace fs = std::filesystem;

namespace
{
    const json user = { { "source", "user" } };

    std::string text (const fs::path& path)
    {
        const auto utf8 = path.u8string();
        return { utf8.begin(), utf8.end() };
    }

    // A folder of its own for each use, gone afterwards
    struct Scratch
    {
        Scratch()
        {
            static int count = 0;
            path = fs::temp_directory_path() / ("gk-project-" + std::to_string (std::random_device{}()) + "-" + std::to_string (++count));
            fs::remove_all (path);
        }

        ~Scratch()
        {
            std::error_code ignored;
            fs::remove_all (path, ignored);
        }

        fs::path path;
    };

    json body (json state)
    {
        state.erase ("revision");
        state.erase ("seq");
        return state;
    }

    json create (gk::ProjectHost& host, const fs::path& folder)
    {
        return host.execute ("project.create", { { "meta", user }, { "folder", text (folder) }, { "name", "My Song" } }).result;
    }

    gk::Outcome brief (gk::ProjectHost& host, const std::string& words, json meta = user)
    {
        return host.execute ("project.setBrief", { { "meta", std::move (meta) }, { "brief", words } });
    }

    // What a command was refused with
    template <typename Call>
    gk::CommandError refusal (Call&& call)
    {
        try
        {
            call();
        }
        catch (const gk::CommandError& error)
        {
            return error;
        }

        FAIL ("the command was not refused");
        return {};
    }

    std::size_t lines (const fs::path& folder)
    {
        return gk::ProjectHost::readLog (folder).size();
    }
}

TEST_CASE ("a new project is a folder with a project file that fits the schema, and a log with one line")
{
    const gk::Schemas schemas;
    gk::ProjectHost host (schemas);
    Scratch scratch;

    CHECK (refusal ([&] { host.execute ("project.getState", { { "meta", user } }); }).code == "NO_PROJECT");

    const auto summary = create (host, scratch.path / "My Song");
    const auto folder = scratch.path / "My Song";
    CHECK (summary["name"] == "My Song");
    CHECK (summary["revision"] == 1);
    CHECK (summary["sampleRate"] == 48000);
    CHECK (summary["tempoMap"] == json::array ({ { { "beat", 0 }, { "bpm", 120.0 } } }));
    CHECK (summary["counts"]["tracks"] == 1);   // the master

    for (const auto* name : { "audio", "runs", "plugin-state", "cache", "exports" })
        CHECK (fs::is_directory (folder / name));

    std::ifstream file (folder / "project.json");
    const auto onDisk = json::parse (file);
    CHECK_FALSE (schemas.checkProject (onDisk).has_value());
    CHECK (onDisk == host.state());
    CHECK (lines (folder) == 1);

    const auto full = host.execute ("project.getState", { { "meta", user }, { "detail", "full" } }).result;
    CHECK (full["project"] == host.state());
    CHECK_FALSE (schemas.checkResult ("project.getState", full).has_value());
    CHECK_FALSE (schemas.checkResult ("project.create", summary).has_value());
}

TEST_CASE ("a project is not made where something already is, nor at half a path")
{
    const gk::Schemas schemas;
    gk::ProjectHost host (schemas);
    Scratch scratch;
    fs::create_directories (scratch.path / "taken");
    std::ofstream (scratch.path / "taken" / "notes.txt") << "mine";

    CHECK (refusal ([&] { create (host, scratch.path / "taken"); }).code == "EXISTS");
    CHECK (fs::exists (scratch.path / "taken" / "notes.txt"));
    CHECK_FALSE (fs::exists (scratch.path / "taken" / "project.json"));
    CHECK (refusal ([&] { host.execute ("project.create", { { "meta", user }, { "folder", "songs/new" }, { "name", "x" } }); }).code == "INVALID");
    CHECK (refusal ([&] { host.execute ("project.open", { { "meta", user }, { "folder", text (scratch.path / "taken") } }); }).code == "NOT_FOUND");
    CHECK_FALSE (host.isOpen());

    // An empty folder that is already there is fine
    fs::create_directories (scratch.path / "empty");
    CHECK_NOTHROW (create (host, scratch.path / "empty"));
}

TEST_CASE ("a command that does not fit its schema is refused with where, and changes nothing")
{
    const gk::Schemas schemas;
    gk::ProjectHost host (schemas);
    Scratch scratch;
    create (host, scratch.path);
    const auto before = host.state();

    const auto tooFast = refusal ([&] { host.execute ("project.setTempo", { { "meta", user }, { "bpm", 5000 } }); });
    CHECK (tooFast.code == "INVALID");
    CHECK (tooFast.data["at"] == "/bpm");

    CHECK (refusal ([&] { host.execute ("project.explode", { { "meta", user } }); }).code == "INVALID");
    CHECK (refusal ([&] { host.execute ("project.setTempo", { { "meta", user }, { "bpm", 100 }, { "tempoMap", json::array ({ { { "beat", 0 }, { "bpm", 90 } } }) } }); }).code == "INVALID");
    CHECK (refusal ([&] { host.execute ("project.setTempo", { { "meta", user } }); }).code == "INVALID");

    const auto backwards = refusal ([&] { host.execute ("project.setTempo", { { "meta", user }, { "tempoMap", json::array ({ { { "beat", 0 }, { "bpm", 90 } }, { { "beat", 8 }, { "bpm", 95 } }, { { "beat", 8 }, { "bpm", 99 } } }) } }); });
    CHECK (backwards.data["at"] == "/tempoMap/2/beat");
    CHECK (refusal ([&] { host.execute ("project.setTempo", { { "meta", user }, { "tempoMap", json::array ({ { { "beat", 4 }, { "bpm", 90 } } }) } }); }).data["at"] == "/tempoMap/0/beat");

    CHECK (host.state() == before);
    CHECK (lines (scratch.path) == 1);
}

TEST_CASE ("each change raises the revision by one and adds one line to the log; no change does neither")
{
    const gk::Schemas schemas;
    gk::ProjectHost host (schemas);
    Scratch scratch;
    create (host, scratch.path);

    const auto first = brief (host, "Warm and slow.");
    CHECK (first.changed);
    CHECK (first.fromRevision == 1);
    CHECK (first.revision == 2);
    CHECK (first.result["revision"] == 2);
    CHECK (host.state()["brief"] == "Warm and slow.");
    CHECK (lines (scratch.path) == 2);

    // The patch sent to clients leads from the old full state to the new one
    json copy = host.state();
    const auto second = host.execute ("project.setTempo", { { "meta", user }, { "bpm", 96 }, { "timeSignature", { { "numerator", 3 }, { "denominator", 4 } } } });
    CHECK (copy.patch (second.patch) == host.state());
    CHECK_FALSE (schemas.checkEvent ("project.changed", { { "fromRevision", second.fromRevision }, { "revision", second.revision }, { "patch", second.patch } }).has_value());

    const auto same = brief (host, "Warm and slow.");
    CHECK_FALSE (same.changed);
    CHECK (same.revision == 3);
    CHECK (lines (scratch.path) == 3);

    host.execute ("project.setKey", { { "meta", user }, { "key", { { "tonic", "D" }, { "mode", "minor" } } } });
    CHECK (host.state()["key"]["tonic"] == "D");
    CHECK (host.state()["revision"] == 4);
    CHECK (host.state()["seq"] == 4);
}

TEST_CASE ("closed and opened again, the project is the same")
{
    const gk::Schemas schemas;
    Scratch scratch;
    json before;
    {
        gk::ProjectHost host (schemas);
        create (host, scratch.path);
        brief (host, "Vocals up front.");
        host.execute ("project.setTempo", { { "meta", user }, { "bpm", 101.5 } });
        before = host.state();
    }

    gk::ProjectHost host (schemas);
    const auto opened = host.execute ("project.open", { { "meta", user }, { "folder", text (scratch.path) } });
    CHECK (opened.opened);
    CHECK (opened.result["recovered"] == 0);
    CHECK (opened.result["project"]["revision"] == 3);
    CHECK (host.state() == before);
    CHECK_FALSE (schemas.checkResult ("project.open", opened.result).has_value());
}

TEST_CASE ("after a crash the project comes back from its file and its log, to the last confirmed command")
{
    const gk::Schemas schemas;
    Scratch scratch, crashed;
    gk::ProjectHost host (schemas, { .snapshotEvery = 1000 });
    create (host, scratch.path);

    for (int i = 0; i < 5; ++i)
        brief (host, "Version " + std::to_string (i));

    // The folder as a crash would leave it: the project file is from the start, the log has everything
    fs::copy (scratch.path, crashed.path, fs::copy_options::recursive);
    {
        std::ifstream file (crashed.path / "project.json");
        CHECK (json::parse (file)["seq"] == 1);
    }

    SECTION ("the log is whole")
    {
        gk::ProjectHost again (schemas);
        const auto opened = again.execute ("project.open", { { "meta", user }, { "folder", text (crashed.path) } });
        CHECK (opened.result["recovered"] == 5);
        CHECK (again.state() == host.state());

        // And the project file has caught up
        again.close();
        std::ifstream file (crashed.path / "project.json");
        CHECK (json::parse (file) == host.state());
    }

    SECTION ("the engine died in the middle of writing a line")
    {
        {
            std::ofstream log (crashed.path / "commands.jsonl", std::ios::binary | std::ios::app);
            log << R"({"seq":7,"revision":7,"at":"x","command":"project.setBrief","params":{"meta":{"source":"user"},"brief":"half a li)";
        }

        gk::ProjectHost again (schemas);
        const auto opened = again.execute ("project.open", { { "meta", user }, { "folder", text (crashed.path) } });
        CHECK (opened.result["recovered"] == 5);
        CHECK (again.state() == host.state());

        // The half line is gone, and the next command lands on a clean line
        brief (again, "After the crash.");
        again.close();
        CHECK (lines (crashed.path) == 7);
        gk::ProjectHost third (schemas);
        third.execute ("project.open", { { "meta", user }, { "folder", text (crashed.path) } });
        CHECK (third.state()["brief"] == "After the crash.");
    }

    SECTION ("the engine died in the middle of writing the project file")
    {
        {
            std::ofstream file (crashed.path / "project.json", std::ios::binary | std::ios::trunc);
            file << R"({ "schemaVersion": 1, "id": "prj_)";
        }

        gk::ProjectHost again (schemas);
        const auto opened = again.execute ("project.open", { { "meta", user }, { "folder", text (crashed.path) } });
        CHECK (opened.result["recovered"] == 6);
        CHECK (again.state() == host.state());
    }

    SECTION ("the project file is gone")
    {
        fs::remove (crashed.path / "project.json");
        gk::ProjectHost again (schemas);
        again.execute ("project.open", { { "meta", user }, { "folder", text (crashed.path) } });
        CHECK (again.state() == host.state());
    }

    SECTION ("a project from a newer Groovekeeper is not touched")
    {
        auto newer = host.state();
        newer["schemaVersion"] = 2;
        std::ofstream (crashed.path / "project.json", std::ios::binary | std::ios::trunc) << newer.dump();

        gk::ProjectHost again (schemas);
        CHECK (refusal ([&] { again.execute ("project.open", { { "meta", user }, { "folder", text (crashed.path) } }); }).code == "UNSUPPORTED");
        CHECK_FALSE (again.isOpen());
    }
}

TEST_CASE ("undo takes back the latest step, redo brings it forward, and a new change ends what could be redone")
{
    const gk::Schemas schemas;
    gk::ProjectHost host (schemas);
    Scratch scratch;
    create (host, scratch.path);
    CHECK (refusal ([&] { host.execute ("history.undo", { { "meta", user } }); }).code == "NOTHING_TO_UNDO");

    brief (host, "one");
    brief (host, "two");
    brief (host, "three");

    const auto undone = host.execute ("history.undo", { { "meta", user } });
    CHECK (host.state()["brief"] == "two");
    CHECK (undone.result["seq"] == 4);
    CHECK (undone.revision == 5);            // the revision never goes back

    host.execute ("history.undo", { { "meta", user } });
    CHECK (host.state()["brief"] == "one");
    host.execute ("history.redo", { { "meta", user } });
    CHECK (host.state()["brief"] == "two");

    brief (host, "another way");
    CHECK (refusal ([&] { host.execute ("history.redo", { { "meta", user } }); }).code == "NOTHING_TO_UNDO");

    host.execute ("history.undo", { { "meta", user } });
    host.execute ("history.undo", { { "meta", user } });
    host.execute ("history.undo", { { "meta", user } });
    CHECK (host.state()["brief"] == "");
    CHECK (refusal ([&] { host.execute ("history.undo", { { "meta", user } }); }).code == "NOTHING_TO_UNDO");

    const auto list = host.execute ("history.list", { { "meta", user }, { "limit", 3 } }).result;
    CHECK_FALSE (schemas.checkResult ("history.list", list).has_value());
    CHECK (list["entries"].size() == 3);
    CHECK (list["entries"][0]["command"] == "history.undo");
    CHECK (list["canUndo"] == false);
    CHECK (list["canRedo"] == true);
}

TEST_CASE ("what can be undone is still known after the project was closed")
{
    const gk::Schemas schemas;
    Scratch scratch;
    {
        gk::ProjectHost host (schemas);
        create (host, scratch.path);
        brief (host, "one");
        brief (host, "two");
        host.execute ("history.undo", { { "meta", user } });
    }

    gk::ProjectHost host (schemas);
    host.execute ("project.open", { { "meta", user }, { "folder", text (scratch.path) } });
    CHECK (host.state()["brief"] == "one");
    host.execute ("history.redo", { { "meta", user } });
    CHECK (host.state()["brief"] == "two");
    host.execute ("history.undo", { { "meta", user } });
    host.execute ("history.undo", { { "meta", user } });
    CHECK (host.state()["brief"] == "");
}

TEST_CASE ("a batch is all or nothing, and one step to undo")
{
    const gk::Schemas schemas;
    gk::ProjectHost host (schemas);
    Scratch scratch;
    create (host, scratch.path);
    const auto before = host.state();

    const json good = { { "command", "project.setBrief" }, { "params", { { "brief", "From a batch." } } } };
    const json tempo = { { "command", "project.setTempo" }, { "params", { { "bpm", 140 } } } };
    const json bad = { { "command", "project.setTempo" }, { "params", { { "bpm", 4 } } } };

    const auto failed = refusal ([&] { host.execute ("batch.apply", { { "meta", user }, { "commands", json::array ({ good, tempo, bad }) } }); });
    CHECK (failed.code == "INVALID");
    CHECK (failed.data["index"] == 2);
    CHECK (failed.data["at"] == "/commands/2/params/bpm");
    CHECK (failed.message.find ("None of the batch was applied") != std::string::npos);
    CHECK (host.state() == before);
    CHECK (lines (scratch.path) == 1);

    for (const auto* notAllowed : { "history.undo", "project.create", "batch.apply", "project.getState" })
        CHECK (refusal ([&] { host.execute ("batch.apply", { { "meta", user }, { "commands", json::array ({ { { "command", notAllowed }, { "params", json::object() } } }) } }); }).code == "INVALID");

    CHECK (refusal ([&] { host.execute ("batch.apply", { { "meta", user }, { "commands", json::array ({ { { "command", "project.setBrief" }, { "params", { { "meta", user }, { "brief", "x" } } } } }) } }); }).data["at"] == "/commands/0/params/meta");

    const auto applied = host.execute ("batch.apply", { { "meta", user }, { "commands", json::array ({ good, tempo }) } });
    CHECK (applied.revision == 2);           // one step
    CHECK (applied.result["results"].size() == 2);
    CHECK (host.state()["brief"] == "From a batch.");
    CHECK (host.state()["tempoMap"][0]["bpm"] == 140);
    CHECK (lines (scratch.path) == 2);
    CHECK_FALSE (schemas.checkResult ("batch.apply", applied.result).has_value());

    host.execute ("history.undo", { { "meta", user } });
    CHECK (body (host.state()) == body (before));
}

TEST_CASE ("a checkpoint names a state to come back to; restoring keeps the checkpoints and can be undone")
{
    const gk::Schemas schemas;
    gk::ProjectHost host (schemas);
    Scratch scratch;
    create (host, scratch.path);
    brief (host, "before the mix");
    host.execute ("project.setTempo", { { "meta", user }, { "bpm", 90 } });

    const auto made = host.execute ("history.checkpoint", { { "meta", user }, { "name", "After Prepare" } });
    const auto id = made.result["checkpoint"]["id"].get<std::string>();
    CHECK_FALSE (schemas.checkResult ("history.checkpoint", made.result).has_value());
    const auto atCheckpoint = host.state();

    brief (host, "after the mix");
    host.execute ("project.setTempo", { { "meta", user }, { "bpm", 150 } });
    host.execute ("history.undo", { { "meta", user } });
    const auto second = host.execute ("history.checkpoint", { { "meta", user }, { "name", "After Mix" } });
    const auto beforeRestore = host.state();

    host.execute ("history.restore", { { "meta", user }, { "checkpointId", id } });
    CHECK (host.state()["brief"] == "before the mix");
    CHECK (host.state()["tempoMap"][0]["bpm"] == 90);
    CHECK (host.state()["checkpoints"].size() == 2);
    auto expected = body (atCheckpoint);
    expected["checkpoints"] = host.state()["checkpoints"];
    CHECK (body (host.state()) == expected);

    host.execute ("history.undo", { { "meta", user } });
    CHECK (body (host.state()) == body (beforeRestore));

    CHECK (refusal ([&] { host.execute ("history.restore", { { "meta", user }, { "checkpointId", "chk_000000000000" } }); }).code == "NOT_FOUND");

    // Making a checkpoint is not an edit: undo passes over it
    host.execute ("history.restore", { { "meta", user }, { "checkpointId", second.result["checkpoint"]["id"] } });
    CHECK (host.state()["brief"] == "after the mix");
}

TEST_CASE ("a command based on an old revision is refused when what it touches has changed since")
{
    const gk::Schemas schemas;
    gk::ProjectHost host (schemas);
    Scratch scratch;
    create (host, scratch.path);

    brief (host, "first");                                                    // revision 2
    host.execute ("project.setTempo", { { "meta", user }, { "bpm", 100 } });  // revision 3

    // Someone who last saw revision 1 may not overwrite the brief...
    const auto conflict = refusal ([&] { brief (host, "mine", { { "source", "agent" }, { "baseRevision", 1 } }); });
    CHECK (conflict.code == "CONFLICT");
    CHECK (conflict.data["current"] == "first");
    CHECK (conflict.data["revision"] == 3);
    CHECK (host.state()["brief"] == "first");

    // ...but may set the key, which nobody has touched
    CHECK_NOTHROW (host.execute ("project.setKey", { { "meta", { { "source", "agent" }, { "baseRevision", 1 } } }, { "key", { { "tonic", "E" }, { "mode", "major" } } } }));

    // Someone who saw revision 2 may change the brief, not the tempo
    CHECK_NOTHROW (brief (host, "second", { { "source", "agent" }, { "baseRevision", 2 } }));
    CHECK (refusal ([&] { host.execute ("project.setTempo", { { "meta", { { "source", "agent" }, { "baseRevision", 2 } } }, { "bpm", 80 } }); }).code == "CONFLICT");

    // An undo is a change like any other
    host.execute ("history.undo", { { "meta", user } });                      // takes "second" back
    CHECK (refusal ([&] { brief (host, "third", { { "source", "agent" }, { "baseRevision", 5 } }); }).code == "CONFLICT");
}

namespace
{
    // A random command that changes the project, of the ones there are so far
    void randomCommand (gk::ProjectHost& host, std::mt19937& random)
    {
        const auto pick = random() % 20;
        const auto number = std::to_string (random() % 1000);

        try
        {
            if (pick < 6)
                brief (host, "brief " + number);
            else if (pick < 10)
                host.execute ("project.setTempo", { { "meta", user }, { "bpm", 60 + static_cast<int> (random() % 120) } });
            else if (pick < 12)
                host.execute ("project.setKey", { { "meta", user }, { "key", random() % 2 == 0 ? json (nullptr) : json ({ { "tonic", "G" }, { "mode", random() % 2 == 0 ? "major" : "minor" } }) } });
            else if (pick < 14)
                host.execute ("batch.apply", { { "meta", user }, { "commands", json::array ({ { { "command", "project.setBrief" }, { "params", { { "brief", "batch " + number } } } },
                                                                                               { { "command", "project.setTempo" }, { "params", { { "bpm", 70 + static_cast<int> (random() % 50) } } } } }) } });
            else if (pick < 17)
                host.execute ("history.undo", { { "meta", user } });
            else if (pick < 19)
                host.execute ("history.redo", { { "meta", user } });
            else if (random() % 2 == 0 || host.state()["checkpoints"].empty())
                host.execute ("history.checkpoint", { { "meta", user }, { "name", "checkpoint " + number } });
            else
                host.execute ("history.restore", { { "meta", user }, { "checkpointId", host.state()["checkpoints"][random() % host.state()["checkpoints"].size()]["id"] } });
        }
        catch (const gk::CommandError& error)
        {
            // Nothing to undo or redo is an answer, not a fault
            REQUIRE (error.code == "NOTHING_TO_UNDO");
        }
    }
}

TEST_CASE ("replaying a command log recreates the same state")
{
    const gk::Schemas schemas;

    for (const unsigned seed : { 1u, 2u, 3u, 4u, 5u })
    {
        CAPTURE (seed);
        std::mt19937 random (seed);
        Scratch scratch, other, third;
        gk::ProjectHost host (schemas, { .snapshotEvery = 7 });
        create (host, scratch.path);

        for (int i = 0; i < 300; ++i)
            randomCommand (host, random);

        host.save();
        const auto log = gk::ProjectHost::readLog (scratch.path);
        REQUIRE (log.size() > 100);

        // 1. The commands are run again, one by one, in a new engine that is handed the ids the first one made up
        std::vector<std::string> made;

        for (const auto& line : log)
            for (const auto& id : line.value ("made", std::vector<std::string>()))
                made.push_back (id);

        std::size_t next = 0;
        gk::ProjectOptions options;
        options.makeId = [&] (const std::string&) { REQUIRE (next < made.size()); return made[next++]; };
        gk::ProjectHost replayed (schemas, options);

        for (const auto& line : log)
        {
            auto params = line["params"];

            if (line["command"] == "project.create")
                params["folder"] = text (other.path);

            replayed.execute (line["command"].get<std::string>(), params);
        }

        CHECK (replayed.state() == host.state());
        CHECK (next == made.size());

        // 2. The log alone, without the project file, gives the same state
        fs::create_directories (third.path);
        fs::copy_file (scratch.path / "commands.jsonl", third.path / "commands.jsonl");
        gk::ProjectHost fromLog (schemas);
        fromLog.execute ("project.open", { { "meta", user }, { "folder", text (third.path) } });
        CHECK (fromLog.state() == host.state());

        // 3. And every state on the way fitted the schema: the host refuses to write one that does not
        CHECK_FALSE (schemas.checkProject (host.state()).has_value());
    }
}

TEST_CASE ("any sequence of commands, undone step by step, ends where it began")
{
    const gk::Schemas schemas;

    for (const unsigned seed : { 11u, 12u, 13u })
    {
        CAPTURE (seed);
        std::mt19937 random (seed);
        Scratch scratch;
        gk::ProjectHost host (schemas);
        create (host, scratch.path);
        const auto start = body (host.state());

        for (int i = 0; i < 200; ++i)
            randomCommand (host, random);

        int undone = 0;

        for (;; ++undone)
        {
            try
            {
                host.execute ("history.undo", { { "meta", user } });
            }
            catch (const gk::CommandError&)
            {
                break;
            }
        }

        // Checkpoints are not edits and stay: everything else is as at the start
        auto end = body (host.state());
        end["checkpoints"] = json::array();
        CHECK (end == start);
        CHECK (undone > 0);
    }
}

TEST_CASE ("a long log stays quick to write and to open")
{
    const gk::Schemas schemas;
    Scratch scratch;
    const int count = 3000;
    const auto t0 = std::chrono::steady_clock::now();
    {
        gk::ProjectHost host (schemas);
        create (host, scratch.path);

        for (int i = 0; i < count; ++i)
            brief (host, "A brief that is rewritten again and again, number " + std::to_string (i));
    }
    const auto t1 = std::chrono::steady_clock::now();

    gk::ProjectHost host (schemas);
    host.execute ("project.open", { { "meta", user }, { "folder", text (scratch.path) } });
    const auto t2 = std::chrono::steady_clock::now();

    const auto ms = [] (auto a, auto b) { return std::chrono::duration<double, std::milli> (b - a).count(); };
    const auto perCommand = ms (t0, t1) / count;
    std::cout << "command layer: " << count << " commands, " << perCommand << " ms each with the log flushed to disk; opening the project again took "
              << ms (t1, t2) << " ms; the log is " << fs::file_size (scratch.path / "commands.jsonl") / 1024 << " KB\n";

    CHECK (host.state()["revision"] == count + 1);
    CHECK (perCommand < 100.0);      // SPEC section 12: a command to a visible change in under 100 ms
    CHECK (ms (t1, t2) < 3000.0);    // SPEC section 12: a project opens in under 3 seconds
}
