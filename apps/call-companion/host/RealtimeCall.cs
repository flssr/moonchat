using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

/// <summary>What the page's DoubaoCall talks to. All kinds give it the same events, named as Doubao names them.</summary>
public interface IServiceCall
{
    event Action<string> Event;
    event Action<string> Failed;
    void Start();
    void Sound(string audio);
    void Greet(string text);
    void Picture(string image);
    void Mute(bool muted);
    void HangUp();
    void Close();
}

// A voice call with Gemini, Grok, Qwen, GLM or StepAudio, each with the user's own key. This class holds the key and the
// connection. What differs between the services is in RealtimeService. No pictures, no recording, and it never reconnects or
// changes to another model by itself. Runs on the window's thread only.
public class RealtimeCall : IServiceCall
{
    const int StartMs = 10000;
    const int CloseMs = 3000;
    const int SilenceMs = 100;

    public event Action<string> Event;
    public event Action<string> Failed;

    readonly RealtimeService service;
    readonly string address, key;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
    readonly ClientWebSocket socket = new ClientWebSocket();
    readonly Stopwatch clock = new Stopwatch();
    Task sending = Task.FromResult(0);
    long connectMs, queued;
    bool connected, created, closing, over, muted;

    /// <summary>address: where to connect instead of the service, for the unattended check, or null.</summary>
    public RealtimeCall(RealtimeService service, string address, string key)
    {
        this.service = service;
        this.address = address;
        this.key = key;
        service.Say = Say;
        service.Send = message => { if (!over) Send(message); };
        service.Ready = OnReady;
        service.Refused = problem => { if (created) Say(new { type = "error", message = Clean(problem) }); else Fail(problem); };
    }

    public async void Start()
    {
        string problem = service.Company + " 断开了连接";
        GiveUpLater();
        try
        {
            ServicePointManager.UseNagleAlgorithm = false; // as in DoubaoCall
            if (service.KeyHeader != null) socket.Options.SetRequestHeader(service.KeyHeader, "Bearer " + key);
            clock.Start();
            // Gemini takes the key in the address, so the address must not get into any message.
            await socket.ConnectAsync(new Uri((address ?? service.Address) + (service.KeyHeader == null ? "?key=" + Uri.EscapeDataString(key) : "")), CancellationToken.None);
            if (over) return;
            connected = true;
            connectMs = clock.ElapsedMilliseconds;
            Send(service.Setup());
            await Receive();
            string why = socket.CloseStatusDescription;
            if (!string.IsNullOrEmpty(why)) problem = (SaysKey(why) ? service.Company + " 的 Key 无效" : problem) + "：" + why;
        }
        catch (Exception e) { problem = Explain(e); }
        Fail(problem);
    }

    async void GiveUpLater()
    {
        await Task.Delay(StartMs);
        if (!created) Fail(service.Company + " 没有及时回应");
    }

    static bool SaysKey(string text) { return Regex.IsMatch(text, "api.?key|unauthori[sz]ed|authenticat", RegexOptions.IgnoreCase); }

    string Clean(string text) { return text.Replace(key, "***").Replace(Uri.EscapeDataString(key), "***"); }

    string Explain(Exception e)
    {
        for (; e != null; e = e.InnerException)
        {
            var web = e as WebException;
            var response = web == null ? null : web.Response as HttpWebResponse;
            if (response == null) continue;
            int status = (int)response.StatusCode;
            string what = status == 401 || status == 403 ? " 的 Key 无效，或没有开通这个模型" : status == 429 ? " 的额度用完了，或请求太多" : " 拒绝连接";
            return service.Company + what + "（HTTP " + status + "）" + VolcanoProblem.Details(VolcanoProblem.Body(response));
        }
        return connected ? "和 " + service.Company + " 的连接中断了" : "连不上 " + service.Company + "，请检查网络或代理";
    }

    void OnReady()
    {
        if (created || over) return;
        created = true;
        Say(new { type = "session.created" });
        Say(new { type = "timing", connect = connectMs, session = clock.ElapsedMilliseconds - connectMs, characters = service.Instructions.Length });
    }

    public void Sound(string audio) { if (created && !closing && !muted) Send(service.Sound(Convert.FromBase64String(audio))); }

    public void Greet(string text) { if (created && !closing) service.Greet(text); }

    public void Picture(string image) { throw new InvalidOperationException("语音通话里不能有画面"); }

    // The services find the end of what the user says by the silence after it. Without any sound they would go on waiting,
    // and some hang up. So while the microphone is muted they get silence made here.
    public async void Mute(bool on)
    {
        if (muted == on) return;
        muted = on;
        var silence = new byte[16000 / 1000 * SilenceMs * 2];
        while (muted && created && !closing && !over)
        {
            Send(service.Sound(silence));
            await Task.Delay(SilenceMs);
        }
    }

    /// <summary>These services have no message for the end of a call: closing the connection is the end.</summary>
    public async void HangUp()
    {
        if (closing || over) return;
        closing = true;
        Say(new { type = "timing", queued = queued });
        await sending;
        await CloseSocket();
        if (!over) Say(new { type = "session.closed" });
    }

    async Task CloseSocket()
    {
        if (!connected) return;
        try
        {
            var bye = socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None);
            await Task.WhenAny(bye, Task.Delay(CloseMs));
        }
        catch (Exception) { } // gone already
    }

    public async void Close()
    {
        if (over) return;
        over = true;
        if (!closing) await CloseSocket();
        socket.Dispose();
    }

    void Fail(string reason)
    {
        if (over || closing) return;
        string step = created ? "" : (connected ? "第 3 步，建立会话" : reason.Contains("HTTP ") ? "第 2 步，验证 Key" : "第 1 步，连接 " + service.Company) + "：";
        Close();
        Failed(step + Clean(reason));
    }

    void Say(object data) { if (!over) Event(json.Serialize(data)); }

    void Send(object message) { sending = SendAfter(sending, Encoding.UTF8.GetBytes(json.Serialize(message)), clock.ElapsedMilliseconds); }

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
            message.Write(buffer, 0, got.Count); // Gemini sends its JSON as binary messages
            if (!got.EndOfMessage) continue;
            string text = Encoding.UTF8.GetString(message.ToArray());
            message.SetLength(0);
            var data = json.DeserializeObject(text) as Dictionary<string, object>;
            if (data != null && !closing) service.Handle(data);
        }
    }
}
