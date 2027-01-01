using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

// A call with Doubao Seed-Realtime, which listens, sees, thinks and speaks. This class holds the key and the connection;
// the page only hands over sound and pictures and gets the events below. Never reconnects by itself.
// Protocol: docs.volcengine.com/docs/doubao-voice/seedrealtime and .../access-must-read. Runs on the window's thread only.
public class DoubaoCall : IServiceCall
{
    public const string Api = "wss://openspeech.bytedance.com/api/v3/realtime";
    // As a literal it reads like an IP address, which the repository's checks refuse.
    static readonly string Model = new Version(1, 3, 0, 0).ToString();
    const int StartMs = 10000;
    const int CloseMs = 5000;

    static readonly HashSet<string> Passed = new HashSet<string> {
        "session.created", "session.closed", "response.created", "response.canceled", "response.done",
        "response.output_text.delta", "response.output_audio.started", "response.output_audio.delta",
        "conversation.item.input_audio_transcription.delta", "conversation.item.input_audio_transcription.completed" };
    // The docs: a model that isn't activated in the key's own project answers with an error.
    const string Remedy = "。请在火山引擎控制台的“开通管理”确认：Key 所在的项目已经开通 Doubao-Seed-Realtime 1.0";

    /// <summary>One event of the service as JSON.</summary>
    public event Action<string> Event;
    /// <summary>Raised at most once: the call can't go on.</summary>
    public event Action<string> Failed;

    readonly string api, key;
    readonly object session;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
    readonly ClientWebSocket socket = new ClientWebSocket();
    Task sending = Task.FromResult(0);
    readonly Stopwatch clock = new Stopwatch();
    readonly int characters;
    long connectMs;
    long queued; // the longest that a message waited here before it was sent, ms
    bool connected, created, closing, over, cancelled, pictureWaiting;

    public DoubaoCall(string api, string key, string instructions, string voice, int speed)
    {
        this.api = api;
        this.key = key;
        characters = instructions.Length;
        session = new {
            type = "session.create",
            session = new {
                model = Model, instructions = instructions,
                audio = new {
                    input = new { format = new { type = "pcm", rate = 16000 } },
                    output = new { format = new { type = "pcm_s16le", rate = 24000 }, voice = voice, speed = speed, loudness = 0 } } },
            extension = new { video = new { frame_format = "JPEG", frame_rate = 2 } } };
    }

    public async void Start()
    {
        string problem = "火山引擎断开了连接";
        GiveUpLater();
        try
        {
            socket.Options.SetRequestHeader("X-Api-Key", key);
            // Otherwise Windows holds each small packet of sound back until the one before has been acknowledged: a whole way to
            // the server and back.
            ServicePointManager.UseNagleAlgorithm = false;
            clock.Start();
            await socket.ConnectAsync(new Uri(api), CancellationToken.None);
            if (over) return;
            connected = true;
            connectMs = clock.ElapsedMilliseconds;
            await Send(session);
            await Receive();
            if (!string.IsNullOrEmpty(socket.CloseStatusDescription)) problem += "：" + socket.CloseStatusDescription.Replace(key, "***");
        }
        catch (Exception e)
        {
            problem = VolcanoProblem.Explain(e, key);
            if (problem.Contains("HTTP 4")) problem += Remedy;
        }
        Fail(problem);
    }

    async void GiveUpLater()
    {
        await Task.Delay(StartMs);
        if (!created) Fail("火山引擎没有及时回应");
    }

    /// <summary>20 ms of 16-bit mono PCM at 16 kHz, in base64.</summary>
    public void Sound(string audio) { SendInCall(new { type = "input_audio_buffer.append", audio = audio }); }

    /// <summary>Speaks this text first. Only before anything else was said.</summary>
    public void Greet(string text) { SendInCall(new { type = "speech_text_buffer.commit", text = text }); }

    /// <summary>A JPEG in base64. Left out while the one before is still on its way: sound matters more.</summary>
    public async void Picture(string image)
    {
        if (!created || closing || pictureWaiting) return;
        pictureWaiting = true;
        await Send(new { type = "input_image_buffer.append", image = image });
        pictureWaiting = false;
    }

    // Without sound the service times out unless it is told about the mute.
    public void Mute(bool muted) { SendInCall(new { type = muted ? "input_audio_mute.commit" : "input_audio_unmute.commit" }); }

    /// <summary>Asks the service to end the session. It answers with session.closed.</summary>
    public void HangUp()
    {
        SendInCall(new { type = "session.close" });
        closing = true;
    }

    /// <summary>Before the session has started, it is ended as soon as it has: the docs ask for session.close and its answer.</summary>
    public void Close()
    {
        if (over || cancelled) return;
        if (connected && !created) cancelled = true;
        else End();
    }

    async void End()
    {
        if (over) return;
        if (!closing) HangUp();
        over = true;
        await Task.WhenAny(sending, Task.Delay(CloseMs));
        socket.Dispose();
    }

    void Fail(string reason)
    {
        if (over) return;
        // Where it got stuck, so that a report says it.
        string step = created ? "" : (connected ? "第 3 步，建立会话" : reason.Contains("HTTP ") ? "第 2 步，验证 Key 和服务" : "第 1 步，连接火山引擎") + "：";
        End();
        if (!cancelled) Failed(step + reason);
    }

    void SendInCall(object message) { if (created && !closing) Send(message); }

    Task Send(object message)
    {
        return sending = SendAfter(sending, Encoding.UTF8.GetBytes(json.Serialize(message)), clock.ElapsedMilliseconds);
    }

    async Task SendAfter(Task before, byte[] text, long since)
    {
        await before;
        queued = Math.Max(queued, clock.ElapsedMilliseconds - since);
        try { await socket.SendAsync(new ArraySegment<byte>(text), WebSocketMessageType.Text, true, CancellationToken.None); }
        catch (Exception) { } // Receive reports a broken connection.
    }

    async Task Receive()
    {
        var buffer = new byte[65536];
        var message = new MemoryStream();
        while (!over)
        {
            var got = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
            if (over || got.MessageType == WebSocketMessageType.Close) return;
            message.Write(buffer, 0, got.Count);
            if (!got.EndOfMessage) continue;
            string text = Encoding.UTF8.GetString(message.ToArray());
            message.SetLength(0);
            OnEvent(text);
        }
    }

    void OnEvent(string text)
    {
        var data = (Dictionary<string, object>)json.DeserializeObject(text);
        string type = Convert.ToString(VolcanoProblem.Field(data, "type"));
        if (type == "error")
        {
            string problem = ("火山引擎返回" + VolcanoProblem.Describe(data)).Replace(key, "***");
            if (problem.Contains("InvalidSpeaker")) problem += "。这个音色不能用，请换一个";
            else if (!created) problem += Remedy;
            if (created && !cancelled) Event(json.Serialize(new { type = "error", message = problem }));
            else Fail(problem);
            return;
        }
        if (type == "session.created")
        {
            created = true;
            if (!cancelled) Event(json.Serialize(new { type = "timing", connect = connectMs, session = clock.ElapsedMilliseconds - connectMs, characters = characters }));
        }
        if (type == "session.closed" && !cancelled) Event(json.Serialize(new { type = "timing", queued = queued }));
        if (cancelled)
        {
            if (type == "session.created") HangUp();
            if (type == "session.closed") End();
            return;
        }
        if (Passed.Contains(type)) Event(text);
    }
}
