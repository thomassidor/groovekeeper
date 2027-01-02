// Sound from a project: what the command layer holds is built into Tracktion's edit and rendered, and the render is
// held against audio worked out here, sample by sample.
#include "analysis.h"
#include "effects/effect.h"
#include "host.h"
#include "project.h"
#include "project_commands.h"
#include "project_fixture.h"

#include <catch2/catch_approx.hpp>

#include <chrono>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <functional>
#include <iostream>

using namespace gkt;
using Catch::Approx;

namespace
{
    constexpr double rate = 48000.0;

    // Noise that is the same every time: nothing lines up with it but itself
    gk::AudioData noise (double seconds, int channels, double sampleRate = rate, unsigned seed = 1)
    {
        gk::AudioData audio;
        audio.sampleRate = sampleRate;
        audio.channels = channels;
        const auto frames = static_cast<long long> (std::llround (seconds * sampleRate));
        std::uint32_t state = seed * 2654435761u + 12345u;

        for (long long i = 0; i < frames * channels; ++i)
        {
            state = state * 1664525u + 1013904223u;
            audio.samples.push_back ((static_cast<float> (state >> 8) / 16777216.0f - 0.5f) * 0.5f);
        }

        return audio;
    }

    gk::AudioData steady (double seconds, float level, int channels = 2)
    {
        gk::AudioData audio;
        audio.sampleRate = rate;
        audio.channels = channels;
        audio.samples.assign (static_cast<std::size_t> (std::llround (seconds * rate)) * static_cast<std::size_t> (channels), level);
        return audio;
    }

    double db (double decibels) { return std::pow (10.0, decibels / 20.0); }

    // Leaves half a file where a whole one was, as something that broke off in the middle would. A new file, not
    // the old one cut short: the engine may have the old one open, and what is open can't be cut on Windows.
    void halve (const fs::path& file)
    {
        std::vector<char> bytes (static_cast<std::size_t> (fs::file_size (file) / 2));
        {
            std::ifstream in (file, std::ios::binary);
            in.read (bytes.data(), static_cast<std::streamsize> (bytes.size()));
        }
        fs::remove (file);
        std::ofstream (file, std::ios::binary).write (bytes.data(), static_cast<std::streamsize> (bytes.size()));
    }

    struct Song
    {
        Song() : project (schemas, options())
        {
            run ("project.create", { { "folder", text (scratch.path / "song") }, { "name", "Song" } });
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
            return o;
        }

        json run (const std::string& command, json params)
        {
            return project.execute (command, with (std::move (params), user)).result;
        }

        std::string asset (const std::string& name, const gk::AudioData& audio, const char* ending = ".wav")
        {
            const auto file = scratch.path / "in" / (name + ending);
            fs::create_directories (file.parent_path());
            const auto written = host.writeAudio (file, audio);
            INFO (written.error);
            REQUIRE (written.ok);
            return run ("asset.import", { { "path", text (file) } })["asset"]["id"].get<std::string>();
        }

        std::string track (const std::string& name, const char* kind = "audio")
        {
            return run ("track.create", { { "kind", kind }, { "name", name } })["track"]["id"].get<std::string>();
        }

        std::string clip (const std::string& trackId, const std::string& assetId, json at = { { "beats", 0 } }, json more = json::object())
        {
            more["trackId"] = trackId;
            more["assetId"] = assetId;
            more["at"] = std::move (at);
            return run ("clip.add", std::move (more))["clip"]["id"].get<std::string>();
        }

        std::string master() const { return project.state()["tracks"].back()["id"].get<std::string>(); }

        // As the engine does it: what can be changed on the song as it stands is, anything else builds it anew.
        // `lastShown` says which it was.
        gk::AudioData render (gk::Show how = gk::Show::asNeeded)
        {
            std::vector<std::string> problems;
            const auto shown = host.showProject (project.state(), project.folder(), problems, how, &lastShown);
            INFO (shown.error);
            REQUIRE (shown.ok);

            for (const auto& problem : problems)
                UNSCOPED_INFO (problem);

            lastProblems = problems;
            const auto file = scratch.path / ("render " + std::to_string (++renders) + ".wav");
            const auto rendered = host.renderLoaded (file);
            INFO (rendered.error);
            REQUIRE (rendered.ok);
            gk::AudioData audio;
            REQUIRE (host.readAudio (file, audio).ok);
            CHECK (audio.sampleRate == project.state()["sampleRate"].get<double>());
            CHECK (audio.channels == 2);
            return audio;
        }

        gk::Result start (const gk::RenderRequest& request, std::function<void (const gk::RenderState&)> changed = {})
        {
            lastProblems.clear();
            return host.startRender (project.state(), project.folder(), request, std::move (changed), lastProblems);
        }

        const gk::Schemas& schemas = gkt::sharedSchemas();
        Scratch scratch;
        gk::Host host;
        gk::ProjectHost project;
        std::vector<std::string> lastProblems;
        gk::Shown lastShown;
        int renders = 0;
    };

    // One layer of what should be heard: `source` from frame `from` on, placed at frame `at`, with a gain for each side
    struct Layer
    {
        const gk::AudioData* source;
        long long at = 0, from = 0, frames = -1;
        double left = 1.0, right = 1.0;
    };

    // The largest difference between the render and the layers added up. Beyond the layers, the render must be silent.
    double worst (const gk::AudioData& got, const std::vector<Layer>& layers)
    {
        std::vector<double> expected (got.samples.size(), 0.0);

        for (const auto& layer : layers)
        {
            const auto& s = *layer.source;
            const auto frames = layer.frames >= 0 ? layer.frames : s.frames() - layer.from;

            for (long long f = 0; f < frames; ++f)
            {
                const auto out = static_cast<std::size_t> (layer.at + f) * 2;

                if (out + 1 >= expected.size() + 1 || layer.from + f >= s.frames())
                    break;

                const auto in = static_cast<std::size_t> (layer.from + f) * static_cast<std::size_t> (s.channels);
                expected[out] += layer.left * s.samples[in];
                expected[out + 1] += layer.right * s.samples[in + (s.channels > 1 ? 1 : 0)];
            }
        }

        double w = 0;

        for (std::size_t i = 0; i < got.samples.size(); ++i)
            w = std::max (w, std::abs (static_cast<double> (got.samples[i]) - expected[i]));

        return w;
    }

    // The gain from `source` to one side of the render, by least squares over the frames the source covers from `at` on
    double gainOf (const gk::AudioData& got, const gk::AudioData& source, int side, long long at = 0)
    {
        double both = 0, own = 0;

        for (long long f = 0; f < source.frames() && at + f < got.frames(); ++f)
        {
            const double s = source.samples[static_cast<std::size_t> (f) * static_cast<std::size_t> (source.channels) + (source.channels > 1 ? static_cast<std::size_t> (side) : 0)];
            both += s * got.samples[static_cast<std::size_t> (at + f) * 2 + static_cast<std::size_t> (side)];
            own += s * s;
        }

        return own > 0 ? both / own : 0.0;
    }

    constexpr double exact = 2.0e-6;   // a 32-bit float through a gain of one
}

TEST_CASE ("a clip at the start plays its file as it is")
{
    Song song;
    const auto source = noise (1.5, 2);
    song.clip (song.track ("Noise"), song.asset ("noise", source));
    const auto got = song.render();
    CHECK (got.frames() == source.frames());
    CHECK (worst (got, { { &source } }) < exact);
}

TEST_CASE ("a clip starts on the sample its place says, in beats, bars and seconds")
{
    Song song;
    const auto source = noise (0.5, 2);
    const auto asset = song.asset ("noise", source);
    const auto track = song.track ("Noise");

    SECTION ("bar 3 at 120: four seconds in")
    {
        song.clip (track, asset, { { "bar", 3 } });
        const auto got = song.render();
        CHECK (got.frames() == 192000 + source.frames());
        CHECK (worst (got, { { &source, 192000 } }) < exact);
    }

    SECTION ("a place between two samples goes to the nearest one")
    {
        song.clip (track, asset, { { "seconds", 0.25001 } });   // 12000.48 samples
        const auto got = song.render();
        CHECK (worst (got, { { &source, 12000 } }) < 0.3);       // within a sample: the noise would be off by much more a few samples away
        std::cout << "a clip at 12000.48 samples: off from sample 12000 by " << worst (got, { { &source, 12000 } }) << ", from 12001 by " << worst (got, { { &source, 12001 } }) << "\n";
    }

    SECTION ("after a tempo change: 8 beats at 120, then 60")
    {
        song.run ("project.setTempo", { { "tempoMap", json::array ({ { { "beat", 0 }, { "bpm", 120 } }, { { "beat", 8 }, { "bpm", 60 } } }) } });
        song.clip (track, asset, { { "beats", 10 } });            // 4 seconds, then 2 beats at 60: 6 seconds
        const auto got = song.render();
        CHECK (worst (got, { { &source, 288000 } }) < exact);
    }

    SECTION ("six eight at 90: bar 3 is six quarter notes in, 4 seconds")
    {
        song.run ("project.setTempo", { { "bpm", 90 }, { "timeSignature", { { "numerator", 6 }, { "denominator", 8 } } } });
        song.clip (track, asset, { { "bar", 3 } });
        const auto got = song.render();
        CHECK (worst (got, { { &source, 192000 } }) < exact);
    }
}

TEST_CASE ("a clip plays the stretch of its file that its offset and length say")
{
    Song song;
    const auto source = noise (2.0, 2);
    song.clip (song.track ("Noise"), song.asset ("noise", source), { { "seconds", 1 } }, { { "offsetSeconds", 0.25 }, { "lengthSeconds", 0.5 } });
    const auto got = song.render();
    CHECK (got.frames() == 48000 + 24000);
    CHECK (worst (got, { { &source, 48000, 12000, 24000 } }) < exact);
}

TEST_CASE ("volume and gain: track, clip and master multiply")
{
    Song song;
    const auto source = noise (0.5, 2);
    const auto track = song.track ("Noise");
    const auto clip = song.clip (track, song.asset ("noise", source));

    song.run ("track.setVolume", { { "trackId", track }, { "volumeDb", -6 } });
    CHECK (worst (song.render(), { { &source, 0, 0, -1, db (-6), db (-6) } }) < 1.0e-4);

    song.run ("clip.setGain", { { "clipId", clip }, { "gainDb", -3 } });
    CHECK (worst (song.render(), { { &source, 0, 0, -1, db (-9), db (-9) } }) < 1.0e-4);

    song.run ("track.setVolume", { { "trackId", song.master() }, { "volumeDb", -12 } });
    CHECK (worst (song.render(), { { &source, 0, 0, -1, db (-21), db (-21) } }) < 1.0e-4);

    song.run ("track.setVolume", { { "trackId", track }, { "volumeDb", 6 } });
    song.run ("clip.setGain", { { "clipId", clip }, { "gainDb", 12 } });
    CHECK (worst (song.render(), { { &source, 0, 0, -1, db (6), db (6) } }) < 1.0e-3);

    song.run ("track.setVolume", { { "trackId", track }, { "volumeDb", -100 } });
    CHECK (worst (song.render(), {}) < 1.0e-6);
}

TEST_CASE ("pan: the left side gets 1 - pan times the level, the right side 1 + pan")
{
    Song song;
    const auto stereo = noise (0.25, 2), mono = noise (0.25, 1, rate, 7);
    const auto stereoTrack = song.track ("Stereo"), monoTrack = song.track ("Mono");
    song.clip (stereoTrack, song.asset ("stereo", stereo));
    song.clip (monoTrack, song.asset ("mono", mono), { { "seconds", 1 } });

    for (const double pan : { -1.0, -0.5, 0.0, 0.25, 1.0 })
    {
        CAPTURE (pan);
        song.run ("track.setPan", { { "trackId", stereoTrack }, { "pan", pan } });
        song.run ("track.setPan", { { "trackId", monoTrack }, { "pan", pan } });
        const auto got = song.render();
        CHECK (worst (got, { { &stereo, 0, 0, -1, 1.0 - pan, 1.0 + pan }, { &mono, 48000, 0, -1, 1.0 - pan, 1.0 + pan } }) < 1.0e-4);
    }

    SECTION ("the master's pan works the same way on the sum")
    {
        song.run ("track.setPan", { { "trackId", stereoTrack }, { "pan", 0 } });
        song.run ("track.setPan", { { "trackId", monoTrack }, { "pan", 0 } });
        song.run ("track.setPan", { { "trackId", song.master() }, { "pan", 0.5 } });
        CHECK (worst (song.render(), { { &stereo, 0, 0, -1, 0.5, 1.5 }, { &mono, 48000, 0, -1, 0.5, 1.5 } }) < 1.0e-4);
    }
}

TEST_CASE ("fades are straight lines from and to silence")
{
    Song song;
    const auto source = steady (1.0, 0.5f);
    const auto clip = song.clip (song.track ("Steady"), song.asset ("steady", source));
    song.run ("clip.setFades", { { "clipId", clip }, { "fadeInSeconds", 0.1 }, { "fadeOutSeconds", 0.2 } });
    const auto got = song.render();
    REQUIRE (got.frames() == 48000);
    double off = 0;

    for (long long f = 0; f < got.frames(); ++f)
    {
        const double in = std::min (1.0, static_cast<double> (f) / 4800.0), out = std::min (1.0, static_cast<double> (48000 - f) / 9600.0);
        off = std::max (off, std::abs (got.samples[static_cast<std::size_t> (f) * 2] - 0.5 * in * out));
    }

    std::cout << "fades: furthest from a straight line " << off << "\n";
    CHECK (off < 2.0e-3);
    CHECK (std::abs (got.samples[0]) < 1.0e-3);
    CHECK (got.samples[2 * 24000] == Approx (0.5).margin (1.0e-5));
}

TEST_CASE ("clips that overlap on a track add up, and so do tracks")
{
    Song song;
    const auto a = noise (1.0, 2, rate, 3), b = noise (1.0, 2, rate, 4), c = noise (1.0, 1, rate, 5);
    const auto first = song.track ("First"), second = song.track ("Second");
    song.clip (first, song.asset ("a", a));
    song.clip (first, song.asset ("b", b), { { "seconds", 0.5 } });
    song.clip (second, song.asset ("c", c), { { "seconds", 0.25 } });
    const auto got = song.render();
    CHECK (got.frames() == 72000);
    CHECK (worst (got, { { &a }, { &b, 24000 }, { &c, 12000 } }) < 1.0e-5);
}

TEST_CASE ("mute and solo")
{
    Song song;
    const auto a = noise (0.5, 2, rate, 3), b = noise (0.5, 2, rate, 4);
    const auto first = song.track ("First"), second = song.track ("Second");
    song.clip (first, song.asset ("a", a));
    song.clip (second, song.asset ("b", b));

    song.run ("track.setMute", { { "trackId", first }, { "mute", true } });
    CHECK (worst (song.render(), { { &b } }) < exact);

    song.run ("track.setMute", { { "trackId", first }, { "mute", false } });
    song.run ("track.setSolo", { { "trackId", first }, { "solo", true } });
    CHECK (worst (song.render(), { { &a } }) < exact);

    song.run ("track.setSolo", { { "trackId", second }, { "solo", true } });
    CHECK (worst (song.render(), { { &a }, { &b } }) < 1.0e-5);

    song.run ("track.setSolo", { { "trackId", first }, { "solo", false } });
    song.run ("track.setSolo", { { "trackId", second }, { "solo", false } });
    song.run ("track.setMute", { { "trackId", song.master() }, { "mute", true } });
    CHECK (worst (song.render(), {}) < 1.0e-6);
}

TEST_CASE ("a track that plays into a bus is heard through the bus")
{
    Song song;
    const auto a = noise (0.5, 2, rate, 3), b = noise (0.5, 2, rate, 4);
    const auto first = song.track ("First"), second = song.track ("Second"), bus = song.track ("Bus", "bus");
    song.clip (first, song.asset ("a", a));
    song.clip (second, song.asset ("b", b));
    song.run ("track.routeTo", { { "trackId", first }, { "outputTrackId", bus } });
    song.run ("track.setVolume", { { "trackId", bus }, { "volumeDb", -6 } });
    CHECK (worst (song.render(), { { &a, 0, 0, -1, db (-6), db (-6) }, { &b } }) < 1.0e-4);

    SECTION ("a muted bus silences what plays into it and nothing else")
    {
        song.run ("track.setMute", { { "trackId", bus }, { "mute", true } });
        CHECK (worst (song.render(), { { &b } }) < exact);
    }

    SECTION ("soloing the track keeps it heard through its bus")
    {
        song.run ("track.setSolo", { { "trackId", first }, { "solo", true } });
        CHECK (worst (song.render(), { { &a, 0, 0, -1, db (-6), db (-6) } }) < 1.0e-4);
    }

    SECTION ("soloing the bus keeps what plays into it, and silences the rest")
    {
        song.run ("track.setSolo", { { "trackId", bus }, { "solo", true } });
        CHECK (worst (song.render(), { { &a, 0, 0, -1, db (-6), db (-6) } }) < 1.0e-4);
    }

    SECTION ("soloing the other track silences what plays into the bus")
    {
        song.run ("track.setSolo", { { "trackId", second }, { "solo", true } });
        CHECK (worst (song.render(), { { &b } }) < exact);
    }
}

TEST_CASE ("a send adds the track to a return track, after the track's own volume")
{
    Song song;
    const auto a = noise (0.5, 2, rate, 3);
    const auto track = song.track ("Track"), back = song.track ("Return", "return");
    song.clip (track, song.asset ("a", a));
    song.run ("track.setSend", { { "trackId", track }, { "toTrackId", back }, { "levelDb", -6 } });
    CHECK (worst (song.render(), { { &a }, { &a, 0, 0, -1, db (-6), db (-6) } }) < 1.0e-4);

    song.run ("track.setVolume", { { "trackId", track }, { "volumeDb", -6 } });
    song.run ("track.setVolume", { { "trackId", back }, { "volumeDb", -12 } });
    const double direct = db (-6), sent = db (-6) * db (-6) * db (-12);
    CHECK (worst (song.render(), { { &a, 0, 0, -1, direct + sent, direct + sent } }) < 1.0e-4);

    song.run ("track.setSend", { { "trackId", track }, { "toTrackId", back }, { "levelDb", nullptr } });
    CHECK (worst (song.render(), { { &a, 0, 0, -1, direct, direct } }) < 1.0e-4);
}

namespace
{
    // A steady tone, the same on both sides
    gk::AudioData tone (double hz, double seconds, double level = 0.25)
    {
        gk::AudioData audio;
        audio.sampleRate = rate;
        audio.channels = 2;
        const auto frames = static_cast<long long> (std::llround (seconds * rate));

        for (long long f = 0; f < frames; ++f)
            for (int side = 0; side < 2; ++side)
                audio.samples.push_back (static_cast<float> (level * std::sin (2.0 * 3.14159265358979323846 * hz * static_cast<double> (f) / rate)));

        return audio;
    }

    // How loud one side is between two times, in dB against full scale
    double levelDb (const gk::AudioData& audio, int side, double fromSeconds, double toSeconds)
    {
        double sum = 0;
        long long count = 0;

        for (auto f = static_cast<long long> (fromSeconds * audio.sampleRate); f < static_cast<long long> (toSeconds * audio.sampleRate) && f < audio.frames(); ++f, ++count)
            sum += static_cast<double> (audio.samples[static_cast<std::size_t> (f) * 2 + static_cast<std::size_t> (side)]) * audio.samples[static_cast<std::size_t> (f) * 2 + static_cast<std::size_t> (side)];

        return 10.0 * std::log10 (std::max (sum / static_cast<double> (std::max (count, 1LL)), 1.0e-20));
    }

