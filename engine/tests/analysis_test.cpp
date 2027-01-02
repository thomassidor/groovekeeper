// The measurements beyond levels (analysis.h), each on a sound that is made here and whose answer is known.
#include "analysis.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <string>
#include <tuple>
#include <vector>

using Catch::Approx;

namespace
{
    const double pi = 3.14159265358979323846;

    // A stereo sound, made from what each side is at a time in seconds
    struct Made
    {
        std::vector<float> samples;
        double rate = 48000.0;

        gk::Sound sound() const { return { samples.data(), static_cast<long long> (samples.size()) / 2, 2, rate }; }
    };

    Made make (double seconds, const std::function<double (double)>& left, const std::function<double (double)>& right, double rate = 48000.0)
    {
        Made made;
        made.rate = rate;

        for (long long n = 0; n < std::llround (seconds * rate); ++n)
        {
            const auto t = static_cast<double> (n) / rate;
            made.samples.push_back (static_cast<float> (left (t)));
            made.samples.push_back (static_cast<float> (right (t)));
        }

        return made;
    }

    Made both (double seconds, const std::function<double (double)>& f, double rate = 48000.0)
    {
        return make (seconds, f, f, rate);
    }

    std::function<double (double)> tone (double hz, double level = 1.0, double degrees = 0.0)
    {
        return [=] (double t) { return level * std::sin (2.0 * pi * hz * t + degrees * pi / 180.0); };
    }

    // The same noise every time
    struct Noise
    {
        std::uint32_t state = 12345;

        double next()
        {
            state = state * 1664525u + 1013904223u;
            return static_cast<double> (state >> 8) / 8388608.0 - 1.0;
        }
    };

    std::size_t band (double hz)
    {
        const auto& centres = gk::bandCentres();
        return static_cast<std::size_t> (std::find (centres.begin(), centres.end(), hz) - centres.begin());
    }

    bool has (const gk::Problems& problems, const std::string& kind)
    {
        return std::any_of (problems.found.begin(), problems.found.end(), [&] (const gk::Problem& one) { return one.kind == kind; });
    }

    // Short clicks at a tempo: each a burst of a few milliseconds that dies away
    Made clicks (double bpm, double first, double seconds, double rate = 48000.0)
    {
        const auto beat = 60.0 / bpm;
        return both (seconds, [=] (double t)
        {
            if (t < first)
                return 0.0;

            const auto since = std::fmod (t - first, beat);
            return since < 0.03 ? 0.8 * std::exp (-since * 200.0) * std::sin (2.0 * pi * 1800.0 * since) : 0.0;
        }, rate);
    }

    // Three notes at once, each with two overtones, in turns of a second
    Made chords (const std::vector<std::vector<int>>& turns, double seconds, double rate = 48000.0)
    {
        return both (seconds, [=] (double t)
        {
            const auto& notes = turns[static_cast<std::size_t> (t) % turns.size()];
            double sum = 0;

            for (const auto note : notes)
            {
                const auto hz = 440.0 * std::pow (2.0, (note - 69) / 12.0);
                sum += 0.1 * (std::sin (2.0 * pi * hz * t) + 0.5 * std::sin (2.0 * pi * 2.0 * hz * t) + 0.25 * std::sin (2.0 * pi * 3.0 * hz * t));
            }

            return sum;
        }, rate);
    }
}

TEST_CASE ("the bands: 30 of them, a third of an octave each")
{
    const auto& centres = gk::bandCentres();
    REQUIRE (centres.size() == 30);
    CHECK (centres.front() == 25.0);
    CHECK (centres.back() == 20000.0);
    CHECK (centres[band (1000.0)] == 1000.0);
}

