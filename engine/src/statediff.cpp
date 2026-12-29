#include "statediff.h"

#include <algorithm>
#include <set>
#include <string>
#include <vector>

using json = nlohmann::json;

namespace gk
{

namespace
{
    std::string escaped (const std::string& key)
    {
        std::string out;

        for (const char c : key)
        {
            if (c == '~')
                out += "~0";
            else if (c == '/')
                out += "~1";
            else
                out += c;
        }

        return out;
    }

    bool listOfItemsWithIds (const json& list)
    {
        return std::all_of (list.begin(), list.end(), [] (const json& item) { return item.is_object() && item.contains ("id") && item["id"].is_string(); });
    }

    std::vector<std::string> idsOf (const json& list)
    {
        std::vector<std::string> ids;

        for (const auto& item : list)
            ids.push_back (item["id"].get<std::string>());

        return ids;
    }

    void diff (const json& from, const json& to, const std::string& path, json& ops)
    {
        if (from == to)
            return;

        if (from.is_object() && to.is_object())
        {
            for (const auto& [key, value] : from.items())
                if (! to.contains (key))
                    ops.push_back ({ { "op", "remove" }, { "path", path + "/" + escaped (key) } });

            for (const auto& [key, value] : to.items())
            {
                if (! from.contains (key))
                    ops.push_back ({ { "op", "add" }, { "path", path + "/" + escaped (key) }, { "value", value } });
                else
                    diff (from[key], value, path + "/" + escaped (key), ops);
            }

            return;
        }

        if (from.is_array() && to.is_array() && listOfItemsWithIds (from) && listOfItemsWithIds (to))
        {
            const auto before = idsOf (from), after = idsOf (to);
            const std::set<std::string> inBefore (before.begin(), before.end()), inAfter (after.begin(), after.end());

            // Ids are unique in a list. If one is not, or the items that stay have changed places, the list is
            // written anew: correct, only larger.
            std::vector<std::string> staying, stayed;
            std::copy_if (before.begin(), before.end(), std::back_inserter (staying), [&] (const auto& id) { return inAfter.count (id) != 0; });
            std::copy_if (after.begin(), after.end(), std::back_inserter (stayed), [&] (const auto& id) { return inBefore.count (id) != 0; });

            if (inBefore.size() == before.size() && inAfter.size() == after.size() && staying == stayed)
            {
                for (std::size_t i = before.size(); i-- > 0;)
                    if (inAfter.count (before[i]) == 0)
                        ops.push_back ({ { "op", "remove" }, { "path", path + "/" + std::to_string (i) } });

                for (std::size_t i = 0; i < after.size(); ++i)
                    if (inBefore.count (after[i]) == 0)
                        ops.push_back ({ { "op", "add" }, { "path", path + "/" + std::to_string (i) }, { "value", to[i] } });

                for (std::size_t i = 0; i < after.size(); ++i)
                {
                    if (inBefore.count (after[i]) == 0)
                        continue;

                    const auto old = std::find (before.begin(), before.end(), after[i]) - before.begin();
                    diff (from[static_cast<std::size_t> (old)], to[i], path + "/" + std::to_string (i), ops);
                }

                return;
            }
        }

        ops.push_back ({ { "op", "replace" }, { "path", path }, { "value", to } });
    }
}

json diffState (const json& from, const json& to)
{
    json ops = json::array();
    diff (from, to, "", ops);
    return ops;
}

} // namespace gk