    json bell (double hz, double gainDb, int band = 1)
    {
        const auto name = "band" + std::to_string (band) + ".";
        return { { name + "on", true }, { name + "frequencyHz", hz }, { name + "gainDb", gainDb }, { name + "q", 1.0 } };
    }
}

TEST_CASE ("an EQ on a track is heard as its curve says, and only on that track")
{
    Song song;
    // Two tones on two tracks. A second of each: the level is taken from the second half, when the filters have settled.
    const auto low = tone (200, 1.0), high = tone (3000, 1.0);
    const auto first = song.track ("Low"), second = song.track ("High");
    song.clip (first, song.asset ("low", low));
    const auto alone = levelDb (low, 0, 0.5, 1.0);

    const auto eq = song.run ("plugin.insert", { { "trackId", first }, { "type", "eq" }, { "parameters", bell (200, 6) } })["plugin"]["id"].get<std::string>();
    auto got = song.render();
    CHECK (song.lastProblems.empty());
    CHECK (levelDb (got, 0, 0.5, 1.0) == Approx (alone + 6).margin (0.02));
    CHECK (levelDb (got, 1, 0.5, 1.0) == Approx (alone + 6).margin (0.02));

    SECTION ("a second EQ after it adds its own")
    {
        song.run ("plugin.insert", { { "trackId", first }, { "type", "eq" }, { "parameters", bell (200, -9, 5) } });
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone - 3).margin (0.02));
    }

    SECTION ("a change of its values is heard, and taking it back too")
    {
        song.run ("plugin.setParameters", { { "pluginId", eq }, { "parameters", { { "band1.gainDb", -12 }, { "outputGainDb", 2 } } } });
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone - 10).margin (0.02));
        song.run ("history.undo", json::object());
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone + 6).margin (0.02));
    }

    SECTION ("a pass takes away what is beyond it")
    {
        song.run ("plugin.setParameters", { { "pluginId", eq }, { "parameters", { { "band1.on", false }, { "highPass.on", true }, { "highPass.frequencyHz", 800 }, { "highPass.slopeDbPerOctave", 24 } } } });
        // Two octaves below a 24 dB slope
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone - 48.2).margin (0.3));
    }

    SECTION ("switched off it leaves the file as it is, and so does one with nothing switched on")
    {
        song.run ("plugin.bypass", { { "pluginId", eq }, { "bypass", true } });
        CHECK (worst (song.render(), { { &low } }) < exact);

        song.run ("plugin.bypass", { { "pluginId", eq }, { "bypass", false } });
        song.run ("plugin.setParameters", { { "pluginId", eq }, { "parameters", { { "band1.on", false } } } });
        CHECK (worst (song.render(), { { &low } }) < exact);

        song.run ("plugin.remove", { { "pluginId", eq } });
        CHECK (worst (song.render(), { { &low } }) < exact);
    }

    SECTION ("the other track is not touched by it")
    {
        // The tone of the second track is where the first track's EQ takes 20 dB away
        song.run ("plugin.setParameters", { { "pluginId", eq }, { "parameters", bell (3000, -20, 2) } });
        song.run ("track.setMute", { { "trackId", first }, { "mute", true } });
        song.clip (second, song.asset ("high", high));
        CHECK (worst (song.render(), { { &high } }) < exact);
    }
}

TEST_CASE ("an EQ on a bus, a return or the master is heard on what passes through it")
{
    Song song;
    const auto a = tone (1000, 1.0);
    const auto alone = levelDb (a, 0, 0.5, 1.0);
    const auto track = song.track ("Track");
    song.clip (track, song.asset ("a", a));

    SECTION ("a bus")
    {
        const auto bus = song.track ("Bus", "bus");
        song.run ("plugin.insert", { { "trackId", bus }, { "type", "eq" }, { "parameters", bell (1000, -12) } });
        // Nothing plays into the bus yet
        CHECK (worst (song.render(), { { &a } }) < exact);
        song.run ("track.routeTo", { { "trackId", track }, { "outputTrackId", bus } });
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone - 12).margin (0.02));
    }

    SECTION ("a return: what is sent passes the EQ, what goes straight on does not")
    {
        const auto back = song.track ("Return", "return");
        song.run ("track.setSend", { { "trackId", track }, { "toTrackId", back }, { "levelDb", 0 } });
        song.run ("plugin.insert", { { "trackId", back }, { "type", "eq" }, { "parameters", bell (1000, -12) } });
        // A bell does not shift a tone at its own frequency, so the two simply add
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone + 20.0 * std::log10 (1.0 + db (-12))).margin (0.02));
    }

    SECTION ("the master, before its volume")
    {
        song.run ("plugin.insert", { { "trackId", song.master() }, { "type", "eq" }, { "parameters", bell (1000, 9) } });
        song.run ("track.setVolume", { { "trackId", song.master() }, { "volumeDb", -9 } });
        const auto got = song.render();
        CHECK (levelDb (got, 0, 0.5, 1.0) == Approx (alone).margin (0.02));
        CHECK (levelDb (got, 1, 0.5, 1.0) == Approx (alone).margin (0.02));
    }

    SECTION ("an effect this build does not have is named, and the sound passes it")
    {
        song.run ("plugin.insert", { { "trackId", track }, { "type", "eq" }, { "parameters", bell (1000, 6) } });
        auto project = song.project.state();

        for (auto& t : project["tracks"])
            for (auto& plugin : t["plugins"])
                plugin["type"] = "shimmer";

        std::vector<std::string> problems;
        REQUIRE (song.host.showProject (project, song.project.folder(), problems).ok);
        REQUIRE (problems.size() == 1);
        CHECK (problems[0].find ("shimmer") != std::string::npos);
        CHECK (problems[0].find ("Track") != std::string::npos);

        const auto file = song.scratch.path / "passed.wav";
        REQUIRE (song.host.renderLoaded (file).ok);
        gk::AudioData got;
        REQUIRE (song.host.readAudio (file, got).ok);
        CHECK (worst (got, { { &a } }) < exact);
    }
}

namespace
{
    // What an effect makes of `sound` while it listens to `heard`, run here by hand
    gk::AudioData byHand (const std::string& type, const gk::AudioData& sound, const gk::AudioData& heard, const json& set, double heardGain = 1.0, double bpm = 0)
    {
        const auto* table = gk::bundledEffect (type);
        REQUIRE (table != nullptr);
        json values = json::object();

        for (const auto& row : (*table)["parameters"])
            values[row["id"].get<std::string>()] = set.value (row["id"].get<std::string>(), row["default"]);

        auto made = gk::makeEffect (type);
        made->set (gk::Parameters (*table, values));
        made->prepare (sound.sampleRate, 2);

        if (bpm > 0)
            made->tempo (bpm);

        const auto frames = static_cast<std::size_t> (sound.frames());
        std::vector<float> left (frames), right (frames), heardLeft (frames, 0.0f), heardRight (frames, 0.0f);

        for (std::size_t f = 0; f < frames; ++f)
        {
            left[f] = sound.samples[f * 2];
            right[f] = sound.samples[f * 2 + 1];

            if (f < static_cast<std::size_t> (heard.frames()))
            {
                heardLeft[f] = static_cast<float> (heard.samples[f * 2] * heardGain);
                heardRight[f] = static_cast<float> (heard.samples[f * 2 + 1] * heardGain);
            }
        }

        float* both[] = { left.data(), right.data() };
        const float* key[] = { heardLeft.data(), heardRight.data() };
        made->processListeningTo (both, 2, key, 2, static_cast<int> (frames));

        auto out = sound;

        for (std::size_t f = 0; f < frames; ++f)
        {
            out.samples[f * 2] = left[f];
            out.samples[f * 2 + 1] = right[f];
        }

        return out;
    }

    gk::AudioData compressedByHandHeard (const gk::AudioData& sound, const gk::AudioData& heard, const json& set, double heardGain = 1.0)
    {
        return byHand ("compressor", sound, heard, set, heardGain);
    }

    gk::AudioData compressedByHandOwn (const gk::AudioData& sound, const json& set)
    {
        return byHand ("compressor", sound, sound, set);
    }

    // Two sounds added up, the second from a place on
    gk::AudioData sumOf (gk::AudioData first, const gk::AudioData& second)
    {
        for (std::size_t i = 0; i < first.samples.size() && i < second.samples.size(); ++i)
            first.samples[i] += second.samples[i];

        return first;
    }

    // Silence, then a tone
    gk::AudioData late (double hz, double silentSeconds, double seconds, double level)
    {
        // `seconds` is the whole length, the silence included
        REQUIRE (silentSeconds <= seconds);
        auto audio = tone (hz, seconds, level);
        std::fill (audio.samples.begin(), audio.samples.begin() + static_cast<std::ptrdiff_t> (std::llround (silentSeconds * rate)) * 2, 0.0f);
        return audio;
    }
}

TEST_CASE ("a compressor on a track turns it down as its curve says")
{
    Song song;
    const auto pad = tone (300, 1.0, 0.5);   // peaks 6 dB under full scale
    const auto track = song.track ("Pad");
    song.clip (track, song.asset ("pad", pad));
    const auto alone = levelDb (pad, 0, 0.5, 1.0);
    const json set = { { "thresholdDb", -24 }, { "ratio", 4 }, { "kneeDb", 0 } };

    const auto id = song.run ("plugin.insert", { { "trackId", track }, { "type", "compressor" }, { "parameters", set } })["plugin"]["id"].get<std::string>();
    auto got = song.render();
    CHECK (song.lastProblems.empty());
    // 18 dB over the threshold come out as 4.5 over
    const auto over = 20.0 * std::log10 (0.5) + 24.0;
    CHECK (levelDb (got, 0, 0.5, 1.0) == Approx (alone - over * 0.75).margin (0.05));
    CHECK (levelDb (got, 1, 0.5, 1.0) == Approx (alone - over * 0.75).margin (0.05));
    // And sample by sample it is what the compressor makes of the file
    const auto byHand1 = compressedByHandOwn (pad, set);
    CHECK (worst (got, { { &byHand1 } }) < exact);

    SECTION ("make-up gain and mix are heard, and taking them back too")
    {
        song.run ("plugin.setParameters", { { "pluginId", id }, { "parameters", { { "makeupGainDb", 6 }, { "mixPercent", 50 } } } });
        const auto expected = 20.0 * std::log10 (0.5 * db (6 - over * 0.75) + 0.5);
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone + expected).margin (0.05));
        song.run ("history.undo", json::object());
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone - over * 0.75).margin (0.05));
    }

    SECTION ("switched off, or with a ratio of 1, it leaves the file as it is")
    {
        song.run ("plugin.bypass", { { "pluginId", id }, { "bypass", true } });
        CHECK (worst (song.render(), { { &pad } }) < exact);
        song.run ("plugin.bypass", { { "pluginId", id }, { "bypass", false } });
        song.run ("plugin.setParameters", { { "pluginId", id }, { "parameters", { { "ratio", 1 } } } });
        CHECK (worst (song.render(), { { &pad } }) < exact);
    }

    SECTION ("the order of the effects on a track is the order the sound passes them in")
    {
        // 12 dB less before the compressor: what is left is over the threshold by 6, and comes out over by 1.5
        const auto eq = song.run ("plugin.insert", { { "trackId", track }, { "type", "eq" }, { "parameters", { { "outputGainDb", -12 } } }, { "index", 0 } })["plugin"]["id"].get<std::string>();
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone - 12 - (over - 12) * 0.75).margin (0.05));
        // 12 dB less after it: the compressor has the whole tone to turn down first
        song.run ("plugin.reorder", { { "pluginId", eq }, { "index", 1 } });
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone - over * 0.75 - 12).margin (0.05));
        song.run ("history.undo", json::object());
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone - 12 - (over - 12) * 0.75).margin (0.05));
    }

    SECTION ("on the master it holds the sum")
    {
        song.run ("plugin.remove", { { "pluginId", id } });
        song.clip (song.track ("Second"), song.asset ("pad again", pad));
        song.run ("plugin.insert", { { "trackId", song.master() }, { "type", "compressor" }, { "parameters", { { "thresholdDb", -24 }, { "ratio", 20 }, { "kneeDb", 0 } } } });
        // Two of them are at full scale: 24 dB over the threshold, of which a twentieth is left
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone + 20.0 * std::log10 (2.0) - 24.0 * 0.95).margin (0.05));
    }
}

TEST_CASE ("a compressor that listens to another track turns its own down by what it hears there")
{
    Song song;
    const auto pad = tone (300, 1.0, 0.5);
    const auto kick = late (60, 0.25, 1.0, 0.25);   // nothing for a quarter of a second, then 12 dB under full scale
    const auto padTrack = song.track ("Pad"), kickTrack = song.track ("Kick");
    song.clip (padTrack, song.asset ("pad", pad));
    song.clip (kickTrack, song.asset ("kick", kick));
    // The kick is muted: what is heard is the pad alone. It is listened to all the same.
    song.run ("track.setMute", { { "trackId", kickTrack }, { "mute", true } });

    // A long release: between two peaks of the kick's slow wave, the gain is let go only a little
    const json set = { { "thresholdDb", -24 }, { "ratio", 4 }, { "kneeDb", 0 }, { "attackMs", 1 }, { "releaseMs", 1000 } };
    auto listening = set;
    listening["sidechainTrackId"] = kickTrack;
    const auto id = song.run ("plugin.insert", { { "trackId", padTrack }, { "type", "compressor" }, { "parameters", listening } })["plugin"]["id"].get<std::string>();
    const auto alone = levelDb (pad, 0, 0.5, 1.0);
    const auto kickOver = 20.0 * std::log10 (0.25) + 24.0;   // 12 dB

    auto got = song.render();
    CHECK (song.lastProblems.empty());
    // Before the kick comes in, the pad is as it is, loud as it is. Then it is down by what the kick is over.
    CHECK (levelDb (got, 0, 0.05, 0.25) == Approx (levelDb (pad, 0, 0.05, 0.25)).margin (0.001));
    CHECK (levelDb (got, 0, 0.5, 1.0) == Approx (alone - kickOver * 0.75).margin (0.1));
    // To the sample: the same as the compressor run by hand on the two files
    const auto byHand2 = compressedByHandHeard (pad, kick, set);
    CHECK (worst (got, { { &byHand2 } }) < exact);

    SECTION ("it hears the other track after that track's volume")
    {
        song.run ("track.setVolume", { { "trackId", kickTrack }, { "volumeDb", -6 } });
        got = song.render();
        CHECK (levelDb (got, 0, 0.5, 1.0) == Approx (alone - (kickOver - 6) * 0.75).margin (0.1));
        const auto byHand3 = compressedByHandHeard (pad, kick, set, db (-6));
        CHECK (worst (got, { { &byHand3 } }) < exact);
    }

    SECTION ("it hears the other track after that track's effects")
    {
        song.run ("plugin.insert", { { "trackId", kickTrack }, { "type", "eq" }, { "parameters", { { "outputGainDb", -9 } } } });
        CHECK (levelDb (song.render(), 0, 0.5, 1.0) == Approx (alone - (kickOver - 9) * 0.75).margin (0.1));
    }

    SECTION ("with the other track heard too, both are in the sum, and only the pad is turned down")
    {
        song.run ("track.setMute", { { "trackId", kickTrack }, { "mute", false } });
        const auto turnedDown = compressedByHandHeard (pad, kick, set);
        CHECK (worst (song.render(), { { &turnedDown }, { &kick } }) < exact);
    }

    SECTION ("a track with nothing on it turns nothing down")
    {
        const auto empty = song.track ("Empty");
        song.run ("plugin.setParameters", { { "pluginId", id }, { "parameters", { { "sidechainTrackId", empty } } } });
        CHECK (worst (song.render(), { { &pad } }) < exact);
    }

    SECTION ("without a track to listen to it hears its own again")
    {
        song.run ("plugin.setParameters", { { "pluginId", id }, { "parameters", { { "sidechainTrackId", nullptr } } } });
        const auto byHand4 = compressedByHandOwn (pad, set);
        CHECK (worst (song.render(), { { &byHand4 } }) < exact);
        song.run ("history.undo", json::object());
        const auto byHand5 = compressedByHandHeard (pad, kick, set);
        CHECK (worst (song.render(), { { &byHand5 } }) < exact);
    }

    SECTION ("the track it listened to is removed: it hears its own")
    {
        song.run ("track.delete", { { "trackId", kickTrack } });
        const auto byHand6 = compressedByHandOwn (pad, set);
        CHECK (worst (song.render(), { { &byHand6 } }) < exact);
    }

    SECTION ("switched off it leaves the pad as it is, and nothing of the kick gets into it")
    {
        song.run ("plugin.bypass", { { "pluginId", id }, { "bypass", true } });
        CHECK (worst (song.render(), { { &pad } }) < exact);
        song.run ("plugin.bypass", { { "pluginId", id }, { "bypass", false } });
        song.run ("plugin.setParameters", { { "pluginId", id }, { "parameters", { { "ratio", 1 } } } });
        CHECK (worst (song.render(), { { &pad } }) < exact);
    }

    SECTION ("what comes after it on the track gets the pad, not the kick")
    {
        // A second compressor that listens to nothing but its own track, and an EQ
        const json second = { { "thresholdDb", -40 }, { "ratio", 2 }, { "kneeDb", 0 }, { "attackMs", 1 }, { "releaseMs", 50 } };
        song.run ("plugin.insert", { { "trackId", padTrack }, { "type", "compressor" }, { "parameters", second } });
        song.run ("plugin.insert", { { "trackId", padTrack }, { "type", "eq" }, { "parameters", { { "outputGainDb", 3 } } } });
        const auto after = compressedByHandOwn (compressedByHandHeard (pad, kick, set), second);
        CHECK (worst (song.render(), { { &after, 0, 0, -1, db (3), db (3) } }) < exact * 2);
    }

    SECTION ("two that listen, one after the other, each to its own track")
    {
        const auto snare = late (200, 0.5, 1.0, 0.125);
        const auto snareTrack = song.track ("Snare");
        song.clip (snareTrack, song.asset ("snare", snare));
        song.run ("track.setMute", { { "trackId", snareTrack }, { "mute", true } });
        auto second = set;
        second["thresholdDb"] = -30;
        auto secondListening = second;
        secondListening["sidechainTrackId"] = snareTrack;
        song.run ("plugin.insert", { { "trackId", padTrack }, { "type", "compressor" }, { "parameters", secondListening } });
        const auto after = compressedByHandHeard (compressedByHandHeard (pad, kick, set), snare, second);
        CHECK (worst (song.render(), { { &after } }) < exact);
    }

    SECTION ("on a bus, a return and the master it listens just the same")
    {
        song.run ("plugin.remove", { { "pluginId", id } });
        const auto expected = compressedByHandHeard (pad, kick, set);

        SECTION ("a bus")
        {
            const auto bus = song.track ("Bus", "bus");
            song.run ("track.routeTo", { { "trackId", padTrack }, { "outputTrackId", bus } });
            song.run ("plugin.insert", { { "trackId", bus }, { "type", "compressor" }, { "parameters", listening } });
            CHECK (worst (song.render(), { { &expected } }) < exact);
        }

        SECTION ("the master")
        {
            song.run ("plugin.insert", { { "trackId", song.master() }, { "type", "compressor" }, { "parameters", listening } });
            CHECK (worst (song.render(), { { &expected } }) < exact);
        }

        SECTION ("a bus that is listened to")
        {
            const auto bus = song.track ("Kicks", "bus");
            song.run ("track.routeTo", { { "trackId", kickTrack }, { "outputTrackId", bus } });
            song.run ("track.setMute", { { "trackId", kickTrack }, { "mute", false } });
            song.run ("track.setMute", { { "trackId", bus }, { "mute", true } });
            auto toBus = listening;
            toBus["sidechainTrackId"] = bus;
            song.run ("plugin.insert", { { "trackId", padTrack }, { "type", "compressor" }, { "parameters", toBus } });
            CHECK (worst (song.render(), { { &expected } }) < exact);
        }
    }

    SECTION ("a project that names a track which is not there says so, and the compressor hears its own")
    {
        auto project = song.project.state();

        for (auto& t : project["tracks"])
            for (auto& plugin : t["plugins"])
                plugin["parameters"]["sidechainTrackId"] = "trk_zzzzzzzzzzzz";

        std::vector<std::string> problems;
        REQUIRE (song.host.showProject (project, song.project.folder(), problems).ok);
        REQUIRE (problems.size() == 1);
        CHECK (problems[0].find ("Pad") != std::string::npos);

        const auto file = song.scratch.path / "own.wav";
        REQUIRE (song.host.renderLoaded (file).ok);
        gk::AudioData heard;
        REQUIRE (song.host.readAudio (file, heard).ok);
        const auto byHand7 = compressedByHandOwn (pad, set);
        CHECK (worst (heard, { { &byHand7 } }) < exact);
    }
}