TEST_CASE ("the level in each band, over time")
{
    SECTION ("a full-scale sine on both sides reads 3 dB in its band and next to nothing elsewhere")
    {
        const auto bands = gk::bandsOverTime (both (3.0, tone (1000.0)).sound());
        REQUIRE (bands.rows.size() == 6);
        const auto spectrum = gk::spectrumOf (bands);
        REQUIRE (spectrum.size() == 30);
        CHECK (spectrum[band (1000.0)] == Approx (3.01).margin (0.3));

        for (std::size_t b = 0; b < spectrum.size(); ++b)
            if (b + 1 < band (1000.0) || b > band (1000.0) + 1)
                CHECK (spectrum[b] < -60.0);
    }

    SECTION ("a level is a level: 20 dB down reads 20 dB less, at any rate and in a low band too")
    {
        for (const double rate : { 44100.0, 48000.0, 96000.0 })
        {
            CAPTURE (rate);
            CHECK (gk::spectrumOf (gk::bandsOverTime (both (3.0, tone (1000.0, 0.1), rate).sound()))[band (1000.0)] == Approx (-16.99).margin (0.3));
            CHECK (gk::spectrumOf (gk::bandsOverTime (both (3.0, tone (50.0, 0.1), rate).sound()))[band (50.0)] == Approx (-16.99).margin (0.5));
        }

        // One side alone is half the power of both
        CHECK (gk::spectrumOf (gk::bandsOverTime (make (3.0, tone (1000.0), [] (double) { return 0.0; }).sound()))[band (1000.0)] == Approx (0.0).margin (0.3));
    }

    SECTION ("the bands lie side by side: a tone between two centres is in the two of them, at its level")
    {
        // Each of these lies where edges worked out from the centres alone left a hole between two bands. Right at
        // an edge a tone is shared by the bands on either side, and the two together hold all of it.
        for (const auto& [hz, lower, upper] : { std::tuple { 7100.0, 6300.0, 8000.0 }, std::tuple { 1414.0, 1250.0, 1600.0 },
                                               std::tuple { 3550.0, 3150.0, 4000.0 }, std::tuple { 14100.0, 12500.0, 16000.0 } })
        {
            CAPTURE (hz);
            const auto spectrum = gk::spectrumOf (gk::bandsOverTime (both (3.0, tone (hz)).sound()));
            const auto together = 10.0 * std::log10 (std::pow (10.0, spectrum[band (lower)] / 10.0) + std::pow (10.0, spectrum[band (upper)] / 10.0));
            CHECK (together == Approx (3.01).margin (0.3));
        }

        // Nothing is counted twice either: the bands of a noise sum up to the noise's own level. (0 dB is a
        // full-scale sine on one side, which is twice the mean square of one side.)
        Noise noise;
        const auto hiss = both (4.0, [&] (double) { return 0.25 * noise.next(); });
        double squares = 0, inBands = 0;

        for (const auto sample : hiss.samples)
            squares += static_cast<double> (sample) * static_cast<double> (sample);

        for (const auto level : gk::spectrumOf (gk::bandsOverTime (hiss.sound())))
            inBands += std::pow (10.0, level / 10.0);

        // White noise up to 24 kHz has a little outside the bands, below 22 Hz and above 22.4 kHz: about 0.3 dB
        const auto whole = 10.0 * std::log10 (2.0 * squares / (static_cast<double> (hiss.samples.size()) / 2.0));
        CHECK (10.0 * std::log10 (inBands) == Approx (whole - 0.3).margin (0.4));
    }

    SECTION ("each stretch of time has its own row")
    {
        const auto bands = gk::bandsOverTime (both (4.0, [] (double t) { return t < 2.0 ? std::sin (2.0 * pi * 1000.0 * t) : std::sin (2.0 * pi * 100.0 * t); }).sound(), 0.5);
        REQUIRE (bands.rows.size() == 8);
        CHECK (bands.secondsEach == 0.5);
        CHECK (bands.rows[1][band (1000.0)] > 0.0);
        CHECK (bands.rows[1][band (100.0)] < -60.0);
        CHECK (bands.rows[6][band (100.0)] > 0.0);
        CHECK (bands.rows[6][band (1000.0)] < -60.0);
        // The spectrum of a stretch is the mean of its rows
        CHECK (gk::spectrumOf (bands, 0, 3)[band (100.0)] < -60.0);
        CHECK (gk::spectrumOf (bands, 5, 3)[band (100.0)] == Approx (3.01).margin (0.3));
        CHECK (gk::spectrumOf (bands)[band (100.0)] == Approx (0.0).margin (0.6));
        CHECK (gk::spectrumOf (bands, 99)[band (100.0)] == -120.0);
    }

    SECTION ("silence, a sound shorter than one piece, and what is no sound")
    {
        const auto silent = gk::bandsOverTime (both (1.0, [] (double) { return 0.0; }).sound());
        CHECK (gk::spectrumOf (silent)[band (1000.0)] == -120.0);
        // A tenth of a second of tone is read at its level, not thinned by the silence it does not have
        CHECK (gk::spectrumOf (gk::bandsOverTime (both (0.1, tone (1000.0)).sound()))[band (1000.0)] == Approx (3.01).margin (1.0));
        CHECK (gk::bandsOverTime ({ nullptr, 100, 2, 48000.0 }).rows.empty());
        const float one[3] = { 0.1f, 0.1f, 0.1f };
        CHECK (gk::bandsOverTime ({ one, 1, 3, 48000.0 }).rows.empty());
    }
}

