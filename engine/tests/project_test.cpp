// The command layer: a project folder, its command log, undo, batches, checkpoints, and coming back after a crash.
#include "project.h"
#include "project_fixture.h"

#include <map>
#include <memory>
#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <fstream>
#include <iostream>
#include <random>

using namespace gkt;

namespace
{
    json create (gk::ProjectHost& host, const fs::path& folder)
    {
        return host.execute ("project.create", { { "meta", user }, { "folder", text (folder) }, { "name", "My Song" } }).result;
    }

    gk::Outcome brief (gk::ProjectHost& host, const std::string& words, json meta = user)
    {
        return host.execute ("project.setBrief", { { "meta", std::move (meta) }, { "brief", words } });
    }

    std::size_t lines (const fs::path& folder)
    {
        return gk::ProjectHost::readLog (folder).size();
    }
}

TEST_CASE ("a new project is a folder with a project file that fits the schema, and a log with one line")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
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
    const gk::Schemas& schemas = gkt::sharedSchemas();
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
    const gk::Schemas& schemas = gkt::sharedSchemas();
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
    const gk::Schemas& schemas = gkt::sharedSchemas();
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
    const gk::Schemas& schemas = gkt::sharedSchemas();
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
    const gk::Schemas& schemas = gkt::sharedSchemas();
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

TEST_CASE ("a line of the log that could not be written is taken out again, and what is confirmed after it stays")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
    Scratch scratch;
    bool fullDisk = false;
    json before;
    {
        gk::ProjectHost host (schemas, { .snapshotEvery = 1000, .spoilLogWrite = [&] { return fullDisk; } });
        create (host, scratch.path);
        brief (host, "one");
        const auto size = fs::file_size (scratch.path / "commands.jsonl");

        fullDisk = true;
        const auto error = refusal ([&] { brief (host, "two, and the disk is full"); });
        CHECK (error.code == "IO");
        CHECK (host.state()["brief"] == "one");
        CHECK (host.state()["revision"] == 2);
        // The half of the line that did reach the file is gone again
        CHECK (fs::file_size (scratch.path / "commands.jsonl") == size);

        fullDisk = false;
        brief (host, "three");
        brief (host, "four");
        CHECK (lines (scratch.path) == 4);
        before = host.state();
    }

    // From the log alone: every line after the failed one is read
    fs::remove (scratch.path / "project.json");
    gk::ProjectHost again (schemas);
    again.execute ("project.open", { { "meta", user }, { "folder", text (scratch.path) } });
    CHECK (again.state() == before);
}

TEST_CASE ("a project file that is further than its log can be read is refused, and nothing in the folder is touched")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
    Scratch scratch;
    {
        gk::ProjectHost host (schemas, { .snapshotEvery = 1 });
        create (host, scratch.path);

        for (int i = 0; i < 5; ++i)
            brief (host, "Version " + std::to_string (i));
    }

    const auto read = [&] (const char* name)
    {
        std::ifstream file (scratch.path / name, std::ios::binary);
        return std::string (std::istreambuf_iterator<char> (file), std::istreambuf_iterator<char>());
    };

    // The third line of the log is damaged: the log reads up to step 2, and the project file is at step 6
    {
        auto log = read ("commands.jsonl");
        const auto third = log.find ('\n', log.find ('\n') + 1) + 1;
        log.replace (third, 10, "##########");
        std::ofstream (scratch.path / "commands.jsonl", std::ios::binary | std::ios::trunc) << log;
    }

    const auto log = read ("commands.jsonl"), file = read ("project.json");
    REQUIRE (json::parse (file)["seq"] == 6);

    gk::ProjectHost again (schemas);
    const auto error = refusal ([&] { again.execute ("project.open", { { "meta", user }, { "folder", text (scratch.path) } }); });
    CHECK (error.code == "IO");
    CHECK (error.message.find ("step 6") != std::string::npos);
    CHECK_FALSE (again.isOpen());
    CHECK (read ("commands.jsonl") == log);
    CHECK (read ("project.json") == file);
    CHECK_FALSE (fs::exists (scratch.path / "project.json.new"));
}

TEST_CASE ("a project file that can't be written just now takes no change back")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
    Scratch scratch, elsewhere;
    gk::ProjectHost host (schemas, withProbe ({ .snapshotEvery = 1 }));
    create (host, scratch.path);

    const auto onDisk = [&]
    {
        std::ifstream file (scratch.path / "project.json");
        return json::parse (file);
    };

    // Something is in the way of the file the project is written to before it is swapped in: a folder of that name
    fs::create_directories (scratch.path / "project.json.new");

    const auto changed = brief (host, "Confirmed all the same.");
    CHECK (changed.changed);
    CHECK (changed.revision == 2);
    CHECK (host.state()["brief"] == "Confirmed all the same.");

    // An import keeps the file it copied: the change is in the log, and the clips of it would play nothing otherwise
    const auto asset = host.execute ("asset.import", { { "meta", user }, { "path", text (pretendAudio (elsewhere.path / "take.wav", 2.0)) } }).result["asset"];
    CHECK (fs::is_regular_file (scratch.path / asset["file"].get<std::string>()));
    CHECK (lines (scratch.path) == 3);
    CHECK (onDisk()["revision"] == 1);

    // The way is free again: the next change writes the file, with everything in it
    fs::remove (scratch.path / "project.json.new");
    brief (host, "And written.");
    CHECK (onDisk() == host.state());
}

