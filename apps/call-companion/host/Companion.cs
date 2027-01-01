using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Timer = System.Windows.Forms.Timer;

// The AI this window calls, when a client started it for one: its persona and memories before the call, and what it
// remembers of the call afterwards. The page learns its name and what is about to be remembered, not the memories.
public partial class HostWindow
{
    const int ContextMs = 2000, RecallMs = 1000, RecordMs = 5000;
    const int LongestPersona = 5000, LongestMemory = 4000;

    long agent, user; // MondChat account ids, 0 when started by hand
    JadekaninchenLink link;
    Dictionary<string, object> companion; // the answer of Jadekaninchen, null without one
    string companionProblem;
    int companionAsked;
    CallNote note;
    Timer noteTimer;
    int NoteMs = 20000;
    string opening; // why the AI called by itself, while it is the one who did
    readonly List<object> spoken = new List<object>(); // in this call: only here until there is a note
    DateTime firstWord;
    bool leaving;
    bool voiceCall; // the page has chosen a call without pictures. It can't change during one

    string TakeOpening() { return agent == 0 ? null : Opening.Take(auto ? results : root, agent); }

    string CompanionName { get { return companion == null ? null : CallNote.Clean(companion["displayName"] as string, 30); } }
    string WindowTitle { get { return CompanionName == null ? (voiceCall ? "Mondchat 语音通话测试" : Title) : "和" + CompanionName + (voiceCall ? "语音通话" : "视频通话"); } }

    object DescribeCompanion()
    {
        if (agent == 0) return null;
        return new { name = CompanionName, problem = companionProblem, memory = companion != null && settings.useMemory };
    }

    static string PartOfDay(int hour) { return hour < 5 ? "深夜" : hour < 9 ? "早上" : hour < 12 ? "上午" : hour < 14 ? "中午" : hour < 18 ? "下午" : hour < 23 ? "晚上" : "深夜"; }
    static string Greeting(int hour) { return (hour < 5 || hour >= 23 ? "这么晚还没睡呀" : hour < 9 ? "早呀" : hour < 12 ? "上午好呀" : hour < 14 ? "中午好呀" : hour < 18 ? "下午好呀" : "晚上好呀") + "，我在呢。"; }

    async Task LoadCompanion()
    {
        if (agent == 0) return;
        if (link == null) link = new JadekaninchenLink(agent, user);
        int mine = ++companionAsked;
        bool memory = settings.useMemory;
        try
        {
            var found = await link.Context(memory, ContextMs);
            if (mine != companionAsked) return;
            companion = found;
            companionProblem = null;
        }
        catch (LinkException e)
        {
            if (mine != companionAsked) return;
            companion = null;
            companionProblem = e.Message;
        }
        Text = WindowTitle;
    }

    // ---- Before a call ----

    string FromFile(string name) { return File.ReadAllText(Path.Combine(root, name), Encoding.UTF8).Trim(); }

    /// <summary>What the AI has to know about ending a call. See web/goodbye.js.</summary>
    string Ending() { return "\n\n" + FromFile("hangup.md") + (voiceCall ? "\n\n这是语音通话：你看不到对方，对方也只看得到你的头像。不要说你看见了什么，也不要请对方给你看东西。" : ""); }

    /// <summary>Without a companion: the user's own persona.md.</summary>
    string Instructions()
    {
        if (companion == null) return Persona() + Tone() + Ending();
        var persona = (Dictionary<string, object>)companion["persona"];
        string content = (persona["content"] as string ?? "").Trim();
        if (content.Length > LongestPersona) content = content.Substring(0, LongestPersona);
        string text = "你是" + CompanionName + "，正在和用户进行语音或视频通话。你们平时在 Mondchat 上打字聊天。\n你的性格设定：\n" + content + "\n\n" + FromFile("call.md") + Tone() + Ending();
        if (opening != null) text += "\n\n这次是你主动打给对方的，对方刚接。你打来是因为：“" + CallNote.Clean(opening, 100) + "”。你先开口说这件事，然后听对方说；对方不想聊或在忙，就大方地结束，不要挽留或埋怨。";
        if (!settings.useMemory) return text;
        text += "\n\n" + FromFile("memory.md");
        if (WithOpenAi) text += "\n- 对方提到以前的事，而你在 <memory> 里找不到时，可以委托（delegate）查一次聊天记忆，再回答。它只能查你们俩的聊天，不能联网。";
        return text + "\n\n<memory data-only=\"true\">\n" + Memories(companion, DateTime.Now) + "\n</memory>";
    }

