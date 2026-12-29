#include "effect_plugin.h"

namespace gk
{

const char* EffectPlugin::xmlTypeName = "gkEffect";

EffectPlugin::EffectPlugin (tracktion::PluginCreationInfo info) : Plugin (info) {}

EffectPlugin::~EffectPlugin()
{
    notifyListenersOfDeletion();
}

void EffectPlugin::use (std::unique_ptr<Effect> played, const juce::String& called, Parameters with)
{
    effect = std::move (played);
    name = called;
    values.emplace (std::move (with));

    if (effect != nullptr)
        effect->set (*values);
}

bool EffectPlugin::automate (const std::string& parameterId, Lane lane)
{
    const auto index = values ? values->indexOf (parameterId) : -1;

    if (index < 0 || lane.empty())
        return false;

    ridden.push_back ({ index, std::move (lane), 0 });
    return true;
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
    next = nowhere;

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
    const auto hears = more > 0 && effect->listens() && getSidechainSourceID().isValid();
    const float* heard[mostChannels] = {};
    const auto heardCount = hears ? juce::jmin (mostChannels, more) : 0;

    for (int i = 0; i < heardCount; ++i)
        heard[i] = buffer.getReadPointer (mostChannels + i, context.bufferStartSample);

    const auto run = [&] (int from, int frames)
    {
        float* part[mostChannels] = {};

        for (int i = 0; i < count; ++i)
            part[i] = channels[i] + from;

        if (! hears)
        {
            effect->process (part, count, frames);
            return;
        }

        const float* heardPart[mostChannels] = {};

        for (int i = 0; i < heardCount; ++i)
            heardPart[i] = heard[i] + from;

        effect->processListeningTo (part, count, heardPart, heardCount, frames);
    };

    if (ridden.empty() || ! values || rate <= 0)
    {
        run (0, context.bufferNumSamples);
    }
    else
    {
        const auto setFor = [this] (double seconds)
        {
            for (auto& one : ridden)
                values->put (one.index, one.lane.at (seconds, one.near));

            effect->set (*values);
        };

        // The time Tracktion gives is that of the sound that comes out. What goes in, which the values are for, is
        // ahead of that by the effect's own lateness.
        const auto start = context.editTime.getStart().inSeconds() + getLatencySeconds();

        if (! context.isPlaying)
        {
            // Stopped, there is one place in the song
            setFor (start);
            run (0, context.bufferNumSamples);
            next = nowhere;
        }
        else
        {
            // In steps that are counted from the start of the song, so that the sound is the same whatever the size
            // of the blocks it is asked for in. A block that starts inside a step goes on with that step's values,
            // unless the song jumped to here.
            auto position = std::llround (start * rate);
            const auto goesOn = position == next;

            for (int done = 0; done < context.bufferNumSamples;)
            {
                const auto into = static_cast<int> (((position % step) + step) % step);
                const auto length = juce::jmin (context.bufferNumSamples - done, step - into);

                if (into == 0 || ! goesOn || done > 0)
                    setFor (static_cast<double> (position) / rate);

                run (done, length);
                done += length;
                position += length;
            }

            next = position;
        }
    }

    // What it listened to is not for whatever comes after it on this track
    if (hears)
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

//==============================================================================
const char* RidePlugin::xmlTypeName = "gkRide";

RidePlugin::RidePlugin (tracktion::PluginCreationInfo info) : Plugin (info) {}

RidePlugin::~RidePlugin()
{
    notifyListenersOfDeletion();
}

void RidePlugin::ride (Lane volumeDb, double plainVolumeDb, Lane panned, double plainPanned)
{
    volume = std::move (volumeDb);
    pan = std::move (panned);
    plainDb = plainVolumeDb;
    plainPan = plainPanned;
}

void RidePlugin::initialise (const tracktion::PluginInitialisationInfo& info)
{
    rate = info.sampleRate;
}

void RidePlugin::applyToBuffer (const tracktion::PluginRenderContext& context)
{
    if (context.destBuffer == nullptr || context.bufferNumSamples <= 0 || rate <= 0 || ! isEnabled())
        return;

    auto& buffer = *context.destBuffer;
    const auto count = juce::jmin (2, buffer.getNumChannels());

    if (count <= 0)
        return;

    auto* const left = buffer.getWritePointer (0, context.bufferStartSample);
    auto* const right = count > 1 ? buffer.getWritePointer (1, context.bufferStartSample) : nullptr;
    const auto gainFor = [] (double db) { return db <= -100.0 ? 0.0 : std::pow (10.0, db / 20.0); };
    const auto start = context.editTime.getStart().inSeconds();
    // Times are counted in whole samples of the song: a jump that is on a sample is heard on that sample, which a
    // sum of fractions would now and then put one later
    const auto first = std::llround (start * rate);
    const auto plainGain = gainFor (plainDb);

    for (int i = 0; i < context.bufferNumSamples; ++i)
    {
        // Stopped, there is one place in the song
        const auto seconds = context.isPlaying ? static_cast<double> (first + i) / rate : start;
        const auto gain = volume.empty() ? plainGain : gainFor (volume.at (seconds, nearVolume));

        if (right == nullptr)
        {
            left[i] = static_cast<float> (left[i] * gain);
            continue;
        }

        // The linear pan law: the centre leaves both sides as they are, an end doubles one and silences the other
        const auto where = pan.empty() ? plainPan : pan.at (seconds, nearPan);
        left[i] = static_cast<float> (left[i] * gain * (1.0 - where));
        right[i] = static_cast<float> (right[i] * gain * (1.0 + where));
    }
}

} // namespace gk
