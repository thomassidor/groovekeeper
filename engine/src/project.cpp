#include "project.h"

#include "made_sound.h"
#include "project_commands.h"
#include "statediff.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <ctime>
#include <fstream>
#include <random>
#include <set>
#include <sstream>

#ifdef _WIN32
 #include <io.h>
 #include <share.h>
#else
 #include <unistd.h>
#endif

using json = nlohmann::json;
namespace fs = std::filesystem;

namespace gk
{

namespace
{
    // Written to disk for good, not left in a buffer of the system's
    bool flushToDisk (std::FILE* file)
    {
        if (std::fflush (file) != 0)
            return false;

       #ifdef _WIN32
        return _commit (_fileno (file)) == 0;
       #else
        return fsync (fileno (file)) == 0;
       #endif
    }

    std::FILE* openFile (const fs::path& path, const char* mode)
    {
       #ifdef _WIN32
        const std::wstring wide (mode, mode + std::char_traits<char>::length (mode));
        // Others may read the file while it is open here (_wfopen_s would keep them out)
        return _wfsopen (path.c_str(), wide.c_str(), _SH_DENYNO);
       #else
        return std::fopen (path.c_str(), mode);
       #endif
    }

    // The state without the two counters the host keeps itself. Patches are made of this.
    json bodyOf (json state)
    {
        state.erase ("revision");
        state.erase ("seq");
        return state;
    }

    const std::set<std::string> folders { "audio", "runs", "plugin-state", "cache", "exports" };

    // An id as the engine makes them: three letters, a line, twelve letters and digits
    bool looksLikeId (const std::string& text)
    {
        if (text.size() != 16 || text[3] != '_')
            return false;

        for (std::size_t i = 0; i < text.size(); ++i)
            if (i != 3 && ! ((text[i] >= 'a' && text[i] <= 'z') || (i > 3 && text[i] >= '0' && text[i] <= '9')))
                return false;

        return true;
    }

    void idsIn (const json& value, std::vector<std::string>& found)
    {
        if (value.is_string())
        {
            const auto text = value.get<std::string>();

            if (looksLikeId (text) && std::find (found.begin(), found.end(), text) == found.end())
                found.push_back (text);
        }
        else if (value.is_structured())
        {
            for (const auto& [key, inner] : value.items())
                if (key != "meta" && key != "name" && key != "brief")   // the words of a person are not looked through
                    idsIn (inner, found);
        }
    }

    struct Entry
    {
        long long seq = 0, revision = 0, undoes = 0, redoes = 0;
        std::string command, at;
        json params, patch, undo;
        std::vector<std::string> made;

        json line() const
        {
            json j = { { "seq", seq }, { "revision", revision }, { "at", at }, { "command", command }, { "params", params }, { "patch", patch } };

            if (! undo.is_null())
                j["undo"] = undo;

            if (! made.empty())
                j["made"] = made;

            if (undoes != 0)
                j["undoes"] = undoes;

            if (redoes != 0)
                j["redoes"] = redoes;

            return j;
        }

        static Entry from (const json& j)
        {
            Entry e;
            e.seq = j.at ("seq").get<long long>();
            e.revision = j.at ("revision").get<long long>();
            e.at = j.value ("at", "");
            e.command = j.at ("command").get<std::string>();
            e.params = j.at ("params");
            e.patch = j.at ("patch");
            e.undo = j.value ("undo", json());
            e.made = j.value ("made", std::vector<std::string>());
            e.undoes = j.value ("undoes", 0LL);
            e.redoes = j.value ("redoes", 0LL);
            return e;
        }
    };

    // The ids of what a step named or made: tracks, clips, effects, sections and so on, in the order they come
    std::vector<std::string> idsOf (const Entry& e)
    {
        std::vector<std::string> found;
        idsIn (e.params, found);

        for (const auto& id : e.made)
            if (std::find (found.begin(), found.end(), id) == found.end())
                found.push_back (id);

        return found;
    }

    json summaryOf (const json& s)
    {
        long long clips = 0, plugins = 0;

        for (const auto& track : s["tracks"])
        {
            clips += static_cast<long long> (track["clips"].size());
            plugins += static_cast<long long> (track["plugins"].size());
        }

        return { { "id", s["id"] }, { "name", s["name"] }, { "revision", s["revision"] }, { "sampleRate", s["sampleRate"] },
                 { "tempoMap", s["tempoMap"] }, { "timeSignature", s["timeSignature"] }, { "key", s["key"] }, { "brief", s["brief"] },
                 { "source", s["source"] },
                 { "counts", { { "assets", s["assets"].size() }, { "parts", s["parts"].size() }, { "sections", s["sections"].size() },
                               { "tracks", s["tracks"].size() }, { "clips", clips }, { "plugins", plugins }, { "checkpoints", s["checkpoints"].size() } } } };
    }
}

//==============================================================================
struct ProjectHost::Impl
{
    Impl (const Schemas& s, ProjectOptions o) : schemas (s), options (std::move (o)) {}

    const Schemas& schemas;
    ProjectOptions options;