TEST_CASE ("the history, for the agent and MCP: steps of their own, a project as they saw it, and never round a lock")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
    gk::ProjectHost host (schemas);
    Scratch scratch;
    create (host, scratch.path);
    const json mcp = { { "source", "mcp" } };

    const auto newTrack = [&] (const char* name)
    {
        return host.execute ("track.create", { { "meta", user }, { "kind", "audio" }, { "name", name } }).result["track"]["id"].get<std::string>();
    };
    const auto vocal = newTrack ("Vocal"), guitar = newTrack ("Guitar");

    const auto pan = [&] (const std::string& id, double value, const json& meta) { return host.execute ("track.setPan", { { "meta", meta }, { "trackId", id }, { "pan", value } }); };
    const auto lock = [&] (const std::string& id, bool locked) { host.execute ("track.setLocked", { { "meta", user }, { "trackId", id }, { "locked", locked } }); };
    const auto history = [&] (const char* command, const json& meta, json params = json::object()) { return host.execute (command, with (std::move (params), meta)); };
    const auto seen = [] (json meta, long long revision) { meta["baseRevision"] = revision; return meta; };
    const auto revision = [&] { return host.state()["revision"].get<long long>(); };
    const auto panOf = [&] (const std::string& id)
    {
        for (const auto& track : host.state()["tracks"])
            if (track["id"] == id)
                return track["pan"].get<double>();

        return 99.0;
    };

    SECTION ("a step of the user's is not theirs to take back, nor to bring forward")
    {
        pan (vocal, 0.5, user);
        const auto before = host.state();
        const auto error = refusal ([&] { history ("history.undo", agent); });
        CHECK (error.code == "LOCKED");
        CHECK (error.data["command"] == "track.setPan");
        CHECK (refusal ([&] { history ("history.undo", mcp); }).code == "LOCKED");
        CHECK (host.state() == before);

        history ("history.undo", user);
        CHECK (refusal ([&] { history ("history.redo", agent); }).code == "LOCKED");
        history ("history.redo", user);
        CHECK (panOf (vocal) == 0.5);

        // The user's lock is a step of the user's too: an agent's undo does not take it off
        lock (vocal, true);
        CHECK (refusal ([&] { history ("history.undo", agent); }).code == "LOCKED");
        CHECK (host.state()["tracks"][0]["locked"] == true);
    }

    SECTION ("their own step they take back and bring forward, if the project is still as they saw it")
    {
        const auto made = pan (vocal, 0.5, agent);

        // It saw the revision before its own step, and something has been done since: its own step, here
        const auto stale = refusal ([&] { history ("history.undo", seen (agent, made.revision - 1)); });
        CHECK (stale.code == "CONFLICT");
        CHECK (stale.data["revision"] == made.revision);
        CHECK (panOf (vocal) == 0.5);

        const auto undone = history ("history.undo", seen (agent, made.revision));
        CHECK (panOf (vocal) == 0.0);
        CHECK (refusal ([&] { history ("history.redo", seen (mcp, made.revision)); }).code == "CONFLICT");
        history ("history.redo", seen (mcp, undone.revision));
        CHECK (panOf (vocal) == 0.5);

        // Without a revision nothing is compared, as for every other command
        history ("history.undo", agent);
        CHECK (panOf (vocal) == 0.0);

        // The user's history is not held to a revision at all: it is as it always was
        pan (guitar, 0.25, user);
        history ("history.undo", seen (user, 1));
        CHECK (panOf (guitar) == 0.0);
    }

    SECTION ("going back to a checkpoint: not over a track that is left as it is, and not over its lock")
    {
        lock (guitar, true);
        const auto checkpoint = host.execute ("history.checkpoint", { { "meta", user }, { "name", "Before Mix" } }).result["checkpoint"]["id"].get<std::string>();
        pan (vocal, 0.5, agent);
        const json back = { { "checkpointId", checkpoint } };

        SECTION ("back to before a stage, past a locked track nothing was done to")
        {
            CHECK (refusal ([&] { history ("history.restore", seen (agent, revision() - 1), back); }).code == "CONFLICT");
            history ("history.restore", seen (agent, revision()), back);
            CHECK (panOf (vocal) == 0.0);
            // Going back is a step of the agent's own, and it can take it back
            history ("history.undo", agent);
            CHECK (panOf (vocal) == 0.5);
        }

        SECTION ("the track was locked since, and going back would change it")
        {
            lock (vocal, true);
            const auto before = host.state();
            const auto error = refusal ([&] { history ("history.restore", agent, back); });
            CHECK (error.code == "LOCKED");
            CHECK (error.data["trackId"] == vocal);
            CHECK (refusal ([&] { history ("history.restore", mcp, back); }).code == "LOCKED");
            CHECK (host.state() == before);

            // The user goes back where the agent may not
            history ("history.restore", user, back);
            CHECK (panOf (vocal) == 0.0);
        }

        SECTION ("the lock was taken off since, and going back would put it on again")
        {
            lock (guitar, false);
            const auto error = refusal ([&] { history ("history.restore", agent, back); });
            CHECK (error.code == "LOCKED");
            CHECK (error.data["trackId"] == guitar);
            CHECK (panOf (vocal) == 0.5);
        }

        SECTION ("a locked track that was made since would be gone")
        {
            const auto made = newTrack ("Keys");
            lock (made, true);
            CHECK (refusal ([&] { history ("history.restore", agent, back); }).data["trackId"] == made);
        }
    }
}

