#include "host.h"
#include "analysis.h"
#include "effect_plugin.h"
#include "exact_timers.h"
#include "loudness.h"
#include "plugin_library.h"
#include "plugin_values.h"

#include "project_commands.h"
#include "stretch.h"
#include "window_picture.h"

#include <nlohmann/json.hpp>
#include <tracktion_engine/tracktion_engine.h>
#include <tracktion_graph/tracktion_graph.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <fstream>
#include <functional>
#include <iostream>
#include <map>
#include <mutex>
#include <optional>
#include <set>
#include <thread>
#include <utility>

#if JUCE_LINUX || JUCE_BSD
 #include <dlfcn.h>
#endif

namespace te = tracktion;

#if JUCE_MAC
// In juce_MessageManager_mac.mm. JUCE calls it from the main() it gives a standalone app, and nowhere else.
namespace juce { void initialiseNSApplication(); }
#endif

namespace gk
{

namespace
{
    // JUCE prepares Xlib only for a program that is a JUCEApplication. The engine has its own main, so it does it itself,
    // once, before anything talks to the X server:
    //  - XInitThreads, because plugins bring threads of their own that talk to it too
    //  - an error handler, because Xlib's own ends the program on any error. Errors that mean nothing are common: a
    //    window that closed a moment ago, or a property no window manager is there to know.
    // Xlib is looked up the way JUCE does it, at run time: the engine also starts where there is none.
    struct PreparedXlib
    {
        PreparedXlib()
        {
           #if JUCE_LINUX || JUCE_BSD
            static const bool once = []
            {
                if (void* xlib = dlopen ("libX11.so.6", RTLD_NOW | RTLD_GLOBAL))
                {
                    using Handler = int (*) (void*, void*);

                    if (auto* initThreads = reinterpret_cast<int (*)()> (dlsym (xlib, "XInitThreads")))
                        initThreads();

                    if (auto* setHandler = reinterpret_cast<Handler (*) (Handler)> (dlsym (xlib, "XSetErrorHandler")))
                        setHandler ([] (void*, void*) { return 0; });
                }

                return true;
            }();

            juce::ignoreUnused (once);
           #endif
        }
    };

    // A window of the engine's own that holds a plugin's editor: the only kind of window the engine ever opens.
    struct EditorHolder : te::Plugin::EditorComponent
    {
        explicit EditorHolder (te::ExternalPlugin& plugin)
        {
            if (auto* instance = plugin.getAudioPluginInstance())
            {
                editor.reset (instance->createEditorIfNeeded());

                if (editor == nullptr)
                    editor = std::make_unique<juce::GenericAudioProcessorEditor> (*instance);

                addAndMakeVisible (*editor);
                setSize (juce::jmax (8, editor->getWidth()), juce::jmax (8, editor->getHeight()));
            }
        }

        bool allowWindowResizing() override { return false; }
        juce::ComponentBoundsConstrainer* getBoundsConstrainer() override { return editor != nullptr ? editor->getConstrainer() : nullptr; }

        void resized() override
        {
            if (editor != nullptr)
                editor->setBounds (getLocalBounds());
        }

        void childBoundsChanged (juce::Component* child) override
        {
            if (child == editor.get() && editor != nullptr)
                setSize (juce::jmax (8, editor->getWidth()), juce::jmax (8, editor->getHeight()));
        }

        std::unique_ptr<juce::AudioProcessorEditor> editor;
    };

    struct EditorWindow : juce::DocumentWindow
    {
        explicit EditorWindow (te::ExternalPlugin& p)
            : juce::DocumentWindow (p.getName(), juce::Colours::black, juce::DocumentWindow::closeButton, true), plugin (p)
        {
            holder = std::make_unique<EditorHolder> (p);
            setContentNonOwned (holder.get(), true);
            setResizable (false, false);
            // Started by a test where somebody is working at the computer (GK_WINDOWS_AWAY=1): the window is
            // there, and its picture can be taken, but behind every other window and never in front. Not beyond
            // the edge of the screen, as the app's own window is then: the system does not have a window drawn
            // that no screen shows, and the picture would be of what it showed when it opened. It is put behind
            // everything before it is shown, so that it is never seen in front.
            if (juce::SystemStats::getEnvironmentVariable ("GK_WINDOWS_AWAY", {}) == "1")
            {
                setTopLeftPosition (plugin.windowState->choosePositionForPluginWindow());
                putWindowBehindAll (getWindowHandle());
                setVisible (true);
                putWindowBehindAll (getWindowHandle());
                return;
            }

            setTopLeftPosition (plugin.windowState->choosePositionForPluginWindow());
            setVisible (true);
            toFront (false);
        }

        ~EditorWindow() override
        {
            clearContentComponent();
            holder.reset();
        }

        void closeButtonPressed() override { plugin.windowState->closeWindowExplicitly(); }
        float getDesktopScaleFactor() const override { return 1.0f; }

        // Where the user put it is where it opens the next time: Tracktion asks for this, and nothing else tells it
        void moved() override
        {
            juce::DocumentWindow::moved();
            plugin.windowState->lastWindowBounds = getBounds();
        }

        te::ExternalPlugin& plugin;
        std::unique_ptr<EditorHolder> holder;
    };

    // The engine asks its "UI" to run long jobs and show their progress. There is no UI here: the job just runs.
    // The one thing it does show is a plugin's own window.
    struct NoUi : te::UIBehaviour
    {
        void runTaskWithProgressBar (te::ThreadPoolJobWithProgress& job) override
        {
            while (job.runJob() == juce::ThreadPoolJob::jobNeedsRunningAgain) {}
        }

        std::unique_ptr<juce::Component> createPluginWindow (te::PluginWindowState& state) override
        {
            if (auto* window = dynamic_cast<te::Plugin::WindowState*> (&state))
                if (auto* external = dynamic_cast<te::ExternalPlugin*> (&window->plugin))
                    if (external->getAudioPluginInstance() != nullptr)
                        return std::make_unique<EditorWindow> (*external);

            return {};
        }
    };

    // Settings are not kept between runs yet: where the engine keeps them is M3's decision. Until then every run
    // starts the same, on the user's machine and in CI.
    struct NoSettings : te::PropertyStorage
    {
        using te::PropertyStorage::PropertyStorage;

        void removeProperty (te::SettingID) override {}
        juce::var getProperty (te::SettingID, const juce::var& fallback) override { return fallback; }
        void setProperty (te::SettingID, const juce::var&) override {}
        std::unique_ptr<juce::XmlElement> getXmlProperty (te::SettingID) override { return {}; }
        void setXmlProperty (te::SettingID, const juce::XmlElement&) override {}
        void removePropertyItem (te::SettingID, juce::StringRef) override {}
        juce::var getPropertyItem (te::SettingID, juce::StringRef, const juce::var& fallback) override { return fallback; }
        void setPropertyItem (te::SettingID, juce::StringRef, const juce::var&) override {}
        std::unique_ptr<juce::XmlElement> getXmlPropertyItem (te::SettingID, juce::StringRef) override { return {}; }
        void setXmlPropertyItem (te::SettingID, juce::StringRef, const juce::XmlElement&) override {}
    };

    PluginInfo infoOf (const juce::PluginDescription& d)
    {
        PluginInfo info;
        info.id = d.createIdentifierString().toStdString();
        info.name = d.name.toStdString();
        info.maker = d.manufacturerName.toStdString();
        info.format = d.pluginFormatName.toStdString();
        info.file = d.fileOrIdentifier.toStdString();
        return info;
    }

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

        // Tracktion's own limits are 16 plugins on a track and 4 on the master, and a plugin past them is left out
        // without a word. How many effects a track may have is the command layer's to say (16, the master too),
        // and the engine adds plugins of its own to each list: the ride, the meter, the marks round a third-party
        // plugin. So nothing is limited here.
        te::EditLimits getEditLimits() override
        {
            te::EditLimits limits;
            limits.maxNumTracks = 100000;
            limits.maxClipsInTrack = 1000000;
            limits.maxPluginsOnClip = 1024;
            limits.maxPluginsOnTrack = 1024;
            limits.maxNumMasterPlugins = 1024;
            return limits;
        }
    };

    juce::File fileOf (const std::filesystem::path& path)
    {
        const auto utf8 = std::filesystem::absolute (path).u8string();
        return juce::File (juce::String::fromUTF8 (reinterpret_cast<const char*> (utf8.data()), static_cast<int> (utf8.size())));
    }

    std::filesystem::path fsPathOf (const juce::String& path)
    {
        const auto utf8 = path.toStdString();
        return std::filesystem::path (std::u8string (utf8.begin(), utf8.end()));
    }

    // What a plugin's settings are told apart by
    juce::String hashOf (const juce::MemoryBlock& data)
    {
        // FNV-1a, 64 bits, with the size: enough to tell one plugin's settings from its others
        std::uint64_t hash = 14695981039346656037ull ^ static_cast<std::uint64_t> (data.getSize());
        const auto* bytes = static_cast<const unsigned char*> (data.getData());

        for (std::size_t i = 0; i < data.getSize(); ++i)
            hash = (hash ^ bytes[i]) * 1099511628211ull;

        return juce::String::toHexString (static_cast<juce::int64> (hash)).paddedLeft ('0', 16);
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
                lastPeak.store (block.getMagnitude (0, blockSize));
                blocks.fetch_add (1);

                // The biggest step from one sample to the next, on the left side
                auto biggest = 0.0f;

                for (int i = 0; i < blockSize; ++i)
                {
                    const auto sample = block.getSample (0, i);
                    biggest = std::max (biggest, std::abs (sample - lastSample));
                    lastSample = sample;
                }

                // Whoever asks takes it away: a bigger one is put in, a smaller one is left
                for (auto seen = biggestStep.load(); biggest > seen && ! biggestStep.compare_exchange_weak (seen, biggest);) {}

                // The last few seconds, for a test to look at
                {
                    const juce::SpinLock::ScopedLockType lock (keptLock);

                    for (int i = 0; i < blockSize; ++i)
                    {
                        kept[keptAt] = block.getSample (0, i);
                        keptAt = (keptAt + 1) % kept.size();
                    }

                    keptEver += blockSize;
                }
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
    std::atomic<float> lastPeak { 0.0f };   // of the block that was played last: what a sound card would have been given
    std::atomic<std::uint64_t> blocks { 0 };   // how many blocks were played
    std::atomic<float> biggestStep { 0.0f };   // between two samples that followed each other, since it was last asked for
    float lastSample = 0.0f;
    juce::SpinLock keptLock;
    std::vector<float> kept = std::vector<float> (static_cast<size_t> (sampleRate) * 4);   // the left side of what was played last
    size_t keptAt = 0;
    long long keptEver = 0;
    std::thread thread;
};

// Asks for something to be posted to the message loop, from a thread of its own.
//
// A long piece of work on the message thread is done in slices, each posting the next. Posted straight from the
// slice, the next one is already waiting when the slice returns, and the loop never finds its queue empty: on Linux
// JUCE then stays inside one call until the whole work is done, and on Windows posted messages come before painting
// and input, so a plugin's window would stand still. Posted from here, the next slice arrives a moment after the
// last one returned, and whatever else is waiting gets its turn in between.
class PostFromOutside
{
public:
    explicit PostFromOutside (std::function<void()> whatToPost) : post (std::move (whatToPost)), thread ([this] { run(); }) {}

    ~PostFromOutside()
    {
        {
            const std::lock_guard<std::mutex> lock (mutex);
            over = true;
        }

        wake.notify_one();
        thread.join();
    }

    void ask()
    {
        {
            const std::lock_guard<std::mutex> lock (mutex);
            asked = true;
        }

        wake.notify_one();
    }

private:
    void run()
    {
        std::unique_lock<std::mutex> lock (mutex);

        for (;;)
        {
            wake.wait (lock, [this] { return asked || over; });

            if (over)
                return;

            asked = false;
            lock.unlock();
            post();
            lock.lock();
        }
    }

    std::function<void()> post;
    std::mutex mutex;
    std::condition_variable wake;
    bool asked = false, over = false;
    std::thread thread;   // last: it uses the others
};

// What the scanner wrote of one plugin. false if it is not one. (Further down, with the scanner.)
static bool readScanned (const juce::XmlElement& entry, juce::PluginDescription& description, nlohmann::json& parameters, juce::String& problem);

// A setting that can be turned without steps and yet reads the same at every place: the plugin may only show what
// it reads once sound has run through it.
static bool readsTheSameSomewhere (const std::vector<nlohmann::json>& plugins)
{
    for (const auto& parameters : plugins)
        for (const auto& parameter : parameters)
        {
            if (parameter.value ("kind", std::string()) != "number" || ! parameter.contains ("texts") || parameter["texts"].size() < 2)
                continue;

            bool same = true;

            for (const auto& text : parameter["texts"])
                same = same && text.value ("text", std::string()) == parameter["texts"][0].value ("text", std::string());

            if (same)
                return true;
        }

    return false;
}

// A plugin file once more, with silence running through each plugin while its settings are read. Only a try:
// whatever goes wrong here, what the first look read stands, and the file is not blamed. `ids` are the plugins the
// first look found, in its order; `parameters` are theirs, and are replaced when the second look read the same
// plugins. false if the scan was cancelled meanwhile.
static bool lookWithSound (const juce::File& scanner, const juce::String& file, double timeoutSeconds, const std::atomic<bool>* cancel,
                           const juce::StringArray& ids, std::vector<nlohmann::json>& parameters)
{
    const auto result = juce::File::createTempFile (".gkscan");
    juce::ChildProcess child;

    if (! child.start (juce::StringArray { scanner.getFullPathName(), "--scan-plugin", file, result.getFullPathName(), "--with-sound" }, 0))
        return true;

    const auto started = juce::Time::getMillisecondCounterHiRes();

    while (! child.waitForProcessToFinish (50))
    {
        const auto tooLong = juce::Time::getMillisecondCounterHiRes() - started > timeoutSeconds * 1000.0;

        if (! tooLong && ! (cancel != nullptr && cancel->load()))
            continue;

        child.kill();
        child.waitForProcessToFinish (2000);
        result.deleteFile();
        return tooLong;
    }

    const auto exitCode = child.getExitCode();
    const auto xml = juce::parseXML (result);
    result.deleteFile();

    if (exitCode != 0 || xml == nullptr)
        return true;

    std::vector<nlohmann::json> read;

    for (auto* entry : xml->getChildIterator())
    {
        juce::PluginDescription description;
        nlohmann::json one;
        juce::String problem;

        if (! readScanned (*entry, description, one, problem))
            continue;

        // The same plugins in the same order, each loaded: anything else and the first look stands
        if (problem.isNotEmpty() || static_cast<int> (read.size()) >= ids.size() || description.createIdentifierString() != ids[static_cast<int> (read.size())])
            return true;

        read.push_back (std::move (one));
    }

    if (read.size() == parameters.size())
        parameters = std::move (read);

    return true;
}

struct Host::Impl : private juce::Timer
{
    explicit Impl (Device d)
        : device (d),
          engine (std::make_unique<NoSettings> ("Groovekeeper"), std::make_unique<NoUi>(), std::make_unique<Behaviour> (d))
    {
        engine.getPluginManager().createBuiltInType<EffectPlugin>();
        engine.getPluginManager().createBuiltInType<RidePlugin>();
        engine.getPluginManager().createBuiltInType<MarkPlugin>();
        engine.getPluginManager().createBuiltInType<TapPlugin>();

        if (device == Device::clock)
            clock = std::make_unique<Clock> (engine);
        else if (device == Device::system)
            engine.getDeviceManager().initialise (0, 2);

        if (device != Device::none)
            startTimerHz (20);
    }

    ~Impl() override
    {
        nextSlice.reset();   // its thread first: it posts to this
        stopTimer();
        stretching.reset();
        scanning.reset();

        // Whoever started a render may be gone already: it is ended without telling anyone
        if (rendering != nullptr)
        {
            rendering->changed = nullptr;
            endRender (RenderState::Stage::cancelled, {});
        }

        unload();
        clock.reset();
    }

    void unload()
    {
        if (edit == nullptr)
            return;

        shouldPlay = false;
        edit->getTransport().stop (false, true);

        if (plugin != nullptr)
            plugin->windowState->closeWindowExplicitly();

        plugin = nullptr;

        if (meter != nullptr)
            meter->measurer.removeClient (levels);

        meter = nullptr;
        live = {};
        edit.reset();
    }

    void timerCallback() override
    {
        if (edit == nullptr)
            return;

        // Four times a second: what was changed in a plugin's own window
        if (++stateTick % 5 == 0)
            lookAtPluginStates (false);

        auto& transport = edit->getTransport();

        // Tracktion Engine stops playback when it rebuilds its list of devices, which it also does by itself, a few
        // milliseconds after the first playback of a session (measured on v3.2.0). Whether something should be
        // playing is for the Host to say: if it should and isn't, it is started again from where it stood.
        if (shouldPlay && ! transport.isPlaying())
        {
            juce::Logger::writeToLog ("Playback had been stopped inside the engine. Started again.");
            transport.play (false);
        }

        // Tracktion goes on past the last clip. A project stops there.
        if (stopsAtEnd && shouldPlay && transport.getPosition() >= toPosition (edit->getLength()))
        {
            shouldPlay = false;
            transport.stop (false, false);
            transport.setPosition (toPosition (edit->getLength()));

            if (stoppedAtEnd)
                stoppedAtEnd();
        }

        const bool playing = transport.isPlaying();

        // No sound went by since the last meter (a computer too busy to keep up): there is no new level to give,
        // and what the meter would take now is silence in the middle of sound. The next one has it.
        const double meterAt = transport.getPosition().inSeconds();
        const bool nothingNew = playing && wasPlaying && meterAt == lastMeterAt;
        lastMeterAt = meterAt;

        if ((playing || wasPlaying) && ! nothingNew)   // one more after the stop, so the last level is not lost
        {
            Meter m;
            m.seconds = meterAt;

            // The meter is the last of the master's plugins, and Tracktion puts the master's own volume, pan and
            // mute after them all. What goes out is the measured level with those on top. (While the volume moves
            // to a new value, over 50 ms, this is ahead of the sound by a part of that.)
            float gain[2] = { 1.0f, 1.0f };

            if (auto master = edit->getMasterVolumePlugin())
                te::getGainsFromVolumeFaderPositionAndPan (master->getSliderPos(), master->getPan(), master->getPanLaw(), gain[0], gain[1]);

            for (int c = 0; c < 2; ++c)
                m.peakDb[c] = juce::jlimit (-100.0f, 100.0f, levels.getAndClearAudioLevel (c).dB + juce::Decibels::gainToDecibels (gain[c], -200.0f));

            // Each track of the project that is shown, in the project's order. The master is heard before its
            // own volume, as its meter is: that is put on top here too.
            if (live.project.is_object() && live.project.contains ("tracks"))
            {
                m.bands = static_cast<int> (bandCentres().size());

                for (const auto& track : live.project.at ("tracks"))
                {
                    const auto found = live.tracks.find (track.at ("id").get<std::string>());
                    auto* tap = found != live.tracks.end() ? found->second.tap : nullptr;
                    const auto after = track.at ("kind") == "master" ? juce::Decibels::gainToDecibels (std::max (gain[0], gain[1]), -200.0f) : 0.0f;
                    const auto from = m.trackBandsDb.size();

                    // A track that is muted (or silenced by another one's solo) gives nothing, whatever goes by
                    // inside it: what hears it stands before the mute
                    if (tap != nullptr && found->second.track != nullptr && found->second.track->isMuted (false))
                    {
                        tap->takePeak();
                        tap = nullptr;
                    }

                    if (tap == nullptr)
                    {
                        m.trackPeakDb.push_back (-100.0f);
                        m.trackBandsDb.insert (m.trackBandsDb.end(), static_cast<std::size_t> (m.bands), -120.0f);
                        continue;
                    }

                    m.trackPeakDb.push_back (juce::jlimit (-100.0f, 100.0f, juce::Decibels::gainToDecibels (tap->takePeak(), -200.0f) + after));
                    tap->bands (m.trackBandsDb);

                    // Of the mix alone: the master's tap hears it before the master's own volume and pan, which
                    // make neither side more or less like the other
                    if (track.at ("kind") == "master")
                        m.correlation = tap->takeCorrelation();

                    for (auto b = from; b < m.trackBandsDb.size(); ++b)
                        m.trackBandsDb[b] = juce::jlimit (-120.0f, 100.0f, m.trackBandsDb[b] + after);
                }
            }

            if (meterCallback)
                meterCallback (m);
        }

        wasPlaying = playing;
    }