TEST_CASE ("a gate, a de-esser and a bus compressor in a project sound as they do by hand")
{
    Song song;
    // Something for each of them: a quiet hum all through, a loud low tone that comes in late, and a burst of top
    const auto sound = sumOf (sumOf (tone (120, 1.5, 0.002), late (220, 0.4, 1.5, 0.4)), late (9000, 0.9, 1.5, 0.2));
    const auto track = song.track ("Voice");
    song.clip (track, song.asset ("voice", sound));

    const json gate = { { "thresholdDb", -30 }, { "ratio", 20 }, { "rangeDb", 30 }, { "holdMs", 20 } };
    const json deEsser = { { "frequencyHz", 5000 }, { "thresholdDb", -30 }, { "maxReductionDb", 12 } };
    const json bus = { { "thresholdDb", -20 }, { "ratio", 4 }, { "makeupGainDb", 3 } };

    SECTION ("the gate: the hum is down by its range until the tone opens it")
    {
        song.run ("plugin.insert", { { "trackId", track }, { "type", "gate" }, { "parameters", gate } });
        const auto got = song.render();
        CHECK (song.lastProblems.empty());
        CHECK (levelDb (got, 0, 0.1, 0.35) == Approx (levelDb (sound, 0, 0.1, 0.35) - 30).margin (0.05));
        CHECK (levelDb (got, 0, 0.5, 0.85) == Approx (levelDb (sound, 0, 0.5, 0.85)).margin (0.01));
        const auto expected = byHand ("gate", sound, sound, gate);
        CHECK (worst (got, { { &expected } }) < exact);
    }

    SECTION ("the de-esser: nothing happens until the top comes in")
    {
        song.run ("plugin.insert", { { "trackId", track }, { "type", "deEsser" }, { "parameters", deEsser } });
        const auto got = song.render();
        CHECK (levelDb (got, 0, 0.1, 0.85) == Approx (levelDb (sound, 0, 0.1, 0.85)).margin (0.001));
        CHECK (levelDb (got, 0, 1.0, 1.5) < levelDb (sound, 0, 1.0, 1.5) - 0.5);
        const auto expected = byHand ("deEsser", sound, sound, deEsser);
        CHECK (worst (got, { { &expected } }) < exact);
    }

    SECTION ("the bus compressor on a bus holds what plays into it")
    {
        const auto group = song.track ("Group", "bus");
        const auto second = song.track ("Second voice");
        song.clip (second, song.asset ("second", sound));
        song.run ("track.routeTo", { { "trackId", track }, { "outputTrackId", group } });
        song.run ("track.routeTo", { { "trackId", second }, { "outputTrackId", group } });
        song.run ("plugin.insert", { { "trackId", group }, { "type", "busCompressor" }, { "parameters", bus } });
        const auto both = sumOf (sound, sound);
        const auto got = song.render();
        CHECK (levelDb (got, 0, 1.0, 1.5) < levelDb (both, 0, 1.0, 1.5) - 3);
        const auto expected = byHand ("busCompressor", both, both, bus);
        CHECK (worst (got, { { &expected } }) < exact * 2);
    }

    SECTION ("all three in a row, in their order")
    {
        song.run ("plugin.insert", { { "trackId", track }, { "type", "gate" }, { "parameters", gate } });
        song.run ("plugin.insert", { { "trackId", track }, { "type", "deEsser" }, { "parameters", deEsser } });
        song.run ("plugin.insert", { { "trackId", track }, { "type", "busCompressor" }, { "parameters", bus } });
        const auto gated = byHand ("gate", sound, sound, gate);
        const auto deEssed = byHand ("deEsser", gated, gated, deEsser);
        const auto expected = byHand ("busCompressor", deEssed, deEssed, bus);
        CHECK (worst (song.render(), { { &expected } }) < exact * 2);
    }
}

TEST_CASE ("an effect that is late is made up for: what it does is heard at the place of the sound")
{
    Song song;
    // The saturation works at four times the sample rate, which makes it 76 samples late
    const auto sound = sumOf (tone (220, 1.0, 0.3), late (3000, 0.5, 1.0, 0.2));
    const auto track = song.track ("Bass");
    song.clip (track, song.asset ("bass", sound));
    const json set = { { "driveDb", 18 } };
    const auto id = song.run ("plugin.insert", { { "trackId", track }, { "type", "saturation" }, { "parameters", set } })["plugin"]["id"].get<std::string>();

    // By hand it comes out late; in the project it is where the file is
    auto padded = sound;
    padded.samples.resize (padded.samples.size() + 76 * 2, 0.0f);
    auto expected = byHand ("saturation", padded, padded, set);
    expected.samples.erase (expected.samples.begin(), expected.samples.begin() + 76 * 2);

    SECTION ("on a track")
    {
        const auto got = song.render();
        CHECK (song.lastProblems.empty());
        CHECK (worst (got, { { &expected } }) < exact);
    }

    SECTION ("at a mix of 0 the file comes out as it is, in its place")
    {
        song.run ("plugin.setParameters", { { "pluginId", id }, { "parameters", { { "mixPercent", 0 } } } });
        CHECK (worst (song.render(), { { &sound } }) < exact);
    }

    SECTION ("a track beside it, without the effect, stays in time with it")
    {
        song.run ("plugin.setParameters", { { "pluginId", id }, { "parameters", { { "mixPercent", 0 } } } });
        const auto other = song.track ("Beside");
        song.clip (other, song.asset ("beside", sound));
        CHECK (worst (song.render(), { { &sound, 0, 0, -1, 2.0, 2.0 } }) < exact * 2);
    }

    SECTION ("on a bus and on the master, and two of them in a row")
    {
        song.run ("plugin.remove", { { "pluginId", id } });
        const auto bus = song.track ("Bus", "bus");
        song.run ("track.routeTo", { { "trackId", track }, { "outputTrackId", bus } });
        const auto other = song.track ("Beside");
        song.clip (other, song.asset ("beside", sound));
        const json none = { { "mixPercent", 0 } };
        song.run ("plugin.insert", { { "trackId", bus }, { "type", "saturation" }, { "parameters", none } });
        song.run ("plugin.insert", { { "trackId", bus }, { "type", "saturation" }, { "parameters", none } });
        // The bus is 152 samples late, the track beside it is not: they still add up in time
        CHECK (worst (song.render(), { { &sound, 0, 0, -1, 2.0, 2.0 } }) < exact * 2);

        song.run ("plugin.insert", { { "trackId", song.master() }, { "type", "saturation" }, { "parameters", none } });
        CHECK (worst (song.render(), { { &sound, 0, 0, -1, 2.0, 2.0 } }) < exact * 2);
    }

    SECTION ("a compressor that listens to a track with a late effect on it hears it in time")
    {
        song.run ("plugin.setParameters", { { "pluginId", id }, { "parameters", { { "mixPercent", 0 } } } });
        song.run ("track.setMute", { { "trackId", track }, { "mute", true } });
        const auto pad = tone (500, 1.0, 0.5);
        const auto padTrack = song.track ("Pad");
        song.clip (padTrack, song.asset ("pad", pad));
        const json listening = { { "thresholdDb", -30 }, { "ratio", 4 }, { "kneeDb", 0 }, { "attackMs", 1 }, { "releaseMs", 200 }, { "sidechainTrackId", track } };
        song.run ("plugin.insert", { { "trackId", padTrack }, { "type", "compressor" }, { "parameters", listening } });
        auto plain = listening;
        plain.erase ("sidechainTrackId");
        const auto ducked = compressedByHandHeard (pad, sound, plain);
        CHECK (worst (song.render(), { { &ducked } }) < exact);
    }
}

TEST_CASE ("the limiter in a project sounds as it does by hand, and is in its place")
{
    Song song;
    const auto sound = sumOf (tone (220, 1.0, 0.6), late (3000, 0.5, 1.0, 0.5));
    const auto both = sumOf (sound, sound);   // two tracks of it: well over full scale
    song.clip (song.track ("One"), song.asset ("one", sound));
    song.clip (song.track ("Two"), song.asset ("two", sound));

    // What a limiter is late by at this sample rate: its 5 ms of looking ahead and 37 samples
    auto asked = gk::makeEffect ("limiter");
    asked->prepare (sound.sampleRate, 2);
    const auto lateBy = static_cast<std::size_t> (asked->latencyFrames());
    REQUIRE (lateBy == 277);

    const auto inPlace = [&] (const std::string& type, const gk::AudioData& in, const json& set, std::size_t late)
    {
        auto padded = in;
        padded.samples.resize (padded.samples.size() + late * 2, 0.0f);
        auto out = byHand (type, padded, padded, set);
        out.samples.erase (out.samples.begin(), out.samples.begin() + static_cast<std::ptrdiff_t> (late * 2));
        return out;
    };

    SECTION ("on the master it holds what the tracks add up to")
    {
        song.run ("plugin.insert", { { "trackId", song.master() }, { "type", "limiter" } });
        const auto expected = inPlace ("limiter", both, json::object(), lateBy);
        const auto got = song.render();
        CHECK (song.lastProblems.empty());
        CHECK (worst (got, { { &expected } }) < exact);

        float highest = 0;

        for (const auto sample : got.samples)
            highest = std::max (highest, std::abs (sample));

        CHECK (highest <= std::pow (10.0f, -1.0f / 20.0f) * 1.000001f);
    }

    SECTION ("after a saturation: two effects that are late by different amounts")
    {
        const json drive = { { "driveDb", 12 } }, limit = { { "gainDb", 6 }, { "ceilingDb", -3 } };
        song.run ("plugin.insert", { { "trackId", song.master() }, { "type", "saturation" }, { "parameters", drive } });
        song.run ("plugin.insert", { { "trackId", song.master() }, { "type", "limiter" }, { "parameters", limit } });
        // By hand, one after the other without a cut in between: the limiter also hears what the saturation still
        // gives after the file's end
        auto padded = both;
        padded.samples.resize (padded.samples.size() + (76 + lateBy) * 2, 0.0f);
        const auto bent = byHand ("saturation", padded, padded, drive);
        auto expected = byHand ("limiter", bent, bent, limit);
        expected.samples.erase (expected.samples.begin(), expected.samples.begin() + static_cast<std::ptrdiff_t> ((76 + lateBy) * 2));
        CHECK (worst (song.render(), { { &expected } }) < exact);
    }
}

TEST_CASE ("the delay in a project is on the beat, also through a change of tempo")
{
    Song song;

    SECTION ("at one tempo it sounds as it does by hand at that tempo")
    {
        song.run ("project.setTempo", { { "bpm", 100 } });
        const auto sound = sumOf (tone (330, 2.0, 0.2), late (2000, 0.5, 2.0, 0.2));
        const auto track = song.track ("Lead");
        song.clip (track, song.asset ("lead", sound));
        const json set = { { "note", "1/16" }, { "feedbackPercent", 50 }, { "pingPong", true }, { "lowCutHz", 200 }, { "highCutHz", 5000 } };
        song.run ("plugin.insert", { { "trackId", track }, { "type", "delay" }, { "parameters", set } });
        const auto expected = byHand ("delay", sound, sound, set, 1.0, 100);
        CHECK (worst (song.render(), { { &expected } }) < exact);

        // And not as at another tempo: the test above would not see a delay that never hears of the tempo
        const auto elsewhere = byHand ("delay", sound, sound, set, 1.0, 120);
        CHECK (worst (song.render(), { { &elsewhere } }) > 0.01);
    }

    SECTION ("a click before the change and one after it: each comes back an eighth later, in the tempo it is in")
    {
        // 120 for four beats, which is two seconds, then 90
        song.run ("project.setTempo", { { "tempoMap", json::array ({ { { "beat", 0 }, { "bpm", 120 } }, { { "beat", 4 }, { "bpm", 90 } } }) } });
        auto clicks = steady (5.0, 0.0f);
        const std::size_t first = 24000, second = 144000;   // at 0.5 and at 3 seconds
        clicks.samples[first * 2] = clicks.samples[first * 2 + 1] = 0.5f;
        clicks.samples[second * 2] = clicks.samples[second * 2 + 1] = 0.5f;
        const auto track = song.track ("Clicks");
        song.clip (track, song.asset ("clicks", clicks), { { "seconds", 0 } });
        song.run ("plugin.insert", { { "trackId", track }, { "type", "delay" }, { "parameters", { { "note", "1/8" }, { "feedbackPercent", 0 }, { "mixPercent", 100 } } } });

        // An eighth is 0.25 seconds at 120 and a third of a second at 90
        auto expected = steady (5.0, 0.0f);
        expected.samples[(first + 12000) * 2] = expected.samples[(first + 12000) * 2 + 1] = 0.5f;
        expected.samples[(second + 16000) * 2] = expected.samples[(second + 16000) * 2 + 1] = 0.5f;
        const auto got = song.render();
        CHECK (song.lastProblems.empty());
        CHECK (worst (got, { { &expected } }) < exact);

        // In six-eight the tempo is still counted in quarter notes, and so is the delay's note value
        song.run ("project.setTempo", { { "tempoMap", json::array ({ { { "beat", 0 }, { "bpm", 120 } }, { { "beat", 4 }, { "bpm", 90 } } }) },
                                        { "timeSignature", { { "numerator", 6 }, { "denominator", 8 } } } });
        CHECK (worst (song.render(), { { &expected } }) < exact);
    }
}

TEST_CASE ("the reverb on a return track: the sound, and the room beside it")
{
    Song song;
    const auto sound = sumOf (tone (330, 2.0, 0.2), late (2000, 0.5, 2.0, 0.2));
    const auto track = song.track ("Lead"), back = song.track ("Room", "return");
    song.clip (track, song.asset ("lead", sound));
    song.run ("track.setSend", { { "trackId", track }, { "toTrackId", back }, { "levelDb", 0 } });
    const json set = { { "decaySeconds", 1.2 }, { "mixPercent", 100 } };
    song.run ("plugin.insert", { { "trackId", back }, { "type", "reverb" }, { "parameters", set } });
    const auto room = byHand ("reverb", sound, sound, set);
    const auto got = song.render();
    CHECK (song.lastProblems.empty());
    CHECK (worst (got, { { &sound }, { &room } }) < exact);
}

//==============================================================================
// Automation

namespace
{
    json points (std::initializer_list<std::pair<double, double>> all)
    {
        json list = json::array();

        for (const auto& [beat, value] : all)
            list.push_back ({ { "beat", beat }, { "value", value } });

        return list;
    }

    // What a volume in dB is as a gain: -100 and below is silence
    double heardAt (double decibels) { return decibels <= -100.0 ? 0.0 : db (decibels); }

    // The value of a lane at a time, worked out here from its points in beats: found through the tempo map the long
    // way round, from the time to the beat, and not the way the engine goes, from the beats to times
    double valueAt (const json& lane, const gk::Timeline& timeline, double seconds)
    {
        const auto beat = timeline.beatsAt (seconds);

        // Before the first point. On a point the value is that point's, and of two at one beat the later one's.
        if (beat < lane.front()["beat"].get<double>())
            return lane.front()["value"].get<double>();

        for (std::size_t i = lane.size() - 1;; --i)
        {
            const auto from = lane[i]["beat"].get<double>(), value = lane[i]["value"].get<double>();

            if (from <= beat)
            {
                if (i + 1 == lane.size())
                    return value;

                const auto to = lane[i + 1]["beat"].get<double>();
                return value + (lane[i + 1]["value"].get<double>() - value) * (beat - from) / (to - from);
            }

            if (i == 0)
                return value;
        }
    }

    // `sound` with each side turned by what `gains` gives for a time
    gk::AudioData shaped (const gk::AudioData& sound, const std::function<std::pair<double, double> (double seconds)>& gains)
    {
        auto out = sound;

        for (long long f = 0; f < sound.frames(); ++f)
        {
            const auto [left, right] = gains (static_cast<double> (f) / sound.sampleRate);
            out.samples[static_cast<std::size_t> (f) * 2] = static_cast<float> (sound.samples[static_cast<std::size_t> (f) * 2] * left);
            out.samples[static_cast<std::size_t> (f) * 2 + 1] = static_cast<float> (sound.samples[static_cast<std::size_t> (f) * 2 + 1] * right);
        }

        return out;
    }

    // What an effect makes of `sound` when one of its numbers follows a lane: run here in steps of 64 samples, each
    // with the lane's value at its start, and all the values handed over anew for every step
    gk::AudioData byHandAutomated (const std::string& type, const gk::AudioData& sound, json values, const std::string& parameter, const json& lane, const gk::Timeline& timeline)
    {
        const auto* table = gk::bundledEffect (type);
        REQUIRE (table != nullptr);
        auto made = gk::makeEffect (type);
        made->set (gk::Parameters (*table, values));
        made->prepare (sound.sampleRate, 2);
        const auto frames = sound.frames();
        std::vector<float> left (static_cast<std::size_t> (frames)), right (static_cast<std::size_t> (frames));

        for (long long f = 0; f < frames; ++f)
        {
            left[static_cast<std::size_t> (f)] = sound.samples[static_cast<std::size_t> (f) * 2];
            right[static_cast<std::size_t> (f)] = sound.samples[static_cast<std::size_t> (f) * 2 + 1];
        }

        for (long long f = 0; f < frames; f += 64)
        {
            values[parameter] = valueAt (lane, timeline, static_cast<double> (f) / sound.sampleRate);
            made->set (gk::Parameters (*table, values));
            float* both[] = { left.data() + f, right.data() + f };
            made->process (both, 2, static_cast<int> (std::min<long long> (64, frames - f)));
        }

        auto out = sound;

        for (long long f = 0; f < frames; ++f)
        {
            out.samples[static_cast<std::size_t> (f) * 2] = left[static_cast<std::size_t> (f)];
            out.samples[static_cast<std::size_t> (f) * 2 + 1] = right[static_cast<std::size_t> (f)];
        }

        return out;
    }
}

