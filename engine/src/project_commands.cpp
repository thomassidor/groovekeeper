#include "project_commands.h"

#include "automation.h"
#include "made_sound.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <set>

using json = nlohmann::json;
namespace fs = std::filesystem;

namespace gk
{

//==============================================================================
Timeline::Timeline (const json& state)
{
    double seconds = 0, lastBeat = 0, lastBpm = 120;

    for (const auto& point : state.at ("tempoMap"))
    {
        const auto beat = point.at ("beat").get<double>();
        seconds += (beat - lastBeat) * 60.0 / lastBpm;
        lastBeat = beat;
        lastBpm = point.at ("bpm").get<double>();
        points.push_back ({ beat, lastBpm, seconds });
    }

    if (points.empty())
        points.push_back ({ 0, 120, 0 });

    const auto& signature = state.at ("timeSignature");
    beatLength = 4.0 / signature.at ("denominator").get<double>();
    beatsPerBar = signature.at ("numerator").get<double>() * beatLength;
}

double Timeline::secondsAt (double beats) const
{
    auto at = points.front();

    for (const auto& point : points)
        if (point.beat <= beats)
            at = point;

    return at.seconds + (beats - at.beat) * 60.0 / at.bpm;
}

double Timeline::beatsAt (double seconds) const
{
    auto at = points.front();

    for (const auto& point : points)
        if (point.seconds <= seconds)
            at = point;

    return at.beat + (seconds - at.seconds) * at.bpm / 60.0;
}

double Timeline::beatsOf (const json& position) const
{
    if (position.contains ("beats"))
        return position["beats"].get<double>();

    if (position.contains ("seconds"))
        return beatsAt (position["seconds"].get<double>());

    return (position.at ("bar").get<double>() - 1.0) * beatsPerBar + (position.value ("beat", 1.0) - 1.0) * beatLength;
}

json Timeline::place (double beats) const
{
    const auto bar = std::floor (beats / beatsPerBar + 1.0e-9);
    return { { "beats", beats }, { "seconds", secondsAt (beats) }, { "bar", static_cast<long long> (bar) + 1 }, { "beat", (beats - bar * beatsPerBar) / beatLength + 1.0 } };
}

std::vector<double> Timeline::changes() const
{
    std::vector<double> beats;

    for (const auto& point : points)
        beats.push_back (point.beat);

    return beats;
}

//==============================================================================
ClipTime::ClipTime (const json& clip, const Timeline& t)
    : timeline (t), startBeats (clip.at ("startBeats").get<double>()), offset (clip.at ("offsetSeconds").get<double>()),
      length (clip.at ("lengthSeconds").get<double>())
{
    startSeconds = timeline.secondsAt (startBeats);
    const auto& stretch = clip.at ("stretch");

    if (! stretch.is_object())
        return;

    pitch = stretch.value ("pitchSemitones", 0.0);

    if (stretch.contains ("markers"))
    {
        for (const auto& marker : stretch["markers"])
            markers.emplace_back (marker.at ("seconds").get<double>(), marker.at ("beats").get<double>());

        if (markers.size() >= 2)
        {
            kind = Kind::markers;
            beatAtOffset = audioBeatAt (offset);
        }
    }
    else if (const auto r = stretch.value ("timeRatio", 1.0); r != 1.0)
    {
        kind = Kind::ratio;
        ratio = r;
    }
}

// The two markers a place lies between: the nearest two when it lies outside them all
double ClipTime::audioBeatAt (double seconds) const
{
    size_t i = 1;

    while (i + 1 < markers.size() && markers[i].first < seconds)
        ++i;

    const auto& a = markers[i - 1];
    const auto& b = markers[i];
    return a.second + (seconds - a.first) * (b.second - a.second) / (b.first - a.first);
}

double ClipTime::sourceAtAudioBeat (double beat) const
{
    size_t i = 1;

    while (i + 1 < markers.size() && markers[i].second < beat)
        ++i;

    const auto& a = markers[i - 1];
    const auto& b = markers[i];
    return a.first + (beat - a.second) * (b.first - a.first) / (b.second - a.second);
}

double ClipTime::timelineAt (double sourceSeconds) const
{
    switch (kind)
    {
        case Kind::ratio:   return startSeconds + (sourceSeconds - offset) * ratio;
        case Kind::markers: return timeline.secondsAt (startBeats + audioBeatAt (sourceSeconds) - beatAtOffset);
        case Kind::plain:   break;
    }

    return startSeconds + (sourceSeconds - offset);
}

double ClipTime::sourceAt (double timelineSeconds) const
{
    switch (kind)
    {
        case Kind::ratio:   return offset + (timelineSeconds - startSeconds) / ratio;
        case Kind::markers: return sourceAtAudioBeat (timeline.beatsAt (timelineSeconds) - startBeats + beatAtOffset);
        case Kind::plain:   break;
    }

    return offset + (timelineSeconds - startSeconds);
}

bool ClipTime::stretched() const
{
    if (pitch != 0.0)
        return true;

    if (kind == Kind::plain)
        return false;

    // As recorded, if nothing in the clip is moved by half a sample at the highest rate a file can have
    const auto all = corners();

    for (const auto& [source, timelineSeconds] : all)
        if (std::abs ((timelineSeconds - start()) - (source - offset)) > 0.5 / 384000.0)
            return true;

    return false;
}

std::vector<std::pair<double, double>> ClipTime::corners() const
{
    const auto last = offset + length;
    std::vector<std::pair<double, double>> all { { offset, start() } };

    if (kind == Kind::markers)
    {
        std::vector<double> inside;

        for (const auto& marker : markers)
            inside.push_back (marker.first);

        // A change of tempo is a change of speed too
        for (const auto beat : timeline.changes())
            inside.push_back (sourceAt (timeline.secondsAt (beat)));

        std::sort (inside.begin(), inside.end());

        for (const auto seconds : inside)
            if (seconds > all.back().first + 1.0e-6 && seconds < last - 1.0e-6)
                all.emplace_back (seconds, timelineAt (seconds));
    }

    all.emplace_back (last, end());
    return all;
}

namespace
{
    // Two times count as the same when they are closer than this: far below one sample at any rate
    constexpr double tiny = 1.0e-9;
    // The shortest clip there is
    constexpr double shortest = 0.001;

    bool fromAi (const Context& c)
    {
        return c.source == "agent" || c.source == "mcp";
    }

    json& listOf (json& state, const char* name)
    {
        return state.at (name);
    }

    json brief (const json& track)
    {
        return { { "id", track["id"] }, { "name", track["name"] }, { "kind", track["kind"] } };
    }

    json tracksInBrief (const json& state)
    {
        json all = json::array();

        for (const auto& track : state.at ("tracks"))
            all.push_back (brief (track));

        return all;
    }

    json& trackOf (json& state, const std::string& id, const char* at = "/trackId")
    {
        for (auto& track : listOf (state, "tracks"))
            if (track["id"] == id)
                return track;

        refuse ("NOT_FOUND", "There is no track " + id + ".", { { "at", at }, { "options", tracksInBrief (state) } });
    }

    // "Leave as is": the agent and MCP may not change this track, nor anything on it
    void leaveAsIs (const json& track, const Context& c)
    {
        if (track["locked"].get<bool>() && fromAi (c))
            refuse ("LOCKED", "The track \"" + track["name"].get<std::string>() + "\" is marked \"leave as is\".", { { "trackId", track["id"] }, { "name", track["name"] } });
    }

    // A track that is about to be changed: found, not locked for this sender, and not changed behind its back
    json& trackToChange (json& state, Context& c, const std::string& id, const char* at = "/trackId")
    {
        auto& track = trackOf (state, id, at);
        leaveAsIs (track, c);
        auto withoutClips = track;
        withoutClips.erase ("clips");
        c.basedOn (id, withoutClips);
        return track;
    }

    struct Found
    {
        json* track;
        std::size_t index;
        json& clip() const { return (*track)["clips"][index]; }
    };

    Found clipOf (json& state, const std::string& id)
    {
        for (auto& track : listOf (state, "tracks"))
        {
            auto& clips = track["clips"];

            for (std::size_t i = 0; i < clips.size(); ++i)
                if (clips[i]["id"] == id)
                    return { &track, i };
        }

        refuse ("NOT_FOUND", "There is no clip " + id + ".", { { "at", "/clipId" } });
    }

    Found clipToChange (json& state, Context& c)
    {
        const auto id = c.params["clipId"].get<std::string>();
        const auto found = clipOf (state, id);
        leaveAsIs (*found.track, c);
        c.basedOn (id, found.clip());
        return found;
    }

    const json& assetOf (const json& state, const std::string& id)
    {
        for (const auto& asset : state.at ("assets"))
            if (asset["id"] == id)
                return asset;

        json options = json::array();

        for (const auto& asset : state.at ("assets"))
            options.push_back ({ { "id", asset["id"] }, { "name", asset["name"] } });

        refuse ("NOT_FOUND", "There is no asset " + id + ".", { { "at", "/assetId" }, { "options", options } });
    }

    bool idTaken (const json& state, const std::string& id)
    {
        for (const char* list : { "assets", "parts", "sections", "tracks", "checkpoints" })
            for (const auto& item : state.at (list))
                if (item["id"] == id)
                    return true;

        for (const auto& track : state.at ("tracks"))
        {
            for (const auto& clip : track["clips"])
                if (clip["id"] == id)
                    return true;

            for (const auto& plugin : track["plugins"])
                if (plugin["id"] == id)
                    return true;
        }

        for (const auto& part : state.at ("parts"))
            for (const auto& variant : part["variants"])
                if (variant["id"] == id || variant["variantSetId"] == id)
                    return true;

        return false;
    }

    // The id the sender asked for, if it is free, or a new one
    std::string idFor (const json& state, Context& c, const char* field, const char* kind)
    {
        if (! c.params.contains (field))
            return c.newId (kind);

        const auto id = c.params[field].get<std::string>();

        if (idTaken (state, id))
            refuse ("EXISTS", "The id " + id + " is taken.", { { "at", std::string ("/") + field } });

        return id;
    }

