using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

// Volcano's side of the protocol for the unattended check. It speaks at the end of a sentence or of the text:
// a second of sound, ten if 长 is in it, or CharacterMs for each character. How the real service decides when to speak
// is not documented.
public class VolcanoStandIn
{
    /// <summary>What each connection received.</summary>
    public readonly List<List<string>> Connections = new List<List<string>>();
    /// <summary>All texts in the order they came.</summary>
    public readonly List<string> Texts = new List<string>();
    /// <summary>For each text the additions of its session, or "".</summary>
    public readonly List<string> Additions = new List<string>();
    public int Refusals;
    /// <summary>Refuses a connection while there is another one.</summary>
    public bool OnlyOne;
    /// <summary>Drops the connection of the next text without an answer.</summary>
    public bool DropNext;
    /// <summary>Simulated time in ms from the text to its first sound, and the length of the sound of one character.</summary>
    public int SynthesisMs, CharacterMs;
    /// <summary>The next texts end without a sound, get no answer at all, or an error message.</summary>
    public int Silent, Hanging, Errors;
    /// <summary>A session that waited longer for its text stays silent. 0: none does.</summary>
    public int IdleMs;
    /// <summary>Refuses a session while there is another one.</summary>
    public bool OneSession;
    /// <summary>Silence before and after the sound.</summary>
    public int QuietMs;
    int connected, sessions;
    /// <summary>Simulated time in ms from a request to its answer.</summary>
    public int RoundTrip;

    readonly string key;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();

    public VolcanoStandIn(string key) { this.key = key; }

    public async void Serve(HttpListenerContext context)
    {
        var headers = context.Request.Headers;
        bool refuse = Refusals-- > 0 || (OnlyOne && connected > 0);
        var saw = new List<string>();
        Connections.Add(saw);
        saw.Add(string.Format("connect key={0} {1} id={2}{3}", headers["X-Api-Key"] == key, headers["X-Api-Resource-Id"], !string.IsNullOrEmpty(headers["X-Api-Connect-Id"]), refuse ? " -> 403" : ""));
        await Task.Delay(RoundTrip);
        if (refuse) { Refuse(context, key); return; }
        connected++;
        try
        {
            var socket = (await context.AcceptWebSocketAsync(null)).WebSocket;
            var buffer = new byte[65536];
            var used = new HashSet<string>();
            string additions = "";
            string active = null; // until its last answer has gone out
            bool silent = false, hanging = false;
            var opened = DateTime.UtcNow;
            bool ending = false, failed = false;
            var unspoken = new StringBuilder();
            int characters = 0;
            Task answers = Task.FromResult(0);
            while (true)
            {
                var got = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
                if (got.MessageType == WebSocketMessageType.Close) return;
                var due = DateTime.UtcNow.AddMilliseconds(RoundTrip);
                bool header = buffer[0] == 0x11 && buffer[1] == 0x14 && buffer[2] == 0x10 && buffer[3] == 0;
                int at = 4, code = VolcanoFrame.ReadInt(buffer, ref at);
                string id = code < 100 ? null : VolcanoFrame.ReadText(buffer, ref at);
                string payload = VolcanoFrame.ReadText(buffer, ref at);
                string entry = code.ToString(), text = "";
                if (code == 100 || code == 200)
                {
                    var request = (Dictionary<string, object>)((Dictionary<string, object>)json.DeserializeObject(payload))["req_params"];
                    if (code == 100)
                    {
                        entry += " " + json.Serialize(request);
                        additions = request.ContainsKey("additions") ? (string)request["additions"] : "";
                    }
                    else
                    {
                        Additions.Add(additions);
                        text = (string)request["text"];
                        entry += " " + text;
                        Texts.Add(text);
                    }
                }
                if (!header || at != got.Count || !got.EndOfMessage) entry += " BAD FRAME";
                if (code == 100 ? active != null && !failed || !used.Add(id) : code >= 100 && (id != active || ending)) entry += " BAD SESSION";
                saw.Add(entry);
                if (code == 200 && DropNext) { DropNext = false; socket.Abort(); return; }
                if (code == 1) answers = Answer(answers, due, socket, 50, "stand-in", "{}");
                if (code == 100)
                {
                    active = id;
                    ending = failed = false;
                    characters = 0;
                    unspoken.Clear();
                    opened = DateTime.UtcNow;
                    silent = false;
                    if (OneSession && sessions > 0)
                    {
                        failed = true;
                        answers = Answer(answers, due, socket, 153, id, "{\"status_code\":45000001,\"message\":\"too many sessions\"}");
                        continue;
                    }
                    sessions++;
                    answers = Answer(answers, due, socket, 150, id, "{}");
                }
                if (code == 200)
                {
                    characters += text.Length;
                    unspoken.Append(text);
                    if (Errors > 0)
                    {
                        Errors--;
                        byte[] message = Encoding.UTF8.GetBytes("refused by the stand-in");
                        answers = Answer(answers, due, socket, new byte[] { 0x11, 0xF0, 0x10, 0, 0x03, 0x47, 0x3B, 0xC0, 0, 0, 0, (byte)message.Length }.Concat(message).ToArray());
                        failed = true;
                        continue;
                    }
                    if (Hanging > 0) { Hanging--; hanging = true; }
                    if (Silent > 0) { Silent--; silent = true; }
                    if (IdleMs > 0 && (DateTime.UtcNow - opened).TotalMilliseconds > IdleMs) silent = true;
                    if (silent || hanging) { characters = 0; unspoken.Clear(); }
                    if (text.Contains("失败"))
                    {
                        failed = true;
                        answers = Answer(answers, due, socket, 153, id, "{\"status_code\":45000001,\"message\":\"refused by the stand-in " + key + "\"}");
                    }
                    else
                    {
                        int end = unspoken.ToString().LastIndexOfAny("。！？".ToCharArray()) + 1;
                        if (end > 0) answers = Speak(answers, due, socket, id, unspoken.ToString(0, end));
                        unspoken.Remove(0, end);
                    }
                }
                if (code == 102 && (failed || hanging)) continue; // sent before the failure arrived
                if (code == 101 || code == 102)
                {
                    ending = true;
                    if (code == 102 && unspoken.Length > 0) answers = Speak(answers, due, socket, id, unspoken.ToString());
                    answers = Then(answers, () => { active = null; sessions--; });
                    answers = Answer(answers, due, socket, code + 50, id, "{\"status_code\":20000000,\"message\":\"ok\",\"usage\":{\"text_words\":" + characters + "}}");
                }
            }
        }
        catch (WebSocketException) { } // the host hung up
        catch (Exception e) { saw.Add("BAD " + e); }
        finally { connected--; if (sessions > connected) sessions = connected; }
    }