    PreparedXlib preparedXlib;   // before JUCE
    juce::ScopedJuceInitialiser_GUI juceInit;
    ErrLogger logger;
    const Device device;
    te::Engine engine;
    // macOS lets the timers of a program that shows nothing run late, and puts it to sleep ("App Nap"). An audio
    // engine is never idle in that sense, so it says so. Does nothing on other systems.
    // This was added when a CI Mac gave 7 meters a second for 20. It did not change that count there (8 afterwards):
    // the cause of the late meters on those machines is still not known.
    ExactTimers exactTimers;
    std::unique_ptr<Clock> clock;
    std::filesystem::path audioSettings;   // where the choice of output is written down; empty: nowhere
    std::unique_ptr<te::Edit> edit;
    juce::ReferenceCountedObjectPtr<te::LevelMeterPlugin> meter;
    juce::ReferenceCountedObjectPtr<te::ExternalPlugin> plugin;
    te::LevelMeasurer::Client levels;
    std::function<void (const Meter&)> meterCallback;
    bool wasPlaying = false, shouldPlay = false;
    double lastMeterAt = -1.0;   // where playback stood at the last meter

    // How to render what `edit` holds: a loaded file at its own rate and width, a project at the project's rate in stereo
    double renderRate = 0;
    bool renderMono = false;
    bool stopsAtEnd = false;   // a project does, M2's loaded file plays on as it always did

    // The render that is running, if one is
    struct Rendering
    {
        std::unique_ptr<te::Edit> edit;   // the render's own build of the project. Declared first: it goes last
        juce::File destination, writingTo;
        std::unique_ptr<juce::WavAudioFormat> format;
        std::atomic<float> progress { 0.0f };
        std::unique_ptr<te::Renderer::RenderTask> task;
        std::function<void (const RenderState&)> changed;
        double lastTold = -1;
    };

    std::unique_ptr<Rendering> rendering;
    RenderState lastRender;
    std::shared_ptr<bool> alive = std::make_shared<bool> (true);
    /// Posts the next slice of a render. Made with the first render; goes before everything above it.
    std::unique_ptr<PostFromOutside> nextSlice;
    // How many slices are on their way to the message loop. A render that is ended leaves its next slice on its way,
    // and a render started before that one arrives takes it over instead of sending one of its own: two chains of
    // slices would leave the loop no room between them, which is what the slices are posted from outside for.
    int slicesOnTheirWay = 0;

    /// A stretched clip's file that is to be made, or is there already.
    struct StretchWork
    {
        juce::File file;
        bool there = false, failed = false;
        std::unique_ptr<juce::AudioFormatReader> reader;
        juce::int64 first = 0;   // the frame of the source the clip begins at
        StretchStream job;       // without its two functions
        // A reversed clip: its piece of the source is read from its end to its start. Without a stretch besides,
        // the samples are only turned round, and do not go through the stretcher.
        bool reversed = false, onlyReversed = false;
        // For work that is done beside everything else: where it counts the frames it has read and written, and
        // what tells it to give up
        std::atomic<std::uint64_t>* count = nullptr;
        const std::atomic<bool>* giveUp = nullptr;

        /// How many frames it reads and writes in all: the input twice, the output once.
        std::uint64_t frames() const   { return 2 * static_cast<std::uint64_t> (job.inFrames) + static_cast<std::uint64_t> (job.outFrames); }
    };

    // The song that is shown, as it was built: where each thing of the project is in Tracktion's edit, so that a
    // value can be changed there while it plays. The pointers are the edit's own and go with it.
    struct Live
    {
        // A third-party plugin of the song: one that was loaded, or the place of one that could not be
        struct Outside : juce::AudioProcessorListener
        {
            ~Outside() override { detach(); }

            // From here on it says when something of it was moved
            void watch (juce::AudioPluginInstance& instance)
            {
                watched = &instance;
                instance.addListener (this);
            }

            // Before its edit goes: the window is closed and nothing of the plugin is touched again
            void detach()
            {
                if (plugin != nullptr)
                {
                    plugin->windowState->closeWindowExplicitly();

                    if (watched != nullptr && plugin->getAudioPluginInstance() == watched)
                        watched->removeListener (this);
                }

                watched = nullptr;
                plugin = nullptr;
            }

            // These come on any thread
            void audioProcessorParameterChanged (juce::AudioProcessor*, int, float) override { touch(); }
            void audioProcessorChanged (juce::AudioProcessor*, const ChangeDetails&) override { touch(); }

            void touch()
            {
                const auto now = juce::Time::getMillisecondCounter();
                touchedLast = now;

                if (! touched.exchange (true))
                    touchedFirst = now;
            }

            te::ExternalPlugin* plugin = nullptr;   // the edit's own. nullptr: it could not be loaded
            unsigned char* mark = nullptr;          // its two bytes among the marks, or nullptr. See Marks.
            juce::AudioPluginInstance* watched = nullptr;
            std::string name, why;                  // what it is called, and why it is not there
            std::string stateFile;                  // the state file of the project it holds. Empty: as it came
            juce::MemoryBlock asItCame;             // what it held when it was made
            juce::String held;                      // the hash of what it holds, as it last said
            std::atomic<bool> touched { false };
            std::atomic<juce::uint32> touchedFirst { 0 }, touchedLast { 0 };
            bool windowWasOpen = false;
        };

        std::map<std::string, std::unique_ptr<Outside>> outside;   // by the plugin's id. First here: it goes last

        struct Track
        {
            te::AudioTrack* track = nullptr;                    // nullptr for the master
            RidePlugin* ride = nullptr;                         // plays volume and pan when one of them has a lane
            TapPlugin* tap = nullptr;                           // hears what the track gives, for its meter
            std::map<std::string, EffectPlugin*> effects;       // by the plugin's id
            std::map<std::string, te::AuxSendPlugin*> sends;    // by the track a send goes to: the ones with a plain level
            std::map<std::string, RidePlugin*> sendRides;       // and the ones whose level has a lane
        };

        // A file the song plays, as it was when the song was built
        struct Played
        {
            juce::File file;
            juce::int64 size = 0;
            juce::Time changed;
        };

        bool shown = false;
        std::map<std::string, Track> tracks;
        std::vector<Played> files;
        std::vector<StretchWork> toStretch;   // the stretched files it waits for, until work on them starts
        std::set<juce::String> waiting;       // their names

        /// true if every file the song plays is still there as it was. One that is gone or was written to again
        /// means the song has to be built anew, whatever else changed.
        bool filesAsBuilt() const
        {
            for (const auto& one : files)
                if (! one.file.existsAsFile() || one.file.getSize() != one.size || one.file.getLastModificationTime() != one.changed)
                    return false;

            return true;
        }

        nlohmann::json project, structure;
        juce::File folder;
        std::vector<std::string> problems;
    };

    Live live;
    bool looping = false;
    double loopFrom = 0, loopTo = 0;

    // --- third-party plugins ---
    // Which third-party plugins the engine is inside at this moment, in a small file that is mapped into memory: a
    // plugin that crashes takes the engine with it, and what is written here is what is left to say which one it
    // was. The app reads the file when the engine has gone away by itself.
    //   8 bytes "GKMARKS1", 8 bytes of nothing, then 256 records of 32 bytes:
    //   byte 0: not 0 while the audio thread runs the plugin; byte 1: not 0 while the engine's own thread calls
    //   into it (making it, its settings, its window); from byte 2: the plugin's id in the project, ended by a 0.
    struct Marks
    {
        static constexpr int records = 256, header = 16, record = 32;

        bool open (const juce::File& file)
        {
            mapped.reset();
            byId.clear();
            juce::MemoryBlock empty (static_cast<size_t> (header + records * record), true);
            std::memcpy (empty.getData(), "GKMARKS1", 8);

            if (! (file.getParentDirectory().createDirectory().wasOk() && file.replaceWithData (empty.getData(), empty.getSize())))
                return false;

            mapped = std::make_unique<juce::MemoryMappedFile> (file, juce::MemoryMappedFile::readWrite);

            if (mapped->getData() == nullptr || mapped->getSize() < empty.getSize())
                mapped.reset();

            return mapped != nullptr;
        }

        // The two bytes of a plugin, which stay its own for as long as the engine runs. nullptr: there is no file,
        // or more plugins have come by than it has room for; such a one is not told of.
        unsigned char* of (const std::string& pluginId)
        {
            if (mapped == nullptr || pluginId.size() > static_cast<size_t> (record - 3))
                return nullptr;

            auto found = byId.find (pluginId);

            if (found == byId.end())
            {
                if (byId.size() >= static_cast<size_t> (records))
                    return nullptr;

                found = byId.emplace (pluginId, static_cast<int> (byId.size())).first;
                auto* at = static_cast<unsigned char*> (mapped->getData()) + header + found->second * record;
                std::memcpy (at + 2, pluginId.c_str(), pluginId.size() + 1);
            }

            return static_cast<unsigned char*> (mapped->getData()) + header + found->second * record;
        }

        std::unique_ptr<juce::MemoryMappedFile> mapped;
        std::map<std::string, int> byId;
    } marks;

    // While one of these lives, the marks say that the engine's own thread is inside the plugin
    struct Inside
    {
        explicit Inside (unsigned char* mark) : byte (mark != nullptr ? mark + 1 : nullptr)
        {
            if (byte != nullptr)
                before = std::atomic_ref<unsigned char> (*byte).exchange (1);
        }

        // Back to what it said before: one of these inside another leaves the outer one's mark standing
        ~Inside()
        {
            if (byte != nullptr)
                std::atomic_ref<unsigned char> (*byte).store (before);
        }

        Inside (const Inside&) = delete;
        Inside& operator= (const Inside&) = delete;

        unsigned char* byte;
        unsigned char before = 0;
    };

    // Plugins of the project, by their ids in it, that are not made: they stopped the engine the last time
    std::set<std::string> leftOut;

    PluginLibrary library;
    std::function<void (const std::string&, const std::string&, long long)> pluginStateChanged;
    int stateTick = 0;

    juce::AudioProcessorParameter* parameterOf (const std::string& pluginId, int parameter)
    {
        const auto found = live.outside.find (pluginId);
        auto* instance = found != live.outside.end() && found->second->plugin != nullptr ? found->second->plugin->getAudioPluginInstance() : nullptr;
        return instance != nullptr && parameter >= 0 && parameter < instance->getParameters().size() ? instance->getParameters()[parameter] : nullptr;
    }

    // The engine's own list of plugins it can make, from the library
    void refreshKnown()
    {
        auto& known = engine.getPluginManager().knownPluginList;
        known.clear();
        kinds.clear();

        for (const auto& one : library.all())
            if (const auto xml = juce::parseXML (juce::String::fromUTF8 (one.description.c_str())))
                if (juce::PluginDescription description; description.loadFromXml (*xml))
                {
                    known.addType (description);

                    // What a VST3 plugin says of its kind: "Fx|Dynamics", "Instrument|Synth". The first says which of
                    // the two it is, and the plugin's description has that already; the rest is its own words.
                    auto words = juce::StringArray::fromTokens (description.category, "|", "");
                    words.trim();
                    words.removeEmptyStrings();
                    words.removeString ("Fx");
                    words.removeString ("Instrument");
                    kinds[one.id] = { description.isInstrument, words.joinIntoString (", ").toStdString() };
                }
    }

    // By plugin id: true for an instrument, and what else the plugin says of its kind
    std::map<std::string, std::pair<bool, std::string>> kinds;

    // The scanned plugin a project means: the one with that id, or, where the same plugin was found in another
    // place than on the computer the project comes from, the one of that name by that maker
    std::optional<juce::PluginDescription> knownPlugin (const nlohmann::json& which)
    {
        const auto types = engine.getPluginManager().knownPluginList.getTypes();
        const auto id = juce::String::fromUTF8 (which.at ("id").get<std::string>().c_str()), name = juce::String::fromUTF8 (which.at ("name").get<std::string>().c_str()),
                   maker = juce::String::fromUTF8 (which.at ("maker").get<std::string>().c_str());

        for (const auto& type : types)
            if (type.createIdentifierString() == id)
                return type;

        for (const auto& type : types)
            if (type.name == name && type.manufacturerName == maker)
                return type;

        return {};
    }

    // Gives a plugin the settings in a state file of the project, or with null the ones it came with
    static bool giveState (Live::Outside& one, const juce::File& folder, const nlohmann::json& state, std::string& problem)
    {
        auto* instance = one.plugin != nullptr ? one.plugin->getAudioPluginInstance() : nullptr;

        if (instance == nullptr)
            return false;

        const Inside inside (one.mark);
        juce::MemoryBlock data = one.asItCame;
        std::string name;

        if (! state.is_null())
        {
            name = state.at ("file").get<std::string>();
            const auto file = folder.getChildFile (juce::String::fromUTF8 (name.c_str()));
            data.reset();

            if (! file.existsAsFile() || file.getSize() != state.at ("bytes").get<juce::int64>() || ! file.loadFileAsData (data))
            {
                problem = "The settings of \"" + one.name + "\" are not in the project folder as the project says (" + name + ").";
                return false;
            }
        }

        instance->setStateInformation (data.getData(), static_cast<int> (data.getSize()));
        juce::MemoryBlock holds;
        instance->getStateInformation (holds);
        one.held = hashOf (holds);
        one.touched = false;
        one.stateFile = name;
        return true;
    }

    // Settings that were changed in a plugin's own window are written into the project folder and told about.
    // `all`: also of a plugin that a hand is still on.
    void lookAtPluginStates (bool all)
    {
        if (edit == nullptr || ! live.shown || live.outside.empty())
            return;

        struct Told
        {
            std::string id, file;
            long long bytes;
        };

        std::vector<Told> tell;
        const auto now = juce::Time::getMillisecondCounter();

        for (auto& [id, entry] : live.outside)
        {
            auto& one = *entry;
            auto* instance = one.plugin != nullptr ? one.plugin->getAudioPluginInstance() : nullptr;

            if (instance == nullptr)
                continue;

            const bool open = one.plugin->windowState->isWindowShowing();
            const bool closedNow = std::exchange (one.windowWasOpen, open) && ! open;

            // Only what a hand did in its window: a plugin that moves by itself while it plays is not followed
            if (! open && ! closedNow)
            {
                one.touched = false;
                continue;
            }

            if (! one.touched.load() && ! closedNow)
                continue;

            // While a hand is on it: when it has been still for 0.4 seconds, and after 1.5 seconds whatever happens
            if (! all && ! closedNow && now - one.touchedLast.load() < 400 && now - one.touchedFirst.load() < 1500)
                continue;

            // What was moved a moment ago may not have reached the plugin's own settings yet: a plugin takes a
            // change with its next block of sound. Such a one is looked at again.
            if (now - one.touchedLast.load() < 100)
                one.touchedFirst = now;
            else
                one.touched = false;

            juce::MemoryBlock holds;

            {
                const Inside inside (one.mark);
                instance->getStateInformation (holds);
            }

            const auto hash = hashOf (holds);

            if (hash == one.held)
                continue;

            const auto name = "plugin-state/" + id + "-" + hash.toStdString() + ".bin";
            const auto file = live.folder.getChildFile (juce::String (name));
            const auto there = file.existsAsFile() && file.getSize() == static_cast<juce::int64> (holds.getSize());

            if (! there && ! (file.getParentDirectory().createDirectory().wasOk() && file.replaceWithData (holds.getData(), holds.getSize())))
            {
                const auto problem = "What was changed in the window of \"" + one.name + "\" could not be written to the project folder. It is not saved.";

                if (std::find (live.problems.begin(), live.problems.end(), problem) == live.problems.end())
                    live.problems.push_back (problem);

                continue;
            }

            one.held = hash;
            one.stateFile = name;
            tell.push_back ({ id, name, static_cast<long long> (holds.getSize()) });
        }

        if (pluginStateChanged)
            for (const auto& one : tell)
                pluginStateChanged (one.id, one.file, one.bytes);
    }

    /// A scan for plugins, beside everything else.
    struct Scanning : private juce::Timer
    {
        // What came of one plugin file
        struct Outcome
        {
            juce::String file;
            std::string stamp;
            bool skipped = false;
            juce::String problem;   // not empty: the file goes on the blocklist
            std::vector<juce::PluginDescription> found;
            std::vector<nlohmann::json> parameters;   // of each of them
        };

        Scanning (ScanRequest asked, PluginLibrary known, std::function<void (const ScanState&)> tell)
            : request (std::move (asked)), library (std::move (known)), report (std::move (tell))
        {
            thread = std::thread ([this]
            {
                run();
                over = true;
            });
            startTimerHz (10);
        }

        ~Scanning() override
        {
            stopTimer();
            cancel = true;
            thread.join();
        }

        void run()
        {
            // Finding the files opens none of them
            juce::VST3PluginFormat format;
            juce::StringArray files;

            if (request.places.empty())
                files = format.searchPathsForPlugins (format.getDefaultLocationsToSearch(), true, false);

            for (const auto& place : request.places)
            {
                const auto where = fileOf (place);

                if (where.hasFileExtension ("vst3"))
                    files.add (where.getFullPathName());
                else
                    files.addArray (format.searchPathsForPlugins (juce::FileSearchPath (where.getFullPathName()), true, false));
            }

            files.removeDuplicates (false);
            total = files.size();

            for (const auto& file : files)
            {
                if (cancel.load())
                    return;

                Outcome one;
                one.file = file;
                one.stamp = PluginLibrary::stampOf (fsPathOf (file));

                if (! request.retry && library.isBlocked (file.toStdString(), one.stamp))
                    one.skipped = true;
                else if (! look (one))
                    return;

                {
                    const std::lock_guard<std::mutex> lock (mutex);
                    outcomes.push_back (std::move (one));
                }

                ++done;
            }
        }