    // Keeps the clips of a track in the order they sound in
    void sortClips (json& track)
    {
        auto& clips = track["clips"];
        std::stable_sort (clips.begin(), clips.end(), [] (const json& a, const json& b) { return a["startBeats"].get<double>() < b["startBeats"].get<double>(); });
    }

    //==============================================================================
    json setTempo (json& state, Context& c)
    {
        const bool one = c.params.contains ("bpm"), map = c.params.contains ("tempoMap");

        if (one && map)
            refuse ("INVALID", "Give bpm or tempoMap, not both.", { { "at", "/tempoMap" } });

        if (! one && ! map && ! c.params.contains ("timeSignature"))
            refuse ("INVALID", "Give bpm, tempoMap or timeSignature.", { { "at", "" } });

        if (one || map)
        {
            c.basedOn ("tempoMap", state["tempoMap"]);

            if (one)
            {
                state["tempoMap"] = json::array ({ { { "beat", 0 }, { "bpm", c.params["bpm"] } } });
            }
            else
            {
                const auto& points = c.params["tempoMap"];

                if (points[0]["beat"].get<double>() != 0.0)
                    refuse ("INVALID", "The first tempo point is at beat 0.", { { "at", "/tempoMap/0/beat" } });

                for (std::size_t i = 1; i < points.size(); ++i)
                    if (! (points[i]["beat"].get<double>() > points[i - 1]["beat"].get<double>()))
                        refuse ("INVALID", "Each tempo point comes after the one before it.", { { "at", "/tempoMap/" + std::to_string (i) + "/beat" } });

                state["tempoMap"] = points;
            }
        }

        if (c.params.contains ("timeSignature"))
        {
            c.basedOn ("timeSignature", state["timeSignature"]);
            state["timeSignature"] = c.params["timeSignature"];
        }

        return json::object();
    }

    json setKey (json& state, Context& c)
    {
        c.basedOn ("key", state["key"]);
        state["key"] = c.params["key"];
        return json::object();
    }

    json setBrief (json& state, Context& c)
    {
        c.basedOn ("brief", state["brief"]);
        state["brief"] = c.params["brief"];
        return json::object();
    }

    json setImportReport (json& state, Context& c)
    {
        c.basedOn ("importReport", state["importReport"]);
        state["importReport"] = c.params["report"];
        return json::object();
    }

    //==============================================================================
    // Sections: named runs of bars. Which variant plays in which is the arrangement's, in M5.
    json createSection (json& state, Context& c)
    {
        const auto start = c.params["startBar"].get<long long>(), length = c.params["lengthBars"].get<long long>();

        for (const auto& other : state["sections"])
        {
            const auto otherStart = other["startBar"].get<long long>(), otherLength = other["lengthBars"].get<long long>();

            if (start < otherStart + otherLength && otherStart < start + length)
                refuse ("INVALID", "Bars " + std::to_string (start) + " to " + std::to_string (start + length - 1) + " run into the section \"" + other["name"].get<std::string>()
                                   + "\", which holds bars " + std::to_string (otherStart) + " to " + std::to_string (otherStart + otherLength - 1) + ".",
                        { { "at", "/startBar" }, { "current", other } });
        }

        const json section = { { "id", idFor (state, c, "id", "sec") }, { "name", c.params["name"] }, { "startBar", start }, { "lengthBars", length }, { "choices", json::array() } };
        auto& sections = state["sections"];
        sections.push_back (section);
        std::stable_sort (sections.begin(), sections.end(), [] (const json& a, const json& b) { return a["startBar"].get<long long>() < b["startBar"].get<long long>(); });
        return { { "section", section } };
    }

    json deleteSection (json& state, Context& c)
    {
        const auto id = c.params["sectionId"].get<std::string>();
        auto& sections = state["sections"];
        const auto found = std::find_if (sections.begin(), sections.end(), [&] (const json& s) { return s["id"] == id; });

        if (found == sections.end())
        {
            json all = json::array();

            for (const auto& section : sections)
                all.push_back ({ { "id", section["id"] }, { "name", section["name"] }, { "startBar", section["startBar"] } });

            refuse ("NOT_FOUND", "There is no section " + id + ".", { { "at", "/sectionId" }, { "options", all } });
        }

        c.basedOn (id, *found);
        sections.erase (found);
        return json::object();
    }

    // Which variant of a part plays in a section. It is the record of a choice: the clips themselves are placed
    // with clip.add. A variant of a linked set brings the others of its set with it, each for its own part.
    json chooseVariant (json& state, Context& c)
    {
        const auto id = c.params["sectionId"].get<std::string>();
        auto& sections = state["sections"];
        const auto section = std::find_if (sections.begin(), sections.end(), [&] (const json& s) { return s["id"] == id; });

        if (section == sections.end())
        {
            json all = json::array();

            for (const auto& one : sections)
                all.push_back ({ { "id", one["id"] }, { "name", one["name"] }, { "startBar", one["startBar"] } });

            refuse ("NOT_FOUND", "There is no section " + id + ".", { { "at", "/sectionId" }, { "options", all } });
        }

        const auto partId = c.params["partId"].get<std::string>();
        auto& parts = state["parts"];
        const auto part = std::find_if (parts.begin(), parts.end(), [&] (const json& p) { return p["id"] == partId; });

        if (part == parts.end())
        {
            json all = json::array();

            for (const auto& one : parts)
                all.push_back ({ { "id", one["id"] }, { "name", one["name"] } });

            refuse ("NOT_FOUND", "There is no part " + partId + ".", { { "at", "/partId" }, { "options", all } });
        }

        c.basedOn (id, *section);

        // For each part it is about: the variant that is chosen, or null for none
        std::vector<std::pair<json, json>> chosen;

        if (c.params["variantId"].is_null())
        {
            chosen.push_back ({ partId, nullptr });
        }
        else
        {
            const auto variantId = c.params["variantId"].get<std::string>();
            const auto& variants = (*part)["variants"];
            const auto variant = std::find_if (variants.begin(), variants.end(), [&] (const json& v) { return v["id"] == variantId; });

            if (variant == variants.end())
            {
                json all = json::array();

                for (const auto& one : variants)
                    all.push_back ({ { "id", one["id"] }, { "name", one["name"] } });

                refuse ("INVALID", "The variant " + variantId + " is not one of the part \"" + (*part)["name"].get<std::string>() + "\".", { { "at", "/variantId" }, { "options", all } });
            }

            chosen.push_back ({ partId, variantId });
            const json set = (*variant)["variantSetId"];

            if (! set.is_null())
                for (const auto& other : parts)
                    if (other["id"] != partId)
                        for (const auto& one : other["variants"])
                            if (one["variantSetId"] == set)
                            {
                                chosen.push_back ({ other["id"], one["id"] });
                                break;
                            }
        }

        auto& choices = (*section)["choices"];

        for (const auto& [forPart, variantId] : chosen)
        {
            choices.erase (std::remove_if (choices.begin(), choices.end(), [&] (const json& choice) { return choice["partId"] == forPart; }), choices.end());

            if (! variantId.is_null())
                choices.push_back ({ { "partId", forPart }, { "variantId", variantId } });
        }

        return { { "section", *section } };
    }

    //==============================================================================
    // Assets

    // A file name that is safe on every system, and free in the project's audio folder
    fs::path freeNameIn (const fs::path& folder, const fs::path& wanted, const json& state)
    {
        auto stem = textOf (wanted.stem()), extension = textOf (wanted.extension());

        for (auto& ch : stem)
            if (static_cast<unsigned char> (ch) < 32 || std::string ("\\/:*?\"<>|").find (ch) != std::string::npos)
                ch = '_';

        while (! stem.empty() && (stem.back() == ' ' || stem.back() == '.'))
            stem.pop_back();

        if (stem.empty())
            stem = "audio";

        // Short enough for the schema and for every file system, cut between characters and not inside one
        while (stem.size() > 120)
        {
            stem.pop_back();

            while (! stem.empty() && (static_cast<unsigned char> (stem.back()) & 0xC0) == 0x80)
                stem.pop_back();
        }

        std::transform (extension.begin(), extension.end(), extension.begin(), [] (unsigned char ch) { return static_cast<char> (std::tolower (ch)); });

        for (int n = 1;; ++n)
        {
            const auto name = stem + (n == 1 ? "" : " " + std::to_string (n)) + extension;
            const auto file = "audio/" + name;
            std::error_code ignored;
            // Taken if a file is there, or an asset names it: with different letter case too, as some systems see those as one
            auto lower = file;
            std::transform (lower.begin(), lower.end(), lower.begin(), [] (unsigned char ch) { return static_cast<char> (std::tolower (ch)); });

            const bool named = std::any_of (state.at ("assets").begin(), state.at ("assets").end(), [&] (const json& asset)
            {
                auto other = asset["file"].get<std::string>();
                std::transform (other.begin(), other.end(), other.begin(), [] (unsigned char ch) { return static_cast<char> (std::tolower (ch)); });
                return other == lower;
            });

            if (! named && ! fs::exists (folder / "audio" / pathOf (name), ignored))
                return pathOf (name);
        }
    }

    json importAsset (json& state, Context& c)
    {
        const auto source = pathOf (c.params["path"].get<std::string>());

        if (! source.is_absolute())
            refuse ("INVALID", "The file has to be given with its full path.", { { "at", "/path" } });

        std::error_code problem;

        if (! fs::is_regular_file (source, problem))
            refuse ("NOT_FOUND", "There is no file " + textOf (source) + ".", { { "at", "/path" } });

        if (! c.probeAudio)
            refuse ("UNSUPPORTED", "This engine can't read audio files.");

        const auto info = c.probeAudio (source);

        if (info.channels < 1 || info.channels > 2)
            refuse ("UNSUPPORTED", "The file has " + std::to_string (info.channels) + " channels. Mono and stereo files can be imported.", { { "at", "/path" }, { "options", { 1, 2 } } });

        if (! (info.lengthSeconds > 0) || ! (info.sampleRate >= 8000 && info.sampleRate <= 384000))
            refuse ("UNSUPPORTED", "The file holds no audio the engine can use.", { { "at", "/path" } });

        const auto id = idFor (state, c, "id", "ast");
        const auto name = freeNameIn (c.folder, source.filename(), state);
        const auto target = c.folder / "audio" / name;
        fs::create_directories (c.folder / "audio", problem);
        fs::copy_file (source, target, problem);

        if (problem)
        {
            // What was written of it before it failed does not stay: the next import would step round it
            const auto why = problem.message();
            fs::remove (target, problem);
            refuse ("IO", "The file could not be copied into the project: " + why);
        }

        c.copied (target);
        // The copy is the project's own, and is not written to again by anyone
        fs::permissions (target, fs::perms::owner_write | fs::perms::group_write | fs::perms::others_write, fs::perm_options::remove, problem);

        const json asset = { { "id", id }, { "file", "audio/" + textOf (name) },
                             { "name", c.params.contains ("name") ? c.params["name"].get<std::string>() : textOf (name.stem()) },
                             { "sampleRate", info.sampleRate }, { "channels", info.channels }, { "lengthSeconds", info.lengthSeconds },
                             { "bytes", static_cast<long long> (fs::file_size (target, problem)) } };
        state["assets"].push_back (asset);
        return { { "asset", asset } };
    }

