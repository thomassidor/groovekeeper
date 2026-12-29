#include "stereo_width.h"

#include <algorithm>
#include <cmath>

namespace gk
{

void StereoWidth::set (const Parameters& p)
{
    widthPercent = p.number ("widthPercent");
    monoBelow = p.on ("monoBelow.on");
    monoBelowHz = p.number ("monoBelow.frequencyHz");
    work();
}

void StereoWidth::prepare (double sampleRate, int channels)
{
    rate = sampleRate;
    prepared = std::max (0, channels);
    work();
    reset();
}

void StereoWidth::work()
{
    width = widthPercent / 100.0;

    if (rate > 0)
        pass.set (rate, monoBelowHz);
}

void StereoWidth::reset()
{
    kept = {};
}

double StereoWidth::sideDb (double hz) const
{
    return dynamics::toDb (width * (monoBelow && rate > 0 ? pass.gainAt (hz, rate) : 1.0));
}

void StereoWidth::process (float* const* channels, int count, int frames)
{
    // One channel has no width, and at 100 % with nothing made mono there is nothing to do
    if (std::min (count, prepared) < 2 || frames <= 0 || rate <= 0 || (width == 1.0 && ! monoBelow))
        return;

    auto* const left = channels[0];
    auto* const right = channels[1];

    for (int i = 0; i < frames; ++i)
    {
        const double l = left[i], r = right[i];

        // Something that is no number is not passed on, and does not get into what is kept from sample to sample
        if (! std::isfinite (l) || ! std::isfinite (r))
        {
            left[i] = right[i] = 0.0f;
            continue;
        }

        const auto middle = (l + r) * 0.5;
        auto side = (l - r) * 0.5 * width;

        if (monoBelow)
            side = pass.pass (side, kept);

        left[i] = static_cast<float> (middle + side);
        right[i] = static_cast<float> (middle - side);
    }

    dynamics::flush (kept.one);
    dynamics::flush (kept.two);
}

} // namespace gk
