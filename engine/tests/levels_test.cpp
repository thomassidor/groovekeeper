// Momentary and short-term loudness, loudness range and true peak, held to the signals that EBU Tech 3341 (the
// "minimum requirements" of a loudness meter) and Tech 3342 (loudness range) describe, made here as those documents
// describe them, each with the tolerance the document gives. The EBU's own files are not in the repository: the
// test over them is ebu_files_test.cpp, which runs where a folder of them is given.
#include "levels.h"
#include "loudness.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <utility>
#include <vector>

using Catch::Approx;

namespace
{
    const double pi = 3.14159265358979323846;

    // A sine on both channels, in stretches of (seconds, level in dBFS; below -200 is silence), the phase running on
    std::vector<float> sine (const std::vector<std::pair<double, double>>& stretches, double rate = 48000.0, double hz = 1000.0)
    {
        std::vector<float> out;
        long long n = 0;

        for (const auto& [seconds, level] : stretches)
        {
            const auto gain = level < -200.0 ? 0.0 : std::pow (10.0, level / 20.0);

            for (long long f = 0; f < std::llround (seconds * rate); ++f, ++n)
            {
                const auto x = static_cast<float> (gain * std::sin (2.0 * pi * hz * static_cast<double> (n) / rate));
                out.push_back (x);
                out.push_back (x);
            }
        }

        return out;
    }

    const double silence = -999.0;

    // What a WeightedPower kept of a sound
    struct Powers
    {
        std::vector<double> tenthsKept, hundredthsKept;

        const std::vector<double>& tenths() const { return tenthsKept; }
        const std::vector<double>& hundredths() const { return hundredthsKept; }
    };

    Powers weighted (const std::vector<float>& samples, double rate = 48000.0)
    {
        gk::WeightedPower power (2, rate);
        std::vector<float> left, right;

        for (std::size_t i = 0; i + 1 < samples.size(); i += 2)
        {
            left.push_back (samples[i]);
            right.push_back (samples[i + 1]);
        }

        const float* both[2] = { left.data(), right.data() };
        power.add (both, static_cast<int> (left.size()));
        return { power.tenths(), power.hundredths() };
    }

    gk::Levels levels (const std::vector<float>& samples, double rate = 48000.0)
    {
        return gk::levelsOf (samples.data(), static_cast<long long> (samples.size()) / 2, 2, rate);
    }

    // A sine of `hz` that is `degrees` into its cycle at the first sample, its top at `peak` (1 is full scale). It
    // comes in and goes out over 20 ms: a tone that is switched on at full level is a click as well as a tone, and
    // the click has a peak of its own.
    std::vector<float> phased (double hz, double degrees, double peak, double rate = 48000.0, double seconds = 1.0)
    {
        std::vector<float> out;
        const auto total = std::llround (seconds * rate);
        const auto ramp = 0.02 * rate;

        for (long long n = 0; n < total; ++n)
        {
            const auto in = std::min (1.0, std::min (static_cast<double> (n), static_cast<double> (total - 1 - n)) / ramp);
            const auto x = static_cast<float> (peak * in * std::sin (2.0 * pi * hz * static_cast<double> (n) / rate + degrees * pi / 180.0));
            out.push_back (x);
            out.push_back (x);
        }

        return out;
    }
}

