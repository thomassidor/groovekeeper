#include "delay.h"

#include <algorithm>
#include <cmath>

namespace gk
{

double Delay::quarterNotes (const std::string& note)
{
    // "1/8", "1/8 dotted", "1/8 triplet"
    const auto space = note.find (' ');
    const auto value = note.substr (0, space);
    double quarters = 0;

    if (value == "1/2")
        quarters = 2.0;
    else if (value == "1/4")
        quarters = 1.0;
    else if (value == "1/8")
        quarters = 0.5;
    else if (value == "1/16")
        quarters = 0.25;
    else if (value == "1/32")
        quarters = 0.125;

    if (space == std::string::npos)
        return quarters;

    const auto kind = note.substr (space + 1);
    return kind == "dotted" ? quarters * 1.5 : kind == "triplet" ? quarters * 2.0 / 3.0 : 0.0;
}

void Delay::set (const Parameters& p)
{
    sync = p.on ("sync");
    const auto quarters = quarterNotes (p.choice ("note"));
    noteQuarters = quarters > 0 ? quarters : 1.0;
    timeMs = p.number ("timeMs");
    feedbackPercent = p.number ("feedbackPercent");
    pingPong = p.on ("pingPong");
    lowCutHz = p.number ("lowCutHz");
    highCutHz = p.number ("highCutHz");
    mixPercent = p.number ("mixPercent");
    work();
}

void Delay::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    all.resize (static_cast<std::size_t> (std::max (0, channels)));
    const auto length = static_cast<std::size_t> (std::ceil (longestSeconds * std::max (0.0, rate))) + 2;

    for (auto& channel : all)
        channel.line.assign (length, 0.0f);

    fade = std::max (1, static_cast<int> (std::lround (fadeMs / 1000.0 * rate)));
    work();
    reset();
}

void Delay::work()
{
    feedback = feedbackPercent / 100.0;
    wet = mixPercent / 100.0;
    dry = 1.0 - wet;
    // At the ends of their ranges the two filters are out of the way
    lowCutOn = lowCutHz > 20.0;
    highCutOn = highCutHz < 20000.0;

    if (rate > 0)
    {
        lowCut.set (rate, lowCutHz);
        highCut.set (rate, highCutHz);
    }
}

void Delay::tempo (double quartersAMinute)
{
    if (std::isfinite (quartersAMinute) && quartersAMinute > 0)
        bpm = quartersAMinute;
}

int Delay::timeInSamples() const
{
    const auto seconds = sync ? noteQuarters * 60.0 / bpm : timeMs / 1000.0;
    const auto longest = all.empty() ? 1 : static_cast<int> (all.front().line.size()) - 2;
    return std::clamp (static_cast<int> (std::lround (std::min (seconds, longestSeconds) * rate)), 1, std::max (1, longest));
}

void Delay::reset()
{
    for (auto& channel : all)
    {
        std::fill (channel.line.begin(), channel.line.end(), 0.0f);
        channel.lowCutKept = {};
        channel.highCutKept = {};
    }

    next = 0;
    faded = 0;
    fresh = true;
}

double Delay::readFrom (const Channel& channel, int back) const
{
    const auto size = channel.line.size();
    return channel.line[(next + size - static_cast<std::size_t> (back)) % size];
}

void Delay::process (float* const* channels, int count, int frames)
{
    // Left and right; more channels than that pass as they are
    const auto used = std::min ({ count, static_cast<int> (all.size()), 2 });

    if (used <= 0 || frames <= 0 || rate <= 0)
        return;

    const auto wanted = timeInSamples();

    if (fresh)
    {
        // Nothing is in the delay yet, so there is nothing to fade from
        now = coming = wanted;
        faded = 0;
        fresh = false;
    }

    const auto bounce = pingPong && used >= 2;
    const auto size = all.front().line.size();

    for (int i = 0; i < frames; ++i)
    {
        // On its way to a new time, or setting out for one
        if (faded == 0 && wanted != now)
        {
            coming = wanted;
            faded = 1;
        }

        const auto part = faded > 0 ? static_cast<double> (faded) / fade : 0.0;
        double in[2] = {}, echo[2] = {};

        for (int index = 0; index < used; ++index)
        {
            const auto& c = all[static_cast<std::size_t> (index)];
            // Something that is no number counts as silence
            in[index] = std::isfinite (channels[index][i]) ? channels[index][i] : 0.0;
            echo[index] = faded > 0 ? (1.0 - part) * readFrom (c, now) + part * readFrom (c, coming) : readFrom (c, now);
        }

        if (faded > 0 && ++faded > fade)
        {
            now = coming;
            faded = 0;
        }

        // What goes into the delay: the sound and what comes back. Bouncing, the sound goes in on the left, the left
        // echo on the right, and the right echo comes back on the left.
        double goesIn[2];

        if (bounce)
        {
            goesIn[0] = 0.5 * (in[0] + in[1]) + feedback * echo[1];
            goesIn[1] = feedback * echo[0];
        }
        else
        {
            goesIn[0] = in[0] + feedback * echo[0];
            goesIn[1] = in[1] + feedback * echo[1];
        }

        for (int index = 0; index < used; ++index)
        {
            auto& c = all[static_cast<std::size_t> (index)];
            auto value = goesIn[index];

            if (lowCutOn)
                value = lowCut.pass (value, c.lowCutKept);

            if (highCutOn)
                value = highCut.pass (value, c.highCutKept);

            c.line[next] = static_cast<float> (value);
            channels[index][i] = static_cast<float> (dry * in[index] + wet * echo[index]);
        }

        next = next + 1 == size ? 0 : next + 1;
    }

    for (auto& c : all)
    {
        dynamics::flush (c.lowCutKept.one);
        dynamics::flush (c.lowCutKept.two);
        dynamics::flush (c.highCutKept.one);
        dynamics::flush (c.highCutKept.two);
    }
}

} // namespace gk
