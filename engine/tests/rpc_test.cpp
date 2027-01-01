// The JSON-RPC layer on its own: what comes back for good and bad messages. The socket is tested from Node,
// against the real program (packages/protocol).
#include "link_server.h"
#include "rpc.h"
#include "trace.h"

#include <catch2/catch_test_macros.hpp>
#include <nlohmann/json.hpp>

#include <cstring>

#ifndef _WIN32
 #include <csignal>
#endif

using json = nlohmann::json;

namespace
{
   #ifndef _WIN32
    // As in the engine's own program (main.cpp): writing to something whose other end is gone is an error to be
    // read off the write, not a signal that ends the tests. This program ended so once in CI on Linux.
    [[maybe_unused]] const auto closedPipesAreErrors = std::signal (SIGPIPE, SIG_IGN);
   #endif

    json ask (gk::Rpc& rpc, const std::string& message)
    {
        const auto answer = rpc.handle (message);
        REQUIRE_FALSE (answer.empty());
        return json::parse (answer);
    }
}

TEST_CASE ("hello says what the engine is")
{
    gk::Host host;
    gk::Rpc rpc (host);
    const auto answer = ask (rpc, R"({"jsonrpc":"2.0","id":1,"method":"engine.hello"})");

    CHECK (answer["jsonrpc"] == "2.0");
    CHECK (answer["id"] == 1);
    CHECK (answer["result"]["name"] == "groovekeeper-engine");
    CHECK (answer["result"]["protocol"] == 2);
    CHECK (answer["result"]["libraries"] == "Tracktion Engine 3.2.0, JUCE 8.0.6");
    CHECK (answer["result"]["device"].is_null());   // this Host was made without an output
}

TEST_CASE ("bad messages get the JSON-RPC error that names the fault")
{
    gk::Host host;
    gk::Rpc rpc (host);

    CHECK (ask (rpc, "{not json")["error"]["code"] == -32700);
    CHECK (ask (rpc, "\xff\xfe")["error"]["code"] == -32700);
    CHECK (ask (rpc, "[]")["error"]["code"] == -32600);
    CHECK (ask (rpc, "42")["error"]["code"] == -32600);
    CHECK (ask (rpc, R"({"id":1,"method":"engine.hello"})")["error"]["code"] == -32600);
    CHECK (ask (rpc, R"({"jsonrpc":"2.0","id":1,"method":7})")["error"]["code"] == -32600);
    CHECK (ask (rpc, R"({"jsonrpc":"2.0","id":{},"method":"engine.hello"})")["error"]["code"] == -32600);
    CHECK (ask (rpc, R"({"jsonrpc":"2.0","id":1,"method":"engine.hello","params":"x"})")["error"]["code"] == -32600);
    CHECK (ask (rpc, R"({"jsonrpc":"2.0","id":"a","method":"no.such"})")["error"]["code"] == -32601);
    CHECK (ask (rpc, R"({"jsonrpc":"2.0","id":"a","method":"no.such"})")["id"] == "a");

    // The scan from before plugin.scan is there for the tests that start the engine with the test door open
    if (! gk::Trace::the().on())
        CHECK (ask (rpc, R"({"jsonrpc":"2.0","id":1,"method":"plugins.scan","params":{"path":"C:/nowhere"}})")["error"]["code"] == -32601);
    CHECK (ask (rpc, R"({"jsonrpc":"2.0","id":1,"method":"probe.load"})")["error"]["code"] == -32602);
    CHECK (ask (rpc, R"({"jsonrpc":"2.0","id":1,"method":"probe.load","params":{"path":5}})")["error"]["code"] == -32602);
    CHECK (ask (rpc, R"({"jsonrpc":"2.0","id":1,"method":"probe.play","params":{"from":"now"}})")["error"]["code"] == -32602);
}

TEST_CASE ("a notification gets no answer, right or wrong")
{
    gk::Host host;
    gk::Rpc rpc (host);

    CHECK (rpc.handle (R"({"jsonrpc":"2.0","method":"engine.hello"})").empty());
    CHECK (rpc.handle (R"({"jsonrpc":"2.0","method":"no.such"})").empty());
}

