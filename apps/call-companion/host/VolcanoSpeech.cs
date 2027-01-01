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

/// <summary>A piece of a reply that is spoken in one go.</summary>
public class SpeechPart
{
    public int Reply, Number;
    public string Text, Tone;
    public bool First; // nothing was being spoken before it
    public Stopwatch Since; // its first text
    public long Collected, Sent, FirstSound; // ms since then
    public double CutAt; // on the clock of VolcanoSpeech
    public int Tries;
    public bool Dropped, Done, Heard;
    public SilenceTrimmer Trimmer;
    public double SpokenMs; // handed to the page
    public readonly List<byte[]> Waiting = new List<byte[]>(); // sound that came before its turn
}

// Speaks the AI's text with Volcano Engine. The text comes in about as fast as it is spoken, and Volcano waits for enough
// of it, so it is cut into parts here, each sent whole. Two connections take turns: the next part is made while the last
// one still sounds. The sound is handed on strictly in order. Runs on the window's thread only.
// Protocol: docs.volcengine.com/docs/doubao-voice/websocket-bidirectional-streaming-v3
public class VolcanoSpeech
{
    public const string Api = "wss://openspeech.bytedance.com/api/v3/tts/bidirection";
    // GPT-Live doesn't say when a reply ends, so a pause in its text ends a part, a shorter one after a full sentence.
    const int PauseMs = 600, SentencePauseMs = 150;
    // With less than this left to be heard, a part ends at a comma; otherwise it may get longer, for a natural melody.
    const int SoonMs = 1500;
    // No comma for this long, and less left to be heard than Volcano needs for the next sound: a part ends anyway,
    // though never inside a number or a Latin word. The first part is shorter, so that something is heard soon; later ones need some length for a natural melody.
    const int NowMs = 900, LongestWaitMs = 800, LongestFirstWaitMs = 600;
    // Some sessions end without a sound, reason unknown, and the text would be lost.
    // The first sound usually takes 0.5 to 1 s. A part without any after SilentMs is tried once more, and nobody waits longer
    // than StuckMs for one.
    const int SilentMs = 1500, StuckMs = 3000;
    // How long Volcano keeps a session without text isn't documented, only that one without text should be ended at once.
    // So they are opened when the user speaks or text arrives, and replaced or ended when they get old.
    const int FreshMs = 4000, OldMs = 6000, SoonOverMs = 3000;
    const int Longest = 60; // characters
    const int CharacterMs = 200; // about how long one sounds
    const int MostTries = 2;
    // Voice instructions of the 2.0 voices (context_texts): not read out and not charged. They count from the start of a
    // session only. Cloned voices would need another model for them, a slower and less predictable one, so they get none.
    static readonly Dictionary<string, string> Tones = new Dictionary<string, string> {
        { "gentle", "请用温柔、关心的语气，放慢一点说。" }, { "cheerful", "请用轻快、开心的语气说。" } };

    /// <summary>Messages for the page: speech-part, speech-audio, speech-end, speech-times, speech-silent, speech-usage, speech-single, speech-failed.</summary>
    public event Action<object> Tell;

