// The engine's door: a WebSocket server on 127.0.0.1. Only the standard library here; Boost stays in the .cpp.
//
// A client is let in before the WebSocket handshake is answered, or not at all:
//   - it must present the token: "Authorization: Bearer <token>" (401 otherwise),
//   - if it sends an Origin header, as every web page does, the origin must be on the list (403 otherwise).
#pragma once

#include "host.h"

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace gk
{

struct LinkOptions
{
    std::string token;
    std::vector<std::string> allowedOrigins;
};

class LinkServer
{
public:
    /// Sends the answer to the client that asked. Any thread, at most once. Does nothing if the client has gone.
    using Reply = std::function<void (std::string)>;
    /// A text message from a client. Called on the server's own thread.
    using OnText = std::function<void (std::string, Reply)>;

    LinkServer (LinkOptions, OnText);
    ~LinkServer();

    /// Listens on 127.0.0.1, on a port the system picks, and starts the server's thread.
    Result start();
    int port() const;

    /// A binary frame to every client. Any thread. A client that is not keeping up misses frames.
    void broadcast (std::vector<std::uint8_t> frame);

    /// A text message to every client: an event. Any thread. Never dropped, and in the order it was sent in.
    void broadcastText (std::string message);

    /// 32 to 256 characters out of A-Z a-z 0-9 _ -
    static bool validToken (const std::string&);

private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};

} // namespace gk
