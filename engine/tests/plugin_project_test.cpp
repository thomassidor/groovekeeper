// Third-party plugins in a project: found by a scan that runs beside everything else, loaded into the song with their
// settings, switched off and set while it plays, left as a named place when they are not there, and saved when
// something is changed in their own window. The plugin is "GK Test Gain", built from tests/test_plugin: it halves
// the signal. Copies of it under other names misbehave on purpose.
#include "host.h"
#include "plugin_library.h"
#include "project.h"
#include "project_fixture.h"
#include "rpc.h"

#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <iterator>
#include <regex>
#include <string>
#include <vector>

using namespace gkt;

namespace
{
    const fs::path builtPlugin = GK_TEST_PLUGIN_FILE, scanner = GK_ENGINE_PROGRAM;
    constexpr double rate = 48000.0;

    // A kept list of three made-up plugins, as a scan would have left them: an instrument and two effects. Nothing
    // is loaded for it. Gives the list's file.
    fs::path madeUpKinds (const fs::path& settings)
    {
        fs::create_directories (settings);
        const auto entry = [&] (const std::string& name, const std::string& category, bool instrument)
        {
            const auto file = settings / (name + ".vst3");
            { std::ofstream (file) << "a plugin"; }
            const auto utf8 = file.u8string();
            const std::string path (utf8.begin(), utf8.end());
            const std::string description = "<PLUGIN name=\"" + name + "\" format=\"VST3\" category=\"" + category + "\" manufacturer=\"Nobody &amp; Sons\" version=\"1\" file=\"" + path
                                            + "\" uniqueId=\"1\" isInstrument=\"" + (instrument ? "1" : "0") + "\" fileTime=\"0\" infoUpdateTime=\"0\" numInputs=\"2\" numOutputs=\"2\" isShell=\"0\" hasARAExtension=\"0\" uid=\"1\"/>";
            return std::pair<std::string, json> { path, { { "stamp", gk::PluginLibrary::stampOf (file) },
                                                          { "plugins", json::array ({ { { "id", "VST3-" + name + "-1-1" }, { "name", name }, { "maker", "Nobody & Sons" }, { "description", description }, { "parameters", 0 } } }) } } };
        };
        json files = json::object();

        for (const auto& [path, one] : { entry ("Made Up Keys", "Instrument|Synth", true), entry ("Made Up Squash", "Fx|EQ|Dynamics", false), entry ("Made Up Plain", "Fx", false) })
            files[path] = one;

        { std::ofstream (settings / "plugins.json", std::ios::binary) << json { { "version", 3 }, { "files", files }, { "blocked", json::object() }, { "choices", json::object() } }.dump(); }
        return settings / "plugins.json";
    }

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

// A plugin takes a change with its next block of sound, and a slow machine gives it that late (GitHub's macOS
// machines): asks until what was changed by hand has been written and told, for two seconds at most.
template <typename Mix, typename Saved>
static void saveWhenTaken (Mix& mix, const Saved& saved, std::size_t want)
{
    for (int tries = 0; tries < 40 && saved.size() < want; ++tries)
    {
        mix.host.pump (50);
        mix.host.savePluginStates();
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
        CHECK (listed["plugins"][0]["kind"] == "effect");       // it says "Fx|Tools" of itself
        CHECK (listed["plugins"][0]["category"] == "Tools");
        CHECK (listed["plugins"][0]["aiMayLook"] == false);
        CHECK (listed["plugins"][0]["listened"] == false);
        CHECK_FALSE (sharedSchemas().checkResult ("plugin.list", { { "effects", json::array() }, { "plugins", listed["plugins"] }, { "blocked", listed["blocked"] } }).has_value());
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

    SECTION ("the list says which plugins are instruments, from what each says of itself")
    {
        gk::Host host;
        REQUIRE (host.usePluginLibrary (madeUpKinds (scratch.path / "kinds")).ok);
        const auto listed = host.pluginLibrary();
        REQUIRE (listed["plugins"].size() == 3);
        CHECK (listed["plugins"][0]["name"] == "Made Up Keys");
        CHECK (listed["plugins"][0]["kind"] == "instrument");
        CHECK (listed["plugins"][0]["category"] == "Synth");
        CHECK (listed["plugins"][1]["kind"] == "effect");
        CHECK_FALSE (listed["plugins"][1].contains ("category"));   // "Fx" and no more
        CHECK (listed["plugins"][2]["kind"] == "effect");
        CHECK (listed["plugins"][2]["category"] == "EQ, Dynamics");
        CHECK_FALSE (sharedSchemas().checkResult ("plugin.list", { { "effects", json::array() }, { "plugins", listed["plugins"] }, { "blocked", listed["blocked"] } }).has_value());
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

    SECTION ("a picture of its window shows what the plugin has drawn, and another one after a value changed")
    {
        // A PNG file's size stands in its first chunk, the highest byte first
        const auto sizeIn = [] (const std::vector<std::uint8_t>& png, std::size_t at)
        {
            return (static_cast<int> (png[at]) << 24) | (static_cast<int> (png[at + 1]) << 16) | (static_cast<int> (png[at + 2]) << 8) | static_cast<int> (png[at + 3]);
        };

        // No window, no picture
        gk::PluginPicture none;
        const auto closed = mix.host.picturePluginWindow (plugin, none);
        CHECK_FALSE (closed.ok);
        CHECK (closed.error == "The window of \"GK Test Gain\" is not open.");
        CHECK (none.png.empty());

        gk::PluginWindow window;
        REQUIRE (mix.host.showPluginWindow (plugin, true, window).ok);
        mix.host.pump (400);   // the plugin draws when the engine's thread comes round to it

        gk::PluginPicture first;
        const auto taken = mix.host.picturePluginWindow (plugin, first);
        INFO (taken.error);

       #if defined (__APPLE__)
        // Not built for macOS yet (window_picture.cpp): the engine says so, and gives no picture
        CHECK_FALSE (taken.ok);
        CHECK (taken.error.find ("is not built for this system yet") != std::string::npos);
        CHECK (first.png.empty());
        return;
       #endif

        REQUIRE (taken.ok);
        REQUIRE (first.png.size() > 200);
        const std::vector<std::uint8_t> signature { 0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n' };
        CHECK (std::vector<std::uint8_t> (first.png.begin(), first.png.begin() + 8) == signature);
        CHECK (sizeIn (first.png, 16) == first.width);
        CHECK (sizeIn (first.png, 20) == first.height);
        // What the plugin drew, without the window's title bar: no smaller than the window says it is across (a
        // screen with finer pixels gives more), and never past the longest side
        CHECK (first.width >= window.width - 2);
        CHECK (first.height >= 40);
        CHECK (first.width <= gk::Host::longestPictureSide);
        CHECK (first.height <= gk::Host::longestPictureSide);

        // For a person to look at what was taken: GK_KEEP_PICTURE names a file to write it to
        if (const char* keep = std::getenv ("GK_KEEP_PICTURE"))
            std::ofstream (keep, std::ios::binary).write (reinterpret_cast<const char*> (first.png.data()), static_cast<std::streamsize> (first.png.size()));

        // Nothing changed: the same picture
        gk::PluginPicture again;
        REQUIRE (mix.host.picturePluginWindow (plugin, again).ok);
        CHECK (again.png == first.png);

        // A value changed: the plugin draws its control somewhere else, and the picture shows it
        REQUIRE (mix.host.pokePlugin (plugin, 0, 0.9).ok);
        mix.host.pump (400);
        gk::PluginPicture after;
        REQUIRE (mix.host.picturePluginWindow (plugin, after).ok);
        CHECK (after.width == first.width);
        CHECK (after.height == first.height);
        CHECK (after.png != first.png);

        // Closed again, there is none
        REQUIRE (mix.host.showPluginWindow (plugin, false, window).ok);
        CHECK_FALSE (mix.host.picturePluginWindow (plugin, none).ok);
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
        saveWhenTaken (mix, saved, 1);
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
        mix.host.pump (400);   // the plugin takes the change with its next block of sound, which a slow machine gives it late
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
        saveWhenTaken (mix, saved, 1);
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
        saveWhenTaken (mix, saved, 1);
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
        explicit Link (gk::Device device = gk::Device::none) : host (device), rpc (host, scanner)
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
    const auto plugin = link.ok ("plugin.insert", { { "trackId", track }, { "type", "vst3" }, { "plugin", scanned } })["plugin"]["id"].get<std::string>();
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

    // An agent sets nothing of a plugin the user has not let agents use
    const auto parameters = link.refused ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", { { "p1", 1 } } } }, agent);
    CHECK (parameters["code"] == "UNSUPPORTED");
    CHECK (contains (parameters["message"].get<std::string>(), "has not let agents use \"GK Test Gain\""));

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

//==============================================================================
// Profiles: what a scan reads of a plugin's parameters, and setting them by what the plugin shows.
namespace
{
    // The parameter of that name in a profile
    json named (const json& profile, const std::string& name)
    {
        for (const auto& parameter : profile["parameters"])
            if (parameter["name"] == name)
                return parameter;

        FAIL ("the profile has no parameter " << name);
        return {};
    }

    std::string idOf (const json& profile, const std::string& name)
    {
        return named (profile, name)["id"].get<std::string>();
    }

    std::vector<std::string> textsOf (const json& parameter)
    {
        std::vector<std::string> texts;

        for (const auto& one : parameter["texts"])
            texts.push_back (one["text"].get<std::string>());

        return texts;
    }

    // What the plugin shows for a parameter now
    std::string shown (gk::Host& host, const std::string& plugin, const std::string& parameter)
    {
        std::vector<gk::Host::PluginValue> values;
        REQUIRE (host.pluginValues (plugin, values).ok);

        for (const auto& value : values)
            if (value.id == parameter)
                return value.shown;

        return "(no such parameter)";
    }
}

TEST_CASE ("a scan reads what a plugin's parameters are: their names, their kinds, and what the plugin shows for their values")
{
    Scratch scratch;
    const auto library = scratch.path / "settings" / "plugins.json";
    std::string id;

    {
        gk::Host host;
        REQUIRE (host.usePluginLibrary (library).ok);
        CHECK (host.pluginProfile ("VST3-Nothing-0-0").is_null());
        const auto state = scanAndWait (host, { { builtPlugin } });
        REQUIRE (state.found == 1);
        id = host.pluginLibrary()["plugins"][0]["id"].get<std::string>();
        CHECK_FALSE (sharedSchemas().checkResult ("plugin.list", { { "effects", json::array() }, { "plugins", host.pluginLibrary()["plugins"] }, { "blocked", json::array() } }).has_value());
        CHECK (host.pluginLibrary()["plugins"][0]["aiMayUse"] == false);

        const auto profile = host.pluginProfile (id);
        INFO (profile.dump (2));
        REQUIRE (profile.is_object());
        CHECK_FALSE (sharedSchemas().checkResult ("plugin.getProfile", { { "profile", profile } }).has_value());
        CHECK (profile["plugin"] == id);
        CHECK (profile["name"] == "GK Test Gain");
        CHECK (profile["aiMayUse"] == false);
        CHECK (host.pluginLibrary()["plugins"][0]["parameters"] == profile["parameters"].size());

        // In real units, as the plugin shows them
        const auto drive = named (profile, "Drive");
        CHECK (drive["kind"] == "number");
        CHECK (drive["unit"] == "dB");
        CHECK (drive["steps"] == 0);
        CHECK (drive["matters"] == true);
        CHECK (drive["default"] == 0.0);
        CHECK (textsOf (drive) == std::vector<std::string> { "0.0 dB", "2.4 dB", "4.8 dB", "7.2 dB", "9.6 dB", "12.0 dB", "14.4 dB", "16.8 dB", "19.2 dB", "21.6 dB", "24.0 dB" });
        CHECK (std::regex_match (drive["id"].get<std::string>(), std::regex ("p[0-9]{1,10}")));

        const auto cutoff = textsOf (named (profile, "Cutoff"));
        REQUIRE (cutoff.size() == 11);
        CHECK (cutoff.front() == "20 Hz");
        CHECK (cutoff.back() == "20.00 kHz");

        const auto mode = named (profile, "Mode");
        CHECK (mode["kind"] == "choice");
        CHECK (mode["steps"] == 3);
        CHECK (textsOf (mode) == std::vector<std::string> { "Clean", "Warm", "Hot" });
        CHECK (mode["texts"][1]["value"] == 0.5);

        const auto invert = named (profile, "Invert");
        CHECK (invert["kind"] == "toggle");
        CHECK (textsOf (invert) == std::vector<std::string> { "Off", "On" });

        // The guess at what matters: not the switch that takes the whole plugin out, and nothing a plugin's
        // wrapper adds for MIDI controllers is there at all
        int ids = 0;

        for (const auto& parameter : profile["parameters"])
        {
            const auto name = parameter["name"].get<std::string>();
            CHECK_FALSE (contains (name, "MIDI CC"));

            if (name == "Bypass")
                CHECK (parameter["matters"] == false);

            for (const auto& other : profile["parameters"])
                ids += other["id"] == parameter["id"] ? 1 : 0;
        }

        CHECK (ids == static_cast<int> (profile["parameters"].size()));   // each id once
        CHECK (profile["parameters"].size() < 20);

        // What the user says of it
        std::string unknown, problem;
        CHECK_FALSE (host.choosePluginProfile ("VST3-Nothing-0-0", true, {}, unknown, problem));
        REQUIRE (host.choosePluginProfile (id, true, { { mode["id"].get<std::string>(), false } }, unknown, problem));
        CHECK (problem.empty());
        CHECK (host.pluginLibrary()["plugins"][0]["aiMayUse"] == true);
    }

    // The next run of the engine knows it all without a scan, and a scan leaves what the user said
    gk::Host next;
    REQUIRE (next.usePluginLibrary (library).ok);
    auto profile = next.pluginProfile (id);
    REQUIRE (profile.is_object());
    CHECK (profile["aiMayUse"] == true);
    CHECK (named (profile, "Mode")["matters"] == false);
    CHECK (named (profile, "Drive")["matters"] == true);
    gk::ScanRequest again { { builtPlugin } };
    again.retry = true;
    CHECK (scanAndWait (next, again).found == 1);
    profile = next.pluginProfile (id);
    CHECK (profile["aiMayUse"] == true);
    CHECK (named (profile, "Mode")["matters"] == false);
}

TEST_CASE ("a third-party plugin's parameters are set by what the plugin shows, all of them or none, and the new settings are a file of the project")
{
    Mix mix (gk::Device::clock);
    const auto scanned = mix.scan();
    const auto plugin = mix.insert (scanned);
    const auto profile = mix.host.pluginProfile (scanned);
    REQUIRE (profile.is_object());
    const auto gain = idOf (profile, "Gain"), drive = idOf (profile, "Drive"), cutoff = idOf (profile, "Cutoff"), width = idOf (profile, "Width"), mode = idOf (profile, "Mode"),
               invert = idOf (profile, "Invert");
    CHECK (worst (mix.render(), mix.sound, 0.5) < 1.0e-4);
    CHECK (shown (mix.host, plugin, drive) == "0.0 dB");
    mix.host.pump (100);   // after a render the song is back on the device when the loop has come round

    gk::Host::PluginChange change;
    const auto set = [&] (const json& wanted)
    {
        const auto done = mix.host.setPluginValues (plugin, wanted, change);

        if (! done.ok)
            UNSCOPED_INFO (wanted.dump() << ": " << done.error);

        return done.ok;
    };

    SECTION ("in the plugin's own units")
    {
        REQUIRE (set ({ { drive, "6.0 dB" } }));
        CHECK (change.changed);
        CHECK (change.lines == std::vector<std::string> { "Drive: 6.0 dB" });
        CHECK (std::regex_match (change.file, std::regex ("plugin-state/" + plugin + "-[0-9a-f]{16}\\.bin")));
        CHECK (static_cast<long long> (fs::file_size (mix.scratch.path / "song" / fs::path (change.file))) == change.bytes);
        CHECK (shown (mix.host, plugin, drive) == "6.0 dB");

        // It is the project's when the one who asked puts it there, and then nothing more comes of it
        std::vector<std::string> told;
        mix.host.onPluginState ([&] (const std::string& id, const std::string&, long long) { told.push_back (id); });
        mix.run ("plugin.setState", { { "pluginId", plugin }, { "state", { { "file", change.file }, { "bytes", change.bytes } } }, { "changed", change.lines } });
        const auto louder = mix.render();
        CHECK (mix.lastShown.rebuilt == false);
        CHECK (worst (louder, mix.sound, 0.5 * std::pow (10.0, 6.0 / 20.0)) < 0.005);
        mix.host.savePluginStates();
        CHECK (told.empty());

        // The same again changes nothing
        REQUIRE (set ({ { drive, "6.0 dB" } }));
        CHECK_FALSE (change.changed);
        CHECK (change.file.empty());

        // Without its unit, and as a number from 0 to 1
        REQUIRE (set ({ { drive, "12" } }));
        CHECK (change.lines == std::vector<std::string> { "Drive: 12.0 dB" });
        REQUIRE (set ({ { drive, 0.75 } }));
        CHECK (change.lines == std::vector<std::string> { "Drive: 18.0 dB" });

        // Undone in the project, the plugin gets the settings it came with
        mix.run ("history.undo", json::object());
        CHECK (worst (mix.render(), mix.sound, 0.5) < 1.0e-4);
        CHECK (shown (mix.host, plugin, drive) == "0.0 dB");
    }

    SECTION ("a text the plugin reads back itself, one it can't, a word and a switch")
    {
        REQUIRE (set ({ { cutoff, "440 Hz" }, { width, "150 %" }, { mode, "warm" }, { invert, true } }));
        CHECK (change.lines.size() == 4);
        CHECK (shown (mix.host, plugin, cutoff) == "440 Hz");
        CHECK (shown (mix.host, plugin, width) == "150 %");
        CHECK (shown (mix.host, plugin, mode) == "Warm");
        CHECK (shown (mix.host, plugin, invert) == "On");

        REQUIRE (set ({ { cutoff, "1.2 kHz" }, { mode, 1.0 }, { invert, "Off" } }));
        CHECK (shown (mix.host, plugin, cutoff) == "1.20 kHz");
        CHECK (shown (mix.host, plugin, mode) == "Hot");
        CHECK (shown (mix.host, plugin, invert) == "Off");

        // A number for a choice goes to the nearest of its places
        REQUIRE (set ({ { mode, 0.4 } }));
        CHECK (shown (mix.host, plugin, mode) == "Warm");
    }

    SECTION ("what it has no place for is refused, with what it does have, and nothing is moved")
    {
        CHECK_FALSE (set ({ { drive, "3.0 dB" }, { mode, "Fuzzy" } }));
        CHECK (change.code == "INVALID");
        CHECK (change.at == "/parameters/" + mode);
        CHECK (change.data["options"] == json::array ({ "Clean", "Warm", "Hot" }));
        CHECK (shown (mix.host, plugin, drive) == "0.0 dB");   // all of them, or none

        CHECK_FALSE (set ({ { drive, "30 dB" } }));
        CHECK (change.code == "INVALID");
        CHECK (change.data == json { { "lowest", "0.0 dB" }, { "highest", "24.0 dB" } });

        CHECK_FALSE (set ({ { drive, "6.0 Hz" } }));   // another unit than the plugin's
        CHECK (change.code == "INVALID");
        CHECK_FALSE (set ({ { drive, "loud" } }));
        CHECK (change.code == "INVALID");
        CHECK_FALSE (set ({ { drive, 1.5 } }));
        CHECK (change.code == "INVALID");
        CHECK (change.data == json { { "min", 0 }, { "max", 1 } });
        CHECK_FALSE (set ({ { drive, true } }));
        CHECK (change.code == "INVALID");
        CHECK_FALSE (set ({ { drive, nullptr } }));
        CHECK (change.code == "INVALID");

        CHECK_FALSE (set ({ { "p1", 0.5 } }));
        CHECK (change.code == "NOT_FOUND");
        CHECK (change.at == "/parameters/p1");

        gk::Host::PluginChange other;
        CHECK_FALSE (mix.host.setPluginValues ("plg_000000000000", { { drive, 0.5 } }, other).ok);
        CHECK (other.code == "NOT_FOUND");
        CHECK (shown (mix.host, plugin, drive) == "0.0 dB");
        CHECK (shown (mix.host, plugin, gain) != "(no such parameter)");
    }

    SECTION ("a plugin that is not there has nothing to set")
    {
        mix.elsewhere.push_back ({ { "id", "VST3-Made Up Tape-1a2b3c4d-5e6f7a8b" }, { "name", "Made Up Tape" }, { "maker", "Nobody & Sons" }, { "format", "vst3" }, { "file", "/elsewhere/Tape.vst3" },
                                   { "aiMayUse", false }, { "parameters", 0 } });
        const auto missing = mix.insert ("VST3-Made Up Tape-1a2b3c4d-5e6f7a8b");
        mix.render();
        gk::Host::PluginChange other;
        const auto done = mix.host.setPluginValues (missing, { { "p1", 0.5 } }, other);
        CHECK_FALSE (done.ok);
        CHECK (other.code == "UNSUPPORTED");
        CHECK (contains (done.error, "is not among the plugins found on this computer"));
        std::vector<gk::Host::PluginValue> values;
        CHECK_FALSE (mix.host.pluginValues (missing, values).ok);
    }
}

TEST_CASE ("a plugin that only shows what a setting reads once sound has run through it is read with silence running, and set the same way")
{
    // The test plugin's Drive then shows where it stood in its last block of sound, whatever value is asked about
    struct Shy
    {
        Shy() { put ("shy"); }
        ~Shy() { put (""); }

        static void put (const char* value)
        {
           #ifdef _WIN32
            _putenv_s ("GK_TEST_PLUGIN", value);
           #else
            if (*value == 0)
                unsetenv ("GK_TEST_PLUGIN");
            else
                setenv ("GK_TEST_PLUGIN", value, 1);
           #endif
        }
    };

    const Shy shy;
    Mix mix (gk::Device::clock);
    const auto scanned = mix.scan();
    const auto plugin = mix.insert (scanned);
    const auto profile = mix.host.pluginProfile (scanned);
    REQUIRE (profile.is_object());

    // A first look reads "0.0 dB" at every place. The look with sound reads the range.
    const auto drive = named (profile, "Drive");
    REQUIRE (drive["texts"].size() > 2);
    CHECK (drive["kind"] == "number");
    CHECK (drive["texts"].front()["text"] == "0.0 dB");
    CHECK (drive["texts"].back()["text"] == "24.0 dB");
    CHECK (drive["matters"] == true);
    CHECK (named (profile, "Cutoff")["texts"].front()["text"] == "20 Hz");   // the others as ever

    // In the running engine the text is read after the block that follows each move
    mix.render();
    mix.host.pump (100);   // after a render the song is back on the device when the loop has come round
    gk::Host::PluginChange change;
    const auto done = mix.host.setPluginValues (plugin, { { idOf (profile, "Drive"), "6.0 dB" } }, change);
    INFO (done.error);
    REQUIRE (done.ok);
    CHECK (change.changed);
    CHECK (change.lines == std::vector<std::string> { "Drive: 6.0 dB" });
}

TEST_CASE ("an agent uses a third-party plugin only when the user has said so, and of it only the parameters that matter")
{
    Link link (gk::Device::clock);
    const auto& schemas = sharedSchemas();
    CHECK (link.refused ("plugin.getProfile", { { "plugin", "VST3-Nothing-0-0" } })["code"] == "NOT_FOUND");
    link.waitFor (link.ok ("plugin.scan", { { "folders", { text (builtPlugin) } } })["job"]["id"].get<std::string>());
    const auto listed = link.ok ("plugin.list", json::object(), agent);
    REQUIRE (listed["plugins"].size() == 1);
    CHECK (listed["plugins"][0]["aiMayUse"] == false);
    const auto scanned = listed["plugins"][0]["id"].get<std::string>();

    const auto read = link.ok ("plugin.getProfile", { { "plugin", scanned } }, agent);
    CHECK_FALSE (schemas.checkResult ("plugin.getProfile", read).has_value());
    const auto profile = read["profile"];
    const auto drive = idOf (profile, "Drive"), mode = idOf (profile, "Mode"), bypass = idOf (profile, "Bypass");

    link.ok ("project.create", { { "folder", text (link.scratch.path / "song") }, { "name", "Song" } });
    const auto file = link.scratch.path / "tone.wav";
    REQUIRE (link.host.writeAudio (file, tone()).ok);
    const auto asset = link.ok ("asset.import", { { "path", text (file) } })["asset"]["id"].get<std::string>();
    const auto track = link.ok ("track.create", { { "kind", "audio" }, { "name", "Tone" } })["track"]["id"].get<std::string>();
    link.ok ("clip.add", { { "trackId", track }, { "assetId", asset }, { "at", { { "beats", 0 } } } });

    // --- before the user's word ---
    const auto notYet = link.refused ("plugin.insert", { { "trackId", track }, { "type", "vst3" }, { "plugin", scanned } }, agent);
    CHECK (notYet["code"] == "UNSUPPORTED");
    CHECK (contains (notYet["message"].get<std::string>(), "has not let agents use \"GK Test Gain\""));
    CHECK (notYet["options"].empty());
    const auto plugin = link.ok ("plugin.insert", { { "trackId", track }, { "type", "vst3" }, { "plugin", scanned } })["plugin"]["id"].get<std::string>();
    CHECK (link.refused ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", { { drive, "6.0 dB" } } } }, agent)["code"] == "UNSUPPORTED");

    // The word is the user's alone
    const auto notTheirs = link.refused ("plugin.setProfile", { { "plugin", scanned }, { "aiMayUse", true } }, agent);
    CHECK (notTheirs["code"] == "UNSUPPORTED");
    CHECK (link.ok ("plugin.getProfile", { { "plugin", scanned } })["profile"]["aiMayUse"] == false);
    CHECK (link.refused ("plugin.setProfile", { { "plugin", "VST3-Nothing-0-0" }, { "aiMayUse", true } })["code"] == "NOT_FOUND");
    const auto noSuch = link.refused ("plugin.setProfile", { { "plugin", scanned }, { "aiMayUse", true }, { "matters", { { "p1", true } } } });
    CHECK (noSuch["code"] == "NOT_FOUND");
    CHECK (noSuch["at"] == "/matters/p1");
    CHECK (link.ok ("plugin.getProfile", { { "plugin", scanned } })["profile"]["aiMayUse"] == false);

    // Nothing of a refused command holds, whichever of its parts it was refused for
    const auto noWord = link.refused ("plugin.setProfile", { { "plugin", scanned }, { "aiMayUse", true }, { "aiMayLook", true }, { "words", { { "parameters", { { "gone", "It was there once." } } } } } });
    CHECK (noWord["code"] == "NOT_FOUND");
    CHECK (noWord["at"] == "/words/parameters/gone");
    const json learned = { { "method", "listening-1" }, { "at", "2026-12-31T15:00:00Z" }, { "atDefaults", "It changes nothing that was measured." }, { "heard", json::array ({ "level" }) }, { "left", 0 },
                           { "parameters", json::array ({ { { "id", "p999" }, { "heard", json::array ({ "level" }) }, { "does", "Level: up." },
                                                          { "places", json::array ({ { { "text", "24.0 dB" }, { "levelDb", 24.0 }, { "toneDb", 0.0 }, { "dynamicsDb", 0.0 } } }) } } }) } };
    const auto noneLearned = link.refused ("plugin.setProfile", { { "plugin", scanned }, { "aiMayUse", true }, { "words", { { "plugin", "A tape." } } }, { "learned", learned } });
    CHECK (noneLearned["code"] == "NOT_FOUND");
    CHECK (noneLearned["at"] == "/learned/parameters");
    {
        const auto still = link.ok ("plugin.getProfile", { { "plugin", scanned } })["profile"];
        CHECK (still["aiMayUse"] == false);
        CHECK (still["aiMayLook"] == false);
        CHECK_FALSE (still.contains ("words"));
    }

    const auto allowed = link.ok ("plugin.setProfile", { { "plugin", scanned }, { "aiMayUse", true }, { "matters", { { mode, false } } } });
    CHECK_FALSE (schemas.checkResult ("plugin.setProfile", allowed).has_value());
    CHECK (allowed["profile"]["aiMayUse"] == true);
    CHECK (named (allowed["profile"], "Mode")["matters"] == false);
    CHECK (link.ok ("plugin.list", json::object(), agent)["plugins"][0]["aiMayUse"] == true);

    // --- with it ---
    const auto second = link.ok ("plugin.insert", { { "trackId", track }, { "type", "vst3" }, { "plugin", scanned } }, agent)["plugin"]["id"].get<std::string>();
    link.ok ("plugin.remove", { { "pluginId", second } }, agent);

    const auto got = link.ok ("plugin.getParameters", { { "pluginId", plugin } }, agent);
    INFO (got.dump (2));
    CHECK_FALSE (schemas.checkResult ("plugin.getParameters", got).has_value());
    CHECK (got["parameters"].empty());
    CHECK (got["trackId"] == track);
    CHECK (got["shown"][drive] == "0.0 dB");
    CHECK (got["values"][drive] == 0.0);
    CHECK_FALSE (got["shown"].contains (mode));     // it does not matter, the user said
    CHECK_FALSE (got["shown"].contains (bypass));

    for (const auto& parameter : got["profile"])
        CHECK (parameter["matters"] == true);

    CHECK (got["profile"].size() == got["shown"].size());

    link.events.clear();
    const auto revision = link.rpc.projectHost().state()["revision"].get<long long>();
    const auto set = link.ok ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", { { drive, "6.0 dB" } } } }, json { { "source", "agent" }, { "runId", "run_0123456789ab" }, { "reason", "More drive on the tone." } });
    CHECK_FALSE (schemas.checkResult ("plugin.setParameters", set).has_value());
    CHECK (set["revision"] == revision + 1);
    REQUIRE (set["plugin"]["state"].is_object());
    CHECK (link.count ("project.changed") == 1);
    CHECK (link.ok ("plugin.getParameters", { { "pluginId", plugin } })["shown"][drive] == "6.0 dB");

    // In the log it is the agent's, with what was changed in words
    auto log = gk::ProjectHost::readLog (link.scratch.path / "song");
    REQUIRE_FALSE (log.empty());
    CHECK (log.back()["command"] == "plugin.setState");
    CHECK (log.back()["params"]["meta"]["source"] == "agent");
    CHECK (log.back()["params"]["meta"]["reason"] == "More drive on the tone.");
    CHECK (log.back()["params"]["changed"] == json::array ({ "Drive: 6.0 dB" }));
    CHECK (log.back()["params"]["state"] == set["plugin"]["state"]);

    // What stands there already is no change
    const auto same = link.ok ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", { { drive, "6.0 dB" } } } }, agent);
    CHECK (same["revision"] == revision + 1);
    CHECK (link.count ("project.changed") == 1);

    // Nothing the engine makes of its own change: the next commands bring no other
    link.host.pump (300);
    link.ok ("transport.get");
    CHECK (link.count ("project.changed") == 1);

    // --- its limits ---
    const auto notMattering = link.refused ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", { { drive, "3.0 dB" }, { mode, "Hot" } } } }, agent);
    CHECK (notMattering["code"] == "UNSUPPORTED");
    CHECK (notMattering["at"] == "/parameters/" + mode);
    CHECK (contains (notMattering["message"].get<std::string>(), "not among the parameters the user lets agents set"));
    const auto unknown = link.refused ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", { { "p1", 0.5 } } } }, agent);
    CHECK (unknown["code"] == "NOT_FOUND");
    CHECK_FALSE (unknown["options"].empty());
    const auto noPlace = link.refused ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", { { drive, "30 dB" } } } }, agent);
    CHECK (noPlace["code"] == "INVALID");
    CHECK (noPlace["at"] == "/parameters/" + drive);
    CHECK (noPlace["highest"] == "24.0 dB");
    CHECK (link.ok ("plugin.getParameters", { { "pluginId", plugin } })["shown"][drive] == "6.0 dB");
    CHECK (link.count ("project.changed") == 1);

    // The user sets what an agent may not
    link.ok ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", { { mode, "Hot" } } } });
    log = gk::ProjectHost::readLog (link.scratch.path / "song");
    CHECK (log.back()["params"]["meta"]["source"] == "user");
    CHECK (log.back()["params"]["changed"] == json::array ({ "Mode: Hot" }));

    // Undone like everything else: the plugin gets back what it held
    link.ok ("history.undo");
    link.ok ("history.undo");
    link.host.pump (100);
    CHECK (link.ok ("plugin.getParameters", { { "pluginId", plugin } })["shown"][drive] == "0.0 dB");
    CHECK (link.rpc.projectHost().state()["tracks"][0]["plugins"][0]["state"].is_null());
    link.ok ("history.redo");
    link.host.pump (100);
    CHECK (link.ok ("plugin.getParameters", { { "pluginId", plugin } })["shown"][drive] == "6.0 dB");

    // A track marked "leave as is": said before anything of the plugin is moved
    link.ok ("track.setLocked", { { "trackId", track }, { "locked", true } });
    CHECK (link.refused ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", { { drive, "3.0 dB" } } } }, agent)["code"] == "LOCKED");
    CHECK (link.ok ("plugin.getParameters", { { "pluginId", plugin } })["shown"][drive] == "6.0 dB");
    link.ok ("track.setLocked", { { "trackId", track }, { "locked", false } });

    // The word taken back: nothing more for an agent, by parameters or by a state file
    link.ok ("plugin.setProfile", { { "plugin", scanned }, { "aiMayUse", false } });
    CHECK (link.refused ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", { { drive, "3.0 dB" } } } }, agent)["code"] == "UNSUPPORTED");
    CHECK (link.refused ("plugin.setState", { { "pluginId", plugin }, { "state", nullptr } }, agent)["code"] == "UNSUPPORTED");
    CHECK (link.refused ("plugin.insert", { { "trackId", track }, { "type", "vst3" }, { "plugin", scanned } }, agent)["code"] == "UNSUPPORTED");
    CHECK (link.ok ("plugin.getParameters", { { "pluginId", plugin } }, agent)["shown"][drive] == "6.0 dB");   // reading stays

    // A bundled effect goes the way it always went
    const auto eq = link.ok ("plugin.insert", { { "trackId", track }, { "type", "eq" } }, agent)["plugin"]["id"].get<std::string>();
    const auto bundled = link.ok ("plugin.getParameters", { { "pluginId", eq } }, agent);
    CHECK_FALSE (bundled.contains ("profile"));
    CHECK_FALSE (bundled["parameters"].empty());
}

TEST_CASE ("an instrument is not offered to an agent: the user's word for it is refused, and taking the word back is not")
{
    Link link (gk::Device::clock);
    REQUIRE (link.host.usePluginLibrary (madeUpKinds (link.scratch.path / "kinds")).ok);
    const std::string keys = "VST3-Made Up Keys-1-1", squash = "VST3-Made Up Squash-1-1";

    const auto use = link.refused ("plugin.setProfile", { { "plugin", keys }, { "aiMayUse", true } });
    CHECK (use["code"] == "UNSUPPORTED");
    CHECK (use["at"] == "/aiMayUse");
    CHECK (contains (use["message"].get<std::string>(), "is an instrument, and an agent is offered effects only"));
    const auto look = link.refused ("plugin.setProfile", { { "plugin", keys }, { "aiMayLook", true } });
    CHECK (look["code"] == "UNSUPPORTED");
    CHECK (look["at"] == "/aiMayLook");

    // Nothing of a refused command holds
    const auto both = link.refused ("plugin.setProfile", { { "plugin", keys }, { "aiMayUse", false }, { "aiMayLook", true } });
    CHECK (both["at"] == "/aiMayLook");
    auto profile = link.ok ("plugin.getProfile", { { "plugin", keys } })["profile"];
    CHECK (profile["aiMayUse"] == false);
    CHECK (profile["aiMayLook"] == false);

    // Taking the word back is always taken, and the user's own words on the plugin are theirs to give
    profile = link.ok ("plugin.setProfile", { { "plugin", keys }, { "aiMayUse", false }, { "aiMayLook", false }, { "words", { { "plugin", "My organ" } } } })["profile"];
    CHECK (profile["aiMayUse"] == false);

    // An effect is as before
    CHECK (link.ok ("plugin.setProfile", { { "plugin", squash }, { "aiMayUse", true }, { "aiMayLook", true } })["profile"]["aiMayUse"] == true);

    for (const auto& plugin : link.ok ("plugin.list")["plugins"])
        CHECK (plugin["aiMayUse"] == (plugin["id"] == squash));
}

TEST_CASE ("an instrument that was switched on for agents before that was refused is not offered all the same")
{
    Link link (gk::Device::clock);
    const auto file = madeUpKinds (link.scratch.path / "kinds");
    const std::string keys = "VST3-Made Up Keys-1-1", squash = "VST3-Made Up Squash-1-1";

    // The list of plugins as an older engine left it: both switched on, the instrument too
    {
        json kept;
        {
            std::ifstream in (file, std::ios::binary);
            kept = json::parse (in);
        }

        for (const auto& id : { keys, squash })
            kept["choices"][id] = { { "aiMayUse", true }, { "aiMayLook", true }, { "matters", json::object() } };

        std::ofstream (file, std::ios::binary | std::ios::trunc) << kept.dump();
    }

    REQUIRE (link.host.usePluginLibrary (file).ok);

    for (const auto& plugin : link.ok ("plugin.list")["plugins"])
    {
        CAPTURE (plugin["id"]);
        CHECK (plugin["aiMayUse"] == (plugin["id"] == squash));
        CHECK (plugin["aiMayLook"] == (plugin["id"] == squash));
    }

    const auto profile = link.ok ("plugin.getProfile", { { "plugin", keys } })["profile"];
    CHECK (profile["aiMayUse"] == false);
    CHECK (profile["aiMayLook"] == false);
    CHECK (link.ok ("plugin.getProfile", { { "plugin", squash } })["profile"]["aiMayLook"] == true);

    // And an agent does not get it onto a track
    link.ok ("project.create", { { "folder", text (link.scratch.path / "song") }, { "name", "Song" } });
    const auto track = link.ok ("track.create", { { "kind", "audio" }, { "name", "Keys" } })["track"]["id"].get<std::string>();
    const auto notOffered = link.refused ("plugin.insert", { { "trackId", track }, { "type", "vst3" }, { "plugin", keys } }, agent);
    CHECK (notOffered["code"] == "UNSUPPORTED");
    CHECK (contains (notOffered["message"].get<std::string>(), "is an instrument"));
    REQUIRE (notOffered["options"].size() == 1);
    CHECK (notOffered["options"][0]["id"] == squash);
}

// The plan's check for profiles, with the plugin the owner chose for trying a real one. It is not in the repository
// and not on the CI machines, so this runs only where it is asked for by name, with the plugin's file in GK_CHOW_TAPE:
//   GK_CHOW_TAPE="C:/Program Files/Common Files/VST3/CHOWTapeModel.vst3" gk_engine_tests "[chow]"
TEST_CASE ("CHOW Tape Model gets a profile that reads in real units", "[.][chow]")
{
    const char* where = std::getenv ("GK_CHOW_TAPE");

    if (where == nullptr || ! fs::exists (fs::path (where)))
        SKIP ("GK_CHOW_TAPE does not name the plugin's file.");

    Mix mix (gk::Device::clock);
    const auto scanned = mix.scan (fs::path (where));
    const auto profile = mix.host.pluginProfile (scanned);
    REQUIRE (profile.is_object());
    CHECK_FALSE (sharedSchemas().checkResult ("plugin.getProfile", { { "profile", profile } }).has_value());

    // What it reads, for the one who runs this to see
    int mattering = 0, withUnit = 0;
    const std::regex numberWithUnit ("-?[0-9]+(\\.[0-9]+)? ?(dB|Hz|kHz|ms|s|%|ips|x)", std::regex::icase);

    for (const auto& parameter : profile["parameters"])
    {
        const auto texts = textsOf (parameter);
        std::cout << parameter["id"].get<std::string>() << "  " << parameter["name"].get<std::string>() << "  [" << parameter["kind"].get<std::string>() << "]"
                  << (parameter["matters"] == true ? "  matters" : "") << "\n    ";

        for (const auto& text : texts)
            std::cout << text << " | ";

        std::cout << "\n";
        mattering += parameter["matters"] == true ? 1 : 0;
        withUnit += ! texts.empty() && std::regex_search (texts.back(), numberWithUnit) ? 1 : 0;
    }

    std::cout << profile["parameters"].size() << " parameters, " << mattering << " guessed to matter, " << withUnit << " shown as a number with a unit\n";
    CHECK (profile["parameters"].size() >= 10);
    CHECK (mattering >= 5);
    CHECK (withUnit >= 3);

    // As read on 2026-12-29 from the version on the owner's computer
    const auto inputGain = textsOf (named (profile, "Input Gain"));
    CHECK (inputGain.front() == "-30.00 dB");
    CHECK (inputGain.back() == "6.00 dB");
    const auto lowCut = textsOf (named (profile, "Input Low Cut"));
    CHECK (lowCut.front() == "20.00 Hz");
    CHECK (lowCut.back() == "2.00 kHz");
    CHECK (textsOf (named (profile, "Tape Mode")).size() == 6);
    CHECK (named (profile, "Bypass")["matters"] == false);

    // And set by what it shows: with a unit that changes on the way up, in ms, by a word, and a switch
    const auto plugin = mix.insert (scanned);
    mix.render();
    CHECK (mix.problems.empty());
    mix.host.pump (100);
    const auto gain = idOf (profile, "Input Gain"), cut = idOf (profile, "Input Low Cut"), release = idOf (profile, "Compression Release"), mode = idOf (profile, "Tape Mode"),
               loss = idOf (profile, "Loss On/Off");
    const auto lossWas = shown (mix.host, plugin, loss);
    gk::Host::PluginChange change;
    const auto done = mix.host.setPluginValues (plugin, { { gain, "-6.00 dB" }, { cut, "100 Hz" }, { release, "250 ms" }, { mode, "NR4" }, { loss, lossWas == "On" ? false : true } }, change);
    INFO (done.error);
    REQUIRE (done.ok);
    CHECK (change.changed);
    CHECK (change.bytes > 0);
    CHECK (shown (mix.host, plugin, gain) == "-6.00 dB");
    CHECK (shown (mix.host, plugin, cut) == "100.00 Hz");
    CHECK (shown (mix.host, plugin, release) == "250.00 ms");
    CHECK (shown (mix.host, plugin, mode) == "NR4");
    CHECK (shown (mix.host, plugin, loss) != lossWas);

    for (const auto& line : change.lines)
        std::cout << "  set: " << line << "\n";

    // The settings are the project's, and come back with it
    mix.run ("plugin.setState", { { "pluginId", plugin }, { "state", { { "file", change.file }, { "bytes", change.bytes } } }, { "changed", change.lines } });
    mix.render (gk::Show::afresh);
    CHECK (shown (mix.host, plugin, gain) == "-6.00 dB");
    CHECK (shown (mix.host, plugin, mode) == "NR4");

    const auto no = mix.host.setPluginValues (plugin, { { cut, "5 kHz" } }, change);
    CHECK_FALSE (no.ok);
    CHECK (change.code == "INVALID");
    CHECK (change.data == json { { "lowest", "20.00 Hz" }, { "highest", "2.00 kHz" } });
}

//==============================================================================
// A plugin that crashes takes the engine with it. What the engine leaves behind, and what the next one does with it.
// The crash itself is in apps/desktop/test/engine-supervisor.test.ts, where there is an app to start the engine again.
TEST_CASE ("the engine writes down which third-party plugins it holds, and one that fell is left out until it is switched on again")
{
    Mix mix (gk::Device::clock);
    const auto marksFile = mix.scratch.path / "settings" / "running-plugins.bin";
    REQUIRE (mix.host.usePluginMarks (marksFile).ok);
    const auto scanned = mix.scan();
    const auto plugin = mix.insert (scanned);
    const auto second = mix.insert (scanned);
    CHECK (worst (mix.render(), mix.sound, 0.25) < 1.0e-4);

    const auto marks = [&]
    {
        std::ifstream in (marksFile, std::ios::binary);
        return std::string ((std::istreambuf_iterator<char> (in)), std::istreambuf_iterator<char>());
    };

    SECTION ("each plugin has its place in the file, by its id in the project; at rest nothing is marked")
    {
        const auto bytes = marks();
        REQUIRE (bytes.size() == 16 + 256 * 32);
        CHECK (bytes.substr (0, 8) == "GKMARKS1");
        CHECK (std::string (bytes.c_str() + 16 + 2) == plugin);
        CHECK (std::string (bytes.c_str() + 16 + 32 + 2) == second);
        CHECK (bytes[16 + 64 + 2] == 0);   // no third

        // Rendered, the song is not playing: no mark is left standing
        CHECK (bytes[16] == 0);
        CHECK (bytes[16 + 1] == 0);
        CHECK (bytes[16 + 32] == 0);
        CHECK (bytes[16 + 32 + 1] == 0);

        // Built again, each keeps its place
        mix.render (gk::Show::afresh);
        CHECK (std::string (marks().c_str() + 16 + 2) == plugin);
        CHECK (std::string (marks().c_str() + 16 + 32 + 2) == second);
    }

    SECTION ("left out, its place is empty and the warnings say why; taken back in, it plays again")
    {
        mix.host.leaveOut ({ plugin });
        const auto without = mix.render();
        CHECK (mix.lastShown.rebuilt);
        CHECK (worst (without, mix.sound, 0.5) < 1.0e-4);   // the other one still halves it
        REQUIRE (mix.problems.size() == 1);
        CHECK (contains (mix.problems[0], "\"GK Test Gain\", which is on \"Tone\", stopped the engine the last time it ran. It is left out until it is switched on again."));
        gk::PluginWindow window;
        const auto noWindow = mix.host.showPluginWindow (plugin, true, window);
        CHECK_FALSE (noWindow.ok);
        CHECK (contains (noWindow.error, "stopped the engine"));

        mix.host.leaveOut ({});
        CHECK (worst (mix.render(), mix.sound, 0.25) < 1.0e-4);
        CHECK (mix.lastShown.rebuilt);
        CHECK (mix.problems.empty());
    }
}

TEST_CASE ("told which plugin the engine before it was inside, the engine switches it off as it opens the project, and only the user switches it on again")
{
    Link link (gk::Device::clock);
    link.waitFor (link.ok ("plugin.scan", { { "folders", { text (builtPlugin) } } })["job"]["id"].get<std::string>());
    const auto scanned = link.ok ("plugin.list")["plugins"][0]["id"].get<std::string>();
    link.ok ("plugin.setProfile", { { "plugin", scanned }, { "aiMayUse", true } });
    const auto folder = link.scratch.path / "song";
    link.ok ("project.create", { { "folder", text (folder) }, { "name", "Song" } });
    const auto file = link.scratch.path / "tone.wav";
    REQUIRE (link.host.writeAudio (file, tone()).ok);
    const auto asset = link.ok ("asset.import", { { "path", text (file) } })["asset"]["id"].get<std::string>();
    const auto track = link.ok ("track.create", { { "kind", "audio" }, { "name", "Tone" } })["track"]["id"].get<std::string>();
    link.ok ("clip.add", { { "trackId", track }, { "assetId", asset }, { "at", { { "beats", 0 } } } });
    const auto fine = link.ok ("plugin.insert", { { "trackId", track }, { "type", "vst3" }, { "plugin", scanned } })["plugin"]["id"].get<std::string>();
    const auto plugin = link.ok ("plugin.insert", { { "trackId", track }, { "type", "vst3" }, { "plugin", scanned } })["plugin"]["id"].get<std::string>();
    CHECK (link.ok ("transport.get")["warnings"].empty());

    const auto bypassOf = [&] (const std::string& id)
    {
        for (const auto& one : link.rpc.projectHost().state()["tracks"][0]["plugins"])
            if (one["id"] == id)
                return one["bypass"].get<bool>();

        return false;
    };

    // What the app says after an engine went away by itself
    CHECK (link.call ("engine.fell", { { "plugins", "plg_x" } }).contains ("error"));
    const auto told = link.call ("engine.fell", { { "plugins", { plugin, "plg_000000000000" } } });
    REQUIRE (told.contains ("result"));
    CHECK (told["result"]["plugins"].size() == 2);
    CHECK_FALSE (bypassOf (plugin));   // nothing happens before its project is opened

    link.ok ("project.open", { { "folder", text (folder) } });
    CHECK (bypassOf (plugin));
    CHECK_FALSE (bypassOf (fine));
    const auto log = gk::ProjectHost::readLog (folder);
    REQUIRE_FALSE (log.empty());
    CHECK (log.back()["command"] == "plugin.bypass");
    CHECK (log.back()["params"]["meta"]["source"] == "user");
    CHECK (contains (log.back()["params"]["meta"]["reason"].get<std::string>(), "The engine stopped while it was running this plugin"));
    CHECK (log.back()["params"]["pluginId"] == plugin);

    // It is not made: the song plays without it and says so
    const auto warnings = link.ok ("transport.get")["warnings"];
    REQUIRE (warnings.size() == 1);
    CHECK (contains (warnings[0].get<std::string>(), "stopped the engine the last time it ran"));
    CHECK (link.refused ("plugin.openWindow", { { "pluginId", plugin } })["code"] == "UNSUPPORTED");
    CHECK (link.ok ("plugin.openWindow", { { "pluginId", fine } })["window"]["open"] == true);
    link.ok ("plugin.openWindow", { { "pluginId", fine }, { "open", false } });

    // An agent does not try it again, and may do with the other what it likes
    const auto notTheirs = link.refused ("plugin.bypass", { { "pluginId", plugin }, { "bypass", false } }, agent);
    CHECK (notTheirs["code"] == "UNSUPPORTED");
    CHECK (contains (notTheirs["message"].get<std::string>(), "stopped the engine"));
    CHECK (bypassOf (plugin));

    // Nor inside a batch, which is how an agent sends its edits
    const auto inBatch = link.refused ("batch.apply", { { "commands", json::array ({ { { "command", "track.setPan" }, { "params", { { "trackId", track }, { "pan", 0.5 } } } },
                                                                                       { { "command", "plugin.bypass" }, { "params", { { "pluginId", plugin }, { "bypass", false } } } } }) } }, agent);
    CHECK (inBatch["code"] == "UNSUPPORTED");
    CHECK (inBatch["at"] == "/commands/1/params/pluginId");
    CHECK (inBatch["index"] == 1);
    CHECK (bypassOf (plugin));
    CHECK (link.rpc.projectHost().state()["tracks"][0]["pan"] == 0.0);
    link.ok ("plugin.bypass", { { "pluginId", fine }, { "bypass", true } }, agent);
    link.ok ("plugin.bypass", { { "pluginId", fine }, { "bypass", false } }, agent);
    link.ok ("plugin.bypass", { { "pluginId", plugin }, { "bypass", true } }, agent);   // switching it off is nothing new

    // The user does: it is made again, and from then on it is a plugin like the others
    link.ok ("plugin.bypass", { { "pluginId", plugin }, { "bypass", false } });
    link.host.pump (50);
    CHECK (link.ok ("transport.get")["warnings"].empty());
    CHECK (link.ok ("plugin.openWindow", { { "pluginId", plugin } })["window"]["open"] == true);
    link.ok ("plugin.openWindow", { { "pluginId", plugin }, { "open", false } });
    link.ok ("plugin.bypass", { { "pluginId", plugin }, { "bypass", true } }, agent);
    link.ok ("plugin.bypass", { { "pluginId", plugin }, { "bypass", false } }, agent);
    link.host.pump (50);
    CHECK (link.ok ("transport.get")["warnings"].empty());
}