    readonly Func<VolcanoConnection> open;
    readonly List<VolcanoConnection> connections = new List<VolcanoConnection>();
    readonly List<SpeechPart> queue = new List<SpeechPart>(); // not sent yet
    readonly List<SpeechPart> order = new List<SpeechPart>(); // not completely handed on yet
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 50 };
    readonly Stopwatch clock = Stopwatch.StartNew();
    string pending = ""; // text that is not a part yet
    string tone = ""; // of the reply that is coming in, "" until its words show one
    readonly bool tones;
    readonly string keyName;
    int pendingReply, number, sent, charged, toned;
    Stopwatch since, last; // the first and the last text in it
    double soundUntil; // on the clock, as far as it was handed on
    double activeAt = -SoonOverMs; // on the clock: the user or the AI was speaking
    int missed; // parts in a row without a sound
    bool everConnected, single, closed;

    public VolcanoSpeech(string api, string key, bool cloned, string speaker, bool followTone, string keyName)
    {
        this.keyName = keyName;
        tones = followTone && !cloned;
        open = () => new VolcanoConnection(api, key, cloned ? "seed-icl-2.0" : "seed-tts-2.0", speaker);
        timer.Tick += delegate { Split(); Watch(); Refresh(); if (queue.Count > 0 && connections.Any(c => c.Free)) Assign(); };
        timer.Start();
    }

    public void Connect()
    {
        if (closed || connections.Count == (single ? 1 : 2) || connections.Any(c => !c.Connected)) return;
        var added = open();
        connections.Add(added);
        added.Ready += delegate { everConnected = true; Connect(); Assign(); Refresh(); };
        added.Audio += OnAudio;
        added.Finished += (part, characters) => OnFinished(added, part, characters);
        added.Lost += (reason, refused) => OnLost(added, reason, refused);
        added.Start();
    }

    /// <summary>The user is speaking, so an answer will follow: sessions for it are opened now.</summary>
    public void Soon()
    {
        if (closed) return;
        activeAt = clock.ElapsedMilliseconds;
        if (order.Count == 0 && pending == "") tone = "";
        Connect(); // Volcano may have closed one that wasn't used for long
        Refresh();
    }

    // Keeps young sessions ready while there may be text soon, one after the other so that there is always one.
    void Refresh()
    {
        if (closed) return;
        bool wanted = queue.Count > 0 || pending != "" || clock.ElapsedMilliseconds - activeAt < SoonOverMs;
        foreach (var connection in connections.ToArray())
        {
            if (wanted) connection.Prepare(NextTone());
            if (wanted && connection.Free && connection.Tone != NextTone() && MayChange(connection)) connection.Finish();
            if (connection.Free && connection.Age > FreshMs && (!wanted || connection.Age > OldMs || connections.Count > 1 && connections.All(c => c.Free))) connection.Finish();
        }
    }

    string NextTone() { return queue.Count > 0 ? queue[0].Tone : tone; }

    // Another session takes two round trips. No text may have to wait for that: either there is time, or another connection
    // is there for it.
    bool MayChange(VolcanoConnection connection)
    {
        if (queue.Count > 0) return Before(queue[0]) > SoonMs;
        return connections.Any(c => c != connection && (c.Free || c.Part != null));
    }

    // Nobody waits long for a part that stays silent.
    void Watch()
    {
        foreach (var connection in connections.Where(c => c.Part != null && !c.Part.Heard && c.SinceText > SilentMs).ToArray())
        {
            var part = connection.Part;
            Abandon(connection);
            OnSilent(connection, part, "没有及时回应", false);
            if (closed) return;
        }
        if (order.Count == 0) return;
        var next = order[0];
        if (next.Done || clock.ElapsedMilliseconds - Math.Max(soundUntil, next.CutAt) < StuckMs) return;
        queue.Remove(next);
        foreach (var connection in connections.Where(c => c.Part == next).ToArray()) Abandon(connection);
        if (next.Heard) { next.Done = true; HandOn(); }
        else Skip(next);
    }

    // Whatever it still sends isn't used any more.
    void Abandon(VolcanoConnection connection)
    {
        connections.Remove(connection);
        connection.Close();
        Connect();
    }

    void OnSilent(VolcanoConnection connection, SpeechPart part, string reason, bool error)
    {
        if (part.Dropped || part.Done) return;
        Tell(new { type = "speech-silent", part = part.Number, characters = part.Text.Length, attempt = part.Tries, age = connection.AgeAtText, parallel = connections.Count(c => c != connection && c.Part != null),
            after = connection.SinceText, last = connection.LastEvent, status = connection.Status, reason = reason, connection = connection.Id });
        if (part.Tries < MostTries)
        {
            queue.Add(part);
            queue.Sort((a, b) => a.Number - b.Number);
            Assign();
        }
        else if (error) Fail(reason);
        else Skip(part);
    }

    void Skip(SpeechPart part)
    {
        part.Done = true;
        if (++missed >= 2) Fail("火山引擎连续几段没有返回声音");
        else HandOn();
    }

    /// <summary>toneName: how this reply sounds, a key of Tones, or anything else for no particular tone.</summary>
    public void Say(int reply, string text, string toneName)
    {
        if (closed || text == "") return;
        activeAt = clock.ElapsedMilliseconds;
        if (pending != "" && pendingReply != reply) Cut(pending.Length);
        if (pendingReply != reply) tone = "";
        if (tones && tone == "" && Tones.ContainsKey(toneName ?? "")) tone = Tones[toneName];
        if (pending == "") since = Stopwatch.StartNew();
        last = Stopwatch.StartNew();
        pendingReply = reply;
        pending += text;
        Refresh();
        Split();
    }

    void Split()
    {
        while (pending != "")
        {
            int end = PartEnd(pending, Ahead(), since.ElapsedMilliseconds, last.ElapsedMilliseconds);
            if (end == 0) return;
            Cut(end);
        }
    }

    /// <summary>How many characters of the text make the next part now, 0 if it has to wait.</summary>
    public static int PartEnd(string text, double ahead, long waited, long paused)
    {
        const string Sentence = "。！？!?…\n", Clause = "，、；：,;:.";
        bool soon = ahead < SoonMs;
        int best = 0;
        for (int i = 0; i < text.Length && i < Longest; i++)
        {
            bool sentence = Sentence.IndexOf(text[i]) >= 0;
            if (!sentence && (Clause.IndexOf(text[i]) < 0 || ahead == 0 && text[i] == '：')) continue; // 他说： would be an odd start
            char after = i + 1 < text.Length ? text[i + 1] : '\0';
            if (text[i] < 128 && !sentence && !char.IsWhiteSpace(after)) continue; // 3.14 or 1,000
            if (!sentence && i > 0 && char.IsDigit(text[i - 1]) && (after == '\0' || char.IsDigit(after))) continue; // 12：30
            // Very short parts sound odd and may have been the silent ones, so only the first may be like 好的，
            if (i + 1 >= (ahead == 0 ? 3 : soon ? 5 : sentence ? 8 : 25)) best = i + 1;
            if (ahead == 0 && best > 0) break; // the first sound as soon as possible
        }
        if (best > 0)
        {
            while (best < text.Length && "。！？!?…”’」』）)\"".IndexOf(text[best]) >= 0) best++;
            return best;
        }
        string words = text.TrimEnd(' ', '”', '’', '」', '』', '）', '"');
        if (paused >= (words != "" && Sentence.IndexOf(words[words.Length - 1]) >= 0 ? SentencePauseMs : PauseMs)) return text.Length;
        if (text.Length < Longest && (waited < (ahead == 0 ? LongestFirstWaitMs : LongestWaitMs) || ahead > NowMs)) return 0;
        int end = Math.Min(text.Length, Longest);
        while (end > 0 && Joined(text[end - 1]) && (end == text.Length || Joined(text[end]))) end--;
        return end >= 4 ? end : text.Length >= Longest ? Longest : 0;
    }

    static bool Joined(char c) { return c == '：' || (c < 128 && (char.IsLetterOrDigit(c) || ".,:%'-/".IndexOf(c) >= 0)); }

    /// <summary>About how many ms there are still to be heard.</summary>
    double Ahead() { return Before(null); }

    /// <summary>The same up to this part.</summary>
    double Before(SpeechPart part)
    {
        return Math.Max(0, soundUntil - clock.ElapsedMilliseconds) + order.TakeWhile(p => p != part).Sum(p => p.Done && p.Waiting.Count == 0 ? 0 : Math.Max(0, p.Text.Length * CharacterMs - p.SpokenMs));
    }

    void Cut(int end)
    {
        string text = pending.Substring(0, end);
        // A full sentence is followed by a longer pause.
        var trimmer = new SilenceTrimmer(text.IndexOfAny("。！？!?…".ToCharArray(), Math.Max(0, text.Length - 2)) >= 0 ? 250 : 120);
        var part = new SpeechPart { Trimmer = trimmer, Reply = pendingReply, Number = ++number, Text = text, Tone = tone, First = Ahead() == 0, Since = since, Collected = since.ElapsedMilliseconds, CutAt = clock.ElapsedMilliseconds };
        pending = pending.Substring(end);
        since = Stopwatch.StartNew();
        order.Add(part);
        Tell(new { type = "speech-part", reply = part.Reply, part = part.Number, characters = part.Text.Length });
        // Nothing to pronounce: a quotation mark that came late, for example.
        if (!part.Text.Any(char.IsLetterOrDigit)) { part.Done = part.Heard = true; HandOn(); return; }
        queue.Add(part);
        Assign();
    }

    void Assign()
    {
        while (queue.Count > 0 && !closed)
        {
            var free = connections.Where(c => c.Free && c.Age < OldMs).OrderBy(c => c.Tone != queue[0].Tone).ThenBy(c => c.Age).FirstOrDefault();
            if (free == null) break;
            var part = queue[0];
            if (free.Tone != part.Tone && Before(part) > SoonMs) break; // one with its tone is on the way
            queue.RemoveAt(0);
            part.Tries++;
            part.Sent = part.Since.ElapsedMilliseconds;
            sent += part.Text.Length;
            if (free.Tone != "") toned++;
            ShowUsage();
            free.Speak(part);
        }
        if (queue.Count == 0) return;
        Connect();
        Refresh();
    }

    void OnAudio(SpeechPart part, byte[] pcm)
    {
        if (part.Dropped || part.Done) return;
        pcm = part.Trimmer.Next(pcm);
        if (pcm.Length == 0) return;
        missed = 0;
        if (!part.Heard) part.FirstSound = part.Since.ElapsedMilliseconds;
        part.Heard = true;
        if (part == order[0]) HandOn(part, pcm);
        else part.Waiting.Add(pcm);
    }

    void HandOn(SpeechPart part, byte[] pcm)
    {
        Tell(new { type = "speech-audio", reply = part.Reply, part = part.Number, audio = Convert.ToBase64String(pcm) });
        double ms = pcm.Length / 48.0;
        part.SpokenMs += ms;
        soundUntil = Math.Max(soundUntil, clock.ElapsedMilliseconds) + ms;
    }

    // Everything whose turn it is.
    void HandOn()
    {
        while (order.Count > 0)
        {
            var part = order[0];
            foreach (var pcm in part.Waiting) HandOn(part, pcm);
            part.Waiting.Clear();
            if (!part.Done) return;
            order.RemoveAt(0);
            Tell(new { type = "speech-end", part = part.Number, heard = part.Heard });
        }
    }

    void OnFinished(VolcanoConnection connection, SpeechPart part, int characters)
    {
        charged += characters;
        ShowUsage();
        if (!part.Heard) OnSilent(connection, part, connection.Problem ?? "会话正常结束，但没有声音", connection.Problem != null);
        else if (!part.Dropped)
        {
            part.Done = true;
            Tell(new { type = "speech-times", first = part.First, reply = part.Reply, lead = part.Trimmer.LeadMs, tail = part.Trimmer.TailMs, times = new[] { part.Collected, part.Sent - part.Collected, part.FirstSound - part.Sent } });
            HandOn();
        }
        if (closed) return;
        Assign();
        Refresh();
    }

    // A connection can't be used any more. Its part is tried again if nothing of it was heard.
    void OnLost(VolcanoConnection lost, string reason, bool refused)
    {
        if (closed) return;
        connections.Remove(lost);
        bool others = connections.Any(c => c.Connected);
        if (!everConnected) { Fail(reason); return; }
        if (refused && others && !single && lost.Part == null)
        {
            single = true;
            Tell(new { type = "speech-single", reason = reason });
        }
        var part = lost.Part;
        if (part != null && !part.Dropped)
        {
            if (part.Heard) { Fail(reason); return; }
            Connect();
            OnSilent(lost, part, reason, true);
            return;
        }
        if (!others && queue.Count > 0 && (!lost.Connected || ++queue[0].Tries >= MostTries)) { Fail(reason); return; }
        if (queue.Count > 0) Assign();
        else if (lost.Lasted) Connect(); // otherwise the next text does that
    }

    /// <summary>Drops what is left of this reply and the ones before it.</summary>
    public void Cancel(int upTo)
    {
        if (pendingReply <= upTo) pending = tone = "";
        foreach (var part in order.Where(p => p.Reply <= upTo)) part.Dropped = true;
        order.RemoveAll(p => p.Dropped);
        queue.RemoveAll(p => p.Dropped);
        soundUntil = 0;
        HandOn();
    }

    void ShowUsage() { Tell(new { type = "speech-usage", sent = sent, charged = charged, toned = toned }); }

    void Fail(string reason)
    {
        if (closed) return;
        Close();
        if (reason.Contains("HTTP 401") || reason.Contains("HTTP 403")) reason += "。这次用的 Key 是“" + keyName + "”，下次通话前可以换一个 Key";
        Tell(new { type = "speech-failed", error = reason });
    }

    public void Close()
    {
        if (closed) return;
        closed = true;
        timer.Dispose();
        foreach (var connection in connections) connection.Close();
    }
}

