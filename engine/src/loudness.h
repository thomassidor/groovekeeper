// How loud a stretch of sound is, as ITU-R BS.1770-4 measures it: K-weighted, in blocks of 0.4 seconds, gated.
// The plain measure that A/B needs to play two sides equally loud. M5 brings the measurements the agent works
// with (short-term, range, true peak) and their tests against the EBU's material. No JUCE here.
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

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

/// The integrated loudness in LUFS of a stretch of tenths of a second: `count` of them from `first` on, all that
/// are there if left out. Nothing comes back if no block of 0.4 seconds in it is above the gate at -70 LUFS:
/// silence, or less than 0.4 seconds.
std::optional<double> loudnessOf (const std::vector<double>& tenths, std::size_t first = 0, std::size_t count = static_cast<std::size_t> (-1));

/// The same of interleaved samples, one or two channels.
std::optional<double> integratedLoudness (const float* interleaved, long long frames, int channels, double sampleRate);

} // namespace gk
