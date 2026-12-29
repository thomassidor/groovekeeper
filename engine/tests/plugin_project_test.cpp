// Third-party plugins in a project: found by a scan that runs beside everything else, loaded into the song with their
// settings, switched off and set while it plays, left as a named place when they are not there, and saved when
// something is changed in their own window. The plugin is "GK Test Gain", built from tests/test_plugin: it halves
// the signal. Copies of it under other names misbehave on purpose.
#include "host.h"
#include "project.h"
#include "project_fixture.h"
#include "rpc.h"

#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cmath>
#include <regex>
#include <string>
#include <vector>

using namespace gkt;

namespace
{
    const fs::path builtPlugin = GK_TEST_PLUGIN_FILE, scanner = GK_ENGINE_PROGRAM;
    constexpr double rate = 48000.0;

    // A copy of the test plugin under another name. By its name it misbehaves: see tests/test_plugin.
    fs::path copyOfPlugin (const fs::path& folder, const std::string& name)
    {
        const auto copy = folder / (name + ".vst3");
        fs::create_directories (folder);
        fs::copy (builtPlugin, copy, fs::copy_options::recursive);

        // Without the description file a VST3 can carry, a scan has to run the plugin's code
        fs::remove (copy / "Contents" / "Resources" / "moduleinfo.json");

       #ifndef __APPLE__
        // On Windows and Linux the file inside is called what the bundle is called
        std::vector<fs::path> inside;

        for (const auto& entry : fs::recursive_directory_iterator (copy / "Contents"))
            if (entry.is_regular_file() && entry.path().stem() == builtPlugin.stem())
                inside.push_back (entry.path());

        for (const auto& file : inside)
            fs::rename (file, file.parent_path() / (name + file.extension().string()));
       #endif

        return copy;
    }

    template <typename Done>
    bool pumpUntil (gk::Host& host, Done&& done, double seconds = 60.0)
    {
        const auto until = std::chrono::steady_clock::now() + std::chrono::duration<double> (seconds);

        while (! done())
        {
            if (std::chrono::steady_clock::now() > until)
                return false;

            host.pump (20);
        }

        return true;
    }

    gk::AudioData tone (double seconds = 0.5)
    {
        gk::AudioData audio;
        audio.sampleRate = rate;
        audio.channels = 2;
        const auto frames = static_cast<long long> (seconds * rate);

        for (long long f = 0; f < frames; ++f)
            for (int side = 0; side < 2; ++side)
                audio.samples.push_back (static_cast<float> (std::sin (2.0 * 3.14159265358979323846 * 220.0 * static_cast<double> (f) / rate) * (side == 0 ? 0.5 : 0.25)));

        return audio;
    }

    // The largest difference between `got` and `original` times `gain`, over the whole of both
    double worst (const gk::AudioData& got, const gk::AudioData& original, double gain)
    {
        double w = got.samples.size() == original.samples.size() ? 0.0 : 99.0;

        for (std::size_t i = 0; i < original.samples.size() && i < got.samples.size(); ++i)
            w = std::max (w, std::abs (static_cast<double> (got.samples[i]) - gain * static_cast<double> (original.samples[i])));

        return w;
    }

    // A scan that runs beside everything else, waited for
    gk::ScanState scanAndWait (gk::Host& host, gk::ScanRequest request, int* reports = nullptr)
    {
        request.scanner = scanner;
        gk::ScanState last;
        bool over = false;

        const auto started = host.startScan (request, [&] (const gk::ScanState& state)
        {
            last = state;
            over = state.stage != gk::ScanState::Stage::running;

            if (reports != nullptr)
                ++*reports;
        });

        INFO (started.error);
        REQUIRE (started.ok);
        REQUIRE (pumpUntil (host, [&] { return over; }));
        host.pump (20);   // the scan lets go of itself when the loop comes round again
        CHECK_FALSE (host.scanning());
        return last;
    }

    // A project with one track that plays a tone, and an engine to hear it with
    struct Mix
    {
        explicit Mix (gk::Device device = gk::Device::none) : host (device), project (schemas, options())
        {
            run ("project.create", { { "folder", text (scratch.path / "song") }, { "name", "Song" } });
            const auto file = scratch.path / "in" / "tone.wav";
            fs::create_directories (file.parent_path());
            REQUIRE (host.writeAudio (file, sound).ok);
            const auto asset = run ("asset.import", { { "path", text (file) } })["asset"]["id"].get<std::string>();
            track = run ("track.create", { { "kind", "audio" }, { "name", "Tone" } })["track"]["id"].get<std::string>();
            run ("clip.add", { { "trackId", track }, { "assetId", asset }, { "at", { { "beats", 0 } } } });
            assetId = asset;
        }