TEST_CASE ("automation of a track's volume and pan is heard to the sample")
{
    Song song;
    const auto sound = noise (3.0, 2, rate, 11);
    const auto track = song.track ("Lead");
    song.clip (track, song.asset ("lead", sound));
    const auto automate = [&] (const std::string& on, const char* kind, const json& lane)
    {
        song.run ("automation.setPoints", { { "trackId", on }, { "target", { { "kind", kind } } }, { "points", lane } });
    };
    const auto timeline = [&] { return gk::Timeline (song.project.state()); };

    SECTION ("one point is one value: the same as the plain volume, and the plain pan still holds")
    {
        song.run ("track.setPan", { { "trackId", track }, { "pan", 0.5 } });
        automate (track, "volume", points ({ { 4, -6 } }));
        CHECK (worst (song.render(), { { &sound, 0, 0, -1, db (-6) * 0.5, db (-6) * 1.5 } }) < exact);
    }

    SECTION ("a rise, a jump, a fall to silence and back: straight lines in dB between the points")
    {
        // At 120 bpm a beat is half a second
        const auto lane = points ({ { 0.5, -12 }, { 2, 0 }, { 2, -20 }, { 3, -100 }, { 3.5, -100 }, { 4.25, 3 } });
        song.run ("track.setVolume", { { "trackId", track }, { "volumeDb", -30 } });   // not heard while the lane is there
        automate (track, "volume", lane);
        const auto expected = shaped (sound, [&, t = timeline()] (double seconds)
        {
            const auto gain = heardAt (valueAt (lane, t, seconds));
            return std::pair { gain, gain };
        });
        const auto got = song.render();
        CHECK (song.lastProblems.empty());
        CHECK (worst (got, { { &expected } }) < exact);

        // What that was: -12 dB before the first point, silence between beat 3 and 3.5, +3 dB after the last
        CHECK (got.samples[100 * 2] == Approx (sound.samples[100 * 2] * db (-12)).margin (exact));
        CHECK (got.samples[78000 * 2] == 0.0f);
        CHECK (got.samples[120000 * 2] == Approx (sound.samples[120000 * 2] * db (3)).margin (exact));
        // The jump at beat 2 is between two samples: 0 dB right before it, -20 dB on it
        CHECK (got.samples[47999 * 2] == Approx (sound.samples[47999 * 2] * db (-12.0 / 36000)).margin (exact));
        CHECK (got.samples[48000 * 2] == Approx (sound.samples[48000 * 2] * db (-20)).margin (exact));

        // Taken away, the plain volume is back
        song.run ("automation.clear", { { "trackId", track }, { "target", { { "kind", "volume" } } } });
        CHECK (worst (song.render(), { { &sound, 0, 0, -1, db (-30), db (-30) } }) < exact);
    }

    SECTION ("pan, and volume with it")
    {
        const auto pan = points ({ { 0, 0 }, { 2, -1 }, { 4, 1 }, { 5, 0.25 } }), volume = points ({ { 1, -6 }, { 5, -18 } });
        automate (track, "pan", pan);

        const auto onlyPan = shaped (sound, [&, t = timeline()] (double seconds)
        {
            const auto where = valueAt (pan, t, seconds);
            return std::pair { db (-3) * (1 - where), db (-3) * (1 + where) };
        });
        song.run ("track.setVolume", { { "trackId", track }, { "volumeDb", -3 } });
        CHECK (worst (song.render(), { { &onlyPan } }) < exact);

        automate (track, "volume", volume);
        const auto both = shaped (sound, [&, t = timeline()] (double seconds)
        {
            const auto where = valueAt (pan, t, seconds), gain = heardAt (valueAt (volume, t, seconds));
            return std::pair { gain * (1 - where), gain * (1 + where) };
        });
        CHECK (worst (song.render(), { { &both } }) < exact);
    }

    SECTION ("a line over a change of tempo is straight in beats, not in seconds")
    {
        // Beat 2 is at 1 s; from there on a beat takes a second
        song.run ("project.setTempo", { { "tempoMap", json::array ({ { { "beat", 0 }, { "bpm", 120 } }, { { "beat", 2 }, { "bpm", 60 } } }) } });
        const auto lane = points ({ { 1, 0 }, { 3, -24 } });
        automate (track, "volume", lane);
        const auto expected = shaped (sound, [&, t = timeline()] (double seconds)
        {
            const auto gain = heardAt (valueAt (lane, t, seconds));
            return std::pair { gain, gain };
        });
        const auto got = song.render();
        CHECK (worst (got, { { &expected } }) < exact);
        // Half way in beats, at beat 2, it is half way down: after a third of the line's time
        CHECK (got.samples[48000 * 2] == Approx (sound.samples[48000 * 2] * db (-12)).margin (exact));
        CHECK (got.samples[96000 * 2] == Approx (sound.samples[96000 * 2] * db (-24)).margin (exact));
    }

    SECTION ("after an effect that is late, the lane is still on the sound")
    {
        // The saturation is 76 samples late. At a mix of 0 it changes nothing but that.
        song.run ("plugin.insert", { { "trackId", track }, { "type", "saturation" }, { "parameters", { { "mixPercent", 0 } } } });
        const auto lane = points ({ { 1, 0 }, { 1, -100 }, { 2, -100 }, { 2, 0 } });
        automate (track, "volume", lane);
        const auto expected = shaped (sound, [&, t = timeline()] (double seconds)
        {
            const auto gain = heardAt (valueAt (lane, t, seconds));
            return std::pair { gain, gain };
        });
        CHECK (worst (song.render(), { { &expected } }) < exact);
    }

    SECTION ("on a bus and on the master")
    {
        const auto other = noise (3.0, 2, rate, 12);
        const auto second = song.track ("Second"), bus = song.track ("Bus", "bus");
        song.clip (second, song.asset ("second", other));
        song.run ("track.routeTo", { { "trackId", track }, { "outputTrackId", bus } });
        const auto onBus = points ({ { 0, -6 }, { 4, 0 } }), onMaster = points ({ { 2, 0 }, { 6, -100 } }), masterPan = points ({ { 0, -0.5 }, { 6, 0.5 } });
        automate (bus, "volume", onBus);
        automate (song.master(), "volume", onMaster);
        automate (song.master(), "pan", masterPan);

        const auto t = timeline();
        const auto master = [&] (double seconds)
        {
            const auto where = valueAt (masterPan, t, seconds), gain = heardAt (valueAt (onMaster, t, seconds));
            return std::pair { gain * (1 - where), gain * (1 + where) };
        };
        const auto first = shaped (sound, [&] (double seconds)
        {
            const auto [left, right] = master (seconds);
            const auto gain = heardAt (valueAt (onBus, t, seconds));
            return std::pair { gain * left, gain * right };
        });
        const auto beside = shaped (other, master);
        CHECK (worst (song.render(), { { &first }, { &beside } }) < exact * 2);

        // A muted master is silent, lane or not
        song.run ("track.setMute", { { "trackId", song.master() }, { "mute", true } });
        CHECK (worst (song.render(), {}) == 0.0);
    }
}

TEST_CASE ("automation of a send's level is heard to the sample, on the return track only")
{
    Song song;
    const auto sound = noise (3.0, 2, rate, 21), other = noise (3.0, 2, rate, 22);
    const auto track = song.track ("Lead"), second = song.track ("Second"), back = song.track ("Room", "return"), far = song.track ("Hall", "return");
    song.clip (track, song.asset ("lead", sound));
    song.clip (second, song.asset ("second", other));
    song.run ("track.setVolume", { { "trackId", track }, { "volumeDb", -6 } });
    // The return tracks are told apart by their pans: the first is all on the left, the second all on the right
    song.run ("track.setPan", { { "trackId", back }, { "pan", -1 } });
    song.run ("track.setPan", { { "trackId", far }, { "pan", 1 } });
    song.run ("track.setSend", { { "trackId", track }, { "toTrackId", back }, { "levelDb", -40 } });
    song.run ("track.setSend", { { "trackId", track }, { "toTrackId", far }, { "levelDb", -9 } });
    song.run ("track.setSend", { { "trackId", second }, { "toTrackId", back }, { "levelDb", -3 } });
    const auto lane = points ({ { 0, -100 }, { 2, 0 }, { 3, 6 }, { 3, -12 }, { 5, -100 } });
    song.run ("automation.setPoints", { { "trackId", track }, { "target", { { "kind", "send" }, { "toTrackId", back } } }, { "points", lane } });
    const gk::Timeline timeline (song.project.state());

    // On the return: the track after its own volume, at the lane's level. The plain level of the send is not heard.
    const auto sent = shaped (sound, [&] (double seconds) { return std::pair { 2.0 * db (-6) * heardAt (valueAt (lane, timeline, seconds)), 0.0 }; });
    const std::vector<Layer> rest = { { &sound, 0, 0, -1, db (-6), db (-6) }, { &sound, 0, 0, -1, 0.0, 2.0 * db (-6 - 9) }, { &other }, { &other, 0, 0, -1, 2.0 * db (-3), 0.0 } };

    SECTION ("the level follows the lane; the track's other send and the other track's send are as they were")
    {
        auto layers = rest;
        layers.push_back ({ &sent });
        const auto got = song.render();
        CHECK (song.lastProblems.empty());
        CHECK (worst (got, layers) < exact * 3);
    }

    SECTION ("a muted track sends nothing, lane or not")
    {
        song.run ("track.setMute", { { "trackId", track }, { "mute", true } });
        CHECK (worst (song.render(), { { &other }, { &other, 0, 0, -1, 2.0 * db (-3), 0.0 } }) < exact * 2);
    }

    SECTION ("with the lane gone, the plain level is back")
    {
        song.run ("automation.clear", { { "trackId", track }, { "target", { { "kind", "send" }, { "toTrackId", back } } } });
        auto layers = rest;
        layers.push_back ({ &sound, 0, 0, -1, 2.0 * db (-6 - 40), 0.0 });
        CHECK (worst (song.render(), layers) < exact * 3);
    }
}

TEST_CASE ("automation of a number of an effect is heard in steps of 64 samples, counted from the start")
{
    Song song;
    const auto sound = sumOf (tone (220, 3.0, 0.2), noise (3.0, 2, rate, 31));
    const auto track = song.track ("Lead");
    song.clip (track, song.asset ("lead", sound));
    const auto defaults = [] (const std::string& type, const json& set)
    {
        json values = json::object();

        for (const auto& row : (*gk::bundledEffect (type))["parameters"])
            values[row["id"].get<std::string>()] = set.value (row["id"].get<std::string>(), row["default"]);

        return values;
    };
    const auto automate = [&] (const std::string& plugin, const char* parameter, const json& lane)
    {
        song.run ("automation.setPoints", { { "trackId", track }, { "target", { { "kind", "parameter" }, { "pluginId", plugin }, { "parameterId", parameter } } }, { "points", lane } });
    };

    SECTION ("a band of an EQ: its gain through 0 dB, where the band is out of the way, and its frequency")
    {
        const json set = { { "band3.on", true }, { "band3.frequencyHz", 400 }, { "band3.gainDb", 9 }, { "band3.q", 2 }, { "highPass.on", true }, { "highPass.frequencyHz", 60 } };
        const auto id = song.run ("plugin.insert", { { "trackId", track }, { "type", "eq" }, { "parameters", set } })["plugin"]["id"].get<std::string>();
        // 0 dB is met on a step exactly: beat 2 is sample 48000, a whole number of steps
        const auto gain = points ({ { 0, -12 }, { 2, 0 }, { 4, 12 } });
        automate (id, "band3.gainDb", gain);
        const gk::Timeline timeline (song.project.state());
        const auto expected = byHandAutomated ("eq", sound, defaults ("eq", set), "band3.gainDb", gain, timeline);
        const auto got = song.render();
        CHECK (song.lastProblems.empty());
        CHECK (worst (got, { { &expected } }) < exact);
        // It is not what the plain value gives
        CHECK (worst (got, { { &sound } }) > 0.01);

        // No step is heard as a click: from one sample to the next the difference to the sound stays small
        double jump = 0;

        for (long long f = 1; f < got.frames(); ++f)
            jump = std::max (jump, std::abs ((static_cast<double> (got.samples[static_cast<std::size_t> (f) * 2]) - sound.samples[static_cast<std::size_t> (f) * 2])
                                             - (static_cast<double> (got.samples[static_cast<std::size_t> (f - 1) * 2]) - sound.samples[static_cast<std::size_t> (f - 1) * 2])));

        CHECK (jump < 0.05);

        const auto sweep = points ({ { 0, 100 }, { 6, 8000 } });
        song.run ("automation.clear", { { "trackId", track }, { "target", { { "kind", "parameter" }, { "pluginId", id }, { "parameterId", "band3.gainDb" } } } });
        automate (id, "band3.frequencyHz", sweep);
        const auto swept = byHandAutomated ("eq", sound, defaults ("eq", set), "band3.frequencyHz", sweep, timeline);
        CHECK (worst (song.render(), { { &swept } }) < exact);
    }

    SECTION ("an effect that is late: the value is the one for the sound that goes in")
    {
        const json set = { { "driveDb", 0 } };
        const auto id = song.run ("plugin.insert", { { "trackId", track }, { "type", "saturation" }, { "parameters", set } })["plugin"]["id"].get<std::string>();
        const auto drive = points ({ { 1, 0 }, { 1, 30 }, { 3, 6 } });
        automate (id, "driveDb", drive);
        const gk::Timeline timeline (song.project.state());
        auto padded = sound;
        padded.samples.resize (padded.samples.size() + 76 * 2, 0.0f);
        auto expected = byHandAutomated ("saturation", padded, defaults ("saturation", set), "driveDb", drive, timeline);
        expected.samples.erase (expected.samples.begin(), expected.samples.begin() + 76 * 2);
        CHECK (worst (song.render(), { { &expected } }) < exact);
    }

    SECTION ("behind an effect that is late, the steps are still counted from the start of the sound")
    {
        song.run ("plugin.insert", { { "trackId", track }, { "type", "saturation" }, { "parameters", { { "mixPercent", 0 } } } });
        const json set = { { "thresholdDb", -30 }, { "ratio", 4 } };
        const auto id = song.run ("plugin.insert", { { "trackId", track }, { "type", "compressor" }, { "parameters", set } })["plugin"]["id"].get<std::string>();
        const auto makeup = points ({ { 0.3, 0 }, { 2.1, 12 }, { 2.1, 3 }, { 5, 0 } });
        automate (id, "makeupGainDb", makeup);
        const gk::Timeline timeline (song.project.state());
        const auto expected = byHandAutomated ("compressor", sound, defaults ("compressor", set), "makeupGainDb", makeup, timeline);
        CHECK (worst (song.render(), { { &expected } }) < exact);
    }

    SECTION ("an effect that is switched off passes the sound, lane or not")
    {
        const auto id = song.run ("plugin.insert", { { "trackId", track }, { "type", "saturation" } })["plugin"]["id"].get<std::string>();
        automate (id, "driveDb", points ({ { 0, 0 }, { 4, 30 } }));
        song.run ("plugin.bypass", { { "pluginId", id }, { "bypass", true } });
        CHECK (worst (song.render(), { { &sound } }) < exact);
    }
}

//==============================================================================
// Changes on the song as it stands