    bool open = false;
    fs::path folder;
    json state;                            // with revision and seq
    std::vector<Entry> log;                // log[i] has seq i + 1
    std::vector<long long> undoable, redoable;
    std::map<std::string, long long> touched;   // an id or a top-level field -> the revision that last changed it
    long long touchedFrom = 0;                   // the revision the project stood at when it was opened: what changed before is not in `touched`
    std::FILE* logFile = nullptr;
    std::uintmax_t logBytes = 0;           // how long the log is with every confirmed line, and nothing else
    int sinceSnapshot = 0;
    std::mt19937_64 random { std::random_device{}() };

    //==============================================================================
    std::string makeId (const std::string& kind)
    {
        if (options.makeId)
            return options.makeId (kind);

        static const char letters[] = "0123456789abcdefghijklmnopqrstuvwxyz";
        std::string id = kind + "_";

        for (int i = 0; i < 12; ++i)
            id += letters[random() % 36];

        return id;
    }

    std::string now() const
    {
        if (options.now)
            return options.now();

        // To the millisecond: the window lists steps and what the AI said by their time, and several of them
        // happen within one second
        const auto moment = std::chrono::system_clock::now();
        const auto t = std::chrono::system_clock::to_time_t (moment);
        const auto ms = static_cast<int> (std::chrono::duration_cast<std::chrono::milliseconds> (moment.time_since_epoch()).count() % 1000);
        std::tm utc {};
       #ifdef _WIN32
        gmtime_s (&utc, &t);
       #else
        gmtime_r (&t, &utc);
       #endif
        char seconds[32];
        std::strftime (seconds, sizeof (seconds), "%Y-%m-%dT%H:%M:%S", &utc);
        char text[48];
        std::snprintf (text, sizeof (text), "%s.%03dZ", seconds, ms < 0 ? 0 : ms);
        return text;
    }

    void needOpen() const
    {
        if (! open)
            refuse ("NO_PROJECT", "No project is open.");
    }

    //==============================================================================
    // Files

    void closeFiles()
    {
        if (logFile != nullptr)
            std::fclose (logFile);

        logFile = nullptr;
    }

    void append (const Entry& entry)
    {
        const auto line = entry.line().dump (-1, ' ', false, json::error_handler_t::replace) + "\n";

        if (logFile == nullptr)
            refuse ("IO", "The command log could not be written. Nothing was changed.");

        bool written = false;

        if (options.spoilLogWrite && options.spoilLogWrite())
            std::fwrite (line.data(), 1, line.size() / 2, logFile);
        else
            written = std::fwrite (line.data(), 1, line.size(), logFile) == line.size();

        if (written && flushToDisk (logFile))
        {
            logBytes += line.size();
            return;
        }

        // Part of the line may be in the file, or still on its way there. It is taken out again: the next line
        // would otherwise be written straight after it, and the two would read as one broken line at the next
        // open, which ends the log there. If it can't be taken out, the log stays shut and every change is refused.
        std::fclose (logFile);
        logFile = nullptr;
        std::error_code problem;
        fs::resize_file (folder / "commands.jsonl", logBytes, problem);

        if (! problem)
            logFile = openFile (folder / "commands.jsonl", "ab");

        refuse ("IO", "The command log could not be written. Nothing was changed.");
    }

    // Whole or not at all: written beside the old file, flushed, then swapped in
    void writeSnapshot()
    {
        const auto target = folder / "project.json", beside = folder / "project.json.new";
        const auto text = state.dump (2, ' ', false, json::error_handler_t::replace) + "\n";
        auto* file = openFile (beside, "wb");

        if (file == nullptr)
            refuse ("IO", "project.json could not be written.");

        const bool written = std::fwrite (text.data(), 1, text.size(), file) == text.size() && flushToDisk (file);
        std::fclose (file);
        std::error_code problem;

        if (written)
            fs::rename (beside, target, problem);

        if (! written || problem)
            refuse ("IO", "project.json could not be written.");

        sinceSnapshot = 0;
    }

    // After a change that is already in the log. A project file that can't be written just now (another program
    // holds it, the disk is full) takes nothing back: the change stands, the log has it, and the file is tried
    // again with the next change and when the project closes.
    void writeSnapshotIfPossible()
    {
        try
        {
            writeSnapshot();
        }
        catch (const CommandError&)
        {
        }
    }