        gk::ProjectOptions options()
        {
            gk::ProjectOptions o;
            o.probeAudio = [this] (const fs::path& file)
            {
                gk::AudioInfo info;

                if (const auto read = host.audioInfo (file, info); ! read.ok)
                    throw gk::CommandError { "UNSUPPORTED", read.error, { { "at", "/path" } } };

                return gk::AudioFileInfo { info.sampleRate, info.lengthSeconds, info.channels };
            };
            // What the engine's scans found, and what a test says was found on another computer
            o.scannedPlugins = [this]
            {
                auto listed = host.pluginLibrary();

                for (const auto& one : elsewhere)
                    listed["plugins"].push_back (one);

                return listed;
            };
            return o;
        }

        json run (const std::string& command, json params)
        {
            return project.execute (command, with (std::move (params), user)).result;
        }

        // The id of the one plugin in the file, found by a scan that is waited for
        std::string scan (const fs::path& file = builtPlugin)
        {
            gk::ScanReport report;
            const auto scanned = host.scanPlugins (file, scanner, 30.0, report);
            INFO (scanned.error);
            REQUIRE (scanned.ok);
            REQUIRE (report.found.size() == 1);
            return report.found.front().id;
        }

        std::string insert (const std::string& scannedId, const std::string& onTrack = {})
        {
            return run ("plugin.insert", { { "trackId", onTrack.empty() ? track : onTrack }, { "type", "vst3" }, { "plugin", scannedId } })["plugin"]["id"].get<std::string>();
        }

        gk::AudioData render (gk::Show how = gk::Show::asNeeded)
        {
            problems.clear();
            const auto shown = host.showProject (project.state(), project.folder(), problems, how, &lastShown);
            INFO (shown.error);
            REQUIRE (shown.ok);

            for (const auto& problem : problems)
                UNSCOPED_INFO (problem);

            const auto file = scratch.path / ("render " + std::to_string (++renders) + ".wav");
            const auto rendered = host.renderLoaded (file);
            INFO (rendered.error);
            REQUIRE (rendered.ok);
            gk::AudioData audio;
            REQUIRE (host.readAudio (file, audio).ok);
            return audio;
        }

        const gk::Schemas& schemas = gkt::sharedSchemas();
        Scratch scratch;
        gk::Host host;
        std::vector<json> elsewhere;
        gk::ProjectHost project;
        const gk::AudioData sound = tone();
        std::string track, assetId;
        std::vector<std::string> problems;
        gk::Shown lastShown;
        int renders = 0;
    };

    bool contains (const std::string& text, const std::string& part)
    {
        return text.find (part) != std::string::npos;
    }
}

