// The outline of an audio file, for drawing its waveform: made on a thread of its own, kept beside the project, and
// handed out by asset.getPeaks.
#include "host.h"
#include "outline.h"
#include "project_fixture.h"
#include "rpc.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cmath>
#include <fstream>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

using namespace gkt;
using Catch::Approx;

namespace
{
    constexpr double rate = 48000.0;

    // One second at a quarter of full scale, one of silence, one where only the right side sounds, at half
    gk::AudioData made()
    {
        gk::AudioData audio;
        audio.sampleRate = rate;
        audio.channels = 2;

        for (int f = 0; f < 3 * 48000 + 480; ++f)
        {
            const auto wave = std::sin (2.0 * 3.14159265358979323846 * 1000.0 * f / rate);
            const auto second = f / 48000;
            audio.samples.push_back (static_cast<float> (second == 0 ? 0.25 * wave : 0.0));
            audio.samples.push_back (static_cast<float> (second == 0 ? 0.25 * wave : second == 2 ? 0.5 * wave : 0.0));
        }

        return audio;
    }

    std::vector<std::uint8_t> fromBase64 (const std::string& text)
    {
        static const std::string letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        std::vector<std::uint8_t> out;
        std::uint32_t held = 0;
        int bits = 0;

        for (const char c : text)
        {
            if (c == '=')
                break;

            held = (held << 6) | static_cast<std::uint32_t> (letters.find (c));
            bits += 6;

            if (bits >= 8)
            {
                bits -= 8;
                out.push_back (static_cast<std::uint8_t> ((held >> bits) & 255));
            }
        }

        return out;
    }
}

TEST_CASE ("the outline of an audio file: the highest level of every fiftieth of a second, made once and kept")
{
    Scratch scratch;
    gk::Host host (gk::Device::clock);
    const auto file = scratch.path / "made.wav", kept = scratch.path / "cache" / "peaks" / "one.gko";
    REQUIRE (host.writeWav (file, made()).ok);

    gk::Outlines outlines;

    // Asked for the first time it is not there, and asking starts it
    const auto first = outlines.of (file, kept);
    CHECK_FALSE (first.ready);
    CHECK (first.error.empty());
    CHECK (first.levels.empty());
    outlines.wait();

    const auto outline = outlines.of (file, kept);
    REQUIRE (outline.ready);
    // Three seconds and a hundredth: 150 levels, and one more for the half-filled last fiftieth
    REQUIRE (outline.levels.size() == 151);

    for (std::size_t i = 0; i < 151; ++i)
    {
        CAPTURE (i);

        // A level is a byte on a scale of decibels, 72 dB over 255 steps, rounded up: a quarter (12.04 dB down) is
        // 213, a half (6.02 dB down) is 234
        if (i < 50)
            CHECK (static_cast<int> (outline.levels[i]) == 213);
        else if (i < 100)
            CHECK (static_cast<int> (outline.levels[i]) == 0);
        else if (i < 150)
            CHECK (static_cast<int> (outline.levels[i]) == 234);   // the louder side counts
        else
            CHECK (static_cast<int> (outline.levels[i]) == 0);
    }

    SECTION ("it is kept in a file, and not made a second time")
    {
        CHECK (fs::exists (kept));
        CHECK_FALSE (fs::exists (fs::path (kept).concat (".part")));
        CHECK (outlines.made() == 1);

        gk::Outlines other;
        const auto again = other.of (file, kept);
        CHECK (again.ready);
        CHECK (again.levels == outline.levels);
        CHECK (other.made() == 0);
    }

    SECTION ("a kept file that is cut short or is something else is not believed")
    {
        fs::resize_file (kept, 40);
        gk::Outlines other;
        CHECK_FALSE (other.of (file, kept).ready);
        other.wait();
        CHECK (other.of (file, kept).levels == outline.levels);
        CHECK (other.made() == 1);

        {
            std::ofstream out (kept, std::ios::binary | std::ios::trunc);
            out << "something else entirely";
        }

        gk::Outlines third;
        CHECK_FALSE (third.of (file, kept).ready);
        third.wait();
        CHECK (third.of (file, kept).levels == outline.levels);
    }

    SECTION ("what is not audio says so, each time it is asked for")
    {
        const auto text = scratch.path / "notes.wav", keptText = scratch.path / "cache" / "peaks" / "two.gko";

        {
            std::ofstream out (text);
            out << "not audio";
        }

        CHECK_FALSE (outlines.of (text, keptText).ready);
        outlines.wait();
        const auto refused = outlines.of (text, keptText);
        CHECK_FALSE (refused.ready);
        CHECK (refused.error.find ("as audio") != std::string::npos);
        CHECK (outlines.of (text, keptText).error == refused.error);
        CHECK_FALSE (fs::exists (keptText));
    }

    SECTION ("a long file does not hold up whoever asks")
    {
        // Ten minutes at 96 kHz: the asking comes back at once, long before the file has been read
        gk::AudioData lengthy;
        lengthy.sampleRate = 96000;
        lengthy.channels = 2;
        lengthy.samples.assign (static_cast<std::size_t> (2 * 96000 * 600), 0.125f);
        const auto big = scratch.path / "long.wav", keptBig = scratch.path / "cache" / "peaks" / "long.gko";
        REQUIRE (host.writeWav (big, lengthy).ok);

        const auto before = std::chrono::steady_clock::now();
        CHECK_FALSE (outlines.of (big, keptBig).ready);
        const auto asking = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now() - before).count();
        outlines.wait();
        const auto making = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now() - before).count();
        const auto done = outlines.of (big, keptBig);
        REQUIRE (done.ready);
        CHECK (done.levels.size() == 30000);
        CHECK (static_cast<int> (done.levels[12345]) == 192);   // an eighth: 18.06 dB down
        std::cout << "the outline of 10 minutes at 96 kHz: asked for in " << asking << " ms, made in " << making << " ms" << std::endl;
        CHECK (asking < 50);
    }
}

