#include "outline.h"

#include <juce_audio_formats/juce_audio_formats.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <fstream>
#include <map>
#include <mutex>
#include <set>
#include <thread>

namespace gk
{

namespace
{
    // The kept file: "GKO2", how many levels a second, how many levels, and the levels. ("GKO1" had the levels
    // on a straight scale: such a file is not read, and is made anew.)
    constexpr char magic[4] = { 'G', 'K', 'O', '2' };
    constexpr std::size_t headerBytes = 12;

    juce::File fileOf (const std::filesystem::path& path)
    {
        const auto utf8 = std::filesystem::absolute (path).u8string();
        return juce::File (juce::String::fromUTF8 (reinterpret_cast<const char*> (utf8.data()), static_cast<int> (utf8.size())));
    }

    bool readKept (const std::filesystem::path& kept, std::vector<std::uint8_t>& levels)
    {
        std::ifstream in (kept, std::ios::binary);

        if (! in)
            return false;

        char header[headerBytes];
        in.read (header, headerBytes);

        if (in.gcount() != static_cast<std::streamsize> (headerBytes) || std::memcmp (header, magic, 4) != 0)
            return false;

        std::uint32_t rate = 0, count = 0;
        std::memcpy (&rate, header + 4, 4);
        std::memcpy (&count, header + 8, 4);

        if (rate != static_cast<std::uint32_t> (Outlines::perSecond) || count > 50u * 60u * 60u * 24u)
            return false;

        levels.resize (count);
        in.read (reinterpret_cast<char*> (levels.data()), static_cast<std::streamsize> (count));
        return in.gcount() == static_cast<std::streamsize> (count) && in.peek() == std::ifstream::traits_type::eof();
    }

    // Written under another name first: a file with the kept name is always a whole one
    bool writeKept (const std::filesystem::path& kept, const std::vector<std::uint8_t>& levels)
    {
        std::error_code failed;
        std::filesystem::create_directories (kept.parent_path(), failed);
        auto part = kept;
        part += ".part";

        {
            std::ofstream out (part, std::ios::binary | std::ios::trunc);
            const auto rate = static_cast<std::uint32_t> (Outlines::perSecond), count = static_cast<std::uint32_t> (levels.size());
            out.write (magic, 4);
            out.write (reinterpret_cast<const char*> (&rate), 4);
            out.write (reinterpret_cast<const char*> (&count), 4);
            out.write (reinterpret_cast<const char*> (levels.data()), static_cast<std::streamsize> (levels.size()));

            if (! out)
                return false;
        }

        std::filesystem::rename (part, kept, failed);
        return ! failed;
    }

    std::string make (const std::filesystem::path& audio, std::vector<std::uint8_t>& levels, const std::atomic<bool>& giveUp)
    {
        juce::AudioFormatManager formats;
        formats.registerBasicFormats();
        const auto in = fileOf (audio);
        std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (in));

        if (reader == nullptr || reader->sampleRate <= 0)
            return "Can't read " + in.getFullPathName().toStdString() + " as audio.";

        const auto channels = std::min (2, static_cast<int> (reader->numChannels));
        const auto frames = static_cast<long long> (reader->lengthInSamples);
        const auto perLevel = reader->sampleRate / Outlines::perSecond;
        levels.assign (static_cast<std::size_t> (std::ceil (static_cast<double> (frames) / perLevel)), 0);
        const int piece = 1 << 15;
        juce::AudioBuffer<float> buffer (std::max (1, channels), piece);

        for (long long at = 0; at < frames; at += piece)
        {
            if (giveUp.load())
                return "Given up.";

            const auto now = static_cast<int> (std::min<long long> (piece, frames - at));

            if (! reader->read (&buffer, 0, now, at, true, channels > 1))
                return "Reading " + in.getFullPathName().toStdString() + " stopped part of the way.";

            for (int f = 0; f < now; ++f)
            {
                auto level = std::abs (buffer.getSample (0, f));

                if (channels > 1)
                    level = std::max (level, std::abs (buffer.getSample (1, f)));

                const auto index = std::min (levels.size() - 1, static_cast<std::size_t> (static_cast<double> (at + f) / perLevel));
                levels[index] = std::max (levels[index], Outlines::byteOf (level));
            }
        }

