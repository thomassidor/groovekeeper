// The effects that work above the song's sample rate: the saturation and the limiter.
#include "effects/effect.h"
#include "effects/oversampling.h"
#include "project_commands.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <string>
#include <vector>

using Catch::Approx;
using json = nlohmann::json;

namespace
{
    const double pi = 3.14159265358979323846;

    double db (double factor) { return 20.0 * std::log10 (std::max (factor, 1.0e-15)); }
    double amount (double decibels) { return std::pow (10.0, decibels / 20.0); }

    std::unique_ptr<gk::Effect> effect (const std::string& type, const json& set, double rate, int channels = 1)
    {
        const auto* table = gk::bundledEffect (type);
        REQUIRE (table != nullptr);
        json values = json::object();

        for (const auto& row : (*table)["parameters"])
            values[row["id"].get<std::string>()] = row["default"];

        for (const auto& [id, value] : set.items())
        {
            REQUIRE (values.contains (id));
            values[id] = value;
        }

        auto made = gk::makeEffect (type);
        REQUIRE (made != nullptr);
        made->set (gk::Parameters (*table, values));
        made->prepare (rate, channels);
        return made;
    }

    std::vector<float> tone (double levelDb, double hz, double seconds, double rate, double phase = 0)
    {
        std::vector<float> all (static_cast<std::size_t> (seconds * rate));

        for (std::size_t i = 0; i < all.size(); ++i)
            all[i] = static_cast<float> (amount (levelDb) * std::sin (2.0 * pi * hz * static_cast<double> (i) / rate + phase));

        return all;
    }

    std::vector<float> noise (std::size_t frames, unsigned seed, float peak)
    {
        std::vector<float> all (frames);
        std::uint32_t state = seed * 2654435761u + 12345u;

        for (auto& sample : all)
        {
            state = state * 1664525u + 1013904223u;
            sample = (static_cast<float> (state >> 8) / 8388608.0f - 1.0f) * peak;
        }

        return all;
    }

    void play (gk::Effect& e, std::vector<float>& mono, int block = 512)
    {
        for (std::size_t at = 0; at < mono.size(); at += static_cast<std::size_t> (block))
        {
            float* channel[] = { mono.data() + at };
            e.process (channel, 1, static_cast<int> (std::min<std::size_t> (static_cast<std::size_t> (block), mono.size() - at)));
        }
    }

    double peakOf (const std::vector<float>& samples, std::size_t from = 0)
    {
        double peak = 0;

        for (std::size_t i = from; i < samples.size(); ++i)
            peak = std::max (peak, static_cast<double> (std::abs (samples[i])));

        return peak;
    }

    // How loud the part of a sound at one frequency is, as the peak of that tone, over `count` samples from `from`
    double toneIn (const std::vector<float>& samples, double hz, double rate, std::size_t from, std::size_t count)
    {
        double sine = 0, cosine = 0;

        for (std::size_t i = 0; i < count; ++i)
        {
            const auto turn = 2.0 * pi * hz * static_cast<double> (i) / rate;
            sine += samples[from + i] * std::sin (turn);
            cosine += samples[from + i] * std::cos (turn);
        }

        return 2.0 * std::sqrt (sine * sine + cosine * cosine) / static_cast<double> (count);
    }

    // Everything below 20 kHz in a bent tone that is neither the tone nor one of its overtones, added up, against
    // the tone. The tone has a whole number of waves in a second, so each of them falls on a frequency of its own.
    double foldedBackDb (const std::vector<float>& heard, double hz, double rate)
    {
        const auto second = static_cast<std::size_t> (rate);
        std::vector<bool> overtone (second, false), seen (second, false);

        for (int k = 1; k * hz < rate / 2; k += 2)
            overtone[static_cast<std::size_t> (k * hz)] = true;

        double sum = 0;

        // The overtones the curve makes are the odd ones. Those above half the rate land here:
        for (int k = 1; k < 2000; k += 2)
        {
            auto lands = std::fmod (k * hz, rate);

            if (lands > rate / 2)
                lands = rate - lands;

            const auto at = static_cast<std::size_t> (std::llround (lands));

            if (at == 0 || at >= 20000 || overtone[at] || seen[at])
                continue;

            seen[at] = true;
            const auto level = toneIn (heard, static_cast<double> (at), rate, second, second);
            sum += level * level;
        }

        const auto fundamental = toneIn (heard, hz, rate, second, second);
        return 10.0 * std::log10 (std::max (sum, 1.0e-30) / (fundamental * fundamental));
    }
}

