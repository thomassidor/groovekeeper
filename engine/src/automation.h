// Automation as the engine plays it: one lane's points, in seconds, with straight lines between them.
//
// In the project a lane's points are in beats (see AutomationLane in the protocol). Here they are in seconds, worked
// out through the project's tempo map. A line that is straight in beats has a bend in seconds wherever the tempo
// changes under it, so a point is put there: after that every line is straight in seconds too.
//
// Nothing here knows JUCE or Tracktion.
#pragma once

#include <nlohmann/json.hpp>

#include <cstddef>
#include <vector>

namespace gk
{

class Timeline;

class Lane
{
public:
    struct Point { double seconds, value; };

    Lane() = default;
    explicit Lane (std::vector<Point> inSeconds) : all (std::move (inSeconds)) {}
    /// From the "points" of a lane of the project.
    Lane (const nlohmann::json& points, const Timeline&);

    bool empty() const { return all.empty(); }
    const std::vector<Point>& points() const { return all; }

    /// The value at a time. Before the first point it is that point's, after the last one the last's. At a jump
    /// (two points at one time) it is the later one's.
    double at (double seconds) const;
    /// The same, for reading on from where the last reading was: `near` is kept by the caller, 0 to begin with.
    /// It takes no memory and does not wait: this is the one the audio thread uses.
    double at (double seconds, std::size_t& near) const;

private:
    std::vector<Point> all;
};

/// true if a parameter of an effect (a row of its table in the protocol) can be automated: a number that takes
/// every value from its lowest to its highest, and is not marked as one that can't.
bool canBeAutomated (const nlohmann::json& parameter);

} // namespace gk
