// The way from a text a plugin shows back to the value that shows it, tried with made-up parameters that show
// their values as real plugins were found to: a frequency that goes from Hz to kHz, "Off" at one end, "Inf" at the
// other, the names of modes on a parameter that says it takes every value, and one that shows the same all the way.
#include "plugin_values.h"

#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <cstdio>
#include <string>

using gk::ShownParameter;
using nlohmann::json;

namespace
{
    std::string printed (const char* format, double value)
    {
        char text[64];
        std::snprintf (text, sizeof text, format, value);
        return text;
    }

    ShownParameter parameter (std::string name, std::function<std::string (double)> shownAt, int steps = 0)
    {
        ShownParameter made;
        made.name = std::move (name);
        made.steps = steps;
        made.defaultValue = 0.5;
        made.shownAt = std::move (shownAt);
        return made;
    }

    // 20 Hz to 2 kHz along a curve, shown in Hz below 1000 and in kHz from there
    const auto lowCut = parameter ("Low Cut", [] (double value)
    {
        const auto hz = 20.0 * std::pow (100.0, value);
        return hz < 999.995 ? printed ("%.2f Hz", hz) : printed ("%.2f kHz", hz / 1000.0);
    });

    // "Off" at the bottom, then 30 Hz to 600 Hz
    const auto highPass = parameter ("HPF Freq", [] (double value) { return value < 0.02 ? std::string ("Off") : printed ("%.0f Hz", 30.0 + 570.0 * (value - 0.02) / 0.98); });

    // 1.5 to 20, and "Inf" at the very top
    const auto ratio = parameter ("Ratio", [] (double value) { return value > 0.985 ? std::string ("Inf") : printed ("%.1f", 1.5 + 18.5 * value / 0.985); });

    // "-Inf dB" at the bottom, then -60 to +12 without a space before the unit
    const auto output = parameter ("Output", [] (double value) { return value < 0.005 ? std::string ("-Inf dB") : printed ("%.1fdB", -60.0 + 72.0 * value); });

    // Four modes on a parameter that says it takes every value
    const auto timeMode = parameter ("Time Mode", [] (double value) { return std::string (value < 0.25 ? "Straight" : value < 0.5 ? "Dotted" : value < 0.75 ? "Triplets" : "ms"); });

    // Milliseconds up to a second, then seconds
    const auto release = parameter ("Release", [] (double value)
    {
        const auto ms = 10.0 * std::pow (400.0, value);
        return ms < 999.5 ? printed ("%.0f ms", ms) : printed ("%.2f s", ms / 1000.0);
    });

    // A place nothing was put in
    const auto nothing = parameter ("-", [] (double) { return std::string ("-"); });

    double placeOf (const ShownParameter& of, const json& wanted)
    {
        const auto found = gk::valueFor (of, wanted);
        INFO (of.name << " = " << wanted.dump() << ": " << found.problem);
        REQUIRE (found.ok);
        return found.value;
    }
}

