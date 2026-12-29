// The levels of a stretch of sound: its peaks, the true peak among them, and what follows from them together with
// its loudness. The true peak is the highest point of the sound between the samples too, found as ITU-R BS.1770-4
// (annex 2) has it: the sound is made four times as dense and the highest sample of that is taken. No JUCE here.
#pragma once

#include <memory>
#include <optional>

namespace gk
{

/// Takes sound as it comes and keeps its highest sample, its highest point between the samples, how much of it
/// stands at full scale, and its power.
class PeakMeter
{
public:
    PeakMeter (int channels, double sampleRate);
    ~PeakMeter();

    /// One array of samples for each channel.
    void add (const float* const* channels, int frames);

    /// The highest sample, 1 being full scale. 0 for silence.
    double samplePeak() const;
    /// The highest point of the sound, between the samples too. Never below the highest sample.
    double truePeak() const;
    /// The mean of the squares of all samples of all channels.
    double meanSquare() const;
    /// The mean of all samples of the channel that is furthest from zero: what a DC offset is.
    double offset() const;
    /// How many samples stand at full scale or above with at least two neighbours that do: what clipping leaves.
    long long clippedSamples() const;

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

/// What is said of the level of a stretch of sound. Each is missing where there is nothing to say: silence has no
/// loudness, and a level of nothing is not a number.
struct Levels
{
    std::optional<double> integratedLufs;     ///< BS.1770 integrated loudness
    std::optional<double> rangeLu;            ///< EBU Tech 3342 loudness range
    std::optional<double> momentaryMaxLufs;   ///< the loudest 0.4 seconds
    std::optional<double> shortTermMaxLufs;   ///< the loudest 3 seconds
    std::optional<double> samplePeakDb;       ///< dBFS
    std::optional<double> truePeakDb;         ///< dBTP
    std::optional<double> rmsDb;              ///< dBFS, of all channels together, unweighted
    std::optional<double> crestDb;            ///< sample peak above RMS
    std::optional<double> peakToLoudnessDb;   ///< true peak above integrated loudness
};

/// The levels of interleaved samples, one or two channels.
Levels levelsOf (const float* interleaved, long long frames, int channels, double sampleRate);

} // namespace gk
