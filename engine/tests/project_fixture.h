// What the command layer's tests share: scratch folders, a stand-in for reading audio files, small helpers.
#pragma once

#include "project.h"

#include <catch2/catch_test_macros.hpp>

#include <fstream>
#include <random>
#include <string>

namespace gkt
{

using json = nlohmann::json;
namespace fs = std::filesystem;

inline const json user = { { "source", "user" } };
inline const json agent = { { "source", "agent" }, { "runId", "run_0123456789ab" } };

inline std::string text (const fs::path& path)
{
    const auto utf8 = path.u8string();
    return { utf8.begin(), utf8.end() };
}

/// A folder of its own for each use, gone afterwards.
/// The protocol's validators, built once for the whole test program: building them takes over a tenth of a second.
inline const gk::Schemas& sharedSchemas()
{
    static const gk::Schemas schemas;
    return schemas;
}

struct Scratch
{
    Scratch()
    {
        static int count = 0;
        path = fs::temp_directory_path() / ("gk-project-" + std::to_string (std::random_device{}()) + "-" + std::to_string (++count));
        fs::remove_all (path);
        fs::create_directories (path);
    }

    ~Scratch()
    {
        std::error_code ignored;

        // Imported copies are read-only, which on Windows also keeps them from being removed
        for (auto it = fs::recursive_directory_iterator (path, ignored); ! ignored && it != fs::recursive_directory_iterator(); it.increment (ignored))
            fs::permissions (it->path(), fs::perms::owner_write, fs::perm_options::add, ignored);

        fs::remove_all (path, ignored);
    }

    fs::path path;
};

/// A made-up "audio file": a line of text saying what it would hold. `probe` below reads it back.
inline fs::path pretendAudio (const fs::path& file, double seconds, int channels = 2, double sampleRate = 48000)
{
    fs::create_directories (file.parent_path());
    std::ofstream (file, std::ios::binary) << seconds << " " << channels << " " << sampleRate << "\n";
    return file;
}

inline gk::AudioFileInfo probe (const fs::path& file)
{
    gk::AudioFileInfo info;
    std::ifstream in (file, std::ios::binary);

    if (! (in >> info.lengthSeconds >> info.channels >> info.sampleRate))
        throw gk::CommandError { "UNSUPPORTED", "That is not an audio file the engine reads.", { { "at", "/path" } } };

    return info;
}

/// Two made-up third-party plugins, as a scan would have found them, and one file on the blocklist.
inline json pretendPlugins()
{
    // The user has let agents use the tape, and not the reverb
    return { { "plugins", json::array ({ { { "id", "VST3-Made Up Tape-1a2b3c4d-5e6f7a8b" }, { "name", "Made Up Tape" }, { "maker", "Nobody & Sons" }, { "format", "vst3" }, { "file", "/plugins/Made Up Tape.vst3" },
                                           { "kind", "effect" }, { "category", "Distortion" }, { "aiMayUse", true }, { "aiMayLook", false }, { "listened", false }, { "parameters", 12 } },
                                         { { "id", "VST3-Made Up Verb-0badcafe-12345678" }, { "name", "Made Up Verb" }, { "maker", "Nobody & Sons" }, { "format", "vst3" }, { "file", "/plugins/Made Up Verb.vst3" },
                                           { "kind", "effect" }, { "aiMayUse", false }, { "aiMayLook", false }, { "listened", false }, { "parameters", 30 } } }) },
             { "blocked", json::array ({ { { "file", "/plugins/Falls Over.vst3" }, { "reason", "Its scan stopped without a result (exit code 70)." }, { "since", "2026-12-29T10:00:00Z" } } }) } };
}

inline gk::ProjectOptions withProbe (gk::ProjectOptions options = {})
{
    options.probeAudio = probe;
    options.scannedPlugins = pretendPlugins;
    return options;
}

inline json body (json state)
{
    state.erase ("revision");
    state.erase ("seq");
    return state;
}

/// What a command was refused with.
template <typename Call>
gk::CommandError refusal (Call&& call)
{
    try
    {
        call();
    }
    catch (const gk::CommandError& error)
    {
        return error;
    }

    FAIL ("the command was not refused");
    return {};
}

inline json with (json params, const json& meta)
{
    params["meta"] = meta;
    return params;
}

} // namespace gkt