TEST_CASE ("a scan beside everything else: the good plugin is found, the one that dies and the one that hangs end on the blocklist, and the scan finishes")
{
    Scratch scratch;
    const auto folder = scratch.path / "plugins";
    const auto good = copyOfPlugin (folder, "GK Good"), dies = copyOfPlugin (folder, "GK Dies"), hangs = copyOfPlugin (folder, "GK Hangs");
    const auto kept = scratch.path / "settings" / "plugins.json";

    gk::ScanRequest request;
    request.places = { folder };
    request.timeoutSeconds = 2.0;

    const auto reasonFor = [] (const json& listed, const fs::path& file)
    {
        for (const auto& one : listed["blocked"])
            if (fs::path (std::u8string (reinterpret_cast<const char8_t*> (one["file"].get<std::string>().c_str()))).filename() == file.filename())
                return one["reason"].get<std::string>();

        return std::string();
    };

    {
        gk::Host host;
        REQUIRE (host.usePluginLibrary (kept).ok);
        CHECK (host.pluginLibrary() == json { { "plugins", json::array() }, { "blocked", json::array() } });

        // The engine's thread goes on while the scan runs: this counts what it got done meanwhile
        int reports = 0, turns = 0;
        std::function<void()> turn = [&] { ++turns; };
        host.post (turn);
        const auto began = std::chrono::steady_clock::now();
        const auto first = scanAndWait (host, request, &reports);
        const auto took = std::chrono::duration<double> (std::chrono::steady_clock::now() - began).count();

        CHECK (first.stage == gk::ScanState::Stage::done);
        CHECK (first.progress == 1.0);
        CHECK (first.looked == 3);
        CHECK (first.found == 1);
        CHECK (first.blocked == 2);
        CHECK (first.skipped == 0);
        CHECK (first.warning.empty());
        CHECK (reports > 5);      // told as it went, ten times a second
        CHECK (turns == 1);
        CHECK (took >= 2.0);      // the one that hangs was given its time
        CHECK (took < 30.0);

        const auto listed = host.pluginLibrary();
        REQUIRE (listed["plugins"].size() == 1);
        CHECK (listed["plugins"][0]["name"] == "GK Test Gain");
        CHECK (listed["plugins"][0]["maker"] == "Groovekeeper");
        CHECK (listed["plugins"][0]["format"] == "vst3");
        CHECK (contains (listed["plugins"][0]["file"].get<std::string>(), "GK Good.vst3"));
        REQUIRE (listed["blocked"].size() == 2);
        CHECK (contains (reasonFor (listed, dies), "stopped without a result"));
        CHECK (contains (reasonFor (listed, hangs), "did not answer within 2 seconds"));
        CHECK_FALSE (listed["blocked"][0]["since"].get<std::string>().empty());

        // Again: the two on the blocklist are not opened, and nobody waits for the one that hangs
        const auto againBegan = std::chrono::steady_clock::now();
        const auto again = scanAndWait (host, request);
        CHECK (again.looked == 1);
        CHECK (again.found == 1);
        CHECK (again.blocked == 0);
        CHECK (again.skipped == 2);
        CHECK (std::chrono::duration<double> (std::chrono::steady_clock::now() - againBegan).count() < took);
        CHECK (host.pluginLibrary() == listed);

        // A file that has changed since gets another try, and is blocked again if it does the same
        { std::ofstream (dies / "Contents" / "a note.txt") << "changed"; }
        const auto changed = scanAndWait (host, request);
        CHECK (changed.looked == 2);
        CHECK (changed.blocked == 1);
        CHECK (changed.skipped == 1);
        CHECK (host.pluginLibrary()["blocked"].size() == 2);

        // Asked to retry, all of them are opened
        request.retry = true;
        const auto retried = scanAndWait (host, request);
        CHECK (retried.looked == 3);
        CHECK (retried.blocked == 2);
        CHECK (retried.skipped == 0);
        CHECK (host.pluginLibrary()["plugins"].size() == 1);
        request.retry = false;

        // And the engine still works
        CHECK (host.versions() == "Tracktion Engine 3.2.0, JUCE 8.0.6");
    }

    SECTION ("what was found is kept for the next run of the engine, which can load the plugin without a scan")
    {
        Mix mix;
        REQUIRE (mix.host.usePluginLibrary (kept).ok);
        const auto listed = mix.host.pluginLibrary();
        REQUIRE (listed["plugins"].size() == 1);
        CHECK (listed["blocked"].size() == 2);

        mix.insert (listed["plugins"][0]["id"].get<std::string>());
        CHECK (worst (mix.render(), mix.sound, 0.5) < 1.0e-6);
        CHECK (mix.problems.empty());
    }

    SECTION ("a plugin file that is gone is forgotten, on the blocklist or not")
    {
        std::error_code ignored;
        fs::remove_all (good, ignored);
        REQUIRE_FALSE (fs::exists (good));
        gk::Host host;
        REQUIRE (host.usePluginLibrary (kept).ok);
        CHECK (host.pluginLibrary()["plugins"].empty());
        CHECK (host.pluginLibrary()["blocked"].size() == 2);
    }

    SECTION ("a scan that is cancelled ends soon, keeps what it found, and blames nothing it was looking at")
    {
        gk::Host host;
        request.places = { good, hangs };
        request.timeoutSeconds = 60.0;
        request.scanner = scanner;
        gk::ScanState last;
        bool over = false;
        REQUIRE (host.startScan (request, [&] (const gk::ScanState& state) { last = state; over = state.stage != gk::ScanState::Stage::running; }).ok);
        CHECK (host.scanning());
        CHECK_FALSE (host.startScan (request, {}).ok);   // one at a time

        REQUIRE (pumpUntil (host, [&] { return last.looked == 1; }));   // the good one is done, the one that hangs is being looked at
        const auto began = std::chrono::steady_clock::now();
        host.cancelScan();
        REQUIRE (pumpUntil (host, [&] { return over; }, 15.0));
        CHECK (std::chrono::duration<double> (std::chrono::steady_clock::now() - began).count() < 5.0);
        CHECK (last.stage == gk::ScanState::Stage::cancelled);
        CHECK (last.found == 1);
        CHECK (last.blocked == 0);
        CHECK (host.pluginLibrary()["plugins"].size() == 1);
        CHECK (host.pluginLibrary()["blocked"].empty());
    }

    SECTION ("what can't be scanned is said before anything starts")
    {
        gk::Host host;
        gk::ScanRequest bad = request;
        bad.scanner = scanner;
        bad.places = { scratch.path / "no such folder" };
        CHECK (contains (host.startScan (bad, {}).error, "does not exist"));
        bad.places = { folder };
        bad.timeoutSeconds = 0.5;
        CHECK (contains (host.startScan (bad, {}).error, "between 1 and 600 seconds"));
        bad.timeoutSeconds = 2.0;
        bad.scanner = scratch.path / "no such program";
        CHECK (host.startScan (bad, {}).error == "This engine has no scanner program.");
        CHECK_FALSE (host.scanning());
    }
}