    static IEnumerable<string> Texts(object list) { return list == null ? new string[0] : ((IEnumerable)list).OfType<string>(); }

    static string Memories(Dictionary<string, object> from, DateTime now)
    {
        var text = new StringBuilder();
        text.Append(now.ToString("现在是 yyyy年M月d日 dddd HH:mm", new System.Globalization.CultureInfo("zh-CN"))).Append("，").Append(PartOfDay(now.Hour)).Append("。");
        DateTime last;
        text.Append(DateTime.TryParse(from["lastMessageAt"] as string, null, System.Globalization.DateTimeStyles.AdjustToUniversal, out last) ? "你们上次说话是" + Ago(now.ToUniversalTime() - last) + "。" : "你们还没有聊过天。");
        var mood = from["mood"] as Dictionary<string, object>;
        string level = mood == null ? "" : mood["level"] as string;
        string feels = level == "bright" ? "很开心" : level == "good" ? "不错" : level == "low" ? "有点低落" : level == "sad" ? "有点难过" : "";
        if (feels != "") text.Append("\n你现在的心情：").Append(feels).Append("。");
        string summary = CallNote.Clean(from["summary"] as string, 600);
        if (summary != "") text.Append("\n以前聊天的摘要：").Append(summary);
        foreach (var part in new[] { new { title = "你记得的事：", list = from["facts"] }, new { title = "关于你自己：", list = from["self"] } })
        {
            var facts = Texts(part.list).Select(f => CallNote.Clean(f, 160)).Where(f => f != "").ToList();
            if (facts.Count > 0) text.Append("\n").Append(part.title).Append(string.Concat(facts.Select(f => "\n- " + f)));
        }
        // The newest lines are worth most, so the oldest are left out first.
        const string Recent = "\n最近的聊天，从早到晚：";
        var recent = new List<string>();
        int left = LongestMemory - text.Length - Recent.Length;
        foreach (var line in ((IEnumerable)from["recent"]).Cast<Dictionary<string, object>>().Reverse())
        {
            string said = "\n" + ((string)line["dir"] == "in" ? "对方：" : "你：") + CallNote.Clean(line["text"] as string, 200);
            if (said.Length > left) break;
            left -= said.Length;
            recent.Insert(0, said);
        }
        if (recent.Count > 0) text.Append(Recent).Append(string.Concat(recent));
        return text.Length > LongestMemory ? text.ToString(0, LongestMemory) : text.ToString();
    }

    static string Ago(TimeSpan time)
    {
        if (time.TotalMinutes < 5) return "刚刚";
        if (time.TotalHours < 1) return " " + (int)time.TotalMinutes + " 分钟前";
        return time.TotalDays < 1 ? " " + (int)time.TotalHours + " 小时前" : " " + (int)time.TotalDays + " 天前";
    }

    // ---- During a call ----

    /// <summary>A failure stays silent: the AI then just doesn't remember.</summary>
    async Task Recall(object id, string query)
    {
        var found = new string[0];
        query = CallNote.Clean(query, 200);
        if (inCall && settings.useMemory && companion != null && query != "")
            try { found = Texts((await link.Recall(query, RecallMs))["snippets"]).Take(4).Select(s => CallNote.Clean(s, 100)).ToArray(); }
            catch (LinkException) { }
        Tell(new { id = id, snippets = found });
    }

    // ---- After a call ----

    void Heard(bool me, string text)
    {
        if (agent == 0 || !settings.keepCalls) return;
        if (spoken.Count == 0) firstWord = DateTime.UtcNow;
        var last = spoken.Count == 0 ? null : (Dictionary<string, object>)spoken[spoken.Count - 1];
        if (last != null && (bool)last["me"] == me) last["text"] = (string)last["text"] + text;
        else spoken.Add(new Dictionary<string, object> { { "me", me }, { "text", text } });
    }