        // Opens the file in a process of its own. false if the scan is to end here: it was cancelled while the file
        // was looked at, which the file is not blamed for, or no process could be started at all.
        bool look (Outcome& one)
        {
            const auto result = juce::File::createTempFile (".gkscan");
            juce::ChildProcess child;

            if (! child.start (juce::StringArray { fileOf (request.scanner).getFullPathName(), "--scan-plugin", one.file, result.getFullPathName() }, 0))
            {
                failure = "The scanner could not be started.";
                return false;
            }

            const auto started = juce::Time::getMillisecondCounterHiRes();

            while (! child.waitForProcessToFinish (50))
            {
                const auto tooLong = juce::Time::getMillisecondCounterHiRes() - started > request.timeoutSeconds * 1000.0;

                if (! tooLong && ! cancel.load())
                    continue;

                child.kill();
                child.waitForProcessToFinish (2000);
                result.deleteFile();

                if (! tooLong)
                    return false;

                one.problem = "It did not answer within " + juce::String (request.timeoutSeconds, 0) + " seconds. Its scan was stopped.";
                return true;
            }

            const auto exitCode = child.getExitCode();
            const auto xml = juce::parseXML (result);
            result.deleteFile();

            if (exitCode != 0 || xml == nullptr)
            {
                one.problem = "Its scan stopped without a result (exit code " + juce::String (static_cast<int> (exitCode)) + ").";
                return true;
            }

            for (auto* entry : xml->getChildIterator())
            {
                juce::PluginDescription description;
                nlohmann::json parameters;
                juce::String problem;

                if (! readScanned (*entry, description, parameters, problem))
                    continue;

                if (problem.isNotEmpty())
                {
                    one.problem = "It was found, but did not load: " + problem;
                    return true;
                }

                one.found.push_back (description);
                one.parameters.push_back (std::move (parameters));
            }

            if (one.found.empty())
                one.problem = "No plugin was found in it.";
            else if (readsTheSameSomewhere (one.parameters))
            {
                juce::StringArray ids;

                for (const auto& description : one.found)
                    ids.add (description.createIdentifierString());

                return lookWithSound (fileOf (request.scanner), one.file, request.timeoutSeconds, &cancel, ids, one.parameters);
            }

            return true;
        }

        void timerCallback() override
        {
            const bool isOver = over.load();   // asked first: what is taken below is then all there will be
            std::vector<Outcome> ready;

            {
                const std::lock_guard<std::mutex> lock (mutex);
                ready.swap (outcomes);
            }

            if (! ready.empty() && took)
                took (ready, state);

            const auto all = total.load();
            state.progress = all > 0 ? std::min (1.0, static_cast<double> (done.load()) / static_cast<double> (all)) : 0.0;

            if (! isOver)
            {
                report (state);
                return;
            }

            stopTimer();
            thread.join();
            thread = std::thread ([] {});   // so that the destructor has one to join
            state.stage = ! failure.empty() ? ScanState::Stage::failed : cancel.load() ? ScanState::Stage::cancelled : ScanState::Stage::done;
            state.error = failure;

            if (state.stage == ScanState::Stage::done)
                state.progress = 1.0;

            const auto end = std::move (ended);   // it may be the end of this

            if (end)
                end (state, report);
        }

        const ScanRequest request;
        const PluginLibrary library;   // as it was when the scan began: the thread asks it what is blocked
        std::function<void (const ScanState&)> report;
        std::function<void (const std::vector<Outcome>&, ScanState&)> took;
        std::function<void (ScanState, std::function<void (const ScanState&)>)> ended;
        ScanState state;
        std::mutex mutex;
        std::vector<Outcome> outcomes;
        std::string failure;   // written by the thread before `over`
        std::atomic<int> total { 0 }, done { 0 };
        std::atomic<bool> cancel { false }, over { false };
        std::thread thread;
    };

    std::unique_ptr<Scanning> scanning;

    void renderSlice();
    void endRender (RenderState::Stage, std::string error);
    std::unique_ptr<te::Edit> build (const nlohmann::json& project, const std::filesystem::path& folder, std::vector<std::string>& problems, Live* into = nullptr,
                                     Stretches when = Stretches::now);
    void changeInPlace (const nlohmann::json& project);
    void applyLoop();
    juce::File playable (const juce::File& original, const juce::File& projectFolder, const std::string& assetId);
    /// Stretched audio being made beside everything else.
    struct Stretching : private juce::Timer
    {
        Stretching (std::vector<StretchWork> toMake, std::function<void (const StretchState&)> tell) : works (std::move (toMake)), report (std::move (tell))
        {
            for (auto& work : works)
            {
                total += work.frames();
                files.insert (work.file.getFileName());
                work.count = &done;
                work.giveUp = &cancel;
            }

            thread = std::thread ([this]
            {
                runStretches (works);
                over = true;
            });
            startTimerHz (10);
        }

        ~Stretching() override
        {
            stopTimer();
            cancel = true;
            thread.join();
        }

        StretchState state() const
        {
            StretchState s;
            s.files = static_cast<int> (works.size());
            s.progress = total > 0 ? std::min (1.0, static_cast<double> (done.load()) / static_cast<double> (total)) : 1.0;
            return s;
        }

        void timerCallback() override
        {
            if (! over.load())
            {
                report (state());
                return;
            }

            stopTimer();
            thread.join();
            thread = std::thread ([] {});   // so that the destructor has one to join
            auto s = state();
            const auto end = std::move (ended);   // it may be the end of this

            for (const auto& work : works)
                if (work.failed && ! cancel.load())
                {
                    ++s.failed;
                    gaveUp.insert (work.file.getFileName());
                }

            s.stage = cancel.load() ? StretchState::Stage::cancelled : s.failed > 0 ? StretchState::Stage::failed : StretchState::Stage::done;

            if (s.stage == StretchState::Stage::done)
                s.progress = 1.0;

            if (end)
                end (s, std::move (gaveUp), report);
        }

        std::vector<StretchWork> works;
        std::function<void (const StretchState&)> report;
        std::function<void (const StretchState&, std::set<juce::String>, std::function<void (const StretchState&)>)> ended;
        std::set<juce::String> files, gaveUp;
        std::atomic<std::uint64_t> done { 0 };
        std::uint64_t total = 0;
        std::atomic<bool> cancel { false }, over { false };
        std::thread thread;
    };

    std::optional<StretchWork> planStretch (const juce::File& source, const ClipTime& time, const nlohmann::json& clip, const juce::File& projectFolder);
    static bool makeStretch (StretchWork& work);
    static void runStretches (std::vector<StretchWork>& all);
    void makeStretches (std::vector<StretchWork>& all);
    juce::File stretched (const juce::File& source, const ClipTime& time, const nlohmann::json& clip, const juce::File& projectFolder, bool& waiting);
    std::set<juce::String> stretchedInUse;   // the stretched files the last build plays
    std::set<juce::String> stretchFailed;    // those of them that could not be made
    std::set<juce::String> stretchWaiting;   // those of them that are yet to be made, beside everything else
    std::set<juce::String> stretchGaveUp;    // files that work beside everything else could not make: not tried again
    std::unique_ptr<Stretching> stretching;

    std::function<void()> stoppedAtEnd;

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

namespace
{
    using json = nlohmann::json;

    // What is written down of the choice of output: only what is needed to open it again
    json audioChoiceOf (juce::AudioDeviceManager& manager)
    {
        const auto setup = manager.getAudioDeviceSetup();
        return { { "type", manager.getCurrentAudioDeviceType().toStdString() },
                 { "output", setup.outputDeviceName.toStdString() },
                 { "sampleRate", setup.sampleRate },
                 { "bufferSize", setup.bufferSize } };
    }

    // Opens what `choice` names in the manager. Empty and 0 stay as they are.
    juce::String openAudio (juce::AudioDeviceManager& manager, const Host::AudioChoice& choice)
    {
        const auto typeChanges = ! choice.type.empty() && manager.getCurrentAudioDeviceType() != juce::String (choice.type);

        if (typeChanges)
            manager.setCurrentAudioDeviceType (choice.type, true);

        auto setup = manager.getAudioDeviceSetup();

        if (! choice.output.empty())
            setup.outputDeviceName = choice.output;

        if (choice.sampleRate > 0)
            setup.sampleRate = choice.sampleRate;

        if (choice.bufferSize > 0)
            setup.bufferSize = choice.bufferSize;

        // Nothing is recorded: no input is opened, which also keeps the microphone's light off
        setup.inputDeviceName = {};
        setup.useDefaultInputChannels = false;
        setup.inputChannels.clear();
        setup.useDefaultOutputChannels = true;

        return manager.setAudioDeviceSetup (setup, true);
    }
}

json Host::audioDevices() const
{
    json audio = { { "current", nullptr }, { "types", json::array() }, { "fixed", impl->device != Device::system } };

    if (impl->device != Device::system)
    {
        audio["problem"] = impl->device == Device::clock ? "This engine plays on a clock, not on a sound card. There is nothing to choose."
                                                         : "This engine was started without an output.";
        return audio;
    }

    auto& manager = impl->engine.getDeviceManager().deviceManager;

    for (auto* type : manager.getAvailableDeviceTypes())
    {
        type->scanForDevices();
        json outputs = json::array();

        for (const auto& name : type->getDeviceNames (false))
            outputs.push_back (name.toStdString());

        audio["types"].push_back ({ { "name", type->getTypeName().toStdString() }, { "outputs", std::move (outputs) } });
    }

    if (auto* current = manager.getCurrentAudioDevice())
    {
        json rates = json::array(), buffers = json::array();

        for (const auto rate : current->getAvailableSampleRates())
            rates.push_back (rate);

        for (const auto size : current->getAvailableBufferSizes())
            buffers.push_back (size);

        audio["current"] = { { "type", manager.getCurrentAudioDeviceType().toStdString() },
                             { "output", current->getName().toStdString() },
                             { "sampleRate", current->getCurrentSampleRate() },
                             { "bufferSize", current->getCurrentBufferSizeSamples() },
                             { "sampleRates", std::move (rates) },
                             { "bufferSizes", std::move (buffers) } };
    }
    else
    {
        std::string name;
        audio["problem"] = device (name).error;
    }

    return audio;
}

Result Host::chooseAudioDevice (const AudioChoice& choice, std::string& unknown)
{
    unknown.clear();

    if (impl->device != Device::system)
        return Result::failed ("This engine plays on a clock, not on a sound card. There is nothing to choose.");

    auto& manager = impl->engine.getDeviceManager().deviceManager;
    const auto typeName = choice.type.empty() ? manager.getCurrentAudioDeviceType() : juce::String (choice.type);
    juce::AudioIODeviceType* type = nullptr;

    for (auto* one : manager.getAvailableDeviceTypes())
        if (one->getTypeName() == typeName)
            type = one;

    if (type == nullptr)
    {
        unknown = "type";
        return Result::failed ("This computer has no kind of sound output called " + choice.type + ".");
    }

    type->scanForDevices();

    if (! choice.output.empty() && ! type->getDeviceNames (false).contains (juce::String (choice.output)))
    {
        unknown = "output";
        return Result::failed (typeName.toStdString() + " has no output called " + choice.output + ".");
    }

    AudioChoice before;
    before.type = manager.getCurrentAudioDeviceType().toStdString();
    const auto setupBefore = manager.getAudioDeviceSetup();
    before.output = setupBefore.outputDeviceName.toStdString();
    before.sampleRate = setupBefore.sampleRate;
    before.bufferSize = setupBefore.bufferSize;
    const auto wasOpen = manager.getCurrentAudioDevice() != nullptr;

    auto asked = choice;

    // Another kind of output without a name: that kind's own default, not the name the old kind had
    if (asked.output.empty() && juce::String (before.type) != typeName)
    {
        const auto names = type->getDeviceNames (false);
        const auto preferred = type->getDefaultDeviceIndex (false);

        if (names.isEmpty())
            return Result::failed (typeName.toStdString() + " has no outputs on this computer.");

        asked.output = names[juce::jlimit (0, names.size() - 1, preferred)].toStdString();
    }

    const auto error = openAudio (manager, asked);

    if (error.isNotEmpty() || manager.getCurrentAudioDevice() == nullptr)
    {
        if (wasOpen)
            openAudio (manager, before);

        return Result::failed ("The output did not open" + (error.isNotEmpty() ? ": " + error.toStdString() : std::string (".")));
    }

    if (! impl->audioSettings.empty())
    {
        std::error_code problem;
        std::filesystem::create_directories (impl->audioSettings.parent_path(), problem);
        std::ofstream out (impl->audioSettings, std::ios::binary | std::ios::trunc);
        out << audioChoiceOf (manager).dump (2) << "\n";

        if (! out.good())
            return Result::failed ("The output is open, but the choice could not be written down, so it is forgotten when the engine ends.");
    }

    return {};
}

Result Host::useAudioSettings (const std::filesystem::path& file)
{
    impl->audioSettings = file;

    if (impl->device != Device::system)
        return {};

    std::ifstream in (file, std::ios::binary);

    if (! in.good())
        return {};

    // A file that says nothing of use is no reason not to start: the default output stays
    const auto kept = json::parse (in, nullptr, false);

    if (! kept.is_object())
        return Result::failed ("The file with the choice of sound output could not be read. The system's default output is used.");

    AudioChoice choice;
    choice.type = kept.value ("type", std::string());
    choice.output = kept.value ("output", std::string());
    choice.sampleRate = kept.value ("sampleRate", 0.0);
    choice.bufferSize = kept.value ("bufferSize", 0);

    // Written down is not chosen again: the file is left as it is if the output is not there today
    const auto file_ = std::exchange (impl->audioSettings, std::filesystem::path());
    std::string unknown;
    const auto opened = chooseAudioDevice (choice, unknown);
    impl->audioSettings = file_;
    return opened;
}

Result Host::playTestTone()
{
    if (impl->device != Device::system)
        return Result::failed ("This engine plays on a clock, not on a sound card. There is nothing to hear.");

    auto& manager = impl->engine.getDeviceManager().deviceManager;

    if (manager.getCurrentAudioDevice() == nullptr)
        return Result::failed ("No sound output is open.");

    manager.playTestSound();
    return {};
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
    impl->renderRate = audio.getSampleRate();
    impl->renderMono = audio.getNumChannels() == 1;
    impl->stopsAtEnd = false;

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

Result Host::seek (double seconds)
{
    if (impl->edit == nullptr)
        return Result::failed ("Nothing is loaded.");

    if (! (seconds >= 0.0))
        return Result::failed ("A place is 0 seconds or later.");

    impl->edit->getTransport().setPosition (te::TimePosition::fromSeconds (std::min (seconds, impl->edit->getLength().inSeconds())));
    return {};
}

void Host::onStoppedAtEnd (std::function<void()> callback)
{
    impl->stoppedAtEnd = std::move (callback);
}

Transport Host::transport() const
{
    Transport t;

    if (impl->edit != nullptr)
    {
        t.seconds = impl->edit->getTransport().getPosition().inSeconds();
        t.length = impl->edit->getLength().inSeconds();
        t.playing = impl->shouldPlay;
        t.looping = impl->edit->getTransport().looping;

        if (t.looping)
        {
            const auto range = impl->edit->getTransport().getLoopRange();
            t.loopFrom = range.getStart().inSeconds();
            t.loopTo = range.getEnd().inSeconds();
        }
    }

    return t;
}

double Host::playedPeak() const
{
    return impl->clock != nullptr ? impl->clock->lastPeak.load() : 0.0;
}

std::vector<float> Host::playedLately (double seconds)
{
    std::vector<float> out;

    if (impl->clock == nullptr)
        return out;

    auto& clock = *impl->clock;
    const juce::SpinLock::ScopedLockType lock (clock.keptLock);
    const auto wanted = static_cast<size_t> (std::max (0.0, seconds) * Clock::sampleRate);
    const auto have = std::min ({ wanted, clock.kept.size(), static_cast<size_t> (clock.keptEver) });
    out.reserve (have);

    for (size_t i = 0; i < have; ++i)
        out.push_back (clock.kept[(clock.keptAt + clock.kept.size() - have + i) % clock.kept.size()]);

    return out;
}

double Host::playedStep()
{
    return impl->clock != nullptr ? impl->clock->biggestStep.exchange (0.0f) : 0.0;
}

Result Host::setLoop (double fromSeconds, double toSeconds)
{
    if (impl->edit == nullptr)
        return Result::failed ("Nothing is loaded.");

    if (! (fromSeconds >= 0.0 && toSeconds > fromSeconds))
        return Result::failed ("A loop ends after it starts.");

    impl->looping = true;
    impl->loopFrom = fromSeconds;
    impl->loopTo = toSeconds;
    impl->applyLoop();
    return {};
}

void Host::clearLoop()
{
    impl->looping = false;
    impl->applyLoop();
}

Result Host::renderLoaded (const std::filesystem::path& destination)
{
    if (impl->edit == nullptr)
        return Result::failed ("Nothing is loaded.");

    impl->shouldPlay = false;
    auto& edit = *impl->edit;
    edit.getTransport().stop (false, true);
    edit.getTransport().freePlaybackContext();
    const auto out = fileOf (destination);
    out.deleteFile();

    const double sampleRate = impl->renderRate > 0 ? impl->renderRate : 48000.0;
    const int channels = impl->renderMono ? 1 : 2;

    juce::WavAudioFormat wav;
    te::Renderer::Parameters p (edit);
    p.destFile = out;
    p.audioFormat = &wav;
    p.bitDepth = 32;
    p.sampleRateForAudio = sampleRate;
    p.time = { te::TimePosition(), edit.getLength() };
    p.tracksToDo = te::toBitSet (te::getAllTracks (edit));
    p.canRenderInMono = channels == 1;
    p.mustRenderInMono = channels == 1;
    p.usePlugins = true;
    p.useMasterPlugins = true;

    if (! te::Renderer::renderToFile ("Render", p).existsAsFile())
        return Result::failed ("The render wrote no file.");

    if (impl->device != Device::none)
        edit.getTransport().ensureContextAllocated();

    return {};
}

//==============================================================================
// A project

const std::vector<std::string>& Host::audioEndings()
{
    static const std::vector<std::string> endings { "wav", "wave", "aif", "aiff", "flac", "ogg", "mp3" };
    return endings;
}

Result Host::audioInfo (const std::filesystem::path& file, AudioInfo& into)
{
    const auto in = fileOf (file);
    const auto ending = in.getFileExtension().trimCharactersAtStart (".").toLowerCase().toStdString();
    const auto& endings = audioEndings();

    // By name first. The systems' own decoders would read more (M4A on macOS, WMA on Windows), and a project with
    // such a file would then be silent on another system.
    if (std::find (endings.begin(), endings.end(), ending) == endings.end())
        return Result::failed ("\"" + in.getFileName().toStdString() + "\" is not a kind of audio file the engine takes. It takes WAV, AIFF, FLAC, Ogg Vorbis and MP3.");

    te::AudioFile audio (impl->engine, in);

    if (! in.existsAsFile() || ! audio.isValid())
    {
       #if JUCE_LINUX || JUCE_BSD
        if (ending == "mp3")
            return Result::failed ("MP3 files can't be read on Linux yet. Convert \"" + in.getFileName().toStdString() + "\" to WAV or FLAC first.");
       #endif

        return Result::failed ("\"" + in.getFileName().toStdString() + "\" can't be read as audio. The file may be damaged, or not what its name says.");
    }

    into.sampleRate = audio.getSampleRate();
    into.channels = audio.getNumChannels();
    into.lengthSeconds = audio.getLength();
    return {};
}

// The file a clip of this asset plays. WAV and AIFF are played as they are: Tracktion maps them into memory and reads
// the very samples. FLAC, Ogg Vorbis and MP3 it reads through a buffer that a thread of its own fills, and a render
// that gets ahead of that thread is handed silence or worse (measured on v3.2.0: 8 of 25 renders of an Ogg file came
// out wrong). So those are decoded once, into the project's cache folder, and the decoded copy is played. The cache
// can be deleted: the copy is made again when it is missing or not whole.
// true if a WAV file is as long as its start says. One that broke off in the middle still says the length it was
// meant to have, and what reads it would wait for the rest.
static bool holdsAllItSays (const juce::File& file, const juce::AudioFormatReader& reader)
{
    return file.getSize() >= reader.lengthInSamples * static_cast<juce::int64> (reader.numChannels) * static_cast<juce::int64> (reader.bitsPerSample / 8);
}

juce::File Host::Impl::playable (const juce::File& original, const juce::File& projectFolder, const std::string& assetId)
{
    const auto ending = original.getFileExtension().toLowerCase();

    if (ending == ".wav" || ending == ".wave" || ending == ".aif" || ending == ".aiff")
        return original;

    auto& formats = engine.getAudioFileFormatManager().readFormatManager;
    std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (original));

    if (reader == nullptr || reader->lengthInSamples <= 0)
        return {};

    const auto decoded = projectFolder.getChildFile ("cache").getChildFile ("decoded").getChildFile (juce::String (assetId) + ".wav");

    if (decoded.existsAsFile())
    {
        std::unique_ptr<juce::AudioFormatReader> there (formats.createReaderFor (decoded));

        if (there != nullptr && there->lengthInSamples == reader->lengthInSamples && there->numChannels == reader->numChannels
            && there->sampleRate == reader->sampleRate && holdsAllItSays (decoded, *there))
            return decoded;
    }

    if (! decoded.getParentDirectory().createDirectory())
        return {};

    // Written beside its place and moved there when it is whole
    const auto writing = decoded.getSiblingFile (decoded.getFileName() + ".part");
    writing.deleteFile();
    {
        auto stream = writing.createOutputStream();

        if (stream == nullptr)
            return {};

        juce::WavAudioFormat wav;
        const int bits = reader->usesFloatingPointData ? 32 : juce::jlimit (16, 32, static_cast<int> (reader->bitsPerSample));
        std::unique_ptr<juce::AudioFormatWriter> writer (wav.createWriterFor (stream.get(), reader->sampleRate, reader->numChannels, bits, {}, 0));

        if (writer == nullptr)
            return {};

        stream.release();   // the writer owns it now

        if (! writer->writeFromAudioReader (*reader, 0, reader->lengthInSamples))
        {
            writer.reset();
            writing.deleteFile();
            return {};
        }
    }

    decoded.deleteFile();

    if (! writing.moveFileTo (decoded))
    {
        writing.deleteFile();
        return {};
    }

    return decoded;
}

// The file a stretched clip plays: the stretch of the clip's own piece of its asset, made once and kept in the
// project's cache folder under a name that says everything it was made from. Playing and rendering then read the same
// samples, and a clip that is cut or copied finds its file again. The cache can be deleted.
std::optional<Host::Impl::StretchWork> Host::Impl::planStretch (const juce::File& source, const ClipTime& time, const nlohmann::json& clip, const juce::File& projectFolder)
{
    auto& formats = engine.getAudioFileFormatManager().readFormatManager;
    std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (source));

