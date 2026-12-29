// The EBU's own loudness test set (the files that go with EBU Tech 3341 and Tech 3342), read from a folder that is
// named in GK_EBU_TEST_SET. The files are not in the repository and the EBU's site does not hand them to a program,
// so a person downloads the set (tech.ebu.ch, "EBU loudness test set") and unpacks it. Without the folder this
// test says so and checks nothing; the signals those documents describe are made and checked in levels_test.cpp.
//
// A file is known by the numbers in its name ("seq-3341-7_seq-3342-5-24bit.wav" is case 7 of Tech 3341 and case 5
// of Tech 3342), whatever else the name holds.
#include "levels.h"
#include "loudness.h"

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <map>
#include <optional>
#include <regex>
#include <string>
#include <utility>
#include <vector>

namespace
{
    struct Wav
    {
        int channels = 0;
        double rate = 0;
        std::vector<float> samples;   // interleaved
    };

    std::uint32_t le (const unsigned char* at, int bytes)
    {
        std::uint32_t value = 0;

        for (int i = 0; i < bytes; ++i)
            value |= static_cast<std::uint32_t> (at[i]) << (8 * i);

        return value;
    }

    // PCM of 16, 24 or 32 bits, or 32-bit float, plain or "extensible". Anything else: nothing.
    std::optional<Wav> readWav (const std::filesystem::path& file)
    {
        std::ifstream in (file, std::ios::binary);
        std::vector<unsigned char> bytes ((std::istreambuf_iterator<char> (in)), std::istreambuf_iterator<char>());

        if (bytes.size() < 44 || std::memcmp (bytes.data(), "RIFF", 4) != 0 || std::memcmp (bytes.data() + 8, "WAVE", 4) != 0)
            return {};

        Wav wav;
        int bits = 0, format = 0;

        for (std::size_t at = 12; at + 8 <= bytes.size();)
        {
            const auto size = static_cast<std::size_t> (le (bytes.data() + at + 4, 4));
            const auto* body = bytes.data() + at + 8;
            const auto room = bytes.size() - at - 8;

            if (std::memcmp (bytes.data() + at, "fmt ", 4) == 0 && size >= 16 && room >= 16)
            {
                format = static_cast<int> (le (body, 2));
                wav.channels = static_cast<int> (le (body + 2, 2));
                wav.rate = static_cast<double> (le (body + 4, 4));
                bits = static_cast<int> (le (body + 14, 2));

                if (format == 0xFFFE && size >= 26 && room >= 26)
                    format = static_cast<int> (le (body + 24, 2));
            }
            else if (std::memcmp (bytes.data() + at, "data", 4) == 0)
            {
                if (wav.channels < 1 || (format != 1 && format != 3) || (bits != 16 && bits != 24 && bits != 32) || (format == 3 && bits != 32))
                    return {};

                const auto each = static_cast<std::size_t> (bits / 8);
                const auto count = std::min (size, room) / each;
                wav.samples.reserve (count);

                for (std::size_t i = 0; i < count; ++i)
                {
                    const auto* p = body + i * each;

                    if (format == 3)
                    {
                        float value;
                        std::memcpy (&value, p, 4);
                        wav.samples.push_back (value);
                    }
                    else if (bits == 16)
                        wav.samples.push_back (static_cast<float> (static_cast<std::int16_t> (le (p, 2))) / 32768.0f);
                    else if (bits == 24)
                        wav.samples.push_back (static_cast<float> (static_cast<std::int32_t> (le (p, 3) << 8) >> 8) / 8388608.0f);
                    else
                        wav.samples.push_back (static_cast<float> (static_cast<double> (static_cast<std::int32_t> (le (p, 4))) / 2147483648.0));
                }

                return wav;
            }

            at += 8 + size + (size & 1);
        }

        return {};
    }

    void writeWav16 (const std::filesystem::path& file, const std::vector<float>& interleaved, int channels, int rate)
    {
        std::ofstream out (file, std::ios::binary);
        const auto put = [&] (std::uint32_t value, int bytes)
        {
            for (int i = 0; i < bytes; ++i)
                out.put (static_cast<char> ((value >> (8 * i)) & 0xFF));
        };
        const auto dataBytes = static_cast<std::uint32_t> (interleaved.size() * 2);
        out.write ("RIFF", 4);
        put (36 + dataBytes, 4);
        out.write ("WAVEfmt ", 8);
        put (16, 4);
        put (1, 2);
        put (static_cast<std::uint32_t> (channels), 2);
        put (static_cast<std::uint32_t> (rate), 4);
        put (static_cast<std::uint32_t> (rate * channels * 2), 4);
        put (static_cast<std::uint32_t> (channels * 2), 2);
        put (16, 2);
        out.write ("data", 4);
        put (dataBytes, 4);

        for (const auto sample : interleaved)
            put (static_cast<std::uint32_t> (static_cast<std::int16_t> (std::lround (sample * 32767.0f))), 2);
    }

    struct Read
    {
        gk::Levels levels;
        std::optional<double> shortTermMax, momentaryMax;
    };

    // What the document asks of each case: the measure, its value and how far off it may be (below, above)
    struct Wanted
    {
        const char* measure;
        double value, below, above;
    };