TEST_CASE ("a change of a value is made on the song as it stands, and sounds as if the song had been built anew")
{
    Song song;
    const auto lead = noise (3.0, 2, rate, 41), second = sumOf (tone (220, 3.0, 0.2), noise (3.0, 2, rate, 42));
    const auto a = song.track ("Lead"), b = song.track ("Second"), bus = song.track ("Bus", "bus"), room = song.track ("Room", "return"), hall = song.track ("Hall", "return");
    song.clip (a, song.asset ("lead", lead));
    const auto clip = song.clip (b, song.asset ("second", second), { { "beats", 1 } });
    song.run ("track.routeTo", { { "trackId", a }, { "outputTrackId", bus } });
    song.run ("track.setSend", { { "trackId", a }, { "toTrackId", room }, { "levelDb", -12 } });
    song.run ("track.setSend", { { "trackId", b }, { "toTrackId", hall }, { "levelDb", -6 } });
    const auto plugin = [&] (const std::string& track, const char* type, json set = json::object())
    {
        return song.run ("plugin.insert", { { "trackId", track }, { "type", type }, { "parameters", std::move (set) } })["plugin"]["id"].get<std::string>();
    };
    const auto eq = plugin (a, "eq", { { "band2.on", true }, { "band2.gainDb", 6 } });
    const auto squeeze = plugin (bus, "compressor", { { "thresholdDb", -30 } });
    const auto space = plugin (room, "reverb", { { "mixPercent", 100 } });
    const auto echo = plugin (hall, "delay", { { "mixPercent", 100 } });
    const auto drive = plugin (b, "saturation");
    const auto top = plugin (song.master(), "limiter");
    const auto sendLane = [&] (const json& lane)
    {
        song.run ("automation.setPoints", { { "trackId", b }, { "target", { { "kind", "send" }, { "toTrackId", hall } } }, { "points", lane } });
    };
    sendLane (points ({ { 0, -20 }, { 4, 0 } }));
    const auto master = song.master();

    const auto first = song.render();
    CHECK (song.lastShown.rebuilt);

    // The same project again: nothing to do, nothing rebuilt, the same samples
    CHECK (song.render().samples == first.samples);
    CHECK_FALSE (song.lastShown.rebuilt);

    // After a command: the render of the song as it was changed in place, against one of a song built anew
    const auto bothWays = [&] (const char* command, json params, bool inPlace = true)
    {
        CAPTURE (command, params.dump());
        song.run (command, std::move (params));
        const auto changed = song.render();
        CHECK (song.lastShown.rebuilt == ! inPlace);
        const auto anew = song.render (gk::Show::afresh);
        CHECK (song.lastShown.rebuilt);
        CHECK (changed.samples == anew.samples);
        return anew;
    };
    const auto target = [] (const char* kind) { return json { { "kind", kind } }; };
    const auto parameter = [] (const std::string& id, const char* name) { return json { { "kind", "parameter" }, { "pluginId", id }, { "parameterId", name } }; };
    auto before = first;
    const auto heard = [&] (const gk::AudioData& now)
    {
        // Each of them is a change that is heard: the test would say little otherwise
        CHECK (now.samples != before.samples);
        before = now;
    };

    SECTION ("levels, pans, mutes and solos")
    {
        heard (bothWays ("track.setVolume", { { "trackId", a }, { "volumeDb", -9 } }));
        heard (bothWays ("track.setPan", { { "trackId", b }, { "pan", -0.7 } }));
        heard (bothWays ("track.setVolume", { { "trackId", bus }, { "volumeDb", 3 } }));
        heard (bothWays ("track.setVolume", { { "trackId", master }, { "volumeDb", -4 } }));
        heard (bothWays ("track.setPan", { { "trackId", master }, { "pan", 0.2 } }));
        heard (bothWays ("track.setMute", { { "trackId", a }, { "mute", true } }));
        heard (bothWays ("track.setMute", { { "trackId", a }, { "mute", false } }));
        heard (bothWays ("track.setSolo", { { "trackId", b }, { "solo", true } }));
        heard (bothWays ("track.setSolo", { { "trackId", bus }, { "solo", true } }));
        heard (bothWays ("track.setSolo", { { "trackId", b }, { "solo", false } }));
        heard (bothWays ("track.setMute", { { "trackId", master }, { "mute", true } }));
        heard (bothWays ("track.setMute", { { "trackId", master }, { "mute", false } }));
        heard (bothWays ("track.setSend", { { "trackId", a }, { "toTrackId", room }, { "levelDb", -3 } }));
        // Undo is a change like any other
        heard (bothWays ("history.undo", json::object()));
        heard (bothWays ("history.redo", json::object()));
    }

    SECTION ("the values of effects, and switching one on and off")
    {
        heard (bothWays ("plugin.setParameters", { { "pluginId", eq }, { "parameters", { { "band2.gainDb", -9 }, { "band5.on", true }, { "band5.gainDb", 4 }, { "highPass.on", true } } } }));
        heard (bothWays ("plugin.setParameters", { { "pluginId", squeeze }, { "parameters", { { "ratio", 10 }, { "makeupGainDb", 6 } } } }));
        heard (bothWays ("plugin.setParameters", { { "pluginId", space }, { "parameters", { { "decaySeconds", 0.6 } } } }));
        // The size of the room: its lines are of another length afterwards
        heard (bothWays ("plugin.setParameters", { { "pluginId", space }, { "parameters", { { "sizePercent", 90 }, { "preDelayMs", 60 } } } }));
        heard (bothWays ("plugin.setParameters", { { "pluginId", echo }, { "parameters", { { "note", "1/8" }, { "feedbackPercent", 60 }, { "pingPong", true } } } }));
        heard (bothWays ("plugin.setParameters", { { "pluginId", drive }, { "parameters", { { "driveDb", 20 } } } }));
        heard (bothWays ("plugin.setParameters", { { "pluginId", top }, { "parameters", { { "gainDb", 12 }, { "ceilingDb", -3 } } } }));
        heard (bothWays ("plugin.bypass", { { "pluginId", eq }, { "bypass", true } }));
        heard (bothWays ("plugin.bypass", { { "pluginId", space }, { "bypass", true } }));
        heard (bothWays ("plugin.bypass", { { "pluginId", eq }, { "bypass", false } }));
    }

    SECTION ("automation: a lane that comes, changes and goes")
    {
        heard (bothWays ("automation.setPoints", { { "trackId", a }, { "target", target ("volume") }, { "points", points ({ { 0, -20 }, { 4, 0 } }) } }));
        heard (bothWays ("automation.setPoints", { { "trackId", a }, { "target", target ("volume") }, { "points", points ({ { 1, 0 }, { 1, -100 }, { 2, -100 }, { 2, 0 } }) } }));
        heard (bothWays ("automation.setPoints", { { "trackId", a }, { "target", target ("pan") }, { "points", points ({ { 0, -1 }, { 6, 1 } }) } }));
        heard (bothWays ("automation.clear", { { "trackId", a }, { "target", target ("volume") } }));
        heard (bothWays ("automation.clear", { { "trackId", a }, { "target", target ("pan") } }));
        heard (bothWays ("automation.setPoints", { { "trackId", master }, { "target", target ("volume") }, { "points", points ({ { 2, 0 }, { 6, -100 } }) } }));
        heard (bothWays ("automation.setPoints", { { "trackId", a }, { "target", parameter (eq, "band2.gainDb") }, { "points", points ({ { 0, -12 }, { 6, 12 } }) } }));
        heard (bothWays ("automation.setPoints", { { "trackId", a }, { "target", parameter (eq, "band2.gainDb") }, { "points", points ({ { 0, 12 }, { 3, -12 } }) } }));
        heard (bothWays ("automation.setPoints", { { "trackId", b }, { "target", parameter (drive, "driveDb") }, { "points", points ({ { 0, 0 }, { 6, 30 } }) } }));
        heard (bothWays ("automation.clear", { { "trackId", a }, { "target", parameter (eq, "band2.gainDb") } }));
        // The points of a send's lane. The lane itself coming or going is another matter: see below.
        heard (bothWays ("automation.setPoints", { { "trackId", b }, { "target", { { "kind", "send" }, { "toTrackId", hall } } }, { "points", points ({ { 0, 0 }, { 4, -100 } }) } }));
    }

    SECTION ("what is not heard at all leaves the song alone")
    {
        const auto same = [&] (const char* command, json params)
        {
            CAPTURE (command);
            song.run (command, std::move (params));
            CHECK (song.render().samples == first.samples);
            CHECK_FALSE (song.lastShown.rebuilt);
        };
        same ("track.update", { { "trackId", a }, { "name", "Lead vocal" }, { "colour", "#3a7bd5" } });
        same ("project.setBrief", { { "brief", "Dry and close." } });
        same ("section.create", { { "name", "Verse" }, { "startBar", 1 }, { "lengthBars", 8 } });
        same ("track.setLocked", { { "trackId", b }, { "locked", true } });
        same ("project.setKey", { { "key", { { "tonic", "D" }, { "mode", "minor" } } } });
    }

    SECTION ("anything else builds the song anew, and says so")
    {
        heard (bothWays ("clip.move", { { "clipId", clip }, { "at", { { "beats", 2 } } } }, false));
        heard (bothWays ("clip.setGain", { { "clipId", clip }, { "gainDb", -6 } }, false));
        heard (bothWays ("plugin.insert", { { "trackId", b }, { "type", "stereoWidth" }, { "parameters", { { "widthPercent", 0 } } } }, false));
        heard (bothWays ("track.routeTo", { { "trackId", b }, { "outputTrackId", bus } }, false));
        heard (bothWays ("project.setTempo", { { "bpm", 90 } }, false));
        // An effect that is late is made up for by all the others: switched off it is not late
        heard (bothWays ("plugin.bypass", { { "pluginId", drive }, { "bypass", true } }, false));
        // A send whose level gets a lane, or loses it, goes another way through the song
        heard (bothWays ("automation.setPoints", { { "trackId", a }, { "target", { { "kind", "send" }, { "toTrackId", room } } }, { "points", points ({ { 0, -100 }, { 4, 0 } }) } }, false));
        heard (bothWays ("automation.clear", { { "trackId", a }, { "target", { { "kind", "send" }, { "toTrackId", room } } } }, false));
        // What an effect listens to
        heard (bothWays ("plugin.setParameters", { { "pluginId", squeeze }, { "parameters", { { "sidechainTrackId", b } } } }, false));
        heard (bothWays ("track.setSend", { { "trackId", b }, { "toTrackId", room }, { "levelDb", -6 } }, false));
        heard (bothWays ("track.delete", { { "trackId", hall } }, false));
    }
}

TEST_CASE ("stretched audio is made beside everything else: with its progress, given up, or failed")
{
    Song song;
    const auto clip = song.clip (song.track ("Noise"), song.asset ("noise", noise (30.0, 2)));
    song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "timeRatio", 1.1 } } } });
    const auto cache = song.project.folder() / "cache" / "stretched";
    const auto files = [&] (const char* ending)
    {
        int count = 0;

        if (fs::is_directory (cache))
            for (const auto& entry : fs::directory_iterator (cache))
                count += entry.path().extension() == ending ? 1 : 0;

        return count;
    };

    // The reference: made while the song is built, as a render does
    const auto reference = song.render();
    REQUIRE (files (".wav") == 1);
    fs::remove_all (cache);

    gk::Shown shown;
    std::vector<std::string> problems;
    const auto show = [&]
    {
        problems.clear();
        REQUIRE (song.host.showProject (song.project.state(), song.project.folder(), problems, gk::Show::afresh, &shown, gk::Stretches::later).ok);
    };
    std::vector<gk::StretchState> states;
    const auto untilOver = [&]
    {
        for (int i = 0; i < 6000 && (states.empty() || states.back().stage == gk::StretchState::Stage::running); ++i)
            song.host.pump (10);

        REQUIRE_FALSE (states.empty());
        REQUIRE (states.back().stage != gk::StretchState::Stage::running);
        song.host.pump (20);   // the work itself ends a moment after it said so
        CHECK_FALSE (song.host.stretching());
    };

    // Shown without waiting: the song is there at once, the clip silent and named
    const auto before = std::chrono::steady_clock::now();
    show();
    const auto showTook = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now() - before).count();
    CHECK (shown.waiting);
    REQUIRE (problems.size() == 1);
    CHECK (problems[0].find ("is being stretched") != std::string::npos);
    CHECK (files (".wav") == 0);
    CHECK_FALSE (song.host.stretchingWhatIsWaitedFor());

    SECTION ("made, with its progress")
    {
        const auto started = std::chrono::steady_clock::now();
        REQUIRE (song.host.startStretching ([&] (const gk::StretchState& state) { states.push_back (state); }).ok);
        CHECK (song.host.stretching());
        CHECK (song.host.stretchingWhatIsWaitedFor());
        CHECK_FALSE (song.host.startStretching ({}).ok);   // one at a time
        untilOver();
        const auto took = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now() - started).count();
        std::cout << "30 seconds of stereo noise stretched beside everything else: " << took << " ms, told of its progress " << states.size()
                  << " times. Showing the song without waiting took " << showTook << " ms." << std::endl;

        CHECK (states.back().stage == gk::StretchState::Stage::done);
        CHECK (states.back().progress == 1.0);
        CHECK (states.back().files == 1);
        CHECK (states.back().failed == 0);
        CHECK (states.size() >= 2);

        for (std::size_t i = 1; i < states.size(); ++i)
            CHECK (states[i].progress >= states[i - 1].progress);

        CHECK (files (".wav") == 1);
        CHECK (files (".part") == 0);
        CHECK_FALSE (song.host.startStretching ({}).ok);   // nothing waits any more

        // Shown again it is heard, and is what a render makes
        show();
        CHECK_FALSE (shown.waiting);
        CHECK (problems.empty());
        CHECK (song.render().samples == reference.samples);
    }

    SECTION ("given up half-way: nothing is left of it, and it is asked for again")
    {
        REQUIRE (song.host.startStretching ([&] (const gk::StretchState& state) { states.push_back (state); }).ok);
        song.host.pump (30);
        song.host.cancelStretching();
        CHECK_FALSE (song.host.stretchingWhatIsWaitedFor());
        untilOver();
        CHECK (states.back().stage == gk::StretchState::Stage::cancelled);
        CHECK (states.back().progress < 1.0);
        CHECK (files (".wav") == 0);
        CHECK (files (".part") == 0);

        show();
        CHECK (shown.waiting);
        states.clear();
        REQUIRE (song.host.startStretching ([&] (const gk::StretchState& state) { states.push_back (state); }).ok);
        untilOver();
        CHECK (states.back().stage == gk::StretchState::Stage::done);
        show();
        CHECK (song.render().samples == reference.samples);
    }

    SECTION ("a song that changes while it is made: the same work goes on, other work does not")
    {
        REQUIRE (song.host.startStretching ([&] (const gk::StretchState& state) { states.push_back (state); }).ok);

        // Another track: the same clip still waits for the same audio
        song.track ("Another");
        show();
        CHECK (shown.waiting);
        CHECK (song.host.stretchingWhatIsWaitedFor());

        // Another stretch: what is being made is not what is waited for
        song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "timeRatio", 1.2 } } } });
        show();
        CHECK (shown.waiting);
        CHECK_FALSE (song.host.stretchingWhatIsWaitedFor());

        // No stretch at all: nothing is waited for
        song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", nullptr } });
        show();
        CHECK_FALSE (shown.waiting);
        CHECK_FALSE (song.host.stretchingWhatIsWaitedFor());
        song.host.cancelStretching();
        untilOver();
    }

    SECTION ("it can't be made: said once, the clip is silent, and it is not tried again")
    {
        // A file where the folder for stretched audio should be
        fs::create_directories (cache.parent_path());
        { std::ofstream (cache) << "in the way"; }
        REQUIRE (song.host.startStretching ([&] (const gk::StretchState& state) { states.push_back (state); }).ok);
        untilOver();
        CHECK (states.back().stage == gk::StretchState::Stage::failed);
        CHECK (states.back().failed == 1);

        show();
        CHECK_FALSE (shown.waiting);
        REQUIRE (problems.size() == 1);
        CHECK (problems[0].find ("could not be stretched") != std::string::npos);
        CHECK_FALSE (song.host.startStretching ({}).ok);
    }
}

TEST_CASE ("a file at another sample rate plays at the right speed and place")
{
    Song song;
    // A click every tenth of a second, at 44.1 kHz, in a 48 kHz project
    gk::AudioData clicks;
    clicks.sampleRate = 44100.0;
    clicks.channels = 1;
    clicks.samples.assign (44100, 0.0f);

    for (int i = 0; i < 10; ++i)
        clicks.samples[static_cast<std::size_t> (i) * 4410 + 2205] = 0.8f;

    song.clip (song.track ("Clicks"), song.asset ("clicks", clicks), { { "seconds", 0.5 } });
    const auto got = song.render();
    CHECK (std::abs (got.frames() - 72000) <= 1);

    for (int i = 0; i < 10; ++i)
    {
        // The loudest sample near where click i belongs: 0.5 s + 0.05 s + i * 0.1 s
        const long long expected = 24000 + 2400 + i * 4800;
        long long loudest = 0;
        float level = 0;

        for (long long f = expected - 200; f < expected + 200; ++f)
            if (std::abs (got.samples[static_cast<std::size_t> (f) * 2]) > level)
            {
                level = std::abs (got.samples[static_cast<std::size_t> (f) * 2]);
                loudest = f;
            }

        CAPTURE (i, loudest, expected, level);
        CHECK (std::abs (loudest - expected) <= 1);
        CHECK (level > 0.3f);
    }
}

TEST_CASE ("a project whose audio file is gone still sounds: the clip is silent and named")
{
    Song song;
    const auto a = noise (0.5, 2, rate, 3), b = noise (0.5, 2, rate, 4);
    const auto track = song.track ("Track");
    song.clip (track, song.asset ("kept", a));
    song.clip (track, song.asset ("lost", b), { { "seconds", 1 } });

    for (const auto& asset : song.project.state()["assets"])
        if (asset["name"] == "lost")
        {
            const auto file = song.project.folder() / gk::pathOf (asset["file"].get<std::string>());
            fs::permissions (file, fs::perms::owner_write, fs::perm_options::add);
            fs::remove (file);
        }

    const auto got = song.render();
    REQUIRE (song.lastProblems.size() == 1);
    CHECK (song.lastProblems.front().find ("\"lost\"") != std::string::npos);
    CHECK (song.lastProblems.front().find ("missing") != std::string::npos);
    CHECK (worst (got, { { &a } }) < exact);
}

TEST_CASE ("an empty project shows and has nothing to render")
{
    Song song;
    std::vector<std::string> problems;
    REQUIRE (song.host.showProject (song.project.state(), song.project.folder(), problems).ok);
    CHECK (problems.empty());
    const auto started = song.start ({ song.scratch.path / "nothing.wav" });
    CHECK_FALSE (started.ok);
    CHECK (started.error.find ("nothing to render") != std::string::npos);
    CHECK (song.host.renderState().stage == gk::RenderState::Stage::none);
}

namespace
{
    // Ten minutes of sound out of one ten-second file
    void fillTenMinutes (Song& song, const gk::AudioData& source)
    {
        const auto asset = song.asset ("long", source);
        const auto track = song.track ("Long");

        for (int i = 0; i < 60; ++i)
            song.clip (track, asset, { { "seconds", i * 10.0 } });

    }

    void pumpUntilOver (gk::Host& host)
    {
        for (int i = 0; i < 6000 && host.renderState().stage == gk::RenderState::Stage::running; ++i)
            host.pump (10);
    }
}

TEST_CASE ("a render runs in slices: it reports how far it is, and its file is there only when it is whole")
{
    Song song;
    const auto source = noise (10.0, 2);
    fillTenMinutes (song, source);
    const auto file = song.scratch.path / "out" / "mix.wav";
    fs::create_directories (file.parent_path());

    std::vector<gk::RenderState> told;
    bool fileSeenEarly = false;
    const auto started = std::chrono::steady_clock::now();
    REQUIRE (song.start ({ file, 0, -1, 0, 24 }, [&] (const gk::RenderState& state)
    {
        told.push_back (state);

        if (state.stage == gk::RenderState::Stage::running && fs::exists (file))
            fileSeenEarly = true;
    }).ok);

    CHECK (song.host.renderState().stage == gk::RenderState::Stage::running);
    CHECK_FALSE (song.start ({ song.scratch.path / "second.wav" }).ok);   // one at a time
    CHECK_FALSE (fs::exists (file));

    // The render has its own build of the project: a change made now, and shown, does not reach it
    song.run ("track.setMute", { { "trackId", song.project.state()["tracks"][0]["id"] }, { "mute", true } });
    std::vector<std::string> problems;
    REQUIRE (song.host.showProject (song.project.state(), song.project.folder(), problems).ok);

    // The engine's thread is free between slices: something posted while the render runs gets its turn before the end
    bool posted = false;
    gk::RenderState::Stage stageWhenPosted = gk::RenderState::Stage::none;
    song.host.post ([&] { posted = true; stageWhenPosted = song.host.renderState().stage; });

    pumpUntilOver (song.host);
    const auto took = std::chrono::duration<double> (std::chrono::steady_clock::now() - started).count();

    REQUIRE (song.host.renderState().stage == gk::RenderState::Stage::done);
    CHECK (posted);
    CHECK (stageWhenPosted == gk::RenderState::Stage::running);
    CHECK_FALSE (fileSeenEarly);
    REQUIRE (told.size() >= 3);
    CHECK (told.back().stage == gk::RenderState::Stage::done);
    CHECK (told.back().progress == 1.0);

    for (std::size_t i = 1; i < told.size(); ++i)
        CHECK (told[i].progress >= told[i - 1].progress);

    CHECK (fs::exists (file));
    CHECK_FALSE (fs::exists (fs::path (file).concat (".part")));
    gk::AudioData got;
    REQUIRE (song.host.readAudio (file, got).ok);
    CHECK (got.frames() == 600 * 48000);
    CHECK (got.channels == 2);
    std::cout << "render job: 10 minutes of one track to 24-bit took " << took << " s (" << 600.0 / took << " times as fast as playing it), "
              << told.size() << " progress reports\n";

    // 24 bits: within one step of the source, in the first ten seconds and the last
    double off = 0;

    for (std::size_t i = 0; i < source.samples.size(); ++i)
        off = std::max ({ off, std::abs (static_cast<double> (got.samples[i]) - source.samples[i]),
                          std::abs (static_cast<double> (got.samples[got.samples.size() - source.samples.size() + i]) - source.samples[i]) });

    CHECK (off < 1.0 / 8388608.0 + 1.0e-7);
}

