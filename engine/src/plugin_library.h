// What the scans found on this computer: the third-party plugins, by the file they are in, each with what was read
// of its parameters; the files whose scan went wrong (the blocklist); and what the user has said of each plugin:
// whether an agent may use it, and which of its parameters matter. Kept between runs, when it is given a file: the
// list in that file, and what was read of each plugin's parameters in a file of its own in a folder beside it,
// named as the file without its ending. A plugin can have thousands of parameters, each with its texts: kept in
// one file, that file is read at every start and written again at every change. The parameters of a plugin are
// read when they are first asked for. No JUCE here.
#pragma once

#include <nlohmann/json.hpp>

#include <filesystem>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <vector>

namespace gk
{

class PluginLibrary
{
public:
    /// A plugin a file holds. `description` is what the engine needs to make it again: kept as it is, never read here.
    /// `parameters` is what was read of its parameters when it was scanned: the protocol's ProfileParameter, with
    /// the engine's guess in `matters`.
    struct Found
    {
        std::string id, name, maker, description;
        nlohmann::json parameters = nlohmann::json::array();
    };

    /// A plugin that is known, without its parameters: `parameters` is how many it has.
    struct Known
    {
        std::string id, name, maker, description;
        std::size_t parameters = 0;
    };

    /// With a file: reads it. One that can't be read, or is of a version this does not know, counts as empty. One of
    /// the version before, which held everything in the one file, is read whole: see olderKind().
    explicit PluginLibrary (std::filesystem::path file = {});

    /// true if what was read was of the version before and has not been written as it is kept now. save() does that.
    bool olderKind() const { return older; }

    /// { "plugins": [...], "blocked": [...] } as plugin.list hands them out: the plugins in the order of their
    /// names, the blocked files in the order of their paths.
    /// Without what the engine reads from a plugin's description: its kind.
    nlohmann::json listed() const;
    /// Every plugin with its description, in the same order.
    std::vector<Known> all() const;

    /// Size and time of the last change of a plugin file as it is now; of a bundle, which is a folder, of what is
    /// in it. Empty if it is not there.
    static std::string stampOf (const std::filesystem::path& file);

    /// true if the file is on the blocklist as it is now: a file that has changed since is given another try.
    bool isBlocked (const std::string& file, const std::string& stamp) const;
    /// A scan of the file went well, and these are in it. Takes it off the blocklist.
    void found (const std::string& file, const std::string& stamp, const std::vector<Found>& plugins);
    /// A scan of it went wrong. What was known of the file is forgotten.
    void block (const std::string& file, const std::string& stamp, const std::string& reason, const std::string& since);
    /// The protocol's PluginProfile of a plugin: its parameters as they were read, with what the user said of them.
    std::optional<nlohmann::json> profile (const std::string& id) const;
    /// true if the user has said an agent may use it.
    bool aiMayUse (const std::string& id) const;
    /// true if the user has said an agent may be given pictures of its window.
    bool aiMayLook (const std::string& id) const;
    /// true if what listening to it found is kept.
    bool listened (const std::string& id) const;
    /// The user's say on that. false if the plugin is not known.
    bool letLook (const std::string& id, bool mayLook);
    /// The user's own words: on the plugin as a whole (`whole`, if given) and on its parameters, by parameter id.
    /// Empty words take earlier ones away. Nothing is changed and false comes back if the plugin is not known, or
    /// with the id in `unknown` if it has no such parameter. They stay when the plugin is scanned or listened to again.
    bool say (const std::string& id, const std::optional<std::string>& whole, const std::map<std::string, std::string>& ofParameters, std::string& unknown);
    /// What the user says of a plugin. `matters`: by parameter id. Nothing is changed and false comes back if the
    /// plugin is not known, or with the id in `unknown` if it has no such parameter. What is said stays when the
    /// plugin is scanned again.
    bool choose (const std::string& id, std::optional<bool> aiMayUse, const std::map<std::string, bool>& matters, std::string& unknown);
    /// What listening to a plugin found (the protocol's PluginLearned), kept as it is given; null forgets it. It is
    /// kept with the stamp of the plugin's file, so that a profile can say when the file has changed since. Nothing
    /// is changed and false comes back if the plugin is not known, or with the id in `unknown` if what was learned
    /// names a parameter the plugin does not have.
    bool learn (const std::string& id, const nlohmann::json& learned, std::string& unknown);

    /// Forgets the files that are no longer there. Returns how many.
    int forgetMissing();

    /// Writes the file, if there is one, and before it the parameters of the plugins that were found since the
    /// last time. After a scan, or when files have gone, parameters of plugins that are no longer known are taken
    /// away. On failure false, with the reason in `problem`.
    bool save (std::string& problem) const;

private:
    struct File
    {
        std::string stamp;
        std::vector<Known> plugins;
    };

    struct Blocked
    {
        std::string stamp, reason, since;
    };

    struct Choice
    {
        bool aiMayUse = false;
        std::map<std::string, bool> matters;
        nlohmann::json learned;       // null: not listened to
        std::string learnedStamp;     // the stamp of the plugin's file when it was
        bool aiMayLook = false;       // pictures of its window may be given to an agent
        std::string words;            // the user's own, on the plugin as a whole
        std::map<std::string, std::string> parameterWords;   // and on its parameters, by parameter id
    };

    const Known* find (const std::string& id) const;
    /// What was read of a plugin's parameters: from memory, or from its file the first time. Never null.
    std::shared_ptr<const nlohmann::json> parametersOf (const std::string& id) const;
    bool hasParameter (const std::string& id, const std::string& parameterId) const;
    /// Where the parameters are kept, and the file of one plugin's.
    std::filesystem::path folder() const;
    std::filesystem::path parametersFile (const std::string& id) const;
    /// The stamp of the file a plugin is in, or nothing.
    std::string stampWhereFound (const std::string& id) const;
    std::map<std::string, Choice> choices;   // by plugin id

    std::filesystem::path path;
    std::map<std::string, File> files;
    std::map<std::string, Blocked> blocked;

    // By plugin id, as far as they have been read or found. Shared, so that a copy of the library costs little.
    mutable std::map<std::string, std::shared_ptr<const nlohmann::json>> held;
    mutable std::set<std::string> unwritten;   // found, and not in their files yet
    mutable bool tidy = false;                 // files have come or gone: the next save clears the folder of the rest
    mutable bool older = false;
};

} // namespace gk
