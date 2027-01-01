// A/B: two states of the project, switched while they play. With the clock for an output, so that what is played
// can be looked at sample by sample.
#include "host.h"
#include "loudness.h"
#include "project.h"
#include "project_fixture.h"
#include "rpc.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <iostream>
#include <string>
#include <vector>

using namespace gkt;
using Catch::Approx;

namespace
{
    const fs::path scanner = GK_ENGINE_PROGRAM;
    constexpr double rate = 48000.0;

    gk::AudioData tone (double hz, double seconds, double level)
    {
        gk::AudioData audio;
        audio.sampleRate = rate;
        audio.channels = 2;

        for (long long f = 0; f < static_cast<long long> (seconds * rate); ++f)
            for (int side = 0; side < 2; ++side)
                audio.samples.push_back (static_cast<float> (level * std::sin (2.0 * 3.14159265358979323846 * hz * static_cast<double> (f) / rate)));

        return audio;
    }

    // The engine's commands, as a client sends them
    struct Link
    {
        Link() : host (gk::Device::clock), rpc (host, scanner)
        {
            rpc.onEvent ([this] (std::string event) { events.push_back (json::parse (event)); });
        }

        json call (const std::string& method, json params = json::object(), const json& meta = user)
        {
            params["meta"] = meta;
            return json::parse (rpc.handle (json { { "jsonrpc", "2.0" }, { "id", ++asked }, { "method", method }, { "params", std::move (params) } }.dump()));
        }

        json ok (const std::string& method, json params = json::object(), const json& meta = user)
        {
            const auto answer = call (method, std::move (params), meta);
            INFO (method << ": " << answer.dump());
            REQUIRE (answer.contains ("result"));

            // Every answer has the shape the protocol gives it
            const auto problem = sharedSchemas().checkResult (method, answer["result"]);
            INFO ((problem ? problem->at + ": " + problem->message : std::string()));
            CHECK_FALSE (problem.has_value());
            return answer["result"];
        }

        // And so has everything that was told
        void checkEvents() const
        {
            for (const auto& event : events)
            {
                const auto problem = sharedSchemas().checkEvent (event["method"].get<std::string>(), event["params"]);
                INFO (event.dump() << (problem ? " " + problem->at + ": " + problem->message : std::string()));
                CHECK_FALSE (problem.has_value());
            }
        }

        json refused (const std::string& method, json params = json::object(), const json& meta = user)
        {
            const auto answer = call (method, std::move (params), meta);
            INFO (method << ": " << answer.dump());
            REQUIRE (answer.contains ("error"));
            auto data = answer["error"]["data"];
            data["message"] = answer["error"]["message"];
            return data;
        }

        json waitFor (const std::string& jobId)
        {
            json job;
            const auto until = std::chrono::steady_clock::now() + std::chrono::seconds (60);

            do
            {
                host.pump (20);
                job = ok ("job.status", { { "jobId", jobId } })["job"];
            }
            while (job["stage"] == "running" && std::chrono::steady_clock::now() < until);

            host.pump (20);
            return job;
        }

        json comparing() { return ok ("transport.get")["comparing"]; }

        // How loud what was played over the last second was. Of the left side alone, which the clock keeps
        double playedLufs()
        {
            const auto played = host.playedLately (1.0);
            const auto loudness = gk::integratedLoudness (played.data(), static_cast<long long> (played.size()), 1, rate);
            REQUIRE (loudness.has_value());
            return *loudness;
        }

        // How much of a tone of this pitch there was in the last of what was played: its level, as a sine's top
        double partAt (double hz, double seconds = 0.5)
        {
            const auto played = host.playedLately (seconds);
            double re = 0, im = 0;

            for (std::size_t i = 0; i < played.size(); ++i)
            {
                const auto angle = 2.0 * 3.14159265358979323846 * hz * static_cast<double> (i) / rate;
                re += played[i] * std::cos (angle);
                im += played[i] * std::sin (angle);
            }

            return played.empty() ? 0.0 : 2.0 * std::sqrt (re * re + im * im) / static_cast<double> (played.size());
        }

