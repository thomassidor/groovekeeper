// A bundled effect as Tracktion sees it: one kind of plugin that plays whichever effect it is given.
// The effects themselves (src/effects) know nothing of Tracktion.
#pragma once

#include "effects/effect.h"

#include <tracktion_engine/tracktion_engine.h>

namespace gk
{

class EffectPlugin : public tracktion::Plugin
{
public:
    static const char* getPluginName() { return "Groovekeeper effect"; }
    static const char* xmlTypeName;

    explicit EffectPlugin (tracktion::PluginCreationInfo);
    ~EffectPlugin() override;

    /// Which effect it plays, with its values set. Before the plugin is put on a track.
    void use (std::unique_ptr<Effect>, const juce::String& name);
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

    std::unique_ptr<Effect> effect;
    /// Where in the tempo map the sound is, for an effect that follows the tempo. Read on the audio thread.
    std::unique_ptr<tracktion::tempo::Sequence::Position> place;
    juce::String name { getPluginName() };
    double rate = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (EffectPlugin)
};

} // namespace gk