    if (reader == nullptr || reader->lengthInSamples <= 0 || reader->numChannels == 0)
        return {};

    const auto rate = reader->sampleRate;
    const auto offset = clip.at ("offsetSeconds").get<double>();
    const auto first = std::min (static_cast<juce::int64> (std::llround (offset * rate)), reader->lengthInSamples - 1);
    const auto inFrames = std::min (static_cast<juce::int64> (std::llround (clip.at ("lengthSeconds").get<double>() * rate)), reader->lengthInSamples - first);
    const auto reversed = clip.value ("reversed", false);
    // Turned round and nothing else: every sample of the piece, once
    const auto outFrames = reversed && ! time.stretched() ? inFrames : static_cast<juce::int64> (std::llround (time.played() * rate));

    if (inFrames < 2 || outFrames < 2 || inFrames > 0x7fffffff || outFrames > 0x7fffffff)
        return {};

    StretchWork work;
    work.first = first;
    work.reversed = reversed;
    work.onlyReversed = reversed && ! time.stretched();
    auto& job = work.job;
    job.sampleRate = rate;
    job.channels = reader->numChannels;
    job.inFrames = static_cast<std::size_t> (inFrames);
    job.outFrames = static_cast<std::size_t> (outFrames);
    job.pitchSemitones = time.pitchSemitones();

    // The places where the speed changes, as frames of what goes in and of what comes out
    const auto corners = time.corners();

    for (std::size_t i = 1; i + 1 < corners.size(); ++i)
    {
        const auto in = std::llround ((corners[i].first - offset) * rate), out = std::llround ((corners[i].second - time.start()) * rate);
        const auto lastIn = job.keyFrames.empty() ? 0 : static_cast<juce::int64> (job.keyFrames.back().first);
        const auto lastOut = job.keyFrames.empty() ? 0 : static_cast<juce::int64> (job.keyFrames.back().second);

        if (in > lastIn && out > lastOut && in < inFrames && out < outFrames)
            job.keyFrames.emplace_back (static_cast<std::size_t> (in), static_cast<std::size_t> (out));
    }

    // Reversed, the stretcher is given the piece from its end to its start: the places where the speed changes are
    // then counted from the other end, and the last of them comes first
    if (reversed)
    {
        for (auto& [in, out] : job.keyFrames)
        {
            in = job.inFrames - in;
            out = job.outFrames - out;
        }

        std::reverse (job.keyFrames.begin(), job.keyFrames.end());
    }

    // Everything the result depends on, as text, and two sums over it as the file's name
    std::string made = stretcherName() + "|" + source.getFileName().toStdString() + "|" + std::to_string (source.getSize()) + "|" + std::to_string (rate) + "|"
                       + std::to_string (reader->numChannels) + "|" + std::to_string (first) + "+" + std::to_string (inFrames) + ">" + std::to_string (outFrames) + "|"
                       + std::to_string (std::llround (job.pitchSemitones * 1.0e6));

    for (const auto& [in, out] : job.keyFrames)
        made += "|" + std::to_string (in) + ">" + std::to_string (out);

    if (reversed)
        made += work.onlyReversed ? "|only reversed" : "|reversed";

    const auto sum = [&made] (std::uint64_t seed)
    {
        auto hash = seed;

        for (const unsigned char c : made)
            hash = (hash ^ c) * 1099511628211ull;   // FNV-1a

        return juce::String::toHexString (static_cast<juce::int64> (hash)).paddedLeft ('0', 16);
    };

    work.file = projectFolder.getChildFile ("cache").getChildFile ("stretched").getChildFile (sum (14695981039346656037ull) + sum (0x9e3779b97f4a7c15ull) + ".wav");
    stretchedInUse.insert (work.file.getFileName());

    if (work.file.existsAsFile())
    {
        std::unique_ptr<juce::AudioFormatReader> there (formats.createReaderFor (work.file));
        work.there = there != nullptr && there->lengthInSamples == outFrames && there->numChannels == reader->numChannels && there->sampleRate == rate
                     && holdsAllItSays (work.file, *there);
    }