// One connection to Volcano: the only place that sends the Volcano key for speech, and only to this API. One session a
// part, never two at once. The next session is opened ahead, so that a part doesn't wait for a round trip.
public class VolcanoConnection
{
    const int LateMs = 10000;
    // A connection or waiting session that was lost sooner than this is opened again only when there is text.
    const int LastedMs = 5000;
    const int StartConnection = 1, FinishConnection = 2, ConnectionStarted = 50, ConnectionFailed = 51;
    const int StartSession = 100, FinishSession = 102, SessionStarted = 150, SessionCanceled = 151, SessionFinished = 152, SessionFailed = 153;
    const int TaskRequest = 200, Response = 352;
    enum State { None, Starting, Open, Speaking, Finishing }

    public event Action Ready; // connected, or free again
    public event Action<SpeechPart, byte[]> Audio;
    /// <summary>With the characters charged as reported by Volcano.</summary>
    public event Action<SpeechPart, int> Finished;
    /// <summary>Raised once. True if Volcano refused or didn't answer, false if the connection just ended.</summary>
    public event Action<string, bool> Lost;

    public SpeechPart Part { get; private set; }
    public bool Connected { get; private set; }
    public bool Free { get { return state == State.Open; } }
    /// <summary>The voice instruction of its open session, or "".</summary>
    public string Tone { get; private set; }
    /// <summary>ms since its open session was opened.</summary>
    public long Age { get { return waiting.ElapsedMilliseconds; } }
    // For the report on a part without a sound. .NET doesn't show the Logid of a connection that worked, but Volcano
    // documents this id of ours for the same purpose.
    public readonly string Id = Guid.NewGuid().ToString();
    public long AgeAtText { get; private set; }
    public long SinceText { get { return text.ElapsedMilliseconds; } }
    public int LastEvent { get; private set; }
    public string Status { get; private set; }
    public string Problem { get; private set; }
    public bool Lasted { get { return waiting.ElapsedMilliseconds > LastedMs; } }