        Scratch scratch;
        gk::Host host;
        gk::Rpc rpc;
        std::vector<json> events;
        int asked = 0;
    };

    // A song with three checkpoints. "Empty": a track and nothing on it. "Quiet": a low tone, 12 dB down. "Loud": the
    // same tone at its full level under an equaliser, and beside it a second track with a higher tone: another
    // shape of song altogether, which could not be shown in place of the first without building it anew
    struct Song : Link
    {
        Song()
        {
            ok ("project.create", { { "folder", text (scratch.path / "song") }, { "name", "Song" } });
            REQUIRE (host.writeWav (scratch.path / "low.wav", tone (440.0, 12.0, 0.25)).ok);
            REQUIRE (host.writeWav (scratch.path / "high.wav", tone (660.0, 12.0, 0.125)).ok);
            const auto low = ok ("asset.import", { { "path", text (scratch.path / "low.wav") } })["asset"]["id"];
            const auto high = ok ("asset.import", { { "path", text (scratch.path / "high.wav") } })["asset"]["id"];
            first = ok ("track.create", { { "kind", "audio" }, { "name", "Low" } })["track"]["id"].get<std::string>();
            empty = ok ("history.checkpoint", { { "name", "Empty" } })["checkpoint"]["id"].get<std::string>();
            ok ("clip.add", { { "trackId", first }, { "assetId", low }, { "at", { { "beats", 0 } } } });
            ok ("track.setVolume", { { "trackId", first }, { "volumeDb", -12 } });
            quiet = ok ("history.checkpoint", { { "name", "Quiet" } })["checkpoint"]["id"].get<std::string>();
            ok ("track.setVolume", { { "trackId", first }, { "volumeDb", 0 } });
            ok ("plugin.insert", { { "trackId", first }, { "type", "eq" } });
            const auto second = ok ("track.create", { { "kind", "audio" }, { "name", "High" } })["track"]["id"];
            ok ("clip.add", { { "trackId", second }, { "assetId", high }, { "at", { { "beats", 0 } } } });
            loud = ok ("history.checkpoint", { { "name", "Loud" } })["checkpoint"]["id"].get<std::string>();
        }

        std::string first, empty, quiet, loud;
    };
}