    // A sound of the engine's own making: made from its recipe into the project's audio folder. The recipe stays
    // with it, so the file can be made again, and the project says how the sound came to be.
    json makeAsset (json& state, Context& c)
    {
        const auto& given = c.params["recipe"];
        SoundRecipe recipe;
        recipe.kind = given["kind"].get<std::string>();
        recipe.seconds = given["seconds"].get<double>();
        recipe.bright = given["bright"].get<double>();
        recipe.toneHz = given["toneHz"].get<double>();
        recipe.seed = given["seed"].get<std::uint32_t>();

        static const std::map<std::string, std::string> words { { "riser", "Riser" }, { "downer", "Downer" }, { "subDrop", "Sub drop" }, { "impact", "Impact" } };
        const auto id = idFor (state, c, "id", "ast");
        const auto shown = c.params.contains ("name") ? c.params["name"].get<std::string>() : words.at (recipe.kind);
        const auto name = freeNameIn (c.folder, pathOf (shown + ".wav"), state);
        const auto target = c.folder / "audio" / name;
        std::error_code problem;
        fs::create_directories (c.folder / "audio", problem);
        const auto sound = makeSound (recipe);

        if (! writeMadeSound (target, sound))
            refuse ("IO", "The sound could not be written into the project.");

        c.copied (target);
        const json asset = { { "id", id }, { "file", "audio/" + textOf (name) }, { "name", shown },
                             { "sampleRate", madeSoundRate }, { "channels", 2 }, { "lengthSeconds", static_cast<double> (sound.size() / 2) / madeSoundRate },
                             { "bytes", static_cast<long long> (fs::file_size (target, problem)) }, { "made", given } };
        state["assets"].push_back (asset);
        return { { "asset", asset } };
    }

    json listAssets (const json& state, const json&)
    {
        return { { "assets", state.at ("assets") } };
    }

    //==============================================================================
    // Tracks

    std::size_t masterIndex (const json& state)
    {
        const auto& tracks = state.at ("tracks");

        for (std::size_t i = 0; i < tracks.size(); ++i)
            if (tracks[i]["kind"] == "master")
                return i;

        refuse ("INTERNAL", "The project has no master track.");
    }

    void needPart (const json& state, const json& partId)
    {
        if (partId.is_null())
            return;

        for (const auto& part : state.at ("parts"))
            if (part["id"] == partId)
                return;

        json options = json::array();

        for (const auto& part : state.at ("parts"))
            options.push_back ({ { "id", part["id"] }, { "name", part["name"] } });

        refuse ("NOT_FOUND", "There is no part " + partId.get<std::string>() + ".", { { "at", "/partId" }, { "options", options } });
    }

    //==============================================================================
    // Parts and their variants

    json partsInBrief (const json& state)
    {
        json all = json::array();

        for (const auto& part : state.at ("parts"))
            all.push_back ({ { "id", part["id"] }, { "name", part["name"] }, { "role", part["role"] } });

        return all;
    }

    json& partOf (json& state, const std::string& id)
    {
        for (auto& part : listOf (state, "parts"))
            if (part["id"] == id)
                return part;

        refuse ("NOT_FOUND", "There is no part " + id + ".", { { "at", "/partId" }, { "options", partsInBrief (state) } });
    }

    // A part that is about to be changed: found, and not changed behind the sender's back
    json& partToChange (json& state, Context& c, const std::string& id)
    {
        auto& part = partOf (state, id);
        auto withoutVariants = part;
        withoutVariants.erase ("variants");
        c.basedOn (id, withoutVariants);
        return part;
    }

    struct FoundVariant
    {
        json* part;
        std::size_t index;
        json& variant() const { return (*part)["variants"][index]; }
    };

    FoundVariant variantOf (json& state, const std::string& id, const std::string& at = "/variantId")
    {
        for (auto& part : listOf (state, "parts"))
        {
            auto& variants = part["variants"];

            for (std::size_t i = 0; i < variants.size(); ++i)
                if (variants[i]["id"] == id)
                    return { &part, i };
        }

        refuse ("NOT_FOUND", "There is no variant " + id + ".", { { "at", at } });
    }

    // Sections choose a variant for a part. A choice whose part or variant is gone goes too.
    void dropChoices (json& state, const std::string& field, const std::string& id)
    {
        for (auto& section : state["sections"])
        {
            auto& choices = section["choices"];
            choices.erase (std::remove_if (choices.begin(), choices.end(), [&] (const json& choice) { return choice[field] == id; }), choices.end());
        }
    }

    // A set of one is no set
    void tidySets (json& state)
    {
        std::map<std::string, int> members;

        for (const auto& part : state["parts"])
            for (const auto& variant : part["variants"])
                if (variant["variantSetId"].is_string())
                    ++members[variant["variantSetId"].get<std::string>()];

        for (auto& part : state["parts"])
            for (auto& variant : part["variants"])
                if (variant["variantSetId"].is_string() && members[variant["variantSetId"].get<std::string>()] < 2)
                    variant["variantSetId"] = nullptr;
    }

    json createPart (json& state, Context& c)
    {
        const json part = { { "id", idFor (state, c, "id", "prt") }, { "name", c.params["name"] }, { "role", c.params.value ("role", "unknown") },
                            { "variants", json::array() } };
        state["parts"].push_back (part);
        return { { "part", part } };
    }

    json updatePart (json& state, Context& c)
    {
        auto& part = partToChange (state, c, c.params["partId"].get<std::string>());

        if (! c.params.contains ("name") && ! c.params.contains ("role"))
            refuse ("INVALID", "Give a name or a role.", { { "at", "" } });

        for (const char* field : { "name", "role" })
            if (c.params.contains (field))
                part[field] = c.params[field];

        return json::object();
    }

    json deletePart (json& state, Context& c)
    {
        const auto id = c.params["partId"].get<std::string>();
        partToChange (state, c, id);

        // Tracks of the part are changed too: and may be marked "leave as is"
        for (auto& track : state["tracks"])
            if (track["partId"] == id)
            {
                leaveAsIs (track, c);
                track["partId"] = nullptr;
            }

        dropChoices (state, "partId", id);
        auto& parts = state["parts"];
        parts.erase (std::find_if (parts.begin(), parts.end(), [&] (const json& p) { return p["id"] == id; }));
        tidySets (state);
        return json::object();
    }

    json assignVariant (json& state, Context& c)
    {
        auto& part = partToChange (state, c, c.params["partId"].get<std::string>());
        const auto& asset = assetOf (state, c.params["assetId"].get<std::string>());
        const auto whole = asset["lengthSeconds"].get<double>();
        const auto offset = c.params.value ("offsetSeconds", 0.0);

        if (offset >= whole - tiny)
            refuse ("INVALID", "The file \"" + asset["name"].get<std::string>() + "\" is " + std::to_string (whole) + " seconds long: a variant can't begin there.",
                    { { "at", "/offsetSeconds" }, { "range", { { "min", 0 }, { "max", whole } } } });

        const auto length = c.params.value ("lengthSeconds", whole - offset);

        if (offset + length > whole + tiny)
            refuse ("INVALID", "The file \"" + asset["name"].get<std::string>() + "\" has " + std::to_string (whole - offset) + " seconds from there.",
                    { { "at", "/lengthSeconds" }, { "range", { { "min", 0 }, { "max", whole - offset } } } });

        const json variant = { { "id", idFor (state, c, "id", "var") }, { "assetId", asset["id"] }, { "offsetSeconds", offset }, { "lengthSeconds", length },
                               { "name", c.params.contains ("name") ? c.params["name"] : asset["name"] }, { "notes", c.params.value ("notes", "") },
                               { "variantSetId", nullptr } };
        part["variants"].push_back (variant);
        return { { "variant", variant } };
    }

    json removeVariant (json& state, Context& c)
    {
        const auto id = c.params["variantId"].get<std::string>();
        const auto found = variantOf (state, id);
        c.basedOn (id, found.variant());
        auto& variants = (*found.part)["variants"];
        variants.erase (variants.begin() + static_cast<std::ptrdiff_t> (found.index));
        dropChoices (state, "variantId", id);
        tidySets (state);
        return json::object();
    }

    json linkVariantSet (json& state, Context& c)
    {
        const auto& ids = c.params["variantIds"];
        const bool unlink = c.params.contains ("variantSetId") && c.params["variantSetId"].is_null();
        std::vector<FoundVariant> found;

        for (std::size_t i = 0; i < ids.size(); ++i)
        {
            const auto id = ids[i].get<std::string>();
            found.push_back (variantOf (state, id, "/variantIds/" + std::to_string (i)));
            c.basedOn (id, found.back().variant());
        }

        if (unlink)
        {
            for (const auto& f : found)
                f.variant()["variantSetId"] = nullptr;

            tidySets (state);
            return { { "variantSetId", nullptr } };
        }

        std::string set;

        if (c.params.contains ("variantSetId"))
        {
            set = c.params["variantSetId"].get<std::string>();

            // An id that is in use for something else than a set is not a set
            for (const char* list : { "assets", "parts", "sections", "tracks", "checkpoints" })
                for (const auto& item : state.at (list))
                    if (item["id"] == set)
                        refuse ("EXISTS", "The id " + set + " is taken.", { { "at", "/variantSetId" } });
        }
        else
        {
            if (ids.size() < 2)
                refuse ("INVALID", "A new set needs two variants or more.", { { "at", "/variantIds" }, { "range", { { "min", 2 }, { "max", 64 } } } });

            set = c.newId ("set");
        }

        for (const auto& f : found)
            f.variant()["variantSetId"] = set;

        // One set holds at most one variant of a part: they are chosen together, and a section has one variant for a part
        for (const auto& part : state["parts"])
        {
            int inSet = 0;

            for (const auto& variant : part["variants"])
                inSet += variant["variantSetId"] == set ? 1 : 0;

            if (inSet > 1)
                refuse ("INVALID", "Two variants of the part \"" + part["name"].get<std::string>() + "\" would be in one set. A set links variants of different parts.",
                        { { "at", "/variantIds" }, { "partId", part["id"] } });
        }

        tidySets (state);

        // Alone in a set that is not there yet: nothing was linked
        if (! found.front().variant()["variantSetId"].is_string())
            refuse ("INVALID", "A set needs two variants or more.", { { "at", "/variantIds" }, { "range", { { "min", 2 }, { "max", 64 } } } });

        return { { "variantSetId", set } };
    }

