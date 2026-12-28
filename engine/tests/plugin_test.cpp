// A VST3 plugin is found, put on the track, changes the audio and opens its window. The plugin is "GK Test Gain",
// built from tests/test_plugin: it halves the signal.
#include "host.h"

#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <string>

namespace fs = std::filesystem;

namespace
{
    const fs::path pluginFolder = fs::path (GK_TEST_PLUGIN_FILE).parent_path(), scanner = GK_ENGINE_PROGRAM;

    gk::AudioData tone (double sampleRate, int channels)
    {
        gk::AudioData audio;
        audio.sampleRate = sampleRate;
        audio.channels = channels;
        const auto frames = static_cast<long long> (sampleRate / 2);

        for (long long f = 0; f < frames; ++f)
            for (int c = 0; c < channels; ++c)
                audio.samples.push_back (static_cast<float> (std::sin (2.0 * 3.14159265358979323846 * 220.0 * static_cast<double> (f) / sampleRate) * (c == 0 ? 0.5 : 0.25)));

        return audio;
    }

    fs::path temp (const std::string& name)
    {
        return fs::temp_directory_path() / name;
    }

    void setEnvironment (const char* name, const char* value)
    {
       #ifdef _WIN32
        _putenv_s (name, value);   // an empty value removes it
       #else
        if (*value == 0)
            unsetenv (name);
        else
            setenv (name, value, 1);
       #endif
    }

    // The largest difference between `got` and `original` times `gain`
    double worst (const gk::AudioData& got, const gk::AudioData& original, double gain)
    {
        double w = 0;

        for (size_t i = 0; i < original.samples.size() && i < got.samples.size(); ++i)
            w = std::max (w, std::abs (static_cast<double> (got.samples[i]) - gain * static_cast<double> (original.samples[i])));

        return w;
    }

    std::string scanForTestPlugin (gk::Host& host)
    {
        gk::ScanReport report;
        const auto scanned = host.scanPlugins (pluginFolder, scanner, 30.0, report);
        INFO (scanned.error);
        REQUIRE (scanned.ok);

        for (const auto& failure : report.failed)
            UNSCOPED_INFO (failure.file << ": " << failure.reason);

        REQUIRE (report.failed.empty());
        REQUIRE (report.found.size() == 1);
        return report.found.front().id;
    }
}

TEST_CASE ("a scan finds the plugin and says what it is")
{
    gk::Host host;
    gk::ScanReport report;
    const auto scanned = host.scanPlugins (pluginFolder, scanner, 30.0, report);
    INFO (scanned.error);
    REQUIRE (scanned.ok);
    REQUIRE (report.found.size() == 1);
    CHECK (report.failed.empty());

    const auto& plugin = report.found.front();
    CHECK (plugin.name == "GK Test Gain");
    CHECK (plugin.maker == "Groovekeeper");
    CHECK (plugin.format == "VST3");
    CHECK (! plugin.id.empty());
    CHECK (fs::path (plugin.file).filename() == "GK Test Gain.vst3");
}

TEST_CASE ("a scan of one plugin file finds it too, and a scan of nothing says so")
{
    gk::Host host;
    gk::ScanReport one;
    REQUIRE (host.scanPlugins (pluginFolder / "GK Test Gain.vst3", scanner, 30.0, one).ok);
    CHECK (one.found.size() == 1);

    gk::ScanReport none;
    const auto missing = host.scanPlugins (temp ("gk-no-such-folder"), scanner, 30.0, none);
    CHECK_FALSE (missing.ok);
    CHECK (missing.error.find ("does not exist") != std::string::npos);

    CHECK_FALSE (host.scanPlugins (pluginFolder, scanner, 0.0, none).ok);
}

TEST_CASE ("a plugin on the track changes the audio, and taking it off changes it back")
{
    gk::Host host;
    const auto id = scanForTestPlugin (host);

    for (const int channels : { 2, 1 })
    {
        CAPTURE (channels);
        const auto tag = std::to_string (channels);
        const auto source = temp ("gk-plugin-source-" + tag + ".wav");
        const auto original = tone (48000.0, channels);
        fs::remove (source);
        REQUIRE (host.writeWav (source, original).ok);

        gk::Loaded loaded;
        REQUIRE (host.load (source, loaded).ok);

        gk::PluginInfo info;
        const auto inserted = host.insertPlugin (id, info);
        INFO (inserted.error);
        REQUIRE (inserted.ok);
        CHECK (info.name == "GK Test Gain");
        CHECK (info.parameters >= 1);

        const auto with = temp ("gk-plugin-with-" + tag + ".wav"), without = temp ("gk-plugin-without-" + tag + ".wav");
        gk::AudioData halved, same;
        REQUIRE (host.renderLoaded (with).ok);
        REQUIRE (host.readAudio (with, halved).ok);
        REQUIRE (halved.samples.size() == original.samples.size());
        CHECK (halved.channels == channels);
        CHECK (worst (halved, original, 0.5) < 1.0e-6);

        REQUIRE (host.removePlugin().ok);
        REQUIRE (host.renderLoaded (without).ok);
        REQUIRE (host.readAudio (without, same).ok);
        REQUIRE (same.samples.size() == original.samples.size());
        CHECK (worst (same, original, 1.0) < 1.0e-6);
    }
}

