// For finding a fault: the last things that went over the link, with their times. Only kept when the environment
// says GK_TEST_DOOR=1, which the app's tests set; otherwise nothing is kept and nothing is handed out.
#pragma once

#include <chrono>
#include <cstdlib>
#include <deque>
#include <mutex>
#include <string>
#include <vector>

namespace gk
{

class Trace
{
public:
    static Trace& the()
    {
        static Trace one;
        return one;
    }

    bool on() const { return enabled; }

    void note (std::string what)
    {
        if (! enabled)
            return;

        const auto ms = std::chrono::duration_cast<std::chrono::milliseconds> (std::chrono::steady_clock::now() - started).count();
        const std::lock_guard<std::mutex> lock (mutex);
        lines.push_back (std::to_string (ms) + " " + std::move (what));

        if (lines.size() > 400)
            lines.pop_front();
    }

    /// The last lines, oldest first, each with the milliseconds since the engine started.
    std::vector<std::string> last (std::size_t count)
    {
        const std::lock_guard<std::mutex> lock (mutex);
        const auto from = lines.size() > count ? lines.size() - count : 0;
        return { lines.begin() + static_cast<std::ptrdiff_t> (from), lines.end() };
    }

    /// The start of a message, enough to see its id and its method.
    static std::string head (const std::string& message)
    {
        return message.substr (0, 70);
    }

private:
    Trace()
    {
        const char* door = std::getenv ("GK_TEST_DOOR");
        enabled = door != nullptr && std::string (door) == "1";
    }

    bool enabled = false;
    std::chrono::steady_clock::time_point started = std::chrono::steady_clock::now();
    std::mutex mutex;
    std::deque<std::string> lines;
};

} // namespace gk