    //==============================================================================
    void notTheMaster (const json& track, const char* what)
    {
        if (track["kind"] == "master")
            refuse ("INVALID", std::string ("The master track ") + what + ".", { { "at", "/trackId" } });
    }

    json createTrack (json& state, Context& c)
    {
        needPart (state, c.params.value ("partId", json()));
        const auto master = masterIndex (state);
        const auto index = c.params.value ("index", master);

        if (index > master)
            refuse ("INVALID", "The master stays last: a new track can be at 0 to " + std::to_string (master) + ".", { { "at", "/index" }, { "range", { { "min", 0 }, { "max", master } } } });

        const json track = { { "id", idFor (state, c, "id", "trk") }, { "kind", c.params["kind"] }, { "name", c.params["name"] },
                             { "colour", c.params.value ("colour", json()) }, { "locked", false }, { "volumeDb", 0.0 }, { "pan", 0.0 },
                             { "mute", false }, { "solo", false }, { "outputTrackId", nullptr }, { "partId", c.params.value ("partId", json()) },
                             { "sends", json::array() }, { "clips", json::array() }, { "plugins", json::array() }, { "automation", json::array() } };
        auto& tracks = state["tracks"];
        tracks.insert (tracks.begin() + static_cast<std::ptrdiff_t> (index), track);
        return { { "track", track } };
    }

    json updateTrack (json& state, Context& c)
    {
        const auto id = c.params["trackId"].get<std::string>();
        auto& track = trackToChange (state, c, id);
        bool any = false;

        if (c.params.contains ("name"))
        {
            track["name"] = c.params["name"];
            any = true;
        }

        if (c.params.contains ("colour"))
        {
            track["colour"] = c.params["colour"];
            any = true;
        }

        if (c.params.contains ("partId"))
        {
            needPart (state, c.params["partId"]);
            track["partId"] = c.params["partId"];
            any = true;
        }

        if (c.params.contains ("index"))
        {
            notTheMaster (track, "stays last");
            const auto last = masterIndex (state) - 1, index = c.params["index"].get<std::size_t>();

            if (index > last)
                refuse ("INVALID", "The master stays last: this track can be at 0 to " + std::to_string (last) + ".", { { "at", "/index" }, { "range", { { "min", 0 }, { "max", last } } } });

            auto& tracks = state["tracks"];
            const auto from = std::find_if (tracks.begin(), tracks.end(), [&] (const json& t) { return t["id"] == id; });
            const json moved = *from;
            tracks.erase (from);
            tracks.insert (tracks.begin() + static_cast<std::ptrdiff_t> (index), moved);
            any = true;
        }

        if (! any)
            refuse ("INVALID", "Give a name, a colour, a part or an index.", { { "at", "" } });

        return json::object();
    }

    // The parameters of a plugin that name a track it listens to
    std::vector<std::string> listeningParameters (const json& plugin)
    {
        std::vector<std::string> ids;

        if (const auto* effect = bundledEffect (plugin["type"].get<std::string>()))
            for (const auto& row : (*effect)["parameters"])
                if (row["kind"] == "track")
                    ids.push_back (row["id"].get<std::string>());

        return ids;
    }

    // The tracks that hear this one: the one it plays into, the returns it sends to, and every track with an
    // effect that listens to it.
    std::vector<std::string> heardBy (const json& state, const std::string& id)
    {
        std::vector<std::string> next;
        std::string master;

        for (const auto& track : state["tracks"])
            if (track["kind"] == "master")
                master = track["id"].get<std::string>();

        for (const auto& track : state["tracks"])
        {
            if (track["id"] == id && track["kind"] != "master")
            {
                next.push_back (track["outputTrackId"].is_string() ? track["outputTrackId"].get<std::string>() : master);

                for (const auto& send : track["sends"])
                    next.push_back (send["toTrackId"].get<std::string>());
            }

            for (const auto& plugin : track["plugins"])
                for (const auto& parameter : listeningParameters (plugin))
                    if (plugin["parameters"].value (parameter, json()) == id)
                        next.push_back (track["id"].get<std::string>());
        }

        return next;
    }

    // Whether the sound of `from` gets, directly or through others, to `to`
    bool reaches (const json& state, const std::string& from, const std::string& to)
    {
        std::set<std::string> seen;
        std::vector<std::string> open { from };

        while (! open.empty())
        {
            const auto at = open.back();
            open.pop_back();

            if (at == to)
                return true;

            if (seen.insert (at).second)
                for (auto& next : heardBy (state, at))
                    open.push_back (std::move (next));
        }

        return false;
    }

    //==============================================================================
    // Automation

    // The lane of a track that automates `target`, or nullptr
    json* laneOf (json& track, const json& target)
    {
        for (auto& lane : track["automation"])
            if (lane["target"] == target)
                return &lane;

        return nullptr;
    }

    void removeLanes (json& track, const std::function<bool (const json& target)>& which)
    {
        auto& lanes = track["automation"];
        lanes.erase (std::remove_if (lanes.begin(), lanes.end(), [&] (const json& lane) { return which (lane["target"]); }), lanes.end());
    }

    // The plain value of something that has a lane is not heard, so setting it is refused: with what to do instead
    [[noreturn]] void refuseAutomated (const std::string& what, const json& track, const json& target, const char* at)
    {
        refuse ("INVALID", what + " of \"" + track["name"].get<std::string>() + "\" is automated: it follows its points, and a plain value would not be heard. "
                           "Change the points with automation.setPoints, or take them away with automation.clear.",
                { { "at", at }, { "trackId", track["id"] }, { "target", target } });
    }

    json deleteTrack (json& state, Context& c)
    {
        const auto id = c.params["trackId"].get<std::string>();
        notTheMaster (trackToChange (state, c, id), "can't be removed");

        // What played into it, sent to it or listened to it is changed too: and may be marked "leave as is"
        for (auto& other : state["tracks"])
        {
            const bool playsInto = other["outputTrackId"] == id;
            auto& sends = other["sends"];
            const bool sendsTo = std::any_of (sends.begin(), sends.end(), [&] (const json& send) { return send["toTrackId"] == id; });
            std::vector<json*> listening;

            if (other["id"] != id)
                for (auto& plugin : other["plugins"])
                    for (const auto& parameter : listeningParameters (plugin))
                        if (plugin["parameters"].value (parameter, json()) == id)
                            listening.push_back (&plugin["parameters"][parameter]);

            if (! playsInto && ! sendsTo && listening.empty())
                continue;

            leaveAsIs (other, c);

            if (playsInto)
                other["outputTrackId"] = nullptr;

            sends.erase (std::remove_if (sends.begin(), sends.end(), [&] (const json& send) { return send["toTrackId"] == id; }), sends.end());
            // And with a send goes what automated it
            removeLanes (other, [&] (const json& target) { return target["kind"] == "send" && target["toTrackId"] == id; });

            // An effect that listened to it listens to its own track again
            for (auto* value : listening)
                *value = nullptr;
        }

        auto& tracks = state["tracks"];
        tracks.erase (std::find_if (tracks.begin(), tracks.end(), [&] (const json& t) { return t["id"] == id; }));
        return json::object();
    }

    json setOnTrack (json& state, Context& c, const char* field)
    {
        auto& track = trackToChange (state, c, c.params["trackId"].get<std::string>());

        if (std::string (field) == "solo" && track["kind"] == "master")
            refuse ("INVALID", "The master track can't be soloed.", { { "at", "/trackId" } });

        if (std::string (field) == "volumeDb" && laneOf (track, { { "kind", "volume" } }) != nullptr)
            refuseAutomated ("The volume", track, { { "kind", "volume" } }, "/volumeDb");

        if (std::string (field) == "pan" && laneOf (track, { { "kind", "pan" } }) != nullptr)
            refuseAutomated ("The pan", track, { { "kind", "pan" } }, "/pan");

        track[field] = c.params[field];
        return json::object();
    }

    json setVolume (json& state, Context& c)   { return setOnTrack (state, c, "volumeDb"); }
    json setPan (json& state, Context& c)      { return setOnTrack (state, c, "pan"); }
    json setMute (json& state, Context& c)     { return setOnTrack (state, c, "mute"); }
    json setSolo (json& state, Context& c)     { return setOnTrack (state, c, "solo"); }

    json setLocked (json& state, Context& c)
    {
        if (fromAi (c))
            refuse ("LOCKED", "Only the user decides which tracks are left as they are.");

        auto& track = trackOf (state, c.params["trackId"].get<std::string>());
        track["locked"] = c.params["locked"];
        return json::object();
    }

