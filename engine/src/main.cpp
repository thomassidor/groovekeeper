// groovekeeper-engine: the engine process.
//
//   groovekeeper-engine --version
//   groovekeeper-engine --render <audio file> <output.wav>
//   groovekeeper-engine --serve [--device system|clock] [--allow-origin <origin>]...
//
// --serve is how the app runs it. The app writes a token as the first line of the engine's input: never as an
// argument, because other programs can read command lines. The engine answers with one line of JSON on its output,
//   {"ready":true,"port":51234,"protocol":1}
// and from then on serves JSON-RPC over a WebSocket on 127.0.0.1 at that port. When its input closes, because the
// app has quit or died, the engine quits too.
#include "host.h"
#include "link_server.h"
#include "rpc.h"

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
                     "       groovekeeper-engine --serve [--device system|clock] [--allow-origin <origin>]...\n";
        return 2;
    }

    int serve (const std::vector<std::string>& args)
    {
        gk::Device device = gk::Device::system;
        gk::LinkOptions options;

        for (std::size_t i = 0; i < args.size(); ++i)
        {
            if (args[i] == "--device" && i + 1 < args.size() && (args[i + 1] == "system" || args[i + 1] == "clock"))
                device = args[++i] == "clock" ? gk::Device::clock : gk::Device::system;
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

        gk::Host host (device);
        gk::Rpc rpc (host);

        gk::LinkServer server (std::move (options), [&] (std::string message, gk::LinkServer::Reply reply)
        {
            host.post ([&rpc, message = std::move (message), reply = std::move (reply)]
            {
                if (const auto answer = rpc.handle (message); ! answer.empty())
                    reply (answer);
            });
        });

        if (const auto started = server.start(); ! started.ok)
        {
            std::cerr << started.error << "\n";
            return 1;
        }

        host.onMeter ([&server] (const gk::Meter& meter) { server.broadcast (gk::Rpc::meterFrame (meter)); });
        std::cout << "{\"ready\":true,\"port\":" << server.port() << ",\"protocol\":" << gk::protocolVersion << "}" << std::endl;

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

int main (int argc, char** argv)
{
    const std::vector<std::string> args (argv + (argc > 1 ? 2 : argc), argv + argc);
    const std::string command = argc > 1 ? argv[1] : "";

    if (command == "--version" && args.empty())
    {
        gk::Host host;
        std::cout << "groovekeeper-engine " << gk::engineVersion << " (" << host.versions() << ")\n";
        return 0;
    }

    if (command == "--render" && args.size() == 2)
    {
        gk::Host host;
        const auto result = host.renderFile (args[0], args[1]);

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

    return usage();
}
