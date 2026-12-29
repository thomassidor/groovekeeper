// The engine, as the rest of the program sees it. Only the standard library and JSON here: JUCE and Tracktion Engine
// stay inside host.cpp, so the program and the tests compile without them.
#pragma once

#include <nlohmann/json_fwd.hpp>

#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace gk
{

/// Audio held in memory: `channels` samples per frame, one frame after another.
struct AudioData
{
    double sampleRate = 0;
    int channels = 0;
    std::vector<float> samples;

    long long frames() const { return channels > 0 ? static_cast<long long> (samples.size()) / channels : 0; }
};

/// How something went. `error` says why it didn't.
struct Result
{
    bool ok = true;
    std::string error;

    static Result failed (std::string why) { return { false, std::move (why) }; }
};

/// What plays the audio.
enum class Device
{
    none,     ///< Nothing: files can be rendered, not played.
    clock,    ///< No sound card. A thread asks for audio at the speed a sound card would. For tests and CI.
    system    ///< The system's default output.
};

struct Loaded
{
    double seconds = 0, sampleRate = 0;
    int channels = 0;
};

struct Transport
{
    double seconds = 0, length = 0;
    bool playing = false;
    bool looping = false;
    double loopFrom = 0, loopTo = 0;   // when looping
};

/// How a project is shown.
enum class Show
{
    asNeeded,   ///< What can be changed while the song plays is changed in place; anything else builds the song anew.
    afresh      ///< Built anew, whatever changed. The reference the other way is held against.
};

struct Shown
{
    bool rebuilt = true;    ///< false: changed in place, and playback went on undisturbed
    bool waiting = false;   ///< Some clips are silent until their stretched audio is made: see startStretching().
};

/// When the stretched audio that is not in the project's cache yet is made.
enum class Stretches
{
    now,    ///< While the song is built. Nothing else happens meanwhile: for a render, which needs them all.
    later   ///< Not here. The clips that lack theirs are silent and named, and startStretching() makes them.
};

/// How the making of stretched audio is going.
struct StretchState
{
    enum class Stage { running, done, cancelled, failed };

    Stage stage = Stage::running;
    double progress = 0;   // 0 to 1
    int files = 0;         // how many are made
    int failed = 0;        // how many of them could not be
};

/// The highest level on the master since the last one, in dBFS. -100 stands for silence.
struct Meter
{
    double seconds = 0;
    float peakDb[2] = { -100.0f, -100.0f };
};

struct PluginInfo
{
    std::string id, name, maker, format, file;
    int parameters = 0;
};

struct ScanReport
{
    struct Failure
    {
        std::string file, reason;
    };

    std::vector<PluginInfo> found;
    std::vector<Failure> failed;
};

struct Levels
{
    double rmsDb = -100.0, peakDb = -100.0;   // dBFS over all channels; -100 stands for silence
    double seconds = 0;
};

/// How a render is going.
struct RenderState
{
    enum class Stage { none, running, done, cancelled, failed };

    Stage stage = Stage::none;
    double progress = 0;   // 0 to 1
    std::string error;
    double seconds = 0, sampleRate = 0;   // what is being written
    int bitDepth = 0;
};

struct RenderRequest
{
    std::filesystem::path destination;   // a WAV file. It is there only when the render is done, never half written
    double fromSeconds = 0;
    double toSeconds = -1;               // below 0: to the end of the last clip
    double sampleRate = 0;               // 0: the project's
    int bitDepth = 32;                   // 16 or 24 as integers, 32 as float
};

struct AudioInfo
{
    double sampleRate = 0, lengthSeconds = 0;
    int channels = 0;
};

struct PluginWindow
{
    bool showing = false;
    int width = 0, height = 0;
    std::string title;
};

/// Everything here is called on the thread that made the Host (the engine's thread), except post() and quit().
class Host
{
public:
    explicit Host (Device = Device::none);
    ~Host();

    /// The name of the output in use, or why there is none.
    Result device (std::string& name) const;

    /// Puts the file alone on one track, ready to play. Replaces what was loaded.
    Result load (const std::filesystem::path& file, Loaded& into);
    Result play (double fromSeconds);
    Result stop();
    /// Moves playback, playing or not. A place past the end goes to the end.
    Result seek (double seconds);
    Transport transport() const;
    /// Plays the stretch from `fromSeconds` to `toSeconds` round and round. It is kept when the project is shown
    /// again. A loop that starts after the end of the song is not played.
    Result setLoop (double fromSeconds, double toSeconds);
    void clearLoop();
    /// With the clock as the output: the highest sample of the block of sound that was played last, 0 to 1 and above.
    /// What a sound card would have been given, a hundred times a second. For tests: 0 with any other output.
    double playedPeak() const;
    /// With the clock as the output: the biggest step between two samples that followed each other on the left side,
    /// since this was last asked. A click is a big one. For tests.
    double playedStep();
    /// Called when playback reaches the end and stops by itself.
    void onStoppedAtEnd (std::function<void()>);

    // --- a project (M3) ---

    /// Builds what is heard from a project, as the command layer holds it (the schema's Project), with its audio in
    /// `folder`. Replaces what was shown or loaded before. A clip whose file is missing or can't be read is left
    /// out and named in `problems`; the rest still sounds.
    ///
    /// When the project differs from the one shown before only in levels, pans, mutes and solos, the values of
    /// effects and whether they are switched on, and the points of automation, the song that is there is changed
    /// where it stands: playback goes on without a gap. Anything else builds it anew, which stops playback.
    Result showProject (const nlohmann::json& project, const std::filesystem::path& folder, std::vector<std::string>& problems, Show = Show::asNeeded, Shown* = nullptr,
                        Stretches = Stretches::now);

    /// Makes the stretched audio that the project shown with Stretches::later waits for, on threads of its own.
    /// `report` is called on the message thread: now and then while it runs, and once when it is over. After that
    /// the project is to be shown again, afresh, to be heard with them. Fails if nothing waits or it runs already.
    Result startStretching (std::function<void (const StretchState&)> report);
    /// Ends it early. `report` is told, with the stage cancelled. What was made whole stays in the cache.
    void cancelStretching();
    bool stretching() const;
    /// true if what is being made is all the shown project waits for.
    bool stretchingWhatIsWaitedFor() const;

    /// What an audio file holds. The file's ending has to be one of audioEndings(): WAV, AIFF, FLAC, Ogg Vorbis and
    /// MP3. MP3 is read by the system's own decoder, which Windows and macOS have and Linux does not.
    Result audioInfo (const std::filesystem::path& file, AudioInfo& into);
    /// "wav", "wave", "aif", "aiff", "flac", "ogg", "mp3"
    static const std::vector<std::string>& audioEndings();

    /// Starts rendering a project to a stereo WAV file, in slices on the engine's thread, so that the engine goes on
    /// answering. The render works on a build of its own, made from the project as it is handed over: what is
    /// shown, played or changed meanwhile does not reach it. One render at a time. `changed` is called as it
    /// advances and once when it ends.
    Result startRender (const nlohmann::json& project, const std::filesystem::path& folder, const RenderRequest&,
                        std::function<void (const RenderState&)> changed, std::vector<std::string>& problems);
    RenderState renderState() const;
    /// Stops the render that is running and removes what it wrote.
    void cancelRender();

    /// Renders what is loaded, with its plugins, to a 32-bit float WAV.
    Result renderLoaded (const std::filesystem::path& destination);

    /// Renders what is loaded, with its gain and plugins, and measures the result. Stops playback first.
    /// A simple measure for M2's agent run: the real analysis is M5.
    Result measure (Levels& into);

    /// The loaded track's gain in dB, from -100 to +6 (the top of Tracktion's fader).
    Result setTrackGainDb (double db);
    Result trackGainDb (double& into);

    // --- plugins (VST3). M2: a probe: one folder, one plugin on the one track ---

    /// Looks at every VST3 in the folder, or at the one VST3 the path names. Each is looked at in a process of
    /// its own (`scanner` is this program, run with --scan-plugin), so one that hangs or crashes costs only its
    /// own scan: it is listed as failed. Nothing else happens on the engine's thread until the scan is done.
    Result scanPlugins (const std::filesystem::path& where, const std::filesystem::path& scanner, double timeoutSeconds, ScanReport& into);

    /// The scanner's half: looks at one plugin file in this process and writes what it holds to `output`.
    /// It needs no Host.
    static Result describePluginFile (const std::filesystem::path& file, const std::filesystem::path& output);

    /// Where this program is.
    static std::filesystem::path programPath();

    /// Puts a plugin the scan found on the loaded track, first in line. Replaces one put there before.
    Result insertPlugin (const std::string& id, PluginInfo& into);
    Result removePlugin();

    /// Opens or closes the plugin's own window.
    Result showPluginWindow (bool show, PluginWindow& into);

    /// Called about 20 times a second while something plays.
    void onMeter (std::function<void (const Meter&)>);

    /// Lets the engine's thread do what is waiting for it, for this long. For tests: the program uses run().
    void pump (int milliseconds);

    /// Runs the engine's thread until quit(). post() hands it something to do, from any thread.
    void run();
    void post (std::function<void()>);
    void quit();

    /// "Tracktion Engine 3.2.0, JUCE 8.0.6"
    std::string versions() const;

    /// Puts the file on one track, with nothing else, and renders it to a 32-bit float WAV at the file's sample rate.
    /// A source that has changed since this Host first used it is refused: new audio goes under a new name.
    Result renderFile (const std::filesystem::path& source, const std::filesystem::path& destination);

    Result readAudio (const std::filesystem::path& file, AudioData& into);
    Result writeWav (const std::filesystem::path& file, const AudioData& audio);
    /// Writes WAV (32-bit float), AIFF (24 bits), FLAC (24 bits) or Ogg Vorbis, by the file's ending.
    Result writeAudio (const std::filesystem::path& file, const AudioData& audio);

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace gk
