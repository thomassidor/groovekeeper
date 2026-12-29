// The plain BS.1770 loudness that A/B plays two sides equally loud with. The signals are the first five of EBU
// Tech 3341's "minimum requirements" for a loudness meter, made here as that document describes them: a meter has
// to read each within 0.1 LU. (The EBU's own files are not in the repository; M5 tests against more of them.)
#include "loudness.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <utility>
#include <vector>

using Catch::Approx;

namespace
{
    const double pi = 3.14159265358979323846;

    // A 1 kHz sine on every channel, in stretches of (seconds, level in dBFS), the phase running on through them
    std::vector<float> sine (const std::vector<std::pair<double, double>>& stretches, int channels = 2, double rate = 48000.0, double hz = 1000.0)
    {
        std::vector<float> out;
        long long n = 0;

        for (const auto& [seconds, db] : stretches)
        {
            const auto gain = std::pow (10.0, db / 20.0);

            for (long long f = 0; f < static_cast<long long> (seconds * rate); ++f, ++n)
                for (int c = 0; c < channels; ++c)
                    out.push_back (static_cast<float> (gain * std::sin (2.0 * pi * hz * static_cast<double> (n) / rate)));
        }

        return out;
    }

    std::optional<double> loudness (const std::vector<float>& samples, int channels = 2, double rate = 48000.0)
    {
        return gk::integratedLoudness (samples.data(), static_cast<long long> (samples.size()) / channels, channels, rate);
    }
}

TEST_CASE ("integrated loudness reads the EBU's test signals within a tenth of a LU")
{
    SECTION ("1: a stereo sine at -23 dBFS reads -23 LUFS")
    {
        CHECK (*loudness (sine ({ { 20.0, -23.0 } })) == Approx (-23.0).margin (0.1));
    }

    SECTION ("2: at -33 dBFS, -33 LUFS")
    {
        CHECK (*loudness (sine ({ { 20.0, -33.0 } })) == Approx (-33.0).margin (0.1));
    }

    SECTION ("3: quiet before and after falls to the relative gate")
    {
        CHECK (*loudness (sine ({ { 10.0, -36.0 }, { 60.0, -23.0 }, { 10.0, -36.0 } })) == Approx (-23.0).margin (0.1));
    }

    SECTION ("4: and what is below -70 LUFS to the absolute one")
    {
        CHECK (*loudness (sine ({ { 10.0, -72.0 }, { 10.0, -36.0 }, { 60.0, -23.0 }, { 10.0, -36.0 }, { 10.0, -72.0 } })) == Approx (-23.0).margin (0.1));
    }

    SECTION ("5: -26, -20 and -26 make -23")
    {
        CHECK (*loudness (sine ({ { 20.0, -26.0 }, { 20.1, -20.0 }, { 20.0, -26.0 } })) == Approx (-23.0).margin (0.1));
    }
}

TEST_CASE ("integrated loudness: the same at other sample rates, a single channel counts once, and silence has none")
{
    for (const double rate : { 44100.0, 48000.0, 88200.0, 96000.0 })
    {
        CAPTURE (rate);
        CHECK (*loudness (sine ({ { 10.0, -23.0 } }, 2, rate), 2, rate) == Approx (-23.0).margin (0.1));
    }

    // One channel of a stereo pair is half the power: 3 dB less than both
    CHECK (*loudness (sine ({ { 10.0, -20.0 } }, 1), 1) == Approx (-23.0).margin (0.1));

    // Twice the level is 6 dB more, and that is all a gain does to it
    const auto quiet = *loudness (sine ({ { 5.0, -30.0 } })), loud = *loudness (sine ({ { 5.0, -24.0 } }));
    CHECK (loud - quiet == Approx (6.0).margin (0.01));

    // What the weighting does: little at 1 kHz, a lift on top, a cut at the bottom
    const auto mid = *loudness (sine ({ { 5.0, -23.0 } }));
    CHECK (*loudness (sine ({ { 5.0, -23.0 } }, 2, 48000.0, 10000.0)) - mid == Approx (3.3).margin (0.3));
    CHECK (*loudness (sine ({ { 5.0, -23.0 } }, 2, 48000.0, 40.0)) - mid < -4.0);

    // Any stretch of it, from the tenths of a second that were kept: here the loud middle alone, and the quiet start
    {
        const auto samples = sine ({ { 10.0, -40.0 }, { 10.0, -20.0 }, { 10.0, -40.0 } });
        gk::WeightedPower power (2, 48000.0);
        std::vector<float> left, right;

        for (std::size_t i = 0; i < samples.size(); i += 2)
        {
            left.push_back (samples[i]);
            right.push_back (samples[i + 1]);
        }

        const float* both[2] = { left.data(), right.data() };
        power.add (both, static_cast<int> (left.size()));
        REQUIRE (power.tenths().size() == 300);
        CHECK (*gk::loudnessOf (power.tenths(), 100, 100) == Approx (-20.0).margin (0.1));
        CHECK (*gk::loudnessOf (power.tenths(), 0, 100) == Approx (-40.0).margin (0.1));
        // The gate takes the quiet parts out. The few blocks that lie across a change of level stay in
        CHECK (*gk::loudnessOf (power.tenths()) == Approx (-20.0).margin (0.2));
        CHECK_FALSE (gk::loudnessOf (power.tenths(), 300, 10).has_value());
        CHECK_FALSE (gk::loudnessOf (power.tenths(), 10, 3).has_value());
    }

    CHECK_FALSE (loudness (std::vector<float> (96000, 0.0f)).has_value());
    CHECK_FALSE (loudness (sine ({ { 0.3, -10.0 } })).has_value());   // shorter than one block
    CHECK_FALSE (loudness (sine ({ { 5.0, -80.0 } })).has_value());   // all of it below the gate
    CHECK_FALSE (gk::integratedLoudness (nullptr, 0, 2, 48000.0).has_value());
}
