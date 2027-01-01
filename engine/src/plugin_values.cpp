#include "plugin_values.h"

#include <algorithm>
#include <cmath>
#include <vector>

namespace gk
{
namespace
{
    using nlohmann::json;

    std::string trimmed (const std::string& text)
    {
        const auto space = [] (char c) { return c == ' ' || c == '\t' || c == '\r' || c == '\n'; };
        std::size_t from = 0, to = text.size();

        while (from < to && space (text[from]))
            ++from;

        while (to > from && space (text[to - 1]))
            --to;

        return text.substr (from, to - from);
    }

    // Letters of the plain alphabet only: what a plugin shows is compared without regard to their case
    std::string lower (std::string text)
    {
        for (auto& c : text)
            if (c >= 'A' && c <= 'Z')
                c = static_cast<char> (c - 'A' + 'a');

        return text;
    }

    bool sameText (const std::string& a, const std::string& b)
    {
        return lower (trimmed (a)) == lower (trimmed (b));
    }

    // The minus sign a page writes is the hyphen a plugin writes
    std::string plainMinus (std::string text)
    {
        static const std::string minus = "\xE2\x88\x92";

        for (auto at = text.find (minus); at != std::string::npos; at = text.find (minus, at + 1))
            text.replace (at, minus.size(), "-");

        return text;
    }

    // The number a text starts with, and what follows it: "-7.2 dB" is -7.2 and "dB"
    struct Read
    {
        bool number = false;
        double value = 0;
        std::string unit;
    };

    Read readNumber (const std::string& given)
    {
        const auto text = trimmed (given);
        const auto digit = [&] (std::size_t i) { return i < text.size() && text[i] >= '0' && text[i] <= '9'; };
        std::size_t at = 0;
        bool negative = false;

        if (at < text.size() && (text[at] == '-' || text[at] == '+'))
            negative = text[at++] == '-';

        if (! (digit (at) || (at < text.size() && text[at] == '.' && digit (at + 1))))
            return {};

        double value = 0;

        while (digit (at))
            value = value * 10.0 + (text[at++] - '0');

        if (at < text.size() && text[at] == '.')
        {
            ++at;

            for (double place = 0.1; digit (at); place /= 10.0)
                value += (text[at++] - '0') * place;
        }

        return { true, negative ? -value : value, trimmed (text.substr (at)) };
    }

    // The number in the unit's base, where the unit says thousands or thousandths: "2.00 kHz" is 2000 and "15 ms" is
    // 0.015. A plugin that shows "20 Hz" at one end and "2.00 kHz" at the other then rises all the way.
    double inBase (const Read& read)
    {
        const auto unit = lower (read.unit);

        if (unit == "khz")
            return read.value * 1000.0;

        if (unit == "ms" || unit == "msec")
            return read.value / 1000.0;

        return read.value;
    }

    // The unit with those brought to one: "hz" for Hz and kHz, "s" for s and ms
    std::string unitKind (const Read& read)
    {
        const auto unit = lower (read.unit);

        if (unit == "khz")
            return "hz";

        if (unit == "ms" || unit == "msec" || unit == "sec")
            return "s";

        return unit;
    }

    // What a parameter shows at each hundredth of its way
    constexpr int lastPlace = 100;

    std::vector<std::string> shownAlong (const ShownParameter& parameter)
    {
        std::vector<std::string> along;
        along.reserve (lastPlace + 1);

        for (int i = 0; i <= lastPlace; ++i)
            along.push_back (trimmed (parameter.shownAt (i / static_cast<double> (lastPlace))));

        return along;
    }

    // Each text once, in the order it first comes, up to `most` of them
    std::vector<std::string> distinctOf (const std::vector<std::string>& along, std::size_t most)
    {
        std::vector<std::string> distinct;

        for (const auto& text : along)
            if (std::find (distinct.begin(), distinct.end(), text) == distinct.end())
            {
                distinct.push_back (text);

                if (distinct.size() > most)
                    break;
            }

        return distinct;
    }

