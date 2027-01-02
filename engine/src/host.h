// The engine, as the rest of the program sees it. Only the standard library and JSON here: JUCE and Tracktion Engine
// stay inside host.cpp, so the program and the tests compile without them.
#pragma once

#include <nlohmann/json.hpp>

#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <set>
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

    /// Of the song that is shown, for each of the project's tracks in the project's order (the master among them):
    /// the highest level since the last meter, left and right taken together, after the track's effects and its
    /// fader and before its mute, in dBFS, -100 and below being silence. Empty when no project is shown.
    std::vector<float> trackPeakDb;
    /// And what is in each track's sound this moment: for each track in the same order, the level of each of
    /// analysis.h's bands, in dB on the scale of bandsOverTime. `bands` numbers for a track.
    std::vector<float> trackBandsDb;
    int bands = 0;
    /// How alike the two sides of the mix were since the last meter: 1 the same on both (mono), 0 nothing in
    /// common (wide), -1 opposites (gone when summed to mono). 2: nothing to compare.
    float correlation = 2.0f;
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

/// How a scan for plugins is going.
struct ScanState
{
    enum class Stage { running, done, cancelled, failed };

    Stage stage = Stage::running;
    std::string error;     // why it failed
    std::string warning;   // something that went wrong beside it: what it found could not be kept
    double progress = 0;   // 0 to 1, by files
    int looked = 0;        // files that were opened, each in a process of its own
    int found = 0;         // plugins they held
    int blocked = 0;       // files this scan put on the blocklist
    int skipped = 0;       // files that were not opened, because they are on it
};

struct ScanRequest
{
    std::vector<std::filesystem::path> places;   // folders, or single .vst3 files. Empty: the system's usual VST3 folders
    std::filesystem::path scanner;               // this program, which is run with --scan-plugin
    double timeoutSeconds = 30.0;                // for one plugin file
    bool retry = false;                          // true: files on the blocklist are looked at again
};

struct PluginWindow
{
    bool showing = false;
    int width = 0, height = 0;
    std::string title;
};

/// What a third-party plugin has drawn in its window, as a PNG file's bytes.
struct PluginPicture
{
    int width = 0, height = 0;
    std::vector<std::uint8_t> png;
};

/// Everything here is called on the thread that made the Host (the engine's thread), except post() and quit().
class Host
{
public:
    explicit Host (Device = Device::none);
    ~Host();

    /// The name of the output in use, or why there is none.
    Result device (std::string& name) const;

    /// The protocol's AudioDevices: the output in use with the rates and buffers it has, and what else there is to
    /// choose from on this computer.
    nlohmann::json audioDevices() const;

    /// What audio.setDevice asks for. What is left empty or 0 stays as it is.
    struct AudioChoice
    {
        std::string type;
        std::string output;
        double sampleRate = 0;
        int bufferSize = 0;
    };

    /// Opens another output, or the same one at another rate or buffer, and writes the choice down where
    /// `useAudioSettings` said. `unknown` is "type" or "output" when that names nothing on this computer. A rate or
    /// a buffer the output does not have becomes the nearest it has. If the output does not open, the one that was
    /// open is opened again.
    Result chooseAudioDevice (const AudioChoice& choice, std::string& unknown);

    /// Keeps the choice of output in this file, and opens what it holds. Without it the system's default output is
    /// used on every start.
    Result useAudioSettings (const std::filesystem::path& file);

    /// A short tone on the output in use, beside whatever plays.
    Result playTestTone();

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
    /// With the clock as the output: the left side of the last seconds that were played, four at most. For tests.
    std::vector<float> playedLately (double seconds);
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
    static Result describePluginFile (const std::filesystem::path& file, const std::filesystem::path& output, bool withSound = false);

    /// Where this program is.
    static std::filesystem::path programPath();

    /// Puts a plugin the scan found on the loaded track, first in line. Replaces one put there before.
    Result insertPlugin (const std::string& id, PluginInfo& into);
    Result removePlugin();

    /// Opens or closes the plugin's own window.
    Result showPluginWindow (bool show, PluginWindow& into);