    work.reader = std::move (reader);
    return work;
}

// Makes the file. Touches nothing of the engine but the work it is given, so several can run at the same time.
// The audio goes through in pieces: a long recording is never held whole.
bool Host::Impl::makeStretch (StretchWork& work)
{
    if (work.there)
        return true;

    if (work.reader == nullptr || ! work.file.getParentDirectory().createDirectory())
        return false;

    // Written beside its place and moved there when it is whole
    const auto writing = work.file.getSiblingFile (work.file.getFileName() + ".part");
    writing.deleteFile();
    bool whole = false;
    {
        auto stream = writing.createOutputStream();

        if (stream == nullptr)
            return false;

        juce::WavAudioFormat wav;
        std::unique_ptr<juce::AudioFormatWriter> writer (wav.createWriterFor (stream.get(), work.job.sampleRate, static_cast<unsigned int> (work.job.channels), 32, {}, 0));

        if (writer == nullptr)
            return false;

        stream.release();   // the writer owns it now
        const auto channels = static_cast<int> (work.job.channels);
        auto job = work.job;

        const auto goesOn = [&work] (std::size_t count)
        {
            if (work.giveUp != nullptr && work.giveUp->load())
                return false;

            if (work.count != nullptr)
                work.count->fetch_add (count);

            return true;
        };
        job.read = [&] (std::size_t from, std::size_t count, float* const* into)
        {
            if (! work.reversed)
                return goesOn (count) && work.reader->read (into, channels, work.first + static_cast<juce::int64> (from), static_cast<int> (count));

            // From the other end: the frames that lie as far before the piece's end, turned round
            if (from + count > job.inFrames)
                return false;

            const auto at = work.first + static_cast<juce::int64> (job.inFrames - from - count);

            if (! goesOn (count) || ! work.reader->read (into, channels, at, static_cast<int> (count)))
                return false;

            for (int channel = 0; channel < channels; ++channel)
                std::reverse (into[channel], into[channel] + count);

            return true;
        };
        job.write = [&] (const float* const* from, std::size_t count)
        {
            return goesOn (count) && writer->writeFromFloatArrays (from, channels, static_cast<int> (count));
        };

        try
        {
            if (work.onlyReversed)
            {
                // Nothing to stretch: the piece goes over as it is read, a stretch of it at a time
                const std::size_t piece = 1 << 15;
                std::vector<std::vector<float>> held (static_cast<std::size_t> (channels), std::vector<float> (piece));
                std::vector<float*> into;

                for (auto& one : held)
                    into.push_back (one.data());

                whole = true;

                for (std::size_t from = 0; whole && from < job.inFrames; from += piece)
                {
                    const auto count = std::min (piece, job.inFrames - from);
                    whole = job.read (from, count, into.data()) && job.write (into.data(), count);
                }
            }
            else
            {
                stretch (job);
                whole = true;
            }
        }
        catch (const std::exception&)
        {
        }
    }

    work.reader.reset();

    if (! whole)
    {
        writing.deleteFile();
        return false;
    }

    work.file.deleteFile();

    if (! writing.moveFileTo (work.file))
    {
        writing.deleteFile();
        return false;
    }

    work.there = true;
    return true;
}

// Every stretched file the project needs and does not have yet, made on several threads at once. A project that
// was just imported can hold many long clips, and each is stretched on its own.
void Host::Impl::makeStretches (std::vector<StretchWork>& all)
{
    runStretches (all);

    for (const auto& work : all)
        if (work.failed)
            stretchFailed.insert (work.file.getFileName());
}

// Touches nothing of the engine but the work it is given: it may run on a thread of its own.
void Host::Impl::runStretches (std::vector<StretchWork>& all)
{
    if (all.empty())
        return;

    // The folder is made here, once: two threads that both find it missing would both try, and one would fail
    for (auto& work : all)
        if (! work.file.getParentDirectory().createDirectory())
            work.reader.reset();

    // The longest first, so that the threads end at about the same time
    std::sort (all.begin(), all.end(), [] (const StretchWork& a, const StretchWork& b) { return a.job.inFrames > b.job.inFrames; });

    const auto threads = std::min<std::size_t> (all.size(), std::clamp<std::size_t> (std::thread::hardware_concurrency() / 2, 1, 8));
    std::atomic<std::size_t> next { 0 };
    const auto run = [&]
    {
        for (auto i = next.fetch_add (1); i < all.size(); i = next.fetch_add (1))
            if (! makeStretch (all[i]))
                all[i].failed = true;
    };

    std::vector<std::thread> others;

    for (std::size_t t = 1; t < threads; ++t)
        others.emplace_back (run);

    run();

    for (auto& other : others)
        other.join();
}

// The file a stretched clip plays. The build has made the ones that were missing before it asks, or has left them
// for later: `waiting` says so.
juce::File Host::Impl::stretched (const juce::File& source, const ClipTime& time, const nlohmann::json& clip, const juce::File& projectFolder, bool& waiting)
{
    waiting = false;
    auto work = planStretch (source, time, clip, projectFolder);

    if (! work || stretchFailed.count (work->file.getFileName()) > 0)
        return {};

    if (stretchWaiting.count (work->file.getFileName()) > 0)
    {
        waiting = true;
        return {};
    }

    return makeStretch (*work) ? work->file : juce::File();
}

// Puts a track's bundled effects into a list of Tracktion plugins, from `at` on, in their order
// An effect that listens to another track, and which one. Tied together once every track is there.
struct Listening
{
    te::Plugin::Ptr plugin;
    std::string toTrackId, onTrack;
};

// The lane of a track that automates what `which` picks, in seconds. An empty one if there is none.
static Lane laneOf (const nlohmann::json& track, const Timeline& timeline, const std::function<bool (const nlohmann::json& target)>& which)
{
    if (const auto lanes = track.find ("automation"); lanes != track.end() && lanes->is_array())
        for (const auto& lane : *lanes)
            if (which (lane.at ("target")))
                return Lane (lane.at ("points"), timeline);

    return {};
}

static Lane laneOf (const nlohmann::json& track, const Timeline& timeline, const char* kind)
{
    return laneOf (track, timeline, [kind] (const nlohmann::json& target) { return target.at ("kind") == kind; });
}

// What plays a track's volume and pan when one of them is automated. It is on every track, and leaves the sound
// alone where neither is: a lane can then be given to a track while it plays.
static juce::ReferenceCountedObjectPtr<RidePlugin> rideOf (te::Edit& edit, const nlohmann::json& track, const Timeline& timeline)
{
    auto volume = laneOf (track, timeline, "volume"), pan = laneOf (track, timeline, "pan");
    const auto active = ! volume.empty() || ! pan.empty();
    auto made = edit.getPluginCache().createNewPlugin (RidePlugin::xmlTypeName, {});
    juce::ReferenceCountedObjectPtr<RidePlugin> own (dynamic_cast<RidePlugin*> (made.get()));

    if (own != nullptr)
        own->ride (active, std::move (volume), track.at ("volumeDb").get<double>(), std::move (pan), track.at ("pan").get<double>());

    return own;
}

// The numbers of an effect that follow a lane, each with its lane. `problems` gets the lanes that can't be played.
static std::vector<std::pair<std::string, Lane>> lanesOfEffect (const nlohmann::json& track, const nlohmann::json& plugin, const nlohmann::json& table, const Timeline& timeline,
                                                                std::vector<std::string>* problems)
{
    std::vector<std::pair<std::string, Lane>> all;

    if (const auto lanes = track.find ("automation"); lanes != track.end() && lanes->is_array())
        for (const auto& lane : *lanes)
        {
            const auto& target = lane.at ("target");

            if (target.at ("kind") != "parameter" || target.at ("pluginId") != plugin.at ("id"))
                continue;

            const auto id = target.at ("parameterId").get<std::string>();
            bool can = false;

            for (const auto& row : table.at ("parameters"))
                can = can || (row.at ("id") == id && canBeAutomated (row));

            if (can)
                all.emplace_back (id, Lane (lane.at ("points"), timeline));
            else if (problems != nullptr)
                problems->push_back ("\"" + id + "\" of the effect \"" + plugin.at ("type").get<std::string>() + "\" on \"" + track.at ("name").get<std::string>() + "\" can't be automated. It keeps its plain value.");
        }

    return all;
}

// The tracks a solo somewhere silences. While any track is soloed, a track with clips sounds only if it is soloed
// itself or plays, directly or through other buses, into a bus that is. Buses and return tracks are left open: they
// carry only what still reaches them.
static std::set<std::string> silencedBySolo (const nlohmann::json& project)
{
    std::map<std::string, const nlohmann::json*> byId;
    bool anySolo = false;

    for (const auto& track : project.at ("tracks"))
        if (track.at ("kind") != "master")
        {
            byId[track.at ("id").get<std::string>()] = &track;
            anySolo = anySolo || track.at ("solo").get<bool>();
        }

    std::set<std::string> silenced;

    if (! anySolo)
        return silenced;

    for (const auto& [id, track] : byId)
    {
        if (track->at ("kind") != "audio")
            continue;

        const nlohmann::json* at = track;
        bool heard = false;

        for (std::size_t steps = 0; at != nullptr && steps <= byId.size() && ! heard; ++steps)
        {
            heard = at->at ("solo").get<bool>();
            const auto& output = at->at ("outputTrackId");
            const auto next = output.is_string() ? byId.find (output.get<std::string>()) : byId.end();
            at = next != byId.end() ? next->second : nullptr;
        }

        if (! heard)
            silenced.insert (id);
    }

    return silenced;
}

// Of a project, what its sound is built from, with everything left out that can be changed while it plays (levels,
// pans, mutes and solos, the values of effects, the points of lanes) and everything that is not heard at all (names,
// parts, sections, the brief). Two projects with the same structure differ only in what can be changed in place.
static nlohmann::json structureOf (const nlohmann::json& project)
{
    using json = nlohmann::json;
    json structure = { { "sampleRate", project.at ("sampleRate") }, { "tempoMap", project.at ("tempoMap") }, { "timeSignature", project.at ("timeSignature") },
                       { "assets", json::array() }, { "tracks", json::array() } };

    for (const auto& asset : project.at ("assets"))
        structure["assets"].push_back ({ { "id", asset.at ("id") }, { "file", asset.at ("file") } });

    for (const auto& track : project.at ("tracks"))
    {
        json one = { { "id", track.at ("id") }, { "kind", track.at ("kind") }, { "outputTrackId", track.at ("outputTrackId") }, { "clips", track.at ("clips") },
                     { "sends", json::array() }, { "plugins", json::array() } };

        // A send, and whether its level has a lane: one that has goes another way
        for (const auto& send : track.at ("sends"))
        {
            bool ridden = false;

            if (const auto lanes = track.find ("automation"); lanes != track.end() && lanes->is_array())
                for (const auto& lane : *lanes)
                    ridden = ridden || (lane.at ("target").at ("kind") == "send" && lane.at ("target").at ("toTrackId") == send.at ("toTrackId"));

            one["sends"].push_back ({ { "toTrackId", send.at ("toTrackId") }, { "ridden", ridden } });
        }

        for (const auto& plugin : track.at ("plugins"))
        {
            const auto type = plugin.at ("type").get<std::string>();
            const auto* table = bundledEffect (type);
            json listensTo = json::object();
            bool late = false;

            if (table != nullptr)
            {
                // Which track it listens to is how the tracks are tied together
                for (const auto& row : table->at ("parameters"))
                    if (row.at ("kind") == "track")
                        listensTo[row.at ("id").get<std::string>()] = plugin.at ("parameters").value (row.at ("id").get<std::string>(), json (nullptr));

                // An effect that is late is made up for by the others, and one that is switched off is not late
                static std::map<std::string, bool> lateOnes;
                const auto known = lateOnes.find (type);

                if (known != lateOnes.end())
                {
                    late = known->second;
                }
                else if (auto effect = makeEffect (type))
                {
                    effect->prepare (48000.0, 2);
                    late = lateOnes[type] = effect->latencyFrames() > 0;
                }
            }

            json plug = { { "id", plugin.at ("id") }, { "type", type }, { "listensTo", listensTo } };

            // Which third-party plugin it is. Its settings and whether it is switched on are changed in place:
            // Tracktion keeps the delay of a late one when it is switched off.
            if (const auto which = plugin.find ("plugin"); which != plugin.end())
                plug["which"] = which->at ("id");

            // Switching an effect on or off is done in place, unless that changes how the tracks are tied or timed
            if (late || ! listensTo.empty())
                plug["bypass"] = plugin.at ("bypass");

            one["plugins"].push_back (std::move (plug));
        }

        structure["tracks"].push_back (std::move (one));
    }

    return structure;
}

// Makes a third-party plugin of the project, with its settings; or nothing, having said why
// What stands on a track for a third-party plugin: nothing, or the plugin between its two marks
using ThirdParty = std::function<std::vector<te::Plugin::Ptr> (const nlohmann::json& plugin, const nlohmann::json& track)>;

static void addEffects (te::Edit& edit, te::PluginList& list, int at, const nlohmann::json& track, const Timeline& timeline, std::vector<std::string>& problems, std::vector<Listening>& listening,
                        const ThirdParty& thirdParty, std::map<std::string, EffectPlugin*>* made_ = nullptr)
{
    for (const auto& plugin : track.at ("plugins"))
    {
        const auto type = plugin.at ("type").get<std::string>();

        if (type == "vst3")
        {
            for (auto& outside : thirdParty (plugin, track))
                list.insertPlugin (outside, at++, nullptr);

            continue;
        }
        const auto* table = bundledEffect (type);
        auto effect = table != nullptr ? makeEffect (type) : nullptr;
        auto made = effect != nullptr ? edit.getPluginCache().createNewPlugin (EffectPlugin::xmlTypeName, {}) : te::Plugin::Ptr();
        auto* own = dynamic_cast<EffectPlugin*> (made.get());

        if (own == nullptr)
        {
            problems.push_back ("This build does not have the effect \"" + type + "\" that is on \"" + track.at ("name").get<std::string>() + "\". The sound passes it unchanged.");
            continue;
        }

        own->use (std::move (effect), juce::String::fromUTF8 (table->at ("name").get<std::string>().c_str()), Parameters (*table, plugin.at ("parameters")));

        // The numbers of it that follow a lane
        for (auto& [id, lane] : lanesOfEffect (track, plugin, *table, timeline, &problems))
            own->automate (id, std::move (lane));

        own->setEnabled (! plugin.at ("bypass").get<bool>());
        list.insertPlugin (made, at++, nullptr);

        // A list that is full takes nothing more and says nothing. The effect is then not in the sound, and nothing
        // may keep a pointer to it: Tracktion lets go of a plugin that is in no list.
        if (list.indexOf (made.get()) < 0)
        {
            problems.push_back ("The effect \"" + table->at ("name").get<std::string>() + "\" on \"" + track.at ("name").get<std::string>() + "\" could not be put in. The sound passes it unchanged.");
            continue;
        }

        if (made_ != nullptr)
            (*made_)[plugin.at ("id").get<std::string>()] = own;

        // Switched off it listens to nothing: Tracktion would not call it, and what it was to hear would go on
        // down the track instead
        if (own->listens() && own->isEnabled())
            for (const auto& row : table->at ("parameters"))
                if (row.at ("kind") == "track")
                    if (const auto found = plugin.at ("parameters").find (row.at ("id").get<std::string>()); found != plugin.at ("parameters").end() && found->is_string())
                        listening.push_back ({ made, found->get<std::string>(), track.at ("name").get<std::string>() });
    }
}

std::unique_ptr<te::Edit> Host::Impl::build (const nlohmann::json& project, const std::filesystem::path& folder, std::vector<std::string>& problems, Live* into, Stretches when)
{
    Live unused;
    auto& kept = into != nullptr ? *into : unused;
    stretchedInUse.clear();
    stretchFailed.clear();
    stretchWaiting.clear();
    using json = nlohmann::json;
    const Timeline timeline (project);
    const auto& tracks = project.at ("tracks");
    auto built = te::Edit::createSingleTrackEdit (engine);

    // If this does not get to its end, the edit goes before the record of what is in it: nothing of it is touched then
    struct LetGo
    {
        Live& of;
        bool armed = true;

        ~LetGo()
        {
            if (armed)
                for (auto& [id, one] : of.outside)
                    one->detach();
        }
    } letGo { kept };

    const ThirdParty thirdParty = [&] (const json& plugin, const json& track) -> std::vector<te::Plugin::Ptr>
    {
        const auto id = plugin.at ("id").get<std::string>();
        const auto& which = plugin.at ("plugin");
        const auto name = which.at ("name").get<std::string>(), on = track.at ("name").get<std::string>();
        auto one = std::make_unique<Live::Outside>();
        one->name = name;

        const auto placeholder = [&] (const std::string& why)
        {
            one->why = why;
            problems.push_back (why + " The sound passes it unchanged.");
            kept.outside[id] = std::move (one);
            return std::vector<te::Plugin::Ptr>();
        };

        if (leftOut.count (id) != 0)
            return placeholder ("The plugin \"" + name + "\", which is on \"" + on + "\", stopped the engine the last time it ran. It is left out until it is switched on again.");

        const auto description = knownPlugin (which);

        if (! description)
            return placeholder ("The plugin \"" + name + "\" by " + which.at ("maker").get<std::string>() + ", which is on \"" + on + "\", is not among the plugins found on this computer.");

        // From here on the marks say when the engine is inside it: here, on its own thread, and around every block
        // of sound, by a mark before it and one behind it
        one->mark = marks.of (id);
        const Inside inside (one->mark);
        auto made = built->getPluginCache().createNewPlugin (te::ExternalPlugin::xmlTypeName, *description);
        auto* external = dynamic_cast<te::ExternalPlugin*> (made.get());
        auto* instance = external != nullptr ? external->getAudioPluginInstance() : nullptr;

        if (instance == nullptr)
        {
            const auto reason = external != nullptr ? external->getLoadError().toStdString() : std::string();
            return placeholder ("The plugin \"" + name + "\", which is on \"" + on + "\", did not load" + (reason.empty() ? std::string (".") : ": " + reason));
        }

        one->plugin = external;
        instance->getStateInformation (one->asItCame);
        one->held = hashOf (one->asItCame);

        if (std::string problem; ! plugin.at ("state").is_null() && ! giveState (*one, fileOf (folder), plugin.at ("state"), problem))
            problems.push_back (problem + " It plays as it comes.");

        external->flushPluginStateToValueTree();   // should Tracktion make it again, it is made with these
        external->setEnabled (! plugin.at ("bypass").get<bool>());

        // Only the song that is shown is watched for what happens in a plugin's window
        if (into != nullptr)
            one->watch (*instance);

        std::vector<te::Plugin::Ptr> standing;
        const auto marked = [&] (unsigned char says)
        {
            auto mark = built->getPluginCache().createNewPlugin (MarkPlugin::xmlTypeName, {});

            if (auto* own = dynamic_cast<MarkPlugin*> (mark.get()); own != nullptr && one->mark != nullptr)
            {
                own->mark (one->mark, says);
                standing.push_back (mark);
            }
        };

        marked (1);
        standing.push_back (made);
        marked (0);
        kept.outside[id] = std::move (one);
        return standing;
    };

    // Tempo and time signature, for what follows them: plugins and, later, the metronome. Clips are placed in
    // seconds, worked out from the project's own tempo map, so nothing depends on how Tracktion counts beats.
    // Tracktion's beat is the time signature's note value, the project's a quarter note.
    {
        auto& tempo = built->tempoSequence;
        const auto& signature = project.at ("timeSignature");
        const auto denominator = signature.at ("denominator").get<int>();
        tempo.getTimeSig (0)->setStringTimeSig (juce::String (signature.at ("numerator").get<int>()) + "/" + juce::String (denominator));
        const auto& points = project.at ("tempoMap");

        for (std::size_t i = 0; i < points.size(); ++i)
        {
            const auto bpm = points[i].at ("bpm").get<double>();

            if (i == 0)
            {
                tempo.getTempo (0)->setBpm (bpm);
                tempo.getTempo (0)->setCurve (1.0f);
            }
            else if (auto added = tempo.insertTempo (te::BeatPosition::fromBeats (points[i].at ("beat").get<double>() * denominator / 4.0), bpm, 1.0f))
            {
                added->setCurve (1.0f);   // a step, not a ramp
            }
        }
    }

    // One Tracktion track for every track but the master, in the project's order
    std::vector<const json*> others;

    for (const auto& track : tracks)
        if (track.at ("kind") != "master")
            others.push_back (&track);

    built->ensureNumberOfAudioTracks (static_cast<int> (std::max<std::size_t> (1, others.size())));
    const auto made = te::getAudioTracks (*built);
    std::map<std::string, te::AudioTrack*> byId;
    std::vector<Listening> listening;
    std::map<std::string, int> auxBus;   // return track id -> the bus its sends arrive on

    for (std::size_t i = 0; i < others.size(); ++i)
    {
        byId[others[i]->at ("id").get<std::string>()] = made[static_cast<int> (i)];

        if (others[i]->at ("kind") == "return")
            auxBus.emplace (others[i]->at ("id").get<std::string>(), static_cast<int> (auxBus.size()));
    }

    const auto silenced = silencedBySolo (project);

    std::map<std::string, bool> usable;         // asset id -> its file can be played
    std::map<std::string, juce::File> playing;  // asset id -> the file that is played: the asset's own, or its decoded copy
    std::map<std::string, const json*> assets;

    for (const auto& asset : project.at ("assets"))
        assets[asset.at ("id").get<std::string>()] = &asset;

    // The file a clip's asset is played from, or nothing when it can't be used.
    // An asset's file is looked at once, and a file that can't be used is named once, however many clips play it.
    const auto sourceOf = [&] (const json& asset) -> const juce::File*
    {
        const auto file = fileOf (folder / pathOf (asset.at ("file").get<std::string>()));
        const auto [looked, first] = usable.try_emplace (asset.at ("id").get<std::string>(), true);

        if (first)
        {
            playing[looked->first] = file.existsAsFile() ? playable (file, fileOf (folder), looked->first) : juce::File();
            const auto named = "The audio file of \"" + asset.at ("name").get<std::string>() + "\" (" + asset.at ("file").get<std::string>() + ") ";

            if (! file.existsAsFile() || ! playing[looked->first].existsAsFile() || ! te::AudioFile (engine, playing[looked->first]).isValid())
            {
                problems.push_back (named + "is missing or can't be read. Its clips are silent.");
                looked->second = false;
            }
            else if (! unchanged (file))
            {
                problems.push_back (named + "has changed since the engine first used it. Its clips are silent.");
                looked->second = false;
            }
        }

        return looked->second ? &playing[looked->first] : nullptr;
    };

    // First the stretched files that are not in the cache yet, all of them together
    {
        std::vector<StretchWork> toMake;
        std::set<juce::String> asked;

        for (const auto* model : others)
            for (const auto& clip : model->at ("clips"))
            {
                const auto found = assets.find (clip.at ("assetId").get<std::string>());
                const auto* source = found != assets.end() ? sourceOf (*found->second) : nullptr;

                if (source == nullptr)
                    continue;

                const ClipTime time (clip, timeline);

                if (! time.stretched() && ! clip.value ("reversed", false))
                    continue;

                if (auto work = planStretch (*source, time, clip, fileOf (folder)); work && ! work->there && asked.insert (work->file.getFileName()).second)
                    toMake.push_back (std::move (*work));
            }

        if (when == Stretches::now)
        {
            makeStretches (toMake);
        }
        else
        {
            // Left for work beside everything else. What that could not make before is not asked for again.
            for (auto& work : toMake)
            {
                const auto name = work.file.getFileName();

                if (stretchGaveUp.count (name) > 0)
                {
                    stretchFailed.insert (name);
                    continue;
                }

                stretchWaiting.insert (name);
                kept.waiting.insert (name);
                kept.toStretch.push_back (std::move (work));
            }
        }
    }

    for (std::size_t i = 0; i < others.size(); ++i)
    {
        const auto& model = *others[i];
        auto* track = made[static_cast<int> (i)];
        track->setName (juce::String::fromUTF8 (model.at ("name").get<std::string>().c_str()));
        auto& here = kept.tracks[model.at ("id").get<std::string>()];
        here.track = track;

        // With its volume or its pan automated, both are played by a plugin of ours right before Tracktion's, which
        // is then left at 0 dB and the centre
        auto ride = rideOf (*built, model, timeline);
        const auto ridden = ride != nullptr && ride->active();
        here.ride = ride.get();

        if (auto volume = track->getVolumePlugin())
        {
            volume->setPanLaw (te::PanLawLinear);   // named here, so that a change of Tracktion's default changes nothing
            volume->setVolumeDb (ridden ? 0.0f : static_cast<float> (model.at ("volumeDb").get<double>()));
            volume->setPan (ridden ? 0.0f : static_cast<float> (model.at ("pan").get<double>()));
        }

        // Solo is worked out here and reaches Tracktion as mute only. Tracktion's own solo silences the bus a
        // soloed track plays into, which leaves nothing to hear.
        track->setMute (model.at ("mute").get<bool>() || silenced.count (model.at ("id").get<std::string>()) > 0);

        int effectsFrom = 0;

        if (model.at ("kind") == "return")
        {
            if (auto receiver = built->getPluginCache().createNewPlugin (te::AuxReturnPlugin::xmlTypeName, {}))
            {
                track->pluginList.insertPlugin (receiver, 0, nullptr);
                effectsFrom = 1;

                if (auto* aux = dynamic_cast<te::AuxReturnPlugin*> (receiver.get()))
                    aux->busNumber = auxBus.at (model.at ("id").get<std::string>());
            }
        }

        // The track's effects, in their order: after what comes in, before the track's own volume and pan
        addEffects (*built, track->pluginList, effectsFrom, model, timeline, problems, listening, thirdParty, &here.effects);

        if (ride != nullptr)
            track->pluginList.insertPlugin (ride, juce::jmax (0, track->pluginList.indexOf (track->getVolumePlugin())), nullptr);

        // Last on a track of the song that is shown: what hears its level, after its fader
        if (into != nullptr)
            if (auto tap = built->getPluginCache().createNewPlugin (TapPlugin::xmlTypeName, {}))
            {
                track->pluginList.insertPlugin (tap, -1, nullptr);
                here.tap = dynamic_cast<TapPlugin*> (tap.get());
            }

        for (const auto& clip : model.at ("clips"))
        {
            const auto found = assets.find (clip.at ("assetId").get<std::string>());

            if (found == assets.end())
            {
                problems.push_back ("The clip " + clip.at ("id").get<std::string>() + " names an asset that is not in the project.");
                continue;
            }

            const auto& asset = *found->second;
            const auto* played = sourceOf (asset);

            if (played == nullptr)
                continue;

            // A stretched clip plays a file of its own, made ahead: what it plays of its asset, stretched. It starts
            // at that file's start and is as long as it.
            const ClipTime time (clip, timeline);
            auto source = *played;
            te::ClipPosition position { { te::TimePosition::fromSeconds (time.start()), te::TimeDuration::fromSeconds (time.played()) },
                                        te::TimeDuration::fromSeconds (clip.at ("offsetSeconds").get<double>()) };

            // A reversed clip plays a made file too: its piece turned round, and stretched if it is stretched.
            if (time.stretched() || clip.value ("reversed", false))
            {
                auto waits = false;
                const std::string what = time.stretched() ? "stretched" : "reversed";
                source = stretched (source, time, clip, fileOf (folder), waits);
                position.offset = {};

                if (! source.existsAsFile())
                {
                    problems.push_back ("The clip " + clip.at ("id").get<std::string>() + " of \"" + asset.at ("name").get<std::string>()
                                        + (waits ? "\" is being " + what + ". It is silent until that is done." : "\" could not be " + what + ". It is silent."));
                    continue;
                }
            }

            // Tracktion remembers what it found at a path. A file that was gone when it last looked, as one that was
            // being stretched, would stay silent: it is told to look again.
            engine.getAudioFileManager().checkFileForChanges (te::AudioFile (engine, source));
            auto wave = track->insertWaveClip (juce::String::fromUTF8 (asset.at ("name").get<std::string>().c_str()), source, position, false);
            kept.files.push_back ({ source, source.getSize(), source.getLastModificationTime() });

            if (wave == nullptr)
            {
                problems.push_back ("The clip " + clip.at ("id").get<std::string>() + " could not be put on its track.");
                continue;
            }

            wave->setAutoTempo (false);
            wave->setGainDB (static_cast<float> (clip.at ("gainDb").get<double>()));
            wave->setFadeInType (te::AudioFadeCurve::linear);
            wave->setFadeOutType (te::AudioFadeCurve::linear);
            // A change of tempo can leave a clip shorter than its fades were made for
            const auto fadeIn = std::min (clip.at ("fadeInSeconds").get<double>(), time.played());
            wave->setFadeIn (te::TimeDuration::fromSeconds (fadeIn));
            wave->setFadeOut (te::TimeDuration::fromSeconds (std::min (clip.at ("fadeOutSeconds").get<double>(), time.played() - fadeIn)));
        }
    }

    // Where each track plays into, and what it sends: once every track is there
    auto nextBus = static_cast<int> (auxBus.size());   // the buses after the return tracks' own

    for (std::size_t i = 0; i < others.size(); ++i)
    {
        const auto& model = *others[i];
        auto* track = made[static_cast<int> (i)];

        if (const auto& output = model.at ("outputTrackId"); output.is_string())
            if (const auto bus = byId.find (output.get<std::string>()); bus != byId.end())
                track->getOutput().setOutputToTrack (bus->second);

        for (const auto& send : model.at ("sends"))
        {
            const auto bus = auxBus.find (send.at ("toTrackId").get<std::string>());

            if (bus == auxBus.end())
                continue;

            auto level = laneOf (model, timeline, [&] (const json& target) { return target.at ("kind") == "send" && target.at ("toTrackId") == send.at ("toTrackId"); });
            auto goesTo = bus->second;
            auto levelDb = static_cast<float> (send.at ("levelDb").get<double>());

            // A send whose level is automated goes by a track of its own that nobody sees, where the level is played
            // sample by sample; from there it goes on to the return track. Tracktion reads a send's level once a
            // block, which would be heard as steps.
            if (! level.empty())
            {
                auto between = built->insertNewAudioTrack (te::TrackInsertPoint (nullptr, te::getAllTracks (*built).getLast()), nullptr);
                auto receiver = built->getPluginCache().createNewPlugin (te::AuxReturnPlugin::xmlTypeName, {});
                auto rider = built->getPluginCache().createNewPlugin (RidePlugin::xmlTypeName, {});
                auto onward = built->getPluginCache().createNewPlugin (te::AuxSendPlugin::xmlTypeName, {});
                auto* in = dynamic_cast<te::AuxReturnPlugin*> (receiver.get());
                auto* own = dynamic_cast<RidePlugin*> (rider.get());
                auto* out = dynamic_cast<te::AuxSendPlugin*> (onward.get());

                if (between == nullptr || in == nullptr || own == nullptr || out == nullptr)
                {
                    problems.push_back ("The automation of a send of \"" + model.at ("name").get<std::string>() + "\" could not be set up. The send keeps its plain level.");
                }
                else
                {
                    between->setName ("(a send)");
                    in->busNumber = nextBus;
                    own->ride (true, std::move (level), 0.0, {}, 0.0);
                    kept.tracks[model.at ("id").get<std::string>()].sendRides[send.at ("toTrackId").get<std::string>()] = own;
                    out->busNumber = bus->second;
                    out->setGainDb (0.0f);
                    between->pluginList.insertPlugin (receiver, 0, nullptr);
                    between->pluginList.insertPlugin (rider, 1, nullptr);
                    between->pluginList.insertPlugin (onward, 2, nullptr);

                    // Nothing of it is heard but what it sends on
                    if (auto volume = between->getVolumePlugin())
                        volume->setVolumeDb (-100.0f);

                    goesTo = nextBus++;
                    levelDb = 0.0f;
                }
            }

            if (auto added = built->getPluginCache().createNewPlugin (te::AuxSendPlugin::xmlTypeName, {}))
            {
                // At the end: after the track's own volume and pan
                track->pluginList.insertPlugin (added, -1, nullptr);

                if (auto* aux = dynamic_cast<te::AuxSendPlugin*> (added.get()))
                {
                    aux->busNumber = goesTo;
                    aux->setGainDb (levelDb);

                    // The one whose level can be set in place: not the one that feeds a send's own track
                    if (goesTo == bus->second)
                        kept.tracks[model.at ("id").get<std::string>()].sends[send.at ("toTrackId").get<std::string>()] = aux;
                }
            }
        }
    }

    for (const auto& track : tracks)
    {
        if (track.at ("kind") != "master")
            continue;

        // The master's effects come before its volume: Tracktion plays the master's plugins first
        auto& here = kept.tracks[track.at ("id").get<std::string>()];
        addEffects (*built, built->getMasterPluginList(), 0, track, timeline, problems, listening, thirdParty, &here.effects);

        // Its volume and pan, automated: after its effects, as the plain ones are
        auto ride = rideOf (*built, track, timeline);
        const auto ridden = ride != nullptr && ride->active();
        here.ride = ride.get();

        if (ride != nullptr)
            built->getMasterPluginList().insertPlugin (ride, -1, nullptr);

        // And what hears the whole mix, before the master's own volume, which Tracktion plays after all of these
        if (into != nullptr)
            if (auto tap = built->getPluginCache().createNewPlugin (TapPlugin::xmlTypeName, {}))
            {
                built->getMasterPluginList().insertPlugin (tap, -1, nullptr);
                here.tap = dynamic_cast<TapPlugin*> (tap.get());
            }

        if (auto master = built->getMasterVolumePlugin())
        {
            master->setPanLaw (te::PanLawLinear);
            master->setVolumeDb (track.at ("mute").get<bool>() ? -100.0f : ridden ? 0.0f : static_cast<float> (track.at ("volumeDb").get<double>()));
            master->setPan (ridden ? 0.0f : static_cast<float> (track.at ("pan").get<double>()));
        }
    }

    // Which track each listening effect hears. Tracktion takes that track's sound after its effects and its
    // volume, and before its mute: a track that is muted can still be listened to.
    for (const auto& one : listening)
    {
        const auto source = byId.find (one.toTrackId);

        if (source == byId.end())
        {
            problems.push_back ("An effect on \"" + one.onTrack + "\" listens to a track that is not in the project. It listens to its own track instead.");
            continue;
        }

        one.plugin->setSidechainSourceID (source->second->itemID);
        one.plugin->guessSidechainRouting();
    }

    letGo.armed = false;
    return built;
}

// What can be changed while the song plays, changed on the song as it stands. Only what differs from the project it
// was last shown is touched: a lane that is handed over again starts its reading anew, which is not heard but is
// not nothing either.
void Host::Impl::changeInPlace (const nlohmann::json& project)
{
    using json = nlohmann::json;
    const Timeline timeline (project);
    const auto silenced = silencedBySolo (project);
    std::map<std::string, const json*> before;

    for (const auto& track : live.project.at ("tracks"))
        before[track.at ("id").get<std::string>()] = &track;

    for (const auto& model : project.at ("tracks"))
    {
        const auto id = model.at ("id").get<std::string>();
        const auto found = live.tracks.find (id);
        const auto was = before.find (id);

        if (found == live.tracks.end() || was == before.end())
            continue;

        auto& one = found->second;
        const auto& old = *was->second;
        const auto lanesChanged = old.value ("automation", json::array()) != model.value ("automation", json::array());
        auto volumeLane = laneOf (model, timeline, "volume"), panLane = laneOf (model, timeline, "pan");
        const auto ridden = ! volumeLane.empty() || ! panLane.empty();
        const auto volumeDb = model.at ("volumeDb").get<double>(), pan = model.at ("pan").get<double>();
        const auto plain = ridden ? 0.0f : static_cast<float> (volumeDb), plainPan = ridden ? 0.0f : static_cast<float> (pan);

        if (one.ride != nullptr && (lanesChanged || old.at ("volumeDb") != model.at ("volumeDb") || old.at ("pan") != model.at ("pan")))
            one.ride->change (ridden, std::move (volumeLane), volumeDb, std::move (panLane), pan);

        if (model.at ("kind") == "master")
        {
            if (auto master = edit->getMasterVolumePlugin())
            {
                master->setVolumeDb (model.at ("mute").get<bool>() ? -100.0f : plain);
                master->setPan (plainPan);
            }
        }
        else if (one.track != nullptr)
        {
            if (auto volume = one.track->getVolumePlugin())
            {
                volume->setVolumeDb (plain);
                volume->setPan (plainPan);
            }

            one.track->setMute (model.at ("mute").get<bool>() || silenced.count (id) > 0);
        }

        for (const auto& send : model.at ("sends"))
        {
            const auto to = send.at ("toTrackId").get<std::string>();

            if (const auto aux = one.sends.find (to); aux != one.sends.end())
                aux->second->setGainDb (static_cast<float> (send.at ("levelDb").get<double>()));

            if (const auto rider = one.sendRides.find (to); rider != one.sendRides.end() && lanesChanged)
                rider->second->change (true, laneOf (model, timeline, [&] (const json& target) { return target.at ("kind") == "send" && target.at ("toTrackId") == to; }), 0.0, {}, 0.0);
        }

        std::map<std::string, const json*> pluginsBefore;

        for (const auto& fx : old.at ("plugins"))
            pluginsBefore[fx.at ("id").get<std::string>()] = &fx;

        for (const auto& fx : model.at ("plugins"))
        {
            const auto pluginId = fx.at ("id").get<std::string>();

            // A third-party plugin: switched on or off, and given other settings, where it stands
            if (const auto outside = live.outside.find (pluginId); outside != live.outside.end())
            {
                auto& theirs = *outside->second;

                if (theirs.plugin != nullptr)
                {
                    theirs.plugin->setEnabled (! fx.at ("bypass").get<bool>());
                    const auto wanted = fx.at ("state").is_null() ? std::string() : fx.at ("state").at ("file").get<std::string>();

                    if (std::string problem; wanted != theirs.stateFile && ! giveState (theirs, live.folder, fx.at ("state"), problem))
                        if (std::find (live.problems.begin(), live.problems.end(), problem) == live.problems.end())
                            live.problems.push_back (problem);
                }

                continue;
            }

            const auto effect = one.effects.find (pluginId);
            const auto* table = bundledEffect (fx.at ("type").get<std::string>());
            const auto pluginWas = pluginsBefore.find (pluginId);

            if (effect == one.effects.end() || table == nullptr || pluginWas == pluginsBefore.end())
                continue;

            if (lanesChanged || pluginWas->second->at ("parameters") != fx.at ("parameters"))
                effect->second->change (Parameters (*table, fx.at ("parameters")), lanesOfEffect (model, fx, *table, timeline, nullptr));

            effect->second->setEnabled (! fx.at ("bypass").get<bool>());
        }
    }
}

// The loop, on the song as it stands. A loop that starts where the song has ended is no loop.
void Host::Impl::applyLoop()
{
    if (edit == nullptr)
        return;

    auto& transport = edit->getTransport();
    const auto length = edit->getLength().inSeconds();
    const auto on = looping && loopFrom < length && loopTo > loopFrom;
    transport.looping = on;

    const te::TimeRange range { te::TimePosition::fromSeconds (loopFrom), te::TimePosition::fromSeconds (std::min (loopTo, length)) };

    if (on)
        transport.setLoopRange (range);

    // Tracktion hands the loop to what plays only every fifth of a second or so. Until then the play head still has
    // the old one, and holds a seek to it: the old stretch is played for that long. So it is given the loop here,
    // at once. If the place that plays is outside the new loop, it goes to the loop's start, as it would have.
    if (auto* context = transport.getCurrentPlaybackContext())
        if (auto* head = context->getNodePlayHead())
            head->setLoopRange (on, on ? tracktion::toSamples (range, context->getSampleRate()) : juce::Range<int64_t>());
}

Result Host::startStretching (std::function<void (const StretchState&)> report)
{
    if (impl->stretching != nullptr)
        return Result::failed ("Stretched audio is being made already.");

    if (impl->live.toStretch.empty())
        return Result::failed ("No clip waits for stretched audio.");

    impl->stretching = std::make_unique<Impl::Stretching> (std::move (impl->live.toStretch), std::move (report));
    impl->live.toStretch.clear();
    impl->stretching->ended = [this] (const StretchState& state, std::set<juce::String> gaveUp, std::function<void (const StretchState&)> tell)
    {
        impl->stretchGaveUp.merge (gaveUp);
        // This is called from inside it: it ends when the message loop comes round again
        std::shared_ptr<Impl::Stretching> over = std::move (impl->stretching);
        juce::MessageManager::callAsync ([over] {});

        if (tell)
            tell (state);
    };
    return {};
}

void Host::cancelStretching()
{
    if (impl->stretching != nullptr)
        impl->stretching->cancel = true;
}

bool Host::stretching() const
{
    return impl->stretching != nullptr;
}

bool Host::stretchingWhatIsWaitedFor() const
{
    return impl->stretching != nullptr && ! impl->stretching->cancel.load() && ! impl->live.waiting.empty()
           && std::includes (impl->stretching->files.begin(), impl->stretching->files.end(), impl->live.waiting.begin(), impl->live.waiting.end());
}

Result Host::showProject (const nlohmann::json& project, const std::filesystem::path& folder, std::vector<std::string>& problems, Show how, Shown* shown, Stretches when)
{
    try
    {
        auto structure = structureOf (project);
        structure["leftOut"] = impl->leftOut;   // a plugin that is left out, or no longer, is another song to build

        // The same song with other values: changed where it stands, while it plays
        if (how == Show::asNeeded && impl->edit != nullptr && impl->live.shown && impl->live.folder == fileOf (folder) && impl->live.structure == structure
            && impl->live.filesAsBuilt())
        {
            impl->changeInPlace (project);
            impl->live.project = project;
            problems.insert (problems.end(), impl->live.problems.begin(), impl->live.problems.end());

            if (shown != nullptr)
            {
                shown->rebuilt = false;
                shown->waiting = ! impl->live.waiting.empty();
            }

            return {};
        }

        std::unique_ptr<te::Edit> edit;   // before the record of what is in it, so that it goes after it
        Impl::Live live;
        const auto problemsBefore = problems.size();
        edit = impl->build (project, folder, problems, &live, when);

        // The plugin windows that are open are opened again on the song that is built anew
        std::vector<std::pair<std::string, std::optional<juce::Rectangle<int>>>> windows;

        for (const auto& [id, one] : impl->live.outside)
            if (one->plugin != nullptr && one->plugin->windowState->isWindowShowing())
                windows.emplace_back (id, one->plugin->windowState->lastWindowBounds);

        if (shown != nullptr)
        {
            shown->rebuilt = true;
            shown->waiting = ! live.waiting.empty();
        }

        impl->unload();
        live.shown = true;
        live.project = project;
        live.structure = std::move (structure);
        live.folder = fileOf (folder);
        live.problems.assign (problems.begin() + static_cast<std::ptrdiff_t> (problemsBefore), problems.end());

        // Stretched files that nothing plays any more are kept for a day, in case an undo wants them back
        for (const auto& old : fileOf (folder).getChildFile ("cache").getChildFile ("stretched").findChildFiles (juce::File::findFiles, false, "*.wav"))
            if (impl->stretchedInUse.count (old.getFileName()) == 0 && old.getLastModificationTime() < juce::Time::getCurrentTime() - juce::RelativeTime::days (1))
                old.deleteFile();

        // And what was left half-made when the engine was ended in the middle of it
        for (const auto& old : fileOf (folder).getChildFile ("cache").getChildFile ("stretched").findChildFiles (juce::File::findFiles, false, "*.part"))
            if (old.getLastModificationTime() < juce::Time::getCurrentTime() - juce::RelativeTime::days (1))
                old.deleteFile();

        if (auto plugin = edit->getPluginCache().createNewPlugin (te::LevelMeterPlugin::xmlTypeName, {}))
        {
            edit->getMasterPluginList().insertPlugin (plugin, -1, nullptr);

            // Only one that is in the list measures anything, and stays
            if (edit->getMasterPluginList().indexOf (plugin.get()) >= 0)
                impl->meter = dynamic_cast<te::LevelMeterPlugin*> (plugin.get());
        }

        if (impl->meter == nullptr)
            return Result::failed ("Couldn't put a meter on the master.");

        impl->meter->measurer.addClient (impl->levels);
        impl->edit = std::move (edit);
        impl->live = std::move (live);

        // What it waits for is being made already: nothing to hand to anyone
        if (stretchingWhatIsWaitedFor())
            impl->live.toStretch.clear();
        impl->renderRate = project.at ("sampleRate").get<double>();
        impl->renderMono = false;
        impl->stopsAtEnd = true;
        impl->applyLoop();

        if (impl->device != Device::none)
            impl->edit->getTransport().ensureContextAllocated();

        for (const auto& [id, where] : windows)
            if (const auto found = impl->live.outside.find (id); found != impl->live.outside.end() && found->second->plugin != nullptr)
            {
                // Where it stood, and marked like every call into a plugin's window: making its editor runs its code
                const Impl::Inside inside (found->second->mark);
                found->second->plugin->windowState->lastWindowBounds = where;
                found->second->plugin->windowState->showWindowExplicitly();
                found->second->windowWasOpen = true;
            }

        return {};
    }
    catch (const nlohmann::json::exception& error)
    {
        return Result::failed (std::string ("The project does not have the shape the engine expects: ") + error.what());
    }
}

//==============================================================================
// Rendering in slices

Result Host::startRender (const nlohmann::json& project, const std::filesystem::path& folder, const RenderRequest& request,
                          std::function<void (const RenderState&)> changed, std::vector<std::string>& problems)
{
    if (impl->rendering != nullptr)
        return Result::failed ("A render is running.");

    if (request.bitDepth != 16 && request.bitDepth != 24 && request.bitDepth != 32)
        return Result::failed ("The bit depth is 16, 24 or 32.");

    auto rendering = std::make_unique<Impl::Rendering>();
    double projectRate = 48000.0;

    try
    {
        rendering->edit = impl->build (project, folder, problems);
        projectRate = project.at ("sampleRate").get<double>();
    }
    catch (const nlohmann::json::exception& error)
    {
        return Result::failed (std::string ("The project does not have the shape the engine expects: ") + error.what());
    }

    auto& edit = *rendering->edit;
    const auto end = request.toSeconds >= 0 ? request.toSeconds : edit.getLength().inSeconds();

    if (! (request.fromSeconds >= 0 && end > request.fromSeconds))
        return Result::failed ("There is nothing to render between " + std::to_string (request.fromSeconds) + " and " + std::to_string (end) + " seconds.");

    rendering->destination = fileOf (request.destination);
    // Written beside the destination and moved there when it is whole
    rendering->writingTo = rendering->destination.getSiblingFile (rendering->destination.getFileName() + ".part");
    rendering->writingTo.deleteFile();
    rendering->format = std::make_unique<juce::WavAudioFormat>();
    rendering->changed = std::move (changed);

    te::Renderer::Parameters p (edit);
    p.destFile = rendering->writingTo;
    p.audioFormat = rendering->format.get();
    p.bitDepth = request.bitDepth;
    p.sampleRateForAudio = request.sampleRate > 0 ? request.sampleRate : projectRate;
    p.time = { te::TimePosition::fromSeconds (request.fromSeconds), te::TimePosition::fromSeconds (end) };
    p.tracksToDo = te::toBitSet (te::getAllTracks (edit));
    p.canRenderInMono = false;
    p.mustRenderInMono = false;
    p.usePlugins = true;
    p.useMasterPlugins = true;

    rendering->task = std::make_unique<te::Renderer::RenderTask> ("Render", p, &rendering->progress, nullptr);
    impl->rendering = std::move (rendering);
    impl->lastRender = { RenderState::Stage::running, 0.0, {}, end - request.fromSeconds, p.sampleRateForAudio, request.bitDepth };

    if (impl->slicesOnTheirWay == 0)
    {
        ++impl->slicesOnTheirWay;
        juce::MessageManager::callAsync ([impl = impl.get(), alive = std::weak_ptr<bool> (impl->alive)] { if (! alive.expired()) impl->renderSlice(); });
    }

    return {};
}

void Host::Impl::renderSlice()
{
    slicesOnTheirWay = juce::jmax (0, slicesOnTheirWay - 1);

    if (rendering == nullptr)
        return;   // cancelled in the meantime

    // A slice of work, then back to the message loop: commands are answered while a render runs
    const auto until = juce::Time::getMillisecondCounterHiRes() + 20.0;

    do
    {
        if (rendering->task->runJob() == juce::ThreadPoolJob::jobHasFinished)
        {
            const auto error = rendering->task->errorMessage.toStdString();
            rendering->task.reset();   // closes the file

            if (! error.empty() || ! rendering->writingTo.existsAsFile())
                return endRender (RenderState::Stage::failed, error.empty() ? "The render wrote no file." : error);

            rendering->destination.deleteFile();

            if (! rendering->writingTo.moveFileTo (rendering->destination))
                return endRender (RenderState::Stage::failed, "The rendered file could not be put at " + rendering->destination.getFullPathName().toStdString() + ".");

            return endRender (RenderState::Stage::done, {});
        }
    }
    while (juce::Time::getMillisecondCounterHiRes() < until);

    lastRender.progress = juce::jlimit (0.0, 1.0, static_cast<double> (rendering->progress.load()));

    if (rendering->changed && lastRender.progress >= rendering->lastTold + 0.01)
    {
        rendering->lastTold = lastRender.progress;
        rendering->changed (lastRender);
    }

    if (nextSlice == nullptr)
        nextSlice = std::make_unique<PostFromOutside> ([this, stillAlive = std::weak_ptr<bool> (alive)]
        {
            juce::MessageManager::callAsync ([this, stillAlive] { if (! stillAlive.expired()) renderSlice(); });
        });

    ++slicesOnTheirWay;
    nextSlice->ask();
}

void Host::Impl::endRender (RenderState::Stage stage, std::string error)
{
    auto ended = std::move (rendering);
    ended->task.reset();
    ended->writingTo.deleteFile();
    lastRender.stage = stage;
    lastRender.progress = stage == RenderState::Stage::done ? 1.0 : lastRender.progress;
    lastRender.error = std::move (error);

    if (ended->changed)
        ended->changed (lastRender);
}

RenderState Host::renderState() const
{
    return impl->lastRender;
}

void Host::cancelRender()
{
    if (impl->rendering != nullptr)
        impl->endRender (RenderState::Stage::cancelled, {});
}

#if JUCE_WINDOWS
extern "C" __declspec (dllimport) unsigned int __stdcall SetErrorMode (unsigned int);
#endif

std::filesystem::path Host::programPath()
{
    const auto path = juce::File::getSpecialLocation (juce::File::currentExecutableFile).getFullPathName().toStdString();
    return std::filesystem::path (std::u8string (path.begin(), path.end()));
}

Result Host::measure (Levels& into)
{
    const auto file = juce::File::createTempFile (".wav");
    const auto path = file.getFullPathName().toStdString();
    const auto rendered = renderLoaded (std::filesystem::path (std::u8string (path.begin(), path.end())));

    if (! rendered.ok)
        return rendered;

    AudioData audio;
    const auto read = readAudio (std::filesystem::path (std::u8string (path.begin(), path.end())), audio);
    file.deleteFile();

    if (! read.ok)
        return read;

    double sum = 0, peak = 0;

    for (const float sample : audio.samples)
    {
        const double s = sample;
        sum += s * s;
        peak = std::max (peak, std::abs (s));
    }

    const auto toDb = [] (double linear) { return linear > 1.0e-5 ? 20.0 * std::log10 (linear) : -100.0; };
    into.rmsDb = audio.samples.empty() ? -100.0 : toDb (std::sqrt (sum / static_cast<double> (audio.samples.size())));
    into.peakDb = toDb (peak);
    into.seconds = audio.channels > 0 ? static_cast<double> (audio.samples.size()) / audio.channels / audio.sampleRate : 0.0;
    return {};
}

Result Host::setTrackGainDb (double db)
{
    if (impl->edit == nullptr)
        return Result::failed ("Nothing is loaded.");

    if (! (db >= -100.0 && db <= 6.0))
        return Result::failed ("A track's gain is between -100 and +6 dB.");

    auto tracks = te::getAudioTracks (*impl->edit);

    if (tracks.isEmpty() || tracks.getFirst()->getVolumePlugin() == nullptr)
        return Result::failed ("The track has no gain to set.");

    tracks.getFirst()->getVolumePlugin()->setVolumeDb (static_cast<float> (db));
    return {};
}

Result Host::trackGainDb (double& into)
{
    if (impl->edit == nullptr)
        return Result::failed ("Nothing is loaded.");

    auto tracks = te::getAudioTracks (*impl->edit);

    if (tracks.isEmpty() || tracks.getFirst()->getVolumePlugin() == nullptr)
        return Result::failed ("The track has no gain to read.");

    into = tracks.getFirst()->getVolumePlugin()->getVolumeDb();
    return {};
}

//==============================================================================
// A third-party plugin's parameters: what they are called, what the plugin shows for their values, and the way
// from such a text back to a value.
namespace
{
    // The profile's id of a parameter: "p" and the number the plugin itself gives it
    std::string profileIdOf (juce::AudioProcessorParameter& parameter)
    {
        if (auto* hosted = dynamic_cast<juce::HostedAudioProcessorParameter*> (&parameter))
            if (const auto id = hosted->getParameterID(); id.isNotEmpty() && id.containsOnly ("0123456789") && id.length() <= 10)
                return "p" + id.toStdString();

        return "p" + std::to_string (parameter.getParameterIndex());
    }

