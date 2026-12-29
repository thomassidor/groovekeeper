// The engine, as the rest of the program sees it. Only the standard library here: JUCE and Tracktion Engine stay
// inside host.cpp, so the program and the tests compile without them.
#pragma once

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
};

/// The highest level on the master since the last one, in dBFS. -100 stands for silence.
struct Meter
{
    double seconds = 0;
    float peakDb[2] = { -100.0f, -100.0f };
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
    Transport transport() const;

    /// Called about 20 times a second while something plays.
    void onMeter (std::function<void (const Meter&)>);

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

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace gk
