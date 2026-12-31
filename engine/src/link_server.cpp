#include "link_server.h"
#include "trace.h"

#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/post.hpp>
#include <boost/asio/strand.hpp>
#include <boost/beast/core.hpp>
#include <boost/beast/http.hpp>
#include <boost/beast/websocket.hpp>

#include <algorithm>
#include <chrono>
#include <deque>
#include <optional>
#include <set>
#include <thread>

namespace asio = boost::asio;
namespace beast = boost::beast;
namespace http = beast::http;
namespace websocket = beast::websocket;
using tcp = asio::ip::tcp;

namespace gk
{

namespace
{
    constexpr std::size_t maxClients = 8;
    constexpr std::size_t maxMessageBytes = 1024 * 1024;
    constexpr std::size_t maxHeaderBytes = 8 * 1024;
    constexpr std::size_t maxWaitingFrames = 64;

    // Takes the same time whether the first or the last character differs, so the time tells nothing about the token.
    bool sameText (const std::string& given, const std::string& expected)
    {
        unsigned char difference = given.size() == expected.size() ? 0 : 1;

        for (std::size_t i = 0; i < expected.size(); ++i)
            difference |= static_cast<unsigned char> ((i < given.size() ? given[i] : '\0') ^ expected[i]);

        return difference == 0;
    }
}

bool LinkServer::validToken (const std::string& token)
{
    return token.size() >= 32 && token.size() <= 256
        && std::all_of (token.begin(), token.end(), [] (char c)
           {
               return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
           });
}

struct LinkServer::Impl
{
    struct Session;

    Impl (LinkOptions o, OnText t) : options (std::move (o)), onText (std::move (t)) {}

    void accept();
    int refusal (const http::request<http::empty_body>&) const;

    LinkOptions options;
    OnText onText;
    asio::io_context io { 1 };
    tcp::acceptor acceptor { io };
    std::set<std::shared_ptr<Session>> clients;   // only touched on the server's thread
    std::thread thread;
    int port = 0;
};

// One connection. Everything in it runs on the server's thread.
struct LinkServer::Impl::Session : std::enable_shared_from_this<Session>
{
    Session (Impl& s, tcp::socket socket) : server (s), stream (std::move (socket)) {}

    void start()
    {
        parser.emplace();
        parser->header_limit (static_cast<std::uint32_t> (maxHeaderBytes));
        parser->body_limit (0);
        beast::get_lowest_layer (stream).expires_after (std::chrono::seconds (5));

        http::async_read (stream.next_layer(), buffer, *parser, [self = shared_from_this()] (beast::error_code error, std::size_t)
        {
            if (! error)
                self->decide();
        });
    }

    void decide()
    {
        const auto request = parser->release();
        const int status = server.refusal (request);

        if (status != 0)
            return refuse (static_cast<http::status> (status), request.version());

        beast::get_lowest_layer (stream).expires_never();
        stream.set_option (websocket::stream_base::timeout::suggested (beast::role_type::server));
        stream.read_message_max (maxMessageBytes);

        stream.async_accept (request, [self = shared_from_this()] (beast::error_code error)
        {
            if (error)
                return;

            self->server.clients.insert (self);
            self->read();
        });
    }

    void refuse (http::status status, unsigned version)
    {
        auto response = std::make_shared<http::response<http::string_body>> (status, version);
        response->set (http::field::content_type, "text/plain");
        response->keep_alive (false);
        response->body() = status == http::status::unauthorized ? "The token is missing or wrong.\n"
                         : status == http::status::forbidden    ? "This origin is not allowed.\n"
                         : status == http::status::service_unavailable ? "Too many clients.\n"
                                                                       : "This is a WebSocket endpoint.\n";
        response->prepare_payload();

        http::async_write (stream.next_layer(), *response, [self = shared_from_this(), response] (beast::error_code, std::size_t)
        {
            beast::error_code ignored;
            beast::get_lowest_layer (self->stream).socket().shutdown (tcp::socket::shutdown_both, ignored);
        });
    }

    void read()
    {
        stream.async_read (buffer, [self = shared_from_this()] (beast::error_code error, std::size_t)
        {
            if (error)
            {
                Trace::the().note ("link: reading ended: " + error.message());
                return self->gone();
            }

            if (self->stream.got_text())
            {
                std::weak_ptr<Session> weak = self;
                auto& io = self->server.io;
                auto message = beast::buffers_to_string (self->buffer.data());

                if (Trace::the().on())
                    Trace::the().note ("link: read " + std::to_string (message.size()) + " bytes: " + Trace::head (message));

                self->server.onText (std::move (message), [weak, &io] (std::string answer)
                {
                    asio::post (io, [weak, answer = std::move (answer)]() mutable
                    {
                        if (auto session = weak.lock())
                        {
                            if (Trace::the().on())
                                Trace::the().note ("link: answer to send, behind " + std::to_string (session->waiting.size()) + ": " + Trace::head (answer));

                            session->send (std::move (answer), false);
                        }
                        else
                        {
                            Trace::the().note ("link: answer with nobody to send it to: " + Trace::head (answer));
                        }
                    });
                });
            }
            else
            {
                Trace::the().note ("link: read something that is not text, " + std::to_string (self->buffer.size()) + " bytes");
            }

            self->buffer.consume (self->buffer.size());
            self->read();
        });
    }

