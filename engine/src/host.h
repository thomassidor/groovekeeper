// The engine, as the rest of the program sees it. Only the standard library here: JUCE and Tracktion Engine stay
// inside host.cpp, so the program and the tests compile without them.
#pragma once

#include <filesystem>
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

class Host
{
public:
    Host();
    ~Host();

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
