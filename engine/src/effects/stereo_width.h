// Stereo width: makes the picture between the two sides narrower or wider, and can make the low end mono.
//
// The sound is taken as what the two sides share (the middle, half their sum) and what differs between them (the
// side, half their difference). The width is a gain on the side: 0 % leaves the middle alone, which is mono; 200 %
// doubles the side. "Mono below" passes the side through a 12 dB high-pass, so that below its frequency only the
// middle is left. The middle is never touched: a sound that is the same on both sides passes as it is.
//
// At 100 % with "mono below" off, and on a sound with one channel, nothing is done, to the last bit.
#pragma once

#include "dynamics.h"
#include "effect.h"

namespace gk
{

class StereoWidth : public Effect
{
public:
    void prepare (double sampleRate, int channels) override;
    void set (const Parameters&) override;
    void reset() override;
    void process (float* const* channels, int count, int frames) override;

    /// What is left of the side of a steady tone at `hz`, in dB (0: all of it).
    double sideDb (double hz) const;

private:
    void work();

    double widthPercent = 100, monoBelowHz = 120;
    bool monoBelow = false;

    double rate = 0;
    int prepared = 0;
    double width = 1;
    dynamics::HighPass pass;
    dynamics::HighPass::Kept kept;
};

} // namespace gk
