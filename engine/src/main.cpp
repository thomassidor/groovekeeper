// groovekeeper-engine: the engine process. For now it takes one job from its arguments.
//
//   groovekeeper-engine --version
//   groovekeeper-engine --render <audio file> <output.wav>
#include "host.h"

#include <iostream>
#include <string>

int main (int argc, char** argv)
{
    const std::string command = argc > 1 ? argv[1] : "";
    gk::Host host;

    if (command == "--version")
    {
        std::cout << "groovekeeper-engine 0.0.0 (" << host.versions() << ")\n";
        return 0;
    }

    if (command == "--render" && argc == 4)
    {
        const auto result = host.renderFile (argv[2], argv[3]);

        if (! result.ok)
        {
            std::cerr << result.error << "\n";
            return 1;
        }

        std::cout << "Rendered " << argv[3] << "\n";
        return 0;
    }

    std::cerr << "Usage: groovekeeper-engine --version | --render <audio file> <output.wav>\n";
    return 2;
}