TEST_CASE ("undo takes back the latest step, redo brings it forward, and a new change ends what could be redone")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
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

// What the window's activity list is made of: for each step whether it is in effect, whether it can be brought
// forward again, and what it named or made
TEST_CASE ("the list of the log says of each step whether it is in effect, and what it touched")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
    Scratch scratch;
    auto host = std::make_unique<gk::ProjectHost> (schemas);
    create (*host, scratch.path);                                                             // 1
    const json agent = { { "source", "agent" }, { "runId", "run_0123456789ab" }, { "reason", "Room for the vocal" } };

    const auto track = host->execute ("track.create", { { "meta", user }, { "kind", "audio" }, { "name", "trk_aaaaaaaaaaaa" } }).result["track"]["id"].get<std::string>();   // 2
    const auto bus = host->execute ("track.create", { { "meta", user }, { "kind", "bus" }, { "name", "Bus" } }).result["track"]["id"].get<std::string>();                    // 3
    host->execute ("batch.apply", { { "meta", agent }, { "commands", json::array ({
        { { "command", "track.setVolume" }, { "params", { { "trackId", track }, { "volumeDb", -3.0 } } } },
        { { "command", "track.routeTo" }, { "params", { { "trackId", track }, { "outputTrackId", bus } } } },
        { { "command", "plugin.insert" }, { "params", { { "trackId", bus }, { "type", "eq" } } } } }) } });                                                               // 4
    const auto checkpoint = host->execute ("history.checkpoint", { { "meta", user }, { "name", "Before" } }).result["checkpoint"]["id"].get<std::string>();                 // 5
    host->execute ("track.setPan", { { "meta", user }, { "trackId", track }, { "pan", 0.5 } });                                                                              // 6
    host->execute ("track.setPan", { { "meta", user }, { "trackId", track }, { "pan", -0.5 } });                                                                             // 7

    const auto entries = [&]
    {
        const auto list = host->execute ("history.list", { { "meta", user } }).result;
        CHECK_FALSE (schemas.checkResult ("history.list", list).has_value());
        std::map<long long, json> bySeq;

        for (const auto& entry : list["entries"])
            bySeq[entry["seq"].get<long long>()] = entry;

        return bySeq;
    };
    const auto states = [&]
    {
        std::string all;

        for (const auto& [seq, entry] : entries())
            all += entry["undone"].get<bool>() ? (entry["redoable"].get<bool>() ? "r" : "x") : "-";

        return all;
    };

    // What each named or made, with what it made last. A name that looks like an id is not taken for one.
    auto now = entries();
    CHECK (now[2]["ids"] == json::array ({ track }));
    CHECK (now[3]["ids"] == json::array ({ bus }));
    CHECK (now[4]["ids"].size() == 3);
    CHECK (now[4]["ids"][0] == track);
    CHECK (now[4]["ids"][1] == bus);
    CHECK (now[4]["ids"][2].get<std::string>().rfind ("plg_", 0) == 0);
    CHECK (now[4]["commands"] == json::array ({ "track.setVolume", "track.routeTo", "plugin.insert" }));
    CHECK (now[4]["reason"] == "Room for the vocal");
    CHECK_FALSE (now[6].contains ("commands"));
    CHECK (now[5]["ids"] == json::array ({ checkpoint }));
    // (making the project made the project itself and its master)
    CHECK (now[1]["ids"].size() == 2);
    CHECK (now[1]["ids"][0].get<std::string>().rfind ("prj_", 0) == 0);
    CHECK (states() == "-------");

    // Taken back: undone, and can be brought forward. The undo itself is no step.
    host->execute ("history.undo", { { "meta", user } });   // 8 takes back 7
    host->execute ("history.undo", { { "meta", user } });   // 9 takes back 6
    CHECK (states() == "-----rr--");
    now = entries();
    CHECK (now[8]["step"] == 7);
    CHECK (now[9]["step"] == 6);
    CHECK_FALSE (now[7].contains ("step"));

    host->execute ("history.redo", { { "meta", user } });   // 10 brings 6 forward
    CHECK (states() == "------r---");
    CHECK (entries()[10]["step"] == 6);

    // Something else is done: what was taken back can't come forward any more, and still is not in effect
    host->execute ("track.setMute", { { "meta", user }, { "trackId", track }, { "mute", true } });   // 11
    CHECK (states() == "------x----");
    CHECK (refusal ([&] { host->execute ("history.redo", { { "meta", user } }); }).code == "NOTHING_TO_UNDO");

    // With detail: what was asked for, and the plain values from before. Without: neither.
    CHECK_FALSE (now[6].contains ("params"));
    CHECK_FALSE (now[6].contains ("was"));
    {
        const auto list = host->execute ("history.list", { { "meta", user }, { "detail", true } }).result;
        CHECK_FALSE (schemas.checkResult ("history.list", list).has_value());
        std::map<long long, json> detailed;

        for (const auto& entry : list["entries"])
            detailed[entry["seq"].get<long long>()] = entry;

        CHECK (detailed[6]["params"] == json ({ { "trackId", track }, { "pan", 0.5 } }));
        REQUIRE (detailed[6]["was"].size() == 1);
        CHECK (detailed[6]["was"][0]["path"].get<std::string>().rfind ("/pan") != std::string::npos);
        CHECK (detailed[6]["was"][0]["value"] == 0.0);
        CHECK (detailed[7]["was"][0]["value"] == 0.5);

        // The batch: its commands as they were asked, and of what it changed the values from before. The effect it
        // put in was not there before: a place without a value.
        CHECK (detailed[4]["params"]["commands"].size() == 3);
        CHECK (detailed[4]["params"]["commands"][0]["params"]["volumeDb"] == -3.0);
        bool volume = false, added = false;

        for (const auto& one : detailed[4]["was"])
        {
            const auto path = one["path"].get<std::string>();
            volume = volume || (path.size() > 9 && path.compare (path.size() - 9, 9, "/volumeDb") == 0 && one["value"] == 0.0);
            added = added || (path.find ("/plugins/") != std::string::npos && ! one.contains ("value"));
        }

        CHECK (volume);
        CHECK (added);
    }

    // And after the project was closed and opened it is the same
    host.reset();
    host = std::make_unique<gk::ProjectHost> (schemas);
    host->execute ("project.open", { { "meta", user }, { "folder", text (scratch.path) } });
    CHECK (states() == "------x----");
    CHECK (entries()[4]["ids"][0] == track);
}

