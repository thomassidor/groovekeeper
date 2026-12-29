// The oversampler: what its filters let through, and that going up puts every sample where it belongs.
#include "effects/oversampling.h"

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <vector>

using Catch::Approx;

namespace
{
    const double pi = 3.14159265358979323846;
    double db (double factor) { return 20.0 * std::log10 (std::max (factor, 1.0e-12)); }
}

TEST_CASE ("the oversampler's filters pass what is to be kept and stop what would fold back")
{
    // The first one runs at twice the song's rate. At 44.1 kHz: flat to 20 kHz, and 100 dB down from 24.1 kHz.
    const auto& first = gk::Oversampler::firstFilter();
    CHECK (first.taps.size() == 139);

    for (double hz = 0; hz <= 20000; hz += 250)
        CHECK (std::abs (db (first.gainAt (hz / 88200.0))) < 0.001);

    for (double hz = 24100; hz <= 44100; hz += 250)
        CHECK (db (first.gainAt (hz / 88200.0)) < -98);

    // Half of its taps are zero and are skipped
    CHECK (first.phase[0].size() + first.phase[1].size() == 71);

    // The second ones run at four times the rate. All that is to be kept is below an eighth of that, and what
    // would fold back onto it is above three eighths.
    for (const auto* second : { &gk::Oversampler::secondUp(), &gk::Oversampler::secondDown() })
    {
        for (double turn = 0; turn <= 0.125; turn += 0.005)
            CHECK (std::abs (db (second->gainAt (turn))) < 0.001);

        for (double turn = 0.375; turn <= 0.5; turn += 0.005)
            CHECK (db (second->gainAt (turn)) < -98);
    }

    CHECK (gk::Oversampler::secondUp().taps.size() == 27);
    CHECK (gk::Oversampler::secondDown().taps.size() == 28);
}

TEST_CASE ("going up, every sample comes out as it went in, and what is between the samples is the wave itself")
{
    gk::Oversampler oversampler;
    const auto late = gk::Oversampler::upLatencyAtFourfold();
    REQUIRE (late == 151);

    SECTION ("a single sample comes out once, at its place, with nothing at the places of the other samples")
    {
        std::vector<double> out;

        for (int i = 0; i < 200; ++i)
        {
            double four[4];
            oversampler.up (i == 0 ? 1.0 : 0.0, four);
            out.insert (out.end(), four, four + 4);
        }

        CHECK (out[static_cast<std::size_t> (late)] == Approx (1.0).margin (1.0e-9));

        for (int sample = 1; sample < 30; ++sample)
        {
            CHECK (std::abs (out[static_cast<std::size_t> (late + 4 * sample)]) < 1.0e-9);
            CHECK (std::abs (out[static_cast<std::size_t> (late - 4 * sample)]) < 1.0e-9);
        }
    }

    SECTION ("a tone comes out as the same tone at four times the rate")
    {
        for (const double hz : { 100.0, 1000.0, 9973.0, 19000.0 })
        {
            oversampler.reset();
            const double rate = 44100;
            double worst = 0;

            for (int i = 0; i < 4000; ++i)
            {
                double four[4];
                oversampler.up (0.5 * std::sin (2.0 * pi * hz * i / rate), four);

                if (i > 400)
                    for (int k = 0; k < 4; ++k)
                        worst = std::max (worst, std::abs (four[k] - 0.5 * std::sin (2.0 * pi * hz * (4.0 * i + k - late) / (4.0 * rate))));
            }

            INFO (hz << " Hz");
            CHECK (db (worst / 0.5) < -90);
        }
    }

    SECTION ("after a reset nothing of what was is left")
    {
        double four[4];

        for (int i = 0; i < 300; ++i)
            oversampler.up (1.0, four);

        oversampler.reset();
        oversampler.up (0.0, four);
        CHECK (four[0] == 0.0);
        CHECK (four[3] == 0.0);
    }
}