    //==============================================================================
    // What changed, for CONFLICT. Marked is the innermost thing with an id on the way to each changed place: a clip
    // whose gain changed, not its track. When an item is put into a list or taken out of it, the list's owner is
    // marked too: a track whose clips are not the same any more. Top-level fields are marked by their name.
    void markTouched (const json& before, const json& after, const json& patch, long long revision)
    {
        for (const auto& op : patch)
        {
            const auto path = op["path"].get<std::string>();
            std::vector<std::string> tokens;
            std::stringstream stream (path);

            for (std::string token; std::getline (stream, token, '/');)
                if (! token.empty())
                    tokens.push_back (token);

            if (tokens.empty())
                continue;

            for (const json* root : { &before, &after })
            {
                const json* at = root;
                std::vector<std::string> owners;   // the ids on the way, outermost first
                bool isItem = false;               // the place itself is an item of a list
                std::size_t reached = 0;

                for (const auto& token : tokens)
                {
                    const bool inList = at->is_array();

                    if (at->is_object() && at->contains (token))
                        at = &(*at)[token];
                    else if (inList && std::all_of (token.begin(), token.end(), ::isdigit) && std::stoull (token) < at->size())
                        at = &(*at)[std::stoull (token)];
                    else
                        break;

                    ++reached;
                    isItem = inList;

                    if (at->is_object() && at->contains ("id") && (*at)["id"].is_string())
                        owners.push_back ((*at)["id"].get<std::string>());
                }

                if (reached != tokens.size())
                    continue;   // the place is not in this state: it was added, or it is gone

                const bool isItself = isItem && at->is_object() && at->contains ("id");

                if (owners.empty())
                {
                    touched[tokens.front()] = revision;
                    continue;
                }

                touched[owners.back()] = revision;

                if (isItself)
                    touched[owners.size() > 1 ? owners[owners.size() - 2] : tokens.front()] = revision;
            }
        }
    }

    Context contextFor (const json& params, const json& meta)
    {
        Context c { params, meta.at ("source").get<std::string>(), {}, {}, folder, options.probeAudio, {},
                    [this] { return options.scannedPlugins ? options.scannedPlugins().value ("plugins", json::array()) : json::array(); } };

        c.basedOn = [this, meta] (const std::string& key, const json& current)
        {
            if (! meta.contains ("baseRevision"))
                return;

            // What was changed before the project was opened is not known here: a command that builds on a revision
            // from before that may build on anything
            if (meta["baseRevision"].get<long long>() < touchedFrom)
                refuse ("CONFLICT", "The project was opened again since revision " + std::to_string (meta["baseRevision"].get<long long>()) + ": what has changed since then can't be told. Read it again.",
                        { { "current", current }, { "changedAt", touchedFrom }, { "revision", state["revision"] } });

            const auto found = touched.find (key);

            if (found != touched.end() && found->second > meta["baseRevision"].get<long long>())
                refuse ("CONFLICT", "That has changed since revision " + std::to_string (meta["baseRevision"].get<long long>()) + ".",
                        { { "current", current }, { "changedAt", found->second }, { "revision", state["revision"] } });
        };

        return c;
    }

    //==============================================================================
    // Makes `next` the state: logged first, then confirmed. `entry` has its command, params and made ids.
    Outcome commit (Entry entry, json next, json result, bool undoStep)
    {
        const auto before = bodyOf (state);
        next = bodyOf (std::move (next));

        if (next == before)
        {
            result["revision"] = state["revision"];
            return { std::move (result), false, false, state["revision"].get<long long>(), state["revision"].get<long long>(), json::array() };
        }

        const auto from = state["revision"].get<long long>();
        entry.seq = static_cast<long long> (log.size()) + 1;
        entry.revision = from + 1;
        entry.at = now();
        entry.patch = diffState (before, next);
        entry.undo = diffState (next, before);

        // The engine does not trust its own handlers: the new state has to fit the schema, and the patch has to
        // lead to it. Otherwise nothing is written.
        auto full = next;
        full["revision"] = entry.revision;
        full["seq"] = entry.seq;

        if (const auto problem = schemas.checkProject (full))
            refuse ("INTERNAL", "The command would have left a project that breaks its own schema (" + problem->at + ": " + problem->message + "). Nothing was changed.");

        if (before.patch (entry.patch) != next || next.patch (entry.undo) != before)
            refuse ("INTERNAL", "The engine could not write down the change. Nothing was changed.");

        append (entry);

        markTouched (before, next, entry.patch, entry.revision);
        state = std::move (full);

        if (entry.undoes != 0)
        {
            undoable.pop_back();
            redoable.push_back (entry.undoes);
        }
        else if (entry.redoes != 0)
        {
            redoable.pop_back();
            undoable.push_back (entry.redoes);
        }
        else if (undoStep)
        {
            undoable.push_back (entry.seq);
            redoable.clear();
        }

        json patch = entry.patch;
        patch.push_back ({ { "op", "replace" }, { "path", "/revision" }, { "value", entry.revision } });
        patch.push_back ({ { "op", "replace" }, { "path", "/seq" }, { "value", entry.seq } });
        log.push_back (std::move (entry));

        if (++sinceSnapshot >= options.snapshotEvery)
            writeSnapshotIfPossible();

        result["revision"] = state["revision"];
        return { std::move (result), true, false, from, state["revision"].get<long long>(), std::move (patch) };
    }

    // The body of the project after the first `upTo` entries of the log
    json replay (std::size_t upTo) const
    {
        json body;

        for (std::size_t i = 0; i < upTo && i < log.size(); ++i)
            body = body.patch (log[i].patch);

        return body;
    }