TEST_CASE ("what the engine holds by itself: play and export are the user's, a fault is answered, and no message takes the engine with it")
{
    Song song;

    SECTION ("the agent and MCP neither play the song nor export it")
    {
        const auto out = song.scratch.path / "mix.wav";

        for (const json& meta : { agent, json { { "source", "mcp" } } })
        {
            const auto play = song.refused ("transport.play", {}, meta);
            CHECK (play["code"] == "UNSUPPORTED");
            CHECK (play["at"] == "/meta/source");
            const auto written = song.refused ("render.export", { { "path", text (out) } }, meta);
            CHECK (written["code"] == "UNSUPPORTED");
            CHECK (written["at"] == "/meta/source");
        }

        song.host.pump (100);
        CHECK (song.ok ("transport.get")["playing"] == false);
        CHECK_FALSE (fs::exists (out));

        // What they do instead is theirs as before, and the user plays and exports
        CHECK (song.waitFor (song.ok ("analyze.mix", { { "to", { { "seconds", 2 } } } }, agent)["job"]["id"].get<std::string>())["stage"] == "done");
        CHECK (song.ok ("transport.play")["playing"] == true);
        song.ok ("transport.stop");
        CHECK (song.waitFor (song.ok ("render.export", { { "path", text (out) }, { "to", { { "seconds", 1 } } } })["job"]["id"].get<std::string>())["stage"] == "done");
        CHECK (fs::exists (out));
    }

    SECTION ("a path with letters the system's own alphabet may lack is answered like any other")
    {
        // (the last word is five Cyrillic letters, in UTF-8)
        const auto odd = song.refused ("render.export", { { "path", text (song.scratch.path / "mix") + ".\xd1\x84\xd0\xb8\xd0\xbd\xd0\xb0\xd0\xbb" } });
        CHECK (odd["code"] == "INVALID");
        CHECK (odd["at"] == "/path");
        CHECK (song.ok ("transport.get")["playing"] == false);   // and the engine is still there
    }

    SECTION ("a message nested hundreds of thousands deep, and a text of a million letters, are refused")
    {
        const auto deep = R"({"jsonrpc":"2.0","id":1,"method":"project.getState","params":)" + std::string (200000, '[') + std::string (200000, ']') + "}";
        const auto answer = json::parse (song.rpc.handle (deep));
        CHECK (answer["error"]["code"] == -32600);
        CHECK (json::parse (song.rpc.handle (R"({"jsonrpc":"2.0","id":2,"method":"project.getState","params":{"meta":{"source":"user"},"x":)" + std::string (65, '{')))["error"]["code"] == -32600);

        // Brackets inside a text are text, and 64 deep is still taken for what it is: a command that does not fit
        song.ok ("project.setBrief", { { "brief", std::string (500, '[') + "\\\"[[" } });
        json nested = 1;

        for (int i = 0; i < 62; ++i)
            nested = json::array ({ nested });

        CHECK (song.refused ("project.setBrief", { { "brief", nested } })["code"] == "INVALID");

        // A text that a pattern would be matched against, far longer than any text a command takes
        const auto lane = song.refused ("automation.clear", { { "trackId", song.first }, { "target", { { "kind", "parameter" }, { "pluginId", "plg_aaaaaaaaaaaa" }, { "parameterId", std::string (900000, 'a') } } } });
        CHECK (lane["code"] == "INVALID");
        CHECK (lane["at"] == "/target/parameterId");
        CHECK (song.refused ("project.setBrief", { { "brief", std::string (70000, 'a') } })["code"] == "INVALID");
    }

    SECTION ("a job that is still running stays on the list, however many come after it")
    {
        const auto asset = song.rpc.projectHost().state()["assets"][0]["id"];
        CHECK (song.waitFor (song.ok ("asset.analyze", { { "assetId", asset } })["job"]["id"].get<std::string>())["stage"] == "done");

        // A scan, which is told of only when the engine's own thread gets to it: until then it runs
        fs::create_directories (song.scratch.path / "no plugins");
        const auto scan = song.ok ("plugin.scan", { { "folders", { text (song.scratch.path / "no plugins") } } })["job"]["id"].get<std::string>();

        // Twenty-five jobs that are over as they are asked for: the sound was measured before
        for (int i = 0; i < 25; ++i)
            CHECK (song.ok ("asset.analyze", { { "assetId", asset } })["job"]["stage"] == "done");

        CHECK (song.ok ("job.status", { { "jobId", scan } })["job"]["kind"] == "scan");
        CHECK (song.waitFor (scan)["stage"] == "done");

        // And its end was told
        CHECK (std::any_of (song.events.begin(), song.events.end(), [&] (const json& event)
        {
            return event["method"] == "job.progress" && event["params"]["job"]["id"] == scan && event["params"]["job"]["stage"] == "done";
        }));
        song.checkEvents();
    }
}

TEST_CASE ("the engine ends while an export runs: the render is ended first, nothing is called afterwards, and no file is left")
{
    Scratch outside;
    const auto out = outside.path / "mix.wav";

    {
        // What holds the commands goes before the host does, as in the program. The host then ends what it was
        // doing, and whoever asked for it is no longer there to be told.
        Song song;
        CHECK (song.ok ("render.export", { { "path", text (out) } })["job"]["stage"] == "running");
    }

    CHECK (fs::is_empty (outside.path));
}

