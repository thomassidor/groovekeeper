// The difference between two project states leads from one to the other, and stays small.
#include "statediff.h"

#include <catch2/catch_test_macros.hpp>

#include <random>

using json = nlohmann::json;

namespace
{
    json item (int n, int value)
    {
        return { { "id", "itm_" + std::to_string (n) }, { "value", value }, { "inner", json::array ({ { { "id", "in_" + std::to_string (n) }, { "x", value } } }) } };
    }

    // A made-up state: scalars, a list of items with ids (and such a list inside each), a list of plain numbers
    json randomState (std::mt19937& random, const json& like)
    {
        json state = like;
        std::uniform_int_distribution<int> small (0, 9);

        if (small (random) < 3)
            state["name"] = "name " + std::to_string (small (random));

        if (small (random) < 2)
            state["a/b~c"] = small (random);
        else if (small (random) < 2)
            state.erase ("a/b~c");

        if (small (random) < 3)
            state["numbers"] = json::array ({ small (random), small (random) });

        auto& items = state["items"];

        for (int round = 0; round < 3; ++round)
        {
            const int what = small (random);

            if (what < 3 && ! items.empty())
                items.erase (items.begin() + (small (random) % static_cast<int> (items.size())));
            else if (what < 6)
                items.insert (items.begin() + (items.empty() ? 0 : small (random) % (static_cast<int> (items.size()) + 1)), item (static_cast<int> (random() % 100000), small (random)));
            else if (what < 8 && ! items.empty())
                items[static_cast<std::size_t> (small (random)) % items.size()]["value"] = small (random);
            else if (what == 8 && ! items.empty())
                items[static_cast<std::size_t> (small (random)) % items.size()]["inner"].push_back ({ { "id", "in_x" + std::to_string (random() % 100000) }, { "x", 1 } });
            else if (what == 9 && items.size() > 1)
                std::swap (items[0], items[items.size() - 1]);
        }

        return state;
    }
}

TEST_CASE ("a difference leads from one state to the other, whatever changed")
{
    std::mt19937 random (20261228);
    json state = { { "name", "start" }, { "items", json::array ({ item (1, 1), item (2, 2), item (3, 3) }) }, { "numbers", json::array ({ 1, 2 }) } };

    for (int round = 0; round < 2000; ++round)
    {
        const auto next = randomState (random, state);
        const auto forward = gk::diffState (state, next), back = gk::diffState (next, state);
        INFO ("round " << round << "\nfrom " << state.dump() << "\nto   " << next.dump() << "\nby   " << forward.dump());
        REQUIRE (state.patch (forward) == next);
        REQUIRE (next.patch (back) == state);
        state = next;
    }
}

TEST_CASE ("taking one item out of a long list is one step, not a rewrite of the rest")
{
    json list = json::array();

    for (int i = 0; i < 500; ++i)
        list.push_back (item (i, i));

    const json before = { { "items", list } };
    auto after = before;
    after["items"].erase (after["items"].begin() + 2);

    const auto patch = gk::diffState (before, after);
    REQUIRE (patch.size() == 1);
    CHECK (patch[0] == json ({ { "op", "remove" }, { "path", "/items/2" } }));

    // One changed field deep inside is one step too
    auto changed = before;
    changed["items"][400]["inner"][0]["x"] = -1;
    CHECK (gk::diffState (before, changed) == json::array ({ { { "op", "replace" }, { "path", "/items/400/inner/0/x" }, { "value", -1 } } }));

    CHECK (gk::diffState (before, before).empty());
}

TEST_CASE ("items that change places, and lists without ids, are written anew")
{
    const json before = { { "items", json::array ({ item (1, 1), item (2, 2) }) }, { "numbers", json::array ({ 1, 2, 3 }) } };
    auto after = before;
    std::swap (after["items"][0], after["items"][1]);
    after["numbers"] = json::array ({ 1, 3 });

    const auto patch = gk::diffState (before, after);
    CHECK (before.patch (patch) == after);
    CHECK (patch.size() == 2);
}
