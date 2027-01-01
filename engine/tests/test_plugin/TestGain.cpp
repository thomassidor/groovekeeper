// GK Test Gain: the engine's test plugin. See CMakeLists.txt beside this file.
#include <atomic>
#include <juce_audio_utils/juce_audio_utils.h>

#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <thread>
#include <utility>

namespace
{

// What this copy of the plugin is to do: said by the environment, or by where its own file is. A copy of the plugin
// in a file or folder with one of these words in its name does that, so that one scan can meet a good plugin, one
// that dies and one that hangs.
juce::String misbehaviour()
{
    if (const auto asked = juce::SystemStats::getEnvironmentVariable ("GK_TEST_PLUGIN", {}); asked.isNotEmpty())
        return asked;

    const auto where = juce::File::getSpecialLocation (juce::File::currentExecutableFile).getFullPathName();

    for (const auto& [word, what] : { std::pair<const char*, const char*> { "GK Hangs", "hang-on-load" }, { "GK Dies", "die-on-load" }, { "GK Falls", "die-on-process" }, { "GK Late", "late" } })
        if (where.contains (word))
            return what;

    return {};
}

// How late the late one is, in samples
constexpr int lateness = 480;

class TestGain : public juce::AudioProcessor
{
public:
    TestGain()
        : AudioProcessor (BusesProperties().withInput ("Input", juce::AudioChannelSet::stereo(), true)
                                           .withOutput ("Output", juce::AudioChannelSet::stereo(), true))
    {
        if (misbehaviour() == "hang-on-load")
            for (;;)
                std::this_thread::sleep_for (std::chrono::seconds (1));

        if (misbehaviour() == "die-on-load")
            std::_Exit (70);   // gone at once, as after a crash, without the system's crash dialog

        addParameter (gain = new juce::AudioParameterFloat (juce::ParameterID ("gain", 1), "Gain", 0.0f, 1.0f, 0.5f));

        // Parameters as plugins have them, for the profile a scan makes. Drive and Invert are heard; the others
        // are only kept. Each shows its value in its own way:
        // a number with its unit beside it,
        addParameter (drive = new juce::AudioParameterFloat (juce::ParameterID ("drive", 1), "Drive", juce::NormalisableRange<float> (0.0f, 24.0f), 0.0f,
                                                             juce::AudioParameterFloatAttributes().withLabel ("dB").withStringFromValueFunction ([this] (float value, int)
                                                             {
                                                                 // The shy one shows what Drive stood at in its last block of sound, whatever is asked
                                                                 return juce::String (shy ? heardDrive.load() : value, 1);
                                                             })));
        // a text that changes its unit on the way up, which the plugin reads back itself,
        addParameter (cutoff = new juce::AudioParameterFloat (juce::ParameterID ("cutoff", 1), "Cutoff", juce::NormalisableRange<float> (20.0f, 20000.0f, 0.0f, 0.3f), 1000.0f,
                                                              juce::AudioParameterFloatAttributes()
                                                                  .withStringFromValueFunction ([] (float value, int) { return value < 999.5f ? juce::String (juce::roundToInt (value)) + " Hz" : juce::String (value / 1000.0f, 2) + " kHz"; })
                                                                  .withValueFromStringFunction ([] (const juce::String& text) { return text.getFloatValue() * (text.containsIgnoreCase ("k") ? 1000.0f : 1.0f); })));
        // a text the plugin can't read back, so that a host has to look for the place,
        addParameter (width = new juce::AudioParameterFloat (juce::ParameterID ("width", 1), "Width", juce::NormalisableRange<float> (0.0f, 200.0f), 100.0f,
                                                             juce::AudioParameterFloatAttributes()
                                                                 .withStringFromValueFunction ([] (float value, int) { return juce::String (juce::roundToInt (value)) + " %"; })
                                                                 .withValueFromStringFunction ([] (const juce::String&) { return 0.0f; })));
        // one of a few words, and a switch
        addParameter (mode = new juce::AudioParameterChoice (juce::ParameterID ("mode", 1), "Mode", juce::StringArray { "Clean", "Warm", "Hot" }, 0));
        addParameter (invert = new juce::AudioParameterBool (juce::ParameterID ("invert", 1), "Invert", false));
        dieOnProcess = misbehaviour() == "die-on-process";
        late = misbehaviour() == "late";
        shy = misbehaviour() == "shy";

        if (late)
            setLatencySamples (lateness);
    }

    const juce::String getName() const override { return "GK Test Gain"; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    double getTailLengthSeconds() const override { return 0.0; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}

    bool isBusesLayoutSupported (const BusesLayout& layouts) const override
    {
        const auto& out = layouts.getMainOutputChannelSet();
        return out == layouts.getMainInputChannelSet() && (out == juce::AudioChannelSet::mono() || out == juce::AudioChannelSet::stereo());
    }

    void prepareToPlay (double, int) override
    {
        held.setSize (2, lateness);
        held.clear();
        at = 0;
    }
    void releaseResources() override {}

    void processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer&) override
    {
        // The one that falls does so in its hundredth block, as a plugin with a fault does: by writing where
        // nothing is. The engine that runs it goes with it.
        if (dieOnProcess && ++blocks >= 100)
        {
            volatile int* nowhere = nullptr;
            *nowhere = 1;
            std::_Exit (71);   // should the write have been let through
        }

        heardDrive = drive->get();
        buffer.applyGain (gain->get() * juce::Decibels::decibelsToGain (drive->get()) * (invert->get() ? -1.0f : 1.0f));

        // The late one hands out what it was given 480 samples ago, and says so: a host makes up for it
        if (late)
            for (int i = 0; i < buffer.getNumSamples(); ++i)
            {
                for (int c = 0; c < std::min (2, buffer.getNumChannels()); ++c)
                    std::swap (buffer.getWritePointer (c)[i], held.getWritePointer (c)[at]);

                at = (at + 1) % lateness;
            }
    }

    bool hasEditor() const override { return true; }
    juce::AudioProcessorEditor* createEditor() override { return new juce::GenericAudioProcessorEditor (*this); }

    void getStateInformation (juce::MemoryBlock& destination) override
    {
        juce::MemoryOutputStream out (destination, true);
        out.writeFloat (gain->get());
        out.writeFloat (drive->get());
        out.writeFloat (cutoff->get());
        out.writeFloat (width->get());
        out.writeInt (mode->getIndex());
        out.writeBool (invert->get());
    }

    void setStateInformation (const void* data, int size) override
    {
        juce::MemoryInputStream in (data, static_cast<size_t> (std::max (0, size)), false);

        if (size >= 4)
            *gain = in.readFloat();

        if (size >= 21)
        {
            *drive = in.readFloat();
            *cutoff = in.readFloat();
            *width = in.readFloat();
            *mode = in.readInt();
            *invert = in.readBool();
        }
    }

private:
    juce::AudioParameterFloat *gain = nullptr, *drive = nullptr, *cutoff = nullptr, *width = nullptr;
    juce::AudioParameterChoice* mode = nullptr;
    juce::AudioParameterBool* invert = nullptr;
    bool dieOnProcess = false, late = false, shy = false;
    std::atomic<float> heardDrive { 0.0f };
    int blocks = 0;
    juce::AudioBuffer<float> held { 2, lateness };
    int at = 0;
};

} // namespace

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new TestGain();
}