TEST_CASE ("A/B: two checkpoints are switched while they play, without a gap or a click, and equally loud")
{
    Song song;
    song.ok ("transport.play");
    song.host.pump (300);

    const auto started = song.ok ("transport.compare", { { "a", song.quiet }, { "b", song.loud } });
    const auto jobId = started["job"]["id"].get<std::string>();
    CHECK (started["job"]["kind"] == "compare");
    CHECK (started["job"]["stage"] == "running");
    CHECK (started["transport"]["comparing"]["ready"] == false);
    CHECK (started["transport"]["comparing"]["jobId"] == jobId);
    CHECK (started["transport"]["comparing"]["a"]["checkpoint"]["name"] == "Quiet");
    CHECK (started["transport"]["comparing"]["b"]["checkpoint"]["name"] == "Loud");
    CHECK (started["transport"]["comparing"]["a"]["loudnessLufs"].is_null());
    CHECK (started["transport"]["playing"] == true);

    // While the two sides are rendered there is nothing to switch, and no other render
    CHECK (song.refused ("transport.hear", { { "side", "b" } })["code"] == "BUSY");
    CHECK (song.refused ("render.export")["code"] == "BUSY");
    CHECK (song.refused ("render.export")["jobId"] == jobId);

    const auto job = song.waitFor (jobId);
    CHECK (job["stage"] == "done");
    CHECK (job["progress"] == 1.0);
    CHECK (job["warnings"].empty());

    auto now = song.ok ("transport.get");
    INFO (now.dump());
    REQUIRE (now["comparing"]["ready"] == true);
    CHECK (now["comparing"]["jobId"].is_null());
    CHECK (now["comparing"]["hearing"] == "a");
    CHECK (now["comparing"]["matched"] == true);
    CHECK (now["comparing"]["over"].is_null());
    CHECK (now["playing"] == true);
    CHECK (now["lengthSeconds"] == Approx (12.0).margin (0.01));

    // Loud is the low tone 12 dB up, and with it a second tone 6 dB under that: 13 dB more power. The quieter side
    // stays as it is and the louder one comes down to it
    const auto a = now["comparing"]["a"]["loudnessLufs"].get<double>(), b = now["comparing"]["b"]["loudnessLufs"].get<double>();
    CHECK (b - a == Approx (13.0).margin (0.5));
    CHECK (now["comparing"]["a"]["gainDb"] == 0.0);
    CHECK (now["comparing"]["b"]["gainDb"].get<double>() == Approx (a - b).margin (0.001));

    // What is played: each side for a second and a half, and the last second of each measured. One side of the two
    // that the render has is 3 dB less than both
    song.host.pump (1500);
    const auto playedA = song.playedLufs();

    // Side a is the low tone alone. The higher tone is in side b only, turned down with all of it
    const auto db = [] (double d) { return std::pow (10.0, d / 20.0); };
    const auto highInB = 0.125 * db (a - b);
    CHECK (song.partAt (660.0) < 0.02 * highInB);
    CHECK (song.partAt (440.0) == Approx (0.25 * db (-12)).epsilon (0.02));

    // The switch is heard within a tenth of a second: all of the higher tone is there in the 40 ms after that
    CHECK (song.ok ("transport.hear", { { "side", "b" } })["comparing"]["hearing"] == "b");
    song.host.pump (140);
    CHECK (song.partAt (660.0, 0.04) == Approx (highInB).epsilon (0.1));
    song.host.pump (1360);
    const auto playedB = song.playedLufs();
    CHECK (song.partAt (660.0) == Approx (highInB).epsilon (0.02));
    CHECK (song.partAt (440.0) == Approx (0.25 * db (a - b)).epsilon (0.02));
    std::cout << "A/B: side a was rendered at " << a << " LUFS and side b at " << b << ". As played, a was at " << playedA << " and b at " << playedB << " (one channel)" << std::endl;
    CHECK (playedA == Approx (a - 3.01).margin (0.3));
    CHECK (playedB == Approx (playedA).margin (0.2));

    // Twenty switches while it plays. No click: the biggest step from one sample to the next stays what the two
    // tones make by themselves. Switched at once it could be the whole distance between the two, many times that
    const auto slope = [] (double level, double hz) { return level * 2.0 * 3.14159265358979323846 * hz / rate; };
    const auto ofA = slope (0.25 * db (-12), 440.0), ofB = (slope (0.25, 440.0) + slope (0.125, 660.0)) * db (a - b);
    const auto placeBefore = song.ok ("transport.get")["seconds"].get<double>();
    const auto clockBefore = std::chrono::steady_clock::now();
    song.host.playedStep();

    for (int i = 0; i < 20; ++i)
    {
        song.ok ("transport.hear", { { "side", i % 2 == 0 ? "a" : "b" } });
        song.host.pump (i % 3 == 0 ? 130 : 151);
    }

    const auto step = song.host.playedStep();
    const auto passed = std::chrono::duration<double> (std::chrono::steady_clock::now() - clockBefore).count();
    now = song.ok ("transport.get");
    std::cout << "A/B: over twenty switches the biggest step between two samples was " << step << "; the two sides by themselves make " << ofA << " and " << ofB
              << ", and the levels at their loudest are " << 0.25 * db (-12) << " and " << 0.375 * db (a - b) << std::endl;
    CHECK (step < 1.25 * (ofA + ofB));
    CHECK (step > 0);

    // No gap: it played on through all of them, as far as the clock went, and there was sound all the way. Looked
    // at in pieces of 10 ms, none is under half of the quieter stretch around it
    CHECK (now["playing"] == true);
    CHECK (now["seconds"].get<double>() - placeBefore == Approx (passed).margin (0.15));
    {
        const auto played = song.host.playedLately (2.9);
        double quietest = 1.0e9, loudest = 0;

        for (std::size_t from = 0; from + 480 <= played.size(); from += 480)
        {
            double sum = 0;

            for (std::size_t i = from; i < from + 480; ++i)
                sum += played[i] * played[i];

            const auto rms = std::sqrt (sum / 480.0);
            quietest = std::min (quietest, rms);
            loudest = std::max (loudest, rms);
        }

        std::cout << "A/B: in pieces of 10 ms over those switches, the quietest was at " << quietest << " and the loudest at " << loudest << std::endl;
        CHECK (quietest > 0.5 * loudest);
    }

    // Every switch was told, and none of them built the song anew: that would have been a gap
    int told = 0;

    for (const auto& event : song.events)
        told += event["method"] == "transport.changed" && event["params"]["transport"]["comparing"].is_object() ? 1 : 0;

    CHECK (told >= 22);
    song.checkEvents();

    SECTION ("with a loop, the loudness is that of the loop")
    {
        now = song.ok ("transport.setLoop", { { "loop", { { "from", { { "seconds", 1 } } }, { "to", { { "seconds", 3 } } } } } });
        CHECK (now["comparing"]["over"]["fromSeconds"] == 1.0);
        CHECK (now["comparing"]["over"]["toSeconds"] == 3.0);
        CHECK (now["comparing"]["a"]["loudnessLufs"].get<double>() == Approx (a).margin (0.1));
        CHECK (now["comparing"]["b"]["gainDb"].get<double>() == Approx (a - b).margin (0.1));
        CHECK (song.ok ("transport.setLoop", { { "loop", nullptr } })["comparing"]["over"].is_null());
    }

    SECTION ("ended by hand, the project plays again")
    {
        now = song.ok ("transport.hear", { { "side", "project" } });
        CHECK (now["comparing"].is_null());
        CHECK (now["playing"] == true);
        song.host.pump (600);

        // Loud is what the project is: both tones at their own levels
        CHECK (song.host.playedPeak() > 0.3);
        CHECK (song.refused ("transport.hear", { { "side", "a" } })["code"] == "INVALID");
        CHECK (song.ok ("transport.hear", { { "side", "project" } })["comparing"].is_null());   // nothing to end: fine
    }

    SECTION ("a change to the project ends it")
    {
        song.events.clear();
        song.ok ("track.setVolume", { { "trackId", song.first }, { "volumeDb", -3 } });
        song.host.pump (200);
        now = song.ok ("transport.get");
        CHECK (now["comparing"].is_null());
        CHECK (now["playing"] == true);
        bool told = false;

        for (const auto& event : song.events)
            told = told || (event["method"] == "transport.changed" && event["params"]["transport"]["comparing"].is_null());

        CHECK (told);
    }

    SECTION ("another comparison takes its place: a checkpoint against the project as it is now")
    {
        song.ok ("track.setVolume", { { "trackId", song.first }, { "volumeDb", -6 } });
        const auto next = song.ok ("transport.compare", { { "a", nullptr }, { "b", song.quiet } });
        CHECK (next["transport"]["comparing"]["a"]["checkpoint"].is_null());
        CHECK (song.waitFor (next["job"]["id"].get<std::string>())["stage"] == "done");
        now = song.ok ("transport.get");
        REQUIRE (now["comparing"]["ready"] == true);
        CHECK (now["comparing"]["a"]["loudnessLufs"].get<double>() > now["comparing"]["b"]["loudnessLufs"].get<double>() + 3.0);
        CHECK (now["comparing"]["a"]["gainDb"].get<double>() < -3.0);
        CHECK (now["comparing"]["b"]["gainDb"] == 0.0);

        // The renders of the comparison before are gone, and these two are there
        int files = 0;

        for (const auto& entry : fs::directory_iterator (song.scratch.path / "song" / "cache" / "compare"))
            files += entry.is_regular_file() ? 1 : 0;

        CHECK (files == 2);
    }
}