//==============================================================================
// The saturation

TEST_CASE ("quiet sound passes the saturation as it is, 76 samples late")
{
    for (const double rate : { 44100.0, 48000.0, 96000.0 })
    {
        auto made = effect ("saturation", { { "driveDb", 0 } }, rate);
        REQUIRE (made->latencyFrames() == 76);
        REQUIRE (gk::Oversampler::latencyFrames() == 76);
        const auto second = static_cast<std::size_t> (rate);

        // 60 dB under full scale the curve is a straight line
        for (const double hz : { 20.0, 100.0, 1000.0, 5000.0, 10000.0, 15000.0, 18000.0, 20000.0 })
        {
            made->reset();
            auto heard = tone (-60, hz, 2.0, rate);
            play (*made, heard);
            INFO (hz << " Hz at " << rate << " Hz");
            CHECK (db (toneIn (heard, hz, rate, second, second)) == Approx (-60).margin (0.02));
        }

        // And sample by sample it is what went in, that much later
        made->reset();
        const auto source = tone (-60, 1000, 0.5, rate);
        auto heard = source;
        play (*made, heard);
        double worst = 0;

        for (std::size_t i = 2000; i < heard.size(); ++i)
            worst = std::max (worst, std::abs (static_cast<double> (heard[i]) - source[i - 76]));

        CHECK (worst < 1.0e-7);
    }
}

TEST_CASE ("the saturation's curve: a straight line for quiet sound, and never far over full scale")
{
    const double rate = 48000;

    // A low tone shows the curve itself: its top comes out at the hyperbolic tangent of what went in
    for (const double drive : { 0.0, 6.0, 12.0, 24.0 })
        for (double level = -36; level <= 0; level += 6)
        {
            auto made = effect ("saturation", { { "driveDb", drive } }, rate);
            auto heard = tone (level, 100, 1.0, rate);
            play (*made, heard);
            INFO ("drive " << drive << " dB, a tone at " << level << " dB");
            CHECK (db (peakOf (heard, heard.size() / 2)) == Approx (db (std::tanh (amount (level + drive)))).margin (0.05));
        }

    // With much drive a wave is nearly square, and a square wave that holds only what the sample rate can carry
    // goes over its own top: by 2.1 dB at the most, for a tone so high that only the tone itself is left of it
    double highest = 0, atTheStart = 0;

    for (const double hz : { 100.0, 997.0, 4999.0, 9973.0, 15000.0 })
        for (const double drive : { 12.0, 36.0 })
        {
            auto made = effect ("saturation", { { "driveDb", drive } }, rate);
            auto heard = tone (0, hz, 1.0, rate);
            play (*made, heard);
            highest = std::max (highest, peakOf (heard, heard.size() / 2));
            atTheStart = std::max (atTheStart, peakOf (heard));
        }

    CHECK (db (highest) < 2.3);
    CHECK (db (highest) > 1.5);

    // Where a tone sets in out of nothing, and in noise driven as hard as it goes, which jumps between the two ends
    // with no pattern, single peaks go further over: it is no limiter
    CHECK (db (atTheStart) < 5.0);
    auto made = effect ("saturation", { { "driveDb", 36 } }, rate);
    auto loud = noise (48000, 71, 1.0f);
    play (*made, loud);
    CHECK (db (peakOf (loud)) < 6.0);
}

TEST_CASE ("the saturation adds odd overtones and no even ones")
{
    const double rate = 48000;
    auto made = effect ("saturation", { { "driveDb", 12 } }, rate);
    auto heard = tone (-12, 1000, 2.0, rate);
    play (*made, heard);
    const auto second = static_cast<std::size_t> (rate);
    const auto first = toneIn (heard, 1000, rate, second, second);

    // What the hyperbolic tangent makes of a tone that peaks at 1: worked out here from the curve itself
    const auto expected = [] (int k)
    {
        double sum = 0;
        const int steps = 100000;

        for (int i = 0; i < steps; ++i)
        {
            const auto turn = 2.0 * pi * (i + 0.5) / steps;
            sum += std::tanh (std::sin (turn)) * std::sin (k * turn);
        }

        return std::abs (2.0 * sum / steps);
    };

    CHECK (db (first) == Approx (db (expected (1))).margin (0.01));
    CHECK (db (toneIn (heard, 3000, rate, second, second)) == Approx (db (expected (3))).margin (0.05));
    CHECK (db (toneIn (heard, 5000, rate, second, second)) == Approx (db (expected (5))).margin (0.05));
    CHECK (db (toneIn (heard, 2000, rate, second, second) / first) < -120);
    CHECK (db (toneIn (heard, 4000, rate, second, second) / first) < -120);
}

