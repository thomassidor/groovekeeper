#include "glitch.h"

#include "delay.h"

#include <algorithm>
#include <cmath>

namespace gk
{

void Glitch::set (const Parameters& p)
{
    const auto& what = p.choice ("mode");
    mode = what == "tapeStop" ? Mode::tapeStop : what == "crush" ? Mode::crush : Mode::repeat;
    const auto quarters = Delay::quarterNotes (p.choice ("slice"));
    sliceQuarters = quarters > 0 ? quarters : 0.25;
    stopBeats = p.number ("stopBeats");
    bits = p.number ("bits");
    holdHz = p.number ("holdHz");
    on = p.number ("on") >= 0.5;
}

void Glitch::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    kept.resize (static_cast<std::size_t> (std::max (0, channels)));
    late.resize (kept.size());
    plain.resize (kept.size());
    const auto length = static_cast<std::size_t> (std::ceil (longestSeconds * std::max (0.0, rate))) + 2;
    fadeFrames = std::max<long long> (1, std::llround (fadeMs / 1000.0 * rate));

    for (auto& channel : kept)
        channel.assign (length, 0.0f);

    for (auto& channel : late)
        channel.assign (static_cast<std::size_t> (fadeFrames), 0.0f);

    for (auto& channel : plain)
        channel.assign (static_cast<std::size_t> (fadeFrames), 0.0f);

    reset();
}

void Glitch::reset()
{
    since = -1;
    // What comes first after a reset is a beginning, if it is on: the song was started, or moved to another place
    was = false;
    rolling = true;
    read = 0;
    phase = 1;
    held[0] = held[1] = 0;
    lateAt = 0;

    for (auto& channel : late)
        std::fill (channel.begin(), channel.end(), 0.0f);

    for (auto& channel : plain)
        std::fill (channel.begin(), channel.end(), 0.0f);
}

void Glitch::song (bool playing, bool goesOn)
{
    rolling = playing;

    if (playing && ! goesOn)
    {
        // Another place in the song: what is on its way out is from the old one, and if it is on it begins here
        was = false;
        since = -1;

        for (auto& channel : late)
            std::fill (channel.begin(), channel.end(), 0.0f);

        for (auto& channel : plain)
            std::fill (channel.begin(), channel.end(), 0.0f);
    }
}

void Glitch::tempo (double now)
{
    if (now > 0)
        bpm = now;
}

void Glitch::process (float* const* channels, int count, int frames)
{
    const auto used = std::min<std::size_t> ({ static_cast<std::size_t> (std::max (0, count)), kept.size(), 2 });

    if (used == 0 || rate <= 0)
        return;

    const auto room = static_cast<long long> (kept[0].size()) - 2;
    const auto step = 2.0 / std::pow (2.0, bits);
    const auto lateFrames = late[0].size();
    const auto on = this->on && rolling;

    for (int i = 0; i < frames; ++i)
    {
        // Something that is no number is not kept, or it would be repeated
        for (std::size_t c = 0; c < used; ++c)
            if (! std::isfinite (channels[c][i]))
                channels[c][i] = 0.0f;

        if (on && ! was)
        {
            // It comes on: a beginning
            since = 0;
            read = 0;
            phase = 1;
            const auto beat = 60.0 / bpm * rate;
            sliceFrames = std::clamp<long long> (std::llround (sliceQuarters * beat), 4 * fadeFrames, room);
            stopFrames = std::clamp<long long> (std::llround (stopBeats * beat), 4 * fadeFrames, 2 * room);
        }
        else if (! on && was)
        {
            // It goes off: from this sample on the sound itself comes out. The 2 ms before it are still on their
            // way out: there what was made fades into the sound, which is whole where this sample comes.
            since = -1;

            for (long long back = 1; back <= fadeFrames; ++back)
            {
                const auto at = (lateAt + lateFrames - static_cast<std::size_t> (back)) % lateFrames;
                const auto ofMade = static_cast<double> (back - 1) / static_cast<double> (fadeFrames);

                for (std::size_t c = 0; c < used; ++c)
                    late[c][at] = static_cast<float> (ofMade * late[c][at] + (1.0 - ofMade) * plain[c][at]);
            }
        }

        was = on;
        // What is made of this sample, for each side. It comes out 2 ms later.
        double made[2] = { 0.0, 0.0 };

        if (! on)
        {
            for (std::size_t c = 0; c < used; ++c)
                made[c] = channels[c][i];
        }
        else if (mode == Mode::crush)
        {
            // The crush is the sound itself, coarser
            // (Silence rounds to silence: when nothing goes in, nothing is held for longer than one hold)
            phase += std::min (1.0, holdHz / rate);

            if (phase >= 1.0)
            {
                phase -= 1.0;

                for (std::size_t c = 0; c < used; ++c)
                    held[c] = std::round (static_cast<double> (channels[c][i]) / step) * step;
            }

            for (std::size_t c = 0; c < used; ++c)
                made[c] = held[c];
        }
        else if (mode == Mode::repeat)
        {
            const auto at = since % sliceFrames;
            // Each pass fades out at its end; each but the first fades in, too
            auto gain = std::min (1.0, static_cast<double> (sliceFrames - at) / static_cast<double> (fadeFrames));

            if (since >= sliceFrames)
                gain = std::min (gain, static_cast<double> (at + 1) / static_cast<double> (fadeFrames));

            for (std::size_t c = 0; c < used; ++c)
            {
                if (since < sliceFrames)
                    kept[c][static_cast<std::size_t> (at)] = channels[c][i];

                made[c] = gain * kept[c][static_cast<std::size_t> (at)];
            }

            ++since;
        }
        else
        {
            // The tape: what goes in is kept, and read at a speed that falls from 1 to 0
            const auto speed = std::max (0.0, 1.0 - static_cast<double> (since) / static_cast<double> (stopFrames));

            for (std::size_t c = 0; c < used; ++c)
            {
                if (since < room)
                    kept[c][static_cast<std::size_t> (since)] = channels[c][i];

                if (speed <= 0.0)
                    continue;

                const auto whole = static_cast<std::size_t> (read);
                const auto part = read - static_cast<double> (whole);
                // Never ahead of what has gone in: the tape is slower than the sound
                const auto next = std::min (whole + 1, static_cast<std::size_t> (std::min (since, room - 1)));
                const auto value = (1.0 - part) * kept[c][whole] + part * kept[c][next];
                // Nearly still, it fades: a tape that creeps is a thump, and the last of it a click
                made[c] = std::min (1.0, speed / 0.1) * value;
            }

            read += speed;

            // Standing still it stays there: the count does not run on for as long as the song does
            if (since < stopFrames)
                ++since;
        }

        // Out comes what was made 2 ms ago
        for (std::size_t c = 0; c < used; ++c)
        {
            const auto out = late[c][lateAt];
            late[c][lateAt] = static_cast<float> (made[c]);
            plain[c][lateAt] = channels[c][i];
            channels[c][i] = out;
        }

        lateAt = (lateAt + 1) % lateFrames;
    }
}

} // namespace gk