    json routeTo (json& state, Context& c)
    {
        const auto id = c.params["trackId"].get<std::string>();
        auto& track = trackToChange (state, c, id);
        notTheMaster (track, "is where everything ends");
        const auto& target = c.params["outputTrackId"];

        if (! target.is_null())
        {
            const auto& bus = trackOf (state, target.get<std::string>(), "/outputTrackId");

            if (bus["kind"] != "bus")
            {
                json options = json::array();

                for (const auto& other : state["tracks"])
                    if (other["kind"] == "bus" && other["id"] != id)
                        options.push_back (brief (other));

                refuse ("INVALID", "A track plays into a bus or into the master (null). \"" + bus["name"].get<std::string>() + "\" is neither.", { { "at", "/outputTrackId" }, { "options", options } });
            }

            // What the bus puts out must not come back here: through the buses it plays into, the returns it sends
            // to, or an effect that listens
            if (reaches (state, target.get<std::string>(), id))
                refuse ("INVALID", "That would make a loop: the sound of \"" + bus["name"].get<std::string>() + "\" already reaches this track, directly or through others.", { { "at", "/outputTrackId" } });
        }

        track["outputTrackId"] = target;
        return json::object();
    }

    json setSend (json& state, Context& c)
    {
        auto& track = trackToChange (state, c, c.params["trackId"].get<std::string>());
        const auto to = c.params["toTrackId"].get<std::string>();
        const auto& target = trackOf (state, to, "/toTrackId");

        if (track["kind"] != "audio" && track["kind"] != "bus")
            refuse ("INVALID", "Audio tracks and buses have sends. \"" + track["name"].get<std::string>() + "\" is neither.", { { "at", "/trackId" } });

        if (target["kind"] != "return")
        {
            json options = json::array();

            for (const auto& other : state["tracks"])
                if (other["kind"] == "return")
                    options.push_back (brief (other));

            refuse ("INVALID", "A send goes to a return track. \"" + target["name"].get<std::string>() + "\" is not one.", { { "at", "/toTrackId" }, { "options", options } });
        }

        auto& sends = track["sends"];
        const auto existing = std::find_if (sends.begin(), sends.end(), [&] (const json& send) { return send["toTrackId"] == to; });

        if (! c.params["levelDb"].is_null() && existing == sends.end() && reaches (state, to, track["id"].get<std::string>()))
            refuse ("INVALID", "That would make a loop: the sound of \"" + target["name"].get<std::string>() + "\" already reaches this track, directly or through others.", { { "at", "/toTrackId" } });

        const json sendTarget = { { "kind", "send" }, { "toTrackId", to } };

        if (c.params["levelDb"].is_null())
        {
            if (existing != sends.end())
                sends.erase (existing);

            // What automated the send goes with it
            removeLanes (track, [&] (const json& lane) { return lane == sendTarget; });
        }
        else if (existing != sends.end())
        {
            if (laneOf (track, sendTarget) != nullptr)
                refuseAutomated ("The level of the send to \"" + target["name"].get<std::string>() + "\"", track, sendTarget, "/levelDb");

            (*existing)["levelDb"] = c.params["levelDb"];
        }
        else
        {
            sends.push_back ({ { "toTrackId", to }, { "levelDb", c.params["levelDb"] } });
        }

        return json::object();
    }

    //==============================================================================
    // Clips

    json& audioTrackToChange (json& state, Context& c, const std::string& id)
    {
        auto& track = trackToChange (state, c, id);

        if (track["kind"] != "audio")
        {
            json options = json::array();

            for (const auto& other : state["tracks"])
                if (other["kind"] == "audio")
                    options.push_back (brief (other));

            refuse ("INVALID", "Clips go on audio tracks. \"" + track["name"].get<std::string>() + "\" is a " + track["kind"].get<std::string>() + " track.", { { "at", "/trackId" }, { "options", options } });
        }

        return track;
    }

    // Fades that no longer fit a clip are shortened: the fade in first, then what is left for the fade out
    void fitFades (json& clip, const Timeline& timeline)
    {
        const auto length = ClipTime (clip, timeline).played();
        const auto in = std::min (clip["fadeInSeconds"].get<double>(), length);
        clip["fadeInSeconds"] = in;
        clip["fadeOutSeconds"] = std::min (clip["fadeOutSeconds"].get<double>(), length - in);
    }

    json addClip (json& state, Context& c)
    {
        auto& track = audioTrackToChange (state, c, c.params["trackId"].get<std::string>());
        const auto& asset = assetOf (state, c.params["assetId"].get<std::string>());
        const auto whole = asset["lengthSeconds"].get<double>();
        const auto offset = c.params.value ("offsetSeconds", 0.0);

        if (offset > whole - shortest)
            refuse ("INVALID", "The file is " + std::to_string (whole) + " seconds long: the clip can't begin at " + std::to_string (offset) + ".",
                    { { "at", "/offsetSeconds" }, { "range", { { "min", 0 }, { "max", std::max (0.0, whole - shortest) } } } });

        const auto length = c.params.value ("lengthSeconds", whole - offset);

        if (length < shortest || offset + length > whole + tiny)
            refuse ("INVALID", "From " + std::to_string (offset) + " seconds, the file has " + std::to_string (whole - offset) + " seconds left.",
                    { { "at", "/lengthSeconds" }, { "range", { { "min", shortest }, { "max", whole - offset } } } });

        const Timeline timeline (state);
        const json clip = { { "id", idFor (state, c, "id", "clp") }, { "assetId", asset["id"] }, { "startBeats", timeline.beatsOf (c.params["at"]) },
                            { "offsetSeconds", offset }, { "lengthSeconds", std::min (length, whole - offset) }, { "gainDb", c.params.value ("gainDb", 0.0) },
                            { "fadeInSeconds", 0.0 }, { "fadeOutSeconds", 0.0 }, { "stretch", nullptr } };
        track["clips"].push_back (clip);
        sortClips (track);
        return { { "clip", clip } };
    }

    json moveClip (json& state, Context& c)
    {
        if (! c.params.contains ("at") && ! c.params.contains ("trackId"))
            refuse ("INVALID", "Give a place (at), a track (trackId), or both.", { { "at", "" } });

        auto found = clipToChange (state, c);
        json clip = found.clip();

        if (c.params.contains ("at"))
            clip["startBeats"] = Timeline (state).beatsOf (c.params["at"]);

        const auto from = (*found.track)["id"].get<std::string>();
        const auto to = c.params.value ("trackId", from);

        if (to == from)
        {
            found.clip() = clip;
            sortClips (*found.track);
            return json::object();
        }

        auto& target = audioTrackToChange (state, c, to);
        // `found` is still good: looking a track up does not move the tracks
        auto& clips = (*found.track)["clips"];
        clips.erase (clips.begin() + static_cast<std::ptrdiff_t> (found.index));
        target["clips"].push_back (clip);
        sortClips (target);
        return json::object();
    }

    // Where a reversed clip is cut, which of its two ends a trim takes from: both would have to be counted from the
    // other end of its piece. Until they are, a reversed clip is put the right way round first.
    void refuseReversed (const json& clip, const char* what)
    {
        if (clip.value ("reversed", false))
            refuse ("UNSUPPORTED", std::string ("A reversed clip can't be ") + what + ". Put it the right way round with clip.setReversed, " + (std::string (what) == "cut" ? "cut it" : "trim it")
                                       + ", and reverse it again.", { { "at", "/clipId" } });
    }

    json trimClip (json& state, Context& c)
    {
        if (! c.params.contains ("start") && ! c.params.contains ("end"))
            refuse ("INVALID", "Give a new start, a new end, or both.", { { "at", "" } });

        const auto found = clipToChange (state, c);
        auto& clip = found.clip();
        refuseReversed (clip, "trimmed");
        const Timeline timeline (state);
        const auto whole = assetOf (state, clip["assetId"].get<std::string>())["lengthSeconds"].get<double>();
        const auto offset = clip["offsetSeconds"].get<double>(), length = clip["lengthSeconds"].get<double>();
        const auto startBeats = clip["startBeats"].get<double>();
        const ClipTime now (clip, timeline);
        const auto start = now.start();

        // Where the file itself begins and ends on the timeline: the clip's edges stay inside that
        const auto fileStart = now.timelineAt (0.0), fileEnd = now.timelineAt (whole);
        const auto newStartBeats = c.params.contains ("start") ? timeline.beatsOf (c.params["start"]) : startBeats;
        const auto newStart = c.params.contains ("start") ? timeline.secondsAt (newStartBeats) : start;
        const auto newEnd = c.params.contains ("end") ? timeline.secondsAt (timeline.beatsOf (c.params["end"])) : now.end();
        const json range = { { "earliestStart", timeline.place (timeline.beatsAt (std::max (0.0, fileStart))) }, { "latestEnd", timeline.place (timeline.beatsAt (fileEnd)) },
                             { "shortestSeconds", shortest } };

        if (newStart < std::max (0.0, fileStart) - tiny)
            refuse ("INVALID", "The clip's file begins at " + std::to_string (std::max (0.0, fileStart)) + " seconds on the timeline: the clip can't start before that.", { { "at", "/start" }, { "range", range } });

        if (newEnd > fileEnd + tiny)
            refuse ("INVALID", "The clip's file ends at " + std::to_string (fileEnd) + " seconds on the timeline: the clip can't end after that.", { { "at", "/end" }, { "range", range } });

        if (newEnd - newStart < shortest)
            refuse ("INVALID", "The end has to come after the start.", { { "at", c.params.contains ("end") ? "/end" : "/start" }, { "range", range } });

        // What the new edges are in the file. An edge that did not move keeps its exact place.
        const auto newOffset = c.params.contains ("start") ? std::clamp (now.sourceAt (newStart), 0.0, whole - shortest) : offset;
        const auto newLast = c.params.contains ("end") ? std::min (now.sourceAt (newEnd), whole) : offset + length;
        clip["startBeats"] = newStartBeats;
        clip["offsetSeconds"] = newOffset;
        clip["lengthSeconds"] = std::min (newLast - newOffset, whole - newOffset);
        fitFades (clip, timeline);
        const json result = { { "clip", clip } };
        sortClips (*found.track);
        return result;
    }