    void rebuildHistory()
    {
        undoable.clear();
        redoable.clear();
        touched.clear();

        for (const auto& entry : log)
        {
            // A step that takes back or brings forward names an earlier one. A log that names something else there
            // is damaged: such a line is a step like any other, which nothing is taken back to.
            const auto names = entry.undoes != 0 ? entry.undoes : entry.redoes;
            const auto sound = names >= 1 && names < entry.seq && static_cast<std::size_t> (names) <= log.size();

            if (entry.undoes != 0 && sound)
            {
                if (! undoable.empty())
                    undoable.pop_back();

                redoable.push_back (entry.undoes);
            }
            else if (entry.redoes != 0 && sound)
            {
                if (! redoable.empty())
                    redoable.pop_back();

                undoable.push_back (entry.redoes);
            }
            else if (entry.command != "history.checkpoint" && entry.command != "project.create")
            {
                undoable.push_back (entry.seq);
                redoable.clear();
            }
        }
    }

    //==============================================================================
    Outcome create (const json& params)
    {
        const auto where = pathOf (params["folder"].get<std::string>());

        if (! where.is_absolute())
            refuse ("INVALID", "The folder has to be a full path.", { { "at", "/folder" } });

        std::error_code problem;

        if (fs::exists (where, problem) && (! fs::is_directory (where, problem) || ! fs::is_empty (where, problem)))
            refuse ("EXISTS", "There is already something at " + textOf (where) + ". A new project needs an empty folder, or one that is not there yet.");

        fs::create_directories (where, problem);

        for (const auto& name : folders)
            fs::create_directories (where / name, problem);

        if (problem)
            refuse ("IO", "The project folder could not be made: " + problem.message());

        Entry entry;
        entry.command = "project.create";
        entry.params = params;
        const auto made = [&] (const std::string& kind) { entry.made.push_back (makeId (kind)); return entry.made.back(); };

        json body = {
            { "schemaVersion", schemas.projectSchemaVersion() },
            { "id", made ("prj") },
            { "name", params["name"] },
            { "sampleRate", params.value ("sampleRate", 48000) },
            { "tempoMap", json::array ({ { { "beat", 0 }, { "bpm", params.value ("bpm", 120.0) } } }) },
            { "timeSignature", { { "numerator", 4 }, { "denominator", 4 } } },
            { "key", nullptr },
            { "brief", "" },
            { "source", params.value ("source", "files") },
            { "assets", json::array() },
            { "parts", json::array() },
            { "sections", json::array() },
            { "tracks", json::array ({ { { "id", made ("trk") }, { "kind", "master" }, { "name", "Master" }, { "colour", nullptr },
                                         { "locked", false }, { "volumeDb", 0.0 }, { "pan", 0.0 }, { "mute", false }, { "solo", false },
                                         { "outputTrackId", nullptr }, { "partId", nullptr }, { "sends", json::array() },
                                         { "clips", json::array() }, { "plugins", json::array() }, { "automation", json::array() } } }) },
            { "checkpoints", json::array() },
            { "importReport", nullptr },
        };

        entry.seq = 1;
        entry.revision = 1;
        entry.at = now();
        entry.patch = json::array ({ { { "op", "add" }, { "path", "" }, { "value", body } } });

        auto full = body;
        full["revision"] = 1;
        full["seq"] = 1;

        if (const auto broken = schemas.checkProject (full))
            refuse ("INTERNAL", "A new project breaks its own schema (" + broken->at + ": " + broken->message + ").");

        // The new log is begun before the project that is open is closed: if it can't be, that one stays open as it
        // is. Its own log is put aside for the first line's sake, and back before it is closed.
        auto* const logWas = logFile;
        const auto folderWas = folder;
        const auto bytesWas = logBytes;
        folder = where;
        logFile = openFile (folder / "commands.jsonl", "ab");
        logBytes = 0;

        try
        {
            append (entry);
        }
        catch (const CommandError&)
        {
            closeFiles();
            logFile = logWas;
            folder = folderWas;
            logBytes = bytesWas;
            throw;
        }

        auto* const begun = logFile;
        const auto begunBytes = logBytes;
        logFile = logWas;
        folder = folderWas;
        logBytes = bytesWas;
        closeProject();
        logFile = begun;
        folder = where;
        logBytes = begunBytes;

        state = std::move (full);
        log.push_back (std::move (entry));
        open = true;
        writeSnapshotIfPossible();
        return { summaryOf (state), true, true, 0, 1, json::array() };
    }