    // --- third-party plugins in a project (M4) ---

    /// From now on a crash of this program ends it without the system putting a dialog on the screen (Windows).
    static void dieQuietly();

    /// Keeps, in this file, which third-party plugins the engine is inside at each moment: one store before and one
    /// after each of their blocks of sound, and around every call into them on the engine's own thread. A plugin
    /// that crashes takes the engine with it; the file is what is left to say which one it was. Its layout is with
    /// the code that writes it, and `readPluginMarks` of the protocol package reads it.
    Result usePluginMarks (const std::filesystem::path& file);
    /// Third-party plugins of a project, by their ids in it, that are not made when a project is shown from now on:
    /// their place is left as for a plugin that is not on this computer, and the warnings say why.
    void leaveOut (std::set<std::string> pluginIds);

    /// Keeps what the scans find, and the blocklist, in this file, and reads what is there. Without it they are
    /// forgotten when the Host ends.
    Result usePluginLibrary (const std::filesystem::path& file);
    /// { "plugins": [...], "blocked": [...] }, as plugin.list hands them out.
    nlohmann::json pluginLibrary() const;
    /// The system's usual VST3 folders.
    static std::vector<std::filesystem::path> usualPluginFolders();

    /// Looks for plugins beside everything else: each file in a process of its own, with a time limit. A file whose
    /// scan crashes, hangs or finds nothing goes on the blocklist, and is skipped from then on until it changes or
    /// `retry` is asked for. `report` is called on the engine's thread: as it goes, and once when it is over.
    Result startScan (const ScanRequest&, std::function<void (const ScanState&)> report);
    /// Ends it early. What it found so far is kept; the file it was looking at is not blamed.
    void cancelScan();
    bool scanning() const;

    /// Opens or closes the own window of a third-party plugin of the project that is shown.
    Result showPluginWindow (const std::string& pluginId, bool show, PluginWindow& into);
    /// true if that plugin's window is open.
    bool pluginWindowShowing (const std::string& pluginId) const;
    /// The longest side a picture of a plugin's window has. A larger window is scaled down to it.
    static constexpr int longestPictureSide = 1568;
    /// A picture of what that plugin has drawn in its window, as it stands now, without the window's own title bar.
    /// The window has to be open, and a plugin needs a moment after it opened or was changed to draw: that moment
    /// is the caller's to give, between commands. Fails, saying so, when the system hands over nothing or a picture
    /// with nothing in it, which some plugins that draw through the graphics card give.
    Result picturePluginWindow (const std::string& pluginId, PluginPicture& into);
    /// How many third-party plugins of the shown project could not be loaded: the sound passes them unchanged.
    int pluginsNotLoaded() const;

    /// Called when a third-party plugin of the shown project holds other settings than the project gave it, because
    /// they were changed in its window. The engine has written them to `file`, in the project's plugin-state folder,
    /// and counts them as the plugin's from now on: showing a project that says the same changes nothing.
    void onPluginState (std::function<void (const std::string& pluginId, const std::string& file, long long bytes)>);
    /// Looks now, also at a plugin that was touched a moment ago. Otherwise it is looked at four times a second,
    /// when its window is open and what was moved there has come to rest.
    void savePluginStates();

    /// The protocol's PluginProfile of a scanned plugin: its parameters as the scan read them, and what the user
    /// has said of them. null if no scan found such a plugin.
    nlohmann::json pluginProfile (const std::string& plugin) const;
    /// What the user says of a scanned plugin: whether an agent may use it, and which parameters matter. false, and
    /// nothing is changed, if the plugin is not known or, with its id in `unknown`, has no such parameter.
    /// `problem`: it holds for this run, but could not be written to the library's file.
    bool choosePluginProfile (const std::string& plugin, std::optional<bool> aiMayUse, const std::map<std::string, bool>& matters, std::string& unknown, std::string& problem);

