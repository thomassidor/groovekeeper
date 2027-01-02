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
#include "measure.h"
#include "outline.h"
#include "project.h"
#include "schemas.h"

#include <atomic>
#include <memory>
#include <thread>
#include <cstdint>
#include <deque>
#include <set>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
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
    ~Rpc();

    /// An event for every client, as the text of a JSON-RPC notification.
    void onEvent (std::function<void (std::string)> send)      { sendEvent = std::move (send); }

    int protocolVersion() const                                 { return schemas.protocolVersion(); }
    ProjectHost& projectHost()                                  { return project; }

    /// One message in, one answer out. Empty when there is nothing to answer (a notification).
    /// Call it on the engine's thread.
    std::string handle (const std::string& message);

    /// A meter as a binary frame, little-endian: "GKM1", seconds as float64, left and right peak in dBFS as float32.
    static std::vector<std::uint8_t> meterFrame (const Meter&);
    /// The levels of the tracks as a binary frame, little-endian: "GKL2", how many tracks and how many bands as
    /// uint32, how alike the two sides of the mix are as float32 (1 to -1, and 2 for nothing to compare), each
    /// track's peak in dBFS as float32, then each track's bands in dB as float32. Empty when the meter has no
    /// tracks.
    static std::vector<std::uint8_t> levelsFrame (const Meter&);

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

    // A/B: two states of the project, each rendered once and then played side by side from those renders, with one
    // of them heard. While it is ready, what the host is shown is those two files, not the project.
    struct Compared
    {
        struct Side
        {
            nlohmann::json checkpoint;    // the checkpoint, or null for the project as it was when this began
            nlohmann::json state;         // the whole project of that side, until it is rendered
            std::filesystem::path file;   // its render
            std::string inProject;        // the same, as a path inside the project folder
            double seconds = 0;
            std::vector<double> power;    // K-weighted, a tenth of a second each: see loudness.h
            std::optional<double> lufs;
            double gainDb = 0;
        };

        Side sides[2];
        std::string job;          // the job that renders them
        bool ready = false;
        int hearing = 0;
        long long revision = 0;   // of the project when it began: a change to the project ends it
        nlohmann::json over;      // the loop the loudness was measured over, or null
    };

    /// The outlines of the project's audio files, for drawing them (asset.getPeaks).
    Outlines outlines;

    std::unique_ptr<Compared> compared;
    void renderCompared (int side);
    void matchCompared();
    void endCompared (const std::string& stage, const std::string& why, bool showProject);
    nlohmann::json comparedProject() const;
    nlohmann::json comparingNow() const;

    // The jobs: the one that runs and the last few that are over
    // A measurement that is being made (analyze.* and asset.analyze). Its sounds are rendered one after the other.
    // Each is measured on a thread beside the engine's, and what was measured is kept in the project's cache folder
    // under a name of the sound, so that the same sound is not rendered or measured twice.
    struct Measuring
    {
        struct Take
        {
            std::string name;               // which track or side it is
            nlohmann::json state;           // the project to render, or null for an audio file that is read as it is
            std::filesystem::path file;     // the render, or the audio file
            double from = 0, to = -1;
            std::string key;                // what its reading is kept under
            std::vector<Stretch> sections;
            Bars bars;                      // of a mix: where the song's bars lie in it
            bool timingAndKey = false;
            nlohmann::json reading;         // null until it is there
            bool kept = false;              // the reading was found, not made
        };

        std::string job, kind;              // kind: mix, track, masking, compare, asset
        bool background = false;            // it gives way to whatever else needs to render
        nlohmann::json about;               // what the answer says of what was asked
        std::vector<Take> takes;
        std::size_t at = 0;
    };

    std::unique_ptr<Measuring> measuring;
    // A thread that measures, and whether it has come to its end. Those that have are joined before the next starts.
    // One that has not (its measurement was ended from outside, and it is still at work) is left to finish: waiting
    // for it here would keep every command waiting with it.
    struct Measurer
    {
        std::thread thread;
        std::shared_ptr<std::atomic<bool>> over;
    };

    std::vector<Measurer> measurers;
    void joinMeasurersThatAreOver();
    nlohmann::json startMeasuring (std::unique_ptr<Measuring>);
    void measureNext();
    void measureNextOrThrow();
    void measured (const std::string& job, std::size_t take, nlohmann::json reading);
    void endMeasuring (const std::string& stage, const std::string& why);
    void giveWay();

    std::deque<nlohmann::json> jobs;
    std::string runningJob;   // the render, or the renders of a comparison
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
    void remember (nlohmann::json job);
};

} // namespace gk
