#include "window_picture.h"

#if defined (_WIN32)

#ifndef WIN32_LEAN_AND_MEAN
 #define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
 #define NOMINMAX
#endif
#include <windows.h>

#include <cstring>

namespace gk
{

bool takeWindowPixels (void* nativeHandle, WindowPixels& into, std::string& why)
{
    into = {};
    const auto window = static_cast<HWND> (nativeHandle);

    if (window == nullptr || ! IsWindow (window) || ! IsWindowVisible (window) || IsIconic (window))
    {
        why = "The window is not open.";
        return false;
    }

    RECT inside {};
    GetClientRect (window, &inside);
    const int width = inside.right - inside.left, height = inside.bottom - inside.top;

    if (width <= 0 || height <= 0 || width > 16384 || height > 16384)
    {
        why = "The window has no size that a picture can have.";
        return false;
    }

    const HDC screen = GetDC (nullptr);
    const HDC memory = CreateCompatibleDC (screen);

    BITMAPINFO form {};
    form.bmiHeader.biSize = sizeof (BITMAPINFOHEADER);
    form.bmiHeader.biWidth = width;
    form.bmiHeader.biHeight = -height;   // top row first
    form.bmiHeader.biPlanes = 1;
    form.bmiHeader.biBitCount = 32;
    form.bmiHeader.biCompression = BI_RGB;

    void* bits = nullptr;
    const HBITMAP bitmap = CreateDIBSection (screen, &form, DIB_RGB_COLORS, &bits, nullptr, 0);
    bool taken = false;

    if (memory != nullptr && bitmap != nullptr && bits != nullptr)
    {
        const HGDIOBJ before = SelectObject (memory, bitmap);

        // With "render full content" the system hands over what it has composed for the window, which is the only
        // way to what a plugin draws through the graphics card. Without it, the window is asked to paint itself.
        const UINT fullContent = 0x00000002;   // PW_RENDERFULLCONTENT, since Windows 8.1
        taken = PrintWindow (window, memory, PW_CLIENTONLY | fullContent) != 0 || PrintWindow (window, memory, PW_CLIENTONLY) != 0;
        GdiFlush();

        if (taken)
        {
            into.width = width;
            into.height = height;
            into.bgrx.resize (static_cast<std::size_t> (width) * static_cast<std::size_t> (height) * 4);
            std::memcpy (into.bgrx.data(), bits, into.bgrx.size());
        }

        SelectObject (memory, before);
    }

    if (bitmap != nullptr)
        DeleteObject (bitmap);

    if (memory != nullptr)
        DeleteDC (memory);

    ReleaseDC (nullptr, screen);

    if (! taken)
        why = "Windows did not hand over what is drawn in the window.";

    return taken;
}

void putWindowBehindAll (void* nativeHandle)
{
    if (const auto window = static_cast<HWND> (nativeHandle); window != nullptr && IsWindow (window))
        SetWindowPos (window, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
}

} // namespace gk

#elif defined (__linux__)

#include <dlfcn.h>

#include <X11/Xlib.h>
#include <X11/Xutil.h>

#include <cstdint>

namespace gk
{

namespace
{
    // How far a colour's bits sit from the right, and how many there are, from its mask
    struct Channel
    {
        explicit Channel (unsigned long mask)
        {
            if (mask == 0)
                return;

            while ((mask & 1ul) == 0) { mask >>= 1; ++shift; }
            while ((mask & 1ul) != 0) { mask >>= 1; ++bits; }
        }

        std::uint8_t of (unsigned long pixel) const
        {
            if (bits == 0)
                return 0;

            const auto value = (pixel >> shift) & ((1ul << bits) - 1ul);
            return static_cast<std::uint8_t> (bits >= 8 ? value >> (bits - 8) : value << (8 - bits));
        }

        int shift = 0, bits = 0;
    };
}

bool takeWindowPixels (void* nativeHandle, WindowPixels& into, std::string& why)
{
    into = {};

    // JUCE loads Xlib at run time and links nothing of it, so the same is done here
    void* const xlib = dlopen ("libX11.so.6", RTLD_NOW | RTLD_GLOBAL);

    if (xlib == nullptr)
    {
        why = "This system draws its windows in a way a picture can't be taken of here (no X11).";
        return false;
    }

   #define GK_XLIB(name) const auto name##_ = reinterpret_cast<decltype (&::name)> (dlsym (xlib, #name))
    GK_XLIB (XOpenDisplay);
    GK_XLIB (XCloseDisplay);
    GK_XLIB (XSync);
    GK_XLIB (XGetWindowAttributes);
    GK_XLIB (XTranslateCoordinates);
    GK_XLIB (XGetImage);
   #undef GK_XLIB

    if (XOpenDisplay_ == nullptr || XCloseDisplay_ == nullptr || XSync_ == nullptr || XGetWindowAttributes_ == nullptr
        || XTranslateCoordinates_ == nullptr || XGetImage_ == nullptr)
    {
        why = "This system's X11 lacks what taking a picture needs.";
        return false;
    }

    // A connection of its own: the one JUCE holds is JUCE's
    Display* const display = XOpenDisplay_ (nullptr);

    if (display == nullptr)
    {
        why = "No display could be reached to take the picture from.";
        return false;
    }

    const auto window = static_cast<Window> (reinterpret_cast<std::uintptr_t> (nativeHandle));
    bool taken = false;
    XSync_ (display, False);

    XWindowAttributes its {}, roots {};
    int left = 0, top = 0;
    Window under = 0;

    if (window == 0 || XGetWindowAttributes_ (display, window, &its) == 0 || its.map_state != IsViewable)
        why = "The window is not open.";
    else if (its.width <= 0 || its.height <= 0 || its.width > 16384 || its.height > 16384)
        why = "The window has no size that a picture can have.";
    else if (XGetWindowAttributes_ (display, its.root, &roots) == 0
             || XTranslateCoordinates_ (display, window, its.root, 0, 0, &left, &top, &under) == 0)
        why = "Where the window is on the screen could not be found.";
    else if (left < 0 || top < 0 || left + its.width > roots.width || top + its.height > roots.height)
        // X11 hands over only what is on the screen, and half a picture would be read as the whole of it
        why = "A part of the window is off the screen, and only what is on the screen can be taken.";
    else if (XImage* const image = XGetImage_ (display, window, 0, 0, static_cast<unsigned int> (its.width), static_cast<unsigned int> (its.height), AllPlanes, ZPixmap))
    {
        const Channel red (image->red_mask), green (image->green_mask), blue (image->blue_mask);
        into.width = its.width;
        into.height = its.height;
        into.bgrx.resize (static_cast<std::size_t> (its.width) * static_cast<std::size_t> (its.height) * 4);
        auto* out = into.bgrx.data();

        for (int y = 0; y < its.height; ++y)
            for (int x = 0; x < its.width; ++x)
            {
                const unsigned long pixel = XGetPixel (image, x, y);
                *out++ = blue.of (pixel);
                *out++ = green.of (pixel);
                *out++ = red.of (pixel);
                *out++ = 255;
            }

        XDestroyImage (image);
        taken = true;
    }
    else
        why = "The display did not hand over what is drawn in the window.";

    XCloseDisplay_ (display);
    return taken;
}

void putWindowBehindAll (void*) {}

} // namespace gk

#else

namespace gk
{

bool takeWindowPixels (void*, WindowPixels& into, std::string& why)
{
    into = {};
    why = "Taking a picture of a plugin's window is not built for this system yet.";
    return false;
}

void putWindowBehindAll (void*) {}

} // namespace gk

#endif
