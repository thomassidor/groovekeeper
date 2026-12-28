// JSON-RPC 2.0 for the engine. M2: a handful of probe methods, to be thrown away. The real commands are M3.
//
//   engine.hello                          -> { name, version, libraries, protocol, device }
//   probe.load      { path }              -> { seconds, sampleRate, channels }
//   probe.play      { from? }             -> {}
//   probe.stop                            -> {}
//   probe.position                        -> { seconds, length, playing }
#pragma once

#include "host.h"

#include <cstdint>
#include <string>
#include <vector>

namespace gk
{

inline constexpr int protocolVersion = 1;
inline constexpr const char* engineVersion = "0.0.0";

class Rpc
{
public:
    explicit Rpc (Host& h) : host (h) {}

    /// One message in, one answer out. Empty when there is nothing to answer (a notification).
    /// Call it on the engine's thread.
    std::string handle (const std::string& message);

    /// A meter as a binary frame, little-endian: "GKM1", seconds as float64, left and right peak in dBFS as float32.
    static std::vector<std::uint8_t> meterFrame (const Meter&);

private:
    Host& host;
};

} // namespace gk