TEST_CASE ("a text the plugin shows is found where it shows it, whatever the text is")
{
    SECTION ("a frequency that is shown in Hz at one end and in kHz at the other")
    {
        CHECK (lowCut.shownAt (placeOf (lowCut, "1.01 kHz")) == "1.01 kHz");
        CHECK (lowCut.shownAt (placeOf (lowCut, "200.00 Hz")) == "200.00 Hz");
        CHECK (lowCut.shownAt (placeOf (lowCut, "20.00 Hz")) == "20.00 Hz");
        CHECK (lowCut.shownAt (placeOf (lowCut, "2.00 kHz")) == "2.00 kHz");

        // The same frequency said in the other unit, and a number the plugin never showed at a place that was read
        CHECK (lowCut.shownAt (placeOf (lowCut, "1500 Hz")) == "1.50 kHz");
        CHECK (lowCut.shownAt (placeOf (lowCut, "0.5 kHz")) == "500.00 Hz");
        CHECK (lowCut.shownAt (placeOf (lowCut, "333 Hz")) == "333.00 Hz");

        // Every place a scan reads is found again
        for (const auto& text : gk::readValues (lowCut).texts)
            CHECK (lowCut.shownAt (placeOf (lowCut, text["text"])) == text["text"].get<std::string>());

        const auto beyond = gk::valueFor (lowCut, "5 kHz");
        CHECK_FALSE (beyond.ok);
        CHECK (beyond.problem.find ("It shows \"20.00 Hz\" at 0 and \"2.00 kHz\" at 1.") != std::string::npos);
        CHECK (beyond.data["lowest"] == "20.00 Hz");
        CHECK_FALSE (beyond.data.contains ("options"));

        // A unit the plugin does not show is not guessed at
        CHECK_FALSE (gk::valueFor (lowCut, "200 dB").ok);
    }

    SECTION ("a word at one end of a range of numbers")
    {
        CHECK (placeOf (highPass, "Off") < 0.02);
        CHECK (placeOf (highPass, "off") < 0.02);
        CHECK (highPass.shownAt (placeOf (highPass, "120 Hz")) == "120 Hz");
        CHECK (highPass.shownAt (placeOf (highPass, "600 Hz")) == "600 Hz");

        CHECK (ratio.shownAt (placeOf (ratio, "Inf")) == "Inf");
        CHECK (ratio.shownAt (placeOf (ratio, "4.0")) == "4.0");
        CHECK (ratio.shownAt (placeOf (ratio, "1.5")) == "1.5");

        CHECK (output.shownAt (placeOf (output, "-Inf dB")) == "-Inf dB");
        CHECK (output.shownAt (placeOf (output, "-6.0 dB")) == "-6.0dB");
        CHECK (output.shownAt (placeOf (output, "12.0dB")) == "12.0dB");
        // The minus sign a page writes
        CHECK (output.shownAt (placeOf (output, "\xE2\x88\x92" "10.5 dB")) == "-10.5dB");
        CHECK (output.shownAt (placeOf (output, "-10.5")) == "-10.5dB");
    }

    SECTION ("the names of modes, on a parameter that says it takes every value")
    {
        for (const auto* mode : { "Straight", "Dotted", "Triplets", "ms" })
            CHECK (timeMode.shownAt (placeOf (timeMode, mode)) == mode);

        // The middle of the stretch, not its edge
        CHECK (std::abs (placeOf (timeMode, "dotted") - 0.37) < 0.02);

        const auto unknown = gk::valueFor (timeMode, "Swing");
        CHECK_FALSE (unknown.ok);
        CHECK (unknown.problem == "The plugin has no place for \"Time Mode\" that it shows as \"Swing\". It shows only these: \"Straight\" \"Dotted\" \"Triplets\" \"ms\".");
        CHECK (unknown.data["options"] == json::array ({ "Straight", "Dotted", "Triplets", "ms" }));
    }

    SECTION ("milliseconds that become seconds")
    {
        CHECK (release.shownAt (placeOf (release, "250 ms")) == "250 ms");
        CHECK (release.shownAt (placeOf (release, "2.50 s")) == "2.50 s");
        CHECK (release.shownAt (placeOf (release, "0.25 s")) == "250 ms");
        CHECK (release.shownAt (placeOf (release, "1500 ms")) == "1.50 s");
    }

    SECTION ("a parameter that shows the same all the way")
    {
        CHECK (nothing.shownAt (placeOf (nothing, "-")) == "-");
        CHECK_FALSE (gk::valueFor (nothing, "3").ok);
    }

    SECTION ("a number from 0 to 1, a switch, and what is neither")
    {
        CHECK (placeOf (lowCut, 0.25) == 0.25);
        CHECK_FALSE (gk::valueFor (lowCut, 1.5).ok);
        CHECK_FALSE (gk::valueFor (lowCut, true).ok);
        CHECK_FALSE (gk::valueFor (lowCut, json::array()).ok);

        const auto onOff = parameter ("Bright", [] (double value) { return std::string (value < 0.5 ? "Off" : "On"); }, 2);
        CHECK (placeOf (onOff, true) == 1.0);
        CHECK (placeOf (onOff, "off") == 0.0);
        CHECK (placeOf (onOff, 0.7) == 1.0);

        const auto shape = parameter ("Shape", [] (double value) { return std::string (value < 0.25 ? "Sine" : value < 0.75 ? "Saw" : "Square"); }, 3);
        CHECK (placeOf (shape, "saw") == 0.5);
        const auto none = gk::valueFor (shape, "Noise");
        CHECK_FALSE (none.ok);
        CHECK (none.data["options"] == json::array ({ "Sine", "Saw", "Square" }));
    }

    SECTION ("the plugin's own answer is taken when what it then shows is what was asked")
    {
        auto helpful = lowCut;
        int asked = 0;
        helpful.valueForText = [&asked] (const std::string& text) -> std::optional<double>
        {
            ++asked;
            return text == "640 Hz" ? std::optional<double> (std::log (640.0 / 20.0) / std::log (100.0)) : std::optional<double> (0.0);
        };
        CHECK (helpful.shownAt (placeOf (helpful, "640 Hz")) == "640.00 Hz");
        CHECK (asked == 1);

        // An answer that shows something else is not believed, and the text is looked for
        CHECK (helpful.shownAt (placeOf (helpful, "1.25 kHz")) == "1.25 kHz");
    }
}

