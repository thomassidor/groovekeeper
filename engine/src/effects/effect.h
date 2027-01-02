// A bundled effect: what every one of them is to the engine. Nothing here knows JUCE or Tracktion, so an effect can
// be built and measured on its own.
//
// Which effects there are, and what their parameters are called and take, is in the protocol file
// (packages/protocol/schema/protocol.json, "effects"). An effect reads its values through Parameters, which holds
// them against that table.
#pragma once

#include <nlohmann/json.hpp>

#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace gk
{

/// An effect's values, read against its table in the protocol. A project file is not trusted: a value that is
/// missing or of the wrong kind reads as the default, and a number outside its range as the nearest it can be.
///
/// Everything is worked out when it is made. After that reading a value, and giving a number another one with put(),
/// takes no memory and does not wait: automation does both on the audio thread.
class Parameters
{
public:
    /// `effect` is one entry of bundledEffects(). `values` is a plugin's "parameters". Neither is kept.
    Parameters (const nlohmann::json& effect, const nlohmann::json& values);

    double number (std::string_view id) const;
    bool on (std::string_view id) const;
    const std::string& choice (std::string_view id) const;

    /// Which of the values a number is, for put(). -1 if the effect has no number of that name.
    int indexOf (std::string_view id) const;
    /// Gives a number another value, kept within its range. Something that is no number changes nothing.
    void put (int index, double value);
    /// How many values there are: put() and the two below take 0 up to this.
    int size() const                        { return static_cast<int> (all.size()); }
    /// The number at a place, or 0 for something that is no number.
    double numberAt (int index) const;
    /// true for a number that takes every value from its lowest to its highest and can be moved while it is heard:
    /// the ones that can be automated.
    bool glides (int index) const;

    /// The ids that were read so far. A test holds this against the table: an effect reads all of its parameters.
    std::set<std::string> asked() const;

private:
    enum class Kind { number, toggle, choice };

    struct Value
    {
        std::string id;
        Kind kind = Kind::number;
        double number = 0, min = 0, max = 0;
        bool on = false;
        bool glides = false;
        std::string choice;
        mutable bool asked = false;
    };

    const Value& value (std::string_view id, Kind kind) const;

    std::string type;
    std::vector<Value> all;   // in the order of their ids
};

class Effect
{
public:
    virtual ~Effect() = default;

    /// Before any sound, and again when the rate or the number of channels changes. Never while process() runs.
    virtual void prepare (double sampleRate, int channels) = 0;
    /// Takes all of its values. Never while process() runs.
    virtual void set (const Parameters&) = 0;
    /// Forgets what it has heard.
    virtual void reset() = 0;
    /// Changes `frames` samples of each channel in place. Called on the audio thread: no memory is taken, nothing waits.
    virtual void process (float* const* channels, int count, int frames) = 0;

    /// true for an effect that can listen to another sound than the one it changes (a sidechain).
    virtual bool listens() const { return false; }
    /// Like process(), with the sound to listen to given apart. It is only read.
    virtual void processListeningTo (float* const* channels, int count, const float* const* /*heard*/, int /*heardCount*/, int frames) { process (channels, count, frames); }

    /// true for an effect whose times follow the song's tempo.
    virtual bool followsTempo() const { return false; }
    /// The tempo where the next process() starts, in quarter notes a minute. Called on the audio thread.
    virtual void tempo (double /*bpm*/) {}

    /// true for an effect that does something at a place in the song, and so has to know when the song stands still
    /// or goes on from another place.
    virtual bool followsSong() const { return false; }
    /// Before each process() of such an effect: whether the song plays, and whether this block goes on from the
    /// last one. It does not after a start, a move to another place, or the turn of a loop.
    virtual void song (bool /*playing*/, bool /*goesOn*/) {}

    /// How much later the sound comes out than it went in.
    virtual int latencyFrames() const { return 0; }
    /// What it does to the level of a steady tone, in dB, for an effect that has such a curve.
    virtual std::optional<double> responseDb (double /*hz*/) const { return std::nullopt; }
};

/// A new effect of a type of the protocol ("eq"), or nullptr if this build has none of that name.
std::unique_ptr<Effect> makeEffect (const std::string& type);

} // namespace gk
