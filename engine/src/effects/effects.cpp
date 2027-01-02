#include "effect.h"
#include "bus_compressor.h"
#include "compressor.h"
#include "de_esser.h"
#include "eq.h"
#include "gate.h"
#include "glitch.h"
#include "delay.h"
#include "limiter.h"
#include "reverb.h"
#include "saturation.h"
#include "stereo_width.h"
#include "sweep.h"

#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace gk
{

using nlohmann::json;

Parameters::Parameters (const json& effect, const json& values) : type (effect.value ("type", std::string ("?")))
{
    for (const auto& table : effect.at ("parameters"))
    {
        Value one;
        one.id = table.at ("id").get<std::string>();
        const auto kind = table.at ("kind").get<std::string>();
        const auto found = values.is_object() ? values.find (one.id) : values.end();
        const auto given = found != values.end();

        if (kind == "number")
        {
            const auto usual = table.at ("default").get<double>();
            auto value = given && found->is_number() ? found->get<double>() : usual;

            if (! std::isfinite (value))
                value = usual;

            if (table.contains ("values"))
            {
                // The nearest of the values it takes
                auto nearest = table["values"].front().get<double>();

                for (const auto& option : table["values"])
                    if (std::abs (option.get<double>() - value) < std::abs (nearest - value))
                        nearest = option.get<double>();

                one.number = one.min = one.max = nearest;
            }
            else
            {
                one.min = table.at ("min").get<double>();
                one.max = table.at ("max").get<double>();
                one.glides = table.value ("automatable", true);
                one.number = std::clamp (value, one.min, one.max);
            }
        }
        else if (kind == "toggle")
        {
            one.kind = Kind::toggle;
            one.on = given && found->is_boolean() ? found->get<bool>() : table.at ("default").get<bool>();
        }
        else if (kind == "choice")
        {
            const auto& choices = table.at ("choices");
            one.kind = Kind::choice;
            one.choice = given && found->is_string() && std::find (choices.begin(), choices.end(), *found) != choices.end() ? found->get<std::string>()
                                                                                                                                : table.at ("default").get<std::string>();
        }
        else
        {
            // Which track an effect listens to is the host's to read, not the effect's
            continue;
        }

        all.push_back (std::move (one));
    }

    std::sort (all.begin(), all.end(), [] (const Value& a, const Value& b) { return a.id < b.id; });
}

const Parameters::Value& Parameters::value (std::string_view id, Kind kind) const
{
    const auto found = std::lower_bound (all.begin(), all.end(), id, [] (const Value& one, std::string_view wanted) { return std::string_view (one.id) < wanted; });

    // Asking for a parameter that is not there, or as something it is not, is a fault in the effect, not in the project
    if (found == all.end() || std::string_view (found->id) != id)
        throw std::logic_error ("The effect " + type + " has no parameter " + std::string (id) + ".");

    if (found->kind != kind)
        throw std::logic_error ("The parameter " + std::string (id) + " is not a " + (kind == Kind::number ? "number" : kind == Kind::toggle ? "toggle" : "choice") + ".");

    found->asked = true;
    return *found;
}

double Parameters::number (std::string_view id) const               { return value (id, Kind::number).number; }
bool Parameters::on (std::string_view id) const                     { return value (id, Kind::toggle).on; }
const std::string& Parameters::choice (std::string_view id) const   { return value (id, Kind::choice).choice; }

int Parameters::indexOf (std::string_view id) const
{
    for (std::size_t i = 0; i < all.size(); ++i)
        if (all[i].id == id && all[i].kind == Kind::number)
            return static_cast<int> (i);

    return -1;
}

void Parameters::put (int index, double value)
{
    if (index < 0 || index >= static_cast<int> (all.size()) || ! std::isfinite (value))
        return;

    auto& one = all[static_cast<std::size_t> (index)];

    if (one.kind == Kind::number)
        one.number = std::clamp (value, one.min, one.max);
}

double Parameters::numberAt (int index) const
{
    return index >= 0 && index < size() && all[static_cast<std::size_t> (index)].kind == Kind::number ? all[static_cast<std::size_t> (index)].number : 0.0;
}

bool Parameters::glides (int index) const
{
    return index >= 0 && index < size() && all[static_cast<std::size_t> (index)].glides;
}

std::set<std::string> Parameters::asked() const
{
    std::set<std::string> ids;

    for (const auto& one : all)
        if (one.asked)
            ids.insert (one.id);

    return ids;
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

    if (type == "glitch")
        return std::make_unique<Glitch>();

    if (type == "sweep")
        return std::make_unique<Sweep>();

    return nullptr;
}

} // namespace gk
