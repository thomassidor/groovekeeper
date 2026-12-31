#include "plugin_library.h"

#include <algorithm>
#include <chrono>
#include <fstream>

namespace gk
{

using json = nlohmann::json;
namespace fs = std::filesystem;

namespace
{
    const int version = 2;   // 2: with what was read of the parameters, and what the user said

    fs::path pathOf (const std::string& utf8)
    {
        return fs::path (std::u8string (utf8.begin(), utf8.end()));
    }
}

PluginLibrary::PluginLibrary (fs::path file) : path (std::move (file))
{
    if (path.empty())
        return;

    std::ifstream in (path, std::ios::binary);
    const auto read = in ? json::parse (in, nullptr, false) : json();

    if (! read.is_object() || read.value ("version", 0) != version)
        return;

    try
    {
        for (const auto& [name, entry] : read.at ("files").items())
        {
            File one { entry.at ("stamp").get<std::string>(), {} };

            for (const auto& plugin : entry.at ("plugins"))
            {
                if (! plugin.at ("parameters").is_array())
                    throw json::other_error::create (0, "parameters", &plugin);

                one.plugins.push_back ({ plugin.at ("id").get<std::string>(), plugin.at ("name").get<std::string>(), plugin.at ("maker").get<std::string>(),
                                         plugin.at ("description").get<std::string>(), plugin.at ("parameters") });
            }

            files[name] = std::move (one);
        }

        for (const auto& [name, entry] : read.at ("blocked").items())
            blocked[name] = { entry.at ("stamp").get<std::string>(), entry.at ("reason").get<std::string>(), entry.at ("since").get<std::string>() };

        for (const auto& [id, entry] : read.at ("choices").items())
            choices[id] = { entry.at ("aiMayUse").get<bool>(), entry.at ("matters").get<std::map<std::string, bool>>(),
                            entry.value ("learned", json()), entry.value ("learnedStamp", std::string()), entry.value ("aiMayLook", false),
                            entry.value ("words", std::string()), entry.value ("parameterWords", std::map<std::string, std::string>()) };
    }
    catch (const json::exception&)
    {
        // Half a library is worse than none: a scan fills it again
        files.clear();
        blocked.clear();
        choices.clear();
    }
}

const PluginLibrary::Found* PluginLibrary::find (const std::string& id) const
{
    for (const auto& [name, file] : files)
        for (const auto& plugin : file.plugins)
            if (plugin.id == id)
                return &plugin;

    return nullptr;
}

bool PluginLibrary::aiMayUse (const std::string& id) const
{
    const auto found = choices.find (id);
    return found != choices.end() && found->second.aiMayUse && find (id) != nullptr;
}

bool PluginLibrary::aiMayLook (const std::string& id) const
{
    const auto found = choices.find (id);
    return found != choices.end() && found->second.aiMayLook && find (id) != nullptr;
}

bool PluginLibrary::letLook (const std::string& id, bool mayLook)
{
    if (find (id) == nullptr)
        return false;

    choices[id].aiMayLook = mayLook;
    return true;
}

bool PluginLibrary::say (const std::string& id, const std::optional<std::string>& whole, const std::map<std::string, std::string>& ofParameters, std::string& unknown)
{
    const auto* plugin = find (id);

    if (plugin == nullptr)
        return false;

    for (const auto& [parameterId, words] : ofParameters)
        if (std::none_of (plugin->parameters.begin(), plugin->parameters.end(), [&] (const json& parameter) { return parameter.value ("id", std::string()) == parameterId; }))
        {
            unknown = parameterId;
            return false;
        }

    auto& choice = choices[id];

    if (whole)
        choice.words = *whole;

    for (const auto& [parameterId, words] : ofParameters)
    {
        if (words.empty())
            choice.parameterWords.erase (parameterId);
        else
            choice.parameterWords[parameterId] = words;
    }

    return true;
}

std::optional<json> PluginLibrary::profile (const std::string& id) const
{
    const auto* plugin = find (id);

    if (plugin == nullptr)
        return {};

    const auto chosen = choices.find (id);
    auto parameters = plugin->parameters;

    if (chosen != choices.end())
        for (auto& parameter : parameters)
        {
            const auto parameterId = parameter.value ("id", std::string());

            if (const auto said = chosen->second.matters.find (parameterId); said != chosen->second.matters.end())
                parameter["matters"] = said->second;

            if (const auto words = chosen->second.parameterWords.find (parameterId); words != chosen->second.parameterWords.end())
                parameter["words"] = words->second;
        }

    json profile = { { "plugin", plugin->id }, { "name", plugin->name }, { "maker", plugin->maker }, { "aiMayUse", chosen != choices.end() && chosen->second.aiMayUse },
                     { "aiMayLook", chosen != choices.end() && chosen->second.aiMayLook }, { "parameters", std::move (parameters) } };

    if (chosen != choices.end() && ! chosen->second.words.empty())
        profile["words"] = chosen->second.words;

    if (chosen != choices.end() && chosen->second.learned.is_object())
    {
        profile["learned"] = chosen->second.learned;
        profile["learned"]["stale"] = chosen->second.learnedStamp != stampWhereFound (id);
    }

    return profile;
}

std::string PluginLibrary::stampWhereFound (const std::string& id) const
{
    for (const auto& [name, file] : files)
        for (const auto& plugin : file.plugins)
            if (plugin.id == id)
                return file.stamp;

    return {};
}

bool PluginLibrary::learn (const std::string& id, const json& learned, std::string& unknown)
{
    const auto* plugin = find (id);

    if (plugin == nullptr)
        return false;

    if (learned.is_object())
        for (const auto& one : learned.value ("parameters", json::array()))
        {
            const auto parameterId = one.value ("id", std::string());

            if (std::none_of (plugin->parameters.begin(), plugin->parameters.end(), [&] (const json& parameter) { return parameter.value ("id", std::string()) == parameterId; }))
            {
                unknown = parameterId;
                return false;
            }
        }

    auto& choice = choices[id];
    choice.learned = learned.is_object() ? learned : json();

    if (choice.learned.is_object())
        choice.learned.erase ("stale");   // the engine's own to say

    choice.learnedStamp = learned.is_object() ? stampWhereFound (id) : std::string();
    return true;
}

bool PluginLibrary::choose (const std::string& id, std::optional<bool> mayUse, const std::map<std::string, bool>& matters, std::string& unknown)
{
    const auto* plugin = find (id);

    if (plugin == nullptr)
        return false;

    for (const auto& [parameterId, said] : matters)
        if (std::none_of (plugin->parameters.begin(), plugin->parameters.end(), [&] (const json& parameter) { return parameter.value ("id", std::string()) == parameterId; }))
        {
            unknown = parameterId;
            return false;
        }

    auto& choice = choices[id];

    if (mayUse)
        choice.aiMayUse = *mayUse;

    // Only what differs from the engine's guess is kept: a later scan may guess better for the rest
    for (const auto& [parameterId, said] : matters)
        for (const auto& parameter : plugin->parameters)
            if (parameter.value ("id", std::string()) == parameterId)
            {
                if (parameter.value ("matters", false) == said)
                    choice.matters.erase (parameterId);
                else
                    choice.matters[parameterId] = said;
            }

    return true;
}

std::vector<PluginLibrary::Found> PluginLibrary::all() const
{
    std::vector<Found> every;

    for (const auto& [name, file] : files)
        for (const auto& plugin : file.plugins)
            if (std::none_of (every.begin(), every.end(), [&] (const Found& other) { return other.id == plugin.id; }))
                every.push_back (plugin);

    std::stable_sort (every.begin(), every.end(), [] (const Found& a, const Found& b) { return a.name != b.name ? a.name < b.name : a.id < b.id; });
    return every;
}

json PluginLibrary::listed() const
{
    json plugins = json::array(), block = json::array();
    std::map<std::string, std::string> fileOf;

    for (const auto& [name, file] : files)
        for (const auto& plugin : file.plugins)
            fileOf.try_emplace (plugin.id, name);

    for (const auto& plugin : all())
        plugins.push_back ({ { "id", plugin.id }, { "name", plugin.name }, { "maker", plugin.maker }, { "format", "vst3" }, { "file", fileOf[plugin.id] },
                             { "aiMayUse", aiMayUse (plugin.id) }, { "parameters", plugin.parameters.size() } });

    for (const auto& [name, entry] : blocked)
        block.push_back ({ { "file", name }, { "reason", entry.reason }, { "since", entry.since } });

    return { { "plugins", std::move (plugins) }, { "blocked", std::move (block) } };
}

std::string PluginLibrary::stampOf (const fs::path& file)
{
    std::error_code problem;
    std::uintmax_t size = 0;
    long long latest = 0;
    int count = 0;

    const auto add = [&] (const fs::path& one)
    {
        const auto bytes = fs::file_size (one, problem);
        const auto changed = fs::last_write_time (one, problem);

        if (! problem)
        {
            size += bytes;
            latest = std::max (latest, static_cast<long long> (std::chrono::duration_cast<std::chrono::seconds> (changed.time_since_epoch()).count()));
            ++count;
        }

        problem.clear();
    };

    if (fs::is_regular_file (file, problem))
    {
        add (file);
    }
    else if (fs::is_directory (file, problem))
    {
        // A bundle holds a handful of files. One that holds thousands is stamped by its first ones.
        for (fs::recursive_directory_iterator it (file, fs::directory_options::skip_permission_denied, problem), end; ! problem && it != end && count < 2000; it.increment (problem))
            if (it->is_regular_file (problem))
                add (it->path());
    }

    return count == 0 ? std::string() : std::to_string (count) + "-" + std::to_string (size) + "-" + std::to_string (latest);
}

bool PluginLibrary::isBlocked (const std::string& file, const std::string& stamp) const
{
    const auto found = blocked.find (file);
    return found != blocked.end() && found->second.stamp == stamp;
}

void PluginLibrary::found (const std::string& file, const std::string& stamp, const std::vector<Found>& plugins)
{
    blocked.erase (file);
    files[file] = { stamp, plugins };
}

void PluginLibrary::block (const std::string& file, const std::string& stamp, const std::string& reason, const std::string& since)
{
    files.erase (file);
    blocked[file] = { stamp, reason, since };
}

int PluginLibrary::forgetMissing()
{
    int gone = 0;
    std::error_code problem;

    for (auto it = files.begin(); it != files.end();)
        if (! fs::exists (pathOf (it->first), problem))
        {
            it = files.erase (it);
            ++gone;
        }
        else
        {
            ++it;
        }

    for (auto it = blocked.begin(); it != blocked.end();)
        if (! fs::exists (pathOf (it->first), problem))
        {
            it = blocked.erase (it);
            ++gone;
        }
        else
        {
            ++it;
        }

    return gone;
}

bool PluginLibrary::save (std::string& problem) const
{
    if (path.empty())
        return true;

    json all = { { "version", version }, { "files", json::object() }, { "blocked", json::object() }, { "choices", json::object() } };

    for (const auto& [id, choice] : choices)
    {
        all["choices"][id] = { { "aiMayUse", choice.aiMayUse }, { "matters", choice.matters } };

        if (choice.aiMayLook)
            all["choices"][id]["aiMayLook"] = true;

        if (! choice.words.empty())
            all["choices"][id]["words"] = choice.words;

        if (! choice.parameterWords.empty())
            all["choices"][id]["parameterWords"] = choice.parameterWords;

        if (choice.learned.is_object())
        {
            all["choices"][id]["learned"] = choice.learned;
            all["choices"][id]["learnedStamp"] = choice.learnedStamp;
        }
    }

    for (const auto& [name, file] : files)
    {
        json plugins = json::array();

        for (const auto& plugin : file.plugins)
            plugins.push_back ({ { "id", plugin.id }, { "name", plugin.name }, { "maker", plugin.maker }, { "description", plugin.description }, { "parameters", plugin.parameters } });

        all["files"][name] = { { "stamp", file.stamp }, { "plugins", std::move (plugins) } };
    }

    for (const auto& [name, entry] : blocked)
        all["blocked"][name] = { { "stamp", entry.stamp }, { "reason", entry.reason }, { "since", entry.since } };

    // Beside it first, then in its place: a run that ends in the middle leaves the old file whole
    std::error_code failed;
    fs::create_directories (path.parent_path(), failed);
    auto beside = path;
    beside += ".new";

    {
        std::ofstream out (beside, std::ios::binary | std::ios::trunc);
        out << all.dump (1, '\t', false, json::error_handler_t::replace) << "\n";

        if (! out.flush())
        {
            problem = "The list of plugins could not be written to " + std::string (reinterpret_cast<const char*> (beside.u8string().c_str())) + ".";
            return false;
        }
    }

    fs::rename (beside, path, failed);

    if (failed)
    {
        problem = "The list of plugins could not be put in its place: " + failed.message();
        fs::remove (beside, failed);
        return false;
    }

    return true;
}

} // namespace gk
