#pragma once

namespace gk
{

/**
    Asks macOS to wake this program's timers on time, for as long as the object lives.

    macOS lets the timers of a program that shows nothing run late, to save power. An audio engine sends levels 20
    times a second and, without a sound card, counts time itself: on a test Mac the 20 levels a second came as 7.
    Does nothing on other systems.
*/
class ExactTimers
{
public:
    ExactTimers();
    ~ExactTimers();

    ExactTimers (const ExactTimers&) = delete;
    ExactTimers& operator= (const ExactTimers&) = delete;

private:
    void* activity = nullptr;
};

} // namespace gk
