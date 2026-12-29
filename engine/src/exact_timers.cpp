#include "exact_timers.h"

#if defined (__APPLE__)

// Foundation's NSProcessInfo is Objective-C. It is called through the Objective-C runtime's C functions here, so
// that this stays a C++ file like the rest of the engine.
#include <CoreFoundation/CoreFoundation.h>
#include <cstdint>
#include <objc/message.h>
#include <objc/runtime.h>

namespace gk
{

ExactTimers::ExactTimers()
{
    // From NSProcessInfo.h: NSActivityUserInitiatedAllowingIdleSystemSleep, which keeps "App Nap" away, and
    // NSActivityLatencyCritical, which asks for timers to be woken on time.
    const std::uint64_t userInitiatedAllowingIdleSystemSleep = 0x00FFFFFFULL & ~(1ULL << 20);
    const std::uint64_t latencyCritical = 0xFF00000000ULL;

    const Class processInfo = objc_getClass ("NSProcessInfo");

    if (processInfo == nullptr)
        return;

    const auto plain = reinterpret_cast<id (*) (id, SEL)> (objc_msgSend);
    const auto begin = reinterpret_cast<id (*) (id, SEL, std::uint64_t, CFStringRef)> (objc_msgSend);

    const id info = plain (reinterpret_cast<id> (processInfo), sel_registerName ("processInfo"));

    if (info == nullptr)
        return;

    const id token = begin (info, sel_registerName ("beginActivityWithOptions:reason:"),
                            userInitiatedAllowingIdleSystemSleep | latencyCritical, CFSTR ("Plays and measures audio"));

    if (token != nullptr)
        activity = plain (token, sel_registerName ("retain"));
}

ExactTimers::~ExactTimers()
{
    if (activity == nullptr)
        return;

    const id token = static_cast<id> (activity);
    const Class processInfo = objc_getClass ("NSProcessInfo");
    const auto plain = reinterpret_cast<id (*) (id, SEL)> (objc_msgSend);

    if (processInfo != nullptr)
        if (const id info = plain (reinterpret_cast<id> (processInfo), sel_registerName ("processInfo")))
            reinterpret_cast<void (*) (id, SEL, id)> (objc_msgSend) (info, sel_registerName ("endActivity:"), token);

    reinterpret_cast<void (*) (id, SEL)> (objc_msgSend) (token, sel_registerName ("release"));
}

} // namespace gk

#else

namespace gk
{
ExactTimers::ExactTimers() = default;
ExactTimers::~ExactTimers() = default;
} // namespace gk

#endif