TEST_CASE ("a third-party plugin on a track is heard, switched off it is not, and its settings are the project's")
{
    // With the clock as its output the engine asks the song for sound all the time, as it does in the app: a plugin
    // takes what is moved in its window with its next block
    Mix mix (gk::Device::clock);
    const auto scanned = mix.scan();
    const auto plugin = mix.insert (scanned);

    struct Saved
    {
        std::string id, file;
        long long bytes;
    };

    std::vector<Saved> saved;
    mix.host.onPluginState ([&] (const std::string& id, const std::string& file, long long bytes) { saved.push_back ({ id, file, bytes }); });

    // As it comes, it halves what passes through it
    CHECK (worst (mix.render(), mix.sound, 0.5) < 1.0e-6);
    CHECK (mix.problems.empty());
    CHECK (mix.lastShown.rebuilt);
    CHECK (mix.host.pluginsNotLoaded() == 0);

    SECTION ("switched off and on again where it stands")
    {
        mix.run ("plugin.bypass", { { "pluginId", plugin }, { "bypass", true } });
        CHECK (worst (mix.render(), mix.sound, 1.0) < 1.0e-6);
        CHECK_FALSE (mix.lastShown.rebuilt);

        mix.run ("plugin.bypass", { { "pluginId", plugin }, { "bypass", false } });
        CHECK (worst (mix.render(), mix.sound, 0.5) < 1.0e-6);
        CHECK_FALSE (mix.lastShown.rebuilt);

        // Built anew while it is switched off, it is still off
        mix.run ("plugin.bypass", { { "pluginId", plugin }, { "bypass", true } });
        CHECK (worst (mix.render (gk::Show::afresh), mix.sound, 1.0) < 1.0e-6);
    }

    SECTION ("what is changed in its window is written into the project folder and told, once")
    {
        gk::PluginWindow window;
        REQUIRE (mix.host.showPluginWindow (plugin, true, window).ok);
        CHECK (window.showing);
        CHECK (window.title == "GK Test Gain");
        CHECK (mix.host.pluginWindowShowing (plugin));

        // Nothing was touched: nothing is told
        mix.host.savePluginStates();
        CHECK (saved.empty());

        REQUIRE (mix.host.pokePlugin (plugin, 0, 0.25).ok);
        mix.host.pump (50);
        mix.host.savePluginStates();
        REQUIRE (saved.size() == 1);
        CHECK (saved[0].id == plugin);
        CHECK (std::regex_match (saved[0].file, std::regex ("plugin-state/" + plugin + "-[0-9a-f]{16}\\.bin")));
        const auto file = mix.project.folder() / fs::path (saved[0].file);
        REQUIRE (fs::is_regular_file (file));
        CHECK (static_cast<long long> (fs::file_size (file)) == saved[0].bytes);
        CHECK (saved[0].bytes > 0);

        // Asked again, there is nothing new
        mix.host.savePluginStates();
        CHECK (saved.size() == 1);

        // The project takes it, as the engine's own command does. The plugin holds it already: nothing is built or loaded
        const json state = { { "file", saved[0].file }, { "bytes", saved[0].bytes } };
        mix.run ("plugin.setState", { { "pluginId", plugin }, { "state", state } });
        CHECK (worst (mix.render(), mix.sound, 0.25) < 1.0e-6);
        CHECK_FALSE (mix.lastShown.rebuilt);
        CHECK (mix.host.pluginWindowShowing (plugin));

        // Undone where it stands: as it came, with the window still open, and that is not taken for a change by hand
        mix.run ("history.undo", json::object());
        CHECK (worst (mix.render(), mix.sound, 0.5) < 1.0e-6);
        CHECK_FALSE (mix.lastShown.rebuilt);
        double stands = 0;
        REQUIRE (mix.host.pluginParameter (plugin, 0, stands).ok);
        CHECK (std::abs (stands - 0.5) < 1.0e-6);
        mix.host.pump (50);
        mix.host.savePluginStates();
        CHECK (saved.size() == 1);

        mix.run ("history.redo", json::object());
        CHECK (worst (mix.render(), mix.sound, 0.25) < 1.0e-6);
        CHECK_FALSE (mix.lastShown.rebuilt);
        mix.host.pump (50);
        mix.host.savePluginStates();
        CHECK (saved.size() == 1);

        // Built anew, it is made with its settings, and its window is opened again
        CHECK (worst (mix.render (gk::Show::afresh), mix.sound, 0.25) < 1.0e-6);
        CHECK (mix.lastShown.rebuilt);
        CHECK (mix.host.pluginWindowShowing (plugin));
        mix.host.savePluginStates();
        CHECK (saved.size() == 1);

        // The same value again by hand is the same settings: the file is there, and it is told as a change from
        // what the project holds only if it is one
        REQUIRE (mix.host.pokePlugin (plugin, 0, 0.75).ok);
        mix.host.pump (50);
        REQUIRE (mix.host.showPluginWindow (plugin, false, window).ok);   // closing the window saves what was changed in it
        CHECK_FALSE (window.showing);
        REQUIRE (saved.size() == 2);
        CHECK (saved[1].file != saved[0].file);

        // With the window closed, nothing that moves in the plugin is followed
        REQUIRE (mix.host.pokePlugin (plugin, 0, 0.1).ok);
        mix.host.pump (50);
        mix.host.savePluginStates();
        CHECK (saved.size() == 2);
    }

    SECTION ("another engine opens the project and plays the plugin with its settings; a render does too")
    {
        gk::PluginWindow window;
        REQUIRE (mix.host.showPluginWindow (plugin, true, window).ok);
        REQUIRE (mix.host.pokePlugin (plugin, 0, 0.25).ok);
        mix.host.pump (50);
        mix.host.savePluginStates();
        REQUIRE (saved.size() == 1);
        mix.run ("plugin.setState", { { "pluginId", plugin }, { "state", { { "file", saved[0].file }, { "bytes", saved[0].bytes } } } });

        {
            gk::Host other;
            gk::ScanReport report;
            REQUIRE (other.scanPlugins (builtPlugin, scanner, 30.0, report).ok);
            std::vector<std::string> problems;
            REQUIRE (other.showProject (mix.project.state(), mix.project.folder(), problems).ok);
            CHECK (problems.empty());
            const auto file = mix.scratch.path / "other.wav";
            REQUIRE (other.renderLoaded (file).ok);
            gk::AudioData audio;
            REQUIRE (other.readAudio (file, audio).ok);
            CHECK (worst (audio, mix.sound, 0.25) < 1.0e-6);
        }

        // The render is a build of its own, with a plugin of its own, made from the project
        gk::RenderRequest request;
        request.destination = mix.scratch.path / "mix.wav";
        bool done = false;
        std::vector<std::string> problems;
        REQUIRE (mix.host.startRender (mix.project.state(), mix.project.folder(), request, [&] (const gk::RenderState& state) { done = state.stage == gk::RenderState::Stage::done; }, problems).ok);
        REQUIRE (pumpUntil (mix.host, [&] { return done; }));
        gk::AudioData audio;
        REQUIRE (mix.host.readAudio (request.destination, audio).ok);
        CHECK (worst (audio, mix.sound, 0.25) < 1.0e-6);
        CHECK (problems.empty());
        CHECK (mix.host.pluginWindowShowing (plugin));   // and the one that is shown was left alone

        // A state file that is gone: said, and the plugin plays as it comes
        mix.host.showPluginWindow (plugin, false, window);
        fs::remove (mix.project.folder() / fs::path (saved[0].file));
        CHECK (worst (mix.render (gk::Show::afresh), mix.sound, 0.5) < 1.0e-6);
        REQUIRE (mix.problems.size() == 1);
        CHECK (contains (mix.problems[0], "The settings of \"GK Test Gain\" are not in the project folder"));
        CHECK (contains (mix.problems[0], "It plays as it comes."));
    }

    SECTION ("two of the same plugin keep their own settings, and one can sit on the master")
    {
        const auto second = mix.insert (scanned, mix.project.state()["tracks"].back()["id"].get<std::string>());
        CHECK (worst (mix.render(), mix.sound, 0.25) < 1.0e-6);   // half of a half

        gk::PluginWindow window;
        REQUIRE (mix.host.showPluginWindow (second, true, window).ok);
        REQUIRE (mix.host.pokePlugin (second, 0, 1.0).ok);
        mix.host.pump (50);
        mix.host.savePluginStates();
        REQUIRE (saved.size() == 1);
        CHECK (saved[0].id == second);
        mix.run ("plugin.setState", { { "pluginId", second }, { "state", { { "file", saved[0].file }, { "bytes", saved[0].bytes } } } });
        CHECK (worst (mix.render(), mix.sound, 0.5) < 1.0e-6);

        // Taken off, the first one is what is left; brought back by undo, it has its settings again
        mix.run ("plugin.remove", { { "pluginId", second } });
        CHECK (worst (mix.render(), mix.sound, 0.5) < 1.0e-6);
        CHECK (mix.lastShown.rebuilt);
        CHECK_FALSE (mix.host.pluginWindowShowing (second));
        mix.run ("plugin.remove", { { "pluginId", plugin } });
        CHECK (worst (mix.render(), mix.sound, 1.0) < 1.0e-6);
        mix.run ("history.undo", json::object());
        mix.run ("history.undo", json::object());
        mix.run ("plugin.remove", { { "pluginId", plugin } });
        CHECK (worst (mix.render(), mix.sound, 1.0) < 1.0e-6);    // the second one, at full level, alone
    }
}

