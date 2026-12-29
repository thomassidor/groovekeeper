// JSON-RPC 2.0 for the engine.
//
// The commands of the protocol (packages/protocol/schema/protocol.json) go to the command layer: the method is the
// command's name. A refused command is an error whose data holds { code, ... } with one of the protocol's error codes.
// After a change every client is sent the event project.changed, before the one who asked gets its answer.
//
// Beside them, M2's probe methods, until the commands have taken their place:
//
// The commands transport.*, render.* and job.* are answered here, not by the command layer: they change nothing in the
// project. What is heard is built anew from the project after a change, once the commands that are waiting have run.
//
//   engine.hello                          -> { name, version, libraries, protocol, device }
//   probe.load      { path }              -> { seconds, sampleRate, channels }
//   probe.play      { from? }             -> {}
//   probe.stop                            -> {}
//   probe.position                        -> { seconds, length, playing }
//   probe.measure                         -> { rmsDb, peakDb, seconds }   renders what is loaded and measures it; stops playback
//   probe.gain      { db? }               -> { db }                       the track's gain; sets it when db is given
//   plugins.scan    { path, timeoutSeconds? }  -> { found: [{ id, name, maker, format, file }], failed: [{ file, reason }] }
//                                            path: a folder of VST3s or one VST3. timeoutSeconds: for each plugin, 30 if left out.
//   probe.plugin.insert  { id }           -> { id, name, maker, format, file, parameters }
//   probe.plugin.remove                   -> {}
//   probe.plugin.window  { show }         -> { showing, width, height, title }
#pragma once

#include "host.h"
#include "project.h"
#include "schemas.h"

#include <cstdint>
#include <deque>
#include <set>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace gk
{

inline constexpr const char* engineVersion = "0.0.0";

class Rpc
{
public:
    /// `scanner` is the program that looks at one plugin: this engine itself, when it runs as a program.
    explicit Rpc (Host& h, std::filesystem::path scannerProgram = {});

    /// An event for every client, as the text of a JSON-RPC notification.
    void onEvent (std::function<void (std::string)> send)      { sendEvent = std::move (send); }

    int protocolVersion() const                                 { return schemas.protocolVersion(); }
    ProjectHost& projectHost()                                  { return project; }

    /// One message in, one answer out. Empty when there is nothing to answer (a notification).
    /// Call it on the engine's thread.
    std::string handle (const std::string& message);

    /// A meter as a binary frame, little-endian: "GKM1", seconds as float64, left and right peak in dBFS as float32.
    static std::vector<std::uint8_t> meterFrame (const Meter&);

private:
    Host& host;
    std::filesystem::path scanner;
    Schemas schemas;
    ProjectHost project;
    std::function<void (std::string)> sendEvent;

    // What is heard, against the project
    bool shown = true, showPosted = false;
    std::vector<std::string> warnings;
    std::shared_ptr<bool> alive = std::make_shared<bool> (true);
    // Solo and mute for listening only: laid over the project for what is played, and nowhere else
    std::set<std::string> listenSolo, listenMute;
    // Third-party plugins of a project, by their ids in it, that stopped the engine the run before, as the app
    // told it. They are switched off when their project is opened, and not made while they stay switched off.
    std::set<std::string> fell;
    void switchOffFallen();

    // The jobs: the one that runs and the last few that are over
    std::deque<nlohmann::json> jobs;
    std::string runningJob;   // the render
    std::string stretchJob;   // the making of stretched audio
    std::string scanJob;      // the scan for plugins

    void event (const std::string& name, nlohmann::json params);
    void projectChanged();
    void show (Show how = Show::asNeeded);
    void stretchWhatWaits();
    bool forThirdParty (const std::string& command, const nlohmann::json& params) const;
    nlohmann::json thirdPartyParameters (const std::string& command, const nlohmann::json& params);
    void pluginStateSaved (const std::string& pluginId, const std::string& file, long long bytes);
    nlohmann::json heard();
    nlohmann::json transportNow();
    nlohmann::json engineCommand (const std::string& command, const nlohmann::json& params);
    nlohmann::json* job (const std::string& id);
};

} // namespace gk
