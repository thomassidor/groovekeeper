// What the commands of the protocol do to a project's state. Used by project.cpp only.
//
// A handler is given a copy of the state and changes it. If it refuses, by throwing CommandError, the copy is
// thrown away. It never writes the log or the project file: project.cpp does, after the handler is done.
#pragma once

#include "project.h"

#include <map>
#include <string>

namespace gk
{

[[noreturn]] inline void refuse (std::string code, std::string message, nlohmann::json data = nlohmann::json::object())
{
    throw CommandError { std::move (code), std::move (message), std::move (data) };
}

inline std::filesystem::path pathOf (const std::string& utf8)
{
    return std::filesystem::path (std::u8string (utf8.begin(), utf8.end()));
}

inline std::string textOf (const std::filesystem::path& path)
{
    const auto utf8 = path.u8string();
    return { utf8.begin(), utf8.end() };
}

/// What a handler is given besides the state it changes.
struct Context
{
    const nlohmann::json& params;
    std::string source;
    /// A new id of a kind ("trk", "clp"...). Written into the log, so a replay hands out the same one.
    std::function<std::string (const std::string&)> newId;
    /// Refuses with CONFLICT if `key` (an id, or the name of a top-level field) changed after the revision the sender saw.
    std::function<void (const std::string& key, const nlohmann::json& current)> basedOn;
    std::filesystem::path folder;
    std::function<AudioFileInfo (const std::filesystem::path&)> probeAudio;
    /// Tells project.cpp about a file the handler put into the project, to be removed if the command does not go through.
    std::function<void (const std::filesystem::path&)> copied;
};

using Handler = nlohmann::json (*) (nlohmann::json& state, Context&);
using Query = nlohmann::json (*) (const nlohmann::json& state, const nlohmann::json& params);

/// The commands that change the project, by name.
const std::map<std::string, Handler>& commandHandlers();
/// The commands that only answer, by name.
const std::map<std::string, Query>& queryHandlers();

//==============================================================================
/// Beats and seconds, through a project's tempo map. Beats are quarter notes.
class Timeline
{
public:
    explicit Timeline (const nlohmann::json& state);

    double secondsAt (double beats) const;
    double beatsAt (double seconds) const;
    /// A Position of the protocol, in beats.
    double beatsOf (const nlohmann::json& position) const;
    /// A place in both units, for answers and errors.
    nlohmann::json place (double beats) const;

private:
    struct Point { double beat, bpm, seconds; };
    std::vector<Point> points;
    double beatsPerBar = 4, beatLength = 1;
};

} // namespace gk