TEST_CASE ("how a stereo sound is spread")
{
    SECTION ("the same on both sides: nothing is lost in mono, and nothing is wide")
    {
        const auto stereo = gk::stereoOf (both (2.0, tone (1000.0, 0.5)).sound());
        CHECK (*stereo.correlation == Approx (1.0).margin (1.0e-6));
        CHECK (*stereo.monoLossDb == Approx (0.0).margin (0.01));
        CHECK (*stereo.balanceDb == Approx (0.0).margin (0.01));
        CHECK (stereo.widthByBand[band (1000.0)] == Approx (0.0).margin (1.0e-6));
        CHECK (stereo.monoLossByBand[band (1000.0)] == Approx (0.0).margin (0.01));
    }

    SECTION ("opposites: everything is lost in mono")
    {
        const auto stereo = gk::stereoOf (make (2.0, tone (1000.0, 0.5), tone (1000.0, -0.5)).sound());
        CHECK (*stereo.correlation == Approx (-1.0).margin (1.0e-6));
        CHECK (*stereo.monoLossDb < -100.0);
        CHECK (stereo.widthByBand[band (1000.0)] == Approx (1.0).margin (1.0e-6));
        CHECK (stereo.monoLossByBand[band (1000.0)] < -100.0);
    }

    SECTION ("a quarter of a cycle apart: nothing in common, and 3 dB are lost")
    {
        const auto stereo = gk::stereoOf (make (2.0, tone (1000.0, 0.5), tone (1000.0, 0.5, 90.0)).sound());
        CHECK (*stereo.correlation == Approx (0.0).margin (0.01));
        CHECK (*stereo.monoLossDb == Approx (-3.01).margin (0.05));
        CHECK (stereo.widthByBand[band (1000.0)] == Approx (0.5).margin (0.01));
        CHECK (stereo.monoLossByBand[band (1000.0)] == Approx (-3.01).margin (0.1));
    }

    SECTION ("band by band: a bass in the middle and a top that is opposite")
    {
        const auto stereo = gk::stereoOf (make (2.0, [] (double t) { return 0.4 * std::sin (2.0 * pi * 100.0 * t) + 0.2 * std::sin (2.0 * pi * 5000.0 * t); },
                                                [] (double t) { return 0.4 * std::sin (2.0 * pi * 100.0 * t) - 0.2 * std::sin (2.0 * pi * 5000.0 * t); }).sound());
        CHECK (stereo.widthByBand[band (100.0)] == Approx (0.0).margin (1.0e-4));
        CHECK (stereo.widthByBand[band (5000.0)] == Approx (1.0).margin (1.0e-4));
        CHECK (stereo.monoLossByBand[band (100.0)] == Approx (0.0).margin (0.01));
        CHECK (stereo.monoLossByBand[band (5000.0)] < -60.0);
        // A band with nothing in it has nothing to lose
        CHECK (stereo.monoLossByBand[band (1000.0)] == 0.0);
        CHECK (*stereo.correlation == Approx (0.6).margin (0.01));
    }

    SECTION ("louder on the left, one side silent, and one channel")
    {
        CHECK (*gk::stereoOf (make (1.0, tone (1000.0, 0.5), tone (1000.0, 0.25)).sound()).balanceDb == Approx (6.02).margin (0.01));
        const auto oneSide = gk::stereoOf (make (1.0, tone (1000.0, 0.5), [] (double) { return 0.0; }).sound());
        CHECK_FALSE (oneSide.correlation.has_value());
        CHECK_FALSE (oneSide.balanceDb.has_value());
        CHECK (*oneSide.monoLossDb == Approx (-3.01).margin (0.01));

        std::vector<float> mono (48000, 0.25f);
        const auto single = gk::stereoOf ({ mono.data(), 48000, 1, 48000.0 });
        CHECK_FALSE (single.correlation.has_value());
        CHECK_FALSE (single.monoLossDb.has_value());
        CHECK (single.widthByBand.size() == 30);
    }
}