    Outcome openFolder (const json& params)
    {
        const auto where = pathOf (params["folder"].get<std::string>());

        if (! where.is_absolute())
            refuse ("INVALID", "The folder has to be a full path.", { { "at", "/folder" } });

        if (! fs::is_regular_file (where / "commands.jsonl") && ! fs::is_regular_file (where / "project.json"))
            refuse ("NOT_FOUND", "There is no Groovekeeper project in " + textOf (where) + ".");

        // Everything is read and checked before the open project, if there is one, is let go
        std::vector<Entry> entries;
        std::uintmax_t goodBytes = 0;
        bool cutOff = false;
        {
            std::ifstream file (where / "commands.jsonl", std::ios::binary);
            std::string line;

            while (std::getline (file, line))
            {
                // A line counts only if it is whole: it ends with a line break and reads as an entry with the next number
                const bool ended = ! file.eof();
                const auto parsed = json::parse (line, nullptr, false);
                bool good = ended && parsed.is_object();

                if (good)
                {
                    try
                    {
                        auto entry = Entry::from (parsed);
                        good = entry.seq == static_cast<long long> (entries.size()) + 1 && entry.patch.is_array();

                        if (good)
                            entries.push_back (std::move (entry));
                    }
                    catch (const json::exception&)
                    {
                        good = false;
                    }
                }

                if (! good)
                {
                    cutOff = true;
                    break;
                }

                goodBytes += line.size() + 1;
            }
        }

        json snapshot;
        {
            std::ifstream file (where / "project.json", std::ios::binary);

            if (file.good())
                snapshot = json::parse (file, nullptr, false);
        }

        if (snapshot.is_object() && snapshot.value ("schemaVersion", 0) > schemas.projectSchemaVersion())
            refuse ("UNSUPPORTED", "This project was written by a newer Groovekeeper (project format " + std::to_string (snapshot.value ("schemaVersion", 0)) + ").");

        const bool snapshotGood = snapshot.is_object() && ! schemas.checkProject (snapshot).has_value();

        // A whole project file that is further than the log can be read: lines of the log are damaged or missing,
        // or an older log was put back. Going on from the log would cut it short and write an older state over
        // the newer one, so the project is refused and nothing in its folder is touched.
        if (snapshotGood && snapshot["seq"].get<long long>() > static_cast<long long> (entries.size()))
            refuse ("IO", "The project in " + textOf (where) + " can't be opened: its project file is at step " + std::to_string (snapshot["seq"].get<long long>())
                              + ", and its command log can only be read up to step " + std::to_string (entries.size())
                              + ". The log is damaged, or an older copy of it was put back. Nothing in the folder was changed.");

        if (! snapshotGood && entries.empty())
            refuse ("IO", "The project in " + textOf (where) + " can't be read: neither its project file nor its command log is whole.");

        // From the project file, plus what the log has beyond it. Without a good project file: the whole log.
        json body;
        long long from = 0;

        if (snapshotGood)
        {
            body = bodyOf (snapshot);
            from = snapshot["seq"].get<long long>();
        }

        long long revision = snapshotGood ? snapshot["revision"].get<long long>() : 0;

        try
        {
            for (std::size_t i = static_cast<std::size_t> (from); i < entries.size(); ++i)
            {
                body = body.patch (entries[i].patch);
                revision = entries[i].revision;
            }
        }
        catch (const json::exception&)
        {
            refuse ("IO", "The command log in " + textOf (where) + " does not fit its project file.");
        }

        auto full = body;
        full["revision"] = revision;
        full["seq"] = static_cast<long long> (entries.size());

        if (const auto broken = schemas.checkProject (full))
            refuse ("IO", "The project in " + textOf (where) + " can't be read (" + broken->at + ": " + broken->message + ").");

        // A file of the project that lies outside its folder is not the project's: nothing is read there or written
        for (const auto& asset : full["assets"])
        {
            const auto file = pathOf (asset["file"].get<std::string>());
            bool inside = ! file.is_absolute() && ! file.has_root_name() && ! file.has_root_directory();

            for (const auto& piece : file)
                inside = inside && piece != ".." && piece != ".";

            if (! inside)
                refuse ("IO", "The project in " + textOf (where) + " can't be read (a file of it lies outside its folder).");
        }

        std::error_code problem;

        // What comes after the last whole line is taken off. If it has to stay, nothing may be written after it:
        // a new line would be lost behind it at the next open.
        if (cutOff)
            fs::resize_file (where / "commands.jsonl", goodBytes, problem);

        if (problem)
            refuse ("IO", "The command log in " + textOf (where) + " ends in a broken line that can't be taken off: " + problem.message());

        for (const auto& name : folders)
            fs::create_directories (where / name, problem);

        auto* opened = openFile (where / "commands.jsonl", "ab");

        if (opened == nullptr)
            refuse ("IO", "The command log in " + textOf (where) + " can't be opened for writing.");

        // Only now, with nothing left that can fail: a project that can't be opened leaves the one that is open
        // as it is
        closeProject();
        logFile = opened;
        folder = where;
        logBytes = goodBytes;
        const auto recovered = static_cast<long long> (entries.size()) - from;
        state = std::move (full);
        log = std::move (entries);
        open = true;
        rebuildHistory();
        touchedFrom = state["revision"].get<long long>();

        if (recovered != 0 || ! snapshotGood)
            writeSnapshotIfPossible();

        // A sound the engine made is made again if its file is gone: the recipe is what the project keeps
        json notMade = json::array();

        for (const auto& asset : state["assets"])
        {
            if (! asset.contains ("made"))
                continue;

            const auto file = folder / pathOf (asset["file"].get<std::string>());

            if (fs::exists (file, problem))
                continue;

            const auto& made = asset["made"];
            SoundRecipe recipe { made["kind"].get<std::string>(), made["seconds"].get<double>(), made["bright"].get<double>(), made["toneHz"].get<double>(), made["seed"].get<std::uint32_t>() };

            if (! writeMadeSound (file, makeSound (recipe)))
                notMade.push_back (asset["name"].get<std::string>());
        }

        json result = { { "project", summaryOf (state) }, { "recovered", recovered } };

        if (! notMade.empty())
            result["notMade"] = notMade;

        return { std::move (result), false, true, 0, state["revision"].get<long long>(), json::array() };
    }