TEST_CASE ("a plugin that is not on this computer leaves its place: the rest sounds, and it is named")
{
    Mix mix;
    mix.elsewhere = { { { "id", "VST3-No Such Plugin-1a2b3c4d-5e6f7a8b" }, { "name", "No Such Plugin" }, { "maker", "Nobody & Sons" }, { "format", "vst3" }, { "file", "/elsewhere/No Such Plugin.vst3" } },
                      { { "id", "VST3-GK Test Gain-0-0" }, { "name", "GK Test Gain" }, { "maker", "Groovekeeper" }, { "format", "vst3" }, { "file", "/elsewhere/GK Test Gain.vst3" } } };

    SECTION ("one that no scan here found")
    {
        const auto plugin = mix.insert ("VST3-No Such Plugin-1a2b3c4d-5e6f7a8b");
        CHECK (worst (mix.render(), mix.sound, 1.0) < 1.0e-6);
        REQUIRE (mix.problems.size() == 1);
        CHECK (mix.problems[0] == "The plugin \"No Such Plugin\" by Nobody & Sons, which is on \"Tone\", is not among the plugins found on this computer. The sound passes it unchanged.");
        CHECK (mix.host.pluginsNotLoaded() == 1);

        gk::PluginWindow window;
        const auto opened = mix.host.showPluginWindow (plugin, true, window);
        CHECK_FALSE (opened.ok);
        CHECK (contains (opened.error, "is not among the plugins found on this computer"));

        // It stays in the project as it was, and what is changed beside it is changed where it stands
        mix.run ("track.setVolume", { { "trackId", mix.track }, { "volumeDb", -6.0 } });
        CHECK (worst (mix.render(), mix.sound, std::pow (10.0, -6.0 / 20.0)) < 1.0e-5);
        CHECK_FALSE (mix.lastShown.rebuilt);
        CHECK (mix.problems.size() == 1);
        CHECK (mix.project.state()["tracks"][0]["plugins"][0]["plugin"]["name"] == "No Such Plugin");
    }

    SECTION ("the same plugin, found in another place than where the project was made, is taken by its name and maker")
    {
        mix.insert ("VST3-GK Test Gain-0-0");
        CHECK (worst (mix.render(), mix.sound, 1.0) < 1.0e-6);
        CHECK (mix.host.pluginsNotLoaded() == 1);

        // A scan finds it: built anew, the song has it
        mix.scan();
        CHECK (worst (mix.render (gk::Show::afresh), mix.sound, 0.5) < 1.0e-6);
        CHECK (mix.problems.empty());
        CHECK (mix.host.pluginsNotLoaded() == 0);
    }
}