TEST_CASE ("what the saturation folds back below 20 kHz stays under a stated level")
{
    // "Push" is how far the drive puts the tone's top over full scale
    struct Case { double pushDb, underDb; };

    for (const double rate : { 44100.0, 48000.0 })
        for (const double hz : { 997.0, 4999.0, 9973.0 })
            for (const auto& one : { Case { 0, -120 }, Case { 12, -80 }, Case { 24, -45 }, Case { 36, -40 } })
            {
                auto made = effect ("saturation", { { "driveDb", one.pushDb } }, rate);
                auto heard = tone (0, hz, 2.0, rate);
                play (*made, heard);
                INFO ("a full-scale tone at " << hz << " Hz, " << one.pushDb << " dB of drive, at " << rate << " Hz");
                CHECK (foldedBackDb (heard, hz, rate) < one.underDb);
            }

    // What is typical in a mix is far from those ends: a tone 12 dB under full scale with the drive at its default
    auto made = effect ("saturation", json::object(), 44100);
    auto heard = tone (-12, 4999, 2.0, 44100);
    play (*made, heard);
    CHECK (foldedBackDb (heard, 4999, 44100) < -140);
}

TEST_CASE ("the saturation's output gain and mix")
{
    const double rate = 48000;
    const auto source = noise (9600, 72, 0.5f);

    SECTION ("at a mix of 0 what comes out is what went in, 76 samples late, to the last bit")
    {
        auto made = effect ("saturation", { { "mixPercent", 0 }, { "driveDb", 36 }, { "outputGainDb", 12 } }, rate);
        auto heard = source;
        play (*made, heard);

        for (std::size_t i = 0; i < 76; ++i)
            REQUIRE (heard[i] == 0.0f);

        bool same = true;

        for (std::size_t i = 76; i < heard.size(); ++i)
            same = same && heard[i] == source[i - 76];

        CHECK (same);
    }

    SECTION ("the output gain is on what was bent, and the mix adds the untouched sound in time with it")
    {
        auto plain = effect ("saturation", { { "driveDb", 12 } }, rate);
        auto mixed = effect ("saturation", { { "driveDb", 12 }, { "outputGainDb", -6 }, { "mixPercent", 25 } }, rate);
        const auto in = tone (-6, 440, 0.5, rate);
        auto bent = in, both = in;
        play (*plain, bent);
        play (*mixed, both);
        double worst = 0;

        for (std::size_t i = 76; i < in.size(); ++i)
            worst = std::max (worst, std::abs (both[i] - (0.25 * amount (-6) * bent[i] + 0.75 * in[i - 76])));

        CHECK (worst < 1.0e-6);
    }
}

//==============================================================================
// The limiter

