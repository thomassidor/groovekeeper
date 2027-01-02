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

#include <array>
#include <atomic>
#include <limits>
#include <memory>
#include <vector>

namespace gk
{

/// Something the engine's thread hands to the audio thread while the song plays. The audio thread takes it the next
/// time it looks, without waiting and without taking or giving back memory: what it had goes back the same way and
/// is thrown away on the engine's thread.
template <typename Thing>
class Handover
{
public:
    /// On the engine's thread.
    void give (Thing fresh)
    {
        {
            const juce::SpinLock::ScopedLockType lock (guard);
            std::swap (waiting, fresh);
            there.store (true);
        }
        // `fresh` holds what waited before, or what the audio thread gave back. It ends here.
    }

    /// On the audio thread: swaps what waits with `current`, if something waits and the engine's thread is not
    /// handing over right now. true if it did.
    bool take (Thing& current)
    {
        if (! there.load())
            return false;

        const juce::SpinLock::ScopedTryLockType lock (guard);

        if (! lock.isLocked())
            return false;   // next time

        std::swap (current, waiting);
        there.store (false);
        return true;
    }

private:
    juce::SpinLock guard;
    Thing waiting;
    std::atomic<bool> there { false };
};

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

    /// The effect's values and lanes while the song plays, in place of the ones it has: heard from the next block on,
    /// without a gap. A plain number that changed goes there in 20 ms, in steps; a switch or a choice at once.
    /// `lanes` are the numbers that follow a lane, each with its lane. On the engine's thread.
    void change (Parameters values, std::vector<std::pair<std::string, Lane>> lanes);
    /// true if the effect it plays can listen to another track.
    bool listens() const                                        { return effect != nullptr && effect->listens(); }

    /// Switched on again, it begins as new: what it held when it was switched off is not played.
    void setEnabled (bool) override;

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

    struct Settings
    {
        std::optional<Parameters> values;
        std::vector<Ridden> ridden;
    };

    // A number on its way from the value that was heard to a new plain one
    struct Glide
    {
        int index = -1;
        double from = 0, to = 0;
    };

    std::unique_ptr<Effect> effect;
    Settings now;                // the audio thread's, once the plugin plays
    Settings spare;              // where new ones land, and the old ones wait to go back
    Handover<Settings> coming;
    std::vector<Glide> gliding;  // room for every number is taken before the plugin plays
    int glideLength = 1, glideLeft = 0;   // in steps
    bool started = false;        // something was heard since the plugin was made ready
    static constexpr long long nowhere = std::numeric_limits<long long>::min();
    long long next = nowhere;   // the sample of the song that the next block starts with, if the song plays on
    long long songNext = nowhere;   // the same, kept for an effect that follows the song: new values do not move it
    std::atomic<bool> switchedOn { false };   // it was switched on since the last block: what it holds is old
    /// Where in the tempo map the sound is, for an effect that follows the tempo. Read on the audio thread.
    std::unique_ptr<tracktion::tempo::Sequence::Position> place;
    juce::String name { getPluginName() };
    double rate = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (EffectPlugin)
};

//==============================================================================
/// Says, in a byte it is given, that the plugin behind it is about to be run, or that the one before it is over.
/// One stands before and one behind each third-party plugin. The byte is in a file that is mapped into memory, so
/// what it says is still there when the plugin has taken the engine down with it. One store on the audio thread,
/// nothing else.
class MarkPlugin : public tracktion::Plugin
{
public:
    static const char* getPluginName() { return "Groovekeeper mark"; }
    static const char* xmlTypeName;

    explicit MarkPlugin (tracktion::PluginCreationInfo);
    ~MarkPlugin() override;

    /// Before the plugin is put on a track. `byte` outlives the plugin.
    void mark (unsigned char* byte, unsigned char value)        { slot = byte; says = value; }

    juce::String getName() const override                       { return getPluginName(); }
    juce::String getPluginType() override                       { return xmlTypeName; }
    juce::String getVendor() override                           { return "Groovekeeper"; }
    juce::String getSelectableDescription() override            { return getPluginName(); }

    void initialise (const tracktion::PluginInitialisationInfo&) override {}
    void deinitialise() override                                {}

