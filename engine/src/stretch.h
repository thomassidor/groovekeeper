#pragma once

#include <cstddef>
#include <string>
#include <utility>
#include <vector>

namespace gk
{

/// One piece of audio to stretch: all of it at once, not while playing.
struct StretchJob
{
    double sampleRate = 48000;
    /// One list of samples for each channel, all as long as each other.
    std::vector<std::vector<float>> input;
    /// How many frames are to come out.
    std::size_t outFrames = 0;
    /// Places in between that are fixed: this frame of the input is to be that frame of the output. In order, and
    /// strictly inside both. Between them, and to the two ends, the audio runs evenly.
    std::vector<std::pair<std::size_t, std::size_t>> keyFrames;
    /// Up or down, without changing the length.
    double pitchSemitones = 0;
};

/// The stretched audio, one list for each channel, each outFrames long. The same input gives the same output.
/// Throws std::runtime_error if the job makes no sense.
std::vector<std::vector<float>> stretch (const StretchJob& job);

/// The library and the way it is used, as one word: part of the name of every stretched file in a project's cache,
/// so that a change of either does not leave old results in use.
std::string stretcherName();

} // namespace gk
