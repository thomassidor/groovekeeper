// GK Test Gain: the engine's test plugin. See CMakeLists.txt beside this file.
#include <juce_audio_utils/juce_audio_utils.h>

#include <chrono>
#include <cstdlib>
#include <thread>

namespace
{

juce::String misbehaviour()
{
    return juce::SystemStats::getEnvironmentVariable ("GK_TEST_PLUGIN", {});
}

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

    void prepareToPlay (double, int) override {}
    void releaseResources() override {}

    void processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer&) override
    {
        if (dieOnProcess)
            std::_Exit (71);

        buffer.applyGain (gain->get());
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
    bool dieOnProcess = false;
};

} // namespace

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new TestGain();
}