    // True for a scanned plugin that says of itself that it is an instrument: it makes sound from notes
    bool pluginIsInstrument (const std::string& plugin) const;
    /// The user's say on whether an agent may be given pictures of a plugin's window. As choosePluginProfile.
    bool letPluginBeLookedAt (const std::string& plugin, bool mayLook, std::string& problem);
    /// The user's own words on a plugin and on its parameters, kept with it. As choosePluginProfile.
    bool keepPluginWords (const std::string& plugin, const std::optional<std::string>& whole, const std::map<std::string, std::string>& ofParameters, std::string& unknown, std::string& problem);
    /// Keeps what listening to a plugin found, or forgets it with null. As choosePluginProfile.
    bool keepPluginLearned (const std::string& plugin, const nlohmann::json& learned, std::string& unknown, std::string& problem);

    /// Where a parameter of a third-party plugin stands, and what the plugin shows for it.
    struct PluginValue
    {
        std::string id;   ///< as in its profile
        double value = 0; ///< 0 to 1
        std::string shown;
    };

    /// Every parameter of a third-party plugin of the project that is shown, as it stands.
    Result pluginValues (const std::string& pluginId, std::vector<PluginValue>& into);

    /// What came of setting parameters of a third-party plugin.
    struct PluginChange
    {
        std::string code, at;        ///< refused: the protocol's error code, and where in the command
        nlohmann::json data = nlohmann::json::object();   ///< what goes with the refusal: options, or the ends
        bool changed = false;        ///< false: everything stood there already
        std::string file;            ///< the settings it holds now, in the project's plugin-state folder
        long long bytes = 0;
        std::vector<std::string> lines;   ///< what was changed: "Drive: 7.4 dB"
    };

    /// Sets parameters of a third-party plugin of the project that is shown, all of them or none. `wanted`: by the
    /// profile's id, a number from 0 to 1, true or false for a switch, or the text the plugin shows for the value
    /// that is wanted. The engine writes the plugin's new settings into the project folder and counts them as its
    /// own, as after a change in its window; who called puts them into the project with plugin.setState.
    Result setPluginValues (const std::string& pluginId, const nlohmann::json& wanted, PluginChange& into);

    /// For tests: moves a parameter of a third-party plugin as a hand in its window would. 0 to 1.
    Result pokePlugin (const std::string& pluginId, int parameter, double value);
    /// For tests: where a parameter of it stands, 0 to 1.
    Result pluginParameter (const std::string& pluginId, int parameter, double& into);

    /// Called about 20 times a second while something plays.
    void onMeter (std::function<void (const Meter&)>);

    /// Lets the engine's thread do what is waiting for it, for this long. For tests: the program uses run().
    void pump (int milliseconds);

    /// Runs the engine's thread until quit(). post() hands it something to do, from any thread.
    void run();
    /// false: the job could not be put in the queue, and will not run.
    bool post (std::function<void()>);
    void quit();

    /// "Tracktion Engine 3.2.0, JUCE 8.0.6"
    std::string versions() const;

    /// Puts the file on one track, with nothing else, and renders it to a 32-bit float WAV at the file's sample rate.
    /// A source that has changed since this Host first used it is refused: new audio goes under a new name.
    Result renderFile (const std::filesystem::path& source, const std::filesystem::path& destination);

    Result readAudio (const std::filesystem::path& file, AudioData& into);
    /// An audio file may have been written anew with the same sound in it: it is not taken for a changed one.
    void sameSoundAgain (const std::filesystem::path& file);
    /// The start of an audio file, `mostSeconds` of it at most, and how long the whole file is.
    Result readAudioStart (const std::filesystem::path& file, double mostSeconds, AudioData& into, double& wholeSeconds);
    /// The K-weighted power of every tenth of a second of an audio file (see loudness.h), read a piece at a time.
    Result weightedPower (const std::filesystem::path& file, std::vector<double>& tenths);
    Result writeWav (const std::filesystem::path& file, const AudioData& audio);
    /// Writes WAV (32-bit float), AIFF (24 bits), FLAC (24 bits) or Ogg Vorbis, by the file's ending.
    Result writeAudio (const std::filesystem::path& file, const AudioData& audio);

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace gk
