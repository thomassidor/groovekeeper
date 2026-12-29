#include "automation.h"

#include "project_commands.h"

#include <algorithm>

namespace gk
{

Lane::Lane (const nlohmann::json& points, const Timeline& timeline)
{
    const auto changes = timeline.changes();
    bool first = true;
    double beatBefore = 0, valueBefore = 0;

    for (const auto& point : points)
    {
        const auto beat = point.at ("beat").get<double>(), value = point.at ("value").get<double>();

        // Where the tempo changes under the line from the point before: a point on the line, at that beat
        if (! first && beat > beatBefore)
            for (const auto change : changes)
                if (change > beatBefore && change < beat)
                    all.push_back ({ timeline.secondsAt (change), valueBefore + (value - valueBefore) * (change - beatBefore) / (beat - beatBefore) });

        all.push_back ({ timeline.secondsAt (beat), value });
        beatBefore = beat;
        valueBefore = value;
        first = false;
    }
}

double Lane::at (double seconds) const
{
    std::size_t near = 0;
    return at (seconds, near);
}

double Lane::at (double seconds, std::size_t& near) const
{
    if (all.empty())
        return 0.0;

    const auto last = all.size() - 1;
    near = std::min (near, last);

    // `near` is the last point at or before the time: a step back if the time went back, steps on while the next
    // point has been reached. Played from start to end that is one step at the most.
    if (all[near].seconds > seconds)
    {
        if (near > 16)
            near = static_cast<std::size_t> (std::upper_bound (all.begin(), all.begin() + static_cast<std::ptrdiff_t> (near), seconds,
                                                              [] (double time, const Point& point) { return time < point.seconds; }) - all.begin());

        while (near > 0 && all[near].seconds > seconds)
            --near;
    }

    while (near < last && all[near + 1].seconds <= seconds)
        ++near;

    const auto& here = all[near];

    if (seconds <= here.seconds || near == last)
        return here.value;

    const auto& next = all[near + 1];
    return here.value + (next.value - here.value) * (seconds - here.seconds) / (next.seconds - here.seconds);
}

bool canBeAutomated (const nlohmann::json& parameter)
{
    return parameter.value ("kind", std::string()) == "number" && ! parameter.contains ("values") && parameter.value ("automatable", true);
}

} // namespace gk
