#include "analysis.h"

#include "levels.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <numeric>

namespace gk
{

namespace
{
    const double pi = 3.14159265358979323846;
    const double floorDb = -120.0;

    double toDb (double power)
    {
        return power > 1.0e-12 ? std::max (floorDb, 10.0 * std::log10 (power)) : floorDb;
    }

    // In place, a power of two long
    void fft (std::vector<std::complex<double>>& a)
    {
        const auto n = a.size();

        for (std::size_t i = 1, j = 0; i < n; ++i)
        {
            auto bit = n >> 1;

            for (; j & bit; bit >>= 1)
                j ^= bit;

            j ^= bit;

            if (i < j)
                std::swap (a[i], a[j]);
        }

        // The turns, worked out once for a length
        static thread_local std::vector<std::complex<double>> turns;

        if (turns.size() != n / 2)
        {
            turns.resize (n / 2);

            for (std::size_t k = 0; k < n / 2; ++k)
                turns[k] = std::polar (1.0, -2.0 * pi * static_cast<double> (k) / static_cast<double> (n));
        }

        for (std::size_t length = 2; length <= n; length <<= 1)
        {
            const auto half = length / 2, stride = n / length;

            for (std::size_t i = 0; i < n; i += length)
                for (std::size_t k = 0; k < half; ++k)
                {
                    const auto& w = turns[k * stride];
                    const auto& x = a[i + k + half];
                    // Written out: the multiplication of the library looks for infinities each time
                    const std::complex<double> v (x.real() * w.real() - x.imag() * w.imag(), x.real() * w.imag() + x.imag() * w.real());
                    const auto u = a[i + k];
                    a[i + k] = u + v;
                    a[i + k + half] = u - v;
                }
        }
    }

    // Pieces of a sound, each under a Hann window and half a piece on from the last, as their spectra. `each` is
    // called with the spectra of the channels (the half up to the Nyquist frequency), the place of the piece's
    // first sample, and what to divide a squared magnitude by to get the mean square of that part of the sound.
    // `wholeOnly`: a last piece that the sound does not fill is left out. (For whoever compares one piece with the
    // one before it: a piece under a shorter window looks different though the sound is the same.)
    template <typename Each>
    void pieces (const Sound& sound, std::size_t size, Each&& each, bool wholeOnly = false)
    {
        std::vector<double> window (size);

        for (std::size_t i = 0; i < size; ++i)
            window[i] = 0.5 - 0.5 * std::cos (2.0 * pi * static_cast<double> (i) / static_cast<double> (size));

        std::vector<std::vector<std::complex<double>>> spectra (static_cast<std::size_t> (sound.channels), std::vector<std::complex<double>> (size));
        std::vector<std::complex<double>> together (sound.channels == 2 ? size : 0);
        const auto hop = static_cast<long long> (size / 2);

        for (long long start = 0; start < sound.frames; start += hop)
        {
            const auto have = static_cast<std::size_t> (std::min<long long> (static_cast<long long> (size), sound.frames - start));
            double windowPower = 0;

            // The last piece of a sound that is only a sliver says nothing the piece before it has not said
            if (start > 0 && (have < size / 8 || (wholeOnly && have < size)))
                break;

            const auto two = sound.channels == 2;

            for (std::size_t i = 0; i < size; ++i)
            {
                // Where the sound ends inside the piece, the window is drawn in to end with it. Cut off in the
                // window's middle, the end would be a click in every band.
                const auto w = have == size ? window[i] : i < have ? 0.5 - 0.5 * std::cos (2.0 * pi * static_cast<double> (i) / static_cast<double> (have)) : 0.0;
                windowPower += w * w;
                const auto* frame = sound.interleaved + (start + static_cast<long long> (i)) * sound.channels;

                // Two channels go through one transform: the left as the real part, the right as the imaginary
                if (two)
                    together[i] = i < have ? std::complex<double> (w * static_cast<double> (frame[0]), w * static_cast<double> (frame[1])) : std::complex<double>();
                else
                    spectra[0][i] = i < have ? w * static_cast<double> (frame[0]) : 0.0;
            }

            if (two)
            {
                fft (together);

                // Of sound that is real numbers, the upper half of a spectrum mirrors the lower. That takes the
                // two apart again, for the half that is looked at.
                for (std::size_t k = 0; k <= size / 2; ++k)
                {
                    const auto x = together[k], y = std::conj (together[(size - k) % size]);
                    spectra[0][k] = 0.5 * (x + y);
                    spectra[1][k] = std::complex<double> (0.0, -0.5) * (x - y);
                }
            }
            else
            {
                fft (spectra[0]);
            }

            // Both halves of the spectrum carry the sound: twice the half that is looked at
            each (spectra, start, static_cast<double> (size) * windowPower / 2.0);
        }
    }

