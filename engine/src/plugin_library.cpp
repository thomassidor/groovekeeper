#include "plugin_library.h"

#include <algorithm>
#include <chrono>
#include <cstdint>
#include <fstream>

namespace gk
{

using json = nlohmann::json;
namespace fs = std::filesystem;

namespace
{
    // 2: with what was read of the parameters, and what the user said, all in the one file
    // 3: the parameters of each plugin in a file of its own, and in the list only how many there are
    const int version = 3, versionBefore = 2;

    fs::path pathOf (const std::string& utf8)
    {
        return fs::path (std::u8string (utf8.begin(), utf8.end()));
    }

    std::string textOf (const fs::path& path)
    {
        const auto utf8 = path.u8string();
        return std::string (utf8.begin(), utf8.end());
    }

    // A name for a plugin's file that any file system takes: plugin ids hold what file names may not. FNV-1a, 64
    // bits, which is the same on every computer and in every build.
    std::string nameFor (const std::string& id)
    {
        std::uint64_t hash = 14695981039346656037ull;

        for (const unsigned char c : id)
        {
            hash ^= c;
            hash *= 1099511628211ull;
        }

        static const char digits[] = "0123456789abcdef";
        std::string name (16, '0');

        for (int i = 15; i >= 0; --i, hash >>= 4)
            name[static_cast<std::size_t> (i)] = digits[hash & 15];

        return name + ".json";
    }

