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
    now.values.emplace (std::move (with));
    gliding.reserve (static_cast<std::size_t> (now.values->size()));

    if (effect != nullptr)
        effect->set (*now.values);
}

bool EffectPlugin::automate (const std::string& parameterId, Lane lane)
{
    const auto index = now.values ? now.values->indexOf (parameterId) : -1;

    if (index < 0 || lane.empty())
        return false;

    now.ridden.push_back ({ index, std::move (lane), 0 });
    return true;
}

void EffectPlugin::change (Parameters with, std::vector<std::pair<std::string, Lane>> lanes)
{
    Settings fresh;

    for (auto& [id, lane] : lanes)
        if (const auto index = with.indexOf (id); index >= 0 && ! lane.empty())
            fresh.ridden.push_back ({ index, std::move (lane), 0 });

    fresh.values.emplace (std::move (with));
    coming.give (std::move (fresh));
}

void EffectPlugin::initialise (const tracktion::PluginInitialisationInfo& info)
{
    rate = info.sampleRate;
    glideLength = juce::jmax (1, juce::roundToInt (0.02 * rate / step));
    started = false;

    // A glide that was on its way has arrived
    if (now.values && effect != nullptr && glideLeft > 0)
    {
        for (const auto& one : gliding)
            now.values->put (one.index, one.to);

        effect->set (*now.values);
    }

    gliding.clear();
    glideLeft = 0;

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

    // New values from the engine's thread, if some wait. A plain number that is another now goes there in steps
    // from what was heard, unless nothing was heard yet or the song stands still.
    if (coming.take (spare))
    {
        gliding.clear();

        if (started && context.isPlaying && now.values && spare.values && now.values->size() == spare.values->size())
            for (int i = 0; i < spare.values->size() && gliding.size() < gliding.capacity(); ++i)
            {
                const auto from = now.values->numberAt (i), to = spare.values->numberAt (i);
                auto rides = false;

                for (const auto& one : spare.ridden)
                    rides = rides || one.index == i;

                if (spare.values->glides (i) && ! rides && from != to)
                    gliding.push_back ({ i, from, to });
            }

        std::swap (now, spare);   // what was goes back to the engine's thread the next time, and ends there
        glideLeft = gliding.empty() ? 0 : glideLength;

        if (now.values)
        {
            for (const auto& one : gliding)
                now.values->put (one.index, one.from);

            effect->set (*now.values);
        }

        next = nowhere;
    }

    started = true;
    auto& values = now.values;
    auto& ridden = now.ridden;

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

    if ((ridden.empty() && glideLeft == 0) || ! values || rate <= 0)
    {
        run (0, context.bufferNumSamples);
    }
    else
    {
        const auto setFor = [&] (double seconds)
        {
            for (auto& one : ridden)
                values->put (one.index, one.lane.at (seconds, one.near));

            if (glideLeft > 0)
            {
                --glideLeft;
                const auto done = 1.0 - static_cast<double> (glideLeft) / glideLength;

                for (const auto& one : gliding)
                    values->put (one.index, glideLeft == 0 ? one.to : one.from + (one.to - one.from) * done);
            }

            effect->set (*values);
        };

        // The time Tracktion gives is that of the sound that comes out. What goes in, which the values are for, is
        // ahead of that by the effect's own lateness.
        const auto start = context.editTime.getStart().inSeconds() + getLatencySeconds();

        if (! context.isPlaying)
        {
            // Stopped, there is one place in the song, and a glide has nowhere to go
            glideLeft = juce::jmin (glideLeft, 1);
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
const char* MarkPlugin::xmlTypeName = "gkMark";

MarkPlugin::MarkPlugin (tracktion::PluginCreationInfo info) : Plugin (info) {}

MarkPlugin::~MarkPlugin()
{
    notifyListenersOfDeletion();
}

//==============================================================================
const char* RidePlugin::xmlTypeName = "gkRide";

RidePlugin::RidePlugin (tracktion::PluginCreationInfo info) : Plugin (info) {}

RidePlugin::~RidePlugin()
{
    notifyListenersOfDeletion();
}

void RidePlugin::ride (bool active, Lane volumeDb, double plainVolumeDb, Lane panned, double plainPanned)
{
    wanted = { active, std::move (volumeDb), std::move (panned), plainVolumeDb, plainPanned };
    now = wanted;
}

void RidePlugin::change (bool active, Lane volumeDb, double plainVolumeDb, Lane panned, double plainPanned)
{
    wanted = { active, std::move (volumeDb), std::move (panned), plainVolumeDb, plainPanned };
    coming.give (Settings (wanted));
}

void RidePlugin::initialise (const tracktion::PluginInitialisationInfo& info)
{
    rate = info.sampleRate;
    glideLength = juce::jmax (1, juce::roundToInt (0.02 * rate));
    glideLeft = 0;
    started = false;
    nearVolume = nearPan = 0;
}

void RidePlugin::applyToBuffer (const tracktion::PluginRenderContext& context)
{
    if (context.destBuffer == nullptr || context.bufferNumSamples <= 0 || rate <= 0 || ! isEnabled())
        return;

    // New lanes and values from the engine's thread, if some wait. What was heard up to here is gone over from in
    // 20 ms: a plain value that changed is a step otherwise. Not at the start, where nothing was heard yet.
    if (coming.take (now))
    {
        nearVolume = nearPan = 0;

        if (started)
        {
            gainBefore = lastGain;
            panBefore = lastPan;
            glideLeft = glideLength;
        }
    }

    started = true;

    // With nothing to do, the sound is left as it is, to the last bit
    if (! now.active && glideLeft == 0)
    {
        lastGain = 1.0;
        lastPan = 0.0;
        return;
    }

    auto& buffer = *context.destBuffer;
    const auto count = juce::jmin (2, buffer.getNumChannels());

    if (count <= 0)
        return;

    auto* const left = buffer.getWritePointer (0, context.bufferStartSample);
    auto* const right = count > 1 ? buffer.getWritePointer (1, context.bufferStartSample) : nullptr;
    const auto start = context.editTime.getStart().inSeconds();
    // Times are counted in whole samples of the song: a jump that is on a sample is heard on that sample, which a
    // sum of fractions would now and then put one later
    const auto first = std::llround (start * rate);
    const auto plainGain = now.active ? gainFor (now.plainDb) : 1.0;
    const auto plainPan = now.active ? now.plainPan : 0.0;
    const auto rideVolume = now.active && ! now.volume.empty(), ridePan = now.active && ! now.pan.empty();

    for (int i = 0; i < context.bufferNumSamples; ++i)
    {
        // Stopped, there is one place in the song
        const auto seconds = context.isPlaying ? static_cast<double> (first + i) / rate : start;
        auto gain = rideVolume ? gainFor (now.volume.at (seconds, nearVolume)) : plainGain;
        // The linear pan law: the centre leaves both sides as they are, an end doubles one and silences the other
        auto where = ridePan ? now.pan.at (seconds, nearPan) : plainPan;

        if (glideLeft > 0)
        {
            const auto old = static_cast<double> (glideLeft--) / glideLength;
            gain += (gainBefore - gain) * old;
            where += (panBefore - where) * old;
        }

        lastGain = gain;
        lastPan = where;

        if (right == nullptr)
        {
            left[i] = static_cast<float> (left[i] * gain);
            continue;
        }

        left[i] = static_cast<float> (left[i] * gain * (1.0 - where));
        right[i] = static_cast<float> (right[i] * gain * (1.0 + where));
    }
}

} // namespace gk