    // What the plugin shows at a value, with its unit
    juce::String shownAt (const juce::AudioProcessorParameter& parameter, double value)
    {
        auto text = parameter.getText (static_cast<float> (juce::jlimit (0.0, 1.0, value)), 100).trim();
        const auto unit = parameter.getLabel().trim();

        if (unit.isNotEmpty() && ! text.endsWithIgnoreCase (unit))
            text << " " << unit;

        return text.substring (0, 120);
    }

    // How many places it has. 0: every value from 0 to 1.
    int stepsOf (const juce::AudioProcessorParameter& parameter)
    {
        return parameter.isDiscrete() ? juce::jmax (0, parameter.getNumSteps()) : 0;
    }

    // Some plugins answer "what do you show at this value" with what they show now, whatever the value. Four places
    // well apart that all read the same give such a parameter away. (One that really shows the same all the way
    // reads the same either way.)
    bool showsOnlyWhereItStands (const juce::AudioProcessorParameter& parameter)
    {
        const auto at = [&] (float value) { return parameter.getText (value, 100); };
        const auto first = at (0.2f);
        return stepsOf (parameter) == 0 && first == at (0.4f) && first == at (0.6f) && first == at (0.8f);
    }

    // Puts a parameter back where it stood, when what it shows had to be read by moving it
    struct PutBack
    {
        explicit PutBack (juce::AudioProcessorParameter& p) : parameter (p), stood (p.getValue()) {}
        ~PutBack()
        {
            if (parameter.getValue() != stood)
                parameter.setValue (stood);
        }

