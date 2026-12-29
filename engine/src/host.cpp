#include "host.h"
#include "exact_timers.h"

#include <tracktion_engine/tracktion_engine.h>

#include <atomic>
#include <chrono>
#include <iostream>
#include <map>
#include <thread>
#include <utility>

namespace te = tracktion;

#if JUCE_MAC
// In juce_MessageManager_mac.mm. JUCE calls it from the main() it gives a standalone app, and nowhere else.
namespace juce { void initialiseNSApplication(); }
#endif

namespace gk
{

namespace
{
    // The engine asks its "UI" to run long jobs and show their progress. There is no UI here: the job just runs.
    struct NoUi : te::UIBehaviour
    {
        void runTaskWithProgressBar (te::ThreadPoolJobWithProgress& job) override
        {
            while (job.runJob() == juce::ThreadPoolJob::jobNeedsRunningAgain) {}
        }
    };

    struct Behaviour : te::EngineBehaviour
    {
        explicit Behaviour (Device d) : device (d) {}
        const Device device;

        // The Host opens the output itself, and only the kind it was asked for: rendering needs none, CI has none.
        bool autoInitialiseDeviceManager() override { return false; }
        bool addSystemAudioIODeviceTypes() override { return device == Device::system; }

        // Clips read their file directly. Tracktion's default plays a clip through a "proxy" reader, and that one
        // comes out two samples late (measured on v3.2.0: its interpolator's delay is not taken off again).
        ClipDefaults getClipDefaults() override
        {
            ClipDefaults defaults;
            defaults.useProxyFile = false;
            return defaults;
        }
    };

    juce::File fileOf (const std::filesystem::path& path)
    {
        const auto utf8 = std::filesystem::absolute (path).u8string();
        return juce::File (juce::String::fromUTF8 (reinterpret_cast<const char*> (utf8.data()), static_cast<int> (utf8.size())));
    }
}

// With GK_ENGINE_LOG set, what JUCE and Tracktion Engine log goes to the error output, with the time in milliseconds.
struct ErrLogger : juce::Logger
{
    ErrLogger()
    {
        if (juce::SystemStats::getEnvironmentVariable ("GK_ENGINE_LOG", {}).isNotEmpty())
            juce::Logger::setCurrentLogger (this);
    }

    ~ErrLogger() override
    {
        if (juce::Logger::getCurrentLogger() == this)
            juce::Logger::setCurrentLogger (nullptr);
    }

    void logMessage (const juce::String& message) override
    {
        std::cerr << juce::Time::getMillisecondCounter() % 100000 << " " << message << std::endl;
    }
};

// Stands in for a sound card: asks the engine for a block of audio, then waits as long as the block lasts.
struct Clock
{
    static constexpr double sampleRate = 48000.0;
    static constexpr int blockSize = 512;

    explicit Clock (te::Engine& engine) : output (engine.getDeviceManager().getHostedAudioDeviceInterface())
    {
        te::HostedAudioDeviceInterface::Parameters p;
        p.sampleRate = sampleRate;
        p.blockSize = blockSize;
        p.inputChannels = 0;
        p.outputChannels = 2;
        output.initialise (p);
        output.prepareToPlay (sampleRate, blockSize);

        thread = std::thread ([this]
        {
            juce::AudioBuffer<float> block (2, blockSize);
            juce::MidiBuffer midi;
            const auto step = std::chrono::duration_cast<std::chrono::steady_clock::duration> (std::chrono::duration<double> (blockSize / sampleRate));
            auto next = std::chrono::steady_clock::now();

            while (! stopping.load())
            {
                block.clear();
                output.processBlock (block, midi);
                next += step;
                std::this_thread::sleep_until (next);
            }
        });
    }

    ~Clock()
    {
        stopping = true;
        thread.join();
    }

    te::HostedAudioDeviceInterface& output;
    std::atomic<bool> stopping { false };
    std::thread thread;
};

struct Host::Impl : private juce::Timer
{
    explicit Impl (Device d) : device (d), engine ("Groovekeeper", std::make_unique<NoUi>(), std::make_unique<Behaviour> (d))
    {
        if (device == Device::clock)
            clock = std::make_unique<Clock> (engine);
        else if (device == Device::system)
            engine.getDeviceManager().initialise (0, 2);

        if (device != Device::none)
            startTimerHz (20);
    }