    // As many texts as a choice may have when it is read off a parameter that says it takes every value
    constexpr std::size_t mostChoices = 24;
}

WantedValue valueFor (const ShownParameter& parameter, const json& wanted)
{
    const auto steps = parameter.steps;
    const auto& name = parameter.name;
    const auto no = [] (const std::string& why, json data = json::object()) { return WantedValue { false, 0, why, std::move (data) }; };
    const auto yes = [] (double value) { return WantedValue { true, std::clamp (value, 0.0, 1.0), {}, {} }; };
    const auto shown = [&] (double value) { return trimmed (parameter.shownAt (std::clamp (value, 0.0, 1.0))); };
    const auto bare = [&] (double value) { return parameter.bareAt ? trimmed (parameter.bareAt (std::clamp (value, 0.0, 1.0))) : shown (value); };
    const auto example = shown (parameter.defaultValue);

    if (wanted.is_boolean())
        return steps == 2 ? yes (wanted.get<bool>() ? 1.0 : 0.0)
                          : no ("\"" + name + "\" is not a switch. Give a number from 0 to 1, or the text the plugin shows for the value that is wanted, such as \"" + example + "\".");

    if (wanted.is_number())
    {
        const auto value = wanted.get<double>();

        if (! (value >= 0.0 && value <= 1.0))
            return no ("A third-party plugin's parameter goes from 0 to 1. For a value in its own unit, give the text the plugin shows for it, such as \"" + example + "\".",
                       { { "min", 0 }, { "max", 1 } });

        return yes (steps >= 2 ? std::round (value * (steps - 1)) / (steps - 1) : value);
    }

    if (! wanted.is_string())
        return no ("\"" + name + "\" takes a number from 0 to 1, or the text the plugin shows for the value that is wanted, such as \"" + example + "\".");

    const auto text = trimmed (plainMinus (wanted.get<std::string>()));

    // One of a few places: the one the plugin shows this text for
    if (steps >= 2 && steps <= 64)
    {
        auto options = json::array();

        for (int i = 0; i < steps; ++i)
        {
            const auto value = i / (steps - 1.0);
            const auto there = shown (value);

            if (sameText (there, text) || sameText (bare (value), text))
                return yes (value);

            options.push_back (there);
        }

        return no ("\"" + name + "\" has no \"" + text + "\".", { { "options", options } });
    }

    // Every value from 0 to 1, as the plugin says. What it shows along the way says where the text is.
    const auto along = shownAlong (parameter);
    const auto& lowest = along.front();
    const auto& highest = along.back();
    const auto place = [] (int i) { return i / static_cast<double> (lastPlace); };

    const auto notThere = [&]
    {
        json data = { { "lowest", lowest }, { "highest", highest } };
        auto message = "The plugin has no place for \"" + name + "\" that it shows as \"" + text + "\". ";

        // A parameter that shows only a few texts is a choice in all but name: every one of them is said
        if (const auto distinct = distinctOf (along, mostChoices); distinct.size() <= mostChoices)
        {
            data["options"] = distinct;
            message += "It shows only these:";

            for (const auto& one : distinct)
                message += " \"" + one + "\"";

            message += ".";
        }
        else
        {
            message += "It shows \"" + lowest + "\" at 0 and \"" + highest + "\" at 1.";
        }

        return no (message, std::move (data));
    };

    const auto asked = readNumber (text);
    const auto target = inBase (asked);
    const auto kind = unitKind (asked);   // empty: the number alone was given

    const auto fits = [&] (double value, double tolerance)
    {
        if (! (value >= 0.0 && value <= 1.0))
            return false;

        const auto there = readNumber (shown (value));
        return there.number && std::abs (inBase (there) - target) <= tolerance && (kind.empty() || unitKind (there) == kind);
    };

    // A number: the plugin's own answer first, with the unit and without, when what it then shows is what was asked
    if (asked.number && parameter.valueForText)
    {
        const auto low = readNumber (lowest), high = readNumber (highest);
        const auto tolerance = std::max ({ 0.01 * std::abs (target), low.number && high.number ? 0.005 * std::abs (inBase (high) - inBase (low)) : 0.0, 1.0e-9 });

        for (const auto& form : { text, trimmed (text.substr (0, text.size() - asked.unit.size())) })
            if (const auto value = parameter.valueForText (form); value && fits (*value, tolerance))
                return yes (*value);
    }

    // The text as the plugin shows it, a number or not ("Off", "Inf", the name of a mode): the middle of the first
    // stretch along which it shows it
    {
        const auto showsIt = [&] (int i) { return sameText (along[static_cast<std::size_t> (i)], text) || sameText (bare (place (i)), text); };

        for (int i = 0; i <= lastPlace; ++i)
            if (showsIt (i))
            {
                int j = i;

                while (j < lastPlace && showsIt (j + 1))
                    ++j;

                return yes ((place (i) + place (j)) / 2.0);
            }
    }

    if (! asked.number)
        return notThere();

    // A number the plugin did not show at any of those places: it is looked for along each stretch of numbers in
    // one unit, which finds it where what the plugin shows rises or falls all the way along that stretch
    std::vector<Read> numbers;
    numbers.reserve (along.size());

    for (const auto& one : along)
        numbers.push_back (readNumber (one));

    for (int i = 0; i <= lastPlace;)
    {
        const auto& first = numbers[static_cast<std::size_t> (i)];

        if (! first.number || (! kind.empty() && unitKind (first) != kind))
        {
            ++i;
            continue;
        }

        const auto runKind = unitKind (first);
        int j = i;

        while (j < lastPlace && numbers[static_cast<std::size_t> (j + 1)].number && unitKind (numbers[static_cast<std::size_t> (j + 1)]) == runKind)
            ++j;

        if (j > i)
        {
            const auto a = place (i), b = place (j);
            const auto from = inBase (first), to = inBase (numbers[static_cast<std::size_t> (j)]);
            const auto tolerance = std::max ({ 0.01 * std::abs (target), 0.005 * std::abs (to - from), 1.0e-9 });

            if (target >= std::min (from, to) - tolerance && target <= std::max (from, to) + tolerance)
            {
                const bool rising = to >= from;
                const auto numberAt = [&] (double value) { return inBase (readNumber (shown (value))); };

                const auto firstWhere = [&] (const std::function<bool (double)>& reached)
                {
                    if (reached (a))
                        return a;

                    if (! reached (b))
                        return b;

                    double before = a, at = b;

                    for (int n = 0; n < 40; ++n)
                    {
                        const auto middle = (before + at) / 2.0;
                        (reached (middle) ? at : before) = middle;
                    }

                    return at;
                };

                // The stretch over which the plugin shows this number, and its middle
                const auto start = firstWhere ([&] (double value) { return rising ? numberAt (value) >= target : numberAt (value) <= target; });
                const auto end = firstWhere ([&] (double value) { return rising ? numberAt (value) > target : numberAt (value) < target; });

                for (const auto value : { (start + end) / 2.0, start, end })
                    if (fits (value, tolerance))
                        return yes (value);
            }
        }

        i = j + 1;
    }

    return notThere();
}

ReadValues readValues (const ShownParameter& parameter)
{
    ReadValues read;
    const auto shown = [&] (double value) { return trimmed (parameter.shownAt (std::clamp (value, 0.0, 1.0))); };
    const auto entry = [] (double value, const std::string& text) { return json { { "value", value }, { "text", text } }; };

    // What says of itself that it has a few places
    if (parameter.steps >= 2 && parameter.steps <= 64)
    {
        read.kind = parameter.steps == 2 ? "toggle" : "choice";
        read.steps = parameter.steps;
        read.tells = false;

        for (int i = 0; i < parameter.steps; ++i)
        {
            const auto value = i / (parameter.steps - 1.0);
            read.texts.push_back (entry (value, shown (value)));
            read.tells = read.tells || read.texts.back()["text"] != read.texts.front()["text"];
        }

        return read;
    }

    const auto along = shownAlong (parameter);
    const auto distinct = distinctOf (along, mostChoices);
    read.tells = distinct.size() >= 2;

    // A few texts along the whole way: a choice, whatever the plugin says. Each is kept with the middle of the
    // first stretch along which the plugin shows it.
    if (distinct.size() >= 2 && distinct.size() <= mostChoices)
    {
        read.kind = "choice";
        read.steps = static_cast<int> (distinct.size());

        for (const auto& text : distinct)
        {
            const auto first = static_cast<int> (std::find (along.begin(), along.end(), text) - along.begin());
            int last = first;

            while (last < lastPlace && along[static_cast<std::size_t> (last + 1)] == text)
                ++last;

            read.texts.push_back (entry ((first + last) / (2.0 * lastPlace), text));
        }

        return read;
    }

    read.kind = "number";
    read.steps = std::max (0, parameter.steps);

    for (int i = 0; i <= 10; ++i)
        read.texts.push_back (entry (i / 10.0, along[static_cast<std::size_t> (i * 10)]));

    return read;
}
}