    json splitClip (json& state, Context& c)
    {
        const auto found = clipToChange (state, c);
        const Timeline timeline (state);
        json left = found.clip();
        refuseReversed (left, "cut");
        const ClipTime now (left, timeline);
        const auto start = now.start(), length = now.played();
        const auto atBeats = timeline.beatsOf (c.params["at"]);
        const auto at = timeline.secondsAt (atBeats);

        if (at < start + shortest || at > start + length - shortest)
            refuse ("INVALID", "The cut has to be inside the clip, which runs from " + std::to_string (start) + " to " + std::to_string (start + length) + " seconds.",
                    { { "at", "/at" }, { "range", { { "after", timeline.place (timeline.beatsAt (start + shortest)) }, { "before", timeline.place (timeline.beatsAt (start + length - shortest)) } } } });

        json right = left;
        right["id"] = idFor (state, c, "newId", "clp");
        right["startBeats"] = atBeats;
        // The cut, in the file: both halves keep the stretch, and together they play what the one did
        const auto offset = left["offsetSeconds"].get<double>(), cut = now.sourceAt (at);
        right["offsetSeconds"] = cut;
        right["lengthSeconds"] = offset + left["lengthSeconds"].get<double>() - cut;
        right["fadeInSeconds"] = 0.0;
        left["lengthSeconds"] = cut - offset;
        left["fadeOutSeconds"] = 0.0;
        fitFades (left, timeline);
        fitFades (right, timeline);

        found.clip() = left;
        (*found.track)["clips"].push_back (right);
        sortClips (*found.track);
        return { { "clips", json::array ({ left, right }) } };
    }

    json deleteClip (json& state, Context& c)
    {
        const auto found = clipToChange (state, c);
        auto& clips = (*found.track)["clips"];
        clips.erase (clips.begin() + static_cast<std::ptrdiff_t> (found.index));
        return json::object();
    }

    json setClipGain (json& state, Context& c)
    {
        clipToChange (state, c).clip()["gainDb"] = c.params["gainDb"];
        return json::object();
    }

    json setClipFades (json& state, Context& c)
    {
        if (! c.params.contains ("fadeInSeconds") && ! c.params.contains ("fadeOutSeconds"))
            refuse ("INVALID", "Give a fade in, a fade out, or both.", { { "at", "" } });

        auto& clip = clipToChange (state, c).clip();
        const auto length = ClipTime (clip, Timeline (state)).played();
        const auto in = c.params.value ("fadeInSeconds", clip["fadeInSeconds"].get<double>());
        const auto out = c.params.value ("fadeOutSeconds", clip["fadeOutSeconds"].get<double>());

        if (in + out > length + tiny)
        {
            const bool inGiven = c.params.contains ("fadeInSeconds");
            refuse ("INVALID", "The clip is " + std::to_string (length) + " seconds long: its two fades together can't be longer.",
                    { { "at", inGiven ? "/fadeInSeconds" : "/fadeOutSeconds" },
                      { "range", { { "min", 0 }, { "max", std::max (0.0, length - (inGiven && c.params.contains ("fadeOutSeconds") ? 0.0 : (inGiven ? out : in))) } } } });
        }

        clip["fadeInSeconds"] = in;
        clip["fadeOutSeconds"] = std::min (out, length - in);
        return json::object();
    }

    // Reversed, a clip plays its piece of the file from the end to the start. The piece, the place and the length
    // stay; the fades are of what is heard, so a fade in is at the start of the reversed sound.
    json setClipReversed (json& state, Context& c)
    {
        auto& clip = clipToChange (state, c).clip();

        if (c.params["reversed"].get<bool>())
            clip["reversed"] = true;
        else
            clip.erase ("reversed");

        return json::object();
    }

    json setClipStretch (json& state, Context& c)
    {
        auto& clip = clipToChange (state, c).clip();
        const auto& asked = c.params["stretch"];
        const Timeline timeline (state);
        json stretch = nullptr;

        if (asked.is_object())
        {
            if (asked.contains ("timeRatio") && asked.contains ("markers"))
                refuse ("INVALID", "A stretch is either one rate (timeRatio) or markers, not both.", { { "at", "/stretch" } });

            const auto pitch = asked.value ("pitchSemitones", 0.0);

            if (asked.contains ("markers"))
            {
                const auto& markers = asked["markers"];

                for (size_t i = 0; i < markers.size(); ++i)
                {
                    const auto at = "/stretch/markers/" + std::to_string (i);
                    const auto seconds = markers[i]["seconds"].get<double>();

                    if (i > 0 && seconds < markers[i - 1]["seconds"].get<double>() + shortest)
                        refuse ("INVALID", "Each marker has to be later in the file than the one before it.", { { "at", at + "/seconds" } });

                    if (i > 0 && markers[i]["beats"].get<double>() < markers[i - 1]["beats"].get<double>() + shortest)
                        refuse ("INVALID", "Each marker has to be on a later beat than the one before it.", { { "at", at + "/beats" } });
                }

                stretch = { { "markers", markers }, { "pitchSemitones", pitch } };
            }
            else if (const auto ratio = asked.value ("timeRatio", 1.0); ratio != 1.0 || pitch != 0.0)
            {
                stretch = { { "timeRatio", ratio }, { "pitchSemitones", pitch } };
            }
        }

        json changed = clip;
        changed["stretch"] = stretch;
        const ClipTime time (changed, timeline);

        // Markers can ask for any speed. What the stretcher is asked for stays within what a time ratio may be.
        const auto corners = time.corners();

        for (size_t i = 1; i < corners.size(); ++i)
        {
            const auto rate = (corners[i].second - corners[i - 1].second) / (corners[i].first - corners[i - 1].first);

            // (Written so that a rate that is no number, from markers far beyond any song, is refused too)
            if (! (rate >= 0.25 - tiny && rate <= 4.0 + tiny))
                refuse ("INVALID", "From " + std::to_string (corners[i - 1].first) + " to " + std::to_string (corners[i].first) + " seconds of the file the audio would play "
                                   + std::to_string (rate) + " times as long as recorded. Between a quarter and four times is possible.",
                        { { "at", "/stretch/markers" }, { "range", { { "min", 0.25 }, { "max", 4 } } } });
        }

        if (! std::isfinite (time.played()))
            refuse ("INVALID", "With these markers the clip has no length that can be told.", { { "at", "/stretch/markers" } });

        clip = changed;
        fitFades (clip, timeline);
        return { { "clip", clip }, { "playedSeconds", time.played() } };
    }

    //==============================================================================
    // Effects

    const int mostEffectsOnATrack = 16;
    const std::size_t mostLanesOnATrack = 200;   // as the protocol says of a track's "automation"

    const json& effectNamed (const std::string& type)
    {
        if (const auto* effect = bundledEffect (type))
            return *effect;

        json options = json::array();

        for (const auto& effect : bundledEffects())
            options.push_back ({ { "type", effect["type"] }, { "name", effect["name"] } });

        refuse ("INVALID", "There is no effect \"" + type + "\".", { { "at", "/type" }, { "options", options } });
    }

    std::string plain (double number)
    {
        auto text = json (number).dump();
        return text.size() > 2 && text.compare (text.size() - 2, 2, ".0") == 0 ? text.substr (0, text.size() - 2) : text;
    }

    // One value against its row of the effect's table. Refuses with what it can be instead.
    void checkValue (const json& effect, const json& row, const json& value)
    {
        const auto id = row["id"].get<std::string>();
        const auto at = "/parameters/" + id;
        const auto named = "\"" + row["name"].get<std::string>() + "\" (" + id + ") of the " + effect["name"].get<std::string>();
        const auto kind = row["kind"].get<std::string>();
        const auto unit = row.contains ("unit") ? " " + row["unit"].get<std::string>() : std::string();

        if (kind == "track")
        {
            // Which track, and whether it can be listened to from here, is looked at once all values are in
            if (! value.is_null() && ! value.is_string())
                refuse ("INVALID", named + " is the id of a track to listen to, or null for none.", { { "at", at } });
        }
        else if (kind == "toggle")
        {
            if (! value.is_boolean())
                refuse ("INVALID", named + " is true or false.", { { "at", at }, { "options", { true, false } } });
        }
        else if (kind == "choice")
        {
            if (! value.is_string() || std::find (row["choices"].begin(), row["choices"].end(), value) == row["choices"].end())
                refuse ("INVALID", named + " is one of its choices.", { { "at", at }, { "options", row["choices"] } });
        }
        else if (! value.is_number())
        {
            refuse ("INVALID", named + " is a number" + (unit.empty() ? std::string() : " in" + unit) + ".", { { "at", at } });
        }
        else if (row.contains ("values"))
        {
            if (std::find (row["values"].begin(), row["values"].end(), value) == row["values"].end())
                refuse ("INVALID", named + " takes only some values.", { { "at", at }, { "options", row["values"] } });
        }
        else if (const auto number = value.get<double>(), min = row["min"].get<double>(), max = row["max"].get<double>(); number < min || number > max)
        {
            refuse ("INVALID", named + " goes from " + plain (min) + " to " + plain (max) + unit + ".",
                    { { "at", at }, { "range", { { "min", row["min"] }, { "max", row["max"] } } } });
        }
    }

    // `given` checked against the effect's table and laid over `values`
    void setValues (const json& effect, json& values, const json& given)
    {
        for (const auto& [id, value] : given.items())
        {
            const auto& rows = effect["parameters"];
            const auto row = std::find_if (rows.begin(), rows.end(), [&] (const json& r) { return r["id"] == id; });

            if (row == rows.end())
            {
                json options = json::array();

                for (const auto& r : rows)
                    options.push_back (r["id"]);

                refuse ("INVALID", "The " + effect["name"].get<std::string>() + " has no parameter \"" + id + "\".", { { "at", "/parameters/" + id }, { "options", options } });
            }

            checkValue (effect, *row, value);
            values[id] = value;
        }
    }

    // The tracks a plugin on `track` listens to: each is there, is another track, and does not hear this one
    void checkListening (json& state, const json& track, const json& plugin)
    {
        const auto here = track["id"].get<std::string>();

        for (const auto& parameter : listeningParameters (plugin))
        {
            const auto& value = plugin["parameters"][parameter];

            if (! value.is_string())
                continue;

            const auto at = "/parameters/" + parameter;
            const auto& source = trackOf (state, value.get<std::string>(), at.c_str());
            const auto loop = source["id"] != here && reaches (state, here, source["id"].get<std::string>());

            if (source["id"] != here && ! loop)
                continue;

            // The tracks it could listen to instead
            json options = json::array();

            for (const auto& other : state["tracks"])
                if (other["id"] != here && ! reaches (state, here, other["id"].get<std::string>()))
                    options.push_back (brief (other));

            if (! loop)
                refuse ("INVALID", "An effect listens to its own track unless it is given another one (null: its own).", { { "at", at }, { "options", options } });

            refuse ("INVALID", "That would make a loop: the sound of this track already reaches \"" + source["name"].get<std::string>() + "\", directly or through others.", { { "at", at }, { "options", options } });
        }
    }