        return {};
    }
}

struct Outlines::Impl
{
    struct Work
    {
        std::filesystem::path audio, kept;
    };

    Impl()
    {
        thread = std::thread ([this]
        {
            for (;;)
            {
                Work work;

                {
                    std::unique_lock lock (mutex);
                    news.wait (lock, [this] { return over || ! waiting.empty(); });

                    if (over)
                        return;

                    work = waiting.front();
                }

                std::vector<std::uint8_t> levels;
                auto error = make (work.audio, levels, giveUp);

                if (error.empty() && ! writeKept (work.kept, levels))
                    error = "Can't keep the outline in " + work.kept.string() + ".";

                {
                    std::lock_guard lock (mutex);
                    waiting.pop_front();
                    asked.erase (work.kept);

                    if (error.empty())
                        ++made;
                    else if (! giveUp.load())
                        failed[work.kept] = { error, stampOf (work.audio) };
                }

                news.notify_all();
            }
        });
    }

    ~Impl()
    {
        {
            std::lock_guard lock (mutex);
            over = true;
            giveUp = true;
        }

        news.notify_all();
        thread.join();
    }

    std::mutex mutex;
    std::condition_variable news;
    std::deque<Work> waiting;
    std::set<std::filesystem::path> asked;
    // Why no outline could be made of a file, and the file as it was then: one that has changed since, or is
    // there now, is tried again
    std::map<std::filesystem::path, std::pair<std::string, std::string>> failed;

    static std::string stampOf (const std::filesystem::path& audio)
    {
        std::error_code problem;
        const auto size = std::filesystem::file_size (audio, problem);

        if (problem)
            return "none";

        const auto time = std::filesystem::last_write_time (audio, problem);
        return std::to_string (size) + "/" + (problem ? std::string ("?") : std::to_string (static_cast<long long> (time.time_since_epoch().count())));   // a wider number on macOS, which to_string does not take
    }
    int made = 0;
    bool over = false;
    std::atomic<bool> giveUp { false };
    std::thread thread;   // last: it uses the others
};

// Rounded up, so that only silence is 0
std::uint8_t Outlines::byteOf (float level)
{
    if (! (level > 0.0f))
        return 0;

    const auto steps = std::ceil (255.0 + 20.0 * std::log10 (static_cast<double> (level)) * 255.0 / rangeDb);
    return static_cast<std::uint8_t> (std::clamp (steps, 1.0, 255.0));
}

Outlines::Outlines() : impl (std::make_unique<Impl>()) {}
Outlines::~Outlines() = default;

Outline Outlines::of (const std::filesystem::path& audio, const std::filesystem::path& kept)
{
    Outline outline;

    {
        std::lock_guard lock (impl->mutex);

        if (const auto found = impl->failed.find (kept); found != impl->failed.end())
        {
            if (found->second.second == Impl::stampOf (audio))
            {
                outline.error = found->second.first;
                return outline;
            }

            impl->failed.erase (found);
        }

        if (impl->asked.count (kept) > 0)
            return outline;
    }

    if (readKept (kept, outline.levels))
    {
        outline.ready = true;
        return outline;
    }

    outline.levels.clear();

    {
        std::lock_guard lock (impl->mutex);

        if (impl->asked.insert (kept).second)
            impl->waiting.push_back ({ audio, kept });
    }

    impl->news.notify_all();
    return outline;
}

void Outlines::wait()
{
    std::unique_lock lock (impl->mutex);
    impl->news.wait (lock, [this] { return impl->waiting.empty(); });
}

int Outlines::made() const
{
    std::lock_guard lock (impl->mutex);
    return impl->made;
}

} // namespace gk