namespace
{
    // How high a sound is between its samples too: read off at 16 places for each sample, with a long windowed
    // sinc of its own. This shares nothing with the limiter's way of looking.
    double truePeak (const std::vector<float>& samples, std::size_t from = 0)
    {
        const int reach = 48, places = 16;
        static const auto table = []
        {
            std::vector<double> weights (static_cast<std::size_t> (places * (2 * reach + 1)));
            const auto bessel = [] (double x)
            {
                double sum = 1, term = 1;

                for (int k = 1; k < 60; ++k)
                {
                    term *= (x / (2.0 * k)) * (x / (2.0 * k));
                    sum += term;
                }

                return sum;
            };
            const double beta = 10.0;

            for (int place = 0; place < places; ++place)
                for (int k = -reach; k <= reach; ++k)
                {
                    const auto t = k + static_cast<double> (place) / places;   // how far the sample is from the place read
                    const auto part = t / (reach + 1.0);
                    const auto window = std::abs (part) < 1.0 ? bessel (beta * std::sqrt (1.0 - part * part)) / bessel (beta) : 0.0;
                    const auto sinc = std::abs (t) < 1.0e-12 ? 1.0 : std::sin (pi * t) / (pi * t);
                    weights[static_cast<std::size_t> (place * (2 * reach + 1) + k + reach)] = sinc * window;
                }

            return weights;
        }();

        double peak = 0;
        const auto count = static_cast<long long> (samples.size());

        // Not the last samples: a sound that stops dead is not what is asked about, and its end would read as a peak
        for (long long n = static_cast<long long> (from); n < count - 2 * reach; ++n)
            for (int place = 0; place < places; ++place)
            {
                double sum = 0;
                const auto* weights = table.data() + place * (2 * reach + 1);

                // The place read lies place/16 of a sample before sample n: sample n − k is k + place/16 … no,
                // sample n + k lies k + place/16 after it
                for (int k = -reach; k <= reach; ++k)
                {
                    const auto index = n + k;

                    if (index >= 0 && index < count)
                        sum += samples[static_cast<std::size_t> (index)] * weights[k + reach];
                }

                peak = std::max (peak, std::abs (sum));
            }

        return peak;
    }
}

TEST_CASE ("the true-peak measure of these tests reads what is known")
{
    // A tone at a quarter of the rate, sampled beside its tops: the samples say -3 dB, the sound is at 0
    for (const double rate : { 44100.0, 48000.0 })
    {
        const auto quarter = tone (0, rate / 4, 0.1, rate, pi / 4);
        CHECK (db (peakOf (quarter)) == Approx (-3.0103).margin (0.001));
        CHECK (db (truePeak (quarter, 200)) == Approx (0).margin (0.001));
        const auto eighth = tone (-6, rate / 8, 0.1, rate, pi / 8);
        CHECK (db (truePeak (eighth, 200)) == Approx (-6).margin (0.001));
    }
}

TEST_CASE ("sound under the ceiling passes the limiter as it is, late by what it says")
{
    struct Case { double rate; int late; };

    // 5 ms of looking ahead, and 37 samples for the look at four times the rate
    for (const auto& one : { Case { 44100, 258 }, Case { 48000, 277 }, Case { 96000, 517 } })
    {
        auto made = effect ("limiter", json::object(), one.rate, 2);
        REQUIRE (made->latencyFrames() == one.late);
        const auto late = static_cast<std::size_t> (one.late);

        const auto source = noise (20000, 81, 0.3f);
        auto left = source, right = source;

        for (auto& sample : right)
            sample = -0.5f * sample;

        float* both[] = { left.data(), right.data() };
        made->process (both, 2, static_cast<int> (left.size()));
        bool same = true;

        for (std::size_t i = 0; i < left.size(); ++i)
            same = same && left[i] == (i < late ? 0.0f : source[i - late]) && right[i] == (i < late ? 0.0f : -0.5f * source[i - late]);

        CHECK (same);
    }

    SECTION ("the gain comes before it")
    {
        auto made = effect ("limiter", { { "gainDb", 6 } }, 48000);
        const auto source = noise (4000, 82, 0.1f);
        auto heard = source;
        play (*made, heard);
        double worst = 0;

        for (std::size_t i = 277; i < heard.size(); ++i)
            worst = std::max (worst, std::abs (heard[i] - amount (6) * source[i - 277]));

        CHECK (worst < 1.0e-7);
    }
}