    void send (std::string data, bool binary)
    {
        if (binary && waiting.size() >= maxWaitingFrames)
            return;   // a slow client misses meter frames; answers always wait their turn

        waiting.push_back ({ std::move (data), binary });

        if (waiting.size() == 1)
            write();
    }

    void write()
    {
        stream.binary (waiting.front().binary);

        stream.async_write (asio::buffer (waiting.front().data), [self = shared_from_this()] (beast::error_code error, std::size_t)
        {
            if (error)
            {
                Trace::the().note ("link: writing ended: " + error.message());
                return self->gone();
            }

            if (Trace::the().on() && ! self->waiting.front().binary && self->waiting.front().data.find ("\"id\"") != std::string::npos)
                Trace::the().note ("link: sent " + Trace::head (self->waiting.front().data));

            self->waiting.pop_front();

            if (! self->waiting.empty())
                self->write();
        });
    }

    void gone()
    {
        server.clients.erase (shared_from_this());
    }

    struct Outgoing
    {
        std::string data;
        bool binary = false;
    };

    Impl& server;
    websocket::stream<beast::tcp_stream> stream;
    beast::flat_buffer buffer;
    std::optional<http::request_parser<http::empty_body>> parser;
    std::deque<Outgoing> waiting;
};

// 0 to let the request in, or the HTTP status to refuse it with.
int LinkServer::Impl::refusal (const http::request<http::empty_body>& request) const
{
    if (! websocket::is_upgrade (request))
        return static_cast<int> (http::status::upgrade_required);

    // The origin first: a web page never learns whether it guessed the token.
    if (const auto origin = request.find (http::field::origin); origin != request.end())
    {
        const std::string given (origin->value());

        if (std::find (options.allowedOrigins.begin(), options.allowedOrigins.end(), given) == options.allowedOrigins.end())
            return static_cast<int> (http::status::forbidden);
    }

    const auto authorization = request.find (http::field::authorization);
    const std::string given = authorization != request.end() ? std::string (authorization->value()) : std::string();

    if (! sameText (given, "Bearer " + options.token))
        return static_cast<int> (http::status::unauthorized);

    if (clients.size() >= maxClients)
        return static_cast<int> (http::status::service_unavailable);

    return 0;
}

void LinkServer::Impl::accept()
{
    acceptor.async_accept ([this] (beast::error_code error, tcp::socket socket)
    {
        if (error == asio::error::operation_aborted)
            return;

        if (! error)
            std::make_shared<Session> (*this, std::move (socket))->start();

        accept();
    });
}

LinkServer::LinkServer (LinkOptions options, OnText onText) : impl (std::make_unique<Impl> (std::move (options), std::move (onText))) {}

LinkServer::~LinkServer()
{
    impl->io.stop();

    if (impl->thread.joinable())
        impl->thread.join();
}

Result LinkServer::start()
{
    if (! validToken (impl->options.token))
        return Result::failed ("The token has to be 32 to 256 characters out of A-Z a-z 0-9 _ -");

    beast::error_code error;
    const tcp::endpoint local (asio::ip::make_address_v4 ("127.0.0.1"), 0);   // this computer only, never the network
    impl->acceptor.open (local.protocol(), error);

    if (! error)
        impl->acceptor.bind (local, error);

    if (! error)
        impl->acceptor.listen (asio::socket_base::max_listen_connections, error);

    if (error)
        return Result::failed ("Can't listen on 127.0.0.1: " + error.message());

    impl->port = impl->acceptor.local_endpoint().port();
    impl->accept();
    impl->thread = std::thread ([this] { impl->io.run(); });
    return {};
}

int LinkServer::port() const
{
    return impl->port;
}

void LinkServer::broadcastText (std::string message)
{
    asio::post (impl->io, [this, data = std::move (message)]
    {
        for (auto& client : impl->clients)
            client->send (data, false);
    });
}

void LinkServer::broadcast (std::vector<std::uint8_t> frame)
{
    asio::post (impl->io, [this, data = std::string (frame.begin(), frame.end())]
    {
        for (auto& client : impl->clients)
            client->send (data, true);
    });
}

} // namespace gk
