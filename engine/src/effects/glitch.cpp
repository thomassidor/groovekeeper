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
}

void Glitch::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    kept.resize (static_cast<std::size_t> (std::max (0, channels)));
    late.resize (kept.size());
    const auto length = static_cast<std::size_t> (std::ceil (longestSeconds * std::max (0.0, rate))) + 2;
    fadeFrames = std::max<long long> (1, std::llround (fadeMs / 1000.0 * rate));
    waitFrames = fadeFrames;

    for (auto& channel : kept)
        channel.assign (length, 0.0f);

    for (auto& channel : late)
        channel.assign (static_cast<std::size_t> (2 * fadeFrames), 0.0f);

    reset();
}

void Glitch::reset()
{
    since = -1;
    // What comes first after a reset is a beginning: the song was started, or moved to another place
    quiet = waitFrames;
    read = 0;
    phase = 1;
    held[0] = held[1] = 0;
    lateAt = 0;
    fadeLeft = 0;

    for (auto& channel : late)
        std::fill (channel.begin(), channel.end(), 0.0f);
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

    for (int i = 0; i < frames; ++i)
    {
        bool sounding = false;

        for (std::size_t c = 0; c < used; ++c)
        {
            // Something that is no number is not kept, or it would be repeated
            if (! std::isfinite (channels[c][i]))
                channels[c][i] = 0.0f;

            sounding = sounding || std::abs (channels[c][i]) > silence;
        }

        const auto before = quiet;
        quiet = sounding ? 0 : quiet + 1;
        bool ended = false;
        // What is made of this sample, for each side. It comes out 4 ms later.
        double made[2] = { 0.0, 0.0 };

        if (mode == Mode::crush)
        {
            // The crush is the sound itself, coarser: no beginning and no end
            // (Silence rounds to silence: when nothing goes in any more, nothing is held for longer than one hold)
            phase += std::min (1.0, holdHz / rate);

            if (phase >= 1.0)
            {
                phase -= 1.0;

                for (std::size_t c = 0; c < used; ++c)
                    held[c] = std::round (static_cast<double> (channels[c][i]) / step) * step;
            }

            for (std::size_t c = 0; c < used; ++c)
                made[c] = held[c];

            since = -1;
        }
        else
        {
            if (since >= 0 && mode == Mode::repeat && quiet >= waitFrames)
            {
                // The sound that went in is over, and so is the repeat: it ended where the silence began. What was
                // made since then is taken back, and the 2 ms before it, which are still on their way out, fade.
                since = -1;
                fadeLeft = fadeFrames;
                ended = true;

                for (std::size_t c = 0; c < used; ++c)
                    for (long long back = 1; back < waitFrames; ++back)
                        late[c][(lateAt + lateFrames - static_cast<std::size_t> (back)) % lateFrames] = 0.0f;
            }
            else if (since >= stopFrames && mode == Mode::tapeStop && quiet >= waitFrames)
            {
                // The tape stood still, and what went in has ended: the next sound is a new beginning
                since = -1;
            }
            else if (since < 0 && sounding && before >= waitFrames)
            {
                // A sound begins: after silence that was long enough
                // (One that goes on from before is not a beginning: it is waited out)
                since = 0;
                read = 0;
                const auto beat = 60.0 / bpm * rate;
                sliceFrames = std::clamp<long long> (std::llround (sliceQuarters * beat), 4 * fadeFrames, room);
                stopFrames = std::clamp<long long> (std::llround (stopBeats * beat), 4 * fadeFrames, 2 * room);
            }

            if (since >= 0 && mode == Mode::repeat)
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
            else if (since >= 0)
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
                ++since;
            }
        }

        // Out comes what was made 4 ms ago; the last 2 ms of a repeat fade as they come
        double gain = 1.0;

        if (fadeLeft > 0 && ! ended)
        {
            --fadeLeft;
            gain = static_cast<double> (fadeLeft) / static_cast<double> (fadeFrames);
        }

        for (std::size_t c = 0; c < used; ++c)
        {
            const auto out = late[c][lateAt];
            late[c][lateAt] = static_cast<float> (made[c]);
            channels[c][i] = static_cast<float> (gain * out);
        }

        lateAt = (lateAt + 1) % lateFrames;
    }
}

} // namespace gk
