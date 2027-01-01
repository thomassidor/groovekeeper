#include "measure.h"

#include "levels.h"
#include "loudness.h"
#include "project_commands.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <set>

namespace gk
{

using json = nlohmann::json;

namespace
{
    json rounded (double value, double steps)
    {
        return std::isfinite (value) ? json (std::round (value * steps) / steps) : json();
    }

    json tenth (double value)                          { return rounded (value, 10.0); }
    json tenth (const std::optional<double>& value)    { return value ? tenth (*value) : json(); }
    json hundredth (double value)                      { return rounded (value, 100.0); }
    json hundredth (const std::optional<double>& value){ return value ? hundredth (*value) : json(); }

    json tenths (const std::vector<double>& values)
    {
        json out = json::array();

        for (const auto value : values)
            out.push_back (tenth (value));

        return out;
    }

    json hundredths (const std::vector<double>& values)
    {
        json out = json::array();

        for (const auto value : values)
            out.push_back (hundredth (value));

        return out;
    }

    std::string words (const char* format, double a, double b = 0)
    {
        char text[160];
        std::snprintf (text, sizeof text, format, a, b);
        return text;
    }

    // Two sums of the same bytes that have nothing to do with each other, as 32 letters
    std::string named (const std::string& bytes)
    {
        std::uint64_t one = 14695981039346656037ull, two = 0x9e3779b97f4a7c15ull;

        for (const auto c : bytes)
        {
            one = (one ^ static_cast<unsigned char> (c)) * 1099511628211ull;
            two = (two + static_cast<unsigned char> (c)) * 0xff51afd7ed558ccdull;
            two ^= two >> 29;
        }

        char text[40];
        std::snprintf (text, sizeof text, "%016llx%016llx", static_cast<unsigned long long> (one), static_cast<unsigned long long> (two));
        return text;
    }