TEST_CASE ("what is wrong with a recording")
{
    SECTION ("a clean tone: nothing")
    {
        const auto problems = gk::problemsOf (both (6.0, tone (440.0, 0.25)).sound());
        CHECK (problems.found.empty());
        // All of it is the tone, so its quietest tenth is the tone too
        CHECK (*problems.noiseFloorDb == Approx (-15.05).margin (0.1));
    }

    SECTION ("clipping and an offset")
    {
        const auto clipped = gk::problemsOf (both (2.0, [] (double t) { return std::max (-1.0, std::min (1.0, 3.0 * std::sin (2.0 * pi * 200.0 * t))); }).sound());
        REQUIRE (has (clipped, "clipping"));
        CHECK (clipped.found[0].amount > 10000.0);
        CHECK (clipped.found[0].unit == "samples");

        const auto off = gk::problemsOf (both (2.0, [] (double t) { return 0.05 + 0.2 * std::sin (2.0 * pi * 200.0 * t); }).sound());
        REQUIRE (has (off, "dc-offset"));
        CHECK (off.found[0].amount == Approx (-26.02).margin (0.1));
        CHECK (off.found[0].words == "The wave is off centre by -26.0 dB of full scale: a DC offset.");
        CHECK_FALSE (has (off, "clipping"));
    }

    SECTION ("hum under a note; a low note of a bass is no hum")
    {
        const auto hum = gk::problemsOf (both (10.0, [] (double t)
        {
            return 0.2 * std::sin (2.0 * pi * 440.0 * t) + 0.003 * (std::sin (2.0 * pi * 50.0 * t) + std::sin (2.0 * pi * 100.0 * t) + 0.5 * std::sin (2.0 * pi * 150.0 * t));
        }).sound());
        REQUIRE (has (hum, "hum"));
        CHECK (hum.found[0].words.find ("50 Hz") != std::string::npos);
        CHECK (hum.found[0].amount == Approx (-50.5).margin (1.0));

        const auto american = gk::problemsOf (both (10.0, [] (double t) { return 0.003 * (std::sin (2.0 * pi * 60.0 * t) + std::sin (2.0 * pi * 120.0 * t)); }).sound());
        REQUIRE (has (american, "hum"));
        CHECK (american.found[0].words.find ("60 Hz") != std::string::npos);

        // G1 and its overtones: 49, 98 and 147 Hz
        const auto bass = gk::problemsOf (both (10.0, [] (double t) { return 0.3 * std::sin (2.0 * pi * 49.0 * t) + 0.15 * std::sin (2.0 * pi * 98.0 * t) + 0.1 * std::sin (2.0 * pi * 147.0 * t); }).sound());
        CHECK_FALSE (has (bass, "hum"));
        // And B1, beside 60 Hz
        const auto b1 = gk::problemsOf (both (10.0, [] (double t) { return 0.3 * std::sin (2.0 * pi * 61.74 * t) + 0.15 * std::sin (2.0 * pi * 123.47 * t); }).sound());
        CHECK_FALSE (has (b1, "hum"));
    }

    SECTION ("silence in the middle is said with its place; a sound that is all silence is said as that")
    {
        const auto gap = gk::problemsOf (both (6.0, [] (double t) { return t >= 2.0 && t < 4.0 ? 0.0 : 0.2 * std::sin (2.0 * pi * 300.0 * t); }).sound());
        REQUIRE (gap.found.size() == 1);
        CHECK (gap.found[0].kind == "silence");
        CHECK (gap.found[0].fromSeconds == Approx (2.0).margin (0.06));
        CHECK (gap.found[0].toSeconds == Approx (4.0).margin (0.06));
        CHECK (gap.found[0].amount == Approx (2.0).margin (0.11));
        CHECK (gap.found[0].words == "Silent from 2.0 s to 4.0 s.");

        // Half a second is a breath, not a hole
        CHECK (gk::problemsOf (both (4.0, [] (double t) { return t >= 2.0 && t < 2.5 ? 0.0 : 0.2 * std::sin (2.0 * pi * 300.0 * t); }).sound()).found.empty());

        const auto nothing = gk::problemsOf (both (3.0, [] (double) { return 0.0; }).sound());
        REQUIRE (nothing.found.size() == 1);
        CHECK (nothing.found[0].kind == "silent");
        CHECK_FALSE (nothing.noiseFloorDb.has_value());

        // A click of 30 ms is shorter than the pieces silence is looked for in, and it is not silence
        CHECK_FALSE (has (gk::problemsOf (both (0.03, tone (1000.0, 0.8)).sound()), "silent"));
        CHECK (has (gk::problemsOf (both (0.03, [] (double) { return 0.0; }).sound()), "silent"));
    }

    SECTION ("the noise under a recording, and sides that are opposite")
    {
        Noise noise;
        const auto hiss = gk::problemsOf (both (8.0, [&] (double t)
        {
            const auto note = std::fmod (t, 2.0) < 1.0 ? 0.3 * std::sin (2.0 * pi * 330.0 * t) : 0.0;
            return note + 0.001 * noise.next();
        }).sound());
        // Noise between -1 and 1 at a thousandth: its power is a third of that squared
        CHECK (*hiss.noiseFloorDb == Approx (-64.8).margin (1.5));
        CHECK_FALSE (has (hiss, "silence"));

        const auto flipped = gk::problemsOf (make (2.0, tone (300.0, 0.3), tone (300.0, -0.3)).sound());
        REQUIRE (has (flipped, "polarity"));
        CHECK_FALSE (has (gk::problemsOf (make (2.0, tone (300.0, 0.3), tone (300.0, 0.3, 90.0)).sound()), "polarity"));
    }

    SECTION ("what is no sound has no problems")
    {
        CHECK (gk::problemsOf ({ nullptr, 10, 2, 48000.0 }).found.empty());
    }
}