TEST_CASE ("what can be undone is still known after the project was closed")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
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
    const gk::Schemas& schemas = gkt::sharedSchemas();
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
    const gk::Schemas& schemas = gkt::sharedSchemas();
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
    const gk::Schemas& schemas = gkt::sharedSchemas();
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
    // The ids of everything of one kind in a project
    std::vector<std::string> ids (const json& state, const char* what)
    {
        std::vector<std::string> all;

        if (std::string (what) == "clips")
        {
            for (const auto& track : state["tracks"])
                for (const auto& clip : track["clips"])
                    all.push_back (clip["id"].get<std::string>());
        }
        else
        {
            for (const auto& item : state[what])
                all.push_back (item["id"].get<std::string>());
        }

        return all;
    }

    // A random command of the ones there are. Many are refused, as they would be in real use: a clip that does not
    // fit its file, the master asked to move. A refusal changes nothing and is part of the test.
    void randomCommand (gk::ProjectHost& host, std::mt19937& random, const fs::path& files)
    {
        const auto pick = random() % 60;
        const auto number = std::to_string (random() % 1000);
        const auto& state = host.state();
        const auto tracks = ids (state, "tracks"), clips = ids (state, "clips"), assets = ids (state, "assets"), parts = ids (state, "parts");
        std::vector<std::string> variants;

        for (const auto& part : state["parts"])
            for (const auto& variant : part["variants"])
                variants.push_back (variant["id"].get<std::string>());

        const auto any = [&] (const std::vector<std::string>& of) { return of.empty() ? std::string ("trk_000000000000") : of[random() % of.size()]; };
        const auto amount = [&] (double from, double to) { return from + (to - from) * static_cast<double> (random() % 10001) / 10000.0; };
        const auto place = [&]() -> json
        {
            switch (random() % 3)
            {
                case 0:   return { { "beats", amount (0, 64) } };
                case 1:   return { { "seconds", amount (0, 40) } };
                default:  return { { "bar", 1 + static_cast<int> (random() % 16) }, { "beat", 1 + static_cast<int> (random() % 3) } };
            }
        };
        const auto run = [&] (const std::string& command, json params) { host.execute (command, with (std::move (params), user)); };

        try
        {
            if (pick >= 56)
            {
                // Automation: of a track's volume or pan, of a send that may or may not be there, of a band of an EQ
                const auto track = any (tracks);
                json target = { { "kind", random() % 2 == 0 ? "volume" : "pan" } };
                double lowest = -1, highest = 1;

                if (target["kind"] == "volume")
                {
                    lowest = -100;
                    highest = 6;
                }

                if (random() % 4 == 0)
                {
                    // Of a send the track has, where it has one: otherwise of one it does not have, which is refused
                    target = { { "kind", "send" }, { "toTrackId", any (tracks) } };

                    for (const auto& one : state["tracks"])
                        if (one["id"] == track && ! one["sends"].empty())
                            target["toTrackId"] = one["sends"][0]["toTrackId"];

                    lowest = -100;
                    highest = 6;
                }
                else if (random() % 3 == 0)
                {
                    for (const auto& one : state["tracks"])
                        if (one["id"] == track && ! one["plugins"].empty())
                        {
                            target = { { "kind", "parameter" }, { "pluginId", one["plugins"][0]["id"] }, { "parameterId", "band" + std::to_string (1 + random() % 8) + ".gainDb" } };
                            lowest = -24;
                            highest = 24;
                        }
                }

                if (pick < 59)
                {
                    json points = json::array();
                    double beat = 0;

                    for (int i = static_cast<int> (1 + random() % 5); i > 0; --i)
                    {
                        beat += random() % 3 == 0 ? 0.0 : amount (0, 8);
                        // Now and then a value that is too high, which is refused
                        points.push_back ({ { "beat", beat }, { "value", amount (lowest, random() % 12 == 0 ? highest * 2 + 1 : highest) } });
                    }

                    run ("automation.setPoints", { { "trackId", track }, { "target", target }, { "points", points } });
                }
                else
                {
                    run ("automation.clear", { { "trackId", track }, { "target", target } });
                }
            }
            else if (pick >= 50)
            {
                std::vector<std::string> plugins;

                for (const auto& track : state["tracks"])
                    for (const auto& plugin : track["plugins"])
                        plugins.push_back (plugin["id"].get<std::string>());

                const auto one = plugins.empty() ? std::string ("plg_000000000000") : plugins[random() % plugins.size()];
                const auto band = "band" + std::to_string (1 + random() % 8);

                // The third-party plugins among them, and one of those
                std::vector<std::string> thirdParty;

                for (const auto& track : state["tracks"])
                    for (const auto& plugin : track["plugins"])
                        if (plugin["type"] == "vst3")
                            thirdParty.push_back (plugin["id"].get<std::string>());

                if ((pick < 52 || plugins.empty()) && random() % 4 == 0)
                    run ("plugin.insert", { { "trackId", any (tracks) }, { "type", "vst3" }, { "plugin", pretendPlugins()["plugins"][random() % 2]["id"] } });
                else if (pick < 52 || plugins.empty())
                    run ("plugin.insert", { { "trackId", any (tracks) }, { "type", "eq" }, { "index", static_cast<int> (random() % 3) },
                                            { "parameters", { { band + ".on", true }, { band + ".gainDb", amount (-12, 12) } } } });
                else if (pick == 55 && random() % 2 == 0)
                {
                    // Settings of a third-party plugin: a file in the project, as the engine would have written it.
                    // Now and then for an effect that keeps none, which is refused.
                    const auto bytes = 1 + random() % 9;
                    const auto name = "plugin-state/made-up-" + std::to_string (bytes) + ".bin";
                    fs::create_directories (host.folder() / "plugin-state");
                    { std::ofstream (host.folder() / name, std::ios::binary) << std::string (bytes, 'x'); }
                    run ("plugin.setState", { { "pluginId", thirdParty.empty() || random() % 8 == 0 ? one : thirdParty[random() % thirdParty.size()] },
                                              { "state", random() % 4 == 0 ? json (nullptr) : json ({ { "file", name }, { "bytes", bytes } }) } });
                }
                else if (pick < 53)  run ("plugin.remove", { { "pluginId", one } });
                else if (pick < 54)
                {
                    // One that has another beside it, where there is such a one: moving a track's only effect changes
                    // nothing, and what changes nothing is not written down
                    auto moved = one;
                    auto to = static_cast<int> (random() % 3);

                    for (const auto& track : state["tracks"])
                        if (track["plugins"].size() > 1 && random() % 2 == 0)
                        {
                            moved = track["plugins"][0]["id"].get<std::string>();
                            to = 1;
                        }

                    run ("plugin.reorder", { { "pluginId", moved }, { "index", to } });
                }
                else if (pick < 55)  run ("plugin.bypass", { { "pluginId", one }, { "bypass", random() % 2 == 0 } });
                else                 run ("plugin.setParameters", { { "pluginId", one }, { "parameters", { { band + ".frequencyHz", amount (20, 20000) }, { band + ".shape", random() % 2 == 0 ? "bell" : "highShelf" },
                                                                                                         { "highPass.on", random() % 2 == 0 }, { "outputGainDb", amount (-30, 24) } } } });
            }
            else if (pick < 3)   brief (host, "brief " + number);
            else if (pick < 5)   run ("project.setTempo", { { "bpm", 60 + static_cast<int> (random() % 120) } });
            else if (pick < 6)   run ("project.setTempo", { { "tempoMap", json::array ({ { { "beat", 0 }, { "bpm", 100 } }, { { "beat", 16 + static_cast<int> (random() % 16) }, { "bpm", 80 + static_cast<int> (random() % 60) } } }) } });
            else if (pick < 7)   run ("project.setKey", { { "key", random() % 2 == 0 ? json (nullptr) : json ({ { "tonic", "G" }, { "mode", random() % 2 == 0 ? "major" : "minor" } }) } });
            else if (pick < 9)
            {
                // A file of a given name always holds the same: running the commands again later finds what the first run found
                const auto drawn = random();
                const auto n = static_cast<int> (drawn % 6);

                // Or, now and then, a sound of the engine's own making: the same recipe gives the same sound, too
                // (Told from the same number, so that what the runs reach does not move with it)
                if ((drawn / 6) % 5 == 0)
                    run ("asset.make", { { "recipe", { { "kind", n % 2 == 0 ? "riser" : "impact" }, { "seconds", 1.5 }, { "bright", 0.5 }, { "toneHz", 0 }, { "seed", n } } } });
                else
                    run ("asset.import", { { "path", text (pretendAudio (files / ("take " + std::to_string (n) + ".wav"), 2.0 + 3.0 * n, 1 + n % 2)) } });
            }
            else if (pick < 12)  run ("track.create", { { "kind", std::vector<std::string> { "audio", "audio", "bus", "return" }[random() % 4] }, { "name", "Track " + number } });
            else if (pick < 13)  run ("track.update", { { "trackId", any (tracks) }, { "name", "Renamed " + number }, { "index", static_cast<int> (random() % 4) } });
            else if (pick < 14)  run ("track.delete", { { "trackId", any (tracks) } });
            else if (pick < 16)  run ("track.setVolume", { { "trackId", any (tracks) }, { "volumeDb", amount (-30, 6) } });
            else if (pick < 17)  run ("track.setPan", { { "trackId", any (tracks) }, { "pan", amount (-1, 1) } });
            else if (pick < 18)  run ("track.setMute", { { "trackId", any (tracks) }, { "mute", random() % 2 == 0 } });
            else if (pick < 19)  run ("track.setSolo", { { "trackId", any (tracks) }, { "solo", random() % 2 == 0 } });
            else if (pick < 20)  run ("track.setLocked", { { "trackId", any (tracks) }, { "locked", random() % 2 == 0 } });
            else if (pick < 21)
            {
                std::vector<std::string> buses;

                for (const auto& track : state["tracks"])
                    if (track["kind"] == "bus")
                        buses.push_back (track["id"].get<std::string>());

                run ("track.routeTo", { { "trackId", any (tracks) }, { "outputTrackId", random() % 4 == 0 ? json (nullptr) : json (any (random() % 4 == 0 ? tracks : buses)) } });
            }
            else if (pick < 22)
            {
                // Mostly to a return, so that some sends go through
                std::vector<std::string> returns;

                for (const auto& track : host.state()["tracks"])
                    if (track["kind"] == "return")
                        returns.push_back (track["id"].get<std::string>());

                run ("track.setSend", { { "trackId", any (tracks) }, { "toTrackId", any (random() % 4 == 0 ? tracks : returns) }, { "levelDb", random() % 4 == 0 ? json (nullptr) : json (amount (-40, 0)) } });
            }
            else if (pick < 27)  run ("clip.add", { { "trackId", any (tracks) }, { "assetId", any (assets) }, { "at", place() }, { "offsetSeconds", amount (0, 3) } });
            else if (pick < 29)  run ("clip.move", { { "clipId", any (clips) }, { "at", place() }, { "trackId", any (tracks) } });
            else if (pick < 31)  run ("clip.trim", { { "clipId", any (clips) }, { random() % 2 == 0 ? "start" : "end", place() } });
            else if (pick < 33)
            {
                // Mostly a place just inside the clip, so that some cuts go through
                const auto id = any (clips);
                json at = place();

                if (! clips.empty() && random() % 4 != 0)
                    at = { { "beats", host.execute ("clip.find", { { "meta", user }, { "clipId", id } }).result["clip"]["startBeats"].get<double>() + amount (0.1, 2.0) } };

                run ("clip.split", { { "clipId", id }, { "at", at } });
            }
            else if (pick < 34)  run ("clip.delete", { { "clipId", any (clips) } });
            else if (pick < 35)
            {
                // The level, or with the lowest of them the clip turned round: one draw for both
                const auto clip = any (clips);
                const auto gain = amount (-20, 6);

                if (gain < -16)
                    run ("clip.setReversed", { { "clipId", clip }, { "reversed", gain < -17 } });
                else
                    run ("clip.setGain", { { "clipId", clip }, { "gainDb", gain } });
            }
            else if (pick < 36)
            {
                if (random() % 3 == 0)
                    run ("clip.setStretch", { { "clipId", any (clips) }, { "stretch", random() % 4 == 0 ? json (nullptr)
                                                  : random() % 2 == 0 ? json ({ { "timeRatio", amount (0.5, 2.0) }, { "pitchSemitones", amount (-3, 3) } })
                                                                      : json ({ { "markers", json::array ({ { { "seconds", 0 }, { "beats", 0 } }, { { "seconds", amount (0.4, 0.6) }, { "beats", 1 } },
                                                                                                             { { "seconds", amount (0.9, 1.3) }, { "beats", 2 } } }) } }) } });
                else
                    run ("clip.setFades", { { "clipId", any (clips) }, { "fadeInSeconds", amount (0, 1) }, { "fadeOutSeconds", amount (0, 1) } });
            }
            else if (pick < 37)  run ("batch.apply", { { "commands", json::array ({ { { "command", "track.create" }, { "params", { { "kind", "audio" }, { "name", "Batch " + number } } } },
                                                                                     { { "command", "project.setBrief" }, { "params", { { "brief", "batch " + number } } } },
                                                                                     { { "command", "track.setVolume" }, { "params", { { "trackId", any (tracks) }, { "volumeDb", amount (-12, 0) } } } } }) } });
            else if (pick < 38)
            {
                run ("history.undo", json::object());

                if (random() % 3 == 0)
                    run ("history.redo", json::object());
            }
            else if (pick < 39)  run ("history.redo", json::object());
            else if (pick == 48)
            {
                // (One number says which of the three, and one more what with, whichever it is: the commands after
                // this one are then the same ones for a seed as they would be without the choice)
                const auto which = random() % 3;
                const auto with = random();

                if (which == 1 && with % 2 == 0 && ! host.state()["sections"].empty() && ! host.state()["parts"].empty())
                {
                    // Which variant of a part plays in a section: one of its own, or none
                    const auto& part = host.state()["parts"][with / 2 % host.state()["parts"].size()];
                    const auto& variants = part["variants"];
                    run ("section.choose", { { "sectionId", host.state()["sections"][with / 16 % host.state()["sections"].size()]["id"] }, { "partId", part["id"] },
                                             { "variantId", variants.empty() || with / 64 % 4 == 0 ? json (nullptr) : variants[with / 256 % variants.size()]["id"] } });
                }
                else if (which != 0 || host.state()["sections"].empty())
                    run ("section.create", { { "name", "Section " + number }, { "startBar", 1 + static_cast<int> (with % 40) * 4 }, { "lengthBars", 4 } });
                else
                    run ("section.delete", { { "sectionId", host.state()["sections"][with % host.state()["sections"].size()]["id"] } });
            }
            else if (pick == 49)
                run ("project.setImportReport", { { "report", random() % 3 == 0 ? json (nullptr)
                                                      : json ({ { "carriedOver", json::array ({ { { "kind", "track" }, { "name", "Track " + number }, { "note", "" } } }) },
                                                                { "changed", json::array() }, { "leftOut", json::array() } }) } });
            else if (pick < 41)  run ("part.create", { { "name", "Part " + number }, { "role", random() % 2 == 0 ? "unknown" : "drums" } });
            else if (pick < 42)  run ("part.update", { { "partId", any (parts) }, { "name", "Part renamed " + number } });
            else if (pick < 43)  run ("part.delete", { { "partId", any (parts) } });
            else if (pick < 45)  run ("part.assignVariant", { { "partId", any (parts) }, { "assetId", any (assets) }, { "offsetSeconds", amount (0, 2) } });
            else if (pick < 46)  run ("part.removeVariant", { { "variantId", any (variants) } });
            else if (pick < 47)
            {
                // Mostly one variant from each of two parts, so that some sets come about
                json some = json::array();

                for (const auto& part : state["parts"])
                    if (! part["variants"].empty() && some.size() < 2 + random() % 2)
                        some.push_back (part["variants"][random() % part["variants"].size()]["id"]);

                if (some.empty() || random() % 5 == 0)
                    some = json::array ({ any (variants) });

                run ("part.linkVariantSet", { { "variantIds", some }, { "variantSetId", random() % 3 == 0 ? json (nullptr) : json ("set_00000000000" + std::to_string (random() % 3)) } });
            }
            else if (random() % 2 == 0 || state["checkpoints"].empty())
                run ("history.checkpoint", { { "name", "checkpoint " + number } });
            else
                run ("history.restore", { { "checkpointId", any (ids (state, "checkpoints")) } });
        }
        catch (const gk::CommandError& error)
        {
            INFO (error.code << ": " << error.message);
            // UNSUPPORTED: a parameter or a lane of a third-party plugin
            REQUIRE ((error.code == "NOTHING_TO_UNDO" || error.code == "INVALID" || error.code == "NOT_FOUND" || error.code == "UNSUPPORTED"));
        }
    }
}