    /// <summary>As the real service answered on 2026-12-28 to a connection without a key, with another status. It repeats the key here.</summary>
    public static void Refuse(HttpListenerContext context, string key)
    {
        byte[] body = Encoding.UTF8.GetBytes("{\"type\":\"error\",\"event_id\":\"event_1\",\"error\":{\"type\":\"Forbidden\",\"code\":\"45000030\",\"message\":\"refused by the stand-in " + key + "\"}}");
        context.Response.StatusCode = 403;
        context.Response.ContentType = "application/json";
        context.Response.Headers["X-Tt-Logid"] = "20261228STANDIN";
        context.Response.OutputStream.Write(body, 0, body.Length);
        context.Response.Close();
    }

    static async Task Then(Task before, Action action) { await before; action(); }

    static Task Answer(Task before, DateTime due, WebSocket socket, int code, string id, string payload)
    {
        return Answer(before, due, socket, VolcanoFrame.Make(0x94, 0x10, code, id, Encoding.UTF8.GetBytes(payload)));
    }

    static async Task Answer(Task before, DateTime due, WebSocket socket, byte[] frame)
    {
        await before;
        double wait = (due - DateTime.UtcNow).TotalMilliseconds;
        if (wait > 0) await Task.Delay((int)wait);
        try { await socket.SendAsync(new ArraySegment<byte>(frame), WebSocketMessageType.Binary, true, CancellationToken.None); }
        catch (Exception) { } // the host hung up
    }

    // A 220 Hz sawtooth.
    public static byte[] Sound(int seconds)
    {
        var pcm = new byte[seconds * 48000];
        for (int i = 0; i < pcm.Length / 2; i++) BitConverter.GetBytes((short)((i * 220 % 24000 / 12000.0 - 1) * 26000)).CopyTo(pcm, i * 2);
        return pcm;
    }

    // In pieces of an odd size, so samples are split between messages.
    Task Speak(Task before, DateTime due, WebSocket socket, string id, string text)
    {
        due = due.AddMilliseconds(SynthesisMs);
        byte[] pcm = CharacterMs > 0 ? Sound(10).Take(text.Length * CharacterMs * 48).ToArray() : Sound(text.Contains("长") ? 10 : 1);
        var quiet = new byte[QuietMs * 48];
        pcm = quiet.Concat(pcm).Concat(quiet).ToArray();
        for (int i = 0; i < pcm.Length; i += 9601) before = Answer(before, due, socket, VolcanoFrame.Make(0xB4, 0, 352, id, pcm.Skip(i).Take(9601).ToArray()));
        return before;
    }
}