TEST_CASE ("where the beats are")
{
    SECTION ("clicks at 120: the tempo, every start, and the first beat")
    {
        const auto timing = gk::timingOf (clicks (120.0, 0.25, 20.0).sound());
        REQUIRE (timing.bpm.has_value());
        CHECK (*timing.bpm == Approx (120.0).margin (0.3));
        CHECK (timing.confidence > 0.5);
        CHECK (timing.firstBeatSeconds == Approx (0.25).margin (0.005));
        REQUIRE (timing.onsets.size() == 40);

        for (std::size_t i = 0; i < timing.onsets.size(); ++i)
            CHECK (timing.onsets[i] == Approx (0.25 + 0.5 * static_cast<double> (i)).margin (0.004));
    }

    SECTION ("other tempos and another rate")
    {
        for (const double bpm : { 72.0, 93.5, 140.0, 160.0 })
        {
            CAPTURE (bpm);
            const auto timing = gk::timingOf (clicks (bpm, 0.1, 30.0).sound());
            REQUIRE (timing.bpm.has_value());
            CHECK (*timing.bpm == Approx (bpm).margin (0.3));
            CHECK (timing.firstBeatSeconds == Approx (0.1).margin (0.005));
        }

        // Clicks that are all alike are at half their tempo as well. Of the two, the one nearer 120 is said
        CHECK (*gk::timingOf (clicks (174.0, 0.1, 30.0).sound()).bpm == Approx (87.0).margin (0.3));
        CHECK (*gk::timingOf (clicks (60.0, 0.1, 30.0).sound()).bpm == Approx (60.0).margin (0.3));

        const auto timing = gk::timingOf (clicks (100.0, 0.3, 20.0, 44100.0).sound());
        CHECK (*timing.bpm == Approx (100.0).margin (0.3));
        CHECK (timing.firstBeatSeconds == Approx (0.3).margin (0.005));
    }

    SECTION ("noise, a steady tone, silence and a snippet have no tempo to speak of")
    {
        Noise noise;
        const auto hiss = gk::timingOf (both (20.0, [&] (double) { return 0.2 * noise.next(); }).sound());
        CHECK ((! hiss.bpm.has_value() || hiss.confidence < 0.2));
        const auto steady = gk::timingOf (both (20.0, tone (440.0, 0.3)).sound());
        CHECK ((! steady.bpm.has_value() || steady.confidence < 0.2));
        CHECK_FALSE (gk::timingOf (both (10.0, [] (double) { return 0.0; }).sound()).bpm.has_value());
        CHECK_FALSE (gk::timingOf (clicks (120.0, 0.1, 3.0).sound()).bpm.has_value());
        CHECK (gk::timingOf (clicks (120.0, 0.1, 3.0).sound()).onsets.size() == 6);
        CHECK (gk::timingOf ({ nullptr, 10, 2, 48000.0 }).onsets.empty());
    }
}