    std::size_t sizeFor (double rate, std::size_t at48k)
    {
        auto size = at48k;

        while (static_cast<double> (size) * 48000.0 < static_cast<double> (at48k) * rate * 0.75)
            size *= 2;

        return size;
    }

    // Which band each place of a spectrum belongs to, or -1 below the lowest band and above the highest.
    //
    // Two neighbours meet half way between their centres, as the ear counts. The centres are the round numbers
    // everyone knows them by, not exactly a third of an octave apart: edges worked out from each centre alone
    // leave holes between some bands (7.07 to 7.13 kHz, for one), and a tone in a hole would be in no band at all.
    std::vector<int> bandOfEach (std::size_t size, double rate)
    {
        const auto& centres = bandCentres();
        std::vector<double> edges (centres.size() + 1);
        edges.front() = centres.front() * std::pow (2.0, -1.0 / 6.0);
        edges.back() = centres.back() * std::pow (2.0, 1.0 / 6.0);

        for (std::size_t b = 1; b < centres.size(); ++b)
            edges[b] = std::sqrt (centres[b - 1] * centres[b]);

        std::vector<int> band (size / 2 + 1, -1);

        for (std::size_t k = 1; k < band.size(); ++k)
        {
            const auto hz = static_cast<double> (k) * rate / static_cast<double> (size);

            if (hz >= edges.front() && hz < edges.back())
                band[k] = static_cast<int> (std::upper_bound (edges.begin(), edges.end(), hz) - edges.begin()) - 1;
        }

        return band;
    }

    std::vector<float> monoOf (const Sound& sound)
    {
        std::vector<float> mono (static_cast<std::size_t> (sound.frames));

        for (long long f = 0; f < sound.frames; ++f)
            mono[static_cast<std::size_t> (f)] = sound.channels == 1 ? sound.interleaved[f] : 0.5f * (sound.interleaved[f * 2] + sound.interleaved[f * 2 + 1]);

        return mono;
    }

    std::string seconds (double s)
    {
        const auto whole = static_cast<long long> (std::llround (s * 10.0));
        return std::to_string (whole / 10) + "." + std::to_string (whole % 10) + " s";
    }

    std::string oneDecimal (double value)
    {
        const auto tenths = static_cast<long long> (std::llround (std::abs (value) * 10.0));
        return std::string (value < 0 ? "-" : "") + std::to_string (tenths / 10) + "." + std::to_string (tenths % 10);
    }
}

const std::vector<double>& bandCentres()
{
    static const std::vector<double> centres = { 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000,
                                                 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000 };
    return centres;
}

//==============================================================================
namespace
{
    // What is read off the spectrum of a sound, in one pass over it
    struct Pass
    {
        BandsOverTime bands;
        std::vector<double> mid, side, both;   // the power in each band over the whole sound: of two channels only
        std::vector<double> notes;             // how much of each of the twelve notes there is, C first
    };