    ~Impl() override
    {
        stopTimer();
        unload();
        clock.reset();
    }

    void unload()
    {
        if (edit == nullptr)
            return;

        shouldPlay = false;
        edit->getTransport().stop (false, true);

        if (meter != nullptr)
            meter->measurer.removeClient (levels);

        meter = nullptr;
        edit.reset();
    }

    void timerCallback() override
    {
        if (edit == nullptr)
            return;

        auto& transport = edit->getTransport();

        // Tracktion Engine stops playback when it rebuilds its list of devices, which it also does by itself, a few
        // milliseconds after the first playback of a session (measured on v3.2.0). Whether something should be
        // playing is for the Host to say: if it should and isn't, it is started again from where it stood.
        if (shouldPlay && ! transport.isPlaying())
        {
            juce::Logger::writeToLog ("Playback had been stopped inside the engine. Started again.");
            transport.play (false);
        }

        const bool playing = transport.isPlaying();

        if (playing || wasPlaying)   // one more after the stop, so the last level is not lost
        {
            Meter m;
            m.seconds = transport.getPosition().inSeconds();

            for (int c = 0; c < 2; ++c)
                m.peakDb[c] = juce::jlimit (-100.0f, 100.0f, levels.getAndClearAudioLevel (c).dB);

            if (meterCallback)
                meterCallback (m);
        }

        wasPlaying = playing;
    }

    juce::ScopedJuceInitialiser_GUI juceInit;
    ErrLogger logger;
    const Device device;
    te::Engine engine;
    // macOS lets the timers of a program that shows nothing run late: on a CI Mac the 20 meters a second came as 7.
    // An audio engine is never idle in that sense. Does nothing on other systems.
    ExactTimers exactTimers;
    std::unique_ptr<Clock> clock;
    std::unique_ptr<te::Edit> edit;
    juce::ReferenceCountedObjectPtr<te::LevelMeterPlugin> meter;
    te::LevelMeasurer::Client levels;
    std::function<void (const Meter&)> meterCallback;
    bool wasPlaying = false, shouldPlay = false;

    // Size and time of every audio file the engine has used. Tracktion Engine keeps what it read of a file by its
    // path and goes on playing that when the file is rewritten, so a changed file is refused instead.
    std::map<juce::String, std::pair<juce::int64, juce::int64>> seen;