TEST_CASE ("what a scan keeps of a parameter's values")
{
    SECTION ("a number: eleven places from 0 to 1")
    {
        const auto read = gk::readValues (lowCut);
        CHECK (read.kind == "number");
        CHECK (read.steps == 0);
        CHECK (read.tells);
        REQUIRE (read.texts.size() == 11);
        CHECK (read.texts[0] == json { { "value", 0.0 }, { "text", "20.00 Hz" } });
        CHECK (read.texts[5] == json { { "value", 0.5 }, { "text", "200.00 Hz" } });
        CHECK (read.texts[10] == json { { "value", 1.0 }, { "text", "2.00 kHz" } });

        // A word at one end does not make a choice of a range of numbers
        CHECK (gk::readValues (highPass).kind == "number");
        CHECK (gk::readValues (highPass).texts[0]["text"] == "Off");
    }

    SECTION ("a few texts along the whole way are a choice, whatever the plugin says, each kept where it is shown")
    {
        const auto read = gk::readValues (timeMode);
        CHECK (read.kind == "choice");
        CHECK (read.steps == 4);
        CHECK (read.tells);
        REQUIRE (read.texts.size() == 4);
        CHECK (read.texts[0]["text"] == "Straight");
        CHECK (read.texts[3]["text"] == "ms");

        for (const auto& one : read.texts)
        {
            CHECK (timeMode.shownAt (one["value"].get<double>()) == one["text"].get<std::string>());
            CHECK (timeMode.shownAt (placeOf (timeMode, one["text"])) == one["text"].get<std::string>());
        }
    }

    SECTION ("what says of itself that it has a few places: each of them")
    {
        const auto shape = parameter ("Shape", [] (double value) { return std::string (value < 0.25 ? "Sine" : value < 0.75 ? "Saw" : "Square"); }, 3);
        const auto read = gk::readValues (shape);
        CHECK (read.kind == "choice");
        CHECK (read.steps == 3);
        CHECK (read.texts == json::array ({ { { "value", 0.0 }, { "text", "Sine" } }, { { "value", 0.5 }, { "text", "Saw" } }, { { "value", 1.0 }, { "text", "Square" } } }));

        const auto onOff = parameter ("Bright", [] (double value) { return std::string (value < 0.5 ? "Off" : "On"); }, 2);
        CHECK (gk::readValues (onOff).kind == "toggle");

        // More places than a list can hold: a number, with how many it has
        const auto fine = parameter ("Fine", [] (double value) { return printed ("%.0f", value * 127.0); }, 128);
        CHECK (gk::readValues (fine).kind == "number");
        CHECK (gk::readValues (fine).steps == 128);
        CHECK (gk::readValues (fine).texts.size() == 11);
    }

    SECTION ("one that shows the same all the way tells nothing")
    {
        const auto read = gk::readValues (nothing);
        CHECK_FALSE (read.tells);
        CHECK (read.kind == "number");
        CHECK (read.texts.size() == 11);
    }
}