    readonly string api, key, resource, speaker;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly System.Windows.Forms.Timer late = new System.Windows.Forms.Timer { Interval = LateMs };
    readonly ClientWebSocket socket = new ClientWebSocket();
    readonly Stopwatch waiting = new Stopwatch(); // since the session was opened
    readonly Stopwatch text = new Stopwatch(); // since its text was sent
    Task sending = Task.FromResult(0);
    State state = State.None;
    string session;
    bool closed;

    public VolcanoConnection(string api, string key, string resource, string speaker)
    {
        this.api = api;
        this.key = key;
        this.resource = resource;
        this.speaker = speaker;
        Tone = "";
        late.Tick += delegate { late.Stop(); if (!Connected || state != State.None && state != State.Open) Lose("火山引擎没有及时回应", state != State.Finishing); };
    }

    public async void Start()
    {
        string problem = "火山引擎断开了连接";
        bool refused = false;
        Restart(late);
        try
        {
            socket.Options.SetRequestHeader("X-Api-Key", key);
            socket.Options.SetRequestHeader("X-Api-Resource-Id", resource);
            socket.Options.SetRequestHeader("X-Api-Connect-Id", Id);
            socket.Options.SetRequestHeader("X-Control-Require-Usage-Tokens-Return", "text_words");
            // Two small messages follow each other: the text and its end. The second must not wait for an answer to the first.
            ServicePointManager.UseNagleAlgorithm = false;
            await socket.ConnectAsync(new Uri(api), CancellationToken.None);
            if (closed) return;
            Send(StartConnection, null, new { });
            await Receive();
        }
        catch (Exception e)
        {
            problem = VolcanoProblem.Explain(e, key);
            refused = !Connected;
        }
        Lose(problem, refused);
    }

