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

namespace gk
{

/// An effect's values, read against its table in the protocol. A project file is not trusted: a value that is
/// missing or of the wrong kind reads as the default, and a number outside its range as the nearest it can be.
class Parameters
{
public:
    /// `effect` is one entry of bundledEffects(). `values` is a plugin's "parameters". Both outlive this.
    Parameters (const nlohmann::json& effect, const nlohmann::json& values);

    double number (const std::string& id) const;
    bool on (const std::string& id) const;
    std::string choice (const std::string& id) const;

    /// The ids that were read so far. A test holds this against the table: an effect reads all of its parameters.
    const std::set<std::string>& asked() const { return read; }

private:
    const nlohmann::json& row (const std::string& id, const char* kind) const;

    const nlohmann::json& effect;
    const nlohmann::json& values;
    mutable std::set<std::string> read;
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

    /// How much later the sound comes out than it went in.
    virtual int latencyFrames() const { return 0; }
    /// What it does to the level of a steady tone, in dB, for an effect that has such a curve.
    virtual std::optional<double> responseDb (double /*hz*/) const { return std::nullopt; }
};

/// A new effect of a type of the protocol ("eq"), or nullptr if this build has none of that name.
std::unique_ptr<Effect> makeEffect (const std::string& type);

} // namespace gk