TEST_CASE ("which key a sound is in")
{
    // Notes as MIDI numbers: 60 is middle C
    const std::vector<int> C = { 48, 64, 67 }, F = { 53, 57, 60 }, G = { 55, 59, 62 }, Am = { 45, 60, 64 }, Dm = { 50, 53, 57 }, E = { 52, 56, 59 };

    SECTION ("C, F, G and C again is C major")
    {
        const auto key = gk::tonalityOf (chords ({ C, F, G, C }, 16.0).sound());
        CHECK (key.key == "C major");
        CHECK (key.tonic == 0);
        CHECK_FALSE (key.minor);
        CHECK (key.confidence > 0.3);
        CHECK_FALSE (key.second.empty());
    }

    SECTION ("A minor, D minor, E and A minor again is A minor")
    {
        const auto key = gk::tonalityOf (chords ({ Am, Dm, E, Am }, 16.0).sound());
        CHECK (key.key == "A minor");
        CHECK (key.tonic == 9);
        CHECK (key.minor);
    }

    SECTION ("the same a tone higher, at 44.1 kHz, is D major")
    {
        const auto up = [] (std::vector<int> notes) { for (auto& n : notes) n += 2; return notes; };
        CHECK (gk::tonalityOf (chords ({ up (C), up (F), up (G), up (C) }, 16.0, 44100.0).sound()).key == "D major");
    }

    SECTION ("noise has no key to speak of, and silence none")
    {
        Noise noise;
        CHECK (gk::tonalityOf (both (10.0, [&] (double) { return 0.2 * noise.next(); }).sound()).confidence < 0.3);
        const auto silent = gk::tonalityOf (both (5.0, [] (double) { return 0.0; }).sound());
        CHECK (silent.key.empty());
        CHECK (silent.confidence == 0.0);
    }
}