    // Beside it first, then in its place: a run that ends in the middle leaves the old file whole
    bool writeWhole (const fs::path& file, const std::string& content, std::string& problem)
    {
        std::error_code failed;
        fs::create_directories (file.parent_path(), failed);
        auto beside = file;
        beside += ".new";

        {
            std::ofstream out (beside, std::ios::binary | std::ios::trunc);
            out << content << "\n";

            if (! out.flush())
            {
                problem = "The list of plugins could not be written to " + textOf (beside) + ".";
                return false;
            }
        }

        fs::rename (beside, file, failed);

        if (failed)
        {
            problem = "The list of plugins could not be put in its place: " + failed.message();
            fs::remove (beside, failed);
            return false;
        }

        return true;
    }
}

PluginLibrary::PluginLibrary (fs::path file) : path (std::move (file))
{
    if (path.empty())
        return;

    std::ifstream in (path, std::ios::binary);
    const auto read = in ? json::parse (in, nullptr, false) : json();

    // Asked with its kind: a version that is text, in a file someone changed by hand, is no version
    const auto readVersion = read.is_object() && read.contains ("version") && read["version"].is_number_integer() ? read["version"].get<int>() : 0;

    if (readVersion != version && readVersion != versionBefore)
        return;

    older = readVersion == versionBefore;

    try
    {
        for (const auto& [name, entry] : read.at ("files").items())
        {
            File one { entry.at ("stamp").get<std::string>(), {} };

            for (const auto& plugin : entry.at ("plugins"))
            {
                const auto id = plugin.at ("id").get<std::string>();
                const auto& parameters = plugin.at ("parameters");
                std::size_t count = 0;

                if (older)
                {
                    // The version before had them here
                    if (! parameters.is_array() || ! std::all_of (parameters.begin(), parameters.end(), [] (const json& one) { return one.is_object(); }))
                        throw json::other_error::create (0, "parameters", &plugin);

                    count = parameters.size();
                    held[id] = std::make_shared<const json> (parameters);
                    unwritten.insert (id);
                }
                else
                {
                    count = parameters.get<std::size_t>();
                }

                one.plugins.push_back ({ id, plugin.at ("name").get<std::string>(), plugin.at ("maker").get<std::string>(), plugin.at ("description").get<std::string>(), count });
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
        held.clear();
        unwritten.clear();
        older = false;
    }
}

const PluginLibrary::Known* PluginLibrary::find (const std::string& id) const
{
    for (const auto& [name, file] : files)
        for (const auto& plugin : file.plugins)
            if (plugin.id == id)
                return &plugin;

    return nullptr;
}

fs::path PluginLibrary::folder() const
{
    return path.parent_path() / path.stem();
}

fs::path PluginLibrary::parametersFile (const std::string& id) const
{
    return folder() / nameFor (id);
}

std::shared_ptr<const json> PluginLibrary::parametersOf (const std::string& id) const
{
    if (const auto known = held.find (id); known != held.end())
        return known->second;

    auto parameters = json::array();

    if (! path.empty())
    {
        std::ifstream in (parametersFile (id), std::ios::binary);
        const auto read = in ? json::parse (in, nullptr, false) : json();

        // The file says whose it is: two ids with one name are not told apart by the name
        // and every parameter is an object, which is what everything that reads them takes them for
        if (read.is_object() && read.contains ("plugin") && read["plugin"] == id && read.contains ("parameters") && read["parameters"].is_array()
            && std::all_of (read["parameters"].begin(), read["parameters"].end(), [] (const json& one) { return one.is_object(); }))
            parameters = read["parameters"];
    }

    return held[id] = std::make_shared<const json> (std::move (parameters));
}

bool PluginLibrary::hasParameter (const std::string& id, const std::string& parameterId) const
{
    const auto parameters = parametersOf (id);
    return std::any_of (parameters->begin(), parameters->end(), [&] (const json& parameter) { return parameter.value ("id", std::string()) == parameterId; });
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

bool PluginLibrary::listened (const std::string& id) const
{
    const auto found = choices.find (id);
    return found != choices.end() && found->second.learned.is_object() && find (id) != nullptr;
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
        if (! hasParameter (id, parameterId))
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
    auto parameters = *parametersOf (id);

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

            if (! hasParameter (id, parameterId))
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
        if (! hasParameter (id, parameterId))
        {
            unknown = parameterId;
            return false;
        }

    const auto parameters = parametersOf (id);

    auto& choice = choices[id];

    if (mayUse)
        choice.aiMayUse = *mayUse;

    // Only what differs from the engine's guess is kept: a later scan may guess better for the rest
    for (const auto& [parameterId, said] : matters)
        for (const auto& parameter : *parameters)
            if (parameter.value ("id", std::string()) == parameterId)
            {
                if (parameter.value ("matters", false) == said)
                    choice.matters.erase (parameterId);
                else
                    choice.matters[parameterId] = said;
            }

    return true;
}

std::vector<PluginLibrary::Known> PluginLibrary::all() const
{
    std::vector<Known> every;

    for (const auto& [name, file] : files)
        for (const auto& plugin : file.plugins)
            if (std::none_of (every.begin(), every.end(), [&] (const Known& other) { return other.id == plugin.id; }))
                every.push_back (plugin);

    std::stable_sort (every.begin(), every.end(), [] (const Known& a, const Known& b) { return a.name != b.name ? a.name < b.name : a.id < b.id; });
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
                             { "aiMayUse", aiMayUse (plugin.id) }, { "aiMayLook", aiMayLook (plugin.id) }, { "listened", listened (plugin.id) }, { "parameters", plugin.parameters } });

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
    File one { stamp, {} };

    for (const auto& plugin : plugins)
    {
        one.plugins.push_back ({ plugin.id, plugin.name, plugin.maker, plugin.description, plugin.parameters.size() });
        held[plugin.id] = std::make_shared<const json> (plugin.parameters);
        unwritten.insert (plugin.id);
    }

    blocked.erase (file);
    files[file] = std::move (one);
    tidy = true;
}

void PluginLibrary::block (const std::string& file, const std::string& stamp, const std::string& reason, const std::string& since)
{
    files.erase (file);
    blocked[file] = { stamp, reason, since };
    tidy = true;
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

    if (gone > 0)
        tidy = true;

    return gone;
}

bool PluginLibrary::save (std::string& problem) const
{
    if (path.empty())
        return true;

    // The parameters first: the list never names a plugin whose parameters are not there yet
    for (auto it = unwritten.begin(); it != unwritten.end();)
    {
        if (find (*it) != nullptr)
        {
            const json one = { { "plugin", *it }, { "parameters", *parametersOf (*it) } };

            if (! writeWhole (parametersFile (*it), one.dump (-1, ' ', false, json::error_handler_t::replace), problem))
                return false;
        }

        it = unwritten.erase (it);
    }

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

    std::set<std::string> wanted;

    for (const auto& [name, file] : files)
    {
        json plugins = json::array();

        for (const auto& plugin : file.plugins)
        {
            plugins.push_back ({ { "id", plugin.id }, { "name", plugin.name }, { "maker", plugin.maker }, { "description", plugin.description }, { "parameters", plugin.parameters } });
            wanted.insert (nameFor (plugin.id));
        }

        all["files"][name] = { { "stamp", file.stamp }, { "plugins", std::move (plugins) } };
    }

    for (const auto& [name, entry] : blocked)
        all["blocked"][name] = { { "stamp", entry.stamp }, { "reason", entry.reason }, { "since", entry.since } };

    if (! writeWhole (path, all.dump (1, '\t', false, json::error_handler_t::replace), problem))
        return false;

    older = false;

    // Last, and only when files have come or gone: what is left of plugins that are no longer known. A file that
    // can't be taken away is no failure: it is never read.
    if (tidy)
    {
        std::error_code failed;

        for (fs::directory_iterator it (folder(), failed), end; ! failed && it != end; it.increment (failed))
            if (it->is_regular_file (failed) && wanted.count (textOf (it->path().filename())) == 0)
                fs::remove (it->path(), failed);

        tidy = false;
    }

    return true;
}

} // namespace gk