    bool unchanged (const juce::File& file)
    {
        const std::pair<juce::int64, juce::int64> now { file.getSize(), file.getLastModificationTime().toMilliseconds() };
        const auto [entry, isNew] = seen.try_emplace (file.getFullPathName(), now);
        return isNew || entry->second == now;
    }
};

Host::Host (Device device) : impl (std::make_unique<Impl> (device)) {}
Host::~Host() = default;

Result Host::device (std::string& name) const
{
    if (impl->device == Device::none)
        return Result::failed ("This engine was started without an output.");

    if (impl->device == Device::clock)
    {
        name = "clock (no sound card)";
        return {};
    }

    if (auto* current = impl->engine.getDeviceManager().deviceManager.getCurrentAudioDevice())
    {
        name = current->getName().toStdString();
        return {};
    }

    // Say what there is to choose from: whoever reads this has to work out why none of it opened
    juce::StringArray found;
    auto& manager = impl->engine.getDeviceManager().deviceManager;

    for (auto* type : manager.getAvailableDeviceTypes())
    {
        type->scanForDevices();
        found.add (type->getTypeName() + ": " + juce::String (type->getDeviceNames (false).size()) + " outputs");
    }

    return Result::failed (("No sound output could be opened. Current type: " + manager.getCurrentAudioDeviceType()
                            + ". Found: " + (found.isEmpty() ? juce::String ("nothing") : found.joinIntoString (", ")) + ".").toStdString());
}

Result Host::load (const std::filesystem::path& file, Loaded& into)
{
    const auto in = fileOf (file);

    if (in.existsAsFile() && ! impl->unchanged (in))
        return Result::failed (in.getFullPathName().toStdString() + " has changed since the engine first used it. "
                               "Save changed audio under a new name.");

    te::AudioFile audio (impl->engine, in);

    if (! audio.isValid())
        return Result::failed ("Can't read " + in.getFullPathName().toStdString() + " as audio.");

    impl->unload();
    auto edit = te::Edit::createSingleTrackEdit (impl->engine);
    edit->getMasterVolumePlugin()->setVolumeDb (0.0f);
    auto tracks = te::getAudioTracks (*edit);

    if (tracks.isEmpty())
        return Result::failed ("The edit has no track.");

    const auto length = te::TimeDuration::fromSeconds (audio.getLength());

    if (tracks.getFirst()->insertWaveClip (in.getFileNameWithoutExtension(), in, { { {}, length }, {} }, false) == nullptr)
        return Result::failed ("Couldn't put the file on a track.");

    if (auto plugin = edit->getPluginCache().createNewPlugin (te::LevelMeterPlugin::xmlTypeName, {}))
    {
        edit->getMasterPluginList().insertPlugin (plugin, -1, nullptr);
        impl->meter = dynamic_cast<te::LevelMeterPlugin*> (plugin.get());
    }

    if (impl->meter == nullptr)
        return Result::failed ("Couldn't put a meter on the master.");

    impl->meter->measurer.addClient (impl->levels);
    impl->edit = std::move (edit);

    if (impl->device != Device::none)
        impl->edit->getTransport().ensureContextAllocated();

    into.seconds = audio.getLength();
    into.sampleRate = audio.getSampleRate();
    into.channels = audio.getNumChannels();
    return {};
}

Result Host::play (double fromSeconds)
{
    if (impl->device == Device::none)
        return Result::failed ("This engine was started without an output.");

    if (impl->edit == nullptr)
        return Result::failed ("Nothing is loaded.");

    if (std::string name; ! device (name).ok)
        return device (name);   // no output is open: nothing would move, so say why instead

    auto& transport = impl->edit->getTransport();
    const auto length = impl->edit->getLength().inSeconds();

    if (! (fromSeconds >= 0.0 && fromSeconds <= length))
        return Result::failed ("The start has to be between 0 and " + std::to_string (length) + " seconds.");

    transport.setPosition (te::TimePosition::fromSeconds (fromSeconds));
    transport.play (false);

    if (! transport.isPlaying())
        return Result::failed ("The engine did not start playing.");

    impl->shouldPlay = true;
    return {};
}

Result Host::stop()
{
    if (impl->edit == nullptr)
        return Result::failed ("Nothing is loaded.");

    impl->shouldPlay = false;
    impl->edit->getTransport().stop (false, false);
    return {};
}

Transport Host::transport() const
{
    Transport t;

    if (impl->edit != nullptr)
    {
        t.seconds = impl->edit->getTransport().getPosition().inSeconds();
        t.length = impl->edit->getLength().inSeconds();
        t.playing = impl->shouldPlay;
    }

    return t;
}

void Host::onMeter (std::function<void (const Meter&)> callback)
{
    impl->meterCallback = std::move (callback);
}

void Host::run()
{
   #if JUCE_MAC
    // The engine has its own main, so nobody has made the macOS application object. JUCE's loop on macOS is that
    // object's loop: without it, runDispatchLoop() comes back at once and nothing that was posted is ever run.
    ::juce::initialiseNSApplication();
   #endif

    juce::MessageManager::getInstance()->runDispatchLoop();
}

void Host::post (std::function<void()> job)
{
    juce::MessageManager::callAsync (std::move (job));
}

void Host::quit()
{
    juce::MessageManager::callAsync ([] { juce::MessageManager::getInstance()->stopDispatchLoop(); });
}

std::string Host::versions() const
{
    // Not te::Engine::getVersion(): in v3.2.0 it still answers "v3.1.0". GK_TRACKTION_VERSION is read from the
    // submodule's VERSION.md when the build is configured.
    return (juce::String ("Tracktion Engine ") + GK_TRACKTION_VERSION + ", JUCE " + juce::String (JUCE_MAJOR_VERSION) + "."
            + juce::String (JUCE_MINOR_VERSION) + "." + juce::String (JUCE_BUILDNUMBER)).toStdString();
}

Result Host::renderFile (const std::filesystem::path& source, const std::filesystem::path& destination)
{
    const auto in = fileOf (source), out = fileOf (destination);

    if (in.existsAsFile() && ! impl->unchanged (in))
        return Result::failed (in.getFullPathName().toStdString() + " has changed since the engine first used it. "
                               "Save changed audio under a new name.");

    te::AudioFile audio (impl->engine, in);

    if (! audio.isValid())
        return Result::failed ("Can't read " + in.getFullPathName().toStdString() + " as audio.");

    auto edit = te::Edit::createSingleTrackEdit (impl->engine);
    edit->getMasterVolumePlugin()->setVolumeDb (0.0f);
    auto tracks = te::getAudioTracks (*edit);

    if (tracks.isEmpty())
        return Result::failed ("The edit has no track.");

    const auto length = te::TimeDuration::fromSeconds (audio.getLength());
    auto clip = tracks.getFirst()->insertWaveClip (in.getFileNameWithoutExtension(), in, { { {}, length }, {} }, false);

    if (clip == nullptr)
        return Result::failed ("Couldn't put the file on a track.");

    out.deleteFile();
    juce::WavAudioFormat wav;
    te::Renderer::Parameters p (*edit);
    p.destFile = out;
    p.audioFormat = &wav;
    p.bitDepth = 32;
    p.sampleRateForAudio = audio.getSampleRate();
    p.time = { te::TimePosition(), length };
    p.tracksToDo = te::toBitSet (te::getAllTracks (*edit));
    p.canRenderInMono = audio.getNumChannels() == 1;
    p.mustRenderInMono = audio.getNumChannels() == 1;
    p.useMasterPlugins = true;

    const auto written = te::Renderer::renderToFile ("Render", p);

    if (! written.existsAsFile())
        return Result::failed ("The render wrote no file.");

    return {};
}

Result Host::readAudio (const std::filesystem::path& file, AudioData& into)
{
    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    const auto in = fileOf (file);
    std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (in));