TEST_CASE ("EBU Tech 3341: short-term and momentary loudness")
{
    SECTION ("9: 1.34 s at -20 and 1.66 s at -30, five times over: the short-term loudness stays at -23 once 3 seconds are in")
    {
        std::vector<std::pair<double, double>> stretches;

        for (int i = 0; i < 5; ++i)
        {
            stretches.push_back ({ 1.34, -20.0 });
            stretches.push_back ({ 1.66, -30.0 });
        }

        const auto power = weighted (sine (stretches));
        const auto shortTerm = gk::loudnessOverTime (power.tenths(), 30);
        REQUIRE (shortTerm.size() == 121);

        for (const auto value : shortTerm)
            CHECK (value == Approx (-23.0).margin (0.1));

        CHECK (*gk::loudestWindow (power.hundredths(), 3.0) == Approx (-23.0).margin (0.1));
    }

    SECTION ("10: three seconds of tone at -23 after a silence of any length: the highest short-term loudness is -23")
    {
        for (int i = 0; i < 20; ++i)
        {
            CAPTURE (i);
            const auto power = weighted (sine ({ { 0.15 * i, silence }, { 3.0, -23.0 }, { 1.0, silence } }));
            CHECK (*gk::loudestWindow (power.hundredths(), 3.0) == Approx (-23.0).margin (0.1));
        }
    }

    SECTION ("11: three seconds each at -38, -37 and so on to -19: the highest short-term loudness of each is its level")
    {
        for (int i = 0; i < 20; ++i)
        {
            CAPTURE (i);
            const auto level = -38.0 + i;
            const auto power = weighted (sine ({ { 0.15 * i, silence }, { 3.0, level }, { 3.0 - 0.15 * i, silence } }));
            CHECK (*gk::loudestWindow (power.hundredths(), 3.0) == Approx (level).margin (0.1));
        }
    }

    SECTION ("12: 0.18 s at -20 and 0.22 s at -30, ten times over: the momentary loudness stays at -23 once 0.4 seconds are in")
    {
        std::vector<std::pair<double, double>> stretches;

        for (int i = 0; i < 10; ++i)
        {
            stretches.push_back ({ 0.18, -20.0 });
            stretches.push_back ({ 0.22, -30.0 });
        }

        const auto power = weighted (sine (stretches));
        const auto momentary = gk::loudnessOverTime (power.tenths(), 4);
        REQUIRE (momentary.size() == 37);

        for (const auto value : momentary)
            CHECK (value == Approx (-23.0).margin (0.1));
    }

    SECTION ("13: 0.4 seconds of tone at -23 after a silence of any length: the highest momentary loudness is -23")
    {
        for (int i = 0; i < 20; ++i)
        {
            CAPTURE (i);
            const auto power = weighted (sine ({ { 0.025 * i, silence }, { 0.4, -23.0 }, { 1.0, silence } }));
            CHECK (*gk::loudestWindow (power.hundredths(), 0.4) == Approx (-23.0).margin (0.1));
        }
    }

    SECTION ("14: 0.4 seconds each at -38, -37 and so on to -19: the highest momentary loudness of each is its level")
    {
        for (int i = 0; i < 20; ++i)
        {
            CAPTURE (i);
            const auto level = -38.0 + i;
            const auto power = weighted (sine ({ { 0.025 * i, silence }, { 0.4, level }, { 0.4 - 0.02 * i + 0.4, silence } }));
            CHECK (*gk::loudestWindow (power.hundredths(), 0.4) == Approx (level).margin (0.1));
        }
    }

    SECTION ("less than one window, or silence, has no such loudness")
    {
        CHECK_FALSE (gk::loudestWindow (weighted (sine ({ { 0.3, -20.0 } })).hundredths(), 0.4).has_value());
        CHECK_FALSE (gk::loudestWindow (weighted (sine ({ { 2.0, -20.0 } })).hundredths(), 3.0).has_value());
        CHECK_FALSE (gk::loudestWindow (weighted (sine ({ { 5.0, silence } })).hundredths(), 0.4).has_value());
        CHECK (gk::loudnessOverTime (weighted (sine ({ { 0.3, -20.0 } })).tenths(), 4).empty());
    }
}

TEST_CASE ("EBU Tech 3341: true peak, within +0.2 and -0.4 dB")
{
    const auto reads = [] (const std::vector<float>& samples, double wanted, double rate = 48000.0)
    {
        const auto truePeak = *levels (samples, rate).truePeakDb;
        CAPTURE (truePeak, wanted);
        CHECK (truePeak <= wanted + 0.2);
        CHECK (truePeak >= wanted - 0.4);
    };

    SECTION ("15: a quarter of the rate, started at 0 degrees, its top at -6 dBFS")
    {
        reads (phased (12000.0, 0.0, 0.5), -6.0);
    }

    SECTION ("16: the same started at 45 degrees: no sample is at the top, and the top is still -6")
    {
        const auto samples = phased (12000.0, 45.0, 0.5);
        CHECK (*levels (samples).samplePeakDb == Approx (-9.03).margin (0.02));
        reads (samples, -6.0);
    }

    SECTION ("17: a sixth of the rate, at 60 degrees")
    {
        reads (phased (8000.0, 60.0, 0.5), -6.0);
    }

    SECTION ("18: an eighth of the rate, at 67.5 degrees")
    {
        reads (phased (6000.0, 67.5, 0.5), -6.0);
    }

    SECTION ("19: a quarter of the rate at 45 degrees, its top 3 dB above full scale while every sample is at full scale")
    {
        const auto samples = phased (12000.0, 45.0, std::sqrt (2.0));
        CHECK (*levels (samples).samplePeakDb == Approx (0.0).margin (0.02));
        reads (samples, 3.0);
    }

    SECTION ("the same at 44.1 kHz, and at rates that are made less dense")
    {
        reads (phased (11025.0, 45.0, 0.5, 44100.0), -6.0, 44100.0);
        reads (phased (24000.0, 45.0, 0.5, 96000.0), -6.0, 96000.0);
        // At 192 kHz the samples themselves are taken: such a tone is far above what is heard
        CHECK (*levels (phased (1000.0, 0.0, 0.5, 192000.0), 192000.0).truePeakDb == Approx (-6.02).margin (0.01));
    }

    SECTION ("a true peak is never below the highest sample, and a low tone has the two the same")
    {
        const auto low = levels (phased (100.0, 0.0, 0.25));
        CHECK (*low.truePeakDb >= *low.samplePeakDb);
        CHECK (*low.truePeakDb == Approx (-12.04).margin (0.02));
    }
}

