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

        if (effect->followsTempo())
            place = std::make_unique<tracktion::tempo::Sequence::Position> (tracktion::createPosition (edit.tempoSequence));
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

    auto& buffer = *context.destBuffer;
    float* channels[mostChannels] = {};
    const auto count = juce::jmin (mostChannels, buffer.getNumChannels());

    for (int i = 0; i < count; ++i)
        channels[i] = buffer.getWritePointer (i, context.bufferStartSample);

    const juce::ScopedNoDenormals noDenormals;

    // The tempo where this block starts. A change of tempo inside a block is heard from the next block on.
    if (place != nullptr)
    {
        place->set (context.editTime.getStart());
        effect->tempo (place->getTempo());
    }

    // With a track to listen to, Tracktion puts that track's sound on the channels after ours
    const auto more = buffer.getNumChannels() - mostChannels;

    if (more <= 0 || ! effect->listens() || ! getSidechainSourceID().isValid())
    {
        effect->process (channels, count, context.bufferNumSamples);
        return;
    }

    const float* heard[mostChannels] = {};
    const auto heardCount = juce::jmin (mostChannels, more);

    for (int i = 0; i < heardCount; ++i)
        heard[i] = buffer.getReadPointer (mostChannels + i, context.bufferStartSample);

    effect->processListeningTo (channels, count, heard, heardCount, context.bufferNumSamples);

    // What it listened to is not for whatever comes after it on this track
    for (int i = mostChannels; i < buffer.getNumChannels(); ++i)
        buffer.clear (i, context.bufferStartSample, context.bufferNumSamples);
}

void EffectPlugin::getChannelNames (juce::StringArray* ins, juce::StringArray* outs)
{
    Plugin::getChannelNames (ins, outs);

    if (ins != nullptr && listens())
    {
        ins->add ("Sidechain left");
        ins->add ("Sidechain right");
    }
}

double EffectPlugin::getLatencySeconds()
{
    return effect != nullptr && rate > 0 ? effect->latencyFrames() / rate : 0.0;
}

} // namespace gk