    void closeProject()
    {
        if (open)
        {
            try
            {
                writeSnapshot();
            }
            catch (const CommandError&)
            {
                // The log has everything: the next open brings the project back from it
            }
        }

        closeFiles();
        open = false;
        state = json();
        log.clear();
        undoable.clear();
        redoable.clear();
        touched.clear();
        touchedFrom = 0;
        folder.clear();
        sinceSnapshot = 0;
    }

    //==============================================================================
    // Going back and forth in the history is the user's. The agent and MCP may take back and bring forward only
    // steps of their own, and may go back to a checkpoint, and none of it may reach a track that is marked
    // "leave as is": the lock is held here as it is for every other command, not by what a tool list offers.
    static bool fromAi (const json& meta)
    {
        const auto source = meta.value ("source", "");
        return source == "agent" || source == "mcp";
    }

    // Before anything is looked at: the sender has to have seen the project as it is now. A step back is about
    // the whole project, so any change since then counts, not only one to a single thing.
    void historyBasedOn (const json& meta) const
    {
        if (fromAi (meta) && meta.contains ("baseRevision") && meta["baseRevision"].get<long long>() != state["revision"].get<long long>())
            refuse ("CONFLICT", "The project has changed since revision " + std::to_string (meta["baseRevision"].get<long long>()) + ".",
                    { { "revision", state["revision"] } });
    }

    // `next` is the project's body as the step would leave it
    void historyLeavesLockedAsIs (const json& meta, const json& next) const
    {
        if (! fromAi (meta))
            return;

        const auto trackIn = [] (const json& body, const json& id) -> const json*
        {
            for (const auto& track : body.at ("tracks"))
                if (track["id"] == id)
                    return &track;

            return nullptr;
        };

        const auto check = [&] (const json& here, const json& there)
        {
            for (const auto& track : here.at ("tracks"))
            {
                if (! track["locked"].get<bool>())
                    continue;

                const auto* other = trackIn (there, track["id"]);

                if (other == nullptr || *other != track)
                    refuse ("LOCKED", "The track \"" + track["name"].get<std::string>() + "\" is marked \"leave as is\", and that step would change it.",
                            { { "trackId", track["id"] }, { "name", track["name"] } });
            }
        };

        // Locked now, or locked afterwards: either way the step would change the track, or its lock
        check (state, next);
        check (next, state);
    }