    void Lose(string reason, bool refused)
    {
        if (closed) return;
        End();
        Lost(reason, refused);
    }

    public void Close()
    {
        if (closed) return;
        if (Connected) Send(FinishConnection, null, new { });
        End();
    }

    async void End()
    {
        closed = true;
        state = State.None;
        late.Dispose();
        await Task.WhenAny(sending, Task.Delay(2000));
        socket.Dispose();
    }

    /// <summary>Opens a session if there is none.</summary>
    public void Prepare(string tone)
    {
        if (!Connected || closed || state != State.None) return;
        state = State.Starting;
        session = Guid.NewGuid().ToString();
        Tone = tone;
        var parameters = new Dictionary<string, object> { { "speaker", speaker }, { "audio_params", new { format = "pcm", sample_rate = 24000 } } };
        if (tone != "") parameters["additions"] = json.Serialize(new { context_texts = new[] { tone } }); // JSON inside a string, as documented
        Send(StartSession, session, new {
            user = new { uid = "mondchat-videochat" }, @event = StartSession, @namespace = "BidirectionalTTS",
            req_params = parameters });
    }

    /// <summary>Ends the open session unused.</summary>
    public void Finish()
    {
        state = State.Finishing;
        Send(FinishSession, session, new { });
    }

    public void Speak(SpeechPart part)
    {
        Part = part;
        AgeAtText = Age;
        LastEvent = 0;
        Status = "";
        Problem = null;
        text.Restart();
        state = State.Speaking;
        Send(TaskRequest, session, new { @event = TaskRequest, @namespace = "BidirectionalTTS", req_params = new { text = part.Text } });
        Send(FinishSession, session, new { });
    }