TEST_CASE ("EBU Tech 3342: loudness range, within 1 LU")
{
    const auto range = [] (const std::vector<std::pair<double, double>>& stretches)
    {
        return *gk::loudnessRange (weighted (sine (stretches)).tenths());
    };

    CHECK (range ({ { 20.0, -20.0 }, { 20.0, -30.0 } }) == Approx (10.0).margin (1.0));
    CHECK (range ({ { 20.0, -20.0 }, { 20.0, -15.0 } }) == Approx (5.0).margin (1.0));
    CHECK (range ({ { 20.0, -40.0 }, { 20.0, -20.0 } }) == Approx (20.0).margin (1.0));
    // The relative gate takes the -50 out
    CHECK (range ({ { 20.0, -50.0 }, { 20.0, -35.0 }, { 20.0, -20.0 }, { 20.0, -35.0 }, { 20.0, -50.0 } }) == Approx (15.0).margin (1.0));

    // One level has no range; less than 3 seconds, or silence, has nothing to say
    CHECK (range ({ { 30.0, -23.0 } }) == Approx (0.0).margin (0.05));
    CHECK_FALSE (gk::loudnessRange (weighted (sine ({ { 2.5, -23.0 } })).tenths()).has_value());
    CHECK_FALSE (gk::loudnessRange (weighted (sine ({ { 10.0, silence } })).tenths()).has_value());
}

TEST_CASE ("the levels of a stretch of sound, together")
{
    SECTION ("a sine: its crest is 3 dB, and its true peak stands that much and its loudness above")
    {
        const auto all = levels (sine ({ { 10.0, -20.0 } }));
        CHECK (*all.integratedLufs == Approx (-20.0).margin (0.1));
        CHECK (*all.momentaryMaxLufs == Approx (-20.0).margin (0.1));
        CHECK (*all.shortTermMaxLufs == Approx (-20.0).margin (0.1));
        CHECK (*all.rangeLu == Approx (0.0).margin (0.05));
        CHECK (*all.samplePeakDb == Approx (-20.0).margin (0.01));
        CHECK (*all.truePeakDb == Approx (-20.0).margin (0.01));
        CHECK (*all.rmsDb == Approx (-23.01).margin (0.01));
        CHECK (*all.crestDb == Approx (3.01).margin (0.01));
        CHECK (*all.peakToLoudnessDb == Approx (0.0).margin (0.1));
    }

    SECTION ("silence, nothing, and what is no sound have no levels")
    {
        const auto none = levels (sine ({ { 2.0, silence } }));
        CHECK_FALSE (none.integratedLufs.has_value());
        CHECK_FALSE (none.samplePeakDb.has_value());
        CHECK_FALSE (none.truePeakDb.has_value());
        CHECK_FALSE (none.rmsDb.has_value());
        CHECK_FALSE (none.crestDb.has_value());
        CHECK_FALSE (none.peakToLoudnessDb.has_value());
        CHECK_FALSE (gk::levelsOf (nullptr, 100, 2, 48000.0).samplePeakDb.has_value());
        const float one[2] = { 0.5f, 0.5f };
        CHECK_FALSE (gk::levelsOf (one, 1, 3, 48000.0).samplePeakDb.has_value());
        CHECK_FALSE (gk::levelsOf (one, 1, 2, 0.0).samplePeakDb.has_value());
    }

    SECTION ("a flat top is counted as clipping; a peak that just reaches full scale is not")
    {
        gk::PeakMeter clipped (1, 48000.0), touching (1, 48000.0), offset (2, 48000.0);
        std::vector<float> flat, touch, left, right;

        for (int n = 0; n < 48000; ++n)
        {
            const auto x = std::sin (2.0 * pi * 100.0 * n / 48000.0);
            flat.push_back (static_cast<float> (std::max (-1.0, std::min (1.0, 2.0 * x))));
            touch.push_back (static_cast<float> (x));
            left.push_back (static_cast<float> (0.1 * x));
            right.push_back (static_cast<float> (0.1 * x - 0.05));
        }

        const float* a[1] = { flat.data() };
        const float* b[1] = { touch.data() };
        const float* c[2] = { left.data(), right.data() };
        clipped.add (a, 48000);
        touching.add (b, 48000);
        offset.add (c, 48000);
        // Twice the level cut at full scale: two thirds of every cycle are flat
        CHECK (clipped.clippedSamples() > 30000);
        CHECK (clipped.clippedSamples() < 33000);
        CHECK (touching.clippedSamples() == 0);
        CHECK (touching.samplePeak() == Approx (1.0).margin (1.0e-6));
        // The channel that is off centre says by how much, with its sign
        CHECK (offset.offset() == Approx (-0.05).margin (1.0e-4));
        CHECK (touching.offset() == Approx (0.0).margin (1.0e-6));
        CHECK (touching.meanSquare() == Approx (0.5).margin (1.0e-4));
    }
}
