#include "rpc.h"

#include <nlohmann/json.hpp>

#include <bit>
#include <cmath>
#include <cstring>

using json = nlohmann::json;

namespace gk
{

namespace
{
    static_assert (std::endian::native == std::endian::little, "the meter frame is written as the machine holds it");

    constexpr int parseError = -32700, invalidRequest = -32600, methodNotFound = -32601, invalidParams = -32602, failed = -32000;

    std::string text (const json& j)
    {
        // Text from outside may hold bytes that are not UTF-8: replace them, never throw
        return j.dump (-1, ' ', false, json::error_handler_t::replace);
    }

    std::string error (const json& id, int code, const std::string& message)
    {
        return text ({ { "jsonrpc", "2.0" }, { "id", id }, { "error", { { "code", code }, { "message", message } } } });
    }

    struct Failure
    {
        int code;
        std::string message;
    };

    json call (Host& host, const std::string& method, const json& params)
    {
        if (method == "engine.hello")
        {
            std::string device;
            const auto opened = host.device (device);

            json hello = { { "name", "groovekeeper-engine" }, { "version", engineVersion }, { "libraries", host.versions() },
                           { "protocol", protocolVersion }, { "device", opened.ok ? json (device) : json (nullptr) } };

            if (! opened.ok)
                hello["deviceProblem"] = opened.error;

            return hello;
        }

        if (method == "probe.load")
        {
            if (! params.is_object() || ! params.contains ("path") || ! params["path"].is_string())
                throw Failure { invalidParams, "probe.load needs { path: string }." };

            const auto path = params["path"].get<std::string>();
            Loaded loaded;
            const auto result = host.load (std::filesystem::path (std::u8string (path.begin(), path.end())), loaded);

            if (! result.ok)
                throw Failure { failed, result.error };

            return { { "seconds", loaded.seconds }, { "sampleRate", loaded.sampleRate }, { "channels", loaded.channels } };
        }

        if (method == "probe.play")
        {
            double from = 0;

            if (params.is_object() && params.contains ("from"))
            {
                if (! params["from"].is_number() || ! std::isfinite (params["from"].get<double>()))
                    throw Failure { invalidParams, "probe.play takes { from?: seconds }." };

                from = params["from"].get<double>();
            }

            if (const auto result = host.play (from); ! result.ok)
                throw Failure { failed, result.error };

            return json::object();
        }

        if (method == "probe.stop")
        {
            if (const auto result = host.stop(); ! result.ok)
                throw Failure { failed, result.error };

            return json::object();
        }

        if (method == "probe.position")
        {
            const auto t = host.transport();
            return { { "seconds", t.seconds }, { "length", t.length }, { "playing", t.playing } };
        }

        throw Failure { methodNotFound, "There is no method \"" + method + "\"." };
    }
}

std::string Rpc::handle (const std::string& message)
{
    const json request = json::parse (message, nullptr, false);

    if (request.is_discarded())
        return error (nullptr, parseError, "That is not JSON.");

    if (request.is_array())
        return error (nullptr, invalidRequest, "Batches are not supported.");

    if (! request.is_object())
        return error (nullptr, invalidRequest, "A request is a JSON object.");

    const bool hasId = request.contains ("id");
    const json id = hasId ? request["id"] : json (nullptr);

    if (hasId && ! (id.is_string() || id.is_number() || id.is_null()))
        return error (nullptr, invalidRequest, "An id is a string or a number.");

    if (request.value ("jsonrpc", json (nullptr)) != json ("2.0") || ! request.contains ("method") || ! request["method"].is_string())
        return error (id, invalidRequest, "A request needs jsonrpc \"2.0\" and a method.");

    const json params = request.contains ("params") ? request["params"] : json::object();

    if (! (params.is_object() || params.is_array()))
        return error (id, invalidRequest, "params is an object or an array.");

    try
    {
        const json result = call (host, request["method"].get<std::string>(), params);
        return hasId ? text ({ { "jsonrpc", "2.0" }, { "id", id }, { "result", result } }) : std::string();
    }
    catch (const Failure& failure)
    {
        return hasId ? error (id, failure.code, failure.message) : std::string();
    }
}

std::vector<std::uint8_t> Rpc::meterFrame (const Meter& meter)
{
    std::vector<std::uint8_t> frame (4 + sizeof (double) + 2 * sizeof (float));
    std::memcpy (frame.data(), "GKM1", 4);
    std::memcpy (frame.data() + 4, &meter.seconds, sizeof (double));
    std::memcpy (frame.data() + 12, &meter.peakDb[0], sizeof (float));
    std::memcpy (frame.data() + 16, &meter.peakDb[1], sizeof (float));
    return frame;
}

} // namespace gk