    Outcome history (const std::string& command, const json& params)
    {
        needOpen();
        Entry entry;
        entry.command = command;
        entry.params = params;
        const auto& sender = params.at ("meta");

        if (command == "history.undo" || command == "history.redo")
        {
            const bool undo = command == "history.undo";
            auto& from = undo ? undoable : redoable;
            historyBasedOn (sender);

            if (from.empty())
                refuse ("NOTHING_TO_UNDO", undo ? "There is nothing to take back." : "There is nothing to bring forward again.");

            const auto seq = from.back();

            if (seq < 1 || static_cast<std::size_t> (seq) > log.size())
                refuse ("INTERNAL", "That step is not in the project's log. Nothing was changed.");

            const auto& step = log[static_cast<std::size_t> (seq - 1)];

            if (fromAi (sender) && ! fromAi (step.params.value ("meta", json::object())))
                refuse ("LOCKED", undo ? "The latest step was not made by the AI, so the AI can't take it back."
                                       : "The step that would come forward again was not made by the AI, so the AI can't bring it forward.",
                        { { "seq", seq }, { "command", step.command } });

            json next;

            try
            {
                next = bodyOf (state).patch (undo ? step.undo : step.patch);
            }
            catch (const json::exception&)
            {
                refuse ("INTERNAL", "That step does not fit the project as it is now. Nothing was changed.");
            }

            historyLeavesLockedAsIs (sender, next);
            (undo ? entry.undoes : entry.redoes) = seq;
            return commit (std::move (entry), std::move (next), { { "seq", seq } }, false);
        }

        if (command == "history.checkpoint")
        {
            auto next = state;
            entry.made.push_back (makeId ("chk"));
            const json checkpoint = { { "id", entry.made.back() }, { "name", params["name"] },
                                      { "seq", static_cast<long long> (log.size()) + 1 }, { "revision", state["revision"].get<long long>() + 1 } };
            next["checkpoints"].push_back (checkpoint);
            return commit (std::move (entry), std::move (next), { { "checkpoint", checkpoint } }, false);
        }

        if (command == "history.restore")
        {
            historyBasedOn (sender);
            const auto wanted = params["checkpointId"].get<std::string>();
            const auto& checkpoints = state["checkpoints"];
            const auto found = std::find_if (checkpoints.begin(), checkpoints.end(), [&] (const json& c) { return c["id"] == wanted; });

            if (found == checkpoints.end())
                refuse ("NOT_FOUND", "There is no checkpoint " + wanted + ".", { { "options", checkpoints } });

            json next;

            try
            {
                next = replay (static_cast<std::size_t> ((*found)["seq"].get<long long>()));
            }
            catch (const json::exception&)
            {
                refuse ("INTERNAL", "The command log could not be followed back to that checkpoint. Nothing was changed.");
            }

            // The checkpoints are not part of what a restore brings back: all of them stay
            next["checkpoints"] = checkpoints;
            historyLeavesLockedAsIs (sender, next);
            return commit (std::move (entry), std::move (next), json::object(), true);
        }

        // history.list
        const auto limit = params.value ("limit", 50LL);
        const auto before = params.value ("before", static_cast<long long> (log.size()) + 1);
        json entries = json::array();

        for (auto seq = std::min (before - 1, static_cast<long long> (log.size())); seq >= 1 && static_cast<long long> (entries.size()) < limit; --seq)
        {
            const auto& e = log[static_cast<std::size_t> (seq - 1)];
            const auto& meta = e.params.at ("meta");
            const auto in = [&] (const std::vector<long long>& steps) { return std::find (steps.begin(), steps.end(), e.seq) != steps.end(); };
            // A step is in effect while it can be taken back. One that was taken back, and after which something
            // else was done, can't be brought forward again: it is undone for good.
            const bool step = e.undoes == 0 && e.redoes == 0 && e.command != "history.checkpoint" && e.command != "project.create";
            json item = { { "seq", e.seq }, { "revision", e.revision }, { "command", e.command }, { "source", meta.at ("source") }, { "at", e.at },
                          { "undone", step && ! in (undoable) }, { "redoable", in (redoable) }, { "ids", idsOf (e) } };

            if (e.command == "batch.apply")
            {
                item["commands"] = json::array();

                for (const auto& one : e.params.at ("commands"))
                    item["commands"].push_back (one.at ("command"));
            }

            if (e.undoes != 0 || e.redoes != 0)
                item["step"] = e.undoes != 0 ? e.undoes : e.redoes;

            if (params.value ("detail", false))
            {
                // What was asked for. A very long one, such as the whole state of a plugin, is left out.
                auto asked = e.params;
                asked.erase ("meta");

                if (asked.dump().size() <= 20000)
                    item["params"] = std::move (asked);

                // The plain values the step put something else in place of: what taking it back would bring back.
                // A place without a value was not there before the step.
                json was = json::array();

                if (e.undo.is_array())
                {
                    for (const auto& op : e.undo)
                    {
                        if (was.size() >= 200 || ! op.is_object() || ! op.contains ("path"))
                            break;

                        const auto kind = op.value ("op", "");

                        if (kind == "remove")
                            was.push_back ({ { "path", op["path"] } });
                        else if (op.contains ("value") && op["value"].is_primitive())
                            was.push_back ({ { "path", op["path"] }, { "value", op["value"] } });
                    }
                }

                item["was"] = std::move (was);
            }

            if (meta.contains ("runId"))
                item["runId"] = meta["runId"];

            if (meta.contains ("reason"))
                item["reason"] = meta["reason"];

            entries.push_back (std::move (item));
        }

        return { { { "entries", entries }, { "canUndo", ! undoable.empty() }, { "canRedo", ! redoable.empty() } }, false, false,
                 state["revision"].get<long long>(), state["revision"].get<long long>(), json::array() };
    }

