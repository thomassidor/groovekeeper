// The difference between two states of a project, as a JSON Patch (RFC 6902).
//
// A list whose items all carry an "id" (tracks, clips, parts...) is compared by id: taking one item out is one
// "remove", not a rewrite of every item behind it. Patches stay small, and they say what really changed.
#pragma once

#include <nlohmann/json.hpp>

namespace gk
{

/// A patch that turns `from` into `to`: `from.patch (diffState (from, to)) == to`.
nlohmann::json diffState (const nlohmann::json& from, const nlohmann::json& to);

} // namespace gk