TEST_CASE ("a plugin that is late is made up for, switched on or off")
{
    Mix mix;
    const auto late = mix.scan (copyOfPlugin (mix.scratch.path / "plugins", "GK Late"));
    const auto plugin = mix.insert (late);

    // Alone on its track: half the level, and on the sample
    CHECK (worst (mix.render(), mix.sound, 0.5) < 1.0e-6);

    // Beside a track without it: the two are in step
    const auto beside = mix.run ("track.create", { { "kind", "audio" }, { "name", "Beside" } })["track"]["id"].get<std::string>();
    mix.run ("clip.add", { { "trackId", beside }, { "assetId", mix.assetId }, { "at", { { "beats", 0 } } } });
    CHECK (worst (mix.render(), mix.sound, 1.5) < 1.0e-6);

    // Switched off where it stands, it is as late as before, and still made up for
    mix.run ("plugin.bypass", { { "pluginId", plugin }, { "bypass", true } });
    CHECK (worst (mix.render(), mix.sound, 2.0) < 1.0e-6);
    CHECK_FALSE (mix.lastShown.rebuilt);
}

namespace
{
    // The engine's commands, as a client sends them
    struct Link
    {
        Link() : rpc (host, scanner)
        {
            rpc.onEvent ([this] (std::string event) { events.push_back (json::parse (event)); });
        }

        json call (const std::string& method, json params = json::object(), const json& meta = user)
        {
            params["meta"] = meta;
            return json::parse (rpc.handle (json { { "jsonrpc", "2.0" }, { "id", ++asked }, { "method", method }, { "params", std::move (params) } }.dump()));
        }

        // The result, which has to be one
        json ok (const std::string& method, json params = json::object(), const json& meta = user)
        {
            const auto answer = call (method, std::move (params), meta);
            INFO (method << ": " << answer.dump());
            REQUIRE (answer.contains ("result"));
            return answer["result"];
        }

        // The refusal's data, with its code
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
            REQUIRE (pumpUntil (host, [&] { job = ok ("job.status", { { "jobId", jobId } })["job"]; return job["stage"] != "running"; }));
            host.pump (20);
            return job;
        }

        int count (const std::string& eventName) const
        {
            int n = 0;

            for (const auto& event : events)
                n += event["method"] == eventName ? 1 : 0;

            return n;
        }

        Scratch scratch;
        gk::Host host;
        gk::Rpc rpc;
        std::vector<json> events;
        int asked = 0;
    };
}