    json defaultsOf (const json& effect)
    {
        json values = json::object();

        for (const auto& row : effect["parameters"])
            values[row["id"].get<std::string>()] = row["default"];

        return values;
    }

    struct FoundPlugin
    {
        json* track;
        std::size_t index;
        json& plugin() const { return (*track)["plugins"][index]; }
    };

    FoundPlugin pluginOf (json& state, const std::string& id)
    {
        for (auto& track : listOf (state, "tracks"))
        {
            auto& plugins = track["plugins"];

            for (std::size_t i = 0; i < plugins.size(); ++i)
                if (plugins[i]["id"] == id)
                    return { &track, i };
        }

        json options = json::array();

        for (const auto& track : state.at ("tracks"))
            for (const auto& plugin : track["plugins"])
                options.push_back ({ { "id", plugin["id"] }, { "type", plugin["type"] }, { "trackId", track["id"] }, { "track", track["name"] } });

        refuse ("NOT_FOUND", "There is no effect " + id + ".", { { "at", "/pluginId" }, { "options", options } });
    }

    FoundPlugin pluginToChange (json& state, Context& c)
    {
        const auto id = c.params["pluginId"].get<std::string>();
        const auto found = pluginOf (state, id);
        leaveAsIs (*found.track, c);
        c.basedOn (id, found.plugin());
        return found;
    }

    const char* const thirdParty = "vst3";

    // A third-party plugin's parameters are in the plugin, not in the project: the engine sets them in the plugin
    // that is loaded and saves its settings as a state file. Here, without it, there is nothing to set.
    [[noreturn]] void refuseThirdParty (const json& plugin, const char* at)
    {
        refuse ("UNSUPPORTED", "\"" + plugin["plugin"]["name"].get<std::string>() + "\" is a third-party plugin. Its parameters are kept in the plugin, not in the project: "
                               "they can't be automated, and they are set only while the engine has the plugin loaded.",
                { { "at", at } });
    }

    // Whether the agent and MCP may use a scanned plugin: the user's choice, and never an instrument, whatever a
    // choice from before that rule says
    bool isInstrument (const json& scanned)
    {
        return scanned.value ("kind", "") == "instrument";
    }

    bool aiMayUse (const json& scanned)
    {
        return scanned.value ("aiMayUse", false) && ! isInstrument (scanned);
    }

    // The scanned plugin with this id, as the project keeps it: its id, name and maker
    json scannedPlugin (Context& c)
    {
        if (! c.params.contains ("plugin"))
            refuse ("INVALID", "A third-party plugin is named by its id: give `plugin`, with an id from plugin.list.", { { "at", "/plugin" } });

        const auto id = c.params["plugin"].get<std::string>();
        const auto all = c.scannedPlugins ? c.scannedPlugins() : json::array();
        json options = json::array();

        // An agent takes only what the user has let it use
        const auto byAgent = fromAi (c);

        for (const auto& one : all)
            if ((! byAgent || aiMayUse (one)) && options.size() < 50)
                options.push_back ({ { "id", one["id"] }, { "name", one["name"] }, { "maker", one["maker"] } });

        for (const auto& one : all)
        {
            if (one["id"] != id)
                continue;

            if (byAgent && isInstrument (one))
                refuse ("UNSUPPORTED", "\"" + one["name"].get<std::string>() + "\" is an instrument, and instruments are not offered to the AI. Use a bundled effect.",
                        { { "at", "/plugin" }, { "options", options } });

            if (byAgent && ! aiMayUse (one))
                refuse ("UNSUPPORTED", "The user has not let agents use \"" + one["name"].get<std::string>() + "\". Use a bundled effect, or ask the user to allow it.",
                        { { "at", "/plugin" }, { "options", options } });

            return { { "id", one["id"] }, { "name", one["name"] }, { "maker", one["maker"] } };
        }

        refuse ("NOT_FOUND", all.empty() ? "No third-party plugin is known on this computer. plugin.scan looks for them."
                                         : "No scan has found a plugin with that id. plugin.list has the ones there are, and plugin.scan looks for more.",
                { { "at", "/plugin" }, { "options", options } });
    }

    json insertPlugin (json& state, Context& c)
    {
        auto& track = trackToChange (state, c, c.params["trackId"].get<std::string>());
        const auto isThirdParty = c.params["type"] == thirdParty;

        if (! isThirdParty && c.params.contains ("plugin"))
            refuse ("INVALID", "`plugin` names a third-party plugin, and goes with the type \"vst3\" only.", { { "at", "/plugin" } });

        if (isThirdParty && ! c.params.value ("parameters", json::object()).empty())
            refuse ("INVALID", "A third-party plugin starts as it comes: it takes no parameters here.", { { "at", "/parameters" } });

        const auto which = isThirdParty ? scannedPlugin (c) : json();
        const auto& effect = isThirdParty ? which : effectNamed (c.params["type"].get<std::string>());
        auto& plugins = track["plugins"];
        const auto count = static_cast<int> (plugins.size());

        if (count >= mostEffectsOnATrack)
            refuse ("INVALID", "A track holds up to " + std::to_string (mostEffectsOnATrack) + " effects. \"" + track["name"].get<std::string>() + "\" has that many.",
                    { { "at", "/trackId" }, { "range", { { "min", 0 }, { "max", mostEffectsOnATrack } } } });

        // Read as wide as it can be sent: a number too large for an int would otherwise wrap round to a place
        // before the list's start
        const auto index = c.params.value ("index", plugins.size());

        if (index > plugins.size())
            refuse ("INVALID", "The track has " + std::to_string (count) + " effects: a new one can be at 0 to " + std::to_string (count) + ".",
                    { { "at", "/index" }, { "range", { { "min", 0 }, { "max", count } } } });

        json plugin;

        if (isThirdParty)
        {
            plugin = { { "id", idFor (state, c, "id", "plg") }, { "type", thirdParty }, { "plugin", which }, { "bypass", c.params.value ("bypass", false) },
                       { "parameters", json::object() }, { "state", nullptr } };
        }
        else
        {
            auto values = defaultsOf (effect);
            setValues (effect, values, c.params.value ("parameters", json::object()));
            plugin = { { "id", idFor (state, c, "id", "plg") }, { "type", effect["type"] }, { "bypass", c.params.value ("bypass", false) },
                       { "parameters", std::move (values) }, { "state", nullptr } };
        }

        checkListening (state, track, plugin);
        plugins.insert (plugins.begin() + static_cast<std::ptrdiff_t> (index), plugin);
        return { { "plugin", plugin } };
    }

    json removePlugin (json& state, Context& c)
    {
        const auto found = pluginToChange (state, c);
        auto& plugins = (*found.track)["plugins"];
        const auto id = found.plugin()["id"];
        plugins.erase (plugins.begin() + static_cast<std::ptrdiff_t> (found.index));
        // What automated its numbers goes with it
        removeLanes (*found.track, [&] (const json& target) { return target["kind"] == "parameter" && target["pluginId"] == id; });
        return json::object();
    }

    json reorderPlugin (json& state, Context& c)
    {
        const auto found = pluginToChange (state, c);
        // The order is the track's: a change of it behind the sender's back counts too
        trackToChange (state, c, (*found.track)["id"].get<std::string>());
        auto& plugins = (*found.track)["plugins"];
        const auto index = c.params["index"].get<std::size_t>(), last = plugins.size() - 1;   // there is one at least: the plugin itself

        if (index > last)
            refuse ("INVALID", "The track has " + std::to_string (last + 1) + " effects: this one can be at 0 to " + std::to_string (last) + ".",
                    { { "at", "/index" }, { "range", { { "min", 0 }, { "max", last } } } });

        const json plugin = found.plugin();
        plugins.erase (plugins.begin() + static_cast<std::ptrdiff_t> (found.index));
        plugins.insert (plugins.begin() + static_cast<std::ptrdiff_t> (index), plugin);
        return json::object();
    }

    json bypassPlugin (json& state, Context& c)
    {
        pluginToChange (state, c).plugin()["bypass"] = c.params["bypass"];
        return json::object();
    }

    json setPluginParameters (json& state, Context& c)
    {
        const auto found = pluginToChange (state, c);
        auto& plugin = found.plugin();

        if (plugin["type"] == thirdParty)
            refuseThirdParty (plugin, "/pluginId");

        const auto* effect = bundledEffect (plugin["type"].get<std::string>());

        if (effect == nullptr)
            refuse ("UNSUPPORTED", "This build does not have the effect \"" + plugin["type"].get<std::string>() + "\".", { { "at", "/pluginId" } });

        if (c.params["parameters"].empty())
            refuse ("INVALID", "Give at least one parameter.", { { "at", "/parameters" } });

        for (const auto& [parameter, value] : c.params["parameters"].items())
        {
            const json target = { { "kind", "parameter" }, { "pluginId", plugin["id"] }, { "parameterId", parameter } };

            if (laneOf (*found.track, target) != nullptr)
                refuseAutomated ("\"" + parameter + "\" of the effect", *found.track, target, ("/parameters/" + parameter).c_str());
        }

        setValues (*effect, plugin["parameters"], c.params["parameters"]);
        checkListening (state, *found.track, plugin);
        return { { "plugin", plugin } };
    }

    json getPluginParameters (const json& state, const json& params)
    {
        const auto found = pluginOf (const_cast<json&> (state), params["pluginId"].get<std::string>());
        const auto* effect = bundledEffect (found.plugin()["type"].get<std::string>());
        return { { "trackId", (*found.track)["id"] }, { "plugin", found.plugin() }, { "parameters", effect != nullptr ? (*effect)["parameters"] : json::array() } };
    }

