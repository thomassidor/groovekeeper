// The protocol's schemas inside the engine. They come from packages/protocol/schema/protocol.json, built into the
// program: the same file the TypeScript types are generated from.
#pragma once

#include <nlohmann/json.hpp>

#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace gk
{

struct SchemaProblem
{
    std::string at;        // a JSON pointer into the value that was checked; empty for the value itself
    std::string message;
};

class Schemas
{
public:
    /// Throws std::runtime_error if the built-in protocol can't be read. That is a broken build, not bad input.
    Schemas();
    ~Schemas();

    int protocolVersion() const;
    int projectSchemaVersion() const;
    std::vector<std::string> commands() const;
    bool hasCommand (const std::string& name) const;
    bool changesProject (const std::string& name) const;

    /// nullopt: the value fits. Otherwise the first thing that doesn't, and where.
    std::optional<SchemaProblem> checkParams (const std::string& command, const nlohmann::json& params) const;
    std::optional<SchemaProblem> checkResult (const std::string& command, const nlohmann::json& result) const;
    std::optional<SchemaProblem> checkEvent (const std::string& event, const nlohmann::json& params) const;
    std::optional<SchemaProblem> checkProject (const nlohmann::json& project) const;
    /// Against one of the protocol's definitions, such as "Track".
    std::optional<SchemaProblem> checkDefinition (const std::string& name, const nlohmann::json& value) const;

    /// The protocol file as it was built in.
    static std::string_view source();

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace gk