TEST_CASE ("the plugin's own window opens and closes")
{
    gk::Host host;
    const auto id = scanForTestPlugin (host);
    const auto source = temp ("gk-plugin-window.wav");
    fs::remove (source);
    REQUIRE (host.writeWav (source, tone (48000.0, 2)).ok);
    gk::Loaded loaded;
    REQUIRE (host.load (source, loaded).ok);

    gk::PluginWindow window;
    const auto early = host.showPluginWindow (true, window);
    CHECK_FALSE (early.ok);
    CHECK (early.error == "No plugin is on the track.");

    gk::PluginInfo info;
    REQUIRE (host.insertPlugin (id, info).ok);

    const auto opened = host.showPluginWindow (true, window);
    INFO (opened.error);
    REQUIRE (opened.ok);
    CHECK (window.showing);
    CHECK (window.width > 50);
    CHECK (window.height > 20);
    CHECK (window.title == "GK Test Gain");

    gk::PluginWindow closed;
    REQUIRE (host.showPluginWindow (false, closed).ok);
    CHECK_FALSE (closed.showing);

    // Open when the plugin is taken off: the window goes with it
    REQUIRE (host.showPluginWindow (true, window).ok);
    REQUIRE (host.removePlugin().ok);
    CHECK_FALSE (host.showPluginWindow (false, closed).ok);
}

TEST_CASE ("a plugin nobody scanned can't be put on the track")
{
    gk::Host host;
    const auto source = temp ("gk-plugin-unknown.wav");
    fs::remove (source);
    REQUIRE (host.writeWav (source, tone (48000.0, 2)).ok);

    gk::PluginInfo info;
    CHECK (host.insertPlugin ("VST3-nothing-0-0", info).error == "Nothing is loaded.");

    gk::Loaded loaded;
    REQUIRE (host.load (source, loaded).ok);
    const auto unknown = host.insertPlugin ("VST3-nothing-0-0", info);
    CHECK_FALSE (unknown.ok);
    CHECK (unknown.error.find ("Scan its folder first") != std::string::npos);
}

TEST_CASE ("a plugin that hangs or dies while it is scanned is listed as failed, and the engine goes on")
{
    // A copy without the description file a VST3 can carry (moduleinfo.json): with that file there, a scan never
    // runs the plugin's code. Without it the scan has to, and that is where an old or broken plugin bites.
    // A folder for each round: on Windows a plugin file stays locked for a moment after its scan was stopped.
    static int round = 0;
    const auto folder = temp ("gk-plugin-bad-" + std::to_string (++round));
    std::error_code ignored;
    fs::remove_all (folder, ignored);
    fs::create_directories (folder);
    fs::copy (pluginFolder / "GK Test Gain.vst3", folder / "GK Test Gain.vst3", fs::copy_options::recursive);
    fs::remove (folder / "GK Test Gain.vst3" / "Contents" / "Resources" / "moduleinfo.json");

    gk::Host host;

    SECTION ("it behaves: the scan finds it by running it")
    {
        gk::ScanReport report;
        REQUIRE (host.scanPlugins (folder, scanner, 30.0, report).ok);
        CHECK (report.found.size() == 1);
        CHECK (report.failed.empty());
    }

    SECTION ("it hangs")
    {
        setEnvironment ("GK_TEST_PLUGIN", "hang-on-load");
        gk::ScanReport report;
        const auto scanned = host.scanPlugins (folder, scanner, 2.0, report);
        setEnvironment ("GK_TEST_PLUGIN", "");
        REQUIRE (scanned.ok);
        CHECK (report.found.empty());
        REQUIRE (report.failed.size() == 1);
        CHECK (report.failed.front().reason.find ("did not answer within 2 seconds") != std::string::npos);
    }

    SECTION ("it dies")
    {
        setEnvironment ("GK_TEST_PLUGIN", "die-on-load");
        gk::ScanReport report;
        const auto scanned = host.scanPlugins (folder, scanner, 30.0, report);
        setEnvironment ("GK_TEST_PLUGIN", "");
        REQUIRE (scanned.ok);
        CHECK (report.found.empty());
        REQUIRE (report.failed.size() == 1);
        CHECK (report.failed.front().reason.find ("stopped without a result") != std::string::npos);
    }

    // And the engine still works
    CHECK (host.versions() == "Tracktion Engine 3.2.0, JUCE 8.0.6");
    fs::remove_all (folder, ignored);
}

TEST_CASE ("the track's gain changes what is measured, by that much")
{
    gk::Host host;
    const auto source = temp ("gk-gain-source.wav");
    fs::remove (source);
    REQUIRE (host.writeWav (source, tone (48000.0, 2)).ok);

    gk::Levels levels;
    CHECK (host.measure (levels).error == "Nothing is loaded.");
    CHECK (host.setTrackGainDb (-6.0).error == "Nothing is loaded.");

    gk::Loaded loaded;
    REQUIRE (host.load (source, loaded).ok);

    // Left at 0.5 and right at 0.25 of full scale: peak -6.02 dBFS, RMS over both channels -11.07 dBFS
    REQUIRE (host.measure (levels).ok);
    CHECK (std::abs (levels.peakDb - -6.02) < 0.01);
    CHECK (std::abs (levels.rmsDb - -11.07) < 0.01);
    CHECK (std::abs (levels.seconds - 0.5) < 0.001);

    for (const double gain : { -6.0, -12.5, 3.0, 0.0 })
    {
        CAPTURE (gain);
        REQUIRE (host.setTrackGainDb (gain).ok);
        double read = 99;
        REQUIRE (host.trackGainDb (read).ok);
        CHECK (std::abs (read - gain) < 0.01);

        gk::Levels after;
        REQUIRE (host.measure (after).ok);
        CHECK (std::abs (after.rmsDb - (-11.07 + gain)) < 0.02);
        CHECK (std::abs (after.peakDb - (-6.02 + gain)) < 0.02);
    }

    CHECK_FALSE (host.setTrackGainDb (6.5).ok);
    CHECK_FALSE (host.setTrackGainDb (-101.0).ok);
}