TEST_CASE ("A/B: what can't be compared is refused, and a comparison that is being rendered can be cancelled")
{
    Song song;

    CHECK (song.refused ("transport.compare", { { "a", song.quiet }, { "b", song.quiet } })["code"] == "INVALID");
    CHECK (song.refused ("transport.compare", { { "a", nullptr }, { "b", nullptr } })["at"] == "/b");

    const auto unknown = song.refused ("transport.compare", { { "a", song.quiet }, { "b", "chk_000000000000" } });
    CHECK (unknown["code"] == "NOT_FOUND");
    CHECK (unknown["at"] == "/b");
    CHECK (unknown["options"].size() == 3);

    const auto nothing = song.refused ("transport.compare", { { "a", song.empty }, { "b", song.loud } });
    CHECK (nothing["code"] == "INVALID");
    CHECK (nothing["at"] == "/a");

    CHECK (song.refused ("transport.hear", { { "side", "a" } })["code"] == "INVALID");
    CHECK (song.comparing().is_null());

    // Cancelled before it is done: no comparison, the job says so, and nothing is left in the folder
    const auto started = song.ok ("transport.compare", { { "a", song.quiet }, { "b", song.loud } });
    const auto jobId = started["job"]["id"].get<std::string>();
    CHECK (song.ok ("job.cancel", { { "jobId", jobId } })["job"]["stage"] == "cancelled");
    CHECK (song.comparing().is_null());
    song.host.pump (100);
    CHECK (song.ok ("job.status", { { "jobId", jobId } })["job"]["stage"] == "cancelled");
    CHECK (fs::is_empty (song.scratch.path / "song" / "cache" / "compare"));

    // And a render can run again
    const auto render = song.ok ("render.export");
    CHECK (song.waitFor (render["job"]["id"].get<std::string>())["stage"] == "done");

    // An agent may compare too: it reads the two loudnesses
    const auto byAgent = song.ok ("transport.compare", { { "a", song.quiet }, { "b", song.loud } }, { { "source", "agent" }, { "runId", "run_000000000001" } });
    CHECK (song.waitFor (byAgent["job"]["id"].get<std::string>())["stage"] == "done");
    CHECK (song.comparing()["matched"] == true);

    // Another project: the comparison was of the one before
    song.ok ("project.create", { { "folder", text (song.scratch.path / "other") }, { "name", "Other" } });
    CHECK (song.comparing().is_null());
    song.checkEvents();
}
