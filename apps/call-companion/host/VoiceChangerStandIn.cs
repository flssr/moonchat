using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

// The part of vcclient-server's API that VoiceChanger uses, for the unattended check. Its "conversion" repeats the sound.
public class VoiceChangerStandIn
{
    public const string Path = "/rvc";
    public const double LatencyMs = 60;
    const int BlockIn = 1280, BlockOut = 1920; // 80 ms

    /// <summary>Every change asked for, without the token.</summary>
    public readonly List<string> Saw = new List<string>();
    public readonly HashSet<string> Tokens = new HashSet<string>();
    public int Unauthorized, Connections;
    public long Samples;
    /// <summary>Added to each block. Below zero: no blocks at all.</summary>
    public int DelayMs;
    /// <summary>Shared files are there once they have been asked for.</summary>
    public bool FilesReady;

    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly List<Dictionary<string, object>> models = new List<Dictionary<string, object>>();
    // Like the real program, the list of models doesn't show a change at once, so only /settings is right.
    readonly Dictionary<string, Dictionary<string, object>> settings = new Dictionary<string, Dictionary<string, object>>();
    string selected, token;
    bool running;
    WebSocket socket;

    public void Drop() { socket.Abort(); }

    public async void Serve(HttpListenerContext context)
    {
        try
        {
            string sent = context.Request.Headers["Authorization"] ?? "";
            if (context.Request.Url.AbsolutePath.EndsWith("/info")) Tokens.Add(token = sent); // the first request of each start
            if (sent != token || !System.Text.RegularExpressions.Regex.IsMatch(sent, "^Bearer [0-9A-F]{64}$")) { Unauthorized++; Answer(context, 401, new { }); return; }
            string path = context.Request.Url.PathAndQuery.Substring(Path.Length);
            if (path == "/ws/audio") { Connections++; await Convert((await context.AcceptWebSocketAsync(null)).WebSocket); return; }
            var body = new MemoryStream();
            await context.Request.InputStream.CopyToAsync(body);
            string text = Encoding.UTF8.GetString(body.ToArray());
            if (context.Request.HttpMethod != "GET") Saw.Add(context.Request.HttpMethod + " " + path + (text == "" ? "" : " " + text));
            Answer(context, text.StartsWith("v1") ? 400 : 200, text.StartsWith("v1") ? new { error = new { code = "invalid_argument", message = "only RVC v2 models are supported (v1 is not)" } } : Reply(context.Request.HttpMethod, path.Substring("/api/v1".Length), text));
        }
        catch (Exception e) { if (!(e is WebSocketException)) Saw.Add(e.Message); }
    }

    void Answer(HttpListenerContext context, int status, object answer)
    {
        byte[] reply = Encoding.UTF8.GetBytes(json.Serialize(answer));
        context.Response.StatusCode = status;
        context.Response.OutputStream.Write(reply, 0, reply.Length);
        context.Response.Close();
    }

    object Reply(string method, string path, string text)
    {
        var parts = path.Split('/', '?');
        var model = models.FirstOrDefault(m => (string)m["id"] == (parts.Length > 2 && parts[1] == "models" ? parts[2] : selected));
        if (path == "/info") return new { recommended_backend = "directml" };
        if (path.StartsWith("/models/upload?name="))
        {
            model = new Dictionary<string, object> {
                { "id", "model-" + (models.Count + 1) }, { "name", Uri.UnescapeDataString(path.Substring("/models/upload?name=".Length)) }, { "embedder", "contentvec" }, { "has_f0", true }, { "has_index", false },
                { "settings", new Dictionary<string, object> { { "pitch_shift", 0 }, { "index_ratio", 0 } } } };
            models.Add(model);
            settings.Add((string)model["id"], new Dictionary<string, object>((Dictionary<string, object>)model["settings"]));
            return new { model = model };
        }
        if (path == "/models") return new { models = models, selected = selected };
        if (path.EndsWith("/select")) selected = (string)model["id"];
        if (path.EndsWith("/index")) model["has_index"] = true;
        if (method == "DELETE")
        {
            models.Remove(model);
            if (selected == (string)model["id"]) { selected = null; running = false; }
        }
        if (path == "/settings" && method == "GET") return new { settings = new { model = settings[selected] } };
        if (path == "/settings" && model != null)
            foreach (var change in (Dictionary<string, object>)json.DeserializeObject(text)) settings[selected][change.Key] = change.Value;
        if (path == "/shared-models/download") FilesReady = true;
        if (path.StartsWith("/start")) running = true;
        var file = new { state = FilesReady ? "ready" : "missing", bytes = 0, total = 185000000, error = (string)null };
        var status = new { state = running ? "running" : "stopped", last_error = (string)null, engine = new { latency_sec = LatencyMs / 1000 }, shared_models = new { hubert = file, rmvpe = file, embedders = new object[0] } };
        return path == "/status" ? (object)status : new { status = status };
    }

    async Task Convert(WebSocket connection)
    {
        socket = connection;
        var buffer = new byte[65536];
        var waiting = new List<byte>();
        uint number = 0;
        long end = 0;
        Task sending = Task.FromResult(0);
        while (true)
        {
            var got = await connection.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
            if (got.MessageType == WebSocketMessageType.Text) { Saw.Add(Encoding.UTF8.GetString(buffer, 0, got.Count)); continue; }
            waiting.AddRange(buffer.Take(got.Count));
            Samples += got.Count / 2;
            while (waiting.Count >= BlockIn * 2)
            {
                byte[] sound = waiting.Take(BlockIn * 2).ToArray();
                waiting.RemoveRange(0, BlockIn * 2);
                end += BlockIn;
                if (DelayMs < 0 || !running) continue;
                var block = new MemoryStream();
                var writer = new BinaryWriter(block);
                writer.Write(number++);
                writer.Write((uint)BlockOut);
                writer.Write((ulong)end);
                writer.Write(0UL);
                for (int i = 0; i < BlockOut; i++) writer.Write(BitConverter.ToInt16(sound, i * 2 / 3 * 2));
                sending = SendAfter(sending, Task.Delay(DelayMs), block.ToArray());
            }
        }
    }

    async Task SendAfter(Task before, Task delay, byte[] block)
    {
        await before;
        await delay;
        try { await socket.SendAsync(new ArraySegment<byte>(block), WebSocketMessageType.Binary, true, CancellationToken.None); }
        catch (Exception) { } // the host hung up
    }
}