TEST_CASE ("a render that is cancelled leaves no file, and the next one works")
{
    Song song;
    const auto source = noise (10.0, 2);
    fillTenMinutes (song, source);
    const auto file = song.scratch.path / "mix.wav";

    gk::RenderState last;
    REQUIRE (song.start ({ file }, [&] (const gk::RenderState& state) { last = state; }).ok);

    for (int i = 0; i < 200 && song.host.renderState().progress < 0.02; ++i)
        song.host.pump (5);

    REQUIRE (song.host.renderState().stage == gk::RenderState::Stage::running);
    song.host.cancelRender();
    CHECK (song.host.renderState().stage == gk::RenderState::Stage::cancelled);
    CHECK (last.stage == gk::RenderState::Stage::cancelled);
    song.host.pump (50);
    CHECK_FALSE (fs::exists (file));
    CHECK_FALSE (fs::exists (fs::path (file).concat (".part")));
    song.host.cancelRender();   // nothing to cancel: nothing happens

    // A stretch of it, afterwards
    REQUIRE (song.start ({ file, 15.0, 16.0 }).ok);
    pumpUntilOver (song.host);
    REQUIRE (song.host.renderState().stage == gk::RenderState::Stage::done);
    gk::AudioData got;
    REQUIRE (song.host.readAudio (file, got).ok);
    CHECK (got.frames() == 48000);
    CHECK (worst (got, { { &source, 0, 5 * 48000, 48000 } }) < exact);
}

TEST_CASE ("a render replaces a file that is in the way only when it is done")
{
    Song song;
    const auto source = noise (10.0, 2);
    fillTenMinutes (song, source);
    const auto file = song.scratch.path / "mix.wav";
    REQUIRE (song.host.writeWav (file, steady (0.1, 0.25f)).ok);

    REQUIRE (song.start ({ file }).ok);
    song.host.pump (30);
    song.host.cancelRender();
    gk::AudioData before;
    REQUIRE (song.host.readAudio (file, before).ok);
    CHECK (before.frames() == 4800);   // the old file, untouched

    REQUIRE (song.start ({ file, 0, 1 }).ok);
    pumpUntilOver (song.host);
    gk::AudioData after;
    REQUIRE (song.host.readAudio (file, after).ok);
    CHECK (after.frames() == 48000);
}

TEST_CASE ("a project plays: the transport moves and the master's meter shows it")
{
    const gk::Schemas& schemas = gkt::sharedSchemas();
    Scratch scratch;
    gk::Host host (gk::Device::clock);
    gk::ProjectOptions options;
    options.probeAudio = [&] (const fs::path& file)
    {
        gk::AudioInfo info;
        REQUIRE (host.audioInfo (file, info).ok);
        return gk::AudioFileInfo { info.sampleRate, info.lengthSeconds, info.channels };
    };
    gk::ProjectHost project (schemas, options);
    project.execute ("project.create", with ({ { "folder", text (scratch.path / "song") }, { "name", "Song" } }, user));
    const auto file = scratch.path / "tone.wav";
    REQUIRE (host.writeWav (file, steady (3.0, 0.5f)).ok);
    const auto asset = project.execute ("asset.import", with ({ { "path", text (file) } }, user)).result["asset"]["id"];
    const auto track = project.execute ("track.create", with ({ { "kind", "audio" }, { "name", "Tone" } }, user)).result["track"]["id"];
    project.execute ("clip.add", with ({ { "trackId", track }, { "assetId", asset }, { "at", { { "seconds", 1 } } } }, user));

    std::vector<std::string> problems;
    REQUIRE (host.showProject (project.state(), project.folder(), problems).ok);
    CHECK (host.transport().length == Approx (4.0));

    float loudest = -100.0f;
    host.onMeter ([&] (const gk::Meter& meter) { loudest = std::max (loudest, meter.peakDb[0]); });
    REQUIRE (host.play (1.5).ok);

    for (int i = 0; i < 100 && host.transport().seconds < 2.0; ++i)
        host.pump (20);

    CHECK (host.transport().playing);
    CHECK (host.transport().seconds >= 2.0);
    CHECK (loudest == Approx (-6.02).margin (0.5));
    REQUIRE (host.stop().ok);
    CHECK_FALSE (host.transport().playing);

    SECTION ("each track has a level of its own, after its fader, and a picture of what is in its sound")
    {
        // A second track: a tone of 1 kHz at a quarter of full scale, 6 dB down on its fader
        const auto sine = scratch.path / "sine.wav";
        REQUIRE (host.writeWav (sine, tone (1000.0, 3.0, 0.25)).ok);
        const auto sineAsset = project.execute ("asset.import", with ({ { "path", text (sine) } }, user)).result["asset"]["id"];
        const auto second = project.execute ("track.create", with ({ { "kind", "audio" }, { "name", "Sine" } }, user)).result["track"]["id"];
        project.execute ("clip.add", with ({ { "trackId", second }, { "assetId", sineAsset }, { "at", { { "seconds", 1 } } } }, user));
        project.execute ("track.setVolume", with ({ { "trackId", second }, { "volumeDb", -6 } }, user));
        REQUIRE (host.showProject (project.state(), project.folder(), problems).ok);

        gk::Meter last;
        host.onMeter ([&] (const gk::Meter& meter) { last = meter; });
        REQUIRE (host.play (1.5).ok);

        for (int i = 0; i < 100 && host.transport().seconds < 2.0; ++i)
            host.pump (20);

        REQUIRE (host.stop().ok);

        // In the project's order: the two tracks, and the master last
        const auto& tracks = project.state()["tracks"];
        REQUIRE (tracks.size() == 3);
        REQUIRE (last.trackPeakDb.size() == 3);
        std::size_t toneAt = 0, sineAt = 0, masterAt = 0;

        for (std::size_t i = 0; i < tracks.size(); ++i)
            (tracks[i]["id"] == track ? toneAt : tracks[i]["id"] == second ? sineAt : masterAt) = i;

        CHECK (last.trackPeakDb[toneAt] == Approx (-6.02).margin (0.1));
        CHECK (last.trackPeakDb[sineAt] == Approx (-18.06).margin (0.2));   // a quarter, and 6 dB less
        CHECK (last.trackPeakDb[masterAt] == Approx (-4.08).margin (0.3));  // a half and an eighth

        // The bands of each: the tone's band is the fullest of its track, at about what a sine of that level reads
        const auto& centres = gk::bandCentres();
        REQUIRE (last.bands == static_cast<int> (centres.size()));
        REQUIRE (last.trackBandsDb.size() == 3 * centres.size());
        const auto* of = last.trackBandsDb.data() + sineAt * centres.size();
        const auto fullest = static_cast<std::size_t> (std::max_element (of, of + centres.size()) - of);
        CHECK (centres[fullest] == 1000.0);
        // (On the scale of bandsOverTime, where a tone on both sides reads 3 dB more than on one)
        CHECK (of[fullest] == Approx (-15.05).margin (1.0));
        CHECK (of[fullest - 6] < of[fullest] - 40.0f);   // two octaves down there is nothing of it

        // Nothing goes by once the song stands: the next time it plays, a track that is silent reads silence
        project.execute ("track.setMute", with ({ { "trackId", second }, { "mute", true } }, user));
        REQUIRE (host.showProject (project.state(), project.folder(), problems).ok);
        REQUIRE (host.play (0.2).ok);

        for (int i = 0; i < 100 && host.transport().seconds < 0.7; ++i)
            host.pump (20);

        REQUIRE (host.stop().ok);
        REQUIRE (last.trackPeakDb.size() == 3);
        CHECK (last.trackPeakDb[toneAt] == Approx (-100.0f));   // before its clip begins
        CHECK (last.trackPeakDb[masterAt] == Approx (-100.0f));
    }

    SECTION ("the meter shows what goes out: with the master's own volume, pan and mute")
    {
        const auto master = project.state()["tracks"].back()["id"];
        float left = -100.0f, right = -100.0f;
        host.onMeter ([&] (const gk::Meter& meter) { left = meter.peakDb[0]; right = meter.peakDb[1]; });

        // Played from 1.5 s each time, for half a second: the last frame is the level as it stands
        const auto shown = [&] (const char* command, const json& values)
        {
            auto params = with (values, user);
            params["trackId"] = master;
            project.execute (command, params);
            REQUIRE (host.showProject (project.state(), project.folder(), problems).ok);
            REQUIRE (host.play (1.5).ok);

            for (int i = 0; i < 100 && host.transport().seconds < 2.0; ++i)
                host.pump (20);

            REQUIRE (host.stop().ok);
        };

        shown ("track.setVolume", { { "volumeDb", -12 } });
        CHECK (left == Approx (-18.06).margin (0.1));
        CHECK (right == Approx (-18.06).margin (0.1));

        // Panned half to the left: the left side at one and a half (3.5 dB over), the right at half (6 dB under)
        shown ("track.setPan", { { "pan", -0.5 } });
        CHECK (left == Approx (-14.54).margin (0.1));
        CHECK (right == Approx (-24.08).margin (0.1));

        shown ("track.setMute", { { "mute", true } });
        CHECK (left == Approx (-100.0f));
        CHECK (right == Approx (-100.0f));
    }

    SECTION ("a master with more effects than Tracktion takes by itself: every one is heard, and the meter still reads")
    {
        // Tracktion takes four plugins on the master unless told otherwise, and the engine puts two of its own
        // there. Six effects of 2 dB less each: all of them in the sound is 12 dB less.
        const auto master = project.state()["tracks"].back()["id"];

        for (int i = 0; i < 6; ++i)
            project.execute ("plugin.insert", with ({ { "trackId", master }, { "type", "eq" }, { "parameters", { { "outputGainDb", -2 } } } }, user));

        float left = -100.0f;
        host.onMeter ([&] (const gk::Meter& meter) { left = meter.peakDb[0]; });

        const auto played = [&]
        {
            REQUIRE (host.showProject (project.state(), project.folder(), problems).ok);
            REQUIRE (host.play (1.5).ok);

            for (int i = 0; i < 100 && host.transport().seconds < 2.0; ++i)
                host.pump (20);

            REQUIRE (host.stop().ok);
        };

        played();
        CHECK (problems.empty());
        CHECK (left == Approx (-18.06).margin (0.1));

        // A plugin that is in no list is let go of by Tracktion within a second or two. None was left out, so
        // after that time a move of the master's fader, made on the song as it stands, still finds every one.
        host.pump (2500);
        project.execute ("track.setVolume", with ({ { "trackId", master }, { "volumeDb", -6 } }, user));
        played();
        CHECK (left == Approx (-24.08).margin (0.1));

        for (int i = 0; i < 6; ++i)
            project.execute ("plugin.bypass", with ({ { "pluginId", project.state()["tracks"].back()["plugins"][static_cast<std::size_t> (i)]["id"] }, { "bypass", true } }, user));

        played();
        CHECK (left == Approx (-12.04).margin (0.1));
    }

    SECTION ("seek moves it, playing or not, and never past the end")
    {
        REQUIRE (host.seek (0.5).ok);
        CHECK (host.transport().seconds == Approx (0.5));
        REQUIRE (host.seek (99).ok);
        CHECK (host.transport().seconds == Approx (4.0));
        CHECK_FALSE (host.seek (-1).ok);
    }

    SECTION ("playback stops at the end of the last clip, and says so")
    {
        int told = 0;
        host.onStoppedAtEnd ([&] { ++told; });
        REQUIRE (host.play (3.7).ok);

        for (int i = 0; i < 150 && host.transport().playing; ++i)
            host.pump (20);

        CHECK_FALSE (host.transport().playing);
        CHECK (host.transport().seconds == Approx (4.0));
        CHECK (told == 1);
    }
}

namespace
{
    // A project with one steady tone of 20 seconds at -6 dB, shown on an engine that plays at the speed of a sound card
    struct Playing
    {
        Playing() : host (gk::Device::clock), project (schemas, options())
        {
            project.execute ("project.create", with ({ { "folder", text (scratch.path / "song") }, { "name", "Song" } }, user));
            const auto file = scratch.path / "tone.wav";
            REQUIRE (host.writeWav (file, steady (20.0, 0.5f)).ok);
            const auto asset = run ("asset.import", { { "path", text (file) } })["asset"]["id"];
            track = run ("track.create", { { "kind", "audio" }, { "name", "Tone" } })["track"]["id"].get<std::string>();
            clip = run ("clip.add", { { "trackId", track }, { "assetId", asset }, { "at", { { "beats", 0 } } } })["clip"]["id"].get<std::string>();
            host.onMeter ([this] (const gk::Meter& meter) { level = meter.peakDb[0]; ++meters; });
            show();
            REQUIRE (shown.rebuilt);
        }

        gk::ProjectOptions options()
        {
            gk::ProjectOptions o;
            o.probeAudio = [this] (const fs::path& file)
            {
                gk::AudioInfo info;
                REQUIRE (host.audioInfo (file, info).ok);
                return gk::AudioFileInfo { info.sampleRate, info.lengthSeconds, info.channels };
            };
            return o;
        }

        json run (const std::string& command, json params) { return project.execute (command, with (std::move (params), user)).result; }

        void show()
        {
            std::vector<std::string> problems;
            REQUIRE (host.showProject (project.state(), project.folder(), problems, gk::Show::asNeeded, &shown).ok);
        }

        // Lets the engine run until the meter reads `db`, and says how many milliseconds that took: -1 if it never did
        int untilLevel (double db, int atMostMs = 2000)
        {
            const auto from = std::chrono::steady_clock::now();
            const auto passed = [&] { return static_cast<int> (std::chrono::duration_cast<std::chrono::milliseconds> (std::chrono::steady_clock::now() - from).count()); };

            while (passed() < atMostMs)
            {
                if (std::abs (level - db) < 0.5)
                    return passed();

                host.pump (5);
            }

            return -1;
        }

        const gk::Schemas& schemas = gkt::sharedSchemas();
        Scratch scratch;
        gk::Host host;
        gk::ProjectHost project;
        gk::Shown shown;
        std::string track, clip;
        float level = -100.0f;
        int meters = 0;
    };
}

TEST_CASE ("a change while the song plays: no gap, and heard at once")
{
    Playing song;
    REQUIRE (song.host.play (1.0).ok);
    REQUIRE (song.untilLevel (-6.02) >= 0);

    int stopped = 0;
    song.host.onStoppedAtEnd ([&] { ++stopped; });
    const auto placeBefore = song.host.transport().seconds;
    const auto clockBefore = std::chrono::steady_clock::now();

    // Down by 12 dB: how long until the sound that is played is at the new level. The blocks the output is given are
    // looked at, each about 11 ms long.
    CHECK (song.host.playedPeak() == Approx (0.5).epsilon (0.01));
    const auto since = [] (std::chrono::steady_clock::time_point from) { return std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now() - from).count(); };

    // From here on the steps between samples are counted: what came before, the start of playing from silence into
    // a steady level, is a step of its own and none of the change's. (It was counted in at first, and was what this
    // test reported for the change of level: 0.0125 mostly, 0.1 now and then.)
    song.host.playedStep();
    const auto changedAt = std::chrono::steady_clock::now();
    song.run ("track.setVolume", { { "trackId", song.track }, { "volumeDb", -12 } });
    const auto commandTook = since (changedAt);
    song.show();
    CHECK_FALSE (song.shown.rebuilt);
    double heardAfter = -1, lowest = 1.0, highest = 0.0;

    for (int i = 0; i < 1000 && heardAfter < 0; ++i)
    {
        const auto peak = song.host.playedPeak();
        lowest = std::min (lowest, peak);
        highest = std::max (highest, peak);

        if (std::abs (peak - 0.5 * db (-12)) < 0.002)
            heardAfter = since (changedAt);
        else
            song.host.pump (1);
    }

    // No gap: on the way no block was quieter than the new level or louder than the old one
    CHECK (lowest > 0.5 * db (-12) - 0.002);
    CHECK (highest < 0.5 + 0.002);

    // The meter is read 20 times a second and gives the highest level since it was last read: it shows the new level
    // alone two or three readings later
    const auto onMeter = song.untilLevel (-18.06);
    std::cout << "a change of level while playing: in the sound after " << heardAfter << " ms (from the command to the first block that is all at the new level; "
              << commandTook << " ms of it is the command itself, with its line in the log on the disk), on the meter after " << heardAfter + onMeter << " ms" << std::endl;
    CHECK (heardAfter >= 0);
    // Held to 100 ms on a computer of one's own. A shared build machine stands still for longer than that now and then.
    CHECK (heardAfter < (std::getenv ("CI") != nullptr ? 1000 : 100));
    CHECK (onMeter >= 0);

    // An effect's value, a mute, a lane: each in place, each heard, and none of them a click. The tone is a steady
    // level, so every step between two samples is the change itself: all at once, a change is one big step.
    const auto withoutAClick = [&] (const char* what, double atOnce)
    {
        const auto step = song.host.playedStep();
        std::cout << what << ": the biggest step between two samples was " << step << ", against " << atOnce << " had it been made at once" << std::endl;
        CHECK (step < 0.2 * atOnce);
        CHECK (step > 0);
    };
    withoutAClick ("a track's level down by 12 dB while playing", 0.5 - 0.5 * db (-12));

    const auto eq = song.run ("plugin.insert", { { "trackId", song.track }, { "type", "eq" } })["plugin"]["id"].get<std::string>();
    const auto place = song.host.transport().seconds;
    song.show();
    CHECK (song.shown.rebuilt);   // an effect that comes is built in: playback is taken up again where it was
    REQUIRE (song.host.play (place).ok);
    REQUIRE (song.untilLevel (-18.06) >= 0);

    song.host.playedStep();
    song.run ("plugin.setParameters", { { "pluginId", eq }, { "parameters", { { "outputGainDb", 6 } } } });
    song.show();
    CHECK_FALSE (song.shown.rebuilt);
    CHECK (song.untilLevel (-12.04) >= 0);
    withoutAClick ("an effect's gain up by 6 dB while playing", 0.5 * db (-6) - 0.5 * db (-12));

    song.run ("automation.setPoints", { { "trackId", song.track }, { "target", { { "kind", "volume" } } }, { "points", { { { "beat", 0 }, { "value", -24 } } } } });
    song.show();
    CHECK_FALSE (song.shown.rebuilt);
    CHECK (song.untilLevel (-24.02) >= 0);   // the tone's -6 dB, the lane's -24 and the EQ's 6: the plain -12 is not heard
    withoutAClick ("a lane that comes, 12 dB below the plain level", 0.5 * db (-6) - 0.5 * db (-18));

    song.run ("track.setMute", { { "trackId", song.track }, { "mute", true } });
    song.show();
    CHECK_FALSE (song.shown.rebuilt);
    CHECK (song.untilLevel (-100.0) >= 0);
    withoutAClick ("a mute", 0.5 * db (-18));

    song.run ("history.undo", json::object());
    song.show();
    CHECK_FALSE (song.shown.rebuilt);
    CHECK (song.untilLevel (-24.02) >= 0);
    withoutAClick ("a mute taken back", 0.5 * db (-18));

    // All the while it played on: it is where the clock says, and it was never stopped
    const auto passed = std::chrono::duration<double> (std::chrono::steady_clock::now() - clockBefore).count();
    CHECK (song.host.transport().playing);
    CHECK (stopped == 0);
    // One build in between took it back to where it stood, so it is no further than the clock, and not far behind
    CHECK (song.host.transport().seconds <= placeBefore + passed + 0.1);
    CHECK (song.host.transport().seconds > placeBefore + 0.5 * passed);
}

