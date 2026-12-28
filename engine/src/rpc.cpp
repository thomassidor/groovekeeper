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
    constexpr int refused = -32001;   // a command of the protocol was refused: data.code says why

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

    std::filesystem::path pathOf (const std::string& utf8)
    {
        return std::filesystem::path (std::u8string (utf8.begin(), utf8.end()));
    }

    json pluginJson (const PluginInfo& p)
    {
        return { { "id", p.id }, { "name", p.name }, { "maker", p.maker }, { "format", p.format }, { "file", p.file } };
    }

    json call (Host& host, const std::filesystem::path& scanner, int protocolVersion, const std::string& method, const json& params)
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
            const auto result = host.load (pathOf (path), loaded);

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

        if (method == "probe.measure")
        {
            Levels levels;

            if (const auto result = host.measure (levels); ! result.ok)
                throw Failure { failed, result.error };

            return { { "rmsDb", levels.rmsDb }, { "peakDb", levels.peakDb }, { "seconds", levels.seconds } };
        }

        if (method == "probe.gain")
        {
            if (params.is_object() && params.contains ("db"))
            {
                if (! params["db"].is_number() || ! std::isfinite (params["db"].get<double>()))
                    throw Failure { invalidParams, "probe.gain takes { db?: number }." };

                if (const auto result = host.setTrackGainDb (params["db"].get<double>()); ! result.ok)
                    throw Failure { failed, result.error };
            }

            double db = 0;

            if (const auto result = host.trackGainDb (db); ! result.ok)
                throw Failure { failed, result.error };

            return { { "db", db } };
        }

        if (method == "plugins.scan")
        {
            double timeout = 30.0;
            const bool timeoutGiven = params.is_object() && params.contains ("timeoutSeconds");

            if (! params.is_object() || ! params.contains ("path") || ! params["path"].is_string()
                || (timeoutGiven && ! params["timeoutSeconds"].is_number()))
                throw Failure { invalidParams, "plugins.scan needs { path: string, timeoutSeconds?: number }." };

            if (timeoutGiven)
                timeout = params["timeoutSeconds"].get<double>();

            if (scanner.empty())
                throw Failure { failed, "This engine has no scanner program." };

            ScanReport report;

            if (const auto result = host.scanPlugins (pathOf (params["path"].get<std::string>()), scanner, timeout, report); ! result.ok)
                throw Failure { failed, result.error };

            json found = json::array(), notFound = json::array();

            for (const auto& p : report.found)
                found.push_back (pluginJson (p));

            for (const auto& f : report.failed)
                notFound.push_back ({ { "file", f.file }, { "reason", f.reason } });

            return { { "found", found }, { "failed", notFound } };
        }

        if (method == "probe.plugin.insert")
        {
            if (! params.is_object() || ! params.contains ("id") || ! params["id"].is_string())
                throw Failure { invalidParams, "probe.plugin.insert needs { id: string }." };

            PluginInfo info;

            if (const auto result = host.insertPlugin (params["id"].get<std::string>(), info); ! result.ok)
                throw Failure { failed, result.error };

            auto answer = pluginJson (info);
            answer["parameters"] = info.parameters;
            return answer;
        }

        if (method == "probe.plugin.remove")
        {
            if (const auto result = host.removePlugin(); ! result.ok)
                throw Failure { failed, result.error };

            return json::object();
        }

        if (method == "probe.plugin.window")
        {
            if (! params.is_object() || ! params.contains ("show") || ! params["show"].is_boolean())
                throw Failure { invalidParams, "probe.plugin.window needs { show: boolean }." };

            PluginWindow window;

            if (const auto result = host.showPluginWindow (params["show"].get<bool>(), window); ! result.ok)
                throw Failure { failed, result.error };

            return { { "showing", window.showing }, { "width", window.width }, { "height", window.height }, { "title", window.title } };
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

    const auto method = request["method"].get<std::string>();

    if (schemas.hasCommand (method))
    {
        try
        {
            const auto outcome = project.execute (method, params);

            // Events first: when the one who asked gets its answer, its copy of the project is already up to date
            if (outcome.opened)
                event ("project.opened", { { "summary", project.summary() } });
            else if (outcome.changed)
                event ("project.changed", { { "fromRevision", outcome.fromRevision }, { "revision", outcome.revision }, { "patch", outcome.patch } });

            return hasId ? text ({ { "jsonrpc", "2.0" }, { "id", id }, { "result", outcome.result } }) : std::string();
        }
        catch (const CommandError& refusal)
        {
            json data = refusal.data;
            data["code"] = refusal.code;
            return hasId ? text ({ { "jsonrpc", "2.0" }, { "id", id },
                                   { "error", { { "code", refusal.code == "INVALID" ? invalidParams : refused }, { "message", refusal.message }, { "data", data } } } })
                         : std::string();
        }
    }

    try
    {
        const json result = call (host, scanner, schemas.protocolVersion(), method, params);
        return hasId ? text ({ { "jsonrpc", "2.0" }, { "id", id }, { "result", result } }) : std::string();
    }
    catch (const Failure& failure)
    {
        return hasId ? error (id, failure.code, failure.message) : std::string();
    }
}

void Rpc::event (const std::string& name, json params)
{
    if (sendEvent)
        sendEvent (text ({ { "jsonrpc", "2.0" }, { "method", name }, { "params", std::move (params) } }));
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
