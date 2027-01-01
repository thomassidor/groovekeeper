// Sounds the app makes itself, to dress a change of section with: a riser, a downer, a sub drop, an impact.
// Each is noise or a tone through a filter that moves, from a recipe of a few numbers. The same recipe gives the
// same samples every time, so a project keeps the recipe and the sound can always be made again.
#pragma once

#include <cstdint>
#include <filesystem>
#include <string>
#include <vector>

namespace gk
{

struct SoundRecipe
{
    /// "riser", "downer", "subDrop" or "impact".
    std::string kind = "riser";
    double seconds = 2.0;
    /// From 0 (dull) to 1 (bright): how bright a riser ends, and a downer or an impact begins.
    double bright = 0.7;
    /// The note a tone is built on, in Hz. 0: noise alone.
    double toneHz = 0.0;
    /// Which noise: another number, another hiss of the same kind.
    std::uint32_t seed = 1;
};

/// The rate every made sound has.
constexpr double madeSoundRate = 48000.0;

/// The sound of a recipe: two channels, interleaved, its highest point at 3 dB under full scale.
std::vector<float> makeSound (const SoundRecipe&);

/// Writes it as a WAV of 32-bit floats. false: the file could not be written.
bool writeMadeSound (const std::filesystem::path& file, const std::vector<float>& interleaved);

} // namespace gk
