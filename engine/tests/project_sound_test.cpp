// Sound from a project: what the command layer holds is built into Tracktion's edit and rendered, and the render is
// held against audio worked out here, sample by sample.
#include "host.h"
#include "project.h"
#include "project_commands.h"
#include "project_fixture.h"

#include <catch2/catch_approx.hpp>

#include <chrono>
#include <cmath>
#include <fstream>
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

        gk::AudioData render()
        {
            std::vector<std::string> problems;
            const auto shown = host.showProject (project.state(), project.folder(), problems);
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
                fs::resize_file (decoded, fs::file_size (decoded) / 2);
                CHECK (worst (one.render(), { { &source } }) < 1.0 / 8388608.0 + 1.0e-7);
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