TEST_CASE ("third-party plugins by command: the scan is a job, the window opens, and what is changed in it becomes a command of the user")
{
    Link link;
    const auto folder = link.scratch.path / "plugins";
    copyOfPlugin (folder, "GK Good");
    copyOfPlugin (folder, "GK Dies");
    const auto& schemas = sharedSchemas();

    CHECK (link.ok ("plugin.list")["plugins"].empty());

    // --- the scan ---
    const auto relative = link.refused ("plugin.scan", { { "folders", { "plugins" } } });
    CHECK (relative["code"] == "INVALID");
    CHECK (relative["at"] == "/folders/0");
    const auto missing = link.refused ("plugin.scan", { { "folders", { text (link.scratch.path / "nowhere") } } });
    CHECK (missing["code"] == "NOT_FOUND");
    const auto notTheirs = link.refused ("plugin.scan", { { "folders", { text (folder) } } }, agent);
    CHECK (notTheirs["code"] == "UNSUPPORTED");
    CHECK (notTheirs["at"] == "/folders");

    const auto started = link.ok ("plugin.scan", { { "folders", { text (folder) } }, { "timeoutSeconds", 20 } });
    CHECK_FALSE (schemas.checkResult ("plugin.scan", started).has_value());
    CHECK (started["job"]["kind"] == "scan");
    CHECK (started["job"]["stage"] == "running");
    const auto jobId = started["job"]["id"].get<std::string>();

    const auto busy = link.refused ("plugin.scan", { { "folders", { text (folder) } } });
    CHECK (busy["code"] == "BUSY");
    CHECK (busy["jobId"] == jobId);

    const auto job = link.waitFor (jobId);
    CHECK (job["stage"] == "done");
    CHECK (job["progress"] == 1.0);
    CHECK (job["scan"] == json { { "looked", 2 }, { "found", 1 }, { "blocked", 1 }, { "skipped", 0 } });
    CHECK (link.count ("job.progress") >= 1);
    CHECK (link.events.back()["params"]["job"]["stage"] == "done");

    const auto listed = link.ok ("plugin.list");
    CHECK_FALSE (schemas.checkResult ("plugin.list", listed).has_value());
    REQUIRE (listed["plugins"].size() == 1);
    REQUIRE (listed["blocked"].size() == 1);
    CHECK (contains (listed["blocked"][0]["file"].get<std::string>(), "GK Dies.vst3"));
    const auto scanned = listed["plugins"][0]["id"].get<std::string>();

    // --- on a track ---
    link.ok ("project.create", { { "folder", text (link.scratch.path / "song") }, { "name", "Song" } });
    const auto file = link.scratch.path / "tone.wav";
    REQUIRE (link.host.writeAudio (file, tone()).ok);
    const auto asset = link.ok ("asset.import", { { "path", text (file) } })["asset"]["id"].get<std::string>();
    const auto track = link.ok ("track.create", { { "kind", "audio" }, { "name", "Tone" } })["track"]["id"].get<std::string>();
    link.ok ("clip.add", { { "trackId", track }, { "assetId", asset }, { "at", { { "beats", 0 } } } });
    const auto eq = link.ok ("plugin.insert", { { "trackId", track }, { "type", "eq" } })["plugin"]["id"].get<std::string>();
    const auto plugin = link.ok ("plugin.insert", { { "trackId", track }, { "type", "vst3" }, { "plugin", scanned } }, agent)["plugin"]["id"].get<std::string>();
    CHECK (link.ok ("transport.get")["warnings"].empty());

    // --- its window ---
    CHECK (link.refused ("plugin.openWindow", { { "pluginId", "plg_000000000000" } })["code"] == "NOT_FOUND");
    const auto bundled = link.refused ("plugin.openWindow", { { "pluginId", eq } });
    CHECK (bundled["code"] == "INVALID");
    CHECK (contains (bundled["message"].get<std::string>(), "plugin.setParameters"));

    const auto opened = link.ok ("plugin.openWindow", { { "pluginId", plugin } }, agent);
    CHECK_FALSE (schemas.checkResult ("plugin.openWindow", opened).has_value());
    CHECK (opened["window"]["open"] == true);
    CHECK (opened["window"]["title"] == "GK Test Gain");
    CHECK (opened["window"]["width"].get<int>() > 50);

    // --- a hand in the window ---
    const auto revision = link.rpc.projectHost().state()["revision"].get<long long>();
    REQUIRE (link.host.pokePlugin (plugin, 0, 0.25).ok);
    link.host.pump (50);
    link.events.clear();
    link.ok ("transport.get");   // any command: what the hand did comes first
    REQUIRE (link.count ("project.changed") == 1);
    const auto& project = link.rpc.projectHost().state();
    CHECK (project["revision"] == revision + 1);
    const auto state = project["tracks"][0]["plugins"][1]["state"];
    REQUIRE (state.is_object());
    CHECK (std::regex_match (state["file"].get<std::string>(), std::regex ("plugin-state/" + plugin + "-[0-9a-f]{16}\\.bin")));
    CHECK (static_cast<long long> (fs::file_size (link.scratch.path / "song" / fs::path (state["file"].get<std::string>()))) == state["bytes"].get<long long>());

    // It is in the log as the user's, and can be undone like anything else
    const auto log = gk::ProjectHost::readLog (link.scratch.path / "song");
    REQUIRE_FALSE (log.empty());
    CHECK (log.back()["command"] == "plugin.setState");
    CHECK (log.back()["params"]["meta"]["source"] == "user");
    CHECK (log.back()["params"]["pluginId"] == plugin);

    link.events.clear();
    link.ok ("history.undo");
    link.host.pump (100);
    double stands = 0;
    REQUIRE (link.host.pluginParameter (plugin, 0, stands).ok);
    CHECK (std::abs (stands - 0.5) < 1.0e-6);
    CHECK (link.rpc.projectHost().state()["tracks"][0]["plugins"][1]["state"].is_null());
    link.ok ("transport.get");
    link.host.pump (100);
    link.ok ("transport.get");
    CHECK (link.count ("project.changed") == 1);   // the undo, and nothing the engine made of it

    link.ok ("history.redo");
    link.host.pump (100);
    REQUIRE (link.host.pluginParameter (plugin, 0, stands).ok);
    CHECK (std::abs (stands - 0.25) < 1.0e-6);
    CHECK (link.host.pluginWindowShowing (plugin));

    // The agent can't set what it can't see yet, and is told where it is set
    const auto parameters = link.refused ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", { { "gain", 1 } } } }, agent);
    CHECK (parameters["code"] == "UNSUPPORTED");
    CHECK (contains (parameters["message"].get<std::string>(), "plugin.openWindow"));

    const auto closed = link.ok ("plugin.openWindow", { { "pluginId", plugin }, { "open", false } });
    CHECK (closed["window"]["open"] == false);
    CHECK_FALSE (link.host.pluginWindowShowing (plugin));

    // --- a scan that is cancelled ---
    copyOfPlugin (folder, "GK Hangs");
    const auto second = link.ok ("plugin.scan", { { "folders", { text (folder / "GK Hangs.vst3") } }, { "timeoutSeconds", 120 } })["job"]["id"].get<std::string>();
    link.host.pump (300);
    CHECK (link.ok ("job.cancel", { { "jobId", second } })["job"]["id"] == second);
    const auto cancelled = link.waitFor (second);
    CHECK (cancelled["stage"] == "cancelled");
    CHECK (cancelled["scan"]["blocked"] == 0);
    CHECK (link.ok ("plugin.list")["blocked"].size() == 1);
}