TEST_CASE ("a loop is played round and round, and kept when the song is changed")
{
    Playing song;
    CHECK_FALSE (song.host.transport().looping);
    CHECK_FALSE (song.host.setLoop (2.0, 2.0).ok);
    CHECK_FALSE (song.host.setLoop (-1.0, 2.0).ok);
    REQUIRE (song.host.setLoop (1.0, 1.4).ok);
    CHECK (song.host.transport().looping);
    CHECK (song.host.transport().loopFrom == Approx (1.0));
    CHECK (song.host.transport().loopTo == Approx (1.4));

    const auto staysInside = [&] (double from, double to, int forMs)
    {
        double lowest = 1.0e9, highest = -1.0;
        bool wentBack = false;
        auto last = song.host.transport().seconds;

        for (int i = 0; i < forMs / 10; ++i)
        {
            song.host.pump (10);
            const auto now = song.host.transport().seconds;
            wentBack = wentBack || now < last - 0.05;
            last = now;
            lowest = std::min (lowest, now);
            highest = std::max (highest, now);
        }

        CAPTURE (lowest, highest);
        CHECK (lowest >= from - 0.05);
        CHECK (highest <= to + 0.05);
        CHECK (wentBack);   // it came round at least once
        CHECK (song.host.transport().playing);
    };

    REQUIRE (song.host.play (1.0).ok);
    staysInside (1.0, 1.4, 1200);

    SECTION ("a change in place and a change that builds the song anew both leave the loop where it is")
    {
        song.run ("track.setVolume", { { "trackId", song.track }, { "volumeDb", -3 } });
        song.show();
        CHECK_FALSE (song.shown.rebuilt);
        staysInside (1.0, 1.4, 900);

        song.run ("clip.setGain", { { "clipId", song.clip }, { "gainDb", -3 } });
        const auto place = song.host.transport().seconds;
        song.show();
        CHECK (song.shown.rebuilt);
        CHECK (song.host.transport().looping);
        CHECK (song.host.transport().loopFrom == Approx (1.0));
        REQUIRE (song.host.play (place).ok);
        staysInside (1.0, 1.4, 900);
    }

    SECTION ("another loop is taken up while it plays, and without one it plays on")
    {
        REQUIRE (song.host.setLoop (3.0, 3.3).ok);
        REQUIRE (song.host.seek (3.0).ok);

        // Held to the new loop from the first look on. (Tracktion by itself gives what plays the new loop only
        // every fifth of a second, and held the seek to the old one until then: the old stretch went on playing,
        // seen here now and then as a place of 1.19. The engine now hands the loop over itself, at once.)
        staysInside (3.0, 3.3, 900);

        // Without a seek, what plays goes to the start of the new loop by itself. The place that is reported
        // follows with the next look Tracktion takes at it, 50 times a second
        REQUIRE (song.host.setLoop (5.0, 5.2).ok);
        song.host.pump (100);
        staysInside (5.0, 5.2, 600);
        REQUIRE (song.host.setLoop (3.0, 3.3).ok);
        song.host.pump (100);
        staysInside (3.0, 3.3, 600);

        song.host.clearLoop();
        CHECK_FALSE (song.host.transport().looping);
        const auto from = song.host.transport().seconds;

        for (int i = 0; i < 60; ++i)
            song.host.pump (10);

        CHECK (song.host.transport().seconds > from + 0.3);
        CHECK (song.host.transport().seconds > 3.4);
    }

    SECTION ("a loop past the end stops at the end; one that starts there is none")
    {
        REQUIRE (song.host.setLoop (19.0, 60.0).ok);
        CHECK (song.host.transport().loopTo == Approx (20.0));
        REQUIRE (song.host.setLoop (25.0, 30.0).ok);
        CHECK_FALSE (song.host.transport().looping);
    }
}

TEST_CASE ("files are taken as WAV, AIFF, FLAC and Ogg Vorbis, and each plays as what it holds")
{
    Song song;
    const auto source = noise (1.0, 2);
    const auto track = song.track ("Noise");

    SECTION ("AIFF and FLAC at 24 bits: the same samples, to the 24th bit")
    {
        for (const char* ending : { ".aiff", ".aif", ".flac" })
        {
            CAPTURE (ending);
            Song one;
            const auto id = one.asset ("noise", source, ending);
            const auto asset = one.project.state()["assets"][0];
            CHECK (asset["sampleRate"] == 48000.0);
            CHECK (asset["channels"] == 2);
            CHECK (asset["lengthSeconds"] == Approx (1.0));
            CHECK (asset["file"] == std::string ("audio/noise") + ending);
            one.clip (one.track ("Noise"), id);
            CHECK (worst (one.render(), { { &source } }) < 1.0 / 8388608.0 + 1.0e-7);

            // FLAC is played from a decoded copy in the cache, AIFF as it is
            const auto decoded = one.project.folder() / "cache" / "decoded" / (id + ".wav");
            CHECK (fs::exists (decoded) == (std::string (ending) == ".flac"));

            if (fs::exists (decoded))
            {
                // The cache can go: the copy is made again, and a copy that is not whole is not used
                fs::remove (decoded);
                CHECK (worst (one.render(), { { &source } }) < 1.0 / 8388608.0 + 1.0e-7);
                CHECK (fs::exists (decoded));
                halve (decoded);
                const auto half = fs::file_size (decoded);
                CHECK (worst (one.render(), { { &source } }) < 1.0 / 8388608.0 + 1.0e-7);
                CHECK (fs::file_size (decoded) > half);   // made again, not played as it was
                CHECK (one.lastProblems.empty());
            }
        }
    }

    SECTION ("Ogg Vorbis loses some of the sound, not its place or its level")
    {
        // A tone, which Vorbis keeps well: noise it would rightly throw most of away
        gk::AudioData tone;
        tone.sampleRate = rate;
        tone.channels = 2;

        for (int f = 0; f < 48000; ++f)
            for (int c = 0; c < 2; ++c)
                tone.samples.push_back (static_cast<float> (0.5 * std::sin (2.0 * 3.14159265358979323846 * 440.0 * f / rate) * (f < 4800 ? f / 4800.0 : 1.0)));

        song.clip (track, song.asset ("tone", tone, ".ogg"), { { "seconds", 0.5 } });
        const auto asset = song.project.state()["assets"][0];
        CHECK (asset["lengthSeconds"] == Approx (1.0).margin (0.001));
        const auto got = song.render();
        CHECK (std::abs (got.frames() - 72000) <= 2);
        const auto off = worst (got, { { &tone, 24000 } });
        std::cout << "Ogg Vorbis at its best quality: furthest from the source " << off << " of full scale\n";
        CHECK (off < 0.02);
        CHECK (gainOf (got, tone, 0, 24000) == Approx (1.0).margin (0.02));   // Vorbis is that far off on a plain tone: 0.11 dB
    }

    SECTION ("a file that is not audio, whatever its name says, is refused and nothing of it stays")
    {
        const auto fake = song.scratch.path / "in" / "notes.flac";
        fs::create_directories (fake.parent_path());
        std::ofstream (fake) << "not audio at all";
        const auto damaged = refusal ([&] { song.run ("asset.import", { { "path", text (fake) } }); });
        CHECK (damaged.code == "UNSUPPORTED");
        CHECK (damaged.message.find ("can't be read as audio") != std::string::npos);

        const auto other = song.scratch.path / "in" / "song.m4a";
        std::ofstream (other) << "whatever";
        const auto kind = refusal ([&] { song.run ("asset.import", { { "path", text (other) } }); });
        CHECK (kind.code == "UNSUPPORTED");
        CHECK (kind.message.find ("WAV, AIFF, FLAC, Ogg Vorbis and MP3") != std::string::npos);
        CHECK (song.project.state()["assets"].empty());
        CHECK (fs::is_empty (song.project.folder() / "audio"));
    }
}

TEST_CASE ("an MP3 is taken where the system can read it, and refused with the reason where it can't")
{
    Song song;

    // A made-up MP3: 200 frames of silence. MPEG-1 layer III, 128 kbit/s, 44.1 kHz, stereo: 417 bytes a frame, of
    // which only the four of the header are not zero. 1152 samples a frame.
    const auto file = song.scratch.path / "in" / "silence.mp3";
    fs::create_directories (file.parent_path());
    {
        std::ofstream out (file, std::ios::binary);

        for (int frame = 0; frame < 200; ++frame)
        {
            std::string bytes (417, '\0');
            bytes[0] = static_cast<char> (0xFF);
            bytes[1] = static_cast<char> (0xFB);
            bytes[2] = static_cast<char> (0x90);
            bytes[3] = static_cast<char> (0x64);
            out << bytes;
        }
    }

   #if defined (__linux__)
    const auto error = refusal ([&] { song.run ("asset.import", { { "path", text (file) } }); });
    CHECK (error.code == "UNSUPPORTED");
    CHECK (error.message.find ("MP3 files can't be read on Linux yet") != std::string::npos);
   #else
    const auto asset = song.run ("asset.import", { { "path", text (file) } })["asset"];
    CHECK (asset["sampleRate"] == 44100.0);
    CHECK (asset["channels"] == 2);
    CHECK (asset["lengthSeconds"].get<double>() == Approx (200 * 1152 / 44100.0).margin (0.1));
    song.clip (song.track ("Silence"), asset["id"].get<std::string>());
    const auto got = song.render();
    CHECK (worst (got, {}) < 1.0e-4);
    std::cout << "the made-up MP3 was read as " << asset["lengthSeconds"].get<double>() << " seconds (" << 200 * 1152 / 44100.0 << " as written)\n";
   #endif
}

//==============================================================================
// Time stretch. What a stretcher gives back is not the input sample by sample, so these hold what can be measured:
// how long it is, what pitch it has, how loud it is, and where its events land.
namespace
{
    gk::AudioData toneOf (double seconds, double hertz, float level = 0.5f)
    {
        gk::AudioData audio;
        audio.sampleRate = rate;
        audio.channels = 2;
        const auto frames = std::llround (seconds * rate);

        for (long long f = 0; f < frames; ++f)
        {
            const auto v = level * static_cast<float> (std::sin (2.0 * 3.14159265358979323846 * hertz * static_cast<double> (f) / rate));
            audio.samples.push_back (v);
            audio.samples.push_back (v);
        }

        return audio;
    }

    // The pitch of the left side between two times, from how often it goes up through zero
    double hertzOf (const gk::AudioData& audio, double from, double to)
    {
        const auto first = std::llround (from * audio.sampleRate), last = std::llround (to * audio.sampleRate);
        double firstCrossing = -1, lastCrossing = -1;
        int crossings = 0;

        for (long long f = first + 1; f < last && f < audio.frames(); ++f)
        {
            const double a = audio.samples[static_cast<std::size_t> (f - 1) * 2], b = audio.samples[static_cast<std::size_t> (f) * 2];

            if (a < 0 && b >= 0)
            {
                const auto at = static_cast<double> (f - 1) + a / (a - b);
                if (crossings++ == 0) firstCrossing = at;
                lastCrossing = at;
            }
        }

        return crossings > 1 ? (crossings - 1) * audio.sampleRate / (lastCrossing - firstCrossing) : 0.0;
    }

    double rmsOf (const gk::AudioData& audio, double from, double to)
    {
        double sum = 0;
        long long count = 0;

        for (auto f = std::llround (from * audio.sampleRate); f < std::llround (to * audio.sampleRate) && f < audio.frames(); ++f, ++count)
            sum += static_cast<double> (audio.samples[static_cast<std::size_t> (f) * 2]) * audio.samples[static_cast<std::size_t> (f) * 2];

        return count > 0 ? std::sqrt (sum / static_cast<double> (count)) : 0.0;
    }

    // Silence with short bursts of a 1 kHz tone that begin at the given seconds: something whose place can be found
    gk::AudioData bursts (double seconds, const std::vector<double>& at)
    {
        auto audio = steady (seconds, 0.0f);

        for (const auto start : at)
            for (long long f = 0; f < 1440; ++f)   // 30 ms
            {
                const auto frame = std::llround (start * rate) + f;

                if (frame >= audio.frames())
                    break;

                const auto v = 0.5f * static_cast<float> (std::sin (2.0 * 3.14159265358979323846 * 1000.0 * static_cast<double> (f) / rate));
                audio.samples[static_cast<std::size_t> (frame) * 2] = v;
                audio.samples[static_cast<std::size_t> (frame) * 2 + 1] = v;
            }

        return audio;
    }

    // Where the burst expected near a time begins: the first sample at half of the loudest one around it
    double onsetNear (const gk::AudioData& audio, double expected, double around = 0.12)
    {
        const auto first = std::max (0LL, static_cast<long long> (std::llround ((expected - around) * audio.sampleRate)));
        const auto last = std::min (audio.frames(), static_cast<long long> (std::llround ((expected + around) * audio.sampleRate)));
        float peak = 0;

        for (auto f = first; f < last; ++f)
            peak = std::max (peak, std::abs (audio.samples[static_cast<std::size_t> (f) * 2]));

        for (auto f = first; f < last; ++f)
            if (std::abs (audio.samples[static_cast<std::size_t> (f) * 2]) >= 0.5f * peak)
                return static_cast<double> (f) / audio.sampleRate;

        return -1.0;
    }

    json marker (double seconds, double beats) { return { { "seconds", seconds }, { "beats", beats } }; }
}

TEST_CASE ("a stretched tone keeps its pitch, and is as long as the stretch says")
{
    Song song;
    const auto source = toneOf (4.0, 440.0);
    const auto clip = song.clip (song.track ("Tone"), song.asset ("tone", source));

    SECTION ("longer")
    {
        song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "timeRatio", 1.25 } } } });
        const auto got = song.render();
        CHECK (got.frames() == 240000);   // 5 seconds, to the sample
        CHECK (hertzOf (got, 0.5, 4.5) == Approx (440.0).margin (0.5));
        CHECK (rmsOf (got, 0.5, 4.5) == Approx (0.5 / std::sqrt (2.0)).epsilon (0.03));
        CHECK (song.lastProblems.empty());
        std::cout << "stretch to 1.25 times: " << hertzOf (got, 0.5, 4.5) << " Hz for 440, level " << rmsOf (got, 0.5, 4.5) * std::sqrt (2.0) << " for 0.5\n";
    }

    SECTION ("shorter")
    {
        song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "timeRatio", 0.8 } } } });
        const auto got = song.render();
        CHECK (got.frames() == 153600);   // 3.2 seconds
        CHECK (hertzOf (got, 0.5, 2.7) == Approx (440.0).margin (0.5));
        CHECK (rmsOf (got, 0.5, 2.7) == Approx (0.5 / std::sqrt (2.0)).epsilon (0.03));
    }

    SECTION ("an octave up, and no longer or shorter")
    {
        song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "pitchSemitones", 12 } } } });
        const auto got = song.render();
        CHECK (got.frames() == 192000);
        CHECK (hertzOf (got, 0.5, 3.5) == Approx (880.0).margin (1.0));
        CHECK (rmsOf (got, 0.5, 3.5) == Approx (0.5 / std::sqrt (2.0)).epsilon (0.05));
    }

    SECTION ("both at once, and the rest of the clip still counts: where it starts, its gain, its fades")
    {
        song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "timeRatio", 0.5 }, { "pitchSemitones", -12 } } } });
        song.run ("clip.move", { { "clipId", clip }, { "at", { { "seconds", 1 } } } });
        song.run ("clip.setGain", { { "clipId", clip }, { "gainDb", -6.0206 } });
        song.run ("clip.setFades", { { "clipId", clip }, { "fadeInSeconds", 0.5 } });
        const auto got = song.render();
        CHECK (got.frames() == 144000);   // 1 second of nothing, then 2 of the 4
        CHECK (rmsOf (got, 0.0, 0.99) < 1.0e-6);
        CHECK (hertzOf (got, 1.6, 2.9) == Approx (220.0).margin (0.5));
        CHECK (rmsOf (got, 1.6, 2.9) == Approx (0.25 / std::sqrt (2.0)).epsilon (0.05));
        CHECK (rmsOf (got, 1.0, 1.1) < 0.2 * rmsOf (got, 1.6, 2.9));   // the fade in
    }

    SECTION ("taking the stretch away gives the file back as it is")
    {
        song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "timeRatio", 1.25 } } } });
        song.render();
        song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", nullptr } });
        CHECK (worst (song.render(), { { &source } }) < exact);
    }
}

TEST_CASE ("a stretch through markers puts each marked place of the file on its beat")
{
    Song song;   // 120 beats a minute: a beat is half a second
    const std::vector<double> starts { 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5 };
    const auto source = bursts (4.0, starts);
    const auto clip = song.clip (song.track ("Bursts"), song.asset ("bursts", source));
    double furthest = 0;

    const auto held = [&] (const gk::AudioData& got, const std::vector<double>& expected, double within)
    {
        for (const auto at : expected)
        {
            const auto found = onsetNear (got, at);
            CAPTURE (at, found);
            CHECK (std::abs (found - at) < within);
            furthest = std::max (furthest, std::abs (found - at));
        }
    };

    SECTION ("the file as it is: the measuring itself")
    {
        held (song.render(), starts, 0.0005);
    }

    SECTION ("three stretches of the file at three speeds")
    {
        // The first second as recorded, the next in one and a half, the last two in one and a half
        song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "markers", json::array ({ marker (0, 0), marker (1, 2), marker (2, 5), marker (4, 8) }) } } } });
        const auto got = song.render();
        CHECK (got.frames() == 192000);   // 8 beats
        held (got, { 0.5, 1.0, 1.75, 2.5, 2.875, 3.25, 3.625 }, 0.010);
        std::cout << "markers: the furthest a burst landed from its place was " << furthest * 1000.0 << " ms\n";
    }

    SECTION ("the audio follows the tempo: half the tempo from the third bar on")
    {
        // Marked as recorded at 120: with the tempo at 120 nothing would change
        song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "markers", json::array ({ marker (0, 0), marker (4, 8) }) } } } });
        song.run ("project.setTempo", { { "tempoMap", json::array ({ { { "beat", 0 }, { "bpm", 120 } }, { { "beat", 4 }, { "bpm", 60 } } }) } });
        const auto got = song.render();
        CHECK (got.frames() == 288000);   // 4 beats in 2 seconds, 4 more in 4
        held (got, { 0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0 }, 0.010);
        std::cout << "markers and a change of tempo: the furthest was " << furthest * 1000.0 << " ms\n";
    }

    SECTION ("a clip that begins inside the file, cut in two: each half still lands")
    {
        song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "markers", json::array ({ marker (0, 0), marker (4, 16) }) } } } });   // twice as long
        song.run ("clip.trim", { { "clipId", clip }, { "start", { { "beats", 3 } } } });     // 0.75 seconds into the file
        song.run ("clip.move", { { "clipId", clip }, { "at", { { "beats", 0 } } } });
        song.run ("clip.split", { { "clipId", clip }, { "at", { { "beats", 6.5 } } } });     // between two bursts
        const auto got = song.render();
        CHECK (got.frames() == 312000);   // 13 beats, 6.5 seconds: 3.25 seconds of the file, twice as long
        // A burst at s seconds of the file is at (s - 0.75) * 2 seconds
        held (got, { 0.5, 1.5, 2.5, 3.5, 4.5, 5.5 }, 0.010);
        CHECK (song.lastProblems.empty());
        std::cout << "markers, trimmed and cut: the furthest was " << furthest * 1000.0 << " ms\n";
    }
}