    // A third-party plugin's settings: one of the files the engine wrote into the project's plugin-state folder
    json setPluginState (json& state, Context& c)
    {
        const auto found = pluginToChange (state, c);
        auto& plugin = found.plugin();

        if (plugin["type"] != thirdParty)
            refuse ("INVALID", "Only a third-party plugin keeps its settings in a state file. A bundled effect has parameters: plugin.setParameters.", { { "at", "/pluginId" } });

        // An agent changes only a plugin the user has let agents use
        if (fromAi (c))
        {
            bool allowed = false;

            for (const auto& one : c.scannedPlugins ? c.scannedPlugins() : json::array())
                allowed = allowed || (one["id"] == plugin["plugin"]["id"] && aiMayUse (one));

            if (! allowed)
                refuse ("UNSUPPORTED", "The user has not let agents use \"" + plugin["plugin"]["name"].get<std::string>() + "\". Its settings stay as they are.", { { "at", "/pluginId" } });
        }

        if (const auto& wanted = c.params["state"]; ! wanted.is_null())
        {
            const auto file = c.folder / std::filesystem::path (std::u8string (reinterpret_cast<const char8_t*> (wanted["file"].get<std::string>().c_str())));
            std::error_code problem;
            const auto size = std::filesystem::is_regular_file (file, problem) ? std::filesystem::file_size (file, problem) : static_cast<std::uintmax_t> (-1);

            if (problem || size == static_cast<std::uintmax_t> (-1))
                refuse ("NOT_FOUND", "The project has no file " + wanted["file"].get<std::string>() + ".", { { "at", "/state/file" } });

            if (size != wanted["bytes"].get<std::uintmax_t>())
                refuse ("INVALID", "The file " + wanted["file"].get<std::string>() + " holds " + std::to_string (size) + " bytes, not " + std::to_string (wanted["bytes"].get<std::uintmax_t>()) + ".",
                        { { "at", "/state/bytes" } });
        }

        plugin["state"] = c.params["state"];
        return json::object();
    }

    // What a lane's values may be, and what the thing is called in a message
    struct Automated
    {
        double min, max;
        std::string what, unit;
    };

    Automated automatedBy (json& state, json& track, const json& target)
    {
        const auto kind = target["kind"].get<std::string>();

        if (kind == "volume")
            return { -100.0, 6.0, "The volume", "dB" };

        if (kind == "pan")
            return { -1.0, 1.0, "The pan", "" };

        if (kind == "send")
        {
            const auto to = target["toTrackId"].get<std::string>();
            json options = json::array();

            for (const auto& send : track["sends"])
            {
                if (send["toTrackId"] == to)
                    return { -100.0, 6.0, "The level of the send", "dB" };

                options.push_back ({ { "kind", "send" }, { "toTrackId", send["toTrackId"] } });
            }

            refuse ("NOT_FOUND", "\"" + track["name"].get<std::string>() + "\" has no send to the track " + to + ". Make the send first, with track.setSend.",
                    { { "at", "/target/toTrackId" }, { "options", options } });
        }

        // A number of an effect, which is on this track
        const auto pluginId = target["pluginId"].get<std::string>();
        const auto found = pluginOf (state, pluginId);

        if ((*found.track)["id"] != track["id"])
            refuse ("INVALID", "The effect " + pluginId + " is on \"" + (*found.track)["name"].get<std::string>() + "\", not on \"" + track["name"].get<std::string>() + "\". A lane is on the track its effect is on.",
                    { { "at", "/trackId" }, { "trackId", (*found.track)["id"] } });

        const auto type = found.plugin()["type"].get<std::string>();

        if (type == thirdParty)
            refuseThirdParty (found.plugin(), "/target/pluginId");

        const auto* effect = bundledEffect (type);

        if (effect == nullptr)
            refuse ("UNSUPPORTED", "This build does not have the effect \"" + type + "\".", { { "at", "/target/pluginId" } });

        const auto parameterId = target["parameterId"].get<std::string>();
        json options = json::array();

        for (const auto& row : (*effect)["parameters"])
        {
            if (! canBeAutomated (row))
                continue;

            if (row["id"] == parameterId)
                return { row["min"].get<double>(), row["max"].get<double>(), "\"" + parameterId + "\"", row.value ("unit", std::string()) };

            options.push_back (row["id"]);
        }

        for (const auto& row : (*effect)["parameters"])
            if (row["id"] == parameterId)
                refuse ("INVALID", "\"" + parameterId + "\" of the effect \"" + type + "\" can't be automated: only numbers that take every value from their lowest to their highest can, and not every one of those.",
                        { { "at", "/target/parameterId" }, { "options", options } });

        refuse ("NOT_FOUND", "The effect \"" + type + "\" has no parameter \"" + parameterId + "\".", { { "at", "/target/parameterId" }, { "options", options } });
    }

    json setAutomationPoints (json& state, Context& c)
    {
        auto& track = trackToChange (state, c, c.params["trackId"].get<std::string>());
        const auto& target = c.params["target"];
        const auto& points = c.params["points"];
        const auto automated = automatedBy (state, track, target);
        double before = 0;
        int atThisBeat = 0;

        for (std::size_t i = 0; i < points.size(); ++i)
        {
            const auto beat = points[i]["beat"].get<double>(), value = points[i]["value"].get<double>();
            const auto at = "/points/" + std::to_string (i);

            if (value < automated.min || value > automated.max)
                refuse ("INVALID", automated.what + " goes from " + plain (automated.min) + " to " + plain (automated.max) + (automated.unit.empty() ? "" : " " + automated.unit) + ". The point at beat " + plain (beat) + " is at " + plain (value) + ".",
                        { { "at", at + "/value" }, { "range", { { "min", automated.min }, { "max", automated.max } } } });

            if (i > 0 && beat < before)
                refuse ("INVALID", "The points are in the order of their beats. The point at beat " + plain (beat) + " comes after one at beat " + plain (before) + ".", { { "at", at + "/beat" } });

            atThisBeat = i > 0 && beat == before ? atThisBeat + 1 : 1;

            // Two at one beat are a jump. A third would be between them, where there is no time for it.
            if (atThisBeat > 2)
                refuse ("INVALID", "There are more than two points at beat " + plain (beat) + ". Two make a jump: the value before it and the value after it.", { { "at", at + "/beat" } });

            before = beat;
        }

        if (auto* lane = laneOf (track, target))
        {
            (*lane)["points"] = points;
            return json::object();
        }

        auto& lanes = track["automation"];

        if (lanes.size() >= mostLanesOnATrack)
            refuse ("INVALID", "A track holds up to " + std::to_string (mostLanesOnATrack) + " automation lanes. \"" + track["name"].get<std::string>() + "\" has that many.", { { "at", "/trackId" } });

        lanes.push_back ({ { "target", target }, { "points", points } });
        return json::object();
    }

    json lanesInBrief (const json& track)
    {
        json all = json::array();

        for (const auto& lane : track["automation"])
            all.push_back (lane["target"]);

        return all;
    }

    json clearAutomation (json& state, Context& c)
    {
        auto& track = trackToChange (state, c, c.params["trackId"].get<std::string>());
        const auto& target = c.params["target"];

        if (laneOf (track, target) == nullptr)
            refuse ("NOT_FOUND", "Nothing of that kind is automated on \"" + track["name"].get<std::string>() + "\".", { { "at", "/target" }, { "options", lanesInBrief (track) } });

        removeLanes (track, [&] (const json& lane) { return lane == target; });
        return json::object();
    }

    json getAutomation (const json& state, const json& params)
    {
        const auto& track = trackOf (const_cast<json&> (state), params["trackId"].get<std::string>());
        json lanes = json::array();

        for (const auto& lane : track["automation"])
            if (! params.contains ("target") || lane["target"] == params["target"])
                lanes.push_back (lane);

        return { { "trackId", track["id"] }, { "lanes", lanes } };
    }

    json findClip (const json& state, const json& params)
    {
        // Looking does not change anything: the cast only lets the one lookup serve both
        const auto found = clipOf (const_cast<json&> (state), params["clipId"].get<std::string>());
        return { { "trackId", (*found.track)["id"] }, { "clip", found.clip() } };
    }
}

const std::map<std::string, Handler>& commandHandlers()
{
    static const std::map<std::string, Handler> all {
        { "project.setTempo", setTempo },
        { "project.setKey", setKey },
        { "project.setBrief", setBrief },
        { "project.setImportReport", setImportReport },
        { "section.create", createSection },
        { "section.delete", deleteSection },
        { "section.choose", chooseVariant },
        { "asset.import", importAsset },
        { "asset.make", makeAsset },
        { "part.create", createPart },
        { "part.update", updatePart },
        { "part.delete", deletePart },
        { "part.assignVariant", assignVariant },
        { "part.removeVariant", removeVariant },
        { "part.linkVariantSet", linkVariantSet },
        { "track.create", createTrack },
        { "track.update", updateTrack },
        { "track.delete", deleteTrack },
        { "track.setVolume", setVolume },
        { "track.setPan", setPan },
        { "track.setMute", setMute },
        { "track.setSolo", setSolo },
        { "track.setLocked", setLocked },
        { "track.routeTo", routeTo },
        { "track.setSend", setSend },
        { "clip.add", addClip },
        { "clip.move", moveClip },
        { "clip.trim", trimClip },
        { "clip.split", splitClip },
        { "clip.delete", deleteClip },
        { "clip.setGain", setClipGain },
        { "clip.setFades", setClipFades },
        { "clip.setStretch", setClipStretch },
        { "clip.setReversed", setClipReversed },
        { "plugin.insert", insertPlugin },
        { "plugin.remove", removePlugin },
        { "plugin.reorder", reorderPlugin },
        { "plugin.bypass", bypassPlugin },
        { "plugin.setParameters", setPluginParameters },
        { "plugin.setState", setPluginState },
        { "automation.setPoints", setAutomationPoints },
        { "automation.clear", clearAutomation },
    };

    return all;
}

const std::map<std::string, Query>& queryHandlers()
{
    static const std::map<std::string, Query> all {
        { "asset.list", listAssets },
        { "clip.find", findClip },
        { "plugin.getParameters", getPluginParameters },
        { "automation.get", getAutomation },
    };

    return all;
}

const json& bundledEffects()
{
    static const json all = json::parse (Schemas::source()).at ("effects").at ("list");
    return all;
}

const json* bundledEffect (const std::string& type)
{
    for (const auto& effect : bundledEffects())
        if (effect["type"] == type)
            return &effect;

    return nullptr;
}

} // namespace gk
