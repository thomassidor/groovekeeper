// A bundled effect as Tracktion sees it: one kind of plugin that plays whichever effect it is given.
// The effects themselves (src/effects) know nothing of Tracktion.
//
// And RidePlugin: what plays the automation of a track's volume and pan.
//
// Automation is not left to Tracktion's own curves. Those are read once a block, so a line would be heard as steps
// and a render would differ from playback with the size of the block. Here a lane is read from the time of the sound
// itself: volume and pan for every sample, a number of an effect every 64 samples, counted from the start of the song.
#pragma once

#include "automation.h"
#include "effects/effect.h"

#include <tracktion_engine/tracktion_engine.h>

#include <limits>

namespace gk
{

class EffectPlugin : public tracktion::Plugin
{
public:
    static const char* getPluginName() { return "Groovekeeper effect"; }
    static const char* xmlTypeName;

    explicit EffectPlugin (tracktion::PluginCreationInfo);
    ~EffectPlugin() override;

    /// Which effect it plays, and its values. Before the plugin is put on a track.
    void use (std::unique_ptr<Effect>, const juce::String& name, Parameters values);
    /// A number of the effect that follows a lane from now on, not its plain value. Before the plugin is put on a
    /// track. false if the effect has no number of that name.
    bool automate (const std::string& parameterId, Lane lane);
    /// How many samples a number of an effect keeps one value, at the most.
    static constexpr int step = 64;
    /// true if the effect it plays can listen to another track.
    bool listens() const                                        { return effect != nullptr && effect->listens(); }

    juce::String getName() const override                       { return name; }
    juce::String getPluginType() override                       { return xmlTypeName; }
    juce::String getVendor() override                           { return "Groovekeeper"; }
    juce::String getSelectableDescription() override            { return name; }

    void initialise (const tracktion::PluginInitialisationInfo&) override;
    void deinitialise() override                                {}
    void reset() override;
    void applyToBuffer (const tracktion::PluginRenderContext&) override;
    double getLatencySeconds() override;
    /// Two more inputs, for the track it listens to, if its effect can.
    void getChannelNames (juce::StringArray* ins, juce::StringArray* outs) override;

private:
    static constexpr int mostChannels = 2;

    struct Ridden
    {
        int index = -1;         // which of the values
        Lane lane;
        std::size_t near = 0;   // where in the lane the last reading was
    };

    std::unique_ptr<Effect> effect;
    std::optional<Parameters> values;
    std::vector<Ridden> ridden;
    static constexpr long long nowhere = std::numeric_limits<long long>::min();
    long long next = nowhere;   // the sample of the song that the next block starts with, if the song plays on
    /// Where in the tempo map the sound is, for an effect that follows the tempo. Read on the audio thread.
    std::unique_ptr<tracktion::tempo::Sequence::Position> place;
    juce::String name { getPluginName() };
    double rate = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (EffectPlugin)
};

//==============================================================================
/// The automation of a track's volume and pan. It stands right before the track's own volume and pan, which are left
/// at 0 dB and the centre while this plays: what is not automated of the two is done here as well, with its plain value.
class RidePlugin : public tracktion::Plugin
{
public:
    static const char* getPluginName() { return "Groovekeeper automation"; }
    static const char* xmlTypeName;

    explicit RidePlugin (tracktion::PluginCreationInfo);
    ~RidePlugin() override;

    /// The volume in dB and the pan from -1 to 1: for each a lane, or an empty one and the plain value. -100 dB and
    /// below is silence; the pan law is the linear one, as for a track's plain pan. Before the plugin is put on a track.
    void ride (Lane volumeDb, double plainVolumeDb, Lane pan, double plainPan);

    juce::String getName() const override                       { return getPluginName(); }
    juce::String getPluginType() override                       { return xmlTypeName; }
    juce::String getVendor() override                           { return "Groovekeeper"; }
    juce::String getSelectableDescription() override            { return getPluginName(); }

    void initialise (const tracktion::PluginInitialisationInfo&) override;
    void deinitialise() override                                {}
    void applyToBuffer (const tracktion::PluginRenderContext&) override;

private:
    Lane volume, pan;
    double plainDb = 0, plainPan = 0;
    std::size_t nearVolume = 0, nearPan = 0;
    double rate = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (RidePlugin)
};

} // namespace gk
