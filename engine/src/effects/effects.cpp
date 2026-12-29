#include "effect.h"
#include "bus_compressor.h"
#include "compressor.h"
#include "de_esser.h"
#include "eq.h"
#include "gate.h"
#include "delay.h"
#include "limiter.h"
#include "reverb.h"
#include "saturation.h"
#include "stereo_width.h"

#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace gk
{

using nlohmann::json;

Parameters::Parameters (const json& e, const json& v) : effect (e), values (v) {}

const json& Parameters::row (const std::string& id, const char* kind) const
{
    for (const auto& one : effect.at ("parameters"))
        if (one.at ("id") == id)
        {
            // Asking for a parameter as something it is not is a fault in the effect, not in the project
            if (one.at ("kind") != kind)
                throw std::logic_error ("The parameter " + id + " is not a " + kind + ".");

            read.insert (id);
            return one;
        }

    throw std::logic_error ("The effect " + effect.value ("type", std::string ("?")) + " has no parameter " + id + ".");
}

double Parameters::number (const std::string& id) const
{
    const auto& table = row (id, "number");
    const auto found = values.is_object() ? values.find (id) : values.end();
    auto value = found != values.end() && found->is_number() ? found->get<double>() : table.at ("default").get<double>();

    if (! std::isfinite (value))
        value = table.at ("default").get<double>();

    if (table.contains ("values"))
    {
        // The nearest of the values it takes
        auto nearest = table["values"].front().get<double>();

        for (const auto& option : table["values"])
            if (std::abs (option.get<double>() - value) < std::abs (nearest - value))
                nearest = option.get<double>();

        return nearest;
    }

    return std::clamp (value, table.at ("min").get<double>(), table.at ("max").get<double>());
}

bool Parameters::on (const std::string& id) const
{
    const auto& table = row (id, "toggle");
    const auto found = values.is_object() ? values.find (id) : values.end();
    return found != values.end() && found->is_boolean() ? found->get<bool>() : table.at ("default").get<bool>();
}

std::string Parameters::choice (const std::string& id) const
{
    const auto& table = row (id, "choice");
    const auto found = values.is_object() ? values.find (id) : values.end();
    const auto& choices = table.at ("choices");

    if (found != values.end() && found->is_string() && std::find (choices.begin(), choices.end(), *found) != choices.end())
        return found->get<std::string>();

    return table.at ("default").get<std::string>();
}

std::unique_ptr<Effect> makeEffect (const std::string& type)
{
    if (type == "eq")
        return std::make_unique<Eq>();

    if (type == "compressor")
        return std::make_unique<Compressor>();

    if (type == "gate")
        return std::make_unique<Gate>();

    if (type == "deEsser")
        return std::make_unique<DeEsser>();

    if (type == "busCompressor")
        return std::make_unique<BusCompressor>();

    if (type == "stereoWidth")
        return std::make_unique<StereoWidth>();

    if (type == "saturation")
        return std::make_unique<Saturation>();

    if (type == "limiter")
        return std::make_unique<Limiter>();

    if (type == "reverb")
        return std::make_unique<Reverb>();

    if (type == "delay")
        return std::make_unique<Delay>();

    return nullptr;
}

} // namespace gk
