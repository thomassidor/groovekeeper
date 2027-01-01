#pragma once

#include <cstdint>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

namespace gk
{

/// The outline of an audio file, for drawing it: the highest level of every fiftieth of a second, left and right
/// taken together, each as one byte. 0 is silence, 255 is full scale or more.
struct Outline
{
    /// false: it is being made, or can't be. Ask again, unless `error` says why not.
    bool ready = false;
    std::vector<std::uint8_t> levels;
    /// The file can't be read as audio, or the outline can't be kept.
    std::string error;
};

/// Makes outlines of audio files and keeps each in a file of its own, so that it is made once.
///
/// Reading a long recording takes a while (14 minutes at 96 kHz are 160 million samples), so an outline is made
/// on a thread of its own, one file after the other, and never holds up a command. Asking for one that is not
/// there yet starts it and says "not ready".
class Outlines
{
public:
    static constexpr int perSecond = 50;

    /// A level is kept as one byte on a scale of decibels, so that a quiet recording has as many steps to its
    /// shape as a loud one: 0 is silence, 255 is full scale or more, and each step below 255 is rangeDb / 255 dB
    /// quieter. What is quieter than the scale reaches, and not silence, is 1.
    static constexpr double rangeDb = 72.0;
    static std::uint8_t byteOf (float level);

    Outlines();
    ~Outlines();

    /// The outline of `audio`, which is kept in the file `kept`. An audio file that is named by `kept` never
    /// changes: what is kept is believed.
    Outline of (const std::filesystem::path& audio, const std::filesystem::path& kept);

    /// Until nothing is being made. For tests.
    void wait();

    /// How many outlines this has made itself, not read from where they were kept. For tests.
    int made() const;

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace gk