    Outcome change (const std::string& command, const json& params)
    {
        needOpen();
        Entry entry;
        entry.command = command;
        entry.params = params;
        auto next = state;
        const auto& meta = params.at ("meta");
        json result = json::object();

        // Files a command copied into the project, taken away again if the command, or its batch, does not go through
        struct Copied
        {
            ~Copied()
            {
                std::error_code ignored;

                if (! keep)
                    for (const auto& file : files)
                        fs::remove (file, ignored);
            }

            std::vector<fs::path> files;
            bool keep = false;
        } copied;

        const auto run = [&] (const std::string& name, const json& itsParams)
        {
            const auto handler = commandHandlers().find (name);

            if (handler == commandHandlers().end())
                refuse ("NOT_YET", "This build does not have " + name + " yet.");

            auto context = contextFor (itsParams, meta);
            context.newId = [&] (const std::string& kind) { entry.made.push_back (makeId (kind)); return entry.made.back(); };
            context.copied = [&] (const fs::path& file) { copied.files.push_back (file); };
            return handler->second (next, context);
        };

        if (command != "batch.apply")
        {
            result = run (command, params);
            auto outcome = commit (std::move (entry), std::move (next), std::move (result), true);
            copied.keep = true;
            return outcome;
        }

        json results = json::array();
        const auto& commands = params["commands"];

        for (std::size_t i = 0; i < commands.size(); ++i)
        {
            const auto name = commands[i]["command"].get<std::string>();
            const auto place = "/commands/" + std::to_string (i);

            try
            {
                if (! schemas.hasCommand (name))
                    refuse ("INVALID", "There is no command \"" + name + "\".", { { "at", place + "/command" } });

                if (! schemas.changesProject (name) || name == "batch.apply" || name == "project.create" || name.rfind ("history.", 0) == 0)
                    refuse ("INVALID", name + " can't be part of a batch.", { { "at", place + "/command" } });

                auto itsParams = commands[i]["params"];

                if (itsParams.contains ("meta"))
                    refuse ("INVALID", "A command inside a batch has no meta of its own.", { { "at", place + "/params/meta" } });

                itsParams["meta"] = meta;

                if (const auto problem = schemas.checkParams (name, itsParams))
                    refuse ("INVALID", problem->message, { { "at", place + "/params" + problem->at } });

                results.push_back (run (name, itsParams));
            }
            catch (CommandError& error)
            {
                // Which one of the batch it was, for whoever has to correct it
                error.data["index"] = i;
                error.message = "Command " + std::to_string (i + 1) + " of the batch (" + name + "): " + error.message + " None of the batch was applied.";
                throw;
            }
        }

        auto outcome = commit (std::move (entry), std::move (next), { { "results", results } }, true);
        copied.keep = true;

        for (auto& one : outcome.result["results"])
            one["revision"] = outcome.revision;

        return outcome;
    }
};

//==============================================================================
ProjectHost::ProjectHost (const Schemas& schemas, ProjectOptions options) : impl (std::make_unique<Impl> (schemas, std::move (options))) {}

ProjectHost::~ProjectHost()
{
    impl->closeProject();
}

bool ProjectHost::isOpen() const                    { return impl->open; }
const json& ProjectHost::state() const              { return impl->state; }
fs::path ProjectHost::folder() const                { return impl->folder; }
void ProjectHost::close()                           { impl->closeProject(); }
json ProjectHost::summary() const                   { return summaryOf (impl->state); }

json ProjectHost::stateAt (const std::string& checkpointId) const
{
    if (! impl->open)
        refuse ("NO_PROJECT", "No project is open.");

    const auto& checkpoints = impl->state["checkpoints"];
    const auto found = std::find_if (checkpoints.begin(), checkpoints.end(), [&] (const json& c) { return c["id"] == checkpointId; });

    if (found == checkpoints.end())
        refuse ("NOT_FOUND", "There is no checkpoint " + checkpointId + ".", { { "options", checkpoints } });

    try
    {
        return impl->replay (static_cast<std::size_t> ((*found)["seq"].get<long long>()));
    }
    catch (const json::exception&)
    {
        refuse ("INTERNAL", "The command log could not be followed back to that checkpoint.");
    }
}

void ProjectHost::save()
{
    if (impl->open)
        impl->writeSnapshot();
}

Outcome ProjectHost::execute (const std::string& command, const json& params)
{
    if (! impl->schemas.hasCommand (command))
        refuse ("INVALID", "There is no command \"" + command + "\".");

    if (const auto problem = impl->schemas.checkParams (command, params))
        refuse ("INVALID", problem->message, { { "at", problem->at } });

    if (command == "project.create")
        return impl->create (params);

    if (command == "project.open")
        return impl->openFolder (params);

    if (command == "project.getState")
    {
        impl->needOpen();
        const auto detail = params.value ("detail", "summary");
        json result = { { "detail", detail } };
        result[detail == "full" ? "project" : "summary"] = detail == "full" ? impl->state : summaryOf (impl->state);
        const auto revision = impl->state["revision"].get<long long>();
        return { std::move (result), false, false, revision, revision, json::array() };
    }

    if (command.rfind ("history.", 0) == 0)
        return impl->history (command, params);

    // What the effects are does not depend on a project
    if (command == "plugin.list")
    {
        const auto revision = impl->open ? impl->state["revision"].get<long long>() : 0;
        const auto scanned = impl->options.scannedPlugins ? impl->options.scannedPlugins() : json::object();
        return { { { "effects", bundledEffects() }, { "plugins", scanned.value ("plugins", json::array()) }, { "blocked", scanned.value ("blocked", json::array()) } },
                 false, false, revision, revision, json::array() };
    }

    if (! impl->schemas.changesProject (command))
    {
        impl->needOpen();
        const auto query = queryHandlers().find (command);

        if (query == queryHandlers().end())
            refuse ("NOT_YET", "This build does not have " + command + " yet.");

        const auto revision = impl->state["revision"].get<long long>();
        return { query->second (impl->state, params), false, false, revision, revision, json::array() };
    }

    return impl->change (command, params);
}

std::vector<json> ProjectHost::readLog (const fs::path& folder)
{
    std::vector<json> lines;
    std::ifstream file (folder / "commands.jsonl", std::ios::binary);
    std::string line;

    while (std::getline (file, line))
    {
        auto parsed = json::parse (line, nullptr, false);

        if (file.eof() || ! parsed.is_object())
            break;

        lines.push_back (std::move (parsed));
    }

    return lines;
}

} // namespace gk