        juce::AudioProcessorParameter& parameter;
        const float stood;
    };

    // What the way from a text back to a value needs to know of a parameter (plugin_values.h). A parameter that
    // only shows where it stands is moved to each value that is asked about: hold a PutBack while this is used.
    ShownParameter shownOf (juce::AudioProcessorParameter& parameter, std::function<void()> afterMove = {})
    {
        ShownParameter shown;
        shown.name = parameter.getName (200).trim().toStdString();
        shown.steps = stepsOf (parameter);
        shown.defaultValue = parameter.getDefaultValue();
        const bool moved = showsOnlyWhereItStands (parameter);

        const auto goTo = [&parameter, moved, afterMove] (double value)
        {
            const auto there = static_cast<float> (juce::jlimit (0.0, 1.0, value));

            if (moved && parameter.getValue() != there)
            {
                parameter.setValue (there);

                if (afterMove)
                    afterMove();
            }

            return there;
        };

        shown.shownAt = [&parameter, goTo] (double value) { return shownAt (parameter, goTo (value)).toStdString(); };
        shown.bareAt = [&parameter, goTo] (double value) { return parameter.getText (goTo (value), 100).trim().toStdString(); };
        shown.valueForText = [&parameter] (const std::string& text) { return std::optional<double> (parameter.getValueForText (juce::String::fromUTF8 (text.c_str()))); };
        return shown;
    }

