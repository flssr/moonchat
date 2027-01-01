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

// The other side of a call with Gemini, Grok, Qwen, GLM or StepAudio for the unattended check: each speaks as its docs say.
// When the AI answers and what the user is understood to say is told by web/checks-voice.js.
public class RealtimeStandIn
{
    public class Seen
    {
        public string id, setup = "", closed = "";
        public bool key, address;
        public int sounds, loud, bytes, cancels;
        public List<string> types = new List<string>();
    }

    public readonly List<Seen> Calls = new List<Seen>();
    /// <summary>The HTTP status to refuse the next connection with, or 0.</summary>
    public int Refuse;
    /// <summary>Refuses the next session, as a service does that doesn't know the key only then.</summary>
    public bool RefuseSession;

    readonly Func<string, string> keyOf;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
    WebSocket socket;
    Task sending = Task.FromResult(0);
    Seen now;
    int answers;

    public RealtimeStandIn(Func<string, string> keyOf) { this.keyOf = keyOf; }

    public async void Serve(HttpListenerContext context)
    {
        string id = context.Request.Url.AbsolutePath.Split('/').Last(), key = keyOf(id);
        var mine = now = new Seen { id = id, key = id == "gemini" ? context.Request.QueryString["key"] == key : context.Request.Headers["Authorization"] == "Bearer " + key };
        Calls.Add(mine);
        if (Refuse != 0)
        {
            byte[] why = Encoding.UTF8.GetBytes(json.Serialize(new { error = new { code = "invalid_api_key", message = "Incorrect API key provided: " + key } }));
            context.Response.StatusCode = Refuse;
            Refuse = 0;
            context.Response.OutputStream.Write(why, 0, why.Length);
            context.Response.Close();
            return;
        }
        try
        {
            socket = (await context.AcceptWebSocketAsync(null)).WebSocket;
            if (id != "gemini") Send(new { type = "session.created", session = new { id = "s" } });
            var buffer = new byte[65536];
            var message = new MemoryStream();
            while (true)
            {
                var got = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
                if (got.MessageType == WebSocketMessageType.Close) { mine.closed = got.CloseStatus.ToString(); await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None); return; }
                message.Write(buffer, 0, got.Count);
                if (!got.EndOfMessage) continue;
                string text = Encoding.UTF8.GetString(message.ToArray());
                message.SetLength(0);
                await Take(mine, text);
            }
        }
        catch (Exception e) { mine.closed = e.GetType().Name; }
    }

    async Task Take(Seen mine, string text)
    {
        var data = (Dictionary<string, object>)json.DeserializeObject(text);
        string type = data.ContainsKey("type") ? (string)data["type"] : data.Keys.First();
        string sound = null;
        if (type == "input_audio_buffer.append") sound = (string)data["audio"];
        if (type == "realtimeInput") sound = (string)((Dictionary<string, object>)((Dictionary<string, object>)data["realtimeInput"])["audio"])["data"];
        if (sound != null)
        {
            byte[] pcm = Convert.FromBase64String(sound);
            mine.sounds++;
            mine.bytes += pcm.Length;
            if (Enumerable.Range(0, pcm.Length / 2).Any(i => Math.Abs((int)BitConverter.ToInt16(pcm, i * 2)) > 1000)) mine.loud++;
            return;
        }
        mine.types.Add(type);
        if (type == "session.update" || type == "setup")
        {
            mine.setup = text;
            if (RefuseSession)
            {
                RefuseSession = false;
                if (mine.id == "gemini") await socket.CloseOutputAsync(WebSocketCloseStatus.InvalidPayloadData, "API key not valid. Please pass a valid API key.", CancellationToken.None);
                else Send(new { type = "error", error = new { type = "invalid_request_error", code = "invalid_api_key", message = "refused " + keyOf(mine.id) } });
                return;
            }
            if (mine.id == "gemini") Send(new { setupComplete = new { } });
            else Send(new { type = "session.updated", session = new { } });
            if (text.Contains("greeting_config")) Answer("晚上好呀，我在呢。", 1);
        }
        if (type == "response.cancel") mine.cancels++;
        if (type == "response.create" || type == "clientContent") Answer("晚上好呀，我在呢。", 1);
        if (type == "conversation.item.create" && text.Contains("force_message")) Answer("晚上好呀，我在呢。", 1);
    }

    /// <summary>An answer with this text and this many seconds of sound.</summary>
    public void Answer(string text, int seconds)
    {
        string id = "r" + ++answers, audio = now.id == "grok" ? "response.output_audio" : "response.audio";
        byte[] pcm = VolcanoStandIn.Sound(seconds);
        var pieces = Enumerable.Range(0, (pcm.Length + 9599) / 9600).Select(i => Convert.ToBase64String(pcm.Skip(i * 9600).Take(9600).ToArray())).ToList();
        if (now.id == "gemini")
        {
            Send(new { serverContent = new { outputTranscription = new { text = text } } });
            foreach (string piece in pieces) Send(new { serverContent = new { modelTurn = new { parts = new[] { new { inlineData = new { mimeType = "audio/pcm;rate=24000", data = piece } } } } } });
            Send(new { serverContent = new { generationComplete = true } });
            Send(new { serverContent = new { turnComplete = true } });
            return;
        }
        Send(new { type = "response.created", response = new { id = id, status = "in_progress" } });
        Send(new { type = audio + "_transcript.delta", response_id = id, delta = text });
        foreach (string piece in pieces) Send(new { type = audio + ".delta", response_id = id, delta = piece });
        Send(new { type = "response.done", response = new { id = id, status = "completed" } });
    }

    /// <summary>The service hears the user begin to speak. unfinished: in the middle of an answer whose rest still comes.</summary>
    public void Starts(bool unfinished)
    {
        if (now.id == "gemini") { Send(new { serverContent = new { interrupted = true } }); return; }
        string id = "r" + ++answers;
        if (unfinished) Send(new { type = "response.created", response = new { id = id } });
        Send(new { type = "input_audio_buffer.speech_started", item_id = "i" + answers });
        if (!unfinished) return;
        Send(new { type = "response.audio_transcript.delta", response_id = id, delta = "这一段不该出现" });
        Send(new { type = "response.audio.delta", response_id = id, delta = Convert.ToBase64String(VolcanoStandIn.Sound(1)) });
        Send(new { type = "response.done", response = new { id = id, status = "cancelled" } });
    }

    public void Understands(string text)
    {
        string item = "u" + ++answers, type = "conversation.item.input_audio_transcription.";
        if (now.id == "gemini") Send(new { serverContent = new { inputTranscription = new { text = text } } });
        else if (now.id != "grok") Send(new { type = type + "completed", item_id = item, transcript = text });
        else
        {
            Send(new { type = type + "updated", item_id = item, transcript = "不对的开头" });
            Send(new { type = type + "updated", item_id = item, transcript = text });
        }
    }

    public void Complain()
    {
        if (now.id == "gemini") Send(new { goAway = new { timeLeft = "30s" } });
        else Send(new { type = "error", error = new { code = "check", message = "trouble with " + keyOf(now.id) } });
    }

    public void Drop() { socket.Abort(); }

    void Send(object data) { sending = SendAfter(sending, json.Serialize(data)); }

    async Task SendAfter(Task before, string text)
    {
        await before;
        try { await socket.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(text)), now.id == "gemini" ? WebSocketMessageType.Binary : WebSocketMessageType.Text, true, CancellationToken.None); }
        catch (Exception) { } // the host hung up
    }
}
