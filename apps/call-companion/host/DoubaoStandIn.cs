using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

// The service's side of a Doubao call for the unattended check. What it says is told by the check.
public class DoubaoStandIn
{
    /// <summary>Everything received, sound and pictures as counts.</summary>
    public readonly List<string> Saw = new List<string>();
    public int Refusals, Sounds, Pictures;
    public bool RefuseSession;
    /// <summary>How long a session takes to start.</summary>
    public int LateMs;
    /// <summary>How long a greeting takes to come. 0: none comes.</summary>
    public int GreetMs;
    /// <summary>Packets that were not silent, and the most packets within 200 ms: 10 is as fast as they are spoken.</summary>
    public int Loud, Fastest;
    readonly Queue<long> arrivals = new Queue<long>();
    readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
    /// <summary>The loudest sample received, 0 to 32768.</summary>
    public int Loudest;
    public string PictureSize = "";
    public string Problem = "";

    readonly string key;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
    WebSocket socket;
    Task sending = Task.FromResult(0);

    public DoubaoStandIn(string key) { this.key = key; }

    public async void Serve(HttpListenerContext context)
    {
        bool refuse = Refusals-- > 0;
        Saw.Add("connect key=" + (context.Request.Headers["X-Api-Key"] == key) + (refuse ? " -> 403" : ""));
        if (refuse) { VolcanoStandIn.Refuse(context, context.Request.Headers["X-Api-Key"]); return; }
        try
        {
            socket = (await context.AcceptWebSocketAsync(null)).WebSocket;
            var buffer = new byte[65536];
            var message = new MemoryStream();
            bool muted = false;
            while (true)
            {
                var got = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
                if (got.MessageType == WebSocketMessageType.Close) return;
                message.Write(buffer, 0, got.Count);
                if (!got.EndOfMessage) continue;
                string text = Encoding.UTF8.GetString(message.ToArray());
                message.SetLength(0);
                if (got.MessageType != WebSocketMessageType.Text) Problem += "binary frame; ";
                var data = (Dictionary<string, object>)json.DeserializeObject(text);
                string type = (string)data["type"];
                if (type == "input_audio_buffer.append")
                {
                    Sounds++;
                    if (muted) Problem += "sound while muted; ";
                    byte[] pcm = Convert.FromBase64String((string)data["audio"]);
                    arrivals.Enqueue(clock.ElapsedMilliseconds);
                    while (arrivals.Peek() < clock.ElapsedMilliseconds - 200) arrivals.Dequeue();
                    Fastest = Math.Max(Fastest, arrivals.Count);
                    if (Enumerable.Range(0, pcm.Length / 2).Any(i => Math.Abs((int)BitConverter.ToInt16(pcm, i * 2)) > 1000)) Loud++;
                    if (pcm.Length != 640) Problem += pcm.Length + " bytes of sound; ";
                    for (int i = 0; i + 1 < pcm.Length; i += 2) Loudest = Math.Max(Loudest, Math.Abs((int)BitConverter.ToInt16(pcm, i)));
                }
                else if (type == "input_image_buffer.append")
                {
                    Pictures++;
                    byte[] jpeg = Convert.FromBase64String((string)data["image"]);
                    if (jpeg[0] != 0xFF || jpeg[1] != 0xD8) Problem += "not a JPEG; ";
                    using (var picture = Image.FromStream(new MemoryStream(jpeg)))
                    {
                        PictureSize = picture.Width + "x" + picture.Height;
                        if (Math.Min(picture.Width, picture.Height) > 720) Problem += "too large; ";
                    }
                }
                else
                {
                    Saw.Add(type == "session.create" ? text : type);
                    if (type == "input_audio_mute.commit") muted = true;
                    if (type == "input_audio_unmute.commit") muted = false;
                    if (type == "session.create" && RefuseSession) { RefuseSession = false; Repeat("45000001"); }
                    else if (type == "session.create" && LateMs > 0) SayLater(new { type = "session.created", session = new { id = "dialog" } });
                    else if (type == "session.create") Say(new { type = "session.created", session = new { id = "dialog" } });
                    if (type == "speech_text_buffer.commit" && GreetMs > 0) SayGreeting();
                    if (type == "session.close") Say(new { type = "session.closed" });
                }
            }
        }
        catch (WebSocketException) { } // the host hung up
        catch (Exception e) { Problem += e; }
    }

    /// <summary>Sends an event. A "seconds" field becomes that much sound in delta, in pieces.</summary>
    public void Say(object data)
    {
        var message = data as Dictionary<string, object>;
        if (message != null && message.ContainsKey("late")) { SayPaced(message); return; }
        if (message == null || !message.ContainsKey("seconds")) { sending = SendAfter(sending, json.Serialize(data)); return; }
        byte[] pcm = VolcanoStandIn.Sound(Convert.ToInt32(message["seconds"]));
        for (int i = 0; i < pcm.Length; i += 9601)
            sending = SendAfter(sending, json.Serialize(new { type = "response.output_audio.delta", delta = Convert.ToBase64String(pcm.Skip(i).Take(9601).ToArray()) }));
    }

    // Sound like from far away: a piece of 100 ms every 90 ms, each as many ms late as told, none before the one before it.
    async void SayPaced(Dictionary<string, object> message)
    {
        const int Piece = 4800;
        var late = (object[])message["late"];
        byte[] pcm = VolcanoStandIn.Sound(Convert.ToInt32(message["seconds"]));
        var clock = System.Diagnostics.Stopwatch.StartNew();
        for (int i = 0; i * Piece < pcm.Length; i++)
        {
            long wait = i * 90 + Convert.ToInt32(late[i % late.Length]) - clock.ElapsedMilliseconds;
            if (wait > 0) await Task.Delay((int)wait);
            Say(new { type = "response.output_audio.delta", delta = Convert.ToBase64String(pcm.Skip(i * Piece).Take(Piece).ToArray()) });
        }
    }

    // As in the docs' example: no response.created and no text.
    async void SayGreeting()
    {
        await Task.Delay(GreetMs);
        Say(new { type = "response.output_audio.started" });
        Say(new Dictionary<string, object> { { "seconds", 2 } });
        Say(new { type = "response.output_audio.done" });
    }

    async void SayLater(object data) { await Task.Delay(LateMs); Say(data); }

    public void Repeat(string code) { Say(new { type = "error", error = new { code = code, message = "refused by the stand-in " + key } }); }

    public void Drop() { socket.Abort(); }

    async Task SendAfter(Task before, string text)
    {
        await before;
        try { await socket.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(text)), WebSocketMessageType.Text, true, CancellationToken.None); }
        catch (Exception) { } // the host hung up
    }
}
