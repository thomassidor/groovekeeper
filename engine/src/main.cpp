// groovekeeper-engine: the engine process.
//
//   groovekeeper-engine --version
//   groovekeeper-engine --render <audio file> <output.wav>
//   groovekeeper-engine --serve [--device system|clock] [--settings <folder>] [--allow-origin <origin>]...
//   groovekeeper-engine --scan-plugin <plugin file> <output file>
//
// --settings is where the engine keeps what it knows of this computer between runs: the plugins its scans found,
// and the blocklist. Without it that is forgotten when the engine ends.
//
// --scan-plugin is how the engine looks at one plugin: it runs itself as a second process for it, so a plugin that
// hangs or crashes there takes only that process with it.
//
// --serve is how the app runs it. The app writes a token as the first line of the engine's input: never as an
// argument, because other programs can read command lines. The engine answers with one line of JSON on its output,
//   {"ready":true,"port":51234,"protocol":2}
// and from then on serves JSON-RPC over a WebSocket on 127.0.0.1 at that port. When its input closes, because the
// app has quit or died, the engine quits too.
#include "host.h"
#include "link_server.h"
#include "rpc.h"
#include "trace.h"

#include <chrono>
#include <csignal>
#include <cstdlib>
#include <filesystem>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

namespace
{
    int usage()
    {
        std::cerr << "Usage: groovekeeper-engine --version\n"
                     "       groovekeeper-engine --render <audio file> <output.wav>\n"
                     "       groovekeeper-engine --serve [--device system|clock] [--settings <folder>] [--allow-origin <origin>]...\n"
                     "       groovekeeper-engine --scan-plugin <plugin file> <output file>\n";
        return 2;
    }

    // Arguments are UTF-8 here on every system
    std::filesystem::path pathOf (const std::string& utf8)
    {
        return std::filesystem::path (std::u8string (utf8.begin(), utf8.end()));
    }

    int serve (const std::vector<std::string>& args)
    {
        gk::Device device = gk::Device::system;
        gk::LinkOptions options;
        std::filesystem::path settings;

        for (std::size_t i = 0; i < args.size(); ++i)
        {
            if (args[i] == "--device" && i + 1 < args.size() && (args[i + 1] == "system" || args[i + 1] == "clock"))
                device = args[++i] == "clock" ? gk::Device::clock : gk::Device::system;
            else if (args[i] == "--settings" && i + 1 < args.size() && pathOf (args[i + 1]).is_absolute())
                settings = pathOf (args[++i]);
            else if (args[i] == "--allow-origin" && i + 1 < args.size())
                options.allowedOrigins.push_back (args[++i]);
            else
                return usage();
        }

        std::getline (std::cin, options.token);

        if (! options.token.empty() && options.token.back() == '\r')
            options.token.pop_back();

        if (! gk::LinkServer::validToken (options.token))
        {
            std::cerr << "The first line of input has to be the token: 32 to 256 characters out of A-Z a-z 0-9 _ -\n";
            return 2;
        }

        // A plugin that crashes takes this program with it. That is to end quietly: the app starts it again
        gk::Host::dieQuietly();
        gk::Host host (device);

        if (! settings.empty())
        {
            host.usePluginLibrary (settings / "plugins.json");
            host.usePluginMarks (settings / "running-plugins.bin");
            host.useAudioSettings (settings / "audio.json");
        }

        gk::Rpc rpc (host, gk::Host::programPath());

        gk::LinkServer server (std::move (options), [&] (std::string message, gk::LinkServer::Reply reply)
        {
            const auto head = gk::Trace::the().on() ? gk::Trace::head (message) : std::string();

            const auto posted = host.post ([&rpc, head, message = std::move (message), reply = std::move (reply)]
            {
                gk::Trace::the().note ("handle: begins " + head);
                const auto answer = rpc.handle (message);
                gk::Trace::the().note ("handle: ends with " + std::to_string (answer.size()) + " bytes for " + head);

                if (! answer.empty())
                    reply (answer);
            });

            if (! posted)
                gk::Trace::the().note ("post: REFUSED " + head);
        });

        if (const auto started = server.start(); ! started.ok)
        {
            std::cerr << started.error << "\n";
            return 1;
        }

        host.onMeter ([&server] (const gk::Meter& meter)
        {
            server.broadcast (gk::Rpc::meterFrame (meter));

            if (auto levels = gk::Rpc::levelsFrame (meter); ! levels.empty())
                server.broadcast (std::move (levels));
        });
        rpc.onEvent ([&server] (std::string event) { server.broadcastText (std::move (event)); });
        std::cout << "{\"ready\":true,\"port\":" << server.port() << ",\"protocol\":" << rpc.protocolVersion() << "}" << std::endl;

        std::thread input ([&host]
        {
            for (std::string line; std::getline (std::cin, line);) {}
            host.quit();
        });

        host.run();
        input.join();
        return 0;
    }
}

namespace
{
int run (const std::string& command, const std::vector<std::string>& args);
}

#ifdef _WIN32
// wmain, so that a path with letters outside the system's code page arrives whole
int wmain (int argc, wchar_t** argv)
{
    std::vector<std::string> all;

    for (int i = 1; i < argc; ++i)
    {
        const auto utf8 = std::filesystem::path (argv[i]).u8string();
        all.emplace_back (utf8.begin(), utf8.end());
    }

    return run (all.empty() ? std::string() : all.front(), { all.begin() + (all.empty() ? 0 : 1), all.end() });
}
#else
int main (int argc, char** argv)
{
    return run (argc > 1 ? argv[1] : "", { argv + (argc > 1 ? 2 : argc), argv + argc });
}
#endif

namespace
{
int run (const std::string& command, const std::vector<std::string>& args)
{
   #ifndef _WIN32
    // Writing to something whose other end is gone (the app's pipe, the display, a log) is an error to be read off
    // the write, not a signal that ends the engine in the middle of whatever it was doing
    std::signal (SIGPIPE, SIG_IGN);
   #endif

    if (command == "--version" && args.empty())
    {
        gk::Host host;
        std::cout << "groovekeeper-engine " << gk::engineVersion << " (" << host.versions() << ")\n";
        return 0;
    }

    if (command == "--render" && args.size() == 2)
    {
        gk::Host host;
        const auto result = host.renderFile (pathOf (args[0]), pathOf (args[1]));

        if (! result.ok)
        {
            std::cerr << result.error << "\n";
            return 1;
        }

        std::cout << "Rendered " << args[1] << "\n";
        return 0;
    }

    if (command == "--serve")
        return serve (args);

    if (command == "--scan-plugin" && (args.size() == 2 || (args.size() == 3 && args[2] == "--with-sound")))
    {
        // The engine that started this ends it when its time is up. Should that engine be gone, nobody would: a
        // plugin that hangs would keep this process, and the plugin's file, for good. So it ends itself, a while
        // after the longest time a scan may give one plugin (600 seconds).
        std::thread ([]
        {
            std::this_thread::sleep_for (std::chrono::seconds (660));
            std::_Exit (3);
        }).detach();

        const auto result = gk::Host::describePluginFile (pathOf (args[0]), pathOf (args[1]), args.size() == 3);

        if (! result.ok)
            std::cerr << result.error << "\n";

        return result.ok ? 0 : 1;
    }

    return usage();
}
}
