#include "host.h"

#include <tracktion_engine/tracktion_engine.h>

#include <map>
#include <utility>

namespace te = tracktion;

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
        // No sound card is opened until something asks for playback: rendering needs none, and CI has none.
        bool autoInitialiseDeviceManager() override { return false; }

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

struct Host::Impl
{
    juce::ScopedJuceInitialiser_GUI juce;
    te::Engine engine { "Groovekeeper", std::make_unique<NoUi>(), std::make_unique<Behaviour>() };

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

Host::Host() : impl (std::make_unique<Impl>()) {}
Host::~Host() = default;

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
