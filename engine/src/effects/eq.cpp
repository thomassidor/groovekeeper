#include "eq.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <cstdio>

namespace gk
{

namespace
{
    const double pi = 3.14159265358979323846;
    // A filter can't be tuned to half the sample rate or above. No rate the engine runs at brings 20 kHz this close.
    const double highestPartOfRate = 0.49;
}

void Eq::set (const Parameters& p)
{
    highPass = { p.on ("highPass.on"), p.number ("highPass.frequencyHz"), static_cast<int> (p.number ("highPass.slopeDbPerOctave")) };
    lowPass = { p.on ("lowPass.on"), p.number ("lowPass.frequencyHz"), static_cast<int> (p.number ("lowPass.slopeDbPerOctave")) };

    for (int i = 0; i < bands; ++i)
    {
        // The names are put together where no memory is taken for them: automation sets the values on the audio thread
        char name[32];
        const auto called = [&] (const char* what)
        {
            const auto length = std::snprintf (name, sizeof (name), "band%d.%s", i + 1, what);
            return std::string_view (name, static_cast<std::size_t> (std::max (0, length)));
        };

        const auto& shape = p.choice (called ("shape"));
        const auto kind = shape == "lowShelf" ? Shape::lowShelf : shape == "highShelf" ? Shape::highShelf : Shape::bell;
        const auto on = p.on (called ("on"));
        const auto hz = p.number (called ("frequencyHz")), gainDb = p.number (called ("gainDb")), q = p.number (called ("q"));
        band[static_cast<std::size_t> (i)] = { on, kind, hz, gainDb, q };
    }

    outputGainDb = p.number ("outputGainDb");
    work();
}

void Eq::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    prepared = std::max (0, channels);
    state.assign (static_cast<std::size_t> (prepared) * mostSections * 2, 0.0);
    work();
}

void Eq::reset()
{
    std::fill (state.begin(), state.end(), 0.0);
}

// The sections for the values as they are now
void Eq::work()
{
    const auto before = used;
    const auto activeBefore = active;
    active = 0;
    gain = std::pow (10.0, outputGainDb / 20.0);

    if (rate > 0)
    {
        struct Turn { double cosine, sine; };
        const auto turnAt = [this] (double hz)
        {
            const auto w = 2.0 * pi * std::min (hz, highestPartOfRate * rate) / rate;
            return Turn { std::cos (w), std::sin (w) };
        };
        // The places: 0 and 1 the high-pass, 2 to 9 the bands, 10 and 11 the low-pass
        const auto add = [this] (std::size_t place, double b0, double b1, double b2, double a0, double a1, double a2)
        {
            sections[place] = { b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0 };
            used[active++] = place;
        };
        // A slope of 12 dB an octave is one section, 24 is two: the Qs of a Butterworth filter of that order, whose
        // curve is flat up to its corner and 3 dB down at it
        const auto pass = [&] (const Pass& p, bool high, std::size_t place)
        {
            if (! p.on)
                return;

            const auto t = turnAt (p.hz);
            const double steep[] = { 0.54119610014619698, 1.3065629648763766 }, gentle[] = { 0.70710678118654752 };
            const auto* qs = p.slope == 24 ? steep : gentle;

            for (std::size_t i = 0; i < (p.slope == 24 ? 2u : 1u); ++i)
            {
                const auto alpha = t.sine / (2.0 * qs[i]);

                if (high)
                    add (place + i, (1 + t.cosine) / 2, -(1 + t.cosine), (1 + t.cosine) / 2, 1 + alpha, -2 * t.cosine, 1 - alpha);
                else
                    add (place + i, (1 - t.cosine) / 2, 1 - t.cosine, (1 - t.cosine) / 2, 1 + alpha, -2 * t.cosine, 1 - alpha);
            }
        };

        pass (highPass, true, 0);

        for (std::size_t index = 0; index < band.size(); ++index)
        {
            const auto& b = band[index];
            const auto place = 2 + index;

            // A band without gain changes nothing, whatever its shape
            if (! b.on || b.gainDb == 0.0)
                continue;

            const auto t = turnAt (b.hz);
            const auto a = std::pow (10.0, b.gainDb / 40.0), alpha = t.sine / (2.0 * b.q), c = t.cosine;

            if (b.shape == Shape::bell)
            {
                add (place, 1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a);
            }
            else
            {
                const auto root = 2.0 * std::sqrt (a) * alpha;

                if (b.shape == Shape::lowShelf)
                    add (place, a * ((a + 1) - (a - 1) * c + root), 2 * a * ((a - 1) - (a + 1) * c), a * ((a + 1) - (a - 1) * c - root),
                         (a + 1) + (a - 1) * c + root, -2 * ((a - 1) + (a + 1) * c), (a + 1) + (a - 1) * c - root);
                else
                    add (place, a * ((a + 1) + (a - 1) * c + root), -2 * a * ((a - 1) + (a + 1) * c), a * ((a + 1) + (a - 1) * c - root),
                         (a + 1) - (a - 1) * c + root, 2 * ((a - 1) - (a + 1) * c), (a + 1) - (a - 1) * c - root);
            }
        }

        pass (lowPass, false, 10);
    }

    // A filter that was on and is off now starts from silence when it comes back
    for (std::size_t i = 0; i < activeBefore; ++i)
        if (std::find (used.begin(), used.begin() + static_cast<std::ptrdiff_t> (active), before[i]) == used.begin() + static_cast<std::ptrdiff_t> (active))
            for (std::size_t channel = 0; channel < static_cast<std::size_t> (prepared) && (channel + 1) * mostSections * 2 <= state.size(); ++channel)
                state[channel * mostSections * 2 + 2 * before[i]] = state[channel * mostSections * 2 + 2 * before[i] + 1] = 0.0;

    untouched = active == 0 && gain == 1.0;
}

