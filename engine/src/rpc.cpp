#include "rpc.h"

#include "loudness.h"
#include "project_commands.h"
#include "trace.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <bit>
#include <cmath>
#include <cstring>
#include <fstream>
#include <random>

using json = nlohmann::json;

namespace gk
{

namespace
{
    static_assert (std::endian::native == std::endian::little, "the meter frame is written as the machine holds it");

    constexpr int parseError = -32700, invalidRequest = -32600, methodNotFound = -32601, invalidParams = -32602, internalError = -32603, failed = -32000;
    constexpr int refused = -32001;   // a command of the protocol was refused: data.code says why

    std::string text (const json& j)
    {
        // Text from outside may hold bytes that are not UTF-8: replace them, never throw
        return j.dump (-1, ' ', false, json::error_handler_t::replace);
    }

    std::string error (const json& id, int code, const std::string& message)
    {
        return text ({ { "jsonrpc", "2.0" }, { "id", id }, { "error", { { "code", code }, { "message", message } } } });
    }

    struct Failure
    {
        int code;
        std::string message;
    };

    // The agent and MCP, as against the user and an import
    bool fromAi (const json& params)
    {
        if (! params.is_object() || ! params.contains ("meta") || ! params["meta"].is_object())
            return false;

        const auto source = params["meta"].value ("source", json());
        return source == "agent" || source == "mcp";
    }

    // How deep the lists and objects of a message are nested, as far as it is JSON at all. Looked at in the text,
    // before anything is made of it: copying a value goes as deep as the value does, and a message a few hundred
    // thousand deep would take the engine's stack with it.
    bool nestedDeeperThan (const std::string& message, int most)
    {
        int depth = 0;
        bool inText = false, escaped = false;

        for (const char c : message)
        {
            if (inText)
            {
                if (escaped)
                    escaped = false;
                else if (c == '\\')
                    escaped = true;
                else if (c == '"')
                    inText = false;
            }
            else if (c == '"')
            {
                inText = true;
            }
            else if (c == '[' || c == '{')
            {
                if (++depth > most)
                    return true;
            }
            else if (c == ']' || c == '}')
            {
                --depth;
            }
        }

        return false;
    }

    bool isEngineCommand (const std::string& name)
    {
        return name.rfind ("transport.", 0) == 0 || name.rfind ("render.", 0) == 0 || name.rfind ("job.", 0) == 0 || name == "plugin.scan" || name == "plugin.openWindow" || name == "plugin.picture"
               || name == "plugin.getProfile" || name == "plugin.setProfile" || name == "asset.getPeaks" || name.rfind ("audio.", 0) == 0
               || name.rfind ("analyze.", 0) == 0 || name == "asset.analyze" || name == "sample.measure";
    }

