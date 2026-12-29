#include "effect_plugin.h"

namespace gk
{

const char* EffectPlugin::xmlTypeName = "gkEffect";

EffectPlugin::EffectPlugin (tracktion::PluginCreationInfo info) : Plugin (info) {}

EffectPlugin::~EffectPlugin()
{
    notifyListenersOfDeletion();
}

void EffectPlugin::use (std::unique_ptr<Effect> played, const juce::String& called)
{
    effect = std::move (played);
    name = called;
}

void EffectPlugin::initialise (const tracktion::PluginInitialisationInfo& info)
{
    rate = info.sampleRate;

    if (effect != nullptr)
    {
        effect->prepare (info.sampleRate, mostChannels);
        effect->reset();
    }
}

void EffectPlugin::reset()
{
    if (effect != nullptr)
        effect->reset();
}

void EffectPlugin::applyToBuffer (const tracktion::PluginRenderContext& context)
{
    // Switched off, the sound passes as it is
    if (effect == nullptr || context.destBuffer == nullptr || context.bufferNumSamples <= 0 || ! isEnabled())
        return;

    float* channels[mostChannels] = {};
    const auto count = juce::jmin (mostChannels, context.destBuffer->getNumChannels());

    for (int i = 0; i < count; ++i)
        channels[i] = context.destBuffer->getWritePointer (i, context.bufferStartSample);

    const juce::ScopedNoDenormals noDenormals;
    effect->process (channels, count, context.bufferNumSamples);
}

double EffectPlugin::getLatencySeconds()
{
    return effect != nullptr && rate > 0 ? effect->latencyFrames() / rate : 0.0;
}

} // namespace gk
