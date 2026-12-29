#pragma once

#include <cstddef>
#include <functional>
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

/// The same, for audio that is too long to hold whole: it is asked for piece by piece and handed on piece by piece.
/// A 14-minute recording at 96 kHz is 650 MB as samples, and as much again stretched.
struct StretchStream
{
    double sampleRate = 48000;
    std::size_t channels = 0;
    /// How many frames go in and how many are to come out.
    std::size_t inFrames = 0;
    std::size_t outFrames = 0;
    std::vector<std::pair<std::size_t, std::size_t>> keyFrames;
    double pitchSemitones = 0;

    /// Fills one array for each channel with `count` frames of the input, from frame `from` on. The input is asked
    /// for twice, from its start to its end: once to look at it, once to stretch it. False gives up.
    std::function<bool (std::size_t from, std::size_t count, float* const* into)> read;
    /// Takes the next `count` frames of the output. All calls together hand over exactly outFrames. False gives up.
    std::function<bool (const float* const* from, std::size_t count)> write;
};

/// Throws std::runtime_error if the job makes no sense, or if reading or writing gave up.
/// May run on any thread, and several at the same time.
void stretch (const StretchStream& job);

/// The library and the way it is used, as one word: part of the name of every stretched file in a project's cache,
/// so that a change of either does not leave old results in use.
std::string stretcherName();

} // namespace gk
