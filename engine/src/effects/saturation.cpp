#include "saturation.h"

#include "dynamics.h"

#include <algorithm>
#include <cmath>

namespace gk
{

namespace
{
    // The integral of the hyperbolic tangent, written so that large values do not overflow
    double lnCosh (double x)
    {
        const auto size = std::abs (x);
        return size + std::log1p (std::exp (-2.0 * size)) - 0.6931471805599453;
    }

    // How much the three taps add of the difference to the neighbours: enough to make up at 20 kHz, at four times
    // 44.1 kHz, for what the mean over one sample takes away there
    const double lift = 0.138;
}

void Saturation::set (const Parameters& p)
{
    driveDb = p.number ("driveDb");
    outputGainDb = p.number ("outputGainDb");
    mixPercent = p.number ("mixPercent");
    work();
}

void Saturation::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    all.resize (static_cast<std::size_t> (std::max (0, channels)));

    for (auto& channel : all)
        channel.late.assign (static_cast<std::size_t> (Oversampler::latencyFrames()), 0.0f);

    work();
    reset();
}

void Saturation::work()
{
    drive = dynamics::fromDb (driveDb);
    wet = mixPercent / 100.0 * dynamics::fromDb (outputGainDb);
    dry = 1.0 - mixPercent / 100.0;
}

void Saturation::reset()
{
    for (auto& channel : all)
    {
        channel.oversampler.reset();
        channel.before = channel.one = channel.two = 0;
        channel.integralBefore = lnCosh (0.0);
        std::fill (channel.late.begin(), channel.late.end(), 0.0f);
        channel.next = 0;
    }
}

void Saturation::process (float* const* channels, int count, int frames)
{
    const auto used = std::min (count, static_cast<int> (all.size()));

    if (used <= 0 || frames <= 0 || rate <= 0)
        return;

    for (int index = 0; index < used; ++index)
    {
        auto& c = all[static_cast<std::size_t> (index)];
        auto* const data = channels[index];

        for (int i = 0; i < frames; ++i)
        {
            // Something that is no number counts as silence
            const float in = std::isfinite (data[i]) ? data[i] : 0.0f;
            double four[Oversampler::factor];
            c.oversampler.up (in, four);

            for (auto& value : four)
            {
                // The curve's mean from the sample before to this one. Where the two are nearly the same, the
                // difference of the integrals says nothing, and the curve halfway between them is the mean.
                const auto now = value * drive, integral = lnCosh (now), step = now - c.before;
                const auto bent = std::abs (step) > 1.0e-5 ? (integral - c.integralBefore) / step : std::tanh ((now + c.before) * 0.5);
                c.before = now;
                c.integralBefore = integral;

                // Three taps around the sample before
                value = c.one + lift * (2.0 * c.one - c.two - bent);
                c.two = c.one;
                c.one = bent;
            }

            const auto out = c.oversampler.down (four);
            const auto untouched = c.late[c.next];
            c.late[c.next] = in;
            c.next = c.next + 1 == c.late.size() ? 0 : c.next + 1;
            data[i] = static_cast<float> (wet * out + dry * untouched);
        }

        dynamics::flush (c.before);
        dynamics::flush (c.one);
        dynamics::flush (c.two);
    }
}

} // namespace gk