void Eq::process (float* const* channels, int count, int frames)
{
    if (untouched || frames <= 0)
        return;

    bool sound = true;

    for (int channel = 0; channel < std::min (count, prepared); ++channel)
    {
        auto* const data = channels[channel];
        auto* const kept = state.data() + static_cast<std::size_t> (channel) * mostSections * 2;

        for (int i = 0; i < frames; ++i)
        {
            double x = data[i];

            for (std::size_t at = 0; at < active; ++at)
            {
                const auto s = used[at];
                const auto& f = sections[s];
                const auto y = f.b0 * x + kept[2 * s];
                kept[2 * s] = f.b1 * x - f.a1 * y + kept[2 * s + 1];
                kept[2 * s + 1] = f.b2 * x - f.a2 * y;
                x = y;
            }

            data[i] = static_cast<float> (x * gain);
        }

        // What has been heard is kept in these numbers. If one of them is no number any more, something that was
        // none came in, and it would stay in there for good.
        for (std::size_t s = 0; s < mostSections * 2; ++s)
            sound = sound && std::isfinite (kept[s]) && std::abs (kept[s]) < 1.0e30;

        // Numbers too small to hear slow some processors down a great deal
        for (std::size_t s = 0; s < mostSections * 2; ++s)
            if (std::abs (kept[s]) < 1.0e-30)
                kept[s] = 0.0;
    }

    if (! sound)
    {
        reset();

        for (int channel = 0; channel < std::min (count, prepared); ++channel)
            std::fill (channels[channel], channels[channel] + frames, 0.0f);
    }
}

std::optional<double> Eq::responseDb (double hz) const
{
    if (rate <= 0)
        return std::nullopt;

    const auto z = std::polar (1.0, -2.0 * pi * hz / rate);   // one sample of delay at this frequency
    std::complex<double> all = gain;

    for (std::size_t at = 0; at < active; ++at)
    {
        const auto& f = sections[used[at]];
        all *= (f.b0 + f.b1 * z + f.b2 * z * z) / (1.0 + f.a1 * z + f.a2 * z * z);
    }

    return 20.0 * std::log10 (std::max (std::abs (all), 1.0e-15));
}

} // namespace gk
