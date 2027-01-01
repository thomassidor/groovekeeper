// How loud a stretch of sound is, as ITU-R BS.1770-4 and EBU R 128 measure it: K-weighted, in blocks of 0.4
// seconds, gated; with the momentary and short-term loudness of EBU Tech 3341 and the loudness range of Tech 3342.
// The tests hold it to the signals those two documents describe. Peaks are in levels.h. No JUCE here.
#pragma once

#include <cstddef>
#include <memory>
#include <optional>
#include <vector>

namespace gk
{

/// Takes sound as it comes and keeps the K-weighted power of every tenth of a second of it, the channels summed:
/// left, right and a single channel each count once, as the standard has it. From those the loudness of any
/// stretch is worked out without going through the sound again.
class WeightedPower
{
public:
    WeightedPower (int channels, double sampleRate);
    ~WeightedPower();

    /// One array of samples for each channel.
    void add (const float* const* channels, int frames);
    /// The tenths of a second that are whole so far.
    const std::vector<double>& tenths() const;
    /// The same of every hundredth of a second: what the highest momentary and short-term loudness are found
    /// with, since a short sound seldom starts on a tenth.
    const std::vector<double>& hundredths() const;

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

/// The integrated loudness in LUFS of a stretch of tenths of a second: `count` of them from `first` on, all that
/// are there if left out. Nothing comes back if no block of 0.4 seconds in it is above the gate at -70 LUFS:
/// silence, or less than 0.4 seconds.
std::optional<double> loudnessOf (const std::vector<double>& tenths, std::size_t first = 0, std::size_t count = static_cast<std::size_t> (-1));

/// The highest loudness in LUFS of any window of `seconds` in a stretch of hundredths of a second: 0.4 for the
/// momentary loudness, 3 for the short-term. Nothing comes back if the stretch is shorter than one window, or
/// silent.
std::optional<double> loudestWindow (const std::vector<double>& hundredths, double seconds, std::size_t first = 0, std::size_t count = static_cast<std::size_t> (-1));

/// The loudness in LUFS of a short stretch as it is, without the gate: the mean power of `count` hundredths of a
/// second from `first` on. For a bar of the song, which is too short for the gated measure to say much. Nothing
/// comes back for a stretch with nothing in it, or one that is below -70 LUFS.
std::optional<double> plainLoudness (const std::vector<double>& hundredths, std::size_t first, std::size_t count);

/// The loudness in LUFS of each window of `tenthsWide` tenths of a second, one for every tenth from the first
/// whole window on: 4 wide for the momentary loudness, 30 for the short-term. A silent window is at -infinity.
std::vector<double> loudnessOverTime (const std::vector<double>& tenths, std::size_t tenthsWide, std::size_t first = 0, std::size_t count = static_cast<std::size_t> (-1));

/// The loudness range in LU of a stretch of tenths of a second, as EBU Tech 3342 has it: between the 10th and the
/// 95th percentile of the short-term loudness, of what is above -70 LUFS and no more than 20 LU below the mean of
/// that. Nothing comes back for less than 3 seconds, or silence.
std::optional<double> loudnessRange (const std::vector<double>& tenths, std::size_t first = 0, std::size_t count = static_cast<std::size_t> (-1));

/// The same of interleaved samples, one or two channels.
std::optional<double> integratedLoudness (const float* interleaved, long long frames, int channels, double sampleRate);

} // namespace gk
