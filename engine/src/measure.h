#pragma once

#include "analysis.h"

#include <nlohmann/json.hpp>

#include <cstddef>
#include <string>
#include <utility>
#include <vector>

// From sound to what the analysis commands answer: what a project is when one track is taken alone, a name for a
// sound by which a measurement of it is found again, everything that is measured on one sound (a "reading"), and
// the answers that are made of readings. Nothing here knows of the engine: sound comes as samples in memory.
namespace gk
{

/// Counted up when a measurement gives other numbers than before: readings that were kept under the last one are
/// not found again.
inline constexpr int measureVersion = 3;   // 2: the bands of the spectrum lie side by side, without holes. 3: the loudness of each bar

/// The project in which one track is heard alone, before the master's effects and fader. An audio track or a bus
/// plays straight to the master, with whatever plays into it and without its sends. A return is heard with what is
/// sent to it, and nothing else. `beforeEffects`: without the track's own effects, fader, pan and automation.
/// Refuses (CommandError) a track that is not there and the master.
nlohmann::json trackAlone (const nlohmann::json& state, const std::string& trackId, bool beforeEffects);

/// A name that two renders share only if they are of the same sound: from everything in the project that reaches
/// the sound (not names, colours, the history), the stretch of time, and `more` (what else the reading depends on).
std::string soundKey (const nlohmann::json& state, double fromSeconds, double toSeconds, const nlohmann::json& more);
/// The same for one of the project's audio files, which never change once they are in the project.
std::string assetKey (const nlohmann::json& asset);

/// A stretch of a sound that is measured by itself: a section of the song
struct Stretch
{
    std::string id, name;
    double fromSeconds = 0, toSeconds = 0;   ///< from the start of the sound that is measured
};

/// The sections of a project that lie in a stretch of its time, as stretches of a render of that time.
std::vector<Stretch> sectionsIn (const nlohmann::json& state, double fromSeconds, double toSeconds);

/// Where the bars of the song lie in a sound that is measured: the number of the first bar that begins in it,
/// and where each bar from that one on begins, in seconds from the start of the sound, with the end of the last
/// (which may lie after the sound's own end).
struct Bars
{
    long long first = 1;
    std::vector<double> edges;
};

/// The bars of a project that begin in a stretch of its time, at most `most` of them.
Bars barsIn (const nlohmann::json& state, double fromSeconds, double toSeconds, std::size_t most = 4096);

/// Everything that is measured on one sound, as it is kept: levels, spectrum, stereo, problems, each section, and
/// the bands over time (for masking). `timingAndKey`: tempo, beats and key too, which is for a recording, not a mix.
/// `bars`: the loudness of each bar too, which is for a mix: how the song rises and falls.
nlohmann::json readingOf (const Sound&, const std::vector<Stretch>& sections, bool timingAndKey, const Bars& bars = {});

/// What is answered of a reading: without the bands over time, which are many numbers.
nlohmann::json analysisOf (const nlohmann::json& reading);

/// How much each of some tracks is covered by each other: the pairs with the most covering first, at most `most`.
/// `tracks`: for each its id and its reading.
nlohmann::json maskingBetween (const std::vector<std::pair<std::string, nlohmann::json>>& tracks, std::size_t most = 16);

/// What is different between two readings (b against a), in numbers and in a few plain lines.
nlohmann::json differenceOf (const nlohmann::json& a, const nlohmann::json& b);

} // namespace gk
