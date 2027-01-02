#include "made_sound.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <fstream>

namespace gk
{

namespace
{
    const double pi = 3.14159265358979323846;

    // Noise that is the same for the same seed on every computer
    struct Hiss
    {
        std::uint32_t state;

        explicit Hiss (std::uint32_t seed) : state (seed == 0 ? 0x9e3779b9u : seed) {}

        double next()
        {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            return static_cast<double> (state) / 2147483648.0 - 1.0;
        }
    };

    // A low-pass filter that stays steady while its frequency moves
    struct LowPass
    {
        double a = 0, b = 0;

        double run (double in, double hz, double sharp)
        {
            const auto g = std::tan (pi * std::min (hz, 0.45 * madeSoundRate) / madeSoundRate);
            const auto k = 1.0 / sharp;
            const auto v1 = (a + g * (in - b)) / (1.0 + g * (g + k));
            const auto v2 = b + g * v1;
            a = 2.0 * v1 - a;
            b = 2.0 * v2 - b;
            return v2;
        }
    };

    // A note with its overtones, each weaker than the one below: bright enough for a filter to have something to open
    struct Tone
    {
        double phase = 0;

        double next (double hz)
        {
            phase += 2.0 * pi * hz / madeSoundRate;

            if (phase > 2.0 * pi)
                phase -= 2.0 * pi;

            double out = 0;

            for (int n = 1; n <= 8; ++n)
                if (n * hz < 0.45 * madeSoundRate)
                    out += std::sin (n * phase) / n;

            return 0.6 * out;
        }
    };

    double fromDb (double db) { return std::pow (10.0, db / 20.0); }

    // The note brought into a range by octaves
    double within (double hz, double low)
    {
        if (! (hz > 0))
            return 0;

        while (hz < low)
            hz *= 2.0;

        while (hz >= 2.0 * low)
            hz *= 0.5;

        return hz;
    }
}

std::vector<float> makeSound (const SoundRecipe& recipe)
{
    const auto seconds = std::clamp (recipe.seconds, 0.2, 60.0);
    const auto bright = std::clamp (recipe.bright, 0.0, 1.0);
    const auto frames = static_cast<std::size_t> (std::llround (seconds * madeSoundRate));
    std::vector<float> out (frames * 2, 0.0f);
    // Where the filter is when it is wide open: from 800 Hz (dull) to 18 kHz (bright)
    const auto open = 800.0 * std::pow (2.0, 4.5 * bright);
    const double shut = 150.0;
    Hiss hiss[2] { Hiss (recipe.seed * 2u + 1u), Hiss (recipe.seed * 2654435761u + 7u) };
    LowPass filter[2];
    Tone tone;
    double subPhase = 0;

    for (std::size_t f = 0; f < frames; ++f)
    {
        const auto t = static_cast<double> (f) / madeSoundRate;
        const auto u = static_cast<double> (f) / static_cast<double> (frames);
        double left = 0, right = 0;

        if (recipe.kind == "riser" || recipe.kind == "downer")
        {
            // A downer is a riser the other way round: it starts open and loud, and closes
            const auto up = recipe.kind == "riser" ? u : 1.0 - u;
            const auto hz = shut * std::pow (open / shut, up);
            const auto gain = fromDb (-36.0 * (1.0 - up));
            // The note climbs an octave with the filter, with a little noise for air
            const auto note = recipe.toneHz > 0 ? tone.next (within (recipe.toneHz, 110.0) * std::pow (2.0, up)) : 0.0;
            const auto air = recipe.toneHz > 0 ? 0.25 : 1.0;
            left = gain * filter[0].run (note + air * hiss[0].next(), hz, 1.6);
            right = gain * filter[1].run (note + air * hiss[1].next(), hz, 1.6);
        }
        else if (recipe.kind == "subDrop")
        {
            // One low note that falls, the same on both sides: low notes are in the middle
            const auto from = recipe.toneHz > 0 ? within (recipe.toneHz, 55.0) : 90.0;
            const auto hz = from * std::pow (0.4, u);
            subPhase += 2.0 * pi * hz / madeSoundRate;
            const auto body = std::sin (subPhase) + 0.3 * bright * std::sin (2.0 * subPhase);
            left = right = std::min (1.0, t / 0.01) * fromDb (-24.0 * u) * body;
        }
        else
        {
            // An impact: a low thump whose pitch falls at once, under a burst of noise that closes as it dies away
            const auto low = recipe.toneHz > 0 ? within (recipe.toneHz, 40.0) : 50.0;
            const auto hz = low * (1.0 + 2.0 * std::exp (-t / 0.02));
            subPhase += 2.0 * pi * hz / madeSoundRate;
            const auto thump = std::exp (-t / (seconds / 6.0)) * std::sin (subPhase);
            const auto burst = 0.6 * std::exp (-t / (seconds / 7.0));
            const auto closing = 200.0 + (open - 200.0) * std::exp (-t / (seconds / 8.0));
            left = thump + burst * filter[0].run (hiss[0].next(), closing, 0.8);
            right = thump + burst * filter[1].run (hiss[1].next(), closing, 0.8);
        }

        // No click at either end
        const auto edge = std::min ({ 1.0, t / 0.003, (seconds - t) / (recipe.kind == "riser" ? 0.004 : 0.03) });
        out[f * 2] = static_cast<float> (left * edge);
        out[f * 2 + 1] = static_cast<float> (right * edge);
    }

    float highest = 0;

    for (const auto sample : out)
        highest = std::max (highest, std::abs (sample));

    if (highest > 0)
        for (auto& sample : out)
            sample *= 0.7079f / highest;

    return out;
}

namespace
{
bool writeWav (const std::filesystem::path& file, const std::vector<float>& interleaved)
{
    std::ofstream out (file, std::ios::binary | std::ios::trunc);

    if (! out)
        return false;

    const auto bytes = static_cast<std::uint32_t> (interleaved.size() * sizeof (float));
    const auto rate = static_cast<std::uint32_t> (madeSoundRate);
    const auto put32 = [&] (std::uint32_t value) { const char b[4] { static_cast<char> (value & 0xff), static_cast<char> ((value >> 8) & 0xff), static_cast<char> ((value >> 16) & 0xff), static_cast<char> ((value >> 24) & 0xff) }; out.write (b, 4); };
    const auto put16 = [&] (std::uint16_t value) { const char b[2] { static_cast<char> (value & 0xff), static_cast<char> ((value >> 8) & 0xff) }; out.write (b, 2); };

    out.write ("RIFF", 4);
    put32 (36 + bytes);
    out.write ("WAVEfmt ", 8);
    put32 (16);
    put16 (3);          // floats
    put16 (2);          // channels
    put32 (rate);
    put32 (rate * 8);   // bytes a second
    put16 (8);          // bytes a frame
    put16 (32);         // bits a sample
    out.write ("data", 4);
    put32 (bytes);

    // Little-endian floats, as every computer this runs on has them
    out.write (reinterpret_cast<const char*> (interleaved.data()), static_cast<std::streamsize> (bytes));
    return out.good();
}
}

bool writeMadeSound (const std::filesystem::path& file, const std::vector<float>& interleaved)
{
    // Beside its name first, and under its name once it is whole: a file that is there is taken for the sound, so
    // half a file (the disk full, the engine ended) must never stand under the name
    auto part = file;
    part += ".part";
    std::error_code problem;

    if (writeWav (part, interleaved))
    {
        std::filesystem::rename (part, file, problem);

        if (! problem)
            return true;
    }

    std::filesystem::remove (part, problem);
    return false;
}

} // namespace gk