TEST_CASE ("stretched audio is made once, kept in the project's cache, and the same every time")
{
    Song song;
    const auto source = noise (2.0, 2);
    const auto clip = song.clip (song.track ("Noise"), song.asset ("noise", source));
    song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "timeRatio", 1.1 } } } });
    const auto cache = song.project.folder() / "cache" / "stretched";

    const auto files = [&]
    {
        std::vector<fs::path> all;

        if (fs::exists (cache))
            for (const auto& entry : fs::directory_iterator (cache))
                all.push_back (entry.path());

        return all;
    };

    const auto first = song.render();
    REQUIRE (files().size() == 1);
    const auto file = files().front();
    const auto written = fs::last_write_time (file);

    // Again: the file is used, not made again
    const auto second = song.render();
    CHECK (second.samples == first.samples);
    // Compared outside the check: on macOS a file's time is a 128-bit number, which Catch2 can't print
    const bool sameFile = fs::last_write_time (file) == written;
    CHECK (sameFile);

    // A copy of the clip elsewhere plays the same file
    song.clip (song.track ("Copy"), song.project.state()["assets"][0]["id"].get<std::string>(), { { "seconds", 5 } });
    const auto copy = song.project.state()["tracks"][1]["clips"][0]["id"].get<std::string>();
    song.run ("clip.setStretch", { { "clipId", copy }, { "stretch", { { "timeRatio", 1.1 } } } });
    const auto both = song.render();
    CHECK (files().size() == 1);
    CHECK (std::equal (first.samples.begin(), first.samples.end(), both.samples.begin()));
    CHECK (std::equal (first.samples.begin(), first.samples.end(), both.samples.begin() + 5 * 48000 * 2));

    // The cache can go: the same samples come back
    fs::remove_all (song.project.folder() / "cache");
    CHECK (song.render().samples == both.samples);
    CHECK (files().size() == 1);

    // Half a file is not used
    halve (files().front());
    const auto half = fs::file_size (files().front());
    CHECK (song.render().samples == both.samples);
    CHECK (fs::file_size (files().front()) > half);   // made again, not played as it was

    // Another stretch is another file. The old one stays for now: an undo may want it.
    song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "timeRatio", 1.2 } } } });
    song.render();
    CHECK (files().size() == 2);
    CHECK (song.lastProblems.empty());
}

TEST_CASE ("a stretch that moves nothing plays the file as it is, without the stretcher")
{
    Song song;   // 120 beats a minute
    const auto source = noise (2.0, 2);
    const auto clip = song.clip (song.track ("Noise"), song.asset ("noise", source));
    const auto cache = song.project.folder() / "cache" / "stretched";
    const auto made = [&] { return fs::exists (cache) ? static_cast<int> (std::distance (fs::directory_iterator (cache), fs::directory_iterator())) : 0; };

    // Marked as recorded at the song's own tempo, as Live marks a recording made to its click
    song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "markers", json::array ({ marker (0, 0), marker (0.5, 1), marker (1.25, 2.5), marker (2, 4) }) } } } });
    CHECK (worst (song.render(), { { &source } }) < exact);
    CHECK (made() == 0);

    // The same with a rate of one
    song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "timeRatio", 1 } } } });
    CHECK (worst (song.render(), { { &source } }) < exact);
    CHECK (made() == 0);

    // One marker a hundredth of a beat off, and it is a stretch
    song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "markers", json::array ({ marker (0, 0), marker (0.5, 1.01), marker (2, 4) }) } } } });
    song.render();
    CHECK (made() == 1);

    // And when the tempo changes under markers that moved nothing
    song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "markers", json::array ({ marker (0, 0), marker (2, 4) }) } } } });
    song.render();
    CHECK (made() == 1);
    song.run ("project.setTempo", { { "tempoMap", json::array ({ { { "beat", 0 }, { "bpm", 120 } }, { { "beat", 2 }, { "bpm", 100 } } }) } });
    CHECK (song.render().frames() == 105600);   // 2 beats in a second, 2 more in 1.2
    CHECK (made() == 2);
    CHECK (song.lastProblems.empty());
}

TEST_CASE ("a reversed clip plays its piece of the file from the end to the start, sample for sample")
{
    Song song;   // 120 beats a minute
    const auto source = noise (2.0, 2);
    // The piece from 0.25 to 0.75 seconds of the file, placed a second in
    const auto clip = song.clip (song.track ("Noise"), song.asset ("noise", source), { { "seconds", 1 } }, { { "offsetSeconds", 0.25 }, { "lengthSeconds", 0.5 } });
    const auto cache = song.project.folder() / "cache" / "stretched";
    const auto made = [&] { return fs::exists (cache) ? static_cast<int> (std::distance (fs::directory_iterator (cache), fs::directory_iterator())) : 0; };

    // The same piece turned round, as the clip should play it
    auto turned = source;
    for (long long frame = 0; frame < 24000; ++frame)
        for (int channel = 0; channel < 2; ++channel)
            turned.samples[static_cast<std::size_t> ((12000 + frame) * 2 + channel)] = source.samples[static_cast<std::size_t> ((12000 + 23999 - frame) * 2 + channel)];

    const auto inProject = [&] { return song.project.state()["tracks"][0]["clips"][0]; };
    song.run ("clip.setReversed", { { "clipId", clip }, { "reversed", true } });
    CHECK (inProject()["reversed"] == true);
    auto got = song.render();
    CHECK (got.frames() == 48000 + 24000);
    CHECK (worst (got, { { &turned, 48000, 12000, 24000 } }) < exact);
    CHECK (made() == 1);
    CHECK (song.lastProblems.empty());

    // Made once: the same clip again plays the file that is there. A fade in is of what is heard.
    song.run ("clip.setFades", { { "clipId", clip }, { "fadeInSeconds", 0.25 } });
    got = song.render();
    CHECK (made() == 1);
    CHECK (std::abs (got.samples[static_cast<std::size_t> (48000 * 2)]) < 1.0e-4f);
    CHECK (std::abs (got.samples[static_cast<std::size_t> ((48000 + 6000) * 2)] - 0.5f * turned.samples[static_cast<std::size_t> ((12000 + 6000) * 2)]) < 2.0e-3f);
    song.run ("clip.setFades", { { "clipId", clip }, { "fadeInSeconds", 0 } });

    // The right way round again: the file as it is, and the field is gone from the clip
    song.run ("clip.setReversed", { { "clipId", clip }, { "reversed", false } });
    CHECK_FALSE (inProject().contains ("reversed"));
    CHECK (worst (song.render(), { { &source, 48000, 12000, 24000 } }) < exact);

    // Undone and done again, it is as any other change
    song.run ("clip.setReversed", { { "clipId", clip }, { "reversed", true } });
    song.run ("history.undo", json::object());
    CHECK (worst (song.render(), { { &source, 48000, 12000, 24000 } }) < exact);
    song.run ("history.redo", json::object());
    CHECK (worst (song.render(), { { &turned, 48000, 12000, 24000 } }) < exact);
    CHECK (made() == 1);
}

TEST_CASE ("a reversed clip that is stretched too is the stretch of its piece, turned round")
{
    Song song;
    // A tone that rises in level over its four seconds: turned round it falls
    auto source = toneOf (4.0, 440.0);
    for (std::size_t frame = 0; frame < source.samples.size() / static_cast<std::size_t> (source.channels); ++frame)
        for (int channel = 0; channel < source.channels; ++channel)
            source.samples[frame * static_cast<std::size_t> (source.channels) + static_cast<std::size_t> (channel)] *= static_cast<float> (frame) / 192000.0f;

    const auto clip = song.clip (song.track ("Tone"), song.asset ("tone", source));
    song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "timeRatio", 1.25 } } } });
    const auto forward = song.render();
    song.run ("clip.setReversed", { { "clipId", clip }, { "reversed", true } });
    const auto got = song.render();
    CHECK (got.frames() == 240000);   // 5 seconds, as without the turn
    CHECK (hertzOf (got, 0.5, 4.5) == Approx (440.0).margin (0.5));
    // Loud first and quiet last, where the stretch alone is quiet first: each end as loud as the other's other end
    CHECK (rmsOf (got, 0.25, 1.25) == Approx (rmsOf (forward, 3.75, 4.75)).epsilon (0.05));
    CHECK (rmsOf (got, 3.75, 4.75) == Approx (rmsOf (forward, 0.25, 1.25)).epsilon (0.05));
    CHECK (rmsOf (got, 0.25, 1.25) > 2.0 * rmsOf (got, 3.75, 4.75));
    CHECK (song.lastProblems.empty());

    // A reversed clip is not cut or trimmed: which end would be taken is not counted yet, and it says so
    const auto cut = refusal ([&] { song.run ("clip.split", { { "clipId", clip }, { "at", { { "seconds", 2 } } } }); });
    CHECK (cut.code == "UNSUPPORTED");
    CHECK (cut.message.find ("clip.setReversed") != std::string::npos);
    CHECK (refusal ([&] { song.run ("clip.trim", { { "clipId", clip }, { "end", { { "seconds", 3 } } } }); }).code == "UNSUPPORTED");
}

TEST_CASE ("many clips are stretched at the same time, and each comes out as it does alone")
{
    // Eight clips, three seconds apart, each of its own noise and with its own stretch: even rates and markers
    const auto stretchOf = [] (int i) -> json
    {
        if (i % 2 == 0)
            return { { "timeRatio", 0.8 + 0.07 * i } };

        return { { "markers", json::array ({ marker (0, 0), marker (0.5 + 0.05 * i, 1), marker (2, 4.5) }) } };
    };

    std::vector<gk::AudioData> sources;

    for (int i = 0; i < 8; ++i)
        sources.push_back (noise (2.0, 2, rate, 20u + static_cast<unsigned> (i)));

    const auto build = [&] (Song& song, const std::vector<int>& which)
    {
        for (const auto i : which)
        {
            const auto clip = song.clip (song.track ("Noise " + std::to_string (i)), song.asset ("noise " + std::to_string (i), sources[static_cast<std::size_t> (i)]), { { "seconds", 3 * i } });
            song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", stretchOf (i) } });
        }
    };

    Song all;
    build (all, { 0, 1, 2, 3, 4, 5, 6, 7 });
    const auto together = all.render();
    CHECK (all.lastProblems.empty());
    const auto cache = all.project.folder() / "cache" / "stretched";
    CHECK (std::distance (fs::directory_iterator (cache), fs::directory_iterator()) == 8);

    // Once more from nothing: which thread made which file does not matter
    fs::remove_all (all.project.folder() / "cache");
    CHECK (all.render().samples == together.samples);

    // And each one alone is what it was among the others
    for (const auto i : { 0, 3, 7 })
    {
        Song one;
        build (one, { i });
        const auto alone = one.render();
        CHECK (one.lastProblems.empty());
        const auto from = static_cast<std::size_t> (3 * i) * 48000 * 2;
        REQUIRE (alone.samples.size() > from);
        REQUIRE (together.samples.size() >= alone.samples.size());
        CHECK (std::equal (alone.samples.begin() + static_cast<std::ptrdiff_t> (from), alone.samples.end(), together.samples.begin() + static_cast<std::ptrdiff_t> (from)));
        CHECK (rmsOf (alone, 3.0 * i + 0.2, 3.0 * i + 1.2) > 0.05);
    }
}

TEST_CASE ("how long a stretch takes")
{
    Song song;
    const auto source = noise (60.0, 2);
    const auto clip = song.clip (song.track ("Noise"), song.asset ("minute", source));
    song.run ("clip.setStretch", { { "clipId", clip }, { "stretch", { { "timeRatio", 1.05 } } } });
    std::vector<std::string> problems;
    const auto before = std::chrono::steady_clock::now();
    REQUIRE (song.host.showProject (song.project.state(), song.project.folder(), problems).ok);
    const auto first = std::chrono::duration<double> (std::chrono::steady_clock::now() - before).count();
    const auto again = std::chrono::steady_clock::now();
    REQUIRE (song.host.showProject (song.project.state(), song.project.folder(), problems).ok);
    const auto second = std::chrono::duration<double> (std::chrono::steady_clock::now() - again).count();
    CHECK (problems.empty());
    std::cout << "stretch: one minute of stereo took " << first << " s the first time (" << 60.0 / first << " times as fast as playing it), " << second * 1000.0 << " ms from the cache\n";
    CHECK (second < first);
}

// A look at how a change of level arrives: not a check, a printout. Run by name: gk_engine_tests "[.probe]"
TEST_CASE ("probe: the way a track's level takes from one value to the next", "[.probe]")
{
    Playing song;
    REQUIRE (song.host.play (0.0).ok);
    REQUIRE (song.untilLevel (-6.02) >= 0);

    for (int round = 0; round < 6; ++round)
    {
        song.host.pump (300);
        song.run ("track.setVolume", { { "trackId", song.track }, { "volumeDb", round % 2 == 0 ? -12 : 0 } });
        song.show();
        song.host.pump (400);
        const auto played = song.host.playedLately (0.6);
        float biggest = 0;
        std::size_t first = 0, last = 0;
        int steps = 0;

        for (std::size_t i = 1; i < played.size(); ++i)
        {
            const auto step = std::abs (played[i] - played[i - 1]);

            if (step > 1.0e-7f)
            {
                first = first == 0 ? i : first;
                last = i;
                ++steps;
            }

            biggest = std::max (biggest, step);
        }

        std::cout << "round " << round << ": " << steps << " samples differed from the one before, over " << (last - first + 1) << " samples; the biggest step " << biggest << "\n  ";

        for (std::size_t i = first; i < first + 40 && i < played.size(); ++i)
            std::cout << played[i] << " ";

        std::cout << std::endl;
    }
}

TEST_CASE ("the glitch and the filter sweep in a project: in the track itself, each where its number's line says")
{
    Song song;
    song.run ("project.setTempo", { { "bpm", 120 } });
    const auto sound = noise (3.5, 2);
    const auto track = song.track ("Drums");
    song.clip (track, song.asset ("drums", sound));
    CHECK (worst (song.render(), { { &sound } }) < exact);

    const auto defaults = [] (const std::string& type, const json& set)
    {
        json values = json::object();

        for (const auto& row : (*gk::bundledEffect (type))["parameters"])
            values[row["id"].get<std::string>()] = set.value (row["id"].get<std::string>(), row["default"]);

        return values;
    };
    const auto put = [&] (const std::string& type, const json& set, const char* parameter, const json& lane)
    {
        const auto id = song.run ("plugin.insert", { { "trackId", track }, { "type", type }, { "index", 0 }, { "parameters", set } })["plugin"]["id"].get<std::string>();
        song.run ("automation.setPoints", { { "trackId", track }, { "target", { { "kind", "parameter" }, { "pluginId", id }, { "parameterId", parameter } } }, { "points", lane } });
        return id;
    };
    // On for the third beat: a second in, for half a second. Both are whole steps of 64 samples.
    const auto third = points ({ { 2, 0 }, { 2, 1 }, { 3, 1 }, { 3, 0 } });
    // The glitch is 2 ms late and the engine puts it back: by hand, what comes out is moved 96 samples earlier
    const auto glitched = [&] (const json& set)
    {
        const gk::Timeline timeline (song.project.state());
        auto padded = sound;
        padded.samples.resize (padded.samples.size() + 96 * 2, 0.0f);
        auto made = byHandAutomated ("glitch", padded, defaults ("glitch", set), "on", third, timeline);
        made.samples.erase (made.samples.begin(), made.samples.begin() + 96 * 2);
        return made;
    };

    SECTION ("a repeat: the first sixteenth of the beat four times, and the sound itself before and after")
    {
        const json set = { { "mode", "repeat" }, { "slice", "1/16" } };
        put ("glitch", set, "on", third);
        const auto heard = song.render();
        CHECK (song.lastProblems.empty());
        const auto expected = glitched (set);
        CHECK (worst (heard, { { &expected } }) < exact);
        CHECK (worst (heard, { { &sound } }) > 0.1);
        // The second sixteenth of the beat is its first again
        CHECK (heard.samples[(48000 + 6000 + 3000) * 2] == Approx (sound.samples[(48000 + 3000) * 2]).margin (exact));
        // Before the beat and from the next one on it is the sound
        CHECK (heard.samples[40000 * 2] == Approx (sound.samples[40000 * 2]).margin (exact));
        CHECK (heard.samples[72000 * 2] == Approx (sound.samples[72000 * 2]).margin (exact));
        CHECK (heard.samples[90000 * 2 + 1] == Approx (sound.samples[90000 * 2 + 1]).margin (exact));
    }

    SECTION ("what it makes goes where the track is panned, and through the effects behind it")
    {
        put ("glitch", { { "mode", "repeat" }, { "slice", "1/16" } }, "on", third);
        song.run ("track.setPan", { { "trackId", track }, { "pan", -1 } });
        const auto left = song.render();
        double leftMost = 0, rightMost = 0;

        for (std::size_t f = 48000; f < 72000; ++f)
        {
            leftMost = std::max (leftMost, static_cast<double> (std::abs (left.samples[f * 2])));
            rightMost = std::max (rightMost, static_cast<double> (std::abs (left.samples[f * 2 + 1])));
        }

        CHECK (leftMost > 0.1);
        CHECK (rightMost < exact);

        // An EQ behind it that takes nearly everything away takes the repeats away too
        song.run ("track.setPan", { { "trackId", track }, { "pan", 0 } });
        const auto before = song.render();
        song.run ("plugin.insert", { { "trackId", track }, { "type", "eq" }, { "parameters", { { "lowPass.on", true }, { "lowPass.frequencyHz", 200 } } } });
        const auto dulled = song.render();
        double was = 0, is = 0;

        for (std::size_t f = 54000; f < 72000; ++f)
        {
            was += static_cast<double> (before.samples[f * 2]) * before.samples[f * 2];
            is += static_cast<double> (dulled.samples[f * 2]) * dulled.samples[f * 2];
        }

        CHECK (is < 0.1 * was);
    }

    SECTION ("a tape stop and a crush, as by hand")
    {
        const json stop = { { "mode", "tapeStop" }, { "stopBeats", 1 } };
        const auto plugin = put ("glitch", stop, "on", third);
        const auto stopped = glitched (stop);
        CHECK (worst (song.render(), { { &stopped } }) < exact);
        CHECK (worst (song.render(), { { &sound } }) > 0.1);

        const json crush = { { "mode", "crush" }, { "bits", 4 }, { "holdHz", 6000 } };
        song.run ("plugin.setParameters", { { "pluginId", plugin }, { "parameters", crush } });
        const auto crushed = glitched (crush);
        CHECK (worst (song.render(), { { &crushed } }) < exact);
    }

    SECTION ("a filter that closes over the beat and lets go, as by hand")
    {
        const json set = { { "lowHz", 300 } };
        const auto closing = points ({ { 2, 0 }, { 3, 1 }, { 3, 0 } });
        put ("sweep", set, "amount", closing);
        const auto heard = song.render();
        CHECK (song.lastProblems.empty());
        const gk::Timeline timeline (song.project.state());
        const auto expected = byHandAutomated ("sweep", sound, defaults ("sweep", set), "amount", closing, timeline);
        CHECK (worst (heard, { { &expected } }) < exact);
        CHECK (worst (heard, { { &sound } }) > 0.1);
        CHECK (heard.samples[40000 * 2] == Approx (sound.samples[40000 * 2]).margin (exact));
        CHECK (heard.samples[80000 * 2] == Approx (sound.samples[80000 * 2]).margin (exact));
    }

    SECTION ("taking the device away takes its line away, and the track is as it was")
    {
        const auto id = put ("glitch", { { "mode", "tapeStop" } }, "on", third);
        song.run ("plugin.remove", { { "pluginId", id } });

        for (const auto& one : song.project.state()["tracks"])
            if (one["id"] == track)
                CHECK (one.value ("automation", json::array()).empty());

        CHECK (worst (song.render(), { { &sound } }) < exact);
    }
}
