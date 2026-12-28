// JSON-RPC 2.0 for the engine. M2: a handful of probe methods, to be thrown away. The real commands are M3.
//
//   engine.hello                          -> { name, version, libraries, protocol, device }
//   probe.load      { path }              -> { seconds, sampleRate, channels }
//   probe.play      { from? }             -> {}
//   probe.stop                            -> {}
//   probe.position                        -> { seconds, length, playing }
//   probe.measure                         -> { rmsDb, peakDb, seconds }   renders what is loaded and measures it; stops playback
//   probe.gain      { db? }               -> { db }                       the track's gain; sets it when db is given
//   plugins.scan    { path, timeoutSeconds? }  -> { found: [{ id, name, maker, format, file }], failed: [{ file, reason }] }
//                                            path: a folder of VST3s or one VST3. timeoutSeconds: for each plugin, 30 if left out.
//   probe.plugin.insert  { id }           -> { id, name, maker, format, file, parameters }
//   probe.plugin.remove                   -> {}
//   probe.plugin.window  { show }         -> { showing, width, height, title }
#pragma once

#include "host.h"

#include <cstdint>
#include <filesystem>
#include <string>
#include <vector>

namespace gk
{

inline constexpr int protocolVersion = 1;
inline constexpr const char* engineVersion = "0.0.0";

class Rpc
{
public:
    /// `scanner` is the program that looks at one plugin: this engine itself, when it runs as a program.
    explicit Rpc (Host& h, std::filesystem::path scannerProgram = {}) : host (h), scanner (std::move (scannerProgram)) {}

    /// One message in, one answer out. Empty when there is nothing to answer (a notification).
    /// Call it on the engine's thread.
    std::string handle (const std::string& message);

    /// A meter as a binary frame, little-endian: "GKM1", seconds as float64, left and right peak in dBFS as float32.
    static std::vector<std::uint8_t> meterFrame (const Meter&);

private:
    Host& host;
    std::filesystem::path scanner;
};

} // namespace gk
