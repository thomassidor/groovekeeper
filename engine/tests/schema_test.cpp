// The protocol built into the engine reads, and holds made-up values the way packages/protocol/schema/examples.json
// says it should.
#include "schemas.h"

#include <catch2/catch_test_macros.hpp>

#include <fstream>

using json = nlohmann::json;

namespace
{
    json examples()
    {
        std::ifstream file (GK_PROTOCOL_EXAMPLES);
        REQUIRE (file.good());
        return json::parse (file);
    }
}

TEST_CASE ("the protocol built into the engine reads")
{
    const gk::Schemas schemas;
    CHECK (schemas.protocolVersion() == 2);
    CHECK (schemas.projectSchemaVersion() == 1);
    CHECK (schemas.hasCommand ("project.create"));
    CHECK_FALSE (schemas.hasCommand ("project.destroy"));
    CHECK (schemas.changesProject ("project.setTempo"));
    CHECK_FALSE (schemas.changesProject ("project.getState"));
    CHECK (gk::Schemas::source().find ("\"Groovekeeper protocol\"") != std::string_view::npos);
}

TEST_CASE ("command parameters are held against their schema, and the first problem says where")
{
    const gk::Schemas schemas;
    const auto all = examples();
    int fitting = 0, broken = 0;

    for (const auto& example : all.at ("params"))
    {
        const auto command = example.at ("command").get<std::string>();
        const auto problem = schemas.checkParams (command, example.at ("value"));
        INFO (command << ": " << example.value ("why", "fits") << (problem ? " -> " + problem->at + " " + problem->message : ""));

        if (example.at ("fits").get<bool>())
        {
            CHECK_FALSE (problem.has_value());
            ++fitting;
        }
        else
        {
            REQUIRE (problem.has_value());
            CHECK (problem->at == example.at ("at").get<std::string>());
            CHECK_FALSE (problem->message.empty());
            ++broken;
        }
    }

    CHECK (fitting >= 10);
    CHECK (broken >= 10);
}

TEST_CASE ("a project file is held against its schema")
{
    const gk::Schemas schemas;
    const auto all = examples();
    const auto good = all.at ("project");

    const auto problem = schemas.checkProject (good);
    INFO ((problem ? problem->at + " " + problem->message : std::string()));
    CHECK_FALSE (problem.has_value());

    for (const auto& change : all.at ("projectBroken"))
    {
        auto broken = good;
        broken[json::json_pointer (change.at ("set").get<std::string>())] = change.at ("to");
        const auto found = schemas.checkProject (broken);
        INFO (change.at ("why").get<std::string>() << (found ? " -> " + found->at + " " + found->message : ""));
        REQUIRE (found.has_value());
        CHECK (found->at == change.at ("at").get<std::string>());
    }

    CHECK (schemas.checkDefinition ("Track", good.at ("tracks").at (0)) == std::nullopt);
    CHECK (schemas.checkDefinition ("Track", json::object()).has_value());
}

TEST_CASE ("events and results have schemas too")
{
    const gk::Schemas schemas;
    CHECK_FALSE (schemas.checkEvent ("project.changed", { { "fromRevision", 1 }, { "revision", 2 }, { "patch", json::array() } }).has_value());
    CHECK (schemas.checkEvent ("project.changed", { { "revision", 2 } }).has_value());
    CHECK_FALSE (schemas.checkResult ("project.setBrief", { { "revision", 5 } }).has_value());
    CHECK (schemas.checkResult ("project.setBrief", { { "revision", "five" } }).has_value());
}