    json neutralMaster (json master)
    {
        master["volumeDb"] = 0.0;
        master["pan"] = 0.0;
        master["mute"] = false;
        master["sends"] = json::array();
        master["plugins"] = json::array();
        master["automation"] = json::array();
        return master;
    }
}

//==============================================================================
json trackAlone (const json& state, const std::string& trackId, bool beforeEffects)
{
    const json* wanted = nullptr;

    for (const auto& track : state["tracks"])
        if (track["id"] == trackId)
            wanted = &track;

    if (wanted == nullptr)
        refuse ("NOT_FOUND", "There is no track " + trackId + ".", { { "at", "/trackId" } });

    if ((*wanted)["kind"] == "master")
        refuse ("INVALID", "The master is the whole mix: analyze.mix measures that.", { { "at", "/trackId" } });

    const auto isReturn = (*wanted)["kind"] == "return";

    // What plays into the track, directly or through other buses
    std::set<std::string> into = { trackId };

    for (bool more = true; more;)
    {
        more = false;

        for (const auto& track : state["tracks"])
            if (track["outputTrackId"].is_string() && into.count (track["outputTrackId"].get<std::string>()) > 0 && into.insert (track["id"].get<std::string>()).second)
                more = true;
    }

    json alone = state;
    alone["tracks"] = json::array();
    const std::string sink = "trk_measured00sink";

    for (const auto& track : state["tracks"])
    {
        const auto id = track["id"].get<std::string>();
        auto kept = track;

        if (track["kind"] == "master")
        {
            if (isReturn)
                alone["tracks"].push_back ({ { "id", sink }, { "kind", "bus" }, { "name", "-" }, { "colour", nullptr }, { "locked", false }, { "volumeDb", -100.0 }, { "pan", 0.0 },
                                             { "mute", false }, { "solo", false }, { "outputTrackId", nullptr }, { "partId", nullptr }, { "sends", json::array() },
                                             { "clips", json::array() }, { "plugins", json::array() }, { "automation", json::array() } });

            alone["tracks"].push_back (neutralMaster (track));
            continue;
        }

        if (id == trackId)
        {
            kept["mute"] = false;
            kept["solo"] = false;
            kept["outputTrackId"] = nullptr;
            kept["sends"] = json::array();

            if (beforeEffects)
            {
                kept["plugins"] = json::array();
                kept["automation"] = json::array();
                kept["volumeDb"] = 0.0;
                kept["pan"] = 0.0;
            }

            alone["tracks"].push_back (kept);
            continue;
        }

        if (isReturn)
        {
            // Everything that could send to it plays on, into a bus that is turned all the way down, and sends to
            // nothing else. (A send leaves a track after its fader, so the tracks keep their levels.)
            if (track["kind"] == "return")
                continue;

            json sends = json::array();

            for (const auto& send : track["sends"])
                if (send["toTrackId"] == trackId)
                    sends.push_back (send);

            kept["sends"] = sends;

            if (kept["outputTrackId"].is_null())
                kept["outputTrackId"] = sink;

            alone["tracks"].push_back (kept);
            continue;
        }

        if (into.count (id) > 0)
        {
            kept["sends"] = json::array();
            alone["tracks"].push_back (kept);
        }
    }

    return alone;
}

//==============================================================================
std::string soundKey (const json& state, double fromSeconds, double toSeconds, const json& more)
{
    json sound = { { "version", measureVersion }, { "sampleRate", state["sampleRate"] }, { "tempoMap", state["tempoMap"] }, { "timeSignature", state["timeSignature"] },
                   { "from", fromSeconds }, { "to", toSeconds }, { "more", more }, { "assets", json::array() }, { "tracks", json::array() } };

    for (const auto& asset : state["assets"])
        sound["assets"].push_back ({ asset["id"], asset["file"], asset["bytes"] });

    for (auto track : state["tracks"])
    {
        for (const auto* unheard : { "name", "colour", "locked", "partId" })
            track.erase (unheard);

        sound["tracks"].push_back (std::move (track));
    }

    return named (sound.dump());
}

std::string assetKey (const json& asset)
{
    return named (json ({ { "version", measureVersion }, { "file", asset["file"] }, { "bytes", asset["bytes"] }, { "seconds", asset["lengthSeconds"] } }).dump());
}

std::vector<Stretch> sectionsIn (const json& state, double fromSeconds, double toSeconds)
{
    std::vector<Stretch> out;
    const Timeline timeline (state);

    for (const auto& section : state.value ("sections", json::array()))
    {
        const auto from = timeline.secondsAt (timeline.beatsOf ({ { "bar", section["startBar"] } }));
        const auto to = timeline.secondsAt (timeline.beatsOf ({ { "bar", section["startBar"].get<long long>() + section["lengthBars"].get<long long>() } }));
        const auto first = std::max (from, fromSeconds), last = std::min (to, toSeconds);

        // A section of which less than a second is in the stretch says little
        if (last - first >= 1.0)
            out.push_back ({ section["id"].get<std::string>(), section["name"].get<std::string>(), first - fromSeconds, last - fromSeconds });
    }

    return out;
}

Bars barsIn (const json& state, double fromSeconds, double toSeconds, std::size_t most)
{
    Bars out;
    const Timeline timeline (state);
    const auto startOf = [&] (long long bar) { return timeline.secondsAt (timeline.beatsOf ({ { "bar", bar } })); };

    // The first bar that begins in the stretch. (A bar is never shorter than a hundredth of a second here: the
    // loop ends.)
    long long bar = 1;

    while (startOf (bar) < fromSeconds - 1.0e-9 && startOf (bar + 1) > startOf (bar))
        ++bar;

    out.first = bar;

    // Each bar's start, and after the last one that begins in the stretch, where it ends
    for (; out.edges.size() <= most; ++bar)
    {
        const auto at = startOf (bar) - fromSeconds;

        if (! out.edges.empty() && at <= out.edges.back())
            break;

        out.edges.push_back (at);

        if (at >= toSeconds - fromSeconds - 1.0e-9)
            break;
    }

    return out;
}

//==============================================================================
json readingOf (const Sound& sound, const std::vector<Stretch>& sections, bool timingAndKey, const Bars& bars)
{
    if (! sound.valid())
        return nullptr;

    const auto seconds = static_cast<double> (sound.frames) / sound.sampleRate;
    json reading = { { "seconds", rounded (seconds, 1000.0) }, { "channels", sound.channels } };

    // Levels: once through the sound, with the weighted power kept for the sections
    WeightedPower power (sound.channels, sound.sampleRate);
    PeakMeter peaks (sound.channels, sound.sampleRate);
    {
        std::vector<float> left (8192), right (8192);
        const float* both[2] = { left.data(), right.data() };

        for (long long done = 0; done < sound.frames;)
        {
            const auto now = static_cast<int> (std::min<long long> (8192, sound.frames - done));

            for (int f = 0; f < now; ++f)
            {
                left[static_cast<std::size_t> (f)] = sound.interleaved[(done + f) * sound.channels];

                if (sound.channels == 2)
                    right[static_cast<std::size_t> (f)] = sound.interleaved[(done + f) * sound.channels + 1];
            }

            power.add (both, now);
            peaks.add (both, now);
            done += now;
        }
    }

    const auto db = [] (double amplitude) -> std::optional<double>
    {
        return amplitude > 1.0e-6 ? std::optional<double> (20.0 * std::log10 (amplitude)) : std::nullopt;
    };

    const auto integrated = loudnessOf (power.tenths());
    const auto samplePeak = db (peaks.samplePeak()), truePeak = db (std::max (peaks.truePeak(), peaks.samplePeak()));
    const auto rms = peaks.meanSquare() > 1.0e-12 ? std::optional<double> (10.0 * std::log10 (peaks.meanSquare())) : std::nullopt;

    reading["loudness"] = { { "integratedLufs", tenth (integrated) }, { "rangeLu", tenth (loudnessRange (power.tenths())) },
                            { "momentaryMaxLufs", tenth (loudestWindow (power.hundredths(), 0.4)) }, { "shortTermMaxLufs", tenth (loudestWindow (power.hundredths(), 3.0)) } };
    reading["peaks"] = { { "sampleDb", tenth (samplePeak) }, { "trueDb", tenth (truePeak) } };
    reading["dynamics"] = { { "rmsDb", tenth (rms) }, { "crestDb", samplePeak && rms ? tenth (*samplePeak - *rms) : json() },
                            { "peakToLoudnessDb", truePeak && integrated ? tenth (*truePeak - *integrated) : json() } };

    const auto all = measure (sound, 0.5, timingAndKey);
    const auto& bands = all.bands;
    reading["spectrum"] = tenths (spectrumOf (bands));

    const auto& stereo = all.stereo;
    reading["stereo"] = { { "correlation", hundredth (stereo.correlation) }, { "balanceDb", tenth (stereo.balanceDb) }, { "monoLossDb", tenth (stereo.monoLossDb) },
                          { "widthByBand", hundredths (stereo.widthByBand) }, { "monoLossByBand", tenths (stereo.monoLossByBand) } };

    const auto& problems = all.problems;
    reading["noiseFloorDb"] = tenth (problems.noiseFloorDb);
    reading["problems"] = json::array();

    for (const auto& problem : problems.found)
    {
        json one = { { "kind", problem.kind }, { "amount", hundredth (problem.amount) }, { "unit", problem.unit }, { "words", problem.words } };

        if (problem.toSeconds > problem.fromSeconds && problem.kind == "silence")
        {
            one["fromSeconds"] = hundredth (problem.fromSeconds);
            one["toSeconds"] = hundredth (problem.toSeconds);
        }

        reading["problems"].push_back (one);
    }

    reading["sections"] = json::array();

    for (const auto& section : sections)
    {
        // As far as the sound goes: a section can reach past the last clip
        const auto sectionEnd = std::min (section.toSeconds, seconds);

        if (sectionEnd - section.fromSeconds < 1.0 || reading["sections"].size() >= 24)
            continue;

        const auto first = static_cast<std::size_t> (std::max (0.0, std::floor (section.fromSeconds * 10.0 + 1.0e-6)));
        const auto last = static_cast<std::size_t> (std::max (0.0, std::ceil (sectionEnd * 10.0 - 1.0e-6)));
        const auto firstRow = static_cast<std::size_t> (std::max (0.0, std::floor (section.fromSeconds / bands.secondsEach + 1.0e-6)));
        const auto lastRow = static_cast<std::size_t> (std::max (0.0, std::ceil (sectionEnd / bands.secondsEach - 1.0e-6)));

        if (last <= first || lastRow <= firstRow)
            continue;

        reading["sections"].push_back ({ { "sectionId", section.id }, { "name", section.name }, { "fromSeconds", hundredth (section.fromSeconds) }, { "toSeconds", hundredth (sectionEnd) },
                                         { "integratedLufs", tenth (loudnessOf (power.tenths(), first, last - first)) },
                                         { "shortTermMaxLufs", tenth (loudestWindow (power.hundredths(), 3.0, first * 10, (last - first) * 10)) },
                                         { "spectrum", tenths (spectrumOf (bands, firstRow, lastRow - firstRow)) } });
    }

    // How loud each bar is, as far as the sound goes. A bar of which less than half is there is not told of.
    if (bars.edges.size() >= 2)
    {
        json lufs = json::array();
        const auto& hundredths = power.hundredths();

        for (std::size_t i = 0; i + 1 < bars.edges.size(); ++i)
        {
            const auto from = std::max (0.0, bars.edges[i]), to = std::min (bars.edges[i + 1], seconds);

            if (to - from < (bars.edges[i + 1] - bars.edges[i]) / 2.0)
                break;

            const auto first = static_cast<std::size_t> (std::floor (from * 100.0 + 1.0e-6));
            const auto last = std::max (first + 1, static_cast<std::size_t> (std::ceil (to * 100.0 - 1.0e-6)));
            lufs.push_back (tenth (plainLoudness (hundredths, first, last - first)));
        }

        if (! lufs.empty())
            reading["bars"] = { { "first", bars.first }, { "lufs", std::move (lufs) } };
    }

    if (timingAndKey)
    {
        const auto& timing = all.timing;
        const auto& tonality = all.tonality;
        // Below these the user has to say whether it is right (SPEC section 8)
        const double sureTempo = 0.5, sureKey = 0.5;
        json firstOnsets = json::array();

        for (std::size_t i = 0; i < std::min<std::size_t> (16, timing.onsets.size()); ++i)
            firstOnsets.push_back (rounded (timing.onsets[i], 1000.0));

        reading["tempo"] = { { "bpm", timing.bpm ? hundredth (*timing.bpm) : json() }, { "confidence", hundredth (timing.confidence) },
                             { "firstBeatSeconds", timing.bpm ? rounded (timing.firstBeatSeconds, 1000.0) : json() },
                             { "onsets", timing.onsets.size() }, { "firstOnsets", firstOnsets },
                             { "toConfirm", timing.bpm.has_value() && timing.confidence < sureTempo } };
        reading["key"] = { { "key", tonality.key.empty() ? json() : json (tonality.key) }, { "confidence", hundredth (tonality.confidence) },
                           { "second", tonality.second.empty() ? json() : json (tonality.second) },
                           { "toConfirm", ! tonality.key.empty() && tonality.confidence < sureKey } };
    }

    json rows = json::array();

    for (const auto& row : bands.rows)
        rows.push_back (tenths (row));

    reading["bands"] = { { "secondsEach", bands.secondsEach }, { "rows", std::move (rows) } };
    return reading;
}

json analysisOf (const json& reading)
{
    json analysis = reading;
    analysis.erase ("bands");
    analysis["bandsHz"] = bandCentres();
    return analysis;
}

//==============================================================================
namespace
{
    BandsOverTime bandsOf (const json& reading)
    {
        BandsOverTime bands;

        if (! reading.is_object() || ! reading.contains ("bands"))
            return bands;

        bands.secondsEach = reading["bands"].value ("secondsEach", 0.5);

        for (const auto& row : reading["bands"]["rows"])
        {
            std::vector<double> values;

            for (const auto& value : row)
                values.push_back (value.is_number() ? value.get<double>() : -120.0);

            values.resize (bandCentres().size(), -120.0);
            bands.rows.push_back (std::move (values));
        }

        return bands;
    }
}

json maskingBetween (const std::vector<std::pair<std::string, json>>& tracks, std::size_t most)
{
    std::vector<BandsOverTime> bands;

    for (const auto& track : tracks)
        bands.push_back (bandsOf (track.second));

    struct Pair { std::size_t covered, by; Masking masking; };
    std::vector<Pair> pairs;

    for (std::size_t a = 0; a < tracks.size(); ++a)
        for (std::size_t b = 0; b < tracks.size(); ++b)
            if (a != b)
                if (auto masking = maskingOf (bands[a], bands[b]); masking.score >= 0.05)
                    pairs.push_back ({ a, b, std::move (masking) });

    std::stable_sort (pairs.begin(), pairs.end(), [] (const Pair& one, const Pair& other) { return one.masking.score > other.masking.score; });
    json out = { { "bandsHz", bandCentres() }, { "pairs", json::array() }, { "leftOut", pairs.size() > most ? pairs.size() - most : 0 } };

    for (std::size_t i = 0; i < std::min (most, pairs.size()); ++i)
    {
        const auto& pair = pairs[i];
        const auto& masking = pair.masking;

        // The three bands in which the most is covered, of those the covered track has something in
        std::vector<std::size_t> order (masking.byBand.size());

        for (std::size_t b = 0; b < order.size(); ++b)
            order[b] = b;

        std::stable_sort (order.begin(), order.end(), [&] (std::size_t one, std::size_t other) { return masking.byBand[one] > masking.byBand[other]; });
        json worstBands = json::array();

        for (std::size_t b = 0; b < std::min<std::size_t> (3, order.size()); ++b)
            if (masking.byBand[order[b]] >= 0.05)
                worstBands.push_back ({ { "hz", bandCentres()[order[b]] }, { "score", hundredth (masking.byBand[order[b]]) } });

        // The stretch of about four seconds in which the most is covered
        const auto secondsEach = bands[pair.covered].secondsEach;
        const auto wide = std::max<std::size_t> (1, static_cast<std::size_t> (std::lround (4.0 / secondsEach)));
        std::size_t worstAt = 0;
        double worst = -1;

        for (std::size_t r = 0; r < masking.overTime.size(); ++r)
        {
            double sum = 0;
            const auto end = std::min (masking.overTime.size(), r + wide);

            for (auto i2 = r; i2 < end; ++i2)
                sum += masking.overTime[i2];

            if (sum / static_cast<double> (wide) > worst)
            {
                worst = sum / static_cast<double> (wide);
                worstAt = r;
            }
        }

        out["pairs"].push_back ({ { "coveredTrackId", tracks[pair.covered].first }, { "byTrackId", tracks[pair.by].first }, { "score", hundredth (masking.score) },
                                  { "worstBands", worstBands },
                                  { "worst", { { "fromSeconds", tenth (static_cast<double> (worstAt) * secondsEach) },
                                               { "toSeconds", tenth (static_cast<double> (std::min (masking.overTime.size(), worstAt + wide)) * secondsEach) },
                                               { "score", hundredth (std::max (0.0, worst)) } } } });
    }

    return out;
}

//==============================================================================
json differenceOf (const json& a, const json& b)
{
    const auto less = [] (const json& one, const json& other) -> json
    {
        return one.is_number() && other.is_number() ? tenth (other.get<double>() - one.get<double>()) : json();
    };

    json difference = { { "integratedLufs", less (a["loudness"]["integratedLufs"], b["loudness"]["integratedLufs"]) },
                        { "rangeLu", less (a["loudness"]["rangeLu"], b["loudness"]["rangeLu"]) },
                        { "shortTermMaxLufs", less (a["loudness"]["shortTermMaxLufs"], b["loudness"]["shortTermMaxLufs"]) },
                        { "truePeakDb", less (a["peaks"]["trueDb"], b["peaks"]["trueDb"]) },
                        { "crestDb", less (a["dynamics"]["crestDb"], b["dynamics"]["crestDb"]) },
                        { "monoLossDb", less (a["stereo"]["monoLossDb"], b["stereo"]["monoLossDb"]) },
                        { "correlation", a["stereo"]["correlation"].is_number() && b["stereo"]["correlation"].is_number()
                                             ? hundredth (b["stereo"]["correlation"].get<double>() - a["stereo"]["correlation"].get<double>()) : json() },
                        { "seconds", less (a["seconds"], b["seconds"]) }, { "spectrum", json::array() } };

    // The spectrum with the difference in loudness taken out of it: what changed in the balance of the bands. A band
    // that is next to empty in both says nothing.
    const auto louder = difference["integratedLufs"].is_number() ? difference["integratedLufs"].get<double>() : 0.0;
    json lines = json::array();
    std::size_t most = 0;
    double mostBy = 0;

    for (std::size_t band = 0; band < bandCentres().size(); ++band)
    {
        const auto one = a["spectrum"][band].get<double>(), other = b["spectrum"][band].get<double>();
        const auto heard = std::max (one, other) > -70.0;
        difference["spectrum"].push_back (heard ? tenth (other - one) : json (0.0));

        if (heard && std::abs (other - one - louder) > std::abs (mostBy))
        {
            mostBy = other - one - louder;
            most = band;
        }
    }

    if (difference["integratedLufs"].is_number() && std::abs (louder) >= 0.3)
        lines.push_back (words (louder > 0 ? "b is %.1f LU louder." : "b is %.1f LU quieter.", std::abs (louder)));

    if (const auto& peak = difference["truePeakDb"]; peak.is_number() && std::abs (peak.get<double>()) >= 0.3)
        lines.push_back (words (peak.get<double>() > 0 ? "b's true peak is %.1f dB higher." : "b's true peak is %.1f dB lower.", std::abs (peak.get<double>())));

    if (const auto& crest = difference["crestDb"]; crest.is_number() && std::abs (crest.get<double>()) >= 1.0)
        lines.push_back (words (crest.get<double>() > 0 ? "b has %.1f dB more between its peaks and its level: it is less squashed."
                                                        : "b has %.1f dB less between its peaks and its level: it is more squashed.", std::abs (crest.get<double>())));

    if (std::abs (mostBy) >= 1.5)
        lines.push_back (words (mostBy > 0 ? "Beside the change in loudness, b has %.1f dB more around %.0f Hz." : "Beside the change in loudness, b has %.1f dB less around %.0f Hz.",
                                std::abs (mostBy), bandCentres()[most]));

    if (const auto& mono = difference["monoLossDb"]; mono.is_number() && std::abs (mono.get<double>()) >= 1.0)
        lines.push_back (words (mono.get<double>() < 0 ? "b loses %.1f dB more when its sides are added into one." : "b loses %.1f dB less when its sides are added into one.",
                                std::abs (mono.get<double>())));

    if (lines.empty())
        lines.push_back ("Nothing that was measured is different by enough to say.");

    return { { "difference", difference }, { "words", lines } };
}

} // namespace gk
