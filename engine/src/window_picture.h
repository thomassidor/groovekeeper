// The pixels of a window as the system has them drawn: for a picture of a third-party plugin's own window, which
// the plugin draws itself, in a window inside the engine's, where JUCE can't see what is drawn.
//
// Kept apart from the host because it needs the system's own headers, which do not sit well beside JUCE's.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace gk
{

/// Top row first, four bytes a pixel: blue, green, red, and one that is not used.
struct WindowPixels
{
    int width = 0, height = 0;
    std::vector<std::uint8_t> bgrx;
};

/// What is drawn inside a window now, with the windows inside it. `nativeHandle` is an HWND on Windows and an X11
/// window id on Linux. The window has to be open. false, with why, when it can't be taken; on macOS always.
bool takeWindowPixels (void* nativeHandle, WindowPixels& into, std::string& why);

/// Puts a window behind every other window on the screen, without giving it the keys: for a window that a test
/// opens on a computer somebody is working at. It stays on the screen, where the system keeps it drawn, so a picture
/// of it can still be taken. On Windows only; elsewhere it does nothing.
void putWindowBehindAll (void* nativeHandle);

} // namespace gk