TEST_CASE ("the limiter holds the true peak at its ceiling")
{
    for (const double rate : { 44100.0, 48000.0, 96000.0 })
    {
        struct Signal { std::string name; std::vector<float> samples; double gainDb; double overDb; bool settles; };
        std::vector<Signal> signals;
        const auto half = static_cast<std::size_t> (rate / 2);

        // The tones a true-peak meter is checked with: their samples lie beside their tops
        signals.push_back ({ "a quarter of the rate, sampled at 45 degrees", tone (0, rate / 4, 0.5, rate, pi / 4), 0, 0.01, true });
        signals.push_back ({ "the same, 12 dB up", tone (0, rate / 4, 0.5, rate, pi / 4), 12, 0.01, true });
        signals.push_back ({ "a sixth of the rate at 60 degrees", tone (0, rate / 6, 0.5, rate, pi / 3), 0, 0.01, true });
        signals.push_back ({ "an eighth of the rate at 67.5 degrees", tone (0, rate / 8, 0.5, rate, 3 * pi / 8), 0, 0.01, true });

        // Tones that set in out of nothing
        for (const double hz : { 50.0, 997.0, 5000.0, 15000.0 })
            signals.push_back ({ "a tone at " + std::to_string (static_cast<int> (hz)) + " Hz, 6 dB over", tone (0, hz, 0.5, rate, 0.3), 6, 0.01, true });

        // Noise with nothing above 20 kHz, 12 dB over
        for (const unsigned seed : { 5u, 6u })
        {
            const auto raw = noise (half, seed, 1.0f);
            const int length = 1023, middle = length / 2;
            std::vector<double> taps (static_cast<std::size_t> (length));
            const auto turn = 20000.0 / rate;

            for (int k = 0; k < length; ++k)
            {
                const auto t = static_cast<double> (k - middle);
                const auto window = 0.42 + 0.5 * std::cos (pi * t / (middle + 1.0)) + 0.08 * std::cos (2.0 * pi * t / (middle + 1.0));
                taps[static_cast<std::size_t> (k)] = (k == middle ? 2.0 * turn : std::sin (2.0 * pi * turn * t) / (pi * t)) * window;
            }

            std::vector<float> low (raw.size(), 0.0f);

            for (std::size_t i = static_cast<std::size_t> (length); i < raw.size(); ++i)
            {
                double sum = 0;

                for (int k = 0; k < length; ++k)
                    sum += raw[i - static_cast<std::size_t> (k)] * taps[static_cast<std::size_t> (k)];

                low[i] = static_cast<float> (sum);
            }

            const auto top = peakOf (low);

            for (auto& sample : low)
                sample = static_cast<float> (sample / top);

            signals.push_back ({ "noise up to 20 kHz, 12 dB over", low, 12, 0.05, false });
        }

        // Edges, clicks, a burst out of near silence, a sweep
        {
            std::vector<float> square (half), clicks (half, 0.0f), sweep (half);
            double turn = 0;

            for (std::size_t i = 0; i < half; ++i)
            {
                square[i] = std::sin (2.0 * pi * 1000.0 * static_cast<double> (i) / rate) >= 0 ? 1.0f : -1.0f;
                turn += 2.0 * pi * 20.0 * std::pow (1000.0, static_cast<double> (i) / static_cast<double> (half)) / rate;
                sweep[i] = static_cast<float> (std::sin (turn));
            }

            for (std::size_t i = 1000; i + 3 < half; i += 1777)
            {
                clicks[i] = 1.0f;
                clicks[i + 1] = -1.0f;
                clicks[i + 3] = 1.0f;
            }

            auto burst = tone (-40, 440, 0.5, rate);
            const auto loud = tone (0, 1000, 0.1, rate);

            for (std::size_t i = 0; i < loud.size(); ++i)
                burst[static_cast<std::size_t> (rate * 0.2) + i] += loud[i];

            signals.push_back ({ "a square wave", square, 0, 0.1, false });
            signals.push_back ({ "clicks, 6 dB over", clicks, 6, 0.01, false });
            signals.push_back ({ "a burst, 12 dB over", burst, 12, 0.01, false });
            signals.push_back ({ "a sweep from 20 Hz to 20 kHz, 6 dB over", sweep, 6, 0.01, true });
        }

        // What the limiter can't see all of: sound right under half the sample rate. The filter that takes it to
        // four times the rate lets go there, as that of any true-peak meter does. Stated, not hidden: up to 0.35 dB.
        signals.push_back ({ "white noise up to half the rate", noise (half, 5, 1.0f), 0, 0.35, false });
        signals.push_back ({ "white noise, 24 dB over", noise (half, 7, 1.0f), 24, 0.35, false });

        if (rate < 50000)
            signals.push_back ({ "a tone at 21 kHz setting in, 6 dB over", tone (0, 21000, 0.5, rate, 0.3), 6, 0.35, false });

        for (const double ceiling : { -1.0, -6.0 })
            for (auto& signal : signals)
            {
                auto made = effect ("limiter", { { "gainDb", signal.gainDb }, { "ceilingDb", ceiling } }, rate);
                auto heard = signal.samples;
                play (*made, heard);
                INFO (signal.name << " at " << rate << " Hz, ceiling " << ceiling << " dB");
                CHECK (db (truePeak (heard)) < ceiling + signal.overDb);
                // And never over at the samples themselves
                CHECK (db (peakOf (heard)) < ceiling + 1.0e-6);

                // No more is taken than is needed: a steady tone ends up at the ceiling
                if (signal.settles)
                    CHECK (db (truePeak (heard, heard.size() / 2)) > ceiling - 0.01);
            }
    }
}