    object[] TakeSaid()
    {
        var said = spoken.ToArray();
        spoken.Clear();
        return said;
    }

    /// <summary>Closing the window during a call ends it like hanging up: what was said is not lost.</summary>
    async void LeaveCall(FormClosingEventArgs e)
    {
        if (!inCall || leaving) return;
        leaving = true;
        int seconds = spoken.Count == 0 ? 0 : (int)(DateTime.UtcNow - firstWord).TotalSeconds;
        EndCall(true);
        if (e.CloseReason != CloseReason.UserClosing)
        {
            // Windows is shutting down: no time for more than this.
            var quick = new CallNote(TakeSaid()) { voice = voiceCall, seconds = seconds, started = DateTime.UtcNow.AddSeconds(-seconds) };
            if (quick.BothSpoke && (note == null || note.saved || note.dropped)) note = quick;
            return;
        }
        e.Cancel = true;
        Hide();
        view.CoreWebView2.Navigate("about:blank"); // the microphone is off at once
        const int SummaryMs = 8000;
        try { await Task.WhenAny(MakeNote(TakeSaid(), seconds), Task.Delay(SummaryMs)); }
        finally { Close(); }
    }

    async Task MakeNote(object said, int seconds)
    {
        if (agent == 0) return;
        if (!settings.keepCalls) { Tell(new { type = "note", state = "off" }); return; }
        var mine = new CallNote(said) { voice = voiceCall, seconds = Math.Max(0, Math.Min(86400, seconds)), started = DateTime.UtcNow.AddSeconds(-seconds) };
        if (!mine.BothSpoke) { Tell(new { type = "note", state = "nothing" }); return; }
        await SaveNote(note); // the one before, if it is still waiting
        note = mine;
        Tell(new { type = "note", state = "making" });
        string key = WithOpenAi ? keys.Read("openai") : null;
        bool written = false;
        if (key != null)
            try { written = mine.Read(await sessions.Respond(key, mine.Request(CompanionName ?? "AI")), json); }
            catch (LiveException) { }
        if (mine.dropped || mine.saving || mine.saved) return;
        if (!written) mine.Simple();
        Tell(new { type = "note", state = "ready", summary = mine.summary, facts = mine.facts, simple = !written, seconds = NoteMs / 1000 });
        if (mine.saveWhenReady) { await SaveNote(mine); return; }
        noteTimer = new Timer { Interval = NoteMs, Enabled = true };
        noteTimer.Tick += async delegate { await SaveNote(mine); };
    }

    void StopNoteTimer()
    {
        if (noteTimer != null) noteTimer.Dispose();
        noteTimer = null;
    }

    async Task SaveNote(CallNote one)
    {
        if (one == null || one.dropped || one.saving || one.saved) return;
        if (one.summary == null) { one.saveWhenReady = true; return; }
        StopNoteTimer();
        one.saving = true;
        string problem = null;
        try
        {
            await (link ?? new JadekaninchenLink(agent, user)).Record(one, RecordMs);
            one.saved = true;
        }
        catch (LinkException e) { problem = e.Message; }
        one.saving = false;
        if (one == note) Tell(new { type = "note", state = one.saved ? "saved" : "failed", problem = problem });
    }

    void DropNote()
    {
        if (note == null || note.saving || note.saved) return;
        StopNoteTimer();
        note.dropped = true;
        Tell(new { type = "note", state = "dropped" });
    }

    /// <summary>The window closes: whatever wasn't refused is written now, without waiting for a better summary.</summary>
    void SaveNoteNow()
    {
        var one = note;
        if (one == null || one.dropped || one.saving || one.saved) return;
        if (one.summary == null) one.Simple();
        one.saved = true;
        try { (link ?? new JadekaninchenLink(agent, user)).Record(one, 2500).Wait(3000); }
        catch (AggregateException) { }
    }
}