    void OnFrame(byte[] frame)
    {
        int at = (frame[0] & 15) * 4;
        if ((frame[2] & 15) != 0) { Lose("火山引擎返回了压缩数据，这里读不了", true); return; }
        if (frame[1] >> 4 == 15) { Lose("火山引擎返回错误 " + VolcanoFrame.ReadInt(frame, ref at) + "：" + Safe(VolcanoFrame.ReadText(frame, ref at)), true); return; }
        int code = VolcanoFrame.ReadInt(frame, ref at);
        if (code == ConnectionStarted) { Connected = true; Ready(); return; }
        if (code == ConnectionFailed) { Lose(Refusal(Encoding.UTF8.GetString(frame, at, frame.Length - at)), true); return; }
        if (code < SessionStarted || VolcanoFrame.ReadText(frame, ref at) != session) return;
        LastEvent = code;
        if (code == Response)
        {
            int length = VolcanoFrame.ReadInt(frame, ref at);
            if (length == 0 || Part == null) return;
            var pcm = new byte[length];
            Buffer.BlockCopy(frame, at, pcm, 0, length);
            Audio(Part, pcm);
        }
        else if (code == SessionStarted)
        {
            state = State.Open;
            waiting.Restart();
            Ready();
        }
        else if (code == SessionFinished || code == SessionCanceled || code == SessionFailed)
        {
            string text = VolcanoFrame.ReadText(frame, ref at);
            Status = Convert.ToString(Field(text, "status_code"));
            if (code == SessionFailed)
            {
                if (Part == null && !Lasted && state != State.Finishing) { Lose(Refusal(text), true); return; }
                Problem = Refusal(text);
            }
            var spoken = Part;
            Part = null;
            state = State.None;
            if (spoken != null) Finished(spoken, Charged(text));
            else Ready();
        }
    }

    int Charged(string text)
    {
        var usage = Field(text, "usage") as Dictionary<string, object>;
        return usage != null && usage.ContainsKey("text_words") ? Convert.ToInt32(usage["text_words"]) : 0;
    }

    string Refusal(string text)
    {
        return "火山引擎返回错误 " + Field(text, "status_code") + "：" + Safe(Convert.ToString(Field(text, "message")));
    }

    object Field(string text, string name)
    {
        try
        {
            object value;
            ((Dictionary<string, object>)json.DeserializeObject(text.Substring(text.IndexOf('{')))).TryGetValue(name, out value);
            return value;
        }
        catch (Exception) { return null; }
    }

    // In case an error repeats the key.
    string Safe(string text) { return text.Replace(key, "***"); }

    async Task Receive()
    {
        var buffer = new byte[65536];
        var message = new MemoryStream();
        while (!closed)
        {
            var got = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
            if (closed || got.MessageType == WebSocketMessageType.Close) return;
            message.Write(buffer, 0, got.Count);
            if (!got.EndOfMessage) continue;
            byte[] frame = message.ToArray();
            message.SetLength(0);
            Restart(late);
            if (got.MessageType == WebSocketMessageType.Text) Lose("火山引擎返回错误：" + Safe(Encoding.UTF8.GetString(frame)), true);
            else OnFrame(frame);
        }
    }

