// One file on one track, rendered offline, comes back as the same audio. No sound card is involved.
#include "host.h"

#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <filesystem>
#include <string>

namespace
{
    // A second of a sine sweep with a different level in each channel: a shifted, scaled or swapped result shows.
    gk::AudioData sweep (double sampleRate, int channels)
    {
        gk::AudioData audio;
        audio.sampleRate = sampleRate;
        audio.channels = channels;
        const auto frames = static_cast<long long> (sampleRate);
        audio.samples.reserve (static_cast<size_t> (frames * channels));
        double phase = 0;

        for (long long f = 0; f < frames; ++f)
        {
            const double t = static_cast<double> (f) / sampleRate;
            phase += 2.0 * 3.14159265358979323846 * (110.0 + 3000.0 * t) / sampleRate;

            for (int c = 0; c < channels; ++c)
                audio.samples.push_back (static_cast<float> (std::sin (phase) * (c == 0 ? 0.5 : 0.25)));
        }

        return audio;
    }

    std::filesystem::path temp (const char* name)
    {
        return std::filesystem::temp_directory_path() / name;
    }
}

TEST_CASE ("the engine says which libraries it was built with")
{
    gk::Host host;
    CHECK (host.versions() == "Tracktion Engine 3.2.0, JUCE 8.0.6");
}

TEST_CASE ("a file rendered through one empty track comes back the same")
{
    gk::Host host;

    for (const int channels : { 2, 1 })
    {
        for (const double sampleRate : { 44100.0, 48000.0 })
        {
            CAPTURE (channels, sampleRate);
            // A new name each round: an audio file must not change once the engine has used it (see the next test)
            const auto tag = std::to_string (channels) + "-" + std::to_string (static_cast<int> (sampleRate));
            const auto source = temp (("gk-render-source-" + tag + ".wav").c_str()), rendered = temp (("gk-render-out-" + tag + ".wav").c_str());
            const auto original = sweep (sampleRate, channels);

            const auto written = host.writeWav (source, original);
            REQUIRE (written.error == "");
            const auto result = host.renderFile (source, rendered);
            REQUIRE (result.error == "");

            gk::AudioData back;
            const auto read = host.readAudio (rendered, back);
            REQUIRE (read.error == "");
            CHECK (back.sampleRate == sampleRate);
            CHECK (back.channels == channels);
            REQUIRE (back.frames() == original.frames());

            float worst = 0;

            for (size_t i = 0; i < original.samples.size(); ++i)
                worst = std::max (worst, std::abs (back.samples[i] - original.samples[i]));

            // The same samples, in the same place. -120 dB leaves room for float rounding and nothing else.
            CHECK (worst < 1.0e-6f);

            std::filesystem::remove (source);
            std::filesystem::remove (rendered);
        }
    }
}

TEST_CASE ("a file that changed after the engine used it is refused, not played from memory")
{
    // Tracktion Engine keeps what it has read of a file, by its path. Measured on v3.2.0: when the file is rewritten
    // it goes on playing the old audio, also after being told to look again. So the engine refuses such a file.
    gk::Host host;
    const auto source = temp ("gk-render-changed.wav"), rendered = temp ("gk-render-changed-out.wav");

    REQUIRE (host.writeWav (source, sweep (44100.0, 2)).error == "");
    REQUIRE (host.renderFile (source, rendered).error == "");
    REQUIRE (host.renderFile (source, rendered).error == "");   // unchanged: fine, as often as you like

    // On Windows the system itself may refuse the rewrite, because the engine still has the file open. Either way
    // the old audio is never played as if it were the new.
    if (host.writeWav (source, sweep (48000.0, 1)).ok)
    {
        const auto result = host.renderFile (source, rendered);
        CHECK_FALSE (result.ok);
        CHECK (result.error.find ("has changed") != std::string::npos);
    }
    else
    {
        SUCCEED ("the system kept the file from being replaced while the engine has it open");
    }

    std::filesystem::remove (source);
    std::filesystem::remove (rendered);
}

TEST_CASE ("a file that isn't audio is refused with a reason")
{
    gk::Host host;
    const auto result = host.renderFile (temp ("gk-no-such-file.wav"), temp ("gk-never-written.wav"));
    CHECK_FALSE (result.ok);
    CHECK (result.error.find ("as audio") != std::string::npos);
    CHECK_FALSE (std::filesystem::exists (temp ("gk-never-written.wav")));
}