TEST_CASE ("replaying a command log recreates the same state")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();

    // How often each command went through, over all the runs together
    std::map<std::string, int> ran;

    for (const unsigned seed : { 1u, 2u, 3u, 4u, 5u })
    {
        CAPTURE (seed);
        std::mt19937 random (seed);
        Scratch scratch, other, third, files;
        gk::ProjectHost host (schemas, withProbe ({ .snapshotEvery = 7 }));
        create (host, scratch.path);

        for (int i = 0; i < 600; ++i)
            randomCommand (host, random, files.path);

        host.save();
        const auto log = gk::ProjectHost::readLog (scratch.path);
        REQUIRE (log.size() > 250);

        for (const auto& line : log)
            ++ran[line["command"].get<std::string>()];

        // The runs were worth their name: every kind of command went through at least once in one of them, and there
        // is something to hear. Asked of the five together: which commands one seed reaches changes with every
        // command that is added.
        if (seed == 5u)
        {
            for (const auto& name : schemas.commands())
                if (schemas.changesProject (name))
                {
                    INFO (name);
                    CHECK (ran[name] > 0);
                }
        }

        CHECK (ids (host.state(), "tracks").size() > 3);

        // 1. The commands are run again, one by one, in a new engine that is handed the ids the first one made up
        std::vector<std::string> made;

        for (const auto& line : log)
            for (const auto& id : line.value ("made", std::vector<std::string>()))
                made.push_back (id);

        std::size_t next = 0;
        auto options = withProbe();
        options.makeId = [&] (const std::string&) { REQUIRE (next < made.size()); return made[next++]; };
        gk::ProjectHost replayed (schemas, options);

        for (const auto& line : log)
        {
            auto params = line["params"];

            if (line["command"] == "project.create")
                params["folder"] = text (other.path);

            try
            {
                replayed.execute (line["command"].get<std::string>(), params);

                // The settings of third-party plugins are files of the project, as its audio is: they come along
                if (line["command"] == "project.create" && fs::is_directory (scratch.path / "plugin-state"))
                    fs::copy (scratch.path / "plugin-state", other.path / "plugin-state", fs::copy_options::recursive);
            }
            catch (const gk::CommandError& error)
            {
                FAIL ("line " << line["seq"] << ", " << line["command"] << ", was refused when run again: " << error.code << ": " << error.message);
            }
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
    const gk::Schemas& schemas = gkt::sharedSchemas();

    for (const unsigned seed : { 11u, 12u, 13u })
    {
        CAPTURE (seed);
        std::mt19937 random (seed);
        Scratch scratch, files;
        gk::ProjectHost host (schemas, withProbe());
        create (host, scratch.path);
        const auto start = body (host.state());

        for (int i = 0; i < 400; ++i)
            randomCommand (host, random, files.path);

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
    const gk::Schemas& schemas = gkt::sharedSchemas();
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

TEST_CASE ("a project that can't be opened, or made, leaves the one that is open as it is")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
    Scratch first, second;
    {
        gk::ProjectHost maker (schemas);
        create (maker, second.path);
    }

    gk::ProjectHost host (schemas);
    create (host, first.path);
    brief (host, "The one that is open.");
    const auto before = host.state();

    // The other project's file is damaged: it names a file outside its own folder
    {
        std::ifstream in (second.path / "project.json", std::ios::binary);
        auto project = json::parse (in);
        in.close();
        project["assets"] = json::array ({ { { "id", "ast_000000000001" }, { "file", "audio/../../../elsewhere.wav" }, { "name", "elsewhere" }, { "sampleRate", 48000 }, { "channels", 2 },
                                               { "lengthSeconds", 1.0 }, { "bytes", 10 },
                                               { "made", { { "kind", "impact" }, { "seconds", 1.0 }, { "bright", 0.5 }, { "toneHz", 0 }, { "seed", 1 } } } } });
        std::ofstream (second.path / "project.json", std::ios::binary | std::ios::trunc) << project.dump();
    }

    const auto outside = second.path.parent_path().parent_path() / "elsewhere.wav";
    const auto error = refusal ([&] { host.execute ("project.open", { { "meta", user }, { "folder", text (second.path) } }); });
    CHECK (error.code == "IO");
    CHECK (error.message.find ("outside its folder") != std::string::npos);
    // Nothing was written there, and the project that was open is open, and takes changes
    CHECK_FALSE (fs::exists (outside));
    REQUIRE (host.isOpen());
    CHECK (host.state() == before);
    CHECK_NOTHROW (brief (host, "Still here."));

    // The same for a project that can't be made: where something already is
    CHECK (refusal ([&] { create (host, second.path); }).code == "EXISTS");
    REQUIRE (host.isOpen());
    CHECK (host.state()["brief"] == "Still here.");
}

TEST_CASE ("a log that names a step to take back that is not there is read, and takes nothing back to it")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
    Scratch scratch;
    {
        gk::ProjectHost host (schemas, { .snapshotEvery = 1000 });
        create (host, scratch.path);
        brief (host, "one");
        brief (host, "two");
        host.execute ("history.undo", { { "meta", user } });
    }

    // The undo's line is damaged: it says it takes back step 999999
    {
        std::ifstream in (scratch.path / "commands.jsonl", std::ios::binary);
        std::string log ((std::istreambuf_iterator<char> (in)), std::istreambuf_iterator<char>());
        in.close();
        const auto at = log.rfind ("\"undoes\":3");
        REQUIRE (at != std::string::npos);
        log.replace (at, 10, "\"undoes\":999999");
        std::ofstream (scratch.path / "commands.jsonl", std::ios::binary | std::ios::trunc) << log;
        fs::remove (scratch.path / "project.json");
    }

    gk::ProjectHost host (schemas);
    CHECK_NOTHROW (host.execute ("project.open", { { "meta", user }, { "folder", text (scratch.path) } }));
    CHECK (host.state()["brief"] == "one");
    // Nothing is brought forward from a step that is not there, and what there is to take back is taken back
    CHECK (refusal ([&] { host.execute ("history.redo", { { "meta", user } }); }).code == "NOTHING_TO_UNDO");
    CHECK_NOTHROW (host.execute ("history.undo", { { "meta", user } }));
}

TEST_CASE ("a command based on a revision from before the project was opened is refused: what changed then is not known")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
    Scratch scratch;
    {
        gk::ProjectHost host (schemas);
        create (host, scratch.path);
        brief (host, "first");                                                    // revision 2
        host.execute ("project.setTempo", { { "meta", user }, { "bpm", 100 } });  // revision 3
    }

    gk::ProjectHost host (schemas);
    host.execute ("project.open", { { "meta", user }, { "folder", text (scratch.path) } });
    const auto conflict = refusal ([&] { brief (host, "mine", { { "source", "agent" }, { "baseRevision", 1 } }); });
    CHECK (conflict.code == "CONFLICT");
    CHECK (conflict.data["current"] == "first");
    CHECK (host.state()["brief"] == "first");
    // On the revision it was opened at, it goes through
    CHECK_NOTHROW (brief (host, "mine", { { "source", "agent" }, { "baseRevision", 3 } }));
}

TEST_CASE ("warp markers far beyond any song are refused, whatever they add up to")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
    CHECK (schemas.checkParams ("clip.setStretch", { { "meta", user }, { "clipId", "clp_000000000001" },
                                                       { "stretch", { { "markers", json::array ({ { { "seconds", 0 }, { "beats", -1e308 } }, { { "seconds", 1 }, { "beats", 1e308 } } }) } } } }).has_value());
    CHECK_FALSE (schemas.checkParams ("clip.setStretch", { { "meta", user }, { "clipId", "clp_000000000001" },
                                                             { "stretch", { { "markers", json::array ({ { { "seconds", 0 }, { "beats", 0 } }, { { "seconds", 1 }, { "beats", 2 } } }) } } } }).has_value());
}
