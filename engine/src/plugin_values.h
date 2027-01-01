#pragma once

#include <nlohmann/json.hpp>

#include <functional>
#include <optional>
#include <string>

namespace gk
{
/**
    What is known of one parameter of a third-party plugin without holding the plugin: what it shows along its way
    from 0 to 1. The way from a text back to a value is found from this alone, so it can be tried with parameters
    that are made up.
*/
struct ShownParameter
{
    std::string name;

    /** How many places it says it has. 0: every value from 0 to 1. */
    int steps = 0;

    double defaultValue = 0.0;

    /** What the plugin shows at a value from 0 to 1, with its unit. */
    std::function<std::string (double)> shownAt;

    /** The same as the plugin gives it, before a unit it names apart is added. Left out: as shownAt. */
    std::function<std::string (double)> bareAt;

    /** The plugin's own answer to "which value shows this text". Left out, or no answer: it is looked for. */
    std::function<std::optional<double> (const std::string&)> valueForText;
};

struct WantedValue
{
    bool ok = false;
    double value = 0;
    std::string problem;
    nlohmann::json data = nlohmann::json::object();
};

/**
    Where a parameter has to stand for what is asked: a number from 0 to 1, true or false for a switch, or the text
    the plugin shows for the value that is wanted ("-6.0 dB", "1.2 kHz", "Off", the name of a mode).
*/
WantedValue valueFor (const ShownParameter& parameter, const nlohmann::json& wanted);

/** What a scan keeps of a parameter's values. */
struct ReadValues
{
    /** "toggle", "choice" or "number", as the protocol's ProfileParameter has it. */
    std::string kind;
    int steps = 0;

    /** The protocol's ParameterText of some values, lowest first: every place of a choice, eleven of a number. */
    nlohmann::json texts = nlohmann::json::array();

    /** false: it shows the same all the way, so there is nothing to choose. */
    bool tells = true;
};

/**
    Reads what a parameter shows. One that says it takes every value and yet shows only a few texts along the way
    (the names of modes, note lengths, a handful of ratios) is read as the choice it is, with each of them.
*/
ReadValues readValues (const ShownParameter& parameter);
}