TEST_CASE ("what the engine can't do comes back as an error with the reason")
{
    gk::Host host;
    gk::Rpc rpc (host);

    const auto missing = ask (rpc, R"({"jsonrpc":"2.0","id":1,"method":"probe.load","params":{"path":"no-such-file.wav"}})");
    CHECK (missing["error"]["code"] == -32000);
    CHECK (missing["error"]["message"].get<std::string>().find ("as audio") != std::string::npos);

    CHECK (ask (rpc, R"({"jsonrpc":"2.0","id":2,"method":"probe.stop"})")["error"]["message"] == "Nothing is loaded.");
    CHECK (ask (rpc, R"({"jsonrpc":"2.0","id":3,"method":"probe.play"})")["error"]["code"] == -32000);

    const auto position = ask (rpc, R"({"jsonrpc":"2.0","id":4,"method":"probe.position"})");
    CHECK (position["result"]["playing"] == false);
    CHECK (position["result"]["seconds"] == 0.0);
}

TEST_CASE ("a meter frame is 20 bytes: a tag, the time, two levels")
{
    gk::Meter meter;
    meter.seconds = 1.5;
    meter.peakDb[0] = -6.0f;
    meter.peakDb[1] = -12.5f;
    const auto frame = gk::Rpc::meterFrame (meter);

    REQUIRE (frame.size() == 20);
    CHECK (std::memcmp (frame.data(), "GKM1", 4) == 0);
    double seconds = 0;
    float left = 0, right = 0;
    std::memcpy (&seconds, frame.data() + 4, 8);
    std::memcpy (&left, frame.data() + 12, 4);
    std::memcpy (&right, frame.data() + 16, 4);
    CHECK (seconds == 1.5);
    CHECK (left == -6.0f);
    CHECK (right == -12.5f);

    // The tracks' levels are a frame of their own, and there is none while no project is shown
    CHECK (gk::Rpc::levelsFrame (meter).empty());
    meter.trackPeakDb = { -3.0f, -40.0f };
    meter.bands = 2;
    meter.trackBandsDb = { -10.0f, -20.0f, -30.0f, -120.0f };
    meter.correlation = 0.25f;
    const auto levels = gk::Rpc::levelsFrame (meter);
    REQUIRE (levels.size() == 16 + 4 * (2 + 4));
    CHECK (std::memcmp (levels.data(), "GKL2", 4) == 0);
    float alike = 0;
    std::memcpy (&alike, levels.data() + 12, 4);
    CHECK (alike == 0.25f);
    std::uint32_t tracks = 0, bands = 0;
    std::memcpy (&tracks, levels.data() + 4, 4);
    std::memcpy (&bands, levels.data() + 8, 4);
    CHECK (tracks == 2);
    CHECK (bands == 2);
    float numbers[6];
    std::memcpy (numbers, levels.data() + 16, sizeof (numbers));
    CHECK (numbers[1] == -40.0f);
    CHECK (numbers[2] == -10.0f);
    CHECK (numbers[5] == -120.0f);
}

TEST_CASE ("only a long token of plain characters is a token")
{
    CHECK (gk::LinkServer::validToken (std::string (32, 'a')));
    CHECK (gk::LinkServer::validToken ("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_-"));
    CHECK_FALSE (gk::LinkServer::validToken (""));
    CHECK_FALSE (gk::LinkServer::validToken (std::string (31, 'a')));
    CHECK_FALSE (gk::LinkServer::validToken (std::string (257, 'a')));
    CHECK_FALSE (gk::LinkServer::validToken (std::string (31, 'a') + " "));
    CHECK_FALSE (gk::LinkServer::validToken (std::string (31, 'a') + "\n"));

    gk::LinkServer server ({ "short", {} }, [] (std::string, gk::LinkServer::Reply) {});
    CHECK_FALSE (server.start().ok);
}