    if (reader == nullptr)
        return Result::failed ("Can't read " + in.getFullPathName().toStdString() + " as audio.");

    const auto channels = static_cast<int> (reader->numChannels);
    const auto frames = static_cast<int> (reader->lengthInSamples);
    juce::AudioBuffer<float> buffer (channels, frames);
    reader->read (&buffer, 0, frames, 0, true, true);

    into.sampleRate = reader->sampleRate;
    into.channels = channels;
    into.samples.resize (static_cast<size_t> (channels) * static_cast<size_t> (frames));

    for (int f = 0; f < frames; ++f)
        for (int c = 0; c < channels; ++c)
            into.samples[static_cast<size_t> (f) * static_cast<size_t> (channels) + static_cast<size_t> (c)] = buffer.getSample (c, f);

    return {};
}

Result Host::writeWav (const std::filesystem::path& file, const AudioData& audio)
{
    const auto out = fileOf (file);
    out.deleteFile();
    auto stream = out.createOutputStream();

    if (stream == nullptr)
        return Result::failed ("Can't write " + out.getFullPathName().toStdString() + ".");

    juce::WavAudioFormat wav;
    std::unique_ptr<juce::AudioFormatWriter> writer (wav.createWriterFor (stream.get(), audio.sampleRate, static_cast<unsigned int> (audio.channels), 32, {}, 0));

    if (writer == nullptr)
        return Result::failed ("Can't write a WAV with these settings.");

    stream.release();   // the writer owns it now
    const auto frames = static_cast<int> (audio.frames());
    juce::AudioBuffer<float> buffer (audio.channels, frames);

    for (int f = 0; f < frames; ++f)
        for (int c = 0; c < audio.channels; ++c)
            buffer.setSample (c, f, audio.samples[static_cast<size_t> (f) * static_cast<size_t> (audio.channels) + static_cast<size_t> (c)]);

    if (! writer->writeFromAudioSampleBuffer (buffer, 0, frames))
        return Result::failed ("Writing the WAV failed.");

    return {};
}

} // namespace gk