    Pass spectralPass (const Sound& sound, double secondsEach)
    {
        Pass pass;
        const auto bands = bandCentres().size();
        pass.bands.secondsEach = secondsEach > 0 ? secondsEach : 0.5;
        pass.mid.assign (bands, 0.0);
        pass.side.assign (bands, 0.0);
        pass.both.assign (bands, 0.0);
        pass.notes.assign (12, 0.0);

        if (! sound.valid())
            return pass;

        const auto size = sizeFor (sound.sampleRate, 16384);
        const auto bandOf = bandOfEach (size, sound.sampleRate);
        std::vector<int> noteOf (size / 2 + 1, -1);

        // From C2 to C7: below, the places of a spectrum are further apart than the notes
        for (std::size_t k = 1; k < noteOf.size(); ++k)
        {
            const auto hz = static_cast<double> (k) * sound.sampleRate / static_cast<double> (size);

            if (hz >= 63.0 && hz <= 2100.0)
                noteOf[k] = ((static_cast<int> (std::lround (12.0 * std::log2 (hz / 440.0))) + 9) % 12 + 12) % 12;
        }

        const auto rows = static_cast<std::size_t> (std::max (1.0, std::ceil (static_cast<double> (sound.frames) / sound.sampleRate / pass.bands.secondsEach)));
        std::vector<std::vector<double>> power (rows, std::vector<double> (bands, 0.0));
        std::vector<int> counted (rows, 0);

        pieces (sound, size, [&] (const std::vector<std::vector<std::complex<double>>>& spectra, long long start, double scale)
        {
            // A piece belongs to the row its middle is in
            const auto middle = std::min (static_cast<double> (sound.frames - 1), static_cast<double> (start) + static_cast<double> (size) / 2.0);
            const auto row = std::min (rows - 1, static_cast<std::size_t> (middle / sound.sampleRate / pass.bands.secondsEach));
            ++counted[row];
            const auto two = spectra.size() == 2;

            for (std::size_t k = 1; k < bandOf.size(); ++k)
            {
                const auto left = spectra[0][k];
                const auto right = two ? spectra[1][k] : left;
                const auto middleOfBoth = two ? 0.5 * (left + right) : left;

                if (bandOf[k] >= 0)
                {
                    const auto b = static_cast<std::size_t> (bandOf[k]);
                    power[row][b] += (std::norm (left) + (two ? std::norm (right) : 0.0)) / scale;

                    if (two)
                    {
                        pass.mid[b] += std::norm (middleOfBoth) / scale;
                        pass.side[b] += std::norm (0.5 * (left - right)) / scale;
                        pass.both[b] += 0.5 * (std::norm (left) + std::norm (right)) / scale;
                    }
                }

                if (noteOf[k] >= 0)
                    pass.notes[static_cast<std::size_t> (noteOf[k])] += std::sqrt (std::norm (middleOfBoth) / scale);
            }
        });

        pass.bands.rows.assign (rows, std::vector<double> (bands, floorDb));

        for (std::size_t r = 0; r < rows; ++r)
        {
            // A row no piece has its middle in is as the one before it: rows are shorter than pieces only when asked so
            if (counted[r] == 0)
            {
                if (r > 0)
                    pass.bands.rows[r] = pass.bands.rows[r - 1];

                continue;
            }

            // A full-scale sine has a mean square of a half: twice it, so that such a sine reads 0 dB
            for (std::size_t b = 0; b < bands; ++b)
                pass.bands.rows[r][b] = toDb (2.0 * power[r][b] / counted[r]);
        }

        return pass;
    }
}

std::vector<int> bandOfPlaces (std::size_t size, double rate)
{
    return bandOfEach (size, rate);
}

BandsOverTime bandsOverTime (const Sound& sound, double secondsEach)
{
    return spectralPass (sound, secondsEach).bands;
}

std::vector<double> spectrumOf (const BandsOverTime& bands, std::size_t first, std::size_t count)
{
    std::vector<double> mean (bandCentres().size(), 0.0);

    if (first >= bands.rows.size())
        return std::vector<double> (mean.size(), floorDb);

    const auto end = first + std::min (count, bands.rows.size() - first);

    for (auto r = first; r < end; ++r)
        for (std::size_t b = 0; b < mean.size(); ++b)
            mean[b] += std::pow (10.0, bands.rows[r][b] / 10.0);

    for (auto& value : mean)
        value = toDb (value / static_cast<double> (end - first));

    return mean;
}

//==============================================================================
namespace
{
    Stereo stereoFrom (const Sound& sound, const Pass& pass)
    {
        Stereo out;
        const auto bands = bandCentres().size();
        out.widthByBand.assign (bands, 0.0);
        out.monoLossByBand.assign (bands, 0.0);

        if (! sound.valid() || sound.channels != 2)
            return out;

        double ll = 0, rr = 0, lr = 0, mm = 0;

        for (long long f = 0; f < sound.frames; ++f)
        {
            const double l = sound.interleaved[f * 2], r = sound.interleaved[f * 2 + 1];
            ll += l * l;
            rr += r * r;
            lr += l * r;
            mm += 0.25 * (l + r) * (l + r);
        }

        const double quiet = 1.0e-10 * static_cast<double> (sound.frames);

        if (ll > quiet && rr > quiet)
        {
            out.correlation = std::max (-1.0, std::min (1.0, lr / std::sqrt (ll * rr)));
            out.balanceDb = 10.0 * std::log10 (ll / rr);
        }

        if (ll + rr > quiet)
            out.monoLossDb = std::max (floorDb, 10.0 * std::log10 (std::max (1.0e-12, mm / ((ll + rr) / 2.0))));

        const auto& mid = pass.mid;
        const auto& side = pass.side;
        const auto& both = pass.both;

        // A band counts where there is sound in it: within 50 dB of the fullest band. Below that it holds what spills
        // over from the others, and that says nothing of how wide the band is.
        const auto fullest = *std::max_element (both.begin(), both.end());

        for (std::size_t b = 0; b < bands; ++b)
            if (both[b] > 1.0e-12 && both[b] > fullest * 1.0e-5)
            {
                out.widthByBand[b] = side[b] / std::max (1.0e-20, mid[b] + side[b]);
                out.monoLossByBand[b] = std::max (floorDb, 10.0 * std::log10 (std::max (1.0e-12, mid[b] / both[b])));
            }

        return out;
    }
}

Stereo stereoOf (const Sound& sound)
{
    return stereoFrom (sound, spectralPass (sound, 0.5));
}

//==============================================================================
namespace
{
    // The mean power of a tone of `hz` in pieces of four seconds, each under a Hann window: how much of the sound
    // is within half a Hz of it. That narrow, because the lowest notes of a bass are a Hz or two from the mains.
    double powerNear (const std::vector<float>& mono, double rate, double hz)
    {
        const auto size = static_cast<std::size_t> (4.0 * rate);

        if (mono.size() < size)
            return 0.0;

        double total = 0;
        int counted = 0;

        for (std::size_t start = 0; start + size <= mono.size(); start += size / 2)
        {
            std::complex<double> sum (0.0, 0.0);
            double windowSum = 0;

            for (std::size_t i = 0; i < size; ++i)
            {
                const auto w = 0.5 - 0.5 * std::cos (2.0 * pi * static_cast<double> (i) / static_cast<double> (size));
                const auto angle = 2.0 * pi * hz * static_cast<double> (i) / rate;
                sum += w * static_cast<double> (mono[start + i]) * std::complex<double> (std::cos (angle), -std::sin (angle));
                windowSum += w;
            }

            // The amplitude of a sine at that frequency, squared
            total += std::norm (2.0 * sum / windowSum);
            ++counted;
        }

        return counted > 0 ? total / counted : 0.0;
    }
}

Problems problemsOf (const Sound& sound)
{
    Problems out;

    if (! sound.valid())
        return out;

    // Levels and what follows from them
    {
        PeakMeter meter (sound.channels, sound.sampleRate);
        std::vector<float> left (4096), right (4096);
        const float* both[2] = { left.data(), right.data() };

        for (long long done = 0; done < sound.frames;)
        {
            const auto now = static_cast<int> (std::min<long long> (4096, sound.frames - done));

            for (int f = 0; f < now; ++f)
            {
                left[static_cast<std::size_t> (f)] = sound.interleaved[(done + f) * sound.channels];

                if (sound.channels == 2)
                    right[static_cast<std::size_t> (f)] = sound.interleaved[(done + f) * sound.channels + 1];
            }

            meter.add (both, now);
            done += now;
        }

        if (const auto clipped = meter.clippedSamples(); clipped > 0)
            out.found.push_back ({ "clipping", static_cast<double> (clipped), "samples",
                                   std::to_string (clipped) + (clipped == 1 ? " sample is" : " samples are") + " cut off flat at full scale.", 0, 0 });

        if (const auto offset = meter.offset(); std::abs (offset) > 0.002)
        {
            const auto level = 20.0 * std::log10 (std::abs (offset));
            out.found.push_back ({ "dc-offset", level, "dB", "The wave is off centre by " + oneDecimal (level) + " dB of full scale: a DC offset.", 0, 0 });
        }
    }

    // Silence, and the noise under what is not silence: in blocks of 50 ms
    // A sound shorter than one block is one block: a click of 30 ms is not silence
    const auto block = std::max (1LL, std::min (sound.frames, static_cast<long long> (sound.sampleRate * 0.05)));
    std::vector<double> levels;

    for (long long start = 0; start + block <= sound.frames; start += block)
    {
        double sum = 0;

        for (long long f = start; f < start + block; ++f)
            for (int c = 0; c < sound.channels; ++c)
            {
                const double x = sound.interleaved[f * sound.channels + c];
                sum += x * x;
            }

        levels.push_back (toDb (sum / static_cast<double> (block * sound.channels)));
    }

    const double silentBelow = -70.0;
    std::vector<double> sounding;

    for (const auto level : levels)
        if (level > silentBelow)
            sounding.push_back (level);

    const auto length = static_cast<double> (sound.frames) / sound.sampleRate;

    if (sounding.empty())
    {
        out.found.push_back ({ "silent", length, "seconds", "There is no sound in it at all.", 0, length });
        return out;
    }

    for (std::size_t i = 0; i < levels.size();)
    {
        auto end = i;

        while (end < levels.size() && levels[end] <= silentBelow)
            ++end;

        const auto from = static_cast<double> (i) * 0.05, to = end == levels.size() ? length : static_cast<double> (end) * 0.05;

        if (end > i && to - from >= 1.0 && out.found.size() < 24)
            out.found.push_back ({ "silence", to - from, "seconds", "Silent from " + seconds (from) + " to " + seconds (to) + ".", from, to });

        i = std::max (end, i + 1);
    }

    if (sounding.size() >= 20)
    {
        std::sort (sounding.begin(), sounding.end());
        out.noiseFloorDb = sounding[sounding.size() / 10];
    }

    // Hum: a steady tone at the mains frequency and its multiples, standing well clear of what is beside it
    {
        // Hum is below 200 Hz: looked for in a copy of about a thousand samples a second. Each is the mean of what it
        // stands for, taken three times over, which keeps what is above from folding down onto the hum.
        // (Made as the sound goes by, with the last `every` samples of each mean kept: no copy of the whole sound,
        // which for an hour of it would be gigabytes)
        const auto every = static_cast<std::size_t> (std::max (1.0, std::floor (sound.sampleRate / 1000.0)));
        const auto frames = static_cast<std::size_t> (std::max<long long> (0, sound.frames));
        std::vector<float> mono;
        mono.reserve (frames / every + 1);
        std::vector<double> last[3];
        double sums[3] = {};
        std::size_t at = 0;

        for (auto& ring : last)
            ring.assign (every, 0.0);

        for (std::size_t i = 0; i < frames; ++i)
        {
            auto value = static_cast<double> (sound.channels == 1 ? sound.interleaved[i] : 0.5f * (sound.interleaved[i * 2] + sound.interleaved[i * 2 + 1]));

            for (int times = 0; times < 3 && every > 1; ++times)
            {
                sums[times] += value - last[times][at];
                last[times][at] = value;
                value = sums[times] / static_cast<double> (every);
            }

            at = (at + 1) % every;

            if (i % every == 0)
                mono.push_back (static_cast<float> (value));
        }

        const auto thinned = sound.sampleRate / static_cast<double> (every);

        for (const double mains : { 50.0, 60.0 })
        {
            int standing = 0;
            double strongest = 0;

            for (const double times : { 1.0, 2.0, 3.0 })
            {
                const auto at = powerNear (mono, thinned, mains * times);
                const auto beside = std::max (powerNear (mono, thinned, mains * times - 3.0), powerNear (mono, thinned, mains * times + 3.0));

                if (at > 1.0e-8 && at > 30.0 * std::max (beside, 1.0e-14))
                {
                    ++standing;
                    strongest = std::max (strongest, at);
                }
            }

            if (standing >= 2)
            {
                const auto level = 10.0 * std::log10 (strongest);
                out.found.push_back ({ "hum", level, "dB", "A hum at " + std::to_string (static_cast<int> (mains)) + " Hz and its multiples, at " + oneDecimal (level) + " dB.", 0, 0 });
            }
        }
    }

    if (sound.channels == 2)
    {
        double ll = 0, rr = 0, lr = 0;

        for (long long f = 0; f < sound.frames; ++f)
        {
            const double l = sound.interleaved[f * 2], r = sound.interleaved[f * 2 + 1];
            ll += l * l;
            rr += r * r;
            lr += l * r;
        }

        if (const auto quiet = 1.0e-10 * static_cast<double> (sound.frames); ll > quiet && rr > quiet && lr / std::sqrt (ll * rr) < -0.5)
            out.found.push_back ({ "polarity", lr / std::sqrt (ll * rr), "correlation", "The two sides are close to each other's opposite: added into one, most of the sound is lost.", 0, 0 });
    }

    return out;
}

//==============================================================================
Timing timingOf (const Sound& sound)
{
    Timing out;

    if (! sound.valid())
        return out;

    const auto mono = monoOf (sound);
    const Sound one { mono.data(), sound.frames, 1, sound.sampleRate };
    const auto size = sizeFor (sound.sampleRate, 1024);
    const auto hop = static_cast<double> (size / 2);
    const auto perSecond = sound.sampleRate / hop;

    // How much louder each part of the spectrum is than a moment before, summed: high where something starts
    std::vector<double> rise;
    std::vector<double> before (size / 2 + 1, 0.0), plainBefore (size / 2 + 1, 0.0);
    double fullest = 0, steepest = 0;

    pieces (one, size, [&] (const std::vector<std::vector<std::complex<double>>>& spectra, long long, double)
    {
        double sum = 0, plain = 0, all = 0;

        for (std::size_t k = 1; k < before.size(); ++k)
        {
            const auto size = std::abs (spectra[0][k]);
            const auto now = std::log1p (10.0 * size);
            sum += std::max (0.0, now - before[k]);
            plain += std::max (0.0, size - plainBefore[k]);
            all += size;
            before[k] = now;
            plainBefore[k] = size;
        }

        rise.push_back (sum);

        if (rise.size() > 1)
            steepest = std::max (steepest, plain);

        fullest = std::max (fullest, all);
    }, true);

    if (rise.size() < 8)
        return out;

    // The first piece rises from nothing whatever the sound is
    rise[0] = 0;
    const auto highest = *std::max_element (rise.begin(), rise.end());

    // A sound that only goes on has rises too, small against itself: nothing starts in it. (Measured on the plain
    // spectrum: on the scale the rises are found with, the quiet parts of a spectrum flicker as much as the loud.)
    if (! (highest > 0) || ! (steepest > 0.05 * fullest))
        return out;

    // Where sounds start: a rise that stands above what is around it
    const auto around = static_cast<long long> (std::max (2.0, 0.1 * perSecond)), near = static_cast<long long> (std::max (1.0, 0.03 * perSecond));
    const auto count = static_cast<long long> (rise.size());

    for (long long t = 1; t + 1 < count; ++t)
    {
        double mean = 0;
        long long n = 0;
        bool top = true;

        for (auto i = std::max (0LL, t - around); i <= std::min (count - 1, t + around); ++i, ++n)
            mean += rise[static_cast<std::size_t> (i)];

        for (auto i = std::max (0LL, t - near); i <= std::min (count - 1, t + near); ++i)
            if (rise[static_cast<std::size_t> (i)] > rise[static_cast<std::size_t> (t)])
                top = false;

        if (! top || rise[static_cast<std::size_t> (t)] < 1.5 * mean / static_cast<double> (n) + 0.05 * highest)
            continue;

        // The piece says when to within its length. In the samples around it: where the level jumps most, in
        // steps of a millisecond
        const auto roughly = static_cast<long long> ((static_cast<double> (t) + 1.0) * hop);
        const auto step = std::max (1LL, static_cast<long long> (sound.sampleRate / 1000.0));
        const auto from = std::max (0LL, roughly - static_cast<long long> (size)), to = std::min (sound.frames, roughly + static_cast<long long> (size) / 2);
        double last = -1, mostRise = 0;
        auto where = roughly;

        for (auto s = from; s + step <= to; s += step)
        {
            double level = 0;

            for (auto i = s; i < s + step; ++i)
                level += std::abs (static_cast<double> (mono[static_cast<std::size_t> (i)]));

            if (last >= 0 && level - last > mostRise)
            {
                mostRise = level - last;
                where = s;
            }

            last = level;
        }

        out.onsets.push_back (static_cast<double> (where) / sound.sampleRate);
    }

    // The tempo: the time after which the rises repeat best, between 50 and 220 beats a minute
    const auto length = static_cast<double> (sound.frames) / sound.sampleRate;

    if (length < 4.0)
        return out;

    const auto mean = std::accumulate (rise.begin(), rise.end(), 0.0) / static_cast<double> (rise.size());
    std::vector<double> e (rise.size());

    for (std::size_t i = 0; i < rise.size(); ++i)
        e[i] = rise[i] - mean;

    const auto alike = [&] (std::size_t lag)
    {
        double sum = 0;

        for (std::size_t i = 0; i + lag < e.size(); ++i)
            sum += e[i] * e[i + lag];

        // As if every lag had the whole length to compare
        return sum * static_cast<double> (e.size()) / static_cast<double> (e.size() - lag);
    };

    const auto whole = alike (0);

    if (! (whole > 0))
        return out;

    const auto shortest = static_cast<std::size_t> (std::max (1.0, std::floor (60.0 / 220.0 * perSecond))), longest = std::min (e.size() / 2, static_cast<std::size_t> (std::ceil (60.0 / 50.0 * perSecond)));
    double best = 0, bestScore = -1.0e300, bestAlike = 0;

    for (auto lag = shortest; lag <= longest; ++lag)
    {
        const auto value = alike (lag);
        // Of tempos that fit as well, the one nearer 120 is what people tap
        const auto octaves = std::log2 ((60.0 * perSecond / static_cast<double> (lag)) / 120.0);
        const auto score = value / whole * std::exp (-0.5 * octaves * octaves / (0.9 * 0.9));

        if (score > bestScore)
        {
            bestScore = score;
            best = static_cast<double> (lag);
            bestAlike = value / whole;
        }
    }

    if (bestAlike < 0.08)
        return out;

    // A longer stretch of beats says the tempo more exactly than one beat does: the top near 2, 4, 8 times the lag
    const auto topNear = [&] (double lag) -> std::optional<double>
    {
        const auto middle = static_cast<long long> (std::llround (lag));
        long long at = -1;
        double most = -1.0e300;

        for (auto i = middle - 2; i <= middle + 2; ++i)
            if (i >= 1 && static_cast<std::size_t> (i) + 1 < e.size() / 2)
                if (const auto value = alike (static_cast<std::size_t> (i)); value > most)
                {
                    most = value;
                    at = i;
                }

        if (at < 1 || most <= 0)
            return {};

        const auto a = alike (static_cast<std::size_t> (at - 1)), b = most, c = alike (static_cast<std::size_t> (at + 1));

        // The highest of the five is at their edge, and it goes on rising beyond: a slope, with no top near to
        // find more exactly. (A curve through three points of a slope has its top anywhere, also before nothing.)
        if (a > b || c > b)
            return {};

        const auto bend = a - 2.0 * b + c;
        return static_cast<double> (at) + (bend < 0 ? std::clamp (0.5 * (a - c) / bend, -0.5, 0.5) : 0.0);
    };

    if (const auto exact = topNear (best))
        best = *exact;

    for (const double times : { 2.0, 4.0, 8.0, 16.0 })
        if (const auto exact = topNear (best * times))
            best = *exact / times;

    // Never: a beat is at least as long as the shortest that was looked for, less what finding it exactly can move it
    if (! std::isfinite (best) || best < 1.0)
        return out;

    out.bpm = 60.0 * perSecond / best;
    out.confidence = std::max (0.0, std::min (1.0, bestAlike));

    // Where the first beat is: the shift at which the beats fall on the most rise
    double mostOnBeats = -1;
    const auto shifts = static_cast<long long> (std::ceil (best));

    for (long long shift = 0; shift < shifts; ++shift)
    {
        double sum = 0;

        for (double at = static_cast<double> (shift); at < static_cast<double> (rise.size()); at += best)
            sum += rise[static_cast<std::size_t> (std::min (static_cast<double> (rise.size() - 1), std::round (at)))];

        if (sum > mostOnBeats)
        {
            mostOnBeats = sum;
            out.firstBeatSeconds = (static_cast<double> (shift) + 1.0) * hop / sound.sampleRate;
        }
    }

    // The start of a sound that is near says it more exactly than the piece does
    const auto beat = 60.0 / *out.bpm;

    for (const auto onset : out.onsets)
        if (std::abs (onset - out.firstBeatSeconds) < 0.03)
        {
            out.firstBeatSeconds = onset;
            break;
        }

    while (out.firstBeatSeconds >= beat)
        out.firstBeatSeconds -= beat;

    return out;
}

//==============================================================================
namespace
{
    Tonality tonalityFrom (const std::vector<double>& notes)
    {
        Tonality out;

        const auto total = std::accumulate (notes.begin(), notes.end(), 0.0);

        if (! (total > 1.0e-6))
            return out;

        // How much of each note a piece in a major and in a minor key has (Krumhansl and Kessler's ratings)
        static const double major[12] = { 6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88 };
        static const double minor[12] = { 6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17 };
        static const char* names[12] = { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" };

        const auto fit = [&] (const double* profile, int tonic)
        {
            double meanA = 0, meanB = 0;

            for (int i = 0; i < 12; ++i)
            {
                meanA += notes[static_cast<std::size_t> ((i + tonic) % 12)] / 12.0;
                meanB += profile[i] / 12.0;
            }

            double ab = 0, aa = 0, bb = 0;

            for (int i = 0; i < 12; ++i)
            {
                const auto a = notes[static_cast<std::size_t> ((i + tonic) % 12)] - meanA, b = profile[i] - meanB;
                ab += a * b;
                aa += a * a;
                bb += b * b;
            }

            return aa > 0 && bb > 0 ? ab / std::sqrt (aa * bb) : 0.0;
        };

        double first = -2, second = -2;
        std::string secondName;

        for (int tonic = 0; tonic < 12; ++tonic)
            for (const bool isMinor : { false, true })
            {
                const auto value = fit (isMinor ? minor : major, tonic);
                const auto name = std::string (names[tonic]) + (isMinor ? " minor" : " major");

                if (value > first)
                {
                    second = first;
                    secondName = out.key;
                    first = value;
                    out.key = name;
                    out.tonic = tonic;
                    out.minor = isMinor;
                }
                else if (value > second)
                {
                    second = value;
                    secondName = name;
                }
            }

        out.second = secondName;
        out.confidence = std::max (0.0, std::min (1.0, first)) * std::max (0.0, std::min (1.0, (first - second) / 0.15));
        return out;
    }
}

Tonality tonalityOf (const Sound& sound)
{
    return sound.valid() ? tonalityFrom (spectralPass (sound, 0.5).notes) : Tonality();
}

Measurements measure (const Sound& sound, double secondsEach, bool timingAndKey)
{
    Measurements all;
    const auto pass = spectralPass (sound, secondsEach);
    all.bands = pass.bands;
    all.stereo = stereoFrom (sound, pass);
    all.problems = problemsOf (sound);

    if (timingAndKey && sound.valid())
    {
        all.timing = timingOf (sound);
        all.tonality = tonalityFrom (pass.notes);
    }

    return all;
}

//==============================================================================
Masking maskingOf (const BandsOverTime& covered, const BandsOverTime& other)
{
    Masking out;
    const auto bands = bandCentres().size();
    const auto rows = std::min (covered.rows.size(), other.rows.size());
    out.byBand.assign (bands, 0.0);
    out.overTime.assign (rows, 0.0);

    double loudest = floorDb;

    for (std::size_t r = 0; r < rows; ++r)
        for (std::size_t b = 0; b < bands; ++b)
            loudest = std::max (loudest, covered.rows[r][b]);

    std::vector<double> bandWeight (bands, 0.0), rowWeight (rows, 0.0);
    double all = 0, allWeight = 0;

    for (std::size_t r = 0; r < rows; ++r)
        for (std::size_t b = 0; b < bands; ++b)
        {
            const auto mine = covered.rows[r][b], theirs = other.rows[r][b];

            // Where the first is not heard, nothing of it can be covered
            if (mine <= -70.0 || mine < loudest - 40.0)
                continue;

            // Not covered while the other is 10 dB or more below; fully once it is as loud
            const auto much = std::max (0.0, std::min (1.0, (theirs - mine + 10.0) / 10.0));
            const auto weight = std::pow (10.0, mine / 10.0);
            out.byBand[b] += weight * much;
            bandWeight[b] += weight;
            out.overTime[r] += weight * much;
            rowWeight[r] += weight;
            all += weight * much;
            allWeight += weight;
        }

    for (std::size_t b = 0; b < bands; ++b)
        out.byBand[b] = bandWeight[b] > 0 ? out.byBand[b] / bandWeight[b] : 0.0;

    for (std::size_t r = 0; r < rows; ++r)
        out.overTime[r] = rowWeight[r] > 0 ? out.overTime[r] / rowWeight[r] : 0.0;

    out.score = allWeight > 0 ? all / allWeight : 0.0;
    return out;
}

//==============================================================================
Shape shapeOf (const Sound& sound)
{
    Shape out;

    if (! sound.valid())
        return out;

    const auto each = std::max (1LL, static_cast<long long> (std::llround (sound.sampleRate / out.perSecond)));
    const auto rows = static_cast<std::size_t> ((sound.frames + each - 1) / each);
    out.levelsDb.assign (rows, floorDb);
    out.brightHz.assign (rows, 0.0);
    double highest = 0;
    long long highestAt = 0;
    float before = 0;

    for (std::size_t r = 0; r < rows; ++r)
    {
        const auto first = static_cast<long long> (r) * each;
        const auto end = std::min (sound.frames, first + each);
        double power = 0;
        long long crossings = 0;

        for (auto f = first; f < end; ++f)
        {
            // Both sides together, as they are heard from one speaker
            float mid = 0;

            for (int c = 0; c < sound.channels; ++c)
            {
                const auto sample = sound.interleaved[f * sound.channels + c];
                mid += sample;

                if (std::abs (sample) > highest)
                {
                    highest = std::abs (sample);
                    highestAt = f;
                }
            }

            mid /= static_cast<float> (sound.channels);
            power += static_cast<double> (mid) * mid;

            if ((mid >= 0) != (before >= 0))
                ++crossings;

            before = mid;
        }

        const auto frames = static_cast<double> (end - first);
        out.levelsDb[r] = toDb (power / frames);
        // Two crossings to a cycle. Below -70 dB the crossings are the noise of the file, not the sound
        out.brightHz[r] = out.levelsDb[r] > -70.0 ? 0.5 * static_cast<double> (crossings) * sound.sampleRate / frames : 0.0;
    }

    out.peakDb = highest > 0 ? std::max (floorDb, 20.0 * std::log10 (highest)) : floorDb;
    out.peakAtSeconds = static_cast<double> (highestAt) / sound.sampleRate;
    return out;
}

} // namespace gk