    void Send(int code, string id, object payload)
    {
        Restart(late);
        sending = SendAfter(sending, VolcanoFrame.Make(0x14, 0x10, code, id, Encoding.UTF8.GetBytes(json.Serialize(payload))));
    }

    async Task SendAfter(Task before, byte[] frame)
    {
        await before;
        try { await socket.SendAsync(new ArraySegment<byte>(frame), WebSocketMessageType.Binary, true, CancellationToken.None); }
        catch (Exception) { } // Receive reports a broken connection.
    }

    static void Restart(System.Windows.Forms.Timer timer) { timer.Stop(); timer.Start(); }
}

// Volcano's sound begins and ends with silence. Most of it is left out: at the start the user would wait for nothing, and
// between two parts it would add up. A little stays, so that no soft consonant is cut and the parts keep a natural gap.
public class SilenceTrimmer
{
    const int Quiet = 150, StartMs = 40, BytesPerMs = 48;
    readonly int endMs;
    readonly MemoryStream held = new MemoryStream(); // silence that is only used if sound follows
    byte[] odd = new byte[0];
    bool begun;
    int after; // bytes of silence already given out since the last sound

    public SilenceTrimmer(int endMs) { this.endMs = endMs; }

    public int LeadMs { get; private set; }
    /// <summary>Of the silence at the end so far.</summary>
    public int TailMs { get { return (int)((after + held.Length) / BytesPerMs); } }

    /// <summary>What can be played now.</summary>
    public byte[] Next(byte[] pcm)
    {
        var all = odd.Concat(pcm).ToArray();
        int length = all.Length & ~1;
        odd = all.Skip(length).ToArray();
        int first = -1, last = -1;
        for (int i = 0; i < length; i += 2)
        {
            if (Math.Abs((int)BitConverter.ToInt16(all, i)) <= Quiet) continue;
            if (first < 0) first = i;
            last = i + 2;
        }
        var ready = new MemoryStream();
        if (first < 0)
        {
            held.Write(all, 0, length);
            if (begun) Release(ready);
            return ready.ToArray();
        }
        held.Write(all, 0, last);
        byte[] sound = held.ToArray();
        held.SetLength(0);
        int from = 0;
        if (!begun)
        {
            int lead = sound.Length - last + first;
            LeadMs = lead / BytesPerMs;
            from = Math.Max(0, lead - StartMs * BytesPerMs);
        }
        begun = true;
        after = 0;
        ready.Write(sound, from, sound.Length - from);
        held.Write(all, last, length - last);
        Release(ready);
        return ready.ToArray();
    }

    // The first endMs of a silence are played in any case.
    void Release(MemoryStream ready)
    {
        byte[] silence = held.ToArray();
        int now = Math.Min(silence.Length, endMs * BytesPerMs - after);
        ready.Write(silence, 0, now);
        after += now;
        held.SetLength(0);
        held.Write(silence, now, silence.Length - now);
    }
}

public static class VolcanoFrame
{
    // Header, event, id if any, payload. Integers are big-endian.
    public static byte[] Make(byte type, byte format, int code, string id, byte[] payload)
    {
        var frame = new MemoryStream();
        frame.Write(new byte[] { 0x11, type, format, 0 }, 0, 4);
        WriteInt(frame, code);
        if (id != null)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(id);
            WriteInt(frame, bytes.Length);
            frame.Write(bytes, 0, bytes.Length);
        }
        WriteInt(frame, payload.Length);
        frame.Write(payload, 0, payload.Length);
        return frame.ToArray();
    }

    static void WriteInt(Stream to, int value)
    {
        to.Write(BitConverter.GetBytes(IPAddress.HostToNetworkOrder(value)), 0, 4);
    }

    public static int ReadInt(byte[] frame, ref int at)
    {
        at += 4;
        return IPAddress.NetworkToHostOrder(BitConverter.ToInt32(frame, at - 4));
    }

    public static string ReadText(byte[] frame, ref int at)
    {
        int length = ReadInt(frame, ref at);
        at += length;
        return Encoding.UTF8.GetString(frame, at - length, length);
    }
}
