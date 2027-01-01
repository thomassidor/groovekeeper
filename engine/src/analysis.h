// What the agent "hears" of a stretch of sound beyond its levels (levels.h): where its energy is, how wide it is,
// what is wrong with it, where its beats are and which key it is in, and how much one sound covers another.
// SPEC section 8. Everything here is worked out from samples in memory. No JUCE here.
#pragma once

#include <cstddef>
#include <optional>
#include <string>
#include <vector>

namespace gk
{

/// Samples to measure: one or two channels, interleaved.
struct Sound
{
    const float* interleaved = nullptr;
    long long frames = 0;
    int channels = 0;
    double sampleRate = 0;

    bool valid() const { return interleaved != nullptr && frames > 0 && (channels == 1 || channels == 2) && sampleRate > 0; }
};

/// The middles of the third-octave bands that are measured: the 30 usual ones from 25 Hz to 20 kHz.
const std::vector<double>& bandCentres();

/// The level of a sound in each band, over time: one row for each stretch of `secondsEach`, one number in dB for
/// each band (the power of both channels together, a full-scale sine in one band being 0 dB on a single channel
/// and 3 dB more on two). Silence is at -120.
struct BandsOverTime
{
    double secondsEach = 0;
    std::vector<std::vector<double>> rows;
};

BandsOverTime bandsOverTime (const Sound&, double secondsEach = 0.5);

/// Which band each place of a spectrum of `size` samples belongs to, up to half the rate: the index of a centre,
/// or -1 below the lowest band and above the highest.
std::vector<int> bandOfPlaces (std::size_t size, double rate);

/// The mean level in each band of rows `first` to `first + count`: the spectrum of that stretch, in dB.
std::vector<double> spectrumOf (const BandsOverTime&, std::size_t first = 0, std::size_t count = static_cast<std::size_t> (-1));

/// How a stereo sound is spread.
struct Stereo
{
    /// From -1 (the sides are each other's opposite) over 0 (they have nothing in common) to 1 (they are the same).
    /// Missing for one channel, or when a side is silent.
    std::optional<double> correlation;
    /// The loss when the two sides are added into one, in dB: 0 for sides that are the same, about -3 for sides
    /// that have nothing in common, far below for opposites. Negative is a loss.
    std::optional<double> monoLossDb;
    /// For each band: how much of its energy is in the difference of the sides, 0 (all in the middle) to 1.
    std::vector<double> widthByBand;
    /// For each band: the loss in dB when the sides are added into one. 0 where the band is silent.
    std::vector<double> monoLossByBand;
    /// Left against right, in dB: above 0 the left is louder. Missing when a side is silent.
    std::optional<double> balanceDb;
};

Stereo stereoOf (const Sound&);

/// Something wrong with a recording, in words a person can act on, with the number behind them.
struct Problem
{
    /// clipping, dc-offset, hum, noise, silence, silent, polarity
    std::string kind;
    /// What it is measured as: samples, dB or seconds, as `unit` says.
    double amount = 0;
    std::string unit;
    std::string words;
    /// For silence: where it is.
    double fromSeconds = 0, toSeconds = 0;
};

struct Problems
{
    std::vector<Problem> found;
    /// The level of the quietest tenth of what is not silence, in dBFS: the noise under the recording. Missing for
    /// a sound that is silent or too short to tell.
    std::optional<double> noiseFloorDb;
};

Problems problemsOf (const Sound&);

/// Where the beats are.
struct Timing
{
    /// Where sounds start, in seconds.
    std::vector<double> onsets;
    /// Beats per minute, and where the first beat is. Missing when nothing in the sound says.
    std::optional<double> bpm;
    double firstBeatSeconds = 0;
    /// From 0 (a guess) to 1 (every beat is where the tempo says).
    double confidence = 0;
};

Timing timingOf (const Sound&);

/// Which key the sound is in.
struct Tonality
{
    /// "C major", "F# minor". Empty when nothing in the sound says.
    std::string key;
    /// 0 to 11 from C, and whether it is minor.
    int tonic = 0;
    bool minor = false;
    /// From 0 (a guess) to 1.
    double confidence = 0;
    /// The key that fits next best: with low confidence the two are worth naming together.
    std::string second;
};

Tonality tonalityOf (const Sound&);

/// How much one sound is covered by another: for each band, and for each stretch of time.
struct Masking
{
    /// From 0 (the other is never near it) to 1 (wherever the first sounds, the other is as loud or louder in the
    /// same band), over all bands and the whole stretch, weighted by where the first has its energy.
    double score = 0;
    /// The same for each band. 0 where the first has nothing in the band.
    std::vector<double> byBand;
    /// The same for each row of time. 0 where the first is silent.
    std::vector<double> overTime;
};

/// How much `covered` is covered by `other`. Both as bandsOverTime gave them, with the same stretch for a row.
Masking maskingOf (const BandsOverTime& covered, const BandsOverTime& other);

/// Everything above but masking, of one sound, with the spectrum gone through once. `timingAndKey`: tempo, beats and
/// key too.
struct Measurements
{
    BandsOverTime bands;
    Stereo stereo;
    Problems problems;
    Timing timing;
    Tonality tonality;
};

Measurements measure (const Sound&, double secondsEach = 0.5, bool timingAndKey = false);

/// How a short sound moves from its start to its end: what tells a riser from an impact without hearing it.
struct Shape
{
    /// How many levels there are for a second.
    int perSecond = 20;
    /// The level of each stretch, in dB of full scale (a full-scale sine is at -3). Silence is at -120.
    std::vector<double> levelsDb;
    /// How bright each stretch is: the frequency its crossings of zero make, in Hz. 0 where it is silent.
    std::vector<double> brightHz;
    /// The highest sample, in dB of full scale, and where it is.
    double peakDb = -120;
    double peakAtSeconds = 0;
};

Shape shapeOf (const Sound&);

} // namespace gk