    // The protocol's ProfileParameter of each parameter, with a first guess at which of them matter
    nlohmann::json parametersOf (juce::AudioPluginInstance& instance, const std::function<void()>& afterMove = {})
    {
        using nlohmann::json;
        auto all = json::array();
        int mattering = 0;

        for (auto* parameter : instance.getParameters())
        {
            const auto name = parameter->getName (200).trim();

            // What JUCE's plugin wrapper adds for MIDI controllers, 2080 of them, is no setting of the plugin
            if (name.startsWith ("MIDI CC ") || all.size() >= 4000)
                continue;

            const PutBack putBack (*parameter);
            auto read = readValues (shownOf (*parameter, afterMove));

            // The guess: what a hand could automate, has a name and shows more than one thing, and not more of them
            // than can be read at a glance
            const bool named = name.containsAnyOf ("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789");
            const bool matters = parameter->isAutomatable() && named && read.tells && ! name.containsIgnoreCase ("bypass") && mattering < 32;
            mattering += matters ? 1 : 0;

            all.push_back ({ { "id", profileIdOf (*parameter) }, { "name", name.toStdString() }, { "unit", parameter->getLabel().trim().substring (0, 40).toStdString() },
                             { "kind", read.kind }, { "steps", read.steps }, { "default", juce::jlimit (0.0, 1.0, static_cast<double> (parameter->getDefaultValue())) },
                             { "texts", std::move (read.texts) }, { "matters", matters } });
        }

        return all;
    }
}

Result Host::describePluginFile (const std::filesystem::path& file, const std::filesystem::path& output, bool withSound)
{
   #if JUCE_WINDOWS
    // A plugin that crashes here should end this process quietly, not put a system dialog on the screen
    SetErrorMode (0x0001 | 0x0002 | 0x8000);   // SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX
   #endif

    const PreparedXlib preparedXlib;
    const juce::ScopedJuceInitialiser_GUI juce;
    juce::VST3PluginFormat format;
    juce::OwnedArray<juce::PluginDescription> found;
    format.findAllTypesForFile (found, fileOf (file).getFullPathName());

    juce::XmlElement list ("PLUGINS");

    // Each plugin is made once, here, where a crash costs nothing: to read what its parameters are, and to know
    // that it loads at all before it is ever put on a track
    for (auto* description : found)
    {
        auto* entry = description->createXml().release();
        list.addChildElement (entry);
        auto* profile = entry->createNewChildElement ("GKPROFILE");
        juce::String problem;

        if (auto instance = format.createInstanceFromDescription (*description, 48000.0, 512, problem))
        {
            // Some plugins only show what a setting reads once sound has run through them after it was moved. With
            // sound, a block of silence follows every move. That is more than a first look dares to ask of a plugin
            // nobody knows yet, so it is only done when the engine asks for it, after a look without it went well.
            std::function<void()> afterMove;
            juce::AudioBuffer<float> block;
            juce::MidiBuffer midi;

            if (withSound)
            {
                instance->prepareToPlay (48000.0, 512);
                block.setSize (juce::jmax (2, instance->getTotalNumInputChannels(), instance->getTotalNumOutputChannels()), 512);
                afterMove = [&block, &midi, &instance]
                {
                    block.clear();
                    midi.clear();
                    instance->processBlock (block, midi);
                };
            }

            profile->addTextElement (juce::String::fromUTF8 (parametersOf (*instance, afterMove).dump (-1, ' ', false, nlohmann::json::error_handler_t::replace).c_str()));
        }
        else
            profile->setAttribute ("problem", problem.isEmpty() ? juce::String ("It gave no reason.") : problem);
    }

    if (! fileOf (output).replaceWithText (list.toString()))
        return Result::failed ("Can't write the scan's result.");

    return {};
}

// What the scanner wrote of one plugin. false if it is not one.
static bool readScanned (const juce::XmlElement& entry, juce::PluginDescription& description, nlohmann::json& parameters, juce::String& problem)
{
    if (! description.loadFromXml (entry))
        return false;

    parameters = nlohmann::json::array();

    if (const auto* profile = entry.getChildByName ("GKPROFILE"))
    {
        problem = profile->getStringAttribute ("problem");
        const auto read = nlohmann::json::parse (profile->getAllSubText().toStdString(), nullptr, false);

        if (read.is_array())
            parameters = read;
    }

    return true;
}

Result Host::scanPlugins (const std::filesystem::path& path, const std::filesystem::path& scanner, double timeoutSeconds, ScanReport& into)
{
    const auto where = fileOf (path);

    if (! where.exists())
        return Result::failed (where.getFullPathName().toStdString() + " does not exist.");

    if (! (timeoutSeconds >= 1.0 && timeoutSeconds <= 600.0))
        return Result::failed ("The time allowed for one plugin has to be between 1 and 600 seconds.");

    // Finding the files opens none of them
    juce::VST3PluginFormat format;
    const auto files = where.hasFileExtension ("vst3")
                         ? juce::StringArray { where.getFullPathName() }
                         : format.searchPathsForPlugins (juce::FileSearchPath (where.getFullPathName()), true, false);
    auto& known = impl->engine.getPluginManager().knownPluginList;

    for (const auto& file : files)
    {
        const auto failed = [&] (const juce::String& reason) { into.failed.push_back ({ file.toStdString(), reason.toStdString() }); };
        std::vector<PluginLibrary::Found> inFile;
        const auto result = juce::File::createTempFile (".gkscan");
        juce::ChildProcess child;

        if (! child.start (juce::StringArray { fileOf (scanner).getFullPathName(), "--scan-plugin", file, result.getFullPathName() }, 0))
        {
            failed ("The scanner could not be started.");
            continue;
        }

        if (! child.waitForProcessToFinish (static_cast<int> (timeoutSeconds * 1000.0)))
        {
            child.kill();
            result.deleteFile();
            failed ("It did not answer within " + juce::String (timeoutSeconds, 0) + " seconds. Its scan was stopped.");
            continue;
        }

        const auto exitCode = child.getExitCode();
        const auto xml = juce::parseXML (result);
        result.deleteFile();

        if (exitCode != 0 || xml == nullptr)
        {
            failed ("Its scan stopped without a result (exit code " + juce::String (static_cast<int> (exitCode)) + ").");
            continue;
        }

        int count = 0;
        juce::StringArray identifiers;

        juce::String notLoaded;

        for (auto* entry : xml->getChildIterator())
        {
            juce::PluginDescription description;
            nlohmann::json parameters;
            juce::String problem;

            if (! readScanned (*entry, description, parameters, problem))
                continue;

            if (problem.isNotEmpty())
            {
                notLoaded = problem;
                continue;
            }

            known.addType (description);
            into.found.push_back (infoOf (description));
            inFile.push_back ({ into.found.back().id, into.found.back().name, into.found.back().maker, description.createXml()->toString().toStdString(), parameters });
            identifiers.add (description.createIdentifierString());
            ++count;
        }

        if (notLoaded.isNotEmpty())
            failed ("It was found, but did not load: " + notLoaded);
        else if (count == 0)
            failed ("No plugin was found in it.");
        else
        {
            // As in a scan beside everything else: a second look with sound, where the first read too little
            std::vector<nlohmann::json> read;

            for (const auto& one : inFile)
                read.push_back (one.parameters);

            if (readsTheSameSomewhere (read))
            {
                lookWithSound (fileOf (scanner), file, timeoutSeconds, nullptr, identifiers, read);

                for (std::size_t i = 0; i < inFile.size(); ++i)
                    inFile[i].parameters = read[i];
            }

            impl->library.found (file.toStdString(), PluginLibrary::stampOf (fsPathOf (file)), inFile);
        }
    }

    return {};
}

//==============================================================================
// Third-party plugins in a project

void Host::dieQuietly()
{
   #if JUCE_WINDOWS
    SetErrorMode (0x0001 | 0x0002 | 0x8000);   // SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX
   #endif
}

Result Host::usePluginMarks (const std::filesystem::path& file)
{
    return impl->marks.open (fileOf (file)) ? Result() : Result::failed ("The file that says which plugin the engine is inside could not be made.");
}

void Host::leaveOut (std::set<std::string> pluginIds)
{
    impl->leftOut = std::move (pluginIds);
}

Result Host::usePluginLibrary (const std::filesystem::path& file)
{
    impl->library = PluginLibrary (file);
    impl->library.forgetMissing();

    // A file of the version before held every plugin's parameters: it is written once as it is kept now, so that
    // the next start does not read all of it again. If that fails it is tried again at the next start.
    if (impl->library.olderKind())
    {
        std::string problem;
        impl->library.save (problem);
    }

    impl->refreshKnown();
    return {};
}

nlohmann::json Host::pluginLibrary() const
{
    auto listed = impl->library.listed();

    for (auto& plugin : listed["plugins"])
    {
        const auto kind = impl->kinds.find (plugin.value ("id", std::string()));
        plugin["kind"] = kind != impl->kinds.end() && kind->second.first ? "instrument" : "effect";

        // An instrument is not offered to an agent, whatever a choice from before that rule says
        if (plugin["kind"] == "instrument")
        {
            plugin["aiMayUse"] = false;
            plugin["aiMayLook"] = false;
        }

        if (kind != impl->kinds.end() && ! kind->second.second.empty())
            plugin["category"] = kind->second.second;
    }

    return listed;
}

std::vector<std::filesystem::path> Host::usualPluginFolders()
{
    std::vector<std::filesystem::path> folders;
    const auto usual = juce::VST3PluginFormat().getDefaultLocationsToSearch();

    for (int i = 0; i < usual.getNumPaths(); ++i)
        folders.push_back (fsPathOf (usual[i].getFullPathName()));

    return folders;
}

Result Host::startScan (const ScanRequest& request, std::function<void (const ScanState&)> report)
{
    if (impl->scanning != nullptr)
        return Result::failed ("A scan for plugins is running already.");

    if (! (request.timeoutSeconds >= 1.0 && request.timeoutSeconds <= 600.0))
        return Result::failed ("The time allowed for one plugin has to be between 1 and 600 seconds.");

    if (request.scanner.empty() || ! fileOf (request.scanner).existsAsFile())
        return Result::failed ("This engine has no scanner program.");

    for (const auto& place : request.places)
        if (! fileOf (place).exists())
            return Result::failed (fileOf (place).getFullPathName().toStdString() + " does not exist.");

    impl->library.forgetMissing();
    impl->refreshKnown();
    impl->scanning = std::make_unique<Impl::Scanning> (request, impl->library, std::move (report));

    impl->scanning->took = [this] (const std::vector<Impl::Scanning::Outcome>& ready, ScanState& state)
    {
        const auto now = juce::Time::getCurrentTime().toISO8601 (true).toStdString();

        for (const auto& one : ready)
        {
            const auto file = one.file.toStdString();

            if (one.skipped)
            {
                ++state.skipped;
                continue;
            }

            ++state.looked;

            if (one.problem.isNotEmpty())
            {
                impl->library.block (file, one.stamp, one.problem.toStdString(), now);
                ++state.blocked;
                continue;
            }

            std::vector<PluginLibrary::Found> inFile;

            for (std::size_t i = 0; i < one.found.size(); ++i)
            {
                const auto info = infoOf (one.found[i]);
                inFile.push_back ({ info.id, info.name, info.maker, one.found[i].createXml()->toString().toStdString(), one.parameters[i] });
            }

            impl->library.found (file, one.stamp, inFile);
            state.found += static_cast<int> (inFile.size());
        }

        impl->refreshKnown();
    };

    impl->scanning->ended = [this] (ScanState state, std::function<void (const ScanState&)> tell)
    {
        if (std::string problem; ! impl->library.save (problem))
            state.warning = problem;

        // This is called from inside it: it ends when the message loop comes round again
        std::shared_ptr<Impl::Scanning> over = std::move (impl->scanning);
        juce::MessageManager::callAsync ([over] {});

        if (tell)
            tell (state);
    };

    return {};
}

void Host::cancelScan()
{
    if (impl->scanning != nullptr)
        impl->scanning->cancel = true;
}

bool Host::scanning() const
{
    return impl->scanning != nullptr;
}

Result Host::showPluginWindow (const std::string& pluginId, bool show, PluginWindow& into)
{
    const auto found = impl->live.outside.find (pluginId);

    if (impl->edit == nullptr || found == impl->live.outside.end())
        return Result::failed ("No third-party plugin with that id is in the song that is shown.");

    auto& one = *found->second;
    into = {};

    if (one.plugin == nullptr)
        return Result::failed (one.why);

    auto& state = *one.plugin->windowState;

    {
        const Impl::Inside inside (one.mark);

        if (show)
            state.showWindowExplicitly();
        else
            state.closeWindowExplicitly();
    }

    if (auto* window = state.pluginWindow.get())
    {
        into.showing = window->isShowing() && window->isOnDesktop() && window->getPeer() != nullptr;
        into.width = window->getWidth();
        into.height = window->getHeight();
        into.title = window->getName().toStdString();
    }

    if (show && ! into.showing)
        return Result::failed ("The window of \"" + one.name + "\" did not open.");

    if (show)
        one.windowWasOpen = true;
    else
        impl->lookAtPluginStates (true);   // what was changed in it, now that it is closed

    return {};
}

Result Host::picturePluginWindow (const std::string& pluginId, PluginPicture& into)
{
    into = {};
    const auto found = impl->live.outside.find (pluginId);

    if (impl->edit == nullptr || found == impl->live.outside.end())
        return Result::failed ("No third-party plugin with that id is in the song that is shown.");

    auto& one = *found->second;

    if (one.plugin == nullptr)
        return Result::failed (one.why);

    auto* window = dynamic_cast<EditorWindow*> (one.plugin->windowState->pluginWindow.get());

    if (window == nullptr || window->holder == nullptr || ! window->isShowing() || window->getPeer() == nullptr)
        return Result::failed ("The window of \"" + one.name + "\" is not open.");

    // The plugin draws in a window of its own inside the engine's, where JUCE sees nothing: the system is asked
    WindowPixels pixels;
    std::string why;

    if (! takeWindowPixels (window->getPeer()->getNativeHandle(), pixels, why))
        return Result::failed ("No picture of the window of \"" + one.name + "\" could be taken. " + why);

    juce::Image whole (juce::Image::RGB, pixels.width, pixels.height, false);
    bool oneColour = true;

    {
        juce::Image::BitmapData data (whole, juce::Image::BitmapData::writeOnly);
        const auto* from = pixels.bgrx.data();

        for (int y = 0; y < pixels.height; ++y)
            for (int x = 0; x < pixels.width; ++x, from += 4)
            {
                reinterpret_cast<juce::PixelRGB*> (data.getPixelPointer (x, y))->setARGB (255, from[2], from[1], from[0]);
                oneColour = oneColour && from[0] == pixels.bgrx[0] && from[1] == pixels.bgrx[1] && from[2] == pixels.bgrx[2];
            }
    }

    // Better no picture than one that would be read as a plugin showing nothing
    if (oneColour)
        return Result::failed ("The window of \"" + one.name + "\" gave a picture with nothing in it, one colour all over. Some plugins draw in a way that no picture can be taken of.");

    // Only what the plugin drew, without the window's title bar. The system's pixels can be finer than the
    // window's own measure (a screen set to 150 %).
    const auto content = window->getLocalArea (window->holder.get(), window->holder->getLocalBounds()).toDouble();
    const double acrossBy = pixels.width / static_cast<double> (juce::jmax (1, window->getWidth()));
    const double downBy = pixels.height / static_cast<double> (juce::jmax (1, window->getHeight()));
    auto part = juce::Rectangle<double> (content.getX() * acrossBy, content.getY() * downBy, content.getWidth() * acrossBy, content.getHeight() * downBy)
                    .getSmallestIntegerContainer().getIntersection (whole.getBounds());

    if (part.isEmpty())
        part = whole.getBounds();

    auto picture = whole.getClippedImage (part);

    if (const int longest = juce::jmax (picture.getWidth(), picture.getHeight()); longest > longestPictureSide)
    {
        const double by = longestPictureSide / static_cast<double> (longest);
        picture = picture.rescaled (juce::jmax (1, juce::roundToInt (picture.getWidth() * by)), juce::jmax (1, juce::roundToInt (picture.getHeight() * by)),
                                    juce::Graphics::highResamplingQuality);
    }

    juce::MemoryOutputStream file;

    if (! juce::PNGImageFormat().writeImageToStream (picture, file) || file.getDataSize() == 0)
        return Result::failed ("The picture of the window of \"" + one.name + "\" could not be written.");

    const auto* bytes = static_cast<const std::uint8_t*> (file.getData());
    into.width = picture.getWidth();
    into.height = picture.getHeight();
    into.png.assign (bytes, bytes + file.getDataSize());
    return {};
}

bool Host::pluginWindowShowing (const std::string& pluginId) const
{
    const auto found = impl->live.outside.find (pluginId);
    return found != impl->live.outside.end() && found->second->plugin != nullptr && found->second->plugin->windowState->isWindowShowing();
}

int Host::pluginsNotLoaded() const
{
    int count = 0;

    for (const auto& [id, one] : impl->live.outside)
        count += one->plugin == nullptr ? 1 : 0;

    return count;
}

void Host::onPluginState (std::function<void (const std::string&, const std::string&, long long)> callback)
{
    impl->pluginStateChanged = std::move (callback);
}

void Host::savePluginStates()
{
    impl->lookAtPluginStates (true);
}

nlohmann::json Host::pluginProfile (const std::string& plugin) const
{
    auto profile = impl->library.profile (plugin);

    if (! profile)
        return nlohmann::json();

    // As in the list: an instrument is not offered to an agent, whatever an older choice in the file says
    if (pluginIsInstrument (plugin))
    {
        (*profile)["aiMayUse"] = false;
        (*profile)["aiMayLook"] = false;
    }

    return *profile;
}

bool Host::choosePluginProfile (const std::string& plugin, std::optional<bool> aiMayUse, const std::map<std::string, bool>& matters, std::string& unknown, std::string& problem)
{
    if (! impl->library.choose (plugin, aiMayUse, matters, unknown))
        return false;

    impl->library.save (problem);   // a problem is told, and what was said holds for this run
    return true;
}

bool Host::pluginIsInstrument (const std::string& plugin) const
{
    const auto kind = impl->kinds.find (plugin);
    return kind != impl->kinds.end() && kind->second.first;
}

bool Host::letPluginBeLookedAt (const std::string& plugin, bool mayLook, std::string& problem)
{
    if (! impl->library.letLook (plugin, mayLook))
        return false;

    impl->library.save (problem);
    return true;
}

bool Host::keepPluginWords (const std::string& plugin, const std::optional<std::string>& whole, const std::map<std::string, std::string>& ofParameters, std::string& unknown, std::string& problem)
{
    if (! impl->library.say (plugin, whole, ofParameters, unknown))
        return false;

    impl->library.save (problem);
    return true;
}

bool Host::keepPluginLearned (const std::string& plugin, const nlohmann::json& learned, std::string& unknown, std::string& problem)
{
    if (! impl->library.learn (plugin, learned, unknown))
        return false;

    impl->library.save (problem);
    return true;
}

Result Host::pluginValues (const std::string& pluginId, std::vector<PluginValue>& into)
{
    const auto found = impl->live.outside.find (pluginId);

    if (impl->edit == nullptr || found == impl->live.outside.end())
        return Result::failed ("No third-party plugin with that id is in the song that is shown.");

    auto* instance = found->second->plugin != nullptr ? found->second->plugin->getAudioPluginInstance() : nullptr;

    if (instance == nullptr)
        return Result::failed (found->second->why);

    const Impl::Inside inside (found->second->mark);

    for (auto* parameter : instance->getParameters())
        into.push_back ({ profileIdOf (*parameter), static_cast<double> (parameter->getValue()), shownAt (*parameter, parameter->getValue()).toStdString() });

    return {};
}

Result Host::setPluginValues (const std::string& pluginId, const nlohmann::json& wanted, PluginChange& into)
{
    into = {};
    const auto refused = [&] (std::string code, std::string at, const std::string& why)
    {
        into.code = std::move (code);
        into.at = std::move (at);
        return Result::failed (why);
    };

    const auto found = impl->live.outside.find (pluginId);

    if (impl->edit == nullptr || found == impl->live.outside.end())
        return refused ("NOT_FOUND", "/pluginId", "No third-party plugin with that id is in the song that is shown.");

    auto& one = *found->second;
    auto* instance = one.plugin != nullptr ? one.plugin->getAudioPluginInstance() : nullptr;

    if (instance == nullptr)
        return refused ("UNSUPPORTED", "/pluginId", one.why);

    struct Move
    {
        juce::AudioProcessorParameter* parameter;
        float from, to;
    };

    std::vector<Move> moves;
    const Impl::Inside inside (one.mark);

    // All of them, or none: nothing is moved before each is known to have a place
    for (const auto& [id, value] : wanted.items())
    {
        juce::AudioProcessorParameter* parameter = nullptr;

        for (auto* candidate : instance->getParameters())
            if (profileIdOf (*candidate) == id)
                parameter = candidate;

        if (parameter == nullptr)
            return refused ("NOT_FOUND", "/parameters/" + id, "\"" + one.name + "\" has no parameter " + id + ". plugin.getParameters gives the ones it has.");

        // A parameter that only shows where it stands is moved to be read, and some plugins then only show the
        // new text after their next block of sound. That is waited for: until the text changes, and for 30 ms at
        // most, in which two blocks of most devices fit, for a place that reads the same as the one before.
        // On the clock the blocks themselves are counted, since a machine that is busy gives them late: two whole
        // ones, and half a second at most.
        const bool moved = showsOnlyWhereItStands (*parameter);
        const auto to = [&]
        {
            const PutBack putBack (*parameter);
            auto last = parameter->getText (parameter->getValue(), 100);
            const auto* clock = impl->clock.get();
            const auto afterMove = [parameter, last, clock] () mutable
            {
                const auto blocksAtMove = clock != nullptr ? clock->blocks.load() : 0;
                const auto enough = [&] (int waited)
                {
                    return clock != nullptr ? waited >= 500 || clock->blocks.load() >= blocksAtMove + 2 : waited >= 30;
                };

                for (int waited = 0; ! enough (waited); waited += 2)
                {
                    juce::Thread::sleep (2);

                    if (const auto now = parameter->getText (parameter->getValue(), 100); now != last)
                    {
                        last = now;
                        return;
                    }
                }
            };

            return valueFor (shownOf (*parameter, afterMove), value);
        }();

        if (! to.ok)
        {
            into.data = to.data;
            return refused ("INVALID", "/parameters/" + id, to.problem + (moved ? " This plugin only shows what a setting reads once sound has run through it, and it gets none while it is "
                                                                                  "bypassed, while its track is muted or silenced by another track's solo, or with no audio device running."
                                                                                : ""));
        }

        if (std::abs (to.value - parameter->getValue()) > 1.0e-6)
            moves.push_back ({ parameter, parameter->getValue(), static_cast<float> (to.value) });
    }

    if (moves.empty())
        return {};

    juce::MemoryBlock holds;
    instance->getStateInformation (holds);
    const auto was = hashOf (holds);

    const auto move = [&] (bool back)
    {
        for (const auto& each : moves)
        {
            each.parameter->beginChangeGesture();
            each.parameter->setValueNotifyingHost (back ? each.from : each.to);
            each.parameter->endChangeGesture();
        }
    };

    move (false);

    // A plugin takes a change into its settings with its next block of sound. That is waited for, half a second
    // at most; and then a little longer, for what the block after it brings.
    auto hash = was;

    for (int waited = 0; waited < 500 && hash == was; waited += 10)
    {
        juce::Thread::sleep (10);
        holds.reset();
        instance->getStateInformation (holds);
        hash = hashOf (holds);
    }

    if (hash == was)
    {
        // What the plugin shows the same for, before and after, it holds to be the same: a knob with a few places
        // asked for the place it is at. That is no change, and nothing is refused.
        // Read while each stands at its place: some plugins only show where a parameter stands.
        juce::StringArray there, back;

        for (const auto& each : moves)
            there.add (shownAt (*each.parameter, each.to));

        move (true);
        one.touched = false;

        for (const auto& each : moves)
            back.add (shownAt (*each.parameter, each.from));

        const bool sameShown = there == back;

        if (sameShown)
            return {};

        return refused ("UNSUPPORTED", "/parameters", "\"" + one.name + "\" did not take the change into its settings within half a second, so it could not be saved, and its parameters "
                                                      "were put back. A plugin takes a change with its next block of sound, and it gets none while it is bypassed, while its track is muted "
                                                      "or silenced by another track's solo, or with no audio device running.");
    }

    juce::Thread::sleep (60);
    holds.reset();
    instance->getStateInformation (holds);
    hash = hashOf (holds);

    const auto name = "plugin-state/" + pluginId + "-" + hash.toStdString() + ".bin";
    const auto file = impl->live.folder.getChildFile (juce::String (name));
    const auto there = file.existsAsFile() && file.getSize() == static_cast<juce::int64> (holds.getSize());

    if (! there && ! (file.getParentDirectory().createDirectory().wasOk() && file.replaceWithData (holds.getData(), holds.getSize())))
    {
        move (true);
        one.touched = false;
        return refused ("IO", "/pluginId", "The new settings of \"" + one.name + "\" could not be written to the project folder. Its parameters were put back.");
    }

    // They are the plugin's from now on: a project that says the same changes nothing
    one.held = hash;
    one.stateFile = name;
    one.touched = false;
    into.changed = true;
    into.file = name;
    into.bytes = static_cast<long long> (holds.getSize());

    for (const auto& each : moves)
        into.lines.push_back ((each.parameter->getName (200).trim() + ": " + shownAt (*each.parameter, each.parameter->getValue())).toStdString());

    return {};
}

Result Host::pokePlugin (const std::string& pluginId, int parameter, double value)
{
    auto* found = impl->parameterOf (pluginId, parameter);

    if (found == nullptr)
        return Result::failed ("No such parameter of a loaded third-party plugin.");

    found->beginChangeGesture();
    found->setValueNotifyingHost (static_cast<float> (value));
    found->endChangeGesture();
    return {};
}

Result Host::pluginParameter (const std::string& pluginId, int parameter, double& into)
{
    auto* found = impl->parameterOf (pluginId, parameter);

    if (found == nullptr)
        return Result::failed ("No such parameter of a loaded third-party plugin.");

    into = found->getValue();
    return {};
}

Result Host::insertPlugin (const std::string& id, PluginInfo& into)
{
    if (impl->edit == nullptr)
        return Result::failed ("Nothing is loaded.");

    for (const auto& description : impl->engine.getPluginManager().knownPluginList.getTypes())
    {
        if (description.createIdentifierString().toStdString() != id)
            continue;

        removePlugin();
        auto tracks = te::getAudioTracks (*impl->edit);
        auto created = impl->edit->getPluginCache().createNewPlugin (te::ExternalPlugin::xmlTypeName, description);
        juce::ReferenceCountedObjectPtr<te::ExternalPlugin> external (dynamic_cast<te::ExternalPlugin*> (created.get()));

        if (external == nullptr || tracks.isEmpty())
            return Result::failed ("The plugin could not be made.");

        if (external->getAudioPluginInstance() == nullptr)
        {
            const auto why = external->getLoadError();
            return Result::failed ("The plugin did not load" + (why.isEmpty() ? std::string (".") : ": " + why.toStdString()));
        }

        tracks.getFirst()->pluginList.insertPlugin (created, 0, nullptr);
        impl->plugin = external;
        into = infoOf (description);
        into.parameters = external->getNumAutomatableParameters();
        return {};
    }

    return Result::failed ("No scanned plugin has that id. Scan its folder first.");
}

Result Host::removePlugin()
{
    if (impl->plugin != nullptr)
    {
        impl->plugin->windowState->closeWindowExplicitly();
        impl->plugin->deleteFromParent();
        impl->plugin = nullptr;
    }

    return {};
}

Result Host::showPluginWindow (bool show, PluginWindow& into)
{
    if (impl->plugin == nullptr)
        return Result::failed ("No plugin is on the track.");

    auto& state = *impl->plugin->windowState;

    if (show)
        state.showWindowExplicitly();
    else
        state.closeWindowExplicitly();

    if (auto* window = state.pluginWindow.get())
    {
        into.showing = window->isShowing() && window->isOnDesktop() && window->getPeer() != nullptr;
        into.width = window->getWidth();
        into.height = window->getHeight();
        into.title = window->getName().toStdString();
    }

    if (show && ! into.showing)
        return Result::failed ("The plugin's window did not open.");

    return {};
}

void Host::onMeter (std::function<void (const Meter&)> callback)
{
    impl->meterCallback = std::move (callback);
}

void Host::pump (int milliseconds)
{
    juce::MessageManager::getInstance()->runDispatchLoopUntil (milliseconds);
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

bool Host::post (std::function<void()> job)
{
    return juce::MessageManager::callAsync (std::move (job));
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

void Host::sameSoundAgain (const std::filesystem::path& file)
{
    impl->seen.erase (fileOf (file).getFullPathName());
}

Result Host::readAudio (const std::filesystem::path& file, AudioData& into)
{
    double whole = 0;
    return readAudioStart (file, 0, into, whole);
}

Result Host::readAudioStart (const std::filesystem::path& file, double mostSeconds, AudioData& into, double& wholeSeconds)
{
    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    const auto in = fileOf (file);
    std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (in));

    if (reader == nullptr || reader->sampleRate <= 0)
        return Result::failed ("Can't read " + in.getFullPathName().toStdString() + " as audio.");

    const auto channels = static_cast<int> (reader->numChannels);
    wholeSeconds = static_cast<double> (reader->lengthInSamples) / reader->sampleRate;

    // Read in one piece, and counted in whole numbers of this size
    if (mostSeconds <= 0 && reader->lengthInSamples > std::numeric_limits<int>::max() / std::max (1, channels))
        return Result::failed (in.getFullPathName().toStdString() + " is too long to be read in one piece.");
    const auto frames = static_cast<int> (mostSeconds > 0 ? std::min (reader->lengthInSamples, static_cast<juce::int64> (mostSeconds * reader->sampleRate)) : reader->lengthInSamples);
    juce::AudioBuffer<float> buffer (channels, frames);
    reader->read (&buffer, 0, frames, 0, true, true);

    into.sampleRate = reader->sampleRate;
    into.channels = channels;
    into.samples.resize (static_cast<size_t> (channels) * static_cast<size_t> (frames));

    // A sample that is no number (a damaged file, a plugin's fault that was recorded) counts as silence: one of
    // them would stay in every filter that measures the sound after it
    for (int f = 0; f < frames; ++f)
        for (int c = 0; c < channels; ++c)
        {
            const auto sample = buffer.getSample (c, f);
            into.samples[static_cast<size_t> (f) * static_cast<size_t> (channels) + static_cast<size_t> (c)] = std::isfinite (sample) ? sample : 0.0f;
        }

    return {};
}

Result Host::weightedPower (const std::filesystem::path& file, std::vector<double>& tenths)
{
    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    const auto in = fileOf (file);
    std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (in));

    if (reader == nullptr)
        return Result::failed ("Can't read " + in.getFullPathName().toStdString() + " as audio.");

    // Left and right, or the one channel there is: what is beyond two is not counted in
    const auto channels = juce::jmin (2, static_cast<int> (reader->numChannels));
    WeightedPower power (channels, reader->sampleRate);
    const int piece = 1 << 15;
    juce::AudioBuffer<float> buffer (channels, piece);

    for (juce::int64 at = 0; at < reader->lengthInSamples; at += piece)
    {
        const auto now = static_cast<int> (std::min<juce::int64> (piece, reader->lengthInSamples - at));

        if (! reader->read (&buffer, 0, now, at, true, channels > 1))
            return Result::failed ("Reading " + in.getFullPathName().toStdString() + " stopped part of the way.");

        power.add (buffer.getArrayOfReadPointers(), now);
    }

    tenths = power.tenths();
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

Result Host::writeAudio (const std::filesystem::path& file, const AudioData& audio)
{
    const auto out = fileOf (file);
    const auto ending = out.getFileExtension().toLowerCase();
    std::unique_ptr<juce::AudioFormat> format;
    int bits = 24;

    if (ending == ".wav" || ending == ".wave")
        return writeWav (file, audio);

    if (ending == ".aif" || ending == ".aiff")
        format = std::make_unique<juce::AiffAudioFormat>();
    else if (ending == ".flac")
        format = std::make_unique<juce::FlacAudioFormat>();
    else if (ending == ".ogg")
    {
        format = std::make_unique<juce::OggVorbisAudioFormat>();
        bits = 32;
    }
    else
        return Result::failed ("The engine writes WAV, AIFF, FLAC and Ogg Vorbis.");

    out.deleteFile();
    auto stream = out.createOutputStream();

    if (stream == nullptr)
        return Result::failed ("Can't write " + out.getFullPathName().toStdString() + ".");

    const int quality = ending == ".ogg" ? format->getQualityOptions().size() - 1 : 0;   // the best Ogg there is
    std::unique_ptr<juce::AudioFormatWriter> writer (format->createWriterFor (stream.get(), audio.sampleRate, static_cast<unsigned int> (audio.channels), bits, {}, quality));

    if (writer == nullptr)
        return Result::failed ("Can't write " + out.getFileName().toStdString() + " with these settings.");

    stream.release();   // the writer owns it now
    const auto frames = static_cast<int> (audio.frames());
    juce::AudioBuffer<float> buffer (audio.channels, frames);

    for (int f = 0; f < frames; ++f)
        for (int c = 0; c < audio.channels; ++c)
            buffer.setSample (c, f, audio.samples[static_cast<size_t> (f) * static_cast<size_t> (audio.channels) + static_cast<size_t> (c)]);

    if (! writer->writeFromAudioSampleBuffer (buffer, 0, frames))
        return Result::failed ("Writing " + out.getFileName().toStdString() + " failed.");

    return {};
}

} // namespace gk
