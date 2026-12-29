// What the scans found on this computer: the third-party plugins, by the file they are in, and the files whose
// scan went wrong (the blocklist). Kept in one JSON file between runs, when it is given one. No JUCE here.
#pragma once

#include <nlohmann/json.hpp>

#include <filesystem>
#include <map>
#include <string>
#include <vector>

namespace gk
{

class PluginLibrary
{
public:
    /// A plugin a file holds. `description` is what the engine needs to make it again: kept as it is, never read here.
    struct Found
    {
        std::string id, name, maker, description;
    };

    /// With a file: reads it. One that can't be read, or is of another version, counts as empty.
    explicit PluginLibrary (std::filesystem::path file = {});

    /// { "plugins": [...], "blocked": [...] } as plugin.list hands them out: the plugins in the order of their
    /// names, the blocked files in the order of their paths.
    nlohmann::json listed() const;
    /// Every plugin with its description, in the same order.
    std::vector<Found> all() const;

    /// Size and time of the last change of a plugin file as it is now; of a bundle, which is a folder, of what is
    /// in it. Empty if it is not there.
    static std::string stampOf (const std::filesystem::path& file);

    /// true if the file is on the blocklist as it is now: a file that has changed since is given another try.
    bool isBlocked (const std::string& file, const std::string& stamp) const;
    /// A scan of the file went well, and these are in it. Takes it off the blocklist.
    void found (const std::string& file, const std::string& stamp, const std::vector<Found>& plugins);
    /// A scan of it went wrong. What was known of the file is forgotten.
    void block (const std::string& file, const std::string& stamp, const std::string& reason, const std::string& since);
    /// Forgets the files that are no longer there. Returns how many.
    int forgetMissing();

    /// Writes the file, if there is one. On failure false, with the reason in `problem`.
    bool save (std::string& problem) const;

private:
    struct File
    {
        std::string stamp;
        std::vector<Found> plugins;
    };

    struct Blocked
    {
        std::string stamp, reason, since;
    };

    std::filesystem::path path;
    std::map<std::string, File> files;
    std::map<std::string, Blocked> blocked;
};

} // namespace gk