TEST_CASE ("asset.getPeaks hands the outline out, and says when it is not there yet")
{
    Scratch scratch;
    gk::Host host (gk::Device::clock);
    gk::Rpc rpc (host, fs::path (GK_ENGINE_PROGRAM));
    long long asked = 0;

    const auto call = [&] (const std::string& method, json params)
    {
        params["meta"] = user;
        return json::parse (rpc.handle (json { { "jsonrpc", "2.0" }, { "id", ++asked }, { "method", method }, { "params", std::move (params) } }.dump()));
    };

    // Without a project there is no file to ask for
    CHECK (call ("asset.getPeaks", { { "assetId", "ast_0123456789ab" } })["error"]["data"]["code"] == "NO_PROJECT");

    const auto file = scratch.path / "made.wav";
    REQUIRE (host.writeWav (file, made()).ok);
    REQUIRE (call ("project.create", { { "folder", text (scratch.path / "song") }, { "name", "Song" } }).contains ("result"));
    const auto asset = call ("asset.import", { { "path", text (file) } })["result"]["asset"]["id"].get<std::string>();

    json answer;

    for (int i = 0; i < 400; ++i)
    {
        answer = call ("asset.getPeaks", { { "assetId", asset } });
        INFO (answer.dump());
        REQUIRE (answer.contains ("result"));
        REQUIRE_FALSE (sharedSchemas().checkResult ("asset.getPeaks", answer["result"]).has_value());

        if (answer["result"]["ready"] == true)
            break;

        // Not there yet: it says so, with nothing in it
        CHECK (answer["result"]["peaks"] == "");
        std::this_thread::sleep_for (std::chrono::milliseconds (5));
    }

    REQUIRE (answer["result"]["ready"] == true);
    CHECK (answer["result"]["assetId"] == asset);
    CHECK (answer["result"]["perSecond"] == 50);
    const auto levels = fromBase64 (answer["result"]["peaks"].get<std::string>());
    REQUIRE (levels.size() == 151);
    CHECK (static_cast<int> (levels[0]) == 213);
    CHECK (static_cast<int> (levels[75]) == 0);
    CHECK (static_cast<int> (levels[149]) == 234);

    // It is kept in the project's cache folder, and asking changes nothing in the project
    CHECK (fs::exists (scratch.path / "song" / "cache" / "peaks" / (asset + ".gko")));
    const auto revision = call ("project.getState", json::object())["result"]["summary"]["revision"];
    call ("asset.getPeaks", { { "assetId", asset } });
    CHECK (call ("project.getState", json::object())["result"]["summary"]["revision"] == revision);

    // A file the project does not have: refused, with the ones it has
    const auto unknown = call ("asset.getPeaks", { { "assetId", "ast_000000000000" } });
    CHECK (unknown["error"]["data"]["code"] == "NOT_FOUND");
    CHECK (unknown["error"]["data"]["at"] == "/assetId");
    CHECK (unknown["error"]["data"]["options"][0]["id"] == asset);

    // An agent may ask too: it is reading
    auto fromAgent = json { { "assetId", asset }, { "meta", { { "source", "agent" }, { "runId", "run_0123456789ab" } } } };
    CHECK (json::parse (rpc.handle (json { { "jsonrpc", "2.0" }, { "id", ++asked }, { "method", "asset.getPeaks" }, { "params", fromAgent } }.dump()))["result"]["ready"] == true);
}
