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
    /// The third-party plugins a scan found on this computer, as plugin.list gives them. May be empty.
    std::function<nlohmann::json()> scannedPlugins;
};

using Handler = nlohmann::json (*) (nlohmann::json& state, Context&);
using Query = nlohmann::json (*) (const nlohmann::json& state, const nlohmann::json& params);

/// The commands that change the project, by name.
const std::map<std::string, Handler>& commandHandlers();
/// The commands that only answer, by name.
const std::map<std::string, Query>& queryHandlers();

/// The bundled effects with their parameters, as the protocol file lists them and plugin.list hands them out.
const nlohmann::json& bundledEffects();
/// One of them, or nullptr.
const nlohmann::json* bundledEffect (const std::string& type);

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
    /// The beats at which the tempo changes.
    std::vector<double> changes() const;

private:
    struct Point { double beat, bpm, seconds; };
    std::vector<Point> points;
    double beatsPerBar = 4, beatLength = 1;
};

//==============================================================================
/// Where a clip's audio sounds: from seconds of its file to seconds on the timeline, and back. The one place that
/// knows what a stretch does to a clip's time, for the commands and for the engine that plays the clip.
///
/// Without a stretch a second of the file is a second on the timeline. With a time ratio it is that many seconds.
/// With markers the file's seconds are tied to beats, and the beats go through the tempo map.
class ClipTime
{
public:
    ClipTime (const nlohmann::json& clip, const Timeline& timeline);

    double start() const            { return startSeconds; }
    double end() const              { return timelineAt (offset + length); }
    /// How long the clip plays for.
    double played() const           { return end() - start(); }
    double timelineAt (double sourceSeconds) const;
    double sourceAt (double timelineSeconds) const;

    /// Whether the audio has to go through the stretcher: a stretch in time, a shift in pitch, or both.
    /// A stretch that leaves every sample where it is does not: markers at the very tempo of the project, as Live
    /// writes them for a recording made to its click, change nothing until the tempo changes.
    bool stretched() const;
    double pitchSemitones() const   { return pitch; }
    /// The places inside the clip where its speed changes, as (seconds of the file, seconds on the timeline), in
    /// order. The clip's two ends are always the first and the last.
    std::vector<std::pair<double, double>> corners() const;

private:
    enum class Kind { plain, ratio, markers };
    double audioBeatAt (double sourceSeconds) const;
    double sourceAtAudioBeat (double beat) const;

    Timeline timeline;
    Kind kind = Kind::plain;
    double startBeats = 0, startSeconds = 0, offset = 0, length = 0, ratio = 1, pitch = 0, beatAtOffset = 0;
    std::vector<std::pair<double, double>> markers;   // seconds of the file, beat of the audio
};

} // namespace gk
