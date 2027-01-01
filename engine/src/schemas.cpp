#include "schemas.h"

#include <nlohmann/json-schema.hpp>

#include <map>
#include <stdexcept>

extern const unsigned char gk_protocol_json[];
extern const std::size_t gk_protocol_json_size;

using json = nlohmann::json;
using nlohmann::json_schema::json_validator;

namespace gk
{

namespace
{
    // Keeps the first problem: one clear thing to fix is worth more to the sender than a list
    struct First : nlohmann::json_schema::basic_error_handler
    {
        void error (const json::json_pointer& pointer, const json& instance, const std::string& message) override
        {
            nlohmann::json_schema::basic_error_handler::error (pointer, instance, message);

            if (! problem)
                problem = SchemaProblem { pointer.to_string(), message };
        }

        std::optional<SchemaProblem> problem;
    };

    std::optional<SchemaProblem> check (const json_validator& validator, const json& value)
    {
        First handler;
        validator.validate (value, handler);
        return handler.problem;
    }

    // The longest text any command takes is a few thousand characters. One far longer is refused before the
    // validator sees it: a pattern is matched against a text whatever its length, and the matcher can go as deep
    // as the text is long, which ends the program.
    constexpr std::size_t longestText = 65536;

    std::optional<SchemaProblem> textTooLong (const json& value, const json::json_pointer& at)
    {
        const auto problem = [&] (const json::json_pointer& where)
        {
            return SchemaProblem { where.to_string(), "A text here is no longer than " + std::to_string (longestText) + " characters." };
        };

        if (value.is_string())
            return value.get_ref<const std::string&>().size() > longestText ? std::optional<SchemaProblem> (problem (at)) : std::nullopt;

        if (value.is_array())
        {
            for (std::size_t i = 0; i < value.size(); ++i)
                if (auto found = textTooLong (value[i], at / i))
                    return found;
        }
        else if (value.is_object())
        {
            for (const auto& [key, inner] : value.items())
            {
                if (key.size() > longestText)
                    return problem (at);

                if (auto found = textTooLong (inner, at / key))
                    return found;
            }
        }

        return std::nullopt;
    }
}

struct Schemas::Impl
{
    json protocol;
    std::map<std::string, json_validator> params, results, events, definitions;
    std::map<std::string, bool> changes;

    // A schema of the protocol with the definitions its $refs point at
    json_validator validatorFor (const json& schema) const
    {
        json_validator validator;
        validator.set_root_schema ({ { "$schema", "http://json-schema.org/draft-07/schema#" },
                                     { "definitions", protocol.at ("definitions") },
                                     { "allOf", json::array ({ schema }) } });
        return validator;
    }
};

Schemas::Schemas() : impl (std::make_unique<Impl>())
{
    try
    {
        impl->protocol = json::parse (source());

        for (const auto& [name, command] : impl->protocol.at ("commands").items())
        {
            impl->params.emplace (name, impl->validatorFor (command.at ("params")));
            impl->results.emplace (name, impl->validatorFor (command.at ("result")));
            impl->changes.emplace (name, command.at ("changes").get<bool>());
        }

        for (const auto& [name, event] : impl->protocol.at ("events").items())
            impl->events.emplace (name, impl->validatorFor (event.at ("params")));

        for (const auto& [name, definition] : impl->protocol.at ("definitions").items())
            impl->definitions.emplace (name, impl->validatorFor ({ { "$ref", "#/definitions/" + name } }));
    }
    catch (const std::exception& e)
    {
        throw std::runtime_error (std::string ("The protocol built into the engine can't be read: ") + e.what());
    }
}

Schemas::~Schemas() = default;

std::string_view Schemas::source()
{
    return { reinterpret_cast<const char*> (gk_protocol_json), gk_protocol_json_size };
}

int Schemas::protocolVersion() const        { return impl->protocol.at ("protocol").get<int>(); }
int Schemas::projectSchemaVersion() const   { return impl->protocol.at ("projectSchemaVersion").get<int>(); }

std::vector<std::string> Schemas::commands() const
{
    std::vector<std::string> names;

    for (const auto& entry : impl->changes)
        names.push_back (entry.first);

    return names;
}

bool Schemas::hasCommand (const std::string& name) const       { return impl->changes.count (name) != 0; }
bool Schemas::changesProject (const std::string& name) const   { return impl->changes.at (name); }

std::optional<SchemaProblem> Schemas::checkParams (const std::string& command, const json& params) const
{
    if (auto tooLong = textTooLong (params, json::json_pointer()))
        return tooLong;

    return check (impl->params.at (command), params);
}

std::optional<SchemaProblem> Schemas::checkResult (const std::string& command, const json& result) const
{
    return check (impl->results.at (command), result);
}

std::optional<SchemaProblem> Schemas::checkEvent (const std::string& event, const json& params) const
{
    return check (impl->events.at (event), params);
}

std::optional<SchemaProblem> Schemas::checkProject (const json& project) const
{
    return check (impl->definitions.at ("Project"), project);
}

std::optional<SchemaProblem> Schemas::checkDefinition (const std::string& name, const json& value) const
{
    return check (impl->definitions.at (name), value);
}

} // namespace gk