TEST_CASE ("the limiter turns down before a peak comes, on a slope, and lets go with its release")
{
    const double rate = 48000;
    const int window = 240, late = 277;   // 5 ms; and how late the sound comes out
    const std::size_t click = 10000;

    // A steady level, so that the gain can be read off sample by sample, and one sample 12 dB over full scale
    std::vector<float> source (120000, 0.1f);
    source[click] = 4.0f;

    for (const double release : { 50.0, 200.0 })
    {
        auto made = effect ("limiter", { { "ceilingDb", -1 }, { "releaseMs", release } }, rate);
        auto heard = source;
        play (*made, heard, 333);
        const auto gainAt = [&] (std::size_t at) { return static_cast<double> (heard[at]) / source[at - late]; };
        const auto out = click + late;
        const auto wanted = amount (-1) / 4.0;

        // Nothing until 5 ms before the click. (One sample more: between the click and the sample before it the
        // sound is nearly as high as at the click, so that sample is turned down too.)
        bool untouched = true;

        for (std::size_t at = late; at < out - window; ++at)
            untouched = untouched && heard[at] == 0.1f;

        CHECK (untouched);
        CHECK (gainAt (out - window) < 1.0);

        // Then down, never by more in one sample than a 240th of the way, to be there when the click is
        double largestStep = 0, smallestStep = 1;

        for (std::size_t at = out - window; at <= out; ++at)
        {
            const auto step = gainAt (at - 1) - gainAt (at);
            largestStep = std::max (largestStep, step);
            smallestStep = std::min (smallestStep, step);
        }

        CHECK (gainAt (out) <= wanted * (1.0 + 1.0e-6));
        CHECK (gainAt (out) > wanted * 0.98);   // the top of the click is read a little higher than it is, never lower
        CHECK (largestStep == Approx ((1.0 - gainAt (out)) / window).epsilon (0.01));
        CHECK (smallestStep > 0.0);
        CHECK (gainAt (out - window / 2) == Approx ((1.0 + gainAt (out)) / 2.0).epsilon (0.01));
        CHECK (db (peakOf (heard)) < -1.0 + 1.0e-6);

        // And up again from the sample after: what is left of the turning down after one release time is 1/e
        // of it, read half a window later because the slope is a mean over the window
        bool rising = true;

        for (std::size_t at = out + 1; at < heard.size(); ++at)
            rising = rising && gainAt (at) >= gainAt (at - 1) - 1.0e-7;

        CHECK (rising);
        const auto after = out + static_cast<std::size_t> (release / 1000.0 * rate) + window / 2;
        CHECK ((1.0 - gainAt (after)) / (1.0 - gainAt (out)) == Approx (std::exp (-1.0)).epsilon (0.02));
        CHECK (gainAt (out + static_cast<std::size_t> (10.0 * release / 1000.0 * rate)) > 0.9999);
    }
}

TEST_CASE ("the limiter turns left and right down together")
{
    const double rate = 48000;
    auto made = effect ("limiter", { { "gainDb", 12 } }, rate, 2);
    const auto loud = tone (0, 997, 0.5, rate);
    auto left = loud;
    std::vector<float> right (left.size(), 0.01f);
    float* both[] = { left.data(), right.data() };
    made->process (both, 2, static_cast<int> (left.size()));

    // The right side is far under the ceiling, and still gets the gain of the left
    double worst = 0, lowest = 1;

    for (std::size_t i = 277; i < left.size(); ++i)
    {
        const auto gain = right[i] / (0.01 * amount (12));
        lowest = std::min (lowest, gain);
        worst = std::max (worst, std::abs (left[i] - gain * amount (12) * loud[i - 277]));
    }

    CHECK (worst < 1.0e-5);
    CHECK (db (lowest) == Approx (-13).margin (0.05));
}