TEST_CASE ("how much one sound covers another")
{
    const auto lead = gk::bandsOverTime (both (4.0, tone (1000.0, 0.2)).sound());

    SECTION ("as loud in the same band: wholly. 5 dB below: half. 20 dB below, or in another band: not at all")
    {
        CHECK (gk::maskingOf (lead, gk::bandsOverTime (both (4.0, tone (1000.0, 0.2)).sound())).score == Approx (1.0).margin (0.01));
        CHECK (gk::maskingOf (lead, gk::bandsOverTime (both (4.0, tone (1000.0, 0.2 * std::pow (10.0, -5.0 / 20.0))).sound())).score == Approx (0.5).margin (0.03));
        CHECK (gk::maskingOf (lead, gk::bandsOverTime (both (4.0, tone (1000.0, 0.02)).sound())).score == Approx (0.0).margin (0.01));
        CHECK (gk::maskingOf (lead, gk::bandsOverTime (both (4.0, tone (100.0, 0.5)).sound())).score == Approx (0.0).margin (0.01));
        CHECK (gk::maskingOf (lead, gk::bandsOverTime (both (4.0, [] (double) { return 0.0; }).sound())).score == 0.0);
    }

    SECTION ("band by band, and over time")
    {
        const auto two = gk::bandsOverTime (both (4.0, [] (double t) { return 0.2 * std::sin (2.0 * pi * 1000.0 * t) + 0.2 * std::sin (2.0 * pi * 4000.0 * t); }).sound());
        // The other covers the lower note only, and only in the second half
        const auto other = gk::bandsOverTime (both (4.0, [] (double t) { return t < 2.0 ? 0.0 : 0.4 * std::sin (2.0 * pi * 1000.0 * t); }).sound());
        const auto masking = gk::maskingOf (two, other);
        REQUIRE (masking.byBand.size() == 30);
        REQUIRE (masking.overTime.size() == 8);
        CHECK (masking.byBand[band (1000.0)] == Approx (0.5).margin (0.07));
        CHECK (masking.byBand[band (4000.0)] == Approx (0.0).margin (0.01));
        CHECK (masking.overTime[1] == Approx (0.0).margin (0.01));
        CHECK (masking.overTime[6] == Approx (0.5).margin (0.03));
        CHECK (masking.score == Approx (0.25).margin (0.04));
    }

    SECTION ("a sound that is not there is not covered, and it is not the same the other way round")
    {
        const auto silent = gk::bandsOverTime (both (4.0, [] (double) { return 0.0; }).sound());
        CHECK (gk::maskingOf (silent, lead).score == 0.0);
        const auto quiet = gk::bandsOverTime (both (4.0, tone (1000.0, 0.02)).sound());
        CHECK (gk::maskingOf (quiet, lead).score == Approx (1.0).margin (0.01));
        CHECK (gk::maskingOf (lead, quiet).score == Approx (0.0).margin (0.01));
    }
}

TEST_CASE ("a sound that swells slowly and has no beat gets a tempo it looked for, or none")
{
    // Noise that comes and goes every few seconds. What repeats in it is far slower than any tempo, so how alike
    // the sound is to itself a beat later only falls, evenly, over the whole range that is looked in: there is no
    // top in it to find more exactly. (Following that slope once led to a beat of less than nothing, and a
    // measurement that never ended.)
    for (const double every : { 3.2, 5.0, 7.5 })
        for (const double rate : { 48000.0, 88200.0 })
        {
            Noise noise;
            const auto timing = gk::timingOf (both (30.0, [&] (double t) { return 0.3 * (0.5 - 0.5 * std::cos (2.0 * pi * t / every)) * noise.next(); }, rate).sound());
            INFO ("every " << every << " s at " << rate << ": " << timing.bpm.value_or (0.0));
            // Between 50 and 220, give or take the half a step that finding a top exactly can move it
            CHECK ((! timing.bpm.has_value() || (*timing.bpm > 49.0 && *timing.bpm < 232.0)));
            CHECK (timing.firstBeatSeconds >= 0.0);
            CHECK (timing.firstBeatSeconds < 1.5);
        }
}