    void applyToBuffer (const tracktion::PluginRenderContext&) override
    {
        if (slot != nullptr)
            std::atomic_ref<unsigned char> (*slot).store (says, std::memory_order_relaxed);
    }

private:
    unsigned char* slot = nullptr;
    unsigned char says = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (MarkPlugin)
};

//==============================================================================
/// Hears what goes by and leaves it as it is: the highest level since it was last asked, and the last twelfth of
/// a second or so of the sound, for a picture of what is in it this moment. One stands last on every track of
/// the song that is shown, and none on a song that is rendered. On the audio thread it stores numbers, and
/// nothing else.
class TapPlugin : public tracktion::Plugin
{
public:
    static const char* getPluginName() { return "Groovekeeper tap"; }
    static const char* xmlTypeName;
    static constexpr int order = 12, kept = 1 << order;   // 4096 samples

    explicit TapPlugin (tracktion::PluginCreationInfo);
    ~TapPlugin() override;

    /// The highest level since this was last asked, 1 being full scale. On the engine's thread.
    float takePeak()                                            { return peak.exchange (0.0f, std::memory_order_relaxed); }
    /// How alike left and right were since this was last asked: 1 the same on both, 0 nothing in common, -1
    /// opposites. 2 when there is nothing to compare: nothing went by, or one side was silent. On the engine's thread.
    float takeCorrelation();
    /// The level in each of analysis.h's bands of what went by last, in dB on the scale of bandsOverTime, left
    /// and right taken together; -120 where there is nothing. On the engine's thread.
    void bands (std::vector<float>& into);

    juce::String getName() const override                       { return getPluginName(); }
    juce::String getPluginType() override                       { return xmlTypeName; }
    juce::String getVendor() override                           { return "Groovekeeper"; }
    juce::String getSelectableDescription() override            { return getPluginName(); }

    void initialise (const tracktion::PluginInitialisationInfo& info) override { rate.store (info.sampleRate, std::memory_order_relaxed); }
    void deinitialise() override                                {}
    void applyToBuffer (const tracktion::PluginRenderContext&) override;

private:
    std::atomic<float> peak { 0.0f };
    // Left times left, right times right and left times right, summed since they were last taken
    std::array<std::atomic<double>, 3> sides {};
    std::atomic<double> rate { 0.0 };
    std::atomic<std::uint32_t> written { 0 };
    std::array<std::atomic<float>, kept> ring {};
    std::uint32_t lastRead = 0;

    // For the engine's thread alone
    std::unique_ptr<juce::dsp::FFT> transform;
    std::vector<float> window, work;
    std::vector<int> bandOf;
    double bandsFor = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (TapPlugin)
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
    /// With `active` false it leaves the sound as it is, to the last bit.
    void ride (bool active, Lane volumeDb, double plainVolumeDb, Lane pan, double plainPan);
    /// The same while the song plays: heard from the next block on. A plain value that changed is gone over to in
    /// 20 ms, so that no step is heard. On the engine's thread.
    void change (bool active, Lane volumeDb, double plainVolumeDb, Lane pan, double plainPan);
    bool active() const                                         { return wanted.active; }

    juce::String getName() const override                       { return getPluginName(); }
    juce::String getPluginType() override                       { return xmlTypeName; }
    juce::String getVendor() override                           { return "Groovekeeper"; }
    juce::String getSelectableDescription() override            { return getPluginName(); }

    void initialise (const tracktion::PluginInitialisationInfo&) override;
    void deinitialise() override                                {}
    void applyToBuffer (const tracktion::PluginRenderContext&) override;

private:
    struct Settings
    {
        bool active = false;
        Lane volume, pan;
        double plainDb = 0, plainPan = 0;
    };

    static double gainFor (double db)   { return db <= -100.0 ? 0.0 : std::pow (10.0, db / 20.0); }

    Settings wanted;             // the engine's thread's copy of what was last asked for
    Settings now;                // the audio thread's
    Handover<Settings> coming;
    std::size_t nearVolume = 0, nearPan = 0;
    double rate = 0;
    // A plain value on its way to a new one: what it was, and how many samples of the way are left
    double gainBefore = 1, panBefore = 0, lastGain = 1, lastPan = 0;
    int glideLeft = 0, glideLength = 1;
    bool started = false;        // it has played a block since it was last set up

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (RidePlugin)
};

} // namespace gk