    // Bytes as text, the usual way (RFC 4648), for the few places where JSON has to carry them
    std::string base64 (const std::vector<std::uint8_t>& bytes)
    {
        static const char letters[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        std::string out;
        out.reserve ((bytes.size() + 2) / 3 * 4);

        for (std::size_t i = 0; i < bytes.size(); i += 3)
        {
            const auto left = bytes.size() - i;
            const std::uint32_t three = (static_cast<std::uint32_t> (bytes[i]) << 16) | (left > 1 ? static_cast<std::uint32_t> (bytes[i + 1]) << 8 : 0u) | (left > 2 ? bytes[i + 2] : 0u);
            out += letters[(three >> 18) & 63];
            out += letters[(three >> 12) & 63];
            out += left > 1 ? letters[(three >> 6) & 63] : '=';
            out += left > 2 ? letters[three & 63] : '=';
        }

        return out;
    }

    ProjectOptions optionsWith (Host& host)
    {
        ProjectOptions options;
        options.probeAudio = [&host] (const std::filesystem::path& file)
        {
            AudioInfo info;

            if (const auto read = host.audioInfo (file, info); ! read.ok)
                refuse ("UNSUPPORTED", read.error, { { "at", "/path" }, { "options", Host::audioEndings() } });

            return AudioFileInfo { info.sampleRate, info.lengthSeconds, info.channels };
        };
        options.scannedPlugins = [&host] { return host.pluginLibrary(); };
        return options;
    }

    std::string newJobId()
    {
        static std::mt19937_64 random { std::random_device{}() };
        static const char letters[] = "0123456789abcdefghijklmnopqrstuvwxyz";
        std::string id = "job_";

        for (int i = 0; i < 12; ++i)
            id += letters[random() % 36];

        return id;
    }

    json pluginJson (const PluginInfo& p)
    {
        return { { "id", p.id }, { "name", p.name }, { "maker", p.maker }, { "format", p.format }, { "file", p.file } };
    }

    json call (Host& host, const std::filesystem::path& scanner, int protocolVersion, const std::string& method, const json& params)
    {
        if (method == "engine.hello")
        {
            std::string device;
            const auto opened = host.device (device);

            json hello = { { "name", "groovekeeper-engine" }, { "version", engineVersion }, { "libraries", host.versions() },
                           { "protocol", protocolVersion }, { "device", opened.ok ? json (device) : json (nullptr) } };

            if (! opened.ok)
                hello["deviceProblem"] = opened.error;

            return hello;
        }

        if (method == "probe.load")
        {
            if (! params.is_object() || ! params.contains ("path") || ! params["path"].is_string())
                throw Failure { invalidParams, "probe.load needs { path: string }." };

            const auto path = params["path"].get<std::string>();
            Loaded loaded;
            const auto result = host.load (pathOf (path), loaded);

            if (! result.ok)
                throw Failure { failed, result.error };

            return { { "seconds", loaded.seconds }, { "sampleRate", loaded.sampleRate }, { "channels", loaded.channels } };
        }

        if (method == "probe.play")
        {
            double from = 0;

            if (params.is_object() && params.contains ("from"))
            {
                if (! params["from"].is_number() || ! std::isfinite (params["from"].get<double>()))
                    throw Failure { invalidParams, "probe.play takes { from?: seconds }." };

                from = params["from"].get<double>();
            }

            if (const auto result = host.play (from); ! result.ok)
                throw Failure { failed, result.error };

            return json::object();
        }

        if (method == "probe.stop")
        {
            if (const auto result = host.stop(); ! result.ok)
                throw Failure { failed, result.error };

            return json::object();
        }

        if (method == "probe.position")
        {
            const auto t = host.transport();
            return { { "seconds", t.seconds }, { "length", t.length }, { "playing", t.playing } };
        }

        if (method == "probe.measure")
        {
            Levels levels;

            if (const auto result = host.measure (levels); ! result.ok)
                throw Failure { failed, result.error };

            return { { "rmsDb", levels.rmsDb }, { "peakDb", levels.peakDb }, { "seconds", levels.seconds } };
        }

        if (method == "probe.gain")
        {
            if (params.is_object() && params.contains ("db"))
            {
                if (! params["db"].is_number() || ! std::isfinite (params["db"].get<double>()))
                    throw Failure { invalidParams, "probe.gain takes { db?: number }." };

                if (const auto result = host.setTrackGainDb (params["db"].get<double>()); ! result.ok)
                    throw Failure { failed, result.error };
            }

            double db = 0;

            if (const auto result = host.trackGainDb (db); ! result.ok)
                throw Failure { failed, result.error };

            return { { "db", db } };
        }

        // The scan from before plugin.scan: it looks wherever it is told and keeps the engine's thread until it is
        // done. Only the tests still use it, so it is there only with the test door open.
        if (method == "plugins.scan" && Trace::the().on())
        {
            double timeout = 30.0;
            const bool timeoutGiven = params.is_object() && params.contains ("timeoutSeconds");

            if (! params.is_object() || ! params.contains ("path") || ! params["path"].is_string()
                || (timeoutGiven && ! params["timeoutSeconds"].is_number()))
                throw Failure { invalidParams, "plugins.scan needs { path: string, timeoutSeconds?: number }." };

            if (timeoutGiven)
                timeout = params["timeoutSeconds"].get<double>();

            if (scanner.empty())
                throw Failure { failed, "This engine has no scanner program." };

            ScanReport report;

            if (const auto result = host.scanPlugins (pathOf (params["path"].get<std::string>()), scanner, timeout, report); ! result.ok)
                throw Failure { failed, result.error };

            json found = json::array(), notFound = json::array();

            for (const auto& p : report.found)
                found.push_back (pluginJson (p));

            for (const auto& f : report.failed)
                notFound.push_back ({ { "file", f.file }, { "reason", f.reason } });

            return { { "found", found }, { "failed", notFound } };
        }

        if (method == "probe.plugin.insert")
        {
            if (! params.is_object() || ! params.contains ("id") || ! params["id"].is_string())
                throw Failure { invalidParams, "probe.plugin.insert needs { id: string }." };

            PluginInfo info;

            if (const auto result = host.insertPlugin (params["id"].get<std::string>(), info); ! result.ok)
                throw Failure { failed, result.error };

            auto answer = pluginJson (info);
            answer["parameters"] = info.parameters;
            return answer;
        }

        if (method == "probe.plugin.remove")
        {
            if (const auto result = host.removePlugin(); ! result.ok)
                throw Failure { failed, result.error };

            return json::object();
        }

        if (method == "probe.plugin.window")
        {
            if (! params.is_object() || ! params.contains ("show") || ! params["show"].is_boolean())
                throw Failure { invalidParams, "probe.plugin.window needs { show: boolean }." };

            PluginWindow window;

            if (const auto result = host.showPluginWindow (params["show"].get<bool>(), window); ! result.ok)
                throw Failure { failed, result.error };

            return { { "showing", window.showing }, { "width", window.width }, { "height", window.height }, { "title", window.title } };
        }

        throw Failure { methodNotFound, "There is no method \"" + method + "\"." };
    }
}

Rpc::Rpc (Host& h, std::filesystem::path scannerProgram)
    : host (h), scanner (std::move (scannerProgram)), project (schemas, optionsWith (h))
{
    host.onStoppedAtEnd ([this] { event ("transport.changed", { { "transport", transportNow() } }); });
    host.onPluginState ([this] (const std::string& pluginId, const std::string& file, long long bytes) { pluginStateSaved (pluginId, file, bytes); });
}

Rpc::~Rpc()
{
    // While everything here is still whole. The host outlives this, and ends what it is doing by calling back:
    // a render that is running is ended now, so that its job is told here and nothing is left to call later.
    sendEvent = nullptr;
    host.cancelRender();
    host.cancelStretching();
    host.cancelScan();
    host.onStoppedAtEnd ({});
    host.onPluginState ({});
    *alive = false;

    // A measuring thread ends within seconds of its sound. One that has not after that long is not waited for:
    // it tells no one what it found, since this is gone.
    for (int waited = 0; waited < 50 && std::any_of (measurers.begin(), measurers.end(), [] (const Measurer& one) { return ! one.over->load(); }); ++waited)
        std::this_thread::sleep_for (std::chrono::milliseconds (100));

    for (auto& one : measurers)
        if (one.thread.joinable())
        {
            if (one.over->load())
                one.thread.join();
            else
                one.thread.detach();
        }
}

void Rpc::joinMeasurersThatAreOver()
{
    for (auto& one : measurers)
        if (one.over->load() && one.thread.joinable())
            one.thread.join();

    measurers.erase (std::remove_if (measurers.begin(), measurers.end(), [] (const Measurer& one) { return ! one.thread.joinable(); }), measurers.end());
}

// What was changed in a third-party plugin's own window gets into the project as a command of the user: into its
// log and its undo, like everything else. The engine has written the settings into the project folder already.
void Rpc::pluginStateSaved (const std::string& pluginId, const std::string& file, long long bytes)
{
    if (! project.isOpen())
        return;

    try
    {
        const auto outcome = project.execute ("plugin.setState", { { "meta", { { "source", "user" }, { "reason", "Changed in the plugin's own window." } } }, { "pluginId", pluginId },
                                                                   { "state", { { "file", file }, { "bytes", bytes } } } });

        if (outcome.changed)
        {
            projectChanged();
            event ("project.changed", { { "fromRevision", outcome.fromRevision }, { "revision", outcome.revision }, { "patch", outcome.patch } });
        }
    }
    catch (const CommandError& refusal)
    {
        // A plugin that was taken off its track a moment ago has nothing to save
        if (refusal.code != "NOT_FOUND")
            warnings.push_back ("What was changed in a plugin's window could not be saved to the project: " + refusal.message);
    }
}

//==============================================================================
// What is heard follows the project

void Rpc::projectChanged()
{
    shown = false;

    // Not now: a batch of commands that is waiting runs first, and the build is made once, after them
    if (! showPosted)
    {
        showPosted = true;
        host.post ([this, stillAlive = std::weak_ptr<bool> (alive)]
        {
            if (stillAlive.expired())
                return;

            showPosted = false;
            show();
        });
    }
}

// The project as it is played: with the solos and mutes that are for listening only laid over it. A track that is
// gone is forgotten here too.
json Rpc::heard()
{
    json played = project.state();
    std::set<std::string> there;

    for (auto& track : played["tracks"])
    {
        const auto id = track["id"].get<std::string>();
        there.insert (id);

        if (listenSolo.count (id) > 0 && track["kind"] != "master")
            track["solo"] = true;

        if (listenMute.count (id) > 0)
            track["mute"] = true;
    }

    for (auto* list : { &listenSolo, &listenMute })
        for (auto id = list->begin(); id != list->end();)
            id = there.count (*id) > 0 ? std::next (id) : list->erase (id);

    return played;
}

// Stretched audio that the song waits for is made as a job, beside the commands. A job that runs for something the
// song no longer waits for is ended: when it has, the song is shown again and this is asked anew.
void Rpc::stretchWhatWaits()
{
    if (! stretchJob.empty())
    {
        if (! host.stretchingWhatIsWaitedFor())
            host.cancelStretching();

        return;
    }

    const auto id = newJobId();
    const auto started = host.startStretching ([this, id, stillAlive = std::weak_ptr<bool> (alive)] (const StretchState& state)
    {
        // The host can outlive this, and tells of the job's end whenever that comes
        if (stillAlive.expired())
            return;

        auto* j = job (id);

        // Over is over, whether the list still has the job or not
        if (state.stage != StretchState::Stage::running)
            stretchJob.clear();

        if (j == nullptr)
            return;

        (*j)["progress"] = state.progress;

        if (state.stage == StretchState::Stage::running)
        {
            event ("job.progress", { { "job", *j } });
            return;
        }

        (*j)["stage"] = state.stage == StretchState::Stage::done ? "done" : state.stage == StretchState::Stage::cancelled ? "cancelled" : "failed";

        if (state.stage == StretchState::Stage::failed)
            (*j)["error"] = std::to_string (state.failed) + " of " + std::to_string (state.files) + " pieces of audio could not be stretched. Their clips are silent.";

        event ("job.progress", { { "job", *j } });

        // Heard with what was made: the song is built anew, and goes on from where it was
        if (project.isOpen())
        {
            shown = false;
            show (Show::afresh);
            event ("transport.changed", { { "transport", transportNow() } });
        }
    });

    if (! started.ok)
        return;

    stretchJob = id;
    remember ({ { "id", id }, { "kind", "stretch" }, { "stage", "running" }, { "progress", 0.0 },
                { "revision", project.state()["revision"] }, { "warnings", json::array() } });

    event ("job.progress", { { "job", jobs.back() } });
}

void Rpc::show (Show way)
{
    if (shown || ! project.isOpen())
        return;

    // What a hand changed in a plugin's window a moment ago goes into the project first
    host.savePluginStates();

    // A plugin that stopped the engine is not made while it stays switched off. Switched on again, it is tried anew.
    if (! fell.empty())
    {
        std::set<std::string> out;

        for (const auto& track : project.state()["tracks"])
            for (const auto& plugin : track["plugins"])
                if (const auto id = plugin["id"].get<std::string>(); fell.count (id) != 0)
                {
                    if (plugin["bypass"] == true)
                        out.insert (id);
                    else
                        fell.erase (id);
                }

        host.leaveOut (std::move (out));
    }

    // A comparison is of the project as it stood: changed, the project is what is played again
    if (compared != nullptr && project.state().value ("revision", 0LL) != compared->revision)
    {
        endCompared ("cancelled", "The project was changed, and the comparison ended with that.", false);
        host.post ([this, stillAlive = std::weak_ptr<bool> (alive)]
        {
            if (! stillAlive.expired())
                event ("transport.changed", { { "transport", transportNow() } });
        });
    }

    const auto before = host.transport();
    warnings.clear();
    Shown how;
    const auto comparing = compared != nullptr && compared->ready;
    const auto built = host.showProject (comparing ? comparedProject() : listenSolo.empty() && listenMute.empty() ? project.state() : heard(),
                                         project.folder(), warnings, way, &how, Stretches::later);
    shown = true;

    if (! built.ok)
    {
        warnings.push_back (built.error);
        return;
    }

    if (how.waiting || ! stretchJob.empty())
        stretchWhatWaits();

    // Changed where it stands, it plays on undisturbed
    if (! how.rebuilt)
        return;

    // Built anew, playback goes on from where it was
    const auto place = std::min (before.seconds, host.transport().length);

    if (before.playing && place < host.transport().length)
        host.play (place);
    else
        host.seek (place);
}

json Rpc::transportNow()
{
    const auto t = host.transport();
    json loop = nullptr;

    if (t.looping && project.isOpen())
    {
        const Timeline timeline (project.state());
        loop = { { "fromSeconds", t.loopFrom }, { "toSeconds", t.loopTo }, { "fromBeats", timeline.beatsAt (t.loopFrom) }, { "toBeats", timeline.beatsAt (t.loopTo) } };
    }

    return { { "playing", t.playing }, { "seconds", t.seconds },
             { "beats", project.isOpen() ? Timeline (project.state()).beatsAt (t.seconds) : 0.0 },
             { "lengthSeconds", t.length }, { "loop", loop },
             { "listening", { { "solo", listenSolo }, { "mute", listenMute } } }, { "comparing", comparingNow() }, { "warnings", warnings } };
}

//==============================================================================
// A/B

json Rpc::comparingNow() const
{
    if (compared == nullptr)
        return nullptr;

    const auto side = [] (const Compared::Side& s) -> json
    {
        return { { "checkpoint", s.checkpoint }, { "loudnessLufs", s.lufs ? json (*s.lufs) : json() }, { "gainDb", s.gainDb } };
    };

    const auto& c = *compared;
    return { { "a", side (c.sides[0]) }, { "b", side (c.sides[1]) }, { "hearing", c.hearing == 0 ? "a" : "b" }, { "ready", c.ready },
             { "jobId", c.ready ? json() : json (c.job) }, { "matched", c.sides[0].lufs.has_value() && c.sides[1].lufs.has_value() }, { "over", c.over } };
}

// What is played while a comparison is ready: the two renders from the start, each on a track of its own, under a
// master that does nothing: what the master of each side does is in its render already. The side that is not heard
// is turned all the way down, not muted: both play all the time, and a switch is the two levels crossing over.
json Rpc::comparedProject() const
{
    json played = project.state();
    json master;

    for (const auto& track : played["tracks"])
        if (track["kind"] == "master")
            master = track;

    master["volumeDb"] = 0.0;
    master["pan"] = 0.0;
    master["mute"] = false;
    master["sends"] = json::array();
    master["plugins"] = json::array();
    master["automation"] = json::array();
    played["assets"] = json::array();
    played["tracks"] = json::array();

    for (int i = 0; i < 2; ++i)
    {
        const auto& side = compared->sides[i];
        const std::string letter = i == 0 ? "a" : "b", name = i == 0 ? "A" : "B";
        played["assets"].push_back ({ { "id", "ast_compared00" + letter }, { "file", side.inProject }, { "name", name }, { "sampleRate", played["sampleRate"] },
                                      { "channels", 2 }, { "lengthSeconds", side.seconds }, { "bytes", 0 } });
        const json clip = { { "id", "clp_compared00" + letter }, { "assetId", "ast_compared00" + letter }, { "startBeats", 0.0 }, { "offsetSeconds", 0.0 },
                            { "lengthSeconds", side.seconds }, { "gainDb", 0.0 }, { "fadeInSeconds", 0.0 }, { "fadeOutSeconds", 0.0 }, { "stretch", nullptr } };
        played["tracks"].push_back ({ { "id", "trk_compared00" + letter }, { "kind", "audio" }, { "name", name }, { "colour", nullptr }, { "locked", false },
                                      { "volumeDb", compared->hearing == i ? side.gainDb : -100.0 }, { "pan", 0.0 }, { "mute", false }, { "solo", false },
                                      { "outputTrackId", nullptr }, { "partId", nullptr }, { "sends", json::array() }, { "clips", json::array ({ clip }) },
                                      { "plugins", json::array() }, { "automation", json::array() } });
    }

    played["tracks"].push_back (master);
    return played;
}

// How loud each side is over the loop, or over all of it without one, and what the louder one is turned down by.
// Never up: a side that is turned up could clip, and louder is what must not win.
void Rpc::matchCompared()
{
    auto& c = *compared;
    const auto t = host.transport();
    std::size_t first = 0, count = static_cast<std::size_t> (-1);
    c.over = nullptr;

    // A loop shorter than the 0.4 seconds a loudness needs is measured as no loop
    if (t.looping && t.loopTo - t.loopFrom >= 0.4)
    {
        first = static_cast<std::size_t> (std::floor (t.loopFrom * 10.0 + 1.0e-6));
        count = std::max<std::size_t> (4, static_cast<std::size_t> (std::ceil (t.loopTo * 10.0 - 1.0e-6)) - first);
        const Timeline timeline (project.state());
        c.over = { { "fromSeconds", t.loopFrom }, { "toSeconds", t.loopTo }, { "fromBeats", timeline.beatsAt (t.loopFrom) }, { "toBeats", timeline.beatsAt (t.loopTo) } };
    }

    for (auto& side : c.sides)
    {
        side.lufs = loudnessOf (side.power, first, count);
        side.gainDb = 0;
    }

    if (c.sides[0].lufs && c.sides[1].lufs)
    {
        const auto quieter = std::min (*c.sides[0].lufs, *c.sides[1].lufs);

        for (auto& side : c.sides)
            side.gainDb = std::min (0.0, quieter - *side.lufs);
    }
}

void Rpc::renderCompared (int which)
{
    auto& side = compared->sides[which];
    RenderRequest request;
    request.destination = side.file;
    request.bitDepth = 32;   // as floating point: nothing of it is clipped or rounded on the way
    std::vector<std::string> problems;
    const auto id = compared->job;

    const auto started = host.startRender (side.state, project.folder(), request, [this, id, which] (const RenderState& state)
    {
        // Ended from here, the job has been told already
        if (compared == nullptr || compared->job != id)
            return;

        auto* j = job (id);

        if (state.stage == RenderState::Stage::running)
        {
            if (j != nullptr)
            {
                (*j)["progress"] = (which + state.progress) / 2.0;
                event ("job.progress", { { "job", *j } });
            }

            return;
        }

        if (state.stage != RenderState::Stage::done)
        {
            endCompared (state.stage == RenderState::Stage::cancelled ? "cancelled" : "failed", state.error, false);
            event ("transport.changed", { { "transport", transportNow() } });
            return;
        }

        compared->sides[which].seconds = state.seconds;
        compared->sides[which].state = nullptr;

        // The next step when the host has put this render away
        host.post ([this, id, which, stillAlive = std::weak_ptr<bool> (alive)]
        {
            if (stillAlive.expired() || compared == nullptr || compared->job != id)
                return;

            if (which == 0)
            {
                renderCompared (1);
                return;
            }

            for (auto& s : compared->sides)
                if (const auto read = host.weightedPower (s.file, s.power); ! read.ok)
                {
                    endCompared ("failed", read.error, false);
                    event ("transport.changed", { { "transport", transportNow() } });
                    return;
                }

            runningJob.clear();
            compared->ready = true;
            matchCompared();

            if (auto* j = job (id))
            {
                (*j)["stage"] = "done";
                (*j)["progress"] = 1.0;
                event ("job.progress", { { "job", *j } });
            }

            shown = false;
            show();
            event ("transport.changed", { { "transport", transportNow() } });
        });
    }, problems);

    if (auto* j = job (id))
        for (const auto& problem : problems)
            (*j)["warnings"].push_back (std::string (which == 0 ? "A: " : "B: ") + problem);

    if (! started.ok)
    {
        endCompared ("failed", std::string (which == 0 ? "Side a could not be rendered: " : "Side b could not be rendered: ") + started.error, false);
        event ("transport.changed", { { "transport", transportNow() } });
    }
}

// Ends the comparison, in whatever state it is: the job is told if it was still running, the renders are removed,
// and with `showProject` the project itself is played again.
void Rpc::endCompared (const std::string& stage, const std::string& why, bool showProject)
{
    if (compared == nullptr)
        return;

    // Taken away first: what the host calls back from here on finds no comparison
    const auto over = std::move (compared);

    if (! over->ready)
    {
        if (runningJob == over->job)
        {
            runningJob.clear();
            host.cancelRender();
        }

        if (auto* j = job (over->job); j != nullptr && (*j)["stage"] == "running")
        {
            (*j)["stage"] = stage;

            if (stage == "failed")
                (*j)["error"] = why;
            else if (! why.empty())
                (*j)["warnings"].push_back (why);

            event ("job.progress", { { "job", *j } });
        }
    }

    if (over->ready && showProject && project.isOpen())
    {
        shown = false;
        show();
    }

    // What is still held open for playing stays until the next comparison clears the folder
    std::error_code ignored;

    for (const auto& side : over->sides)
        std::filesystem::remove (side.file, ignored);
}

//==============================================================================
// Measurements (analyze.* and asset.analyze)

json Rpc::startMeasuring (std::unique_ptr<Measuring> next)
{
    namespace fs = std::filesystem;
    const auto folder = project.folder() / "cache" / "analysis";
    std::error_code problem;
    fs::create_directories (folder, problem);

    if (problem)
        refuse ("IO", "The folder " + textOf (folder) + " could not be made: " + problem.message());

    bool renders = false;

    for (auto& take : next->takes)
    {
        // What was measured of this sound before
        // (Only one that has all that is read of it later: a file cut short, or of an earlier make, is measured again)
        const auto whole = [] (const json& reading)
        {
            if (! reading.is_object())
                return false;

            for (const auto* key : { "seconds", "loudness", "peaks", "dynamics", "spectrum", "bands", "stereo" })
                if (! reading.contains (key))
                    return false;

            return reading["stereo"].is_object() && reading["stereo"].contains ("correlation") && reading["stereo"].contains ("monoLossDb");
        };

        if (std::ifstream in (folder / (take.key + ".json"), std::ios::binary); in)
            if (auto reading = json::parse (in, nullptr, false); whole (reading))
            {
                take.reading = std::move (reading);
                take.kept = true;
            }

        renders = renders || (take.reading.is_null() && ! take.state.is_null());
    }

    if (renders && ! stretchJob.empty())
        refuse ("BUSY", "Stretched audio for this project is being made, and a render needs all of it. Wait for that job to end.", { { "jobId", stretchJob } });

    next->job = newJobId();
    const auto id = next->job;
    measuring = std::move (next);
    runningJob = id;
    remember ({ { "id", id }, { "kind", "analyze" }, { "stage", "running" }, { "progress", 0.0 }, { "revision", project.state()["revision"] }, { "warnings", json::array() } });

    measureNext();
    return { { "job", *job (id) } };
}

// A fault on the way (a sound too large for the memory there is, a reading that does not hold what it should) ends
// the job as failed. Left standing it would be "running" for good, and every render after it refused as busy.
void Rpc::measureNext()
{
    try
    {
        measureNextOrThrow();
    }
    catch (const std::exception& fault)
    {
        if (measuring != nullptr)
            endMeasuring ("failed", std::string ("It could not be measured: ") + fault.what());
    }
}

// The next sound that has no reading yet is rendered, or read if it is a file. With none left, the job ends with
// the answer.
void Rpc::measureNextOrThrow()
{
    auto& m = *measuring;
    const auto id = m.job;

    while (m.at < m.takes.size() && ! m.takes[m.at].reading.is_null())
        ++m.at;

    if (m.at == m.takes.size())
    {
        json answer = m.about;
        bool kept = true;

        for (const auto& take : m.takes)
            kept = kept && take.kept;

        if (m.kind == "masking")
        {
            std::vector<std::pair<std::string, json>> tracks;

            for (auto& take : m.takes)
                tracks.emplace_back (take.name, std::move (take.reading));

            answer.update (maskingBetween (tracks));
        }
        else if (m.kind == "compare")
        {
            for (const auto& take : m.takes)
            {
                const auto& r = take.reading;
                answer[take.name].update ({ { "seconds", r["seconds"] }, { "loudness", r["loudness"] }, { "peaks", r["peaks"] }, { "dynamics", r["dynamics"] },
                                            { "spectrum", r["spectrum"] }, { "correlation", r["stereo"]["correlation"] }, { "monoLossDb", r["stereo"]["monoLossDb"] } });
            }

            answer.update (differenceOf (m.takes[0].reading, m.takes[1].reading));
            answer["bandsHz"] = bandCentres();
        }
        else
        {
            answer.update (analysisOf (m.takes[0].reading));
        }

        answer["cached"] = kept;
        const auto field = m.kind == "masking" ? "masking" : m.kind == "compare" ? "comparison" : "analysis";
        measuring.reset();
        runningJob.clear();

        if (auto* j = job (id))
        {
            (*j)["stage"] = "done";
            (*j)["progress"] = 1.0;
            (*j)[field] = std::move (answer);
            event ("job.progress", { { "job", *j } });
        }

        return;
    }

    const auto at = m.at;
    auto& take = m.takes[at];

    // Measured beside the engine's thread: a song of some minutes takes seconds, and the engine goes on answering
    const auto measure = [this, id, at] (const std::filesystem::path& file, bool remove)
    {
        auto audio = std::make_shared<AudioData>();
        const auto read = host.readAudio (file, *audio);
        std::error_code ignored;

        if (remove)
            std::filesystem::remove (file, ignored);

        if (! read.ok || audio->frames() <= 0 || audio->channels < 1 || audio->channels > 2)
        {
            endMeasuring ("failed", ! read.ok ? read.error : audio->frames() <= 0 ? "There is no sound in it to measure." : "Sound of more than two channels is not measured.");
            return;
        }

        joinMeasurersThatAreOver();

        // Each thread that is still at work holds the whole sound it measures
        if (measurers.size() >= 3)
        {
            endMeasuring ("failed", "Three earlier measurements have not come to an end. Close the app and open it again.");
            return;
        }

        const auto& take = measuring->takes[at];
        auto over = std::make_shared<std::atomic<bool>> (false);
        measurers.push_back ({ std::thread ([this, id, at, audio, over, sections = take.sections, bars = take.bars, timingAndKey = take.timingAndKey, stillAlive = std::weak_ptr<bool> (alive)]
        {
            // Said whichever way this ends
            struct Over
            {
                std::shared_ptr<std::atomic<bool>> flag;
                ~Over() { flag->store (true); }
            } sayWhenOver { over };

            json reading;
            std::string fault;

            // (A thread that lets a fault out ends the engine)
            try
            {
                reading = readingOf ({ audio->samples.data(), audio->frames(), audio->channels, audio->sampleRate }, sections, timingAndKey, bars);
            }
            catch (const std::exception& thrown)
            {
                fault = std::string ("It could not be measured: ") + thrown.what();
            }

            if (stillAlive.expired())
                return;

            if (! fault.empty())
            {
                over->store (true);
                host.post ([this, id, fault, stillAlive]
                {
                    if (! stillAlive.expired() && measuring != nullptr && measuring->job == id)
                        endMeasuring ("failed", fault);
                });
                return;
            }

            // Before what was found is passed on: the next sound's thread starts from there, and joins this one
            over->store (true);

            host.post ([this, id, at, reading = std::move (reading), stillAlive]() mutable
            {
                if (! stillAlive.expired())
                    measured (id, at, std::move (reading));
            });
        }), over });
    };

    if (take.state.is_null())
    {
        measure (take.file, false);
        return;
    }

    RenderRequest request;
    request.destination = take.file;
    request.fromSeconds = take.from;
    request.toSeconds = take.to;
    request.bitDepth = 32;   // as floating point: what is over full scale is measured as it is
    std::vector<std::string> problems;

    const auto started = host.startRender (take.state, project.folder(), request, [this, id, at, measure] (const RenderState& state)
    {
        // Ended from here, the job has been told already
        if (measuring == nullptr || measuring->job != id)
            return;

        if (state.stage == RenderState::Stage::running)
        {
            if (auto* j = job (id))
            {
                // The render is most of the work on a sound, the measuring the rest
                (*j)["progress"] = (static_cast<double> (at) + 0.8 * state.progress) / static_cast<double> (measuring->takes.size());
                event ("job.progress", { { "job", *j } });
            }

            return;
        }

        if (state.stage != RenderState::Stage::done)
        {
            endMeasuring (state.stage == RenderState::Stage::cancelled ? "cancelled" : "failed", state.error);
            return;
        }

        // When the host has put this render away
        host.post ([this, id, at, measure, stillAlive = std::weak_ptr<bool> (alive)]
        {
            if (! stillAlive.expired() && measuring != nullptr && measuring->job == id)
                measure (measuring->takes[at].file, true);
        });
    }, problems);

    if (! started.ok)
    {
        endMeasuring ("failed", started.error);
        return;
    }

    if (auto* j = job (id))
        for (const auto& warning : problems)
            if (std::find ((*j)["warnings"].begin(), (*j)["warnings"].end(), json (warning)) == (*j)["warnings"].end())
                (*j)["warnings"].push_back (warning);
}

void Rpc::measured (const std::string& id, std::size_t at, json reading)
{
    if (measuring == nullptr || measuring->job != id)
        return;

    if (! reading.is_object())
    {
        endMeasuring ("failed", "The sound could not be measured.");
        return;
    }

    auto& take = measuring->takes[at];

    // Kept for the next time this sound is asked about. If it can't be written, it is measured again then.
    if (project.isOpen())
    {
        const auto file = project.folder() / "cache" / "analysis" / (take.key + ".json");
        auto partly = file;
        partly += ".part";
        std::error_code ignored;

        if (std::ofstream out (partly, std::ios::binary | std::ios::trunc); out)
        {
            out << reading.dump();
            out.close();
            std::filesystem::rename (partly, file, ignored);
        }

        std::filesystem::remove (partly, ignored);
    }

    take.reading = std::move (reading);

    if (auto* j = job (id))
    {
        (*j)["progress"] = static_cast<double> (at + 1) / static_cast<double> (measuring->takes.size());
        event ("job.progress", { { "job", *j } });
    }

    measureNext();
}

// A measurement that was asked for as one that gives way ends here, for something else that needs to render
void Rpc::giveWay()
{
    if (measuring != nullptr && measuring->background)
        endMeasuring ("cancelled", "It gave way to something else that the engine was asked to render or measure.");
}

// Ends the measurement, in whatever state it is. A thread that is still measuring finishes by itself and finds
// nobody waiting.
void Rpc::endMeasuring (const std::string& stage, const std::string& why)
{
    if (measuring == nullptr)
        return;

    const auto over = std::move (measuring);

    if (runningJob == over->job)
    {
        runningJob.clear();
        host.cancelRender();
    }

    std::error_code ignored;

    for (const auto& take : over->takes)
        if (! take.state.is_null())
            std::filesystem::remove (take.file, ignored);

    if (auto* j = job (over->job); j != nullptr && (*j)["stage"] == "running")
    {
        (*j)["stage"] = stage;

        if (stage == "failed")
            (*j)["error"] = why;
        else if (! why.empty())
            (*j)["warnings"].push_back (why);

        event ("job.progress", { { "job", *j } });
    }
}

// A new job goes on the list, which keeps the last twenty. The oldest one that is over makes room: never one that
// still runs, which would then end without anyone being told, and leave what waits for its end waiting for good.
void Rpc::remember (json job)
{
    jobs.push_back (std::move (job));

    while (jobs.size() > 20)
    {
        const auto over = std::find_if (jobs.begin(), jobs.end(), [] (const json& one) { return one.value ("stage", std::string()) != "running"; });

        if (over == jobs.end())
            break;

        jobs.erase (over);
    }
}

json* Rpc::job (const std::string& id)
{
    for (auto& j : jobs)
        if (j["id"] == id)
            return &j;

    return nullptr;
}

// The project that was just opened: the plugins of it that stopped the engine the run before are switched off, as
// the user's command with the reason, before the song is made
void Rpc::switchOffFallen()
{
    if (fell.empty() || ! project.isOpen())
        return;

    std::vector<std::string> on;

    for (const auto& track : project.state()["tracks"])
        for (const auto& plugin : track["plugins"])
            if (fell.count (plugin["id"].get<std::string>()) != 0 && plugin["bypass"] == false)
                on.push_back (plugin["id"].get<std::string>());

    for (const auto& id : on)
    {
        try
        {
            project.execute ("plugin.bypass", { { "meta", { { "source", "user" }, { "reason", "The engine stopped while it was running this plugin. It was switched off so that the project can be opened." } } },
                                                { "pluginId", id }, { "bypass", true } });
        }
        catch (const CommandError&)
        {
            // It stays on, and is tried again: nothing else refuses the user this command
        }
    }
}

// true for plugin.getParameters and plugin.setParameters on a third-party plugin: its parameters are in the plugin
// the engine has loaded, not in the project
bool Rpc::forThirdParty (const std::string& command, const json& params) const
{
    if ((command != "plugin.getParameters" && command != "plugin.setParameters") || ! project.isOpen() || ! params.is_object()
        || ! params.contains ("pluginId") || ! params["pluginId"].is_string())
        return false;

    for (const auto& track : project.state()["tracks"])
        for (const auto& plugin : track["plugins"])
            if (plugin["id"] == params["pluginId"])
                return plugin["type"] == "vst3";

    return false;
}

json Rpc::thirdPartyParameters (const std::string& command, const json& params)
{
    const auto id = params["pluginId"].get<std::string>();
    json mine, onTrack;

    for (const auto& track : project.state()["tracks"])
        for (const auto& plugin : track["plugins"])
            if (plugin["id"] == id)
            {
                mine = plugin;
                onTrack = track;
            }

    const auto name = mine["plugin"]["name"].get<std::string>();
    const auto profile = host.pluginProfile (mine["plugin"]["id"].get<std::string>());
    const auto parameters = profile.is_null() ? json::array() : profile["parameters"];

    if (command == "plugin.getParameters")
    {
        // What the project says of it, and from the plugin itself the parameters that matter, as they stand
        auto result = project.execute (command, params).result;
        result["profile"] = json::array();
        std::set<std::string> mattering;

        for (const auto& parameter : parameters)
            if (parameter["matters"] == true)
            {
                result["profile"].push_back (parameter);
                mattering.insert (parameter["id"].get<std::string>());
            }

        if (std::vector<Host::PluginValue> values; host.pluginValues (id, values).ok)
        {
            result["values"] = json::object();
            result["shown"] = json::object();

            for (const auto& value : values)
                if (mattering.count (value.id) != 0)
                {
                    result["values"][value.id] = value.value;
                    result["shown"][value.id] = value.shown;
                }
        }

        return result;
    }

    // An agent sets only a plugin the user has let agents use, and of it the parameters that matter
    if (const auto source = params["meta"]["source"].get<std::string>(); source == "agent" || source == "mcp")
    {
        // Said here as the project would say it, before anything of the plugin is moved
        if (onTrack["locked"] == true)
            refuse ("LOCKED", "The track \"" + onTrack["name"].get<std::string>() + "\" is marked \"leave as is\".", { { "trackId", onTrack["id"] }, { "name", onTrack["name"] } });

        if (profile.is_null() || profile["aiMayUse"] != true)
            refuse ("UNSUPPORTED", "The user has not let agents use \"" + name + "\". Its parameters stay as they are: use a bundled effect, or ask the user to allow it.", { { "at", "/pluginId" } });

        json options = json::array();

        for (const auto& parameter : parameters)
            if (parameter["matters"] == true && options.size() < 50)
                options.push_back ({ { "id", parameter["id"] }, { "name", parameter["name"] } });

        for (const auto& [wanted, value] : params["parameters"].items())
        {
            const auto found = std::find_if (parameters.begin(), parameters.end(), [&] (const json& parameter) { return parameter["id"] == wanted; });

            if (found == parameters.end())
                refuse ("NOT_FOUND", "\"" + name + "\" has no parameter " + wanted + ". plugin.getParameters gives the ones an agent may set.", { { "at", "/parameters/" + wanted }, { "options", options } });

            if ((*found)["matters"] != true)
                refuse ("UNSUPPORTED", "\"" + (*found)["name"].get<std::string>() + "\" of \"" + name + "\" is not among the parameters the user lets agents set.",
                        { { "at", "/parameters/" + wanted }, { "options", options } });
        }
    }

    Host::PluginChange change;

    if (const auto done = host.setPluginValues (id, params["parameters"], change); ! done.ok)
    {
        json data = change.data.is_object() ? change.data : json::object();
        data["at"] = change.at;
        refuse (change.code.empty() ? "INTERNAL" : change.code, done.error, data);
    }

    // Everything stood there already: nothing for the log
    if (! change.changed)
        return { { "revision", project.state()["revision"] }, { "plugin", mine } };

    // The plugin holds its new settings, and the engine has written them into the project folder. Into the project
    // they go as the one who asked: in the log, undone and redone like everything else.
    try
    {
        const auto outcome = project.execute ("plugin.setState", { { "meta", params["meta"] }, { "pluginId", id },
                                                                   { "state", { { "file", change.file }, { "bytes", change.bytes } } }, { "changed", change.lines } });
        projectChanged();
        event ("project.changed", { { "fromRevision", outcome.fromRevision }, { "revision", outcome.revision }, { "patch", outcome.patch } });

        for (const auto& track : project.state()["tracks"])
            for (const auto& plugin : track["plugins"])
                if (plugin["id"] == id)
                    mine = plugin;

        return { { "revision", outcome.revision }, { "plugin", mine } };
    }
    catch (const CommandError&)
    {
        projectChanged();   // the plugin gets back the settings the project still says
        throw;
    }
}

json Rpc::engineCommand (const std::string& command, const json& params)
{
    if (const auto problem = schemas.checkParams (command, params))
        refuse ("INVALID", problem->message, { { "at", problem->at } });

    // Playing the song and writing a mix to a file of one's choosing are for the person at the computer. The agent
    // and MCP measure the song instead, and the engine holds that itself, not the list of tools they are given.
    if (fromAi (params) && (command == "transport.play" || command == "render.export"))
        refuse ("UNSUPPORTED", command == "transport.play" ? "Only the user starts playback. analyze.mix and analyze.track say how the song sounds."
                                                           : "Only the user exports the song to a file. analyze.mix says how the song sounds.",
                { { "at", "/meta/source" } });

    if (command == "job.status" || command == "job.cancel")
    {
        const auto id = params["jobId"].get<std::string>();

        if (job (id) == nullptr)
            refuse ("NOT_FOUND", "There is no job " + id + ". The engine remembers the last few.", { { "at", "/jobId" } });

        if (command == "job.cancel" && id == stretchJob)
            refuse ("UNSUPPORTED", "The making of stretched audio is not stopped by hand. Take the stretch back, with history.undo or clip.setStretch, and the job ends by itself.",
                    { { "at", "/jobId" } });

        if (command == "job.cancel" && compared != nullptr && compared->job == id && ! compared->ready)
        {
            endCompared ("cancelled", {}, false);
            event ("transport.changed", { { "transport", transportNow() } });
        }
        else if (command == "job.cancel" && measuring != nullptr && measuring->job == id)
        {
            endMeasuring ("cancelled", {});
        }
        else if (command == "job.cancel" && id == runningJob)
        {
            host.cancelRender();   // tells the job through its callback
        }

        if (command == "job.cancel" && id == scanJob)
            host.cancelScan();     // it ends when the plugin it is looking at has been let go

        return { { "job", *job (id) } };
    }

    if (command.rfind ("audio.", 0) == 0)
    {
        // Which sound card plays, and a tone on it, are for the person at the computer
        if (command != "audio.getDevices" && params["meta"]["source"] != "user")
            refuse ("UNSUPPORTED", "Only the user chooses the sound output and plays a test tone on it.", { { "at", "/meta/source" } });

        if (command == "audio.setDevice")
        {
            Host::AudioChoice choice;
            choice.type = params.value ("type", std::string());
            choice.output = params.value ("output", std::string());
            choice.sampleRate = params.value ("sampleRate", 0.0);
            choice.bufferSize = params.value ("bufferSize", 0);

            std::string unknown;
            const auto chosen = host.chooseAudioDevice (choice, unknown);

            if (! chosen.ok)
            {
                if (! unknown.empty())
                    refuse ("NOT_FOUND", chosen.error + " audio.getDevices has what there is.", { { "at", "/" + unknown } });

                refuse (host.audioDevices().value ("fixed", false) ? "UNSUPPORTED" : "IO", chosen.error);
            }
        }

        if (command == "audio.testTone")
        {
            const auto played = host.playTestTone();

            if (! played.ok)
                refuse ("UNSUPPORTED", played.error);
        }

        return { { "audio", host.audioDevices() } };
    }

    if (command == "sample.measure")
    {
        // Which files of the computer are read is not for an agent to say
        if (params["meta"]["source"] != "user")
            refuse ("UNSUPPORTED", "Which files of the computer are read is the user's to say: only the user has sounds measured for the sample folder.", { { "at", "/meta/source" } });

        const auto file = pathOf (params["path"].get<std::string>());
        std::error_code problem;

        if (! file.is_absolute())
            refuse ("INVALID", "The sound is given as a full path.", { { "at", "/path" } });

        if (! std::filesystem::is_regular_file (file, problem))
            refuse ("NOT_FOUND", textOf (file) + " is not there.", { { "at", "/path" } });

        // A sound to dress a song with is short: of a long file the start is enough to say what it is not
        const double most = 120.0;
        AudioData audio;
        double whole = 0;

        if (const auto read = host.readAudioStart (file, most, audio, whole); ! read.ok)
            refuse ("UNSUPPORTED", read.error, { { "at", "/path" } });

        if (audio.frames() == 0 || audio.channels < 1)
            refuse ("UNSUPPORTED", textOf (file) + " holds no sound.", { { "at", "/path" } });

        // More than two channels: the first two
        const auto frames = audio.frames();
        const auto channels = std::min (2, audio.channels);
        std::vector<float> two;

        if (audio.channels > 2)
        {
            two.resize (static_cast<std::size_t> (frames) * 2);

            for (long long f = 0; f < frames; ++f)
                for (int c = 0; c < 2; ++c)
                    two[static_cast<std::size_t> (f) * 2 + static_cast<std::size_t> (c)] = audio.samples[static_cast<std::size_t> (f) * static_cast<std::size_t> (audio.channels) + static_cast<std::size_t> (c)];
        }

        const Sound sound { audio.channels > 2 ? two.data() : audio.samples.data(), frames, channels, audio.sampleRate };
        const auto shape = shapeOf (sound);
        const auto tonality = tonalityOf (sound);
        const auto tenths = [] (const std::vector<double>& values)
        {
            auto out = json::array();

            for (const auto value : values)
                out.push_back (std::round (value * 10.0) / 10.0);

            return out;
        };

        return { { "seconds", whole },
                 { "measuredSeconds", static_cast<double> (frames) / audio.sampleRate },
                 { "sampleRate", audio.sampleRate },
                 { "channels", audio.channels },
                 { "perSecond", shape.perSecond },
                 { "levelsDb", tenths (shape.levelsDb) },
                 { "brightHz", tenths (shape.brightHz) },
                 { "peakDb", std::round (shape.peakDb * 10.0) / 10.0 },
                 { "peakAtSeconds", shape.peakAtSeconds },
                 { "key", tonality.key.empty() ? json (nullptr) : json (tonality.key) },
                 { "keyConfidence", tonality.confidence } };
    }

    if (command == "plugin.getProfile" || command == "plugin.setProfile")
    {
        const auto plugin = params["plugin"].get<std::string>();
        const auto unknownPlugin = [&] { refuse ("NOT_FOUND", "No scan has found a plugin " + plugin + ". plugin.list gives the ones that were found.", { { "at", "/plugin" } }); };

        if (command == "plugin.setProfile")
        {
            // What an agent may use is not an agent's to say
            if (params["meta"]["source"] != "user")
                refuse ("UNSUPPORTED", "Only the user says which plugins an agent may use or be given pictures of, which of their parameters matter, and what is to be said of them.", { { "at", "/meta/source" } });

            // An agent works on recorded sound. An instrument makes sound from notes, which no agent writes, so it
            // is not offered one. Switching it off again is always taken, so an older choice can be undone.
            if (host.pluginIsInstrument (plugin))
                for (const auto* word : { "aiMayUse", "aiMayLook" })
                    if (params.value (word, false))
                        refuse ("UNSUPPORTED", "The plugin " + plugin + " is an instrument, and an agent is offered effects only. plugin.list says of each plugin which of the two it is.", { { "at", std::string ("/") + word } });

            // Everything is checked before anything is kept: each of the four parts below holds, and is written
            // down, as soon as it is taken, and a later part that is refused would leave the earlier ones standing
            {
                const auto profile = host.pluginProfile (plugin);

                if (profile.is_null())
                    unknownPlugin();

                std::set<std::string> has;

                for (const auto& parameter : profile["parameters"])
                    if (parameter.is_object() && parameter.contains ("id") && parameter["id"].is_string())
                        has.insert (parameter["id"].get<std::string>());

                // (each list in a name of its own: what items() goes through has to outlive the loop)
                const auto asked = params.value ("matters", json::object());
                const auto worded = params.contains ("words") ? params["words"].value ("parameters", json::object()) : json::object();
                const auto heard = params.contains ("learned") && params["learned"].is_object() ? params["learned"].value ("parameters", json::array()) : json::array();

                for (const auto& [id, said] : asked.items())
                    if (has.count (id) == 0)
                        refuse ("NOT_FOUND", "The plugin has no parameter " + id + ". plugin.getProfile gives the ones it has.", { { "at", "/matters/" + id } });

                for (const auto& [id, said] : worded.items())
                    if (has.count (id) == 0)
                        refuse ("NOT_FOUND", "The plugin has no parameter " + id + ". plugin.getProfile gives the ones it has.", { { "at", "/words/parameters/" + id } });

                for (const auto& one : heard)
                    if (const auto id = one.value ("id", std::string()); has.count (id) == 0)
                        refuse ("NOT_FOUND", "What was learned names a parameter " + id + ", which the plugin does not have. plugin.getProfile gives the ones it has.", { { "at", "/learned/parameters" } });
            }

            std::string unknown, problem;
            const auto matters = params.value ("matters", json::object()).get<std::map<std::string, bool>>();

            if (! host.choosePluginProfile (plugin, params.contains ("aiMayUse") ? std::optional<bool> (params["aiMayUse"].get<bool>()) : std::nullopt, matters, unknown, problem))
            {
                if (unknown.empty())
                    unknownPlugin();

                refuse ("NOT_FOUND", "The plugin has no parameter " + unknown + ". plugin.getProfile gives the ones it has.", { { "at", "/matters/" + unknown } });
            }

            if (params.contains ("aiMayLook") && ! host.letPluginBeLookedAt (plugin, params["aiMayLook"].get<bool>(), problem))
                unknownPlugin();

            if (params.contains ("words"))
            {
                const auto& words = params["words"];
                const auto ofParameters = words.value ("parameters", json::object()).get<std::map<std::string, std::string>>();

                if (! host.keepPluginWords (plugin, words.contains ("plugin") ? std::optional<std::string> (words["plugin"].get<std::string>()) : std::nullopt, ofParameters, unknown, problem))
                {
                    if (unknown.empty())
                        unknownPlugin();

                    refuse ("NOT_FOUND", "The plugin has no parameter " + unknown + ". plugin.getProfile gives the ones it has.", { { "at", "/words/parameters/" + unknown } });
                }
            }

            if (params.contains ("learned") && ! host.keepPluginLearned (plugin, params["learned"], unknown, problem))
            {
                if (unknown.empty())
                    unknownPlugin();

                refuse ("NOT_FOUND", "What was learned names a parameter " + unknown + ", which the plugin does not have. plugin.getProfile gives the ones it has.", { { "at", "/learned/parameters" } });
            }

            if (! problem.empty())
                refuse ("IO", "It holds for now, but could not be written down, so it is forgotten when the engine ends: " + problem);
        }

        const auto profile = host.pluginProfile (plugin);

        if (profile.is_null())
            unknownPlugin();

        return { { "profile", profile } };
    }

    if (command == "plugin.scan")
    {
        if (! scanJob.empty())
            refuse ("BUSY", "A scan for plugins is running. Wait for it, or cancel it.", { { "jobId", scanJob } });

        // A scan runs what it finds. Where it looks is not for an agent to say.
        if (params.contains ("folders") && params["meta"]["source"] != "user")
            refuse ("UNSUPPORTED", "Where plugins are looked for is the user's to say. Without `folders` the system's usual VST3 folders are searched.", { { "at", "/folders" } });

        ScanRequest request;
        request.scanner = scanner;
        request.retry = params.value ("retry", false);
        request.timeoutSeconds = params.value ("timeoutSeconds", 30.0);

        if (params.contains ("folders"))
            for (std::size_t i = 0; i < params["folders"].size(); ++i)
            {
                const auto place = pathOf (params["folders"][i].get<std::string>());
                const auto at = "/folders/" + std::to_string (i);
                std::error_code problem;

                if (! place.is_absolute())
                    refuse ("INVALID", "A place to look for plugins is given as a full path.", { { "at", at } });

                if (! std::filesystem::exists (place, problem))
                    refuse ("NOT_FOUND", textOf (place) + " is not there.", { { "at", at } });

                request.places.push_back (place);
            }

        const auto id = newJobId();
        const auto started = host.startScan (request, [this, id, stillAlive = std::weak_ptr<bool> (alive)] (const ScanState& state)
        {
            if (stillAlive.expired())
                return;

            const bool over = state.stage != ScanState::Stage::running;

            if (over)
                scanJob.clear();

            auto* j = job (id);

            if (j == nullptr)
                return;

            (*j)["progress"] = state.progress;
            (*j)["scan"] = { { "looked", state.looked }, { "found", state.found }, { "blocked", state.blocked }, { "skipped", state.skipped } };

            if (over)
            {
                (*j)["stage"] = state.stage == ScanState::Stage::done ? "done" : state.stage == ScanState::Stage::cancelled ? "cancelled" : "failed";

                if (state.stage == ScanState::Stage::failed)
                    (*j)["error"] = state.error;

                if (! state.warning.empty())
                    (*j)["warnings"].push_back (state.warning);
            }

            event ("job.progress", { { "job", *j } });

            // A plugin the open project waited for may be there now: the song is built anew with it
            if (over && state.found > 0 && project.isOpen() && host.pluginsNotLoaded() > 0)
            {
                shown = false;
                show (Show::afresh);
                event ("transport.changed", { { "transport", transportNow() } });
            }
        });

        if (! started.ok)
            refuse ("UNSUPPORTED", started.error);

        scanJob = id;
        remember ({ { "id", id }, { "kind", "scan" }, { "stage", "running" }, { "progress", 0.0 },
                    { "revision", project.isOpen() ? project.state()["revision"].get<long long>() : 0 }, { "warnings", json::array() },
                    { "scan", { { "looked", 0 }, { "found", 0 }, { "blocked", 0 }, { "skipped", 0 } } } });

        return { { "job", jobs.back() } };
    }

    if (! project.isOpen())
        refuse ("NO_PROJECT", "No project is open.");

    // The outline of an audio file. It changes nothing and waits for nothing: what is heard is left as it is.
    if (command == "asset.getPeaks")
    {
        const auto id = params["assetId"].get<std::string>();
        const json* found = nullptr;
        auto options = json::array();

        for (const auto& asset : project.state()["assets"])
        {
            if (asset["id"] == id)
                found = &asset;

            if (options.size() < 50)
                options.push_back ({ { "id", asset["id"] }, { "name", asset["name"] } });
        }

        if (found == nullptr)
            refuse ("NOT_FOUND", "The project has no audio file " + id + ". asset.list gives the ones it has.", { { "at", "/assetId" }, { "options", options } });

        const auto file = std::filesystem::path (std::u8string (reinterpret_cast<const char8_t*> ((*found)["file"].get<std::string>().c_str())));
        const auto outline = outlines.of (project.folder() / file, project.folder() / "cache" / "peaks" / (id + ".gko"));

        if (! outline.error.empty())
            refuse ("IO", outline.error, { { "at", "/assetId" } });

        return { { "assetId", id }, { "ready", outline.ready }, { "perSecond", Outlines::perSecond }, { "peaks", base64 (outline.levels) } };
    }

    show();

    if (command == "plugin.openWindow")
    {
        const auto id = params["pluginId"].get<std::string>();
        const json* found = nullptr;

        for (const auto& track : project.state()["tracks"])
            for (const auto& plugin : track["plugins"])
                if (plugin["id"] == id)
                    found = &plugin;

        if (found == nullptr)
            refuse ("NOT_FOUND", "There is no effect " + id + ".", { { "at", "/pluginId" } });

        if ((*found)["type"] != "vst3")
            refuse ("INVALID", "Only a third-party plugin has a window of its own. This is a bundled effect: its values are set with plugin.setParameters.", { { "at", "/pluginId" } });

        PluginWindow window;

        if (const auto done = host.showPluginWindow (id, params.value ("open", true), window); ! done.ok)
            refuse ("UNSUPPORTED", done.error, { { "at", "/pluginId" } });

        return { { "window", { { "open", window.showing }, { "title", window.title }, { "width", window.width }, { "height", window.height } } } };
    }

    if (command == "plugin.picture")
    {
        const auto id = params["pluginId"].get<std::string>();
        const json* found = nullptr;

        for (const auto& track : project.state()["tracks"])
            for (const auto& plugin : track["plugins"])
                if (plugin["id"] == id)
                    found = &plugin;

        if (found == nullptr)
            refuse ("NOT_FOUND", "There is no effect " + id + ".", { { "at", "/pluginId" } });

        if ((*found)["type"] != "vst3")
            refuse ("INVALID", "Only a third-party plugin has a window of its own to take a picture of. This is a bundled effect: plugin.getParameters says all there is to it.", { { "at", "/pluginId" } });

        // A picture given to an agent leaves the computer with it, and a plugin's window can show whose it is
        if (const auto source = params["meta"]["source"].get<std::string>(); source == "agent" || source == "mcp")
        {
            const auto name = (*found)["plugin"]["name"].get<std::string>();
            const auto profile = host.pluginProfile ((*found)["plugin"]["id"].get<std::string>());

            if (profile.is_null() || profile["aiMayLook"] != true)
                refuse ("UNSUPPORTED", "The user has not let agents be given pictures of \"" + name + "\". Work from its parameters, or ask the user to allow pictures of it.", { { "at", "/pluginId" } });
        }

        PluginPicture picture;

        if (const auto done = host.picturePluginWindow (id, picture); ! done.ok)
            refuse ("UNSUPPORTED", done.error, { { "at", "/pluginId" } });

        return { { "picture", { { "width", picture.width }, { "height", picture.height }, { "mediaType", "image/png" }, { "data", base64 (picture.png) } } } };
    }

    if (command == "plugin.getParameters" || command == "plugin.setParameters")
        return thirdPartyParameters (command, params);

    const Timeline timeline (project.state());
    const auto secondsOf = [&] (const json& position) { return timeline.secondsAt (timeline.beatsOf (position)); };

    if (command == "render.export")
    {
        giveWay();

        if (! runningJob.empty())
            refuse ("BUSY", "A render is running. Wait for it, or cancel it.", { { "jobId", runningJob } });

        if (! stretchJob.empty())
            refuse ("BUSY", "Stretched audio for this project is being made, and a render needs all of it. Wait for that job to end.", { { "jobId", stretchJob } });

        namespace fs = std::filesystem;
        RenderRequest request;
        request.bitDepth = params.value ("bitDepth", 24);
        request.sampleRate = params.value ("sampleRate", 0.0);
        request.fromSeconds = params.contains ("from") ? secondsOf (params["from"]) : 0.0;
        request.toSeconds = params.contains ("to") ? secondsOf (params["to"]) : -1.0;
        const auto length = host.transport().length;
        const auto range = json { { "from", { { "seconds", 0 } } }, { "to", { { "seconds", length } } } };

        if (length <= 0)
            refuse ("INVALID", "There is nothing to render: the project has no clips that can be played.");

        if (request.fromSeconds >= length)
            refuse ("INVALID", "The render would start at or after the end of the last clip.", { { "at", "/from" }, { "range", range } });

        if (request.toSeconds >= 0 && request.toSeconds <= request.fromSeconds)
            refuse ("INVALID", "The render would end at or before its start.", { { "at", "/to" }, { "range", range } });

        std::error_code problem;

        if (params.contains ("path"))
        {
            request.destination = pathOf (params["path"].get<std::string>());
            auto extension = textOf (request.destination.extension());   // as UTF-8: string() throws on letters the system's code page lacks

            for (auto& c : extension)
                c = static_cast<char> (std::tolower (static_cast<unsigned char> (c)));

            if (! request.destination.is_absolute() || extension != ".wav")
                refuse ("INVALID", "A render is written to a full path that ends in .wav.", { { "at", "/path" } });

            if (! fs::is_directory (request.destination.parent_path(), problem))
                refuse ("IO", "The folder " + textOf (request.destination.parent_path()) + " is not there.", { { "at", "/path" } });

            if (fs::is_directory (request.destination, problem))
                refuse ("EXISTS", "There is a folder at " + textOf (request.destination) + ".", { { "at", "/path" } });
        }
        else
        {
            const auto exports = project.folder() / "exports";
            fs::create_directories (exports, problem);

            if (problem)
                refuse ("IO", "The folder " + textOf (exports) + " could not be made: " + problem.message());

            for (int n = 1; n < 100000; ++n)
            {
                char name[32];
                std::snprintf (name, sizeof name, "mix %03d.wav", n);
                request.destination = exports / name;

                if (! fs::exists (request.destination, problem))
                    break;
            }
        }

        const auto id = newJobId();
        std::vector<std::string> problems;
        const auto path = textOf (request.destination);

        const auto started = host.startRender (project.state(), project.folder(), request, [this, id, path] (const RenderState& state)
        {
            auto* j = job (id);

            if (state.stage != RenderState::Stage::running)
                runningJob.clear();

            if (j == nullptr)
                return;

            (*j)["progress"] = state.progress;

            if (state.stage != RenderState::Stage::running)
            {
                (*j)["stage"] = state.stage == RenderState::Stage::done ? "done" : state.stage == RenderState::Stage::cancelled ? "cancelled" : "failed";

                if (state.stage == RenderState::Stage::failed)
                    (*j)["error"] = state.error;

                if (state.stage == RenderState::Stage::done)
                    (*j)["result"] = { { "path", path }, { "seconds", state.seconds }, { "sampleRate", state.sampleRate }, { "channels", 2 }, { "bitDepth", state.bitDepth } };
            }

            event ("job.progress", { { "job", *j } });
        }, problems);

        if (! started.ok)
            refuse ("IO", started.error);

        runningJob = id;
        remember ({ { "id", id }, { "kind", "render" }, { "stage", "running" }, { "progress", 0.0 },
                    { "revision", project.state()["revision"] }, { "warnings", problems } });

        return { { "job", jobs.back() } };
    }

    if (command.rfind ("analyze.", 0) == 0 || command == "asset.analyze")
    {
        // One that gives way does not make another give way
        if (! params.value ("background", false))
            giveWay();

        if (! runningJob.empty())
            refuse ("BUSY", measuring != nullptr ? "A measurement is being made. Wait for it, or cancel it." : "A render is running. Wait for it, or cancel it.", { { "jobId", runningJob } });

        const auto& state = project.state();
        auto next = std::make_unique<Measuring>();
        next->background = params.value ("background", false);
        const auto renderIn = [&] (std::size_t n) { return project.folder() / "cache" / "analysis" / ("render " + std::to_string (n) + ".wav"); };

        if (command == "asset.analyze")
        {
            const auto assetId = params["assetId"].get<std::string>();
            const json* found = nullptr;

            for (const auto& asset : state["assets"])
                if (asset["id"] == assetId)
                    found = &asset;

            if (found == nullptr)
                refuse ("NOT_FOUND", "There is no audio file " + assetId + " in this project.", { { "at", "/assetId" } });

            Measuring::Take take;
            take.name = assetId;
            take.file = project.folder() / pathOf ((*found)["file"].get<std::string>());
            take.key = assetKey (*found);
            take.timingAndKey = true;
            next->kind = "asset";
            next->about = { { "of", "asset" }, { "assetId", assetId } };
            next->takes.push_back (std::move (take));
            return startMeasuring (std::move (next));
        }

        // The stretch of time. Of a checkpoint the length is not known here: its render ends where its last clip does.
        const auto from = params.contains ("from") ? secondsOf (params["from"]) : 0.0;
        const auto to = params.contains ("to") ? secondsOf (params["to"]) : -1.0;

        if (to >= 0 && to - from < 0.5)
            refuse ("INVALID", "A stretch of less than half a second is too short to measure.", { { "at", "/to" } });

        const auto sounds = [] (const json& of)
        {
            bool any = false;

            if (of.is_object() && of.contains ("tracks"))
                for (const auto& track : of["tracks"])
                    any = any || ! track.value ("clips", json::array()).empty();

            return any;
        };

        const auto take = [&] (std::string name, json of, bool withSections, bool withBars = false)
        {
            Measuring::Take one;
            one.name = std::move (name);
            one.from = from;
            one.to = to;
            one.file = renderIn (next->takes.size());

            if (withSections)
                one.sections = sectionsIn (of, from, to >= 0 ? to : 1.0e9);

            // (Where the bars lie follows from the tempo and the stretch, which are in the key as they are)
            if (withBars)
                one.bars = barsIn (of, from, to >= 0 ? to : 1.0e9);

            json more = json::array();

            // A reading with the bars in it is another one than the same sound's without them
            if (withBars)
                more.push_back ("bars");

            for (const auto& section : one.sections)
                more.push_back ({ section.id, section.name, section.fromSeconds, section.toSeconds });

            one.key = soundKey (of, from, to, more);
            one.state = std::move (of);
            next->takes.push_back (std::move (one));
        };

        const auto stateOf = [&] (const json& checkpoint, const std::string& at)
        {
            if (checkpoint.is_null())
                return state;

            try
            {
                return project.stateAt (checkpoint.get<std::string>());
            }
            catch (CommandError& refusal)
            {
                refusal.data["at"] = at;
                throw;
            }
        };

        next->about = { { "fromSeconds", from }, { "toSeconds", to >= 0 ? json (to) : json() } };

        if (command == "analyze.mix")
        {
            const auto checkpoint = params.value ("checkpointId", json());
            auto of = stateOf (checkpoint, "/checkpointId");

            if (! sounds (of))
                refuse ("INVALID", checkpoint.is_null() ? "There is nothing to measure: the project has no clips." : "There is nothing to measure: at that checkpoint the project had no clips.");

            next->kind = "mix";
            next->about.update ({ { "of", "mix" }, { "checkpointId", checkpoint } });
            take ("mix", std::move (of), true, true);
        }
        else if (command == "analyze.track")
        {
            const auto trackId = params["trackId"].get<std::string>();
            const auto where = params.value ("where", std::string ("output"));
            auto of = trackAlone (state, trackId, where == "source");

            if (! sounds (of))
                refuse ("INVALID", "There is nothing to measure: nothing plays on that track or into it.", { { "at", "/trackId" } });

            next->kind = "track";
            next->about.update ({ { "of", "track" }, { "trackId", trackId }, { "where", where } });
            take (trackId, std::move (of), true);
        }
        else if (command == "analyze.masking")
        {
            std::vector<std::string> ids;

            if (params.contains ("trackIds"))
            {
                for (const auto& id : params["trackIds"])
                    ids.push_back (id.get<std::string>());
            }
            else
            {
                // The tracks with something on them that are heard. Buses hold what is on their tracks already.
                for (const auto& track : state["tracks"])
                    if (track["kind"] == "audio" && ! track["clips"].empty() && track["mute"] == false && ids.size() < 8)
                        ids.push_back (track["id"].get<std::string>());

                if (ids.size() < 2)
                    refuse ("INVALID", "Masking is between tracks, and fewer than two tracks of this project have clips and are not muted.");
            }

            next->kind = "masking";
            next->about.update ({ { "trackIds", ids } });

            for (std::size_t i = 0; i < ids.size(); ++i)
            {
                json of;

                try
                {
                    of = trackAlone (state, ids[i], false);
                }
                catch (CommandError& refusal)
                {
                    refusal.data["at"] = "/trackIds/" + std::to_string (i);
                    throw;
                }

                if (! sounds (of))
                    refuse ("INVALID", "Nothing plays on " + ids[i] + " or into it.", { { "at", "/trackIds/" + std::to_string (i) } });

                take (ids[i], std::move (of), true);
            }
        }
        else
        {
            if (params["a"] == params["b"])
                refuse ("INVALID", "Both sides are the same. A comparison is of two checkpoints, or of a checkpoint and the project as it is now.", { { "at", "/b" } });

            next->kind = "compare";

            for (const std::string letter : { "a", "b" })
            {
                auto of = stateOf (params[letter], "/" + letter);

                if (! sounds (of))
                    refuse ("INVALID", "There is nothing to measure on that side: the project has no clips there.", { { "at", "/" + letter } });

                next->about[letter] = { { "checkpointId", params[letter] } };
                // (a whole mix, as analyze.mix measures it: its reading is found if that was asked before)
                take (letter, std::move (of), true, true);
            }
        }

        return startMeasuring (std::move (next));
    }

    if (command == "transport.compare")
    {
        giveWay();

        if (! runningJob.empty() && (compared == nullptr || compared->job != runningJob))
            refuse ("BUSY", "A render is running, and a comparison renders its two sides. Wait for it, or cancel it.", { { "jobId", runningJob } });

        if (! stretchJob.empty())
            refuse ("BUSY", "Stretched audio for this project is being made, and a render needs all of it. Wait for that job to end.", { { "jobId", stretchJob } });

        if (params["a"] == params["b"])
            refuse ("INVALID", "Both sides are the same. A comparison is of two checkpoints, or of a checkpoint and the project as it is now.", { { "at", "/b" } });

        auto next = std::make_unique<Compared>();
        next->job = newJobId();
        next->revision = project.state().value ("revision", 0LL);
        const auto folder = project.folder() / "cache" / "compare";

        for (int i = 0; i < 2; ++i)
        {
            const std::string letter = i == 0 ? "a" : "b";
            auto& side = next->sides[i];

            try
            {
                if (params[letter].is_null())
                {
                    side.checkpoint = nullptr;
                    side.state = project.state();
                }
                else
                {
                    const auto wanted = params[letter].get<std::string>();
                    side.state = project.stateAt (wanted);

                    for (const auto& checkpoint : project.state()["checkpoints"])
                        if (checkpoint["id"] == wanted)
                            side.checkpoint = checkpoint;
                }
            }
            catch (CommandError& refusal)
            {
                refusal.data["at"] = "/" + letter;
                throw;
            }

            bool sounds = false;

            if (side.state.is_object() && side.state.contains ("tracks"))
                for (const auto& track : side.state["tracks"])
                    sounds = sounds || ! track.value ("clips", json::array()).empty();

            if (! sounds)
                refuse ("INVALID", "Side " + letter + " has no clips: there is nothing of it to hear.", { { "at", "/" + letter } });

            side.file = folder / (next->job + "-" + letter + ".wav");
            side.inProject = "cache/compare/" + next->job + "-" + letter + ".wav";
        }

        // One comparison at a time: the one that is on makes way, and the project is what plays while this one renders
        endCompared ("cancelled", "Another comparison was started.", true);

        // What earlier comparisons left behind, which could not be removed while it was still held open for playing
        std::error_code problem;

        for (std::filesystem::directory_iterator old (folder, problem), end; ! problem && old != end; old.increment (problem))
            std::filesystem::remove (old->path(), problem);

        problem.clear();
        std::filesystem::create_directories (folder, problem);

        if (problem)
            refuse ("IO", "The folder " + textOf (folder) + " could not be made: " + problem.message());

        compared = std::move (next);
        runningJob = compared->job;
        remember ({ { "id", compared->job }, { "kind", "compare" }, { "stage", "running" }, { "progress", 0.0 },
                    { "revision", project.state()["revision"] }, { "warnings", json::array() } });

        const auto id = compared->job;
        renderCompared (0);
        json now = transportNow();
        event ("transport.changed", { { "transport", now } });
        return { { "job", *job (id) }, { "transport", now } };
    }

    if (command == "transport.get")
        return transportNow();

    if (command == "transport.stop")
    {
        host.stop();
    }
    else if (command == "transport.setLoop")
    {
        if (params["loop"].is_null())
        {
            host.clearLoop();
        }
        else
        {
            const auto from = secondsOf (params["loop"]["from"]), to = secondsOf (params["loop"]["to"]), length = host.transport().length;

            if (to <= from)
                refuse ("INVALID", "A loop ends after it starts.", { { "at", "/loop/to" } });

            if (from >= length)
                refuse ("INVALID", length > 0 ? "A loop starts before the end of the last clip, which is at " + std::to_string (length) + " seconds."
                                              : "There is nothing to loop: the project has no clips that can be played.",
                        { { "at", "/loop/from" }, { "range", { { "from", { { "seconds", 0 } } }, { "to", { { "seconds", length } } } } } });

            if (const auto set = host.setLoop (from, to); ! set.ok)
                refuse ("INVALID", set.error, { { "at", "/loop" } });
        }

        // The loudness of the two sides is that of the loop: measured anew, and the levels follow in place
        if (compared != nullptr && compared->ready)
        {
            matchCompared();
            shown = false;
            show();
        }
    }
    else if (command == "transport.hear")
    {
        if (params["side"] == "project")
        {
            endCompared ("cancelled", "The comparison was ended.", true);
        }
        else
        {
            if (compared == nullptr)
                refuse ("INVALID", "No comparison is on. transport.compare starts one.", { { "at", "/side" } });

            if (! compared->ready)
                refuse ("BUSY", "The two sides are still being rendered. Wait for the job, or cancel it.", { { "jobId", compared->job } });

            compared->hearing = params["side"] == "a" ? 0 : 1;
            shown = false;
            show();
        }
    }
    else if (command == "transport.setListening")
    {
        // Checked first, both lists: nothing is changed if one of them does not fit
        for (const auto* list : { "solo", "mute" })
            if (params.contains (list))
                for (std::size_t i = 0; i < params[list].size(); ++i)
                {
                    const auto id = params[list][i].get<std::string>();
                    const json* found = nullptr;
                    json options = json::array();

                    for (const auto& track : project.state()["tracks"])
                    {
                        options.push_back ({ { "id", track["id"] }, { "name", track["name"] } });

                        if (track["id"] == id)
                            found = &track;
                    }

                    const auto at = "/" + std::string (list) + "/" + std::to_string (i);

                    if (found == nullptr)
                        refuse ("NOT_FOUND", "There is no track " + id + ".", { { "at", at }, { "options", options } });

                    if (std::string (list) == "solo" && (*found)["kind"] == "master")
                        refuse ("INVALID", "The master track can't be soloed.", { { "at", at } });
                }

        if (params.contains ("solo"))
            listenSolo = params["solo"].get<std::set<std::string>>();

        if (params.contains ("mute"))
            listenMute = params["mute"].get<std::set<std::string>>();

        shown = false;
        show();
    }
    else
    {
        const auto length = host.transport().length;
        const auto at = params.contains ("at") ? secondsOf (params["at"]) : host.transport().seconds;

        if (command == "transport.seek")
        {
            host.seek (at);
        }
        else if (command == "transport.play")
        {
            if (at >= length)
                refuse ("INVALID", length > 0 ? "There is nothing to play there: the last clip ends at " + std::to_string (length) + " seconds."
                                              : "There is nothing to play: the project has no clips that can be played.",
                        { { "at", "/at" }, { "range", { { "from", { { "seconds", 0 } } }, { "to", { { "seconds", length } } } } } });

            if (const auto played = host.play (at); ! played.ok)
                refuse ("UNSUPPORTED", played.error);
        }
        else
        {
            refuse ("NOT_YET", "This build does not have " + command + " yet.");
        }
    }

    json now = transportNow();
    event ("transport.changed", { { "transport", now } });
    return now;
}

//==============================================================================

std::string Rpc::handle (const std::string& message)
{
    // No command is nested anywhere near this deep
    if (nestedDeeperThan (message, 64))
        return error (nullptr, invalidRequest, "A request is nested no deeper than 64 lists and objects.");

    const json request = json::parse (message, nullptr, false);

    if (request.is_discarded())
        return error (nullptr, parseError, "That is not JSON.");

    if (request.is_array())
        return error (nullptr, invalidRequest, "Batches are not supported.");

    if (! request.is_object())
        return error (nullptr, invalidRequest, "A request is a JSON object.");

    const bool hasId = request.contains ("id");
    const json id = hasId ? request["id"] : json (nullptr);

    if (hasId && ! (id.is_string() || id.is_number() || id.is_null()))
        return error (nullptr, invalidRequest, "An id is a string or a number.");

    if (request.value ("jsonrpc", json (nullptr)) != json ("2.0") || ! request.contains ("method") || ! request["method"].is_string())
        return error (id, invalidRequest, "A request needs jsonrpc \"2.0\" and a method.");

    const json params = request.contains ("params") ? request["params"] : json::object();

    if (! (params.is_object() || params.is_array()))
        return error (id, invalidRequest, "params is an object or an array.");

    const auto method = request["method"].get<std::string>();

    if (schemas.hasCommand (method))
    {
        // What a hand changed in a plugin's window comes before what is asked for now
        host.savePluginStates();

        try
        {
            // A plugin that stopped the engine is switched on again by the user, not by an agent
            if (method == "plugin.bypass" && params.is_object() && params.value ("bypass", json()) == false && params.contains ("pluginId") && params["pluginId"].is_string()
                && fell.count (params["pluginId"].get<std::string>()) != 0 && params.contains ("meta") && params["meta"].is_object()
                && (params["meta"].value ("source", json()) == "agent" || params["meta"].value ("source", json()) == "mcp"))
                refuse ("UNSUPPORTED", "This plugin stopped the engine and was switched off for that. Whether to try it again is the user's to say.", { { "at", "/pluginId" } });

            // The same inside a batch, which is how an agent sends its edits
            if (method == "batch.apply" && ! fell.empty() && fromAi (params) && params.contains ("commands") && params["commands"].is_array())
                for (std::size_t i = 0; i < params["commands"].size(); ++i)
                {
                    const auto& one = params["commands"][i];

                    if (one.is_object() && one.value ("command", json()) == "plugin.bypass" && one.contains ("params") && one["params"].is_object()
                        && one["params"].value ("bypass", json()) == false && one["params"].contains ("pluginId") && one["params"]["pluginId"].is_string()
                        && fell.count (one["params"]["pluginId"].get<std::string>()) != 0)
                        refuse ("UNSUPPORTED", "Command " + std::to_string (i + 1) + " of the batch (plugin.bypass): This plugin stopped the engine and was switched off for that. "
                                               "Whether to try it again is the user's to say. None of the batch was applied.",
                                { { "at", "/commands/" + std::to_string (i) + "/params/pluginId" }, { "index", i } });
                }

            if (isEngineCommand (method) || forThirdParty (method, params))
            {
                const json result = engineCommand (method, params);
                return hasId ? text ({ { "jsonrpc", "2.0" }, { "id", id }, { "result", result } }) : std::string();
            }

            const auto outcome = project.execute (method, params);

            // The comparison was of the project that was open
            if (compared != nullptr && (outcome.opened || ! project.isOpen()))
                endCompared ("cancelled", "The project was closed.", false);

            if (measuring != nullptr && (outcome.opened || ! project.isOpen()))
                endMeasuring ("cancelled", "The project was closed.");

            // Another project: what was for listening to the one before is gone
            if (outcome.opened)
            {
                // A sound the engine made is made again when its file is gone, and is the same sound: a new file
                // with an old name is not a changed recording here
                for (const auto& asset : project.state()["assets"])
                    if (asset.contains ("made"))
                        host.sameSoundAgain (project.folder() / pathOf (asset["file"].get<std::string>()));

                listenSolo.clear();
                listenMute.clear();
                host.clearLoop();
                host.cancelStretching();
                switchOffFallen();
            }

            if (outcome.opened || outcome.changed)
                projectChanged();

            // Events first: when the one who asked gets its answer, its copy of the project is already up to date
            if (outcome.opened)
                event ("project.opened", { { "summary", project.summary() } });
            else if (outcome.changed)
                event ("project.changed", { { "fromRevision", outcome.fromRevision }, { "revision", outcome.revision }, { "patch", outcome.patch } });

            return hasId ? text ({ { "jsonrpc", "2.0" }, { "id", id }, { "result", outcome.result } }) : std::string();
        }
        catch (const CommandError& refusal)
        {
            json data = refusal.data;
            data["code"] = refusal.code;
            return hasId ? text ({ { "jsonrpc", "2.0" }, { "id", id },
                                   { "error", { { "code", refusal.code == "INVALID" ? invalidParams : refused }, { "message", refusal.message }, { "data", data } } } })
                         : std::string();
        }
        catch (const std::exception& fault)
        {
            // Anything else is a fault of the engine's own. It is answered like one: left to itself it would end
            // the engine, and everyone on the link with it.
            return hasId ? text ({ { "jsonrpc", "2.0" }, { "id", id },
                                   { "error", { { "code", refused }, { "message", std::string ("The engine found a fault of its own: ") + fault.what() }, { "data", { { "code", "INTERNAL" } } } } } })
                         : std::string();
        }
    }

    // For finding a fault, and only with the test door: the last things that went over the link
    if (method == "engine.trace")
        return hasId ? text ({ { "jsonrpc", "2.0" }, { "id", id }, { "result", { { "lines", Trace::the().last (60) } } } }) : std::string();

    // The app, after an engine went away by itself: the plugins the marks said it was inside
    if (method == "engine.fell")
    {
        if (! params.is_object() || ! params.contains ("plugins") || ! params["plugins"].is_array())
            return hasId ? error (id, invalidParams, "plugins is a list of plugin ids.") : std::string();

        fell.clear();

        for (const auto& one : params["plugins"])
            if (one.is_string())
                fell.insert (one.get<std::string>());

        return hasId ? text ({ { "jsonrpc", "2.0" }, { "id", id }, { "result", { { "plugins", fell } } } }) : std::string();
    }

    try
    {
        const json result = call (host, scanner, schemas.protocolVersion(), method, params);
        return hasId ? text ({ { "jsonrpc", "2.0" }, { "id", id }, { "result", result } }) : std::string();
    }
    catch (const Failure& failure)
    {
        return hasId ? error (id, failure.code, failure.message) : std::string();
    }
    catch (const std::exception& fault)
    {
        return hasId ? error (id, internalError, std::string ("The engine found a fault of its own: ") + fault.what()) : std::string();
    }
}

void Rpc::event (const std::string& name, json params)
{
    if (sendEvent)
        sendEvent (text ({ { "jsonrpc", "2.0" }, { "method", name }, { "params", std::move (params) } }));
}

std::vector<std::uint8_t> Rpc::meterFrame (const Meter& meter)
{
    std::vector<std::uint8_t> frame (4 + sizeof (double) + 2 * sizeof (float));
    std::memcpy (frame.data(), "GKM1", 4);
    std::memcpy (frame.data() + 4, &meter.seconds, sizeof (double));
    std::memcpy (frame.data() + 12, &meter.peakDb[0], sizeof (float));
    std::memcpy (frame.data() + 16, &meter.peakDb[1], sizeof (float));
    return frame;
}

std::vector<std::uint8_t> Rpc::levelsFrame (const Meter& meter)
{
    if (meter.trackPeakDb.empty())
        return {};

    const auto tracks = static_cast<std::uint32_t> (meter.trackPeakDb.size());
    const auto bands = meter.trackBandsDb.size() == meter.trackPeakDb.size() * static_cast<std::size_t> (std::max (0, meter.bands)) ? static_cast<std::uint32_t> (meter.bands) : 0u;
    std::vector<std::uint8_t> frame (16 + sizeof (float) * (tracks + static_cast<std::size_t> (tracks) * bands));
    std::memcpy (frame.data(), "GKL2", 4);
    std::memcpy (frame.data() + 4, &tracks, 4);
    std::memcpy (frame.data() + 8, &bands, 4);
    std::memcpy (frame.data() + 12, &meter.correlation, 4);
    std::memcpy (frame.data() + 16, meter.trackPeakDb.data(), sizeof (float) * tracks);

    if (bands > 0)
        std::memcpy (frame.data() + 16 + sizeof (float) * tracks, meter.trackBandsDb.data(), sizeof (float) * tracks * bands);

    return frame;
}

} // namespace gk
