// GK Test Gain: the engine's test plugin. See CMakeLists.txt beside this file.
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
        dieOnProcess = misbehaviour() == "die-on-process";
        late = misbehaviour() == "late";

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
        if (dieOnProcess)
            std::_Exit (71);

        buffer.applyGain (gain->get());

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
        juce::MemoryOutputStream (destination, true).writeFloat (gain->get());
    }

    void setStateInformation (const void* data, int size) override
    {
        if (size >= static_cast<int> (sizeof (float)))
            *gain = juce::MemoryInputStream (data, static_cast<size_t> (size), false).readFloat();
    }

private:
    juce::AudioParameterFloat* gain = nullptr;
    bool dieOnProcess = false, late = false;
    juce::AudioBuffer<float> held { 2, lateness };
    int at = 0;
};

} // namespace

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new TestGain();
}
