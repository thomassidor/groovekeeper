// The command layer: the one way a project changes (SPEC sections 4 and 6).
//
// A project is a folder:
//   project.json     the state, written whole and swapped in, never half
//   commands.jsonl   one line for every change, written and flushed before the change is confirmed
//   audio/ runs/ plugin-state/ cache/ exports/
//
// Every command either applies in full or changes nothing. This file knows nothing of JUCE or sound: the engine
// builds what is heard from the state kept here.
#pragma once

#include "schemas.h"

#include <nlohmann/json.hpp>

#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace gk
{

/// Why a command was refused. `data` holds what helps the sender correct itself: at, range, options, current.
struct CommandError
{
    std::string code, message;
    nlohmann::json data = nlohmann::json::object();
};

struct Outcome
{
    nlohmann::json result;
    bool changed = false;       // the project is different now
    bool opened = false;        // another project is open now: clients fetch its state anew
    long long fromRevision = 0, revision = 0;
    nlohmann::json patch;       // with `changed`: turns the full project at fromRevision into the one at revision
};

/// What an audio file holds, as far as the project needs to know.
struct AudioFileInfo
{
    double sampleRate = 0, lengthSeconds = 0;
    int channels = 0;
};

struct ProjectOptions
{
    /// Looks into an audio file. Throws CommandError when it is not audio the engine reads. Without it, nothing can be imported.
    std::function<AudioFileInfo (const std::filesystem::path&)> probeAudio;
    /// The third-party plugins of this computer, as plugin.list hands them out: { "plugins": [...], "blocked": [...] }.
    /// Without it there are none.
    std::function<nlohmann::json()> scannedPlugins;
    /// project.json is written again after this many changes, and when the project closes.
    int snapshotEvery = 64;
    /// For tests: the ids to hand out, in order, instead of random ones.
    std::function<std::string (const std::string& kind)> makeId;
    /// For tests: the time to write into the log.
    std::function<std::string()> now;
    /// For tests: asked before each line of the command log is written. True writes half of the line and then
    /// fails, as a disk that fills up in the middle does.
    std::function<bool()> spoilLogWrite;
};

class ProjectHost
{
public:
    explicit ProjectHost (const Schemas&, ProjectOptions = {});
    ~ProjectHost();

    /// Runs one command of the protocol. Throws CommandError, and then nothing has changed.
    Outcome execute (const std::string& command, const nlohmann::json& params);

    bool isOpen() const;
    /// The whole project as project.json holds it. Only while one is open.
    const nlohmann::json& state() const;
    std::filesystem::path folder() const;

    /// The whole project as it stood at one of its checkpoints, worked out from the command log. Nothing is changed.
    /// Throws CommandError: NOT_FOUND with the checkpoints there are, INTERNAL if the log can't be followed.
    nlohmann::json stateAt (const std::string& checkpointId) const;

    /// The short form of the open project, as project.getState gives it.
    nlohmann::json summary() const;

    /// Writes project.json now.
    void save();
    void close();

    /// The lines of a command log, as they are. A last line that was cut off in the middle is left out.
    static std::vector<nlohmann::json> readLog (const std::filesystem::path& folder);

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace gk