    const std::map<int, Wanted>& tech3341()
    {
        static const std::map<int, Wanted> cases = {
            { 1, { "I", -23.0, 0.1, 0.1 } },  { 2, { "I", -33.0, 0.1, 0.1 } },  { 3, { "I", -23.0, 0.1, 0.1 } },  { 4, { "I", -23.0, 0.1, 0.1 } },
            { 5, { "I", -23.0, 0.1, 0.1 } },  { 7, { "I", -23.0, 0.1, 0.1 } },  { 8, { "I", -23.0, 0.1, 0.1 } },  { 9, { "Smax", -23.0, 0.1, 0.1 } },
            { 10, { "Smax", -23.0, 0.1, 0.1 } }, { 11, { "Smax", -19.0, 0.1, 0.1 } }, { 12, { "Mmax", -23.0, 0.1, 0.1 } }, { 13, { "Mmax", -23.0, 0.1, 0.1 } },
            { 14, { "Mmax", -19.0, 0.1, 0.1 } }, { 15, { "TP", -6.0, 0.4, 0.2 } },   { 16, { "TP", -6.0, 0.4, 0.2 } },   { 17, { "TP", -6.0, 0.4, 0.2 } },
            { 18, { "TP", -6.0, 0.4, 0.2 } },   { 19, { "TP", 3.0, 0.4, 0.2 } },    { 20, { "TP", 0.0, 0.4, 0.2 } },    { 21, { "TP", 0.0, 0.4, 0.2 } },
            { 22, { "TP", 0.0, 0.4, 0.2 } },    { 23, { "TP", 0.0, 0.4, 0.2 } },
        };
        return cases;
    }

    const std::map<int, Wanted>& tech3342()
    {
        static const std::map<int, Wanted> cases = {
            { 1, { "LRA", 10.0, 1.0, 1.0 } }, { 2, { "LRA", 5.0, 1.0, 1.0 } }, { 3, { "LRA", 20.0, 1.0, 1.0 } },
            { 4, { "LRA", 15.0, 1.0, 1.0 } }, { 5, { "LRA", 5.0, 1.0, 1.0 } }, { 6, { "LRA", 15.0, 1.0, 1.0 } },
        };
        return cases;
    }

    std::optional<double> measured (const gk::Levels& levels, const std::string& measure)
    {
        if (measure == "I")    return levels.integratedLufs;
        if (measure == "Smax") return levels.shortTermMaxLufs;
        if (measure == "Mmax") return levels.momentaryMaxLufs;
        if (measure == "TP")   return levels.truePeakDb;
        return levels.rangeLu;
    }
}

TEST_CASE ("a WAV file as the EBU's set has them is read: 16 bits, and the levels come out of it")
{
    const auto file = std::filesystem::temp_directory_path() / "gk-ebu-reader-test.wav";
    std::vector<float> samples;

    for (int n = 0; n < 48000 * 5; ++n)
    {
        const auto x = static_cast<float> (0.1 * std::sin (2.0 * 3.14159265358979323846 * 1000.0 * n / 48000.0));
        samples.push_back (x);
        samples.push_back (x);
    }

    writeWav16 (file, samples, 2, 48000);
    const auto wav = readWav (file);
    std::filesystem::remove (file);
    REQUIRE (wav.has_value());
    CHECK (wav->channels == 2);
    CHECK (wav->rate == 48000.0);
    REQUIRE (wav->samples.size() == samples.size());
    const auto levels = gk::levelsOf (wav->samples.data(), static_cast<long long> (wav->samples.size()) / 2, 2, wav->rate);
    CHECK (std::abs (*levels.integratedLufs - -20.0) < 0.1);
    CHECK (std::abs (*levels.truePeakDb - -20.0) < 0.05);
    CHECK_FALSE (readWav (std::filesystem::temp_directory_path() / "gk-no-such-file.wav").has_value());
}

TEST_CASE ("the EBU's own loudness test set, where a folder of it is given")
{
    const auto* folder = std::getenv ("GK_EBU_TEST_SET");

    if (folder == nullptr || ! std::filesystem::is_directory (folder))
    {
        WARN ("GK_EBU_TEST_SET names no folder: the EBU's own files were not measured. Only the signals made after the documents were.");
        return;
    }

    const std::regex in3341 ("3341-(?:2011-)?([0-9]+)"), in3342 ("3342-([0-9]+)");
    int checked = 0;

    for (const auto& entry : std::filesystem::recursive_directory_iterator (folder))
    {
        const auto name = entry.path().filename().string();

        if (! entry.is_regular_file() || entry.path().extension() != ".wav")
            continue;

        std::vector<std::pair<std::string, Wanted>> asked;
        std::smatch found;

        if (std::regex_search (name, found, in3341))
            if (const auto one = tech3341().find (std::stoi (found[1])); one != tech3341().end())
                asked.push_back ({ "Tech 3341 case " + found[1].str(), one->second });

        if (std::regex_search (name, found, in3342))
            if (const auto one = tech3342().find (std::stoi (found[1])); one != tech3342().end())
                asked.push_back ({ "Tech 3342 case " + found[1].str(), one->second });

        if (asked.empty())
            continue;

        const auto wav = readWav (entry.path());
        CAPTURE (name);
        REQUIRE (wav.has_value());

        // Sound of more than two channels is outside what v1 measures (case 6 of Tech 3341)
        if (wav->channels > 2)
            continue;

        const auto levels = gk::levelsOf (wav->samples.data(), static_cast<long long> (wav->samples.size()) / wav->channels, wav->channels, wav->rate);

        for (const auto& [which, wanted] : asked)
        {
            const auto value = measured (levels, wanted.measure);
            CAPTURE (which, wanted.measure, wanted.value);
            REQUIRE (value.has_value());
            CHECK (*value >= wanted.value - wanted.below);
            CHECK (*value <= wanted.value + wanted.above);
            ++checked;
        }
    }

    // A folder that holds none of the set is a mistake, not a pass
    CHECK (checked >= 20);
}