TEST_CASE ("a project that waits for a plugin gets it when a scan finds it")
{
    Link link;

    // Made where the plugin was known, in another place than here
    {
        gk::ProjectOptions options;
        options.probeAudio = [&] (const fs::path& file)
        {
            gk::AudioInfo info;
            REQUIRE (link.host.audioInfo (file, info).ok);
            return gk::AudioFileInfo { info.sampleRate, info.lengthSeconds, info.channels };
        };
        options.scannedPlugins = [] { return json { { "plugins", json::array ({ { { "id", "VST3-GK Test Gain-0-0" }, { "name", "GK Test Gain" }, { "maker", "Groovekeeper" }, { "format", "vst3" }, { "file", "/elsewhere" } } }) } }; };
        gk::ProjectHost made (sharedSchemas(), options);
        made.execute ("project.create", with ({ { "folder", text (link.scratch.path / "song") }, { "name", "Song" } }, user));
        const auto file = link.scratch.path / "tone.wav";
        REQUIRE (link.host.writeAudio (file, tone()).ok);
        const auto asset = made.execute ("asset.import", with ({ { "path", text (file) } }, user)).result["asset"]["id"];
        const auto track = made.execute ("track.create", with ({ { "kind", "audio" }, { "name", "Tone" } }, user)).result["track"]["id"];
        made.execute ("clip.add", with ({ { "trackId", track }, { "assetId", asset }, { "at", { { "beats", 0 } } } }, user));
        made.execute ("plugin.insert", with ({ { "trackId", track }, { "type", "vst3" }, { "plugin", "VST3-GK Test Gain-0-0" } }, user));
    }

    link.ok ("project.open", { { "folder", text (link.scratch.path / "song") } });
    const auto before = link.ok ("transport.get");
    REQUIRE (before["warnings"].size() == 1);
    CHECK (contains (before["warnings"][0].get<std::string>(), "is not among the plugins found on this computer"));
    const auto plugin = link.rpc.projectHost().state()["tracks"][0]["plugins"][0]["id"].get<std::string>();
    const auto noWindow = link.refused ("plugin.openWindow", { { "pluginId", plugin } });
    CHECK (noWindow["code"] == "UNSUPPORTED");
    CHECK (contains (noWindow["message"].get<std::string>(), "is not among the plugins found on this computer"));

    link.events.clear();
    const auto job = link.waitFor (link.ok ("plugin.scan", { { "folders", { text (builtPlugin) } } })["job"]["id"].get<std::string>());
    CHECK (job["stage"] == "done");
    CHECK (job["scan"]["found"] == 1);
    CHECK (link.count ("transport.changed") >= 1);
    CHECK (link.ok ("transport.get")["warnings"].empty());
    CHECK (link.ok ("plugin.openWindow", { { "pluginId", plugin } })["window"]["open"] == true);
}
