using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// The window around the page. It alone reads the keys, makes the connections that need them, and saves the settings.
public partial class HostWindow : Form
{
    const string Title = "Mondchat 视频通话";
    const string Origin = "https://videochat.example";
    const string OpenAiTarget = "Mondchat-videochat/openai-api-key";
    const string VolcanoTarget = "Mondchat-videochat/volcano-api-key";

    readonly string root;
    readonly string characterFolder;
    readonly bool auto;
    readonly string part; // of the check, "" for the main one
    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
    string voicesFile, settingsFile;
    KeyRing keys;
    string volcanoApi = VolcanoSpeech.Api, doubaoApi = DoubaoCall.Api, realtimeApi; // realtimeApi: only for the check
    VoiceSettings settings;
    /// <summary>The settings as this call uses them: a voice call can have a type of its own.</summary>
    VoiceSettings Used { get { return settings.For(voiceCall); } }
    bool WithOpenAi { get { return Used.speaker == "openai" || Used.speaker == "volcano"; } }
    SettingsStore store;
    OwnCharacters ownCharacters { get { return store.Characters; } }
    bool isInCall;
    bool inCall
    {
        get { return isInCall; }
        set { isInCall = value; Presence.MarkCall(value, auto); }
    }
    int call; // counts them
    string liveSession; // of GPT-Live in this call
    string refusal;
    LiveSessions sessions = new LiveSessions("https://api.openai.com/v1");
    VolcanoSpeech speech;
    IServiceCall doubao; // or one of the services for voice calls, which the page speaks to in the same way
    VoiceChanger changer; // while it is turned on
    string changerProgram, changerArguments;

    public HostWindow(string root, bool auto, string part, long agent, long user, EventWaitHandle[] signals, string wish)
    {
        this.agent = agent;
        this.user = user;
        this.wish = agent == 0 ? null : wish;
        this.root = root;
        // They are fetched separately, so there may be none. One part of the check is about exactly that.
        characterFolder = Path.Combine(root, part == "bare" ? @"results\bare\characters" : "characters");
        Directory.CreateDirectory(characterFolder);
        this.auto = auto;
        this.part = part;
        keys = new KeyRing(Path.Combine(root, "keys.json"), "");
        balance = new Balance(Path.Combine(root, "balance.json"), "", Balance.Api);
        voicesFile = Path.Combine(root, "voices.json");
        settingsFile = Path.Combine(root, agent == 0 ? "settings.json" : "settings-agent-" + agent + ".json");
        string tools = Path.Combine(root, "tools");
        changerProgram = Path.Combine(tools, @"vcclient\vcclient-server.exe");
        changerArguments = "--listen 127.0.0.1 --port 0 --token {token} --no-auto-download --data-dir \"" + Path.Combine(tools, "vcclient-data") + "\"";
        Text = Title;
        Font = new Font("Microsoft YaHei UI", 9f);
        float scale;
        using (var graphics = CreateGraphics()) scale = graphics.DpiX / 96;
        ClientSize = new Size((int)(1140 * scale), (int)(780 * scale));
        MinimumSize = SizeFromClientSize(new Size((int)(900 * scale), (int)(600 * scale)));
        StartPosition = FormStartPosition.CenterScreen;
        Controls.Add(view);
        Load += async delegate
        {
            try { await Start(); }
            catch (Exception e) { Fail(e); }
        };
        FormClosing += (s, e) => LeaveCall(e);
        FormClosed += delegate
        {
            CloseSpeech();
            if (doubao != null) doubao.Close();
            if (changer != null) changer.Stop();
            SaveNoteNow();
        };
        Shown += delegate { if (here != null) here.Set(); }; // the ring closes now
        ListenFor(signals);
        if (auto) PrepareCheck();
    }

    async Task Start()
    {
        string imported = auto ? Path.Combine(results, "imported") : Path.Combine(root, "imported");
        // The first call to an AI starts from the user's general choices; after that each AI has its own.
        store = new SettingsStore(settingsFile, auto ? null : Path.Combine(root, "settings.json"), voicesFile, imported, true);
        settings = store.Load();
        WatchSettings();
        opening = TakeOpening();
        await LoadCompanion();
        // Before the first GPT-Live call the browser would try out the graphics card's video encoders: the whole picture
        // can stand still for seconds, and the call waits. The processor encodes the shared picture instead.
        const string NoEncoderTrial = "--disable-accelerated-video-encode";
        // Started from a client's button, a call has no click in the page that would let it make sounds.
        const string SoundAtOnce = " --autoplay-policy=no-user-gesture-required";
        var options = new CoreWebView2EnvironmentOptions(NoEncoderTrial + SoundAtOnce + (auto ? " " + CheckArguments : ""));
        string profile = Path.Combine(root, auto ? ".webview-profile-check" + part : ".webview-profile");
        var environment = await CoreWebView2Environment.CreateAsync(null, profile, options);
        await view.EnsureCoreWebView2Async(environment);
        view.CoreWebView2.SetVirtualHostNameToFolderMapping("videochat.example", Path.Combine(root, "web"), CoreWebView2HostResourceAccessKind.Deny);
        view.CoreWebView2.SetVirtualHostNameToFolderMapping("character.example", characterFolder, CoreWebView2HostResourceAccessKind.Allow);
        view.CoreWebView2.SetVirtualHostNameToFolderMapping("sounds.example", Path.Combine(root, "sounds"), CoreWebView2HostResourceAccessKind.Allow);
        // Only read as data: the page's policy lets no script in from here.
        view.CoreWebView2.SetVirtualHostNameToFolderMapping("imported.example", imported, CoreWebView2HostResourceAccessKind.Allow);
        view.CoreWebView2.NavigationStarting += (s, e) => { if (!e.Uri.StartsWith(Origin + "/")) e.Cancel = true; };
        view.CoreWebView2.NewWindowRequested += (s, e) => { e.Handled = true; if (e.IsUserInitiated) OpenCredit(e.Uri); };
        view.CoreWebView2.WebMessageReceived += OnMessage;
        if (auto && part == "") await CheckVoiceDialog();
        view.CoreWebView2.Navigate(Origin + "/index.html" + (auto ? "?auto=1&part=" + part : "?") + ((wish == "" || wish == "voice") && Obeys ? "&direct=1" : ""));
    }

    /// <summary>The links in the credits and to the bills open in the user's own browser. Nothing else does.</summary>
    void OpenCredit(string address)
    {
        string[] sites = { "https://github.com/mrdoob/three.js", "https://github.com/pixiv/three-vrm", "https://github.com/Sonata1015", "https://space.bilibili.com/", "https://www.bilibili.com/opus/", "https://www.pixiv.net/artworks/", "https://creativecommons.org/licenses/", "https://platform.openai.com/settings/organization/billing/", "https://console.volcengine.com/iam/", "https://aistudio.google.com/", "https://console.grok.com/", "https://bailian.console.aliyun.com/", "https://open.bigmodel.cn/", "https://platform.stepfun.com/" };
        if (!sites.Any(site => address.StartsWith(site, StringComparison.Ordinal))) return;
        if (auto) Tell(new { type = "opened", address = address });
        else System.Diagnostics.Process.Start(address);
    }

    async void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            if (!e.Source.StartsWith(Origin + "/")) return;
            var message = (Dictionary<string, object>)json.DeserializeObject(e.WebMessageAsJson);
            switch ((string)message["type"])
            {
                case "ready":
                    UpdateChanger();
                    ShowState();
                    pageReady = true;
                    if (PaysVolcano) Later(AskBalance());
                    if (wish != null && Obeys) Tell(new { type = "asked", what = wish });
                    break;
                case "save-settings":
                    bool remembered = settings.useMemory;
                    if (!inCall) ChangeSettings((Dictionary<string, object>)message["settings"]);
                    if (settings.useMemory != remembered) await LoadCompanion();
                    UpdateChanger();
                    ShowState();
                    if (PaysVolcano && volcanoLeft == null && !inCall) Later(AskBalance());
                    break;
                case "mode":
                    if (inCall) break;
                    voiceCall = (bool)message["voice"];
                    Text = WindowTitle;
                    if (settings == null) break;
                    UpdateChanger();
                    if (PaysVolcano && volcanoLeft == null && pageReady) Later(AskBalance());
                    break;
                case "key-place": if (!inCall) SetWorkspace((string)message["place"]); break;
                case "began": if (inCall) WatchBalance(); break;
                case "spent": if (inCall) spending = Convert.ToDecimal(message["dollars"]); break;
                case "goodbye": Later(JudgeGoodbye(message["id"], message["lines"])); break;
                case "type-balance": if (!inCall) TypeBalance(message["amount"]); break;
                case "ask-balance": Later(AskBalance()); break;
                case "set-billing-key": if (!inCall && !auto) Later(AskForBillingKey()); break;
                case "delete-billing-key": if (!inCall) DeleteBillingKey(); break;
                case "companion": await LoadCompanion(); ShowState(); break;
                case "recall": await Recall(message["id"], (string)message["query"]); break;
                case "said": if (inCall) Heard((bool)message["me"], (string)message["text"]); break;
                case "note-drop": DropNote(); break;
                case "note-save": await (noteSaved = SaveNote(note)); break;
                case "close": if (auto) Tell(new { type = "closed" }); else Close(); break;
                case "open-client": OpenClient(); break;
                case "set-key": if (!inCall && !auto) AskForKey((string)message["use"], (string)message["id"]); break;
                case "choose-key": if (!inCall) keys.Choose((string)message["use"], (string)message["id"]); ShowState(); break;
                case "delete-key": if (!inCall && !auto) DeleteKey((string)message["use"], (string)message["id"]); break;
                case "design-voice":
                    if (!inCall) using (var dialog = new VoiceDialog(Font, DesignVoice)) dialog.ShowDialog(this);
                    ShowState();
                    break;

                case "character-import": if (!inCall) await ImportCharacter((bool)message["folder"]); break;
                case "character-save": if (!inCall) SaveCharacter(message); break;
                case "character-discard": ownCharacters.Discard((string)message["id"]); break;
                case "character-remove": if (!inCall) RemoveCharacter((string)message["id"]); break;

                case "start": await StartCall(message["id"], (string)message["sdp"], (bool)message["withoutVideo"]); break;
                case "speech-say": if (speech != null) speech.Say(Convert.ToInt32(message["reply"]), (string)message["text"], message.ContainsKey("tone") ? (string)message["tone"] : ""); break;
                case "speech-stop": if (speech != null) speech.Cancel(Convert.ToInt32(message["upTo"])); break;
                case "speech-soon": if (speech != null) speech.Soon(); break;
                case "speech-close": CloseSpeech(); break;
                case "speech-test": // Volcano alone, started by the user's own click
                    if (inCall || Used.speaker != "volcano") break;
                    inCall = true;
                    OpenSpeech();
                    break;

                case "rvc-import": if (!inCall && changer != null) ImportModel(); break;
                case "rvc-remove": if (!inCall && changer != null) RemoveModel((string)message["id"], (string)message["name"]); break;
                case "rvc-select": if (!inCall && changer != null) changer.Select((string)message["id"]); break;
                case "rvc-set": if (!inCall && changer != null) changer.Set(Convert.ToDouble(message["pitch"]), Convert.ToDouble(message["index"])); break;
                case "rvc-download": if (!inCall && changer != null) changer.Download(); break;
                case "rvc-sound": if (changer != null) changer.Sound(Convert.FromBase64String((string)message["audio"])); break;
                case "rvc-close": if (changer != null) changer.End(); break;

                case "doubao-start": await StartDoubao(); break;
                case "doubao-sound": if (doubao != null) doubao.Sound((string)message["audio"]); break;
                case "doubao-greet": if (doubao != null) doubao.Greet((string)message["text"]); break;
                case "doubao-picture": if (doubao != null && !voiceCall) doubao.Picture((string)message["image"]); break;
                case "doubao-mute": if (doubao != null) doubao.Mute((bool)message["muted"]); break;
                case "doubao-close": if (doubao != null) doubao.HangUp(); break;

                // While the user picks what to share, WebView2 takes thumbnails of all windows with a title. Being picked
                // during the one of this window freezes it for good: its capture thread waits in PrintWindow for the
                // browser's main thread, which waits for the capture thread. Without a title this window is left out.
                case "picking":
                    Text = (bool)message["on"] ? "" : WindowTitle;
                    Tell(new { type = "picking" });
                    break;

                case "ended":
                    if (leaving) break;
                    EndCall(!(bool)message["connected"]);
                    if (opening != null) { opening = null; ShowState(); } // the next call is the user's own
                    if ((bool)message["connected"] && message.ContainsKey("seconds")) await MakeNote(TakeSaid(), Convert.ToInt32(message["seconds"])); // a voice test is no call
                    break;
                default: if (auto) await OnCheckMessage(message); break;
            }
        }
        catch (Exception error) { Fail(error); }
    }

    void EndCall(bool hangUp)
    {
        call++;
        if (liveSession != null && hangUp) sessions.HangUp(keys.Read("openai"), liveSession);
        liveSession = null;
        CloseSpeech();
        if (doubao != null) doubao.Close();
        doubao = null;
        if (changer != null) changer.End();
        inCall = false;
        SettleCall();
    }

    void Tell(object message) { view.CoreWebView2.PostWebMessageAsJson(json.Serialize(message)); }

    // ---- Calls ----

    // GPT-Live. The page asks again without video when it is told to fall back, at most once a call.
    async Task StartCall(object id, string offer, bool withoutVideo)
    {
        if (!WithOpenAi) throw new InvalidOperationException("这种通话不连接 OpenAI");
        if (voiceCall && offer.Contains("\nm=video")) throw new InvalidOperationException("语音通话里不能有画面");
        inCall = true;
        int mine = call;
        bool speak = Used.speaker == "volcano";
        // Its own voice isn't heard when Volcano speaks, and a designed one could cost the picture.
        var voice = speak ? store.Voices[0] : store.Voices.First(v => v.id == settings.voice);
        string model = withoutVideo ? LiveSessions.FallbackModel : LiveSessions.Model;
        object reply;
        try
        {
            string key = keys.Read("openai");
            if (key == null) throw new LiveException("还没有选择 OpenAI Key");
            await noteSaved; // so that it already knows about the call before
            if (!withoutVideo) await LoadCompanion();
            if (call != mine) return;
            var created = await sessions.CreateSession(key, model, offer, Instructions(), voice, Used);
            if (call != mine) { sessions.HangUp(key, created[0]); return; } // cancelled meanwhile
            liveSession = created[0];
            string answer = created[1];
            object rvc = null;
            if (settings.rvc && changer != null)
            {
                changer.Begin();
                rvc = new { ready = changer.State == "ready", problem = changer.Problem, name = changer.Name, latency = changer.Latency };
            }
            reply = new { id = id, sdp = answer, speech = speak, rvc = rvc, model = model };
        }
        catch (LiveException error)
        {
            if (call != mine) return;
            speak = false;
            if (error.Status == 400 && voice.description != null && !withoutVideo)
            {
                refusal = error.Message;
                reply = new { id = id, fallback = true };
            }
            else reply = new { id = id, error = withoutVideo ? LiveSessions.Model + "：" + refusal + "；" + model + "：" + error.Message : error.Message };
        }
        Tell(reply);
        if (speak) OpenSpeech();
    }

    // Opened at once, so that the first words don't have to wait for the connection.
    void OpenSpeech()
    {
        CloseSpeech();
        string key = keys.Read("speech");
        if (key == null) { Tell(new { type = "speech-failed", error = "还没有选择火山引擎 Key" }); return; }
        speech = new VolcanoSpeech(volcanoApi, key, settings.volcanoKind == "cloned", settings.volcanoVoice, settings.followTone, keys.NameOf("speech"));
        speech.Tell += Tell;
        speech.Connect();
    }

    void CloseSpeech()
    {
        if (speech != null) speech.Close();
        speech = null;
    }

    // ---- The user's own voice model ----

    // Its program runs only while it is turned on for the call type that uses it.
    void UpdateChanger()
    {
        bool wanted = settings.rvc && Used.speaker == "openai";
        if (wanted == (changer != null)) return;
        if (!wanted) { changer.Stop(); changer = null; return; }
        var started = changer = new VoiceChanger(changerProgram, changerArguments);
        started.Changed += delegate { if (changer == started) Tell(new { type = "rvc", rvc = started.Describe() }); };
        started.Audio += (pcm, end) => Tell(new { type = "rvc-audio", end = end, audio = Convert.ToBase64String(pcm) });
        started.Failed += error => Tell(new { type = "rvc-failed", error = error });
        started.Start();
    }

    void ImportModel()
    {
        string[] files = auto ? CheckFiles() : PickModel();
        string model = files.FirstOrDefault(f => f.EndsWith(".pth", StringComparison.OrdinalIgnoreCase));
        string index = files.FirstOrDefault(f => f.EndsWith(".index", StringComparison.OrdinalIgnoreCase));
        if (model != null || index != null) changer.Import(model, index);
    }

    string[] PickModel()
    {
        using (var dialog = new OpenFileDialog { Title = "选择 RVC v2 模型（.pth）。有 .index 文件的话，按住 Ctrl 一起选", Filter = "RVC 模型 (*.pth;*.index)|*.pth;*.index", Multiselect = true })
            return dialog.ShowDialog(this) == DialogResult.OK ? dialog.FileNames : new string[0];
    }

    void RemoveModel(string id, string name)
    {
        string text = "删除导入的模型“" + name + "”？\n只删除这里的副本，你原来的文件不受影响。";
        if (auto || MessageBox.Show(this, text, "删除模型", MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.OK) changer.Remove(id);
    }

    // ---- The user's own characters ----

    async Task ImportCharacter(bool folder)
    {
        string[] picked = auto ? CheckFiles() : PickCharacter(folder);
        if (picked.Length == 0) { Tell(new { type = "character-copied" }); return; }
        try
        {
            var copy = await Task.Run(() => ownCharacters.Copy(picked));
            Tell(new { type = "character-copied", character = copy });
        }
        catch (ImportException e) { Tell(new { type = "character-copied", error = e.Message }); }
    }

    string[] PickCharacter(bool folder)
    {
        if (folder)
            using (var dialog = new FolderBrowserDialog { Description = "选择角色的文件夹", ShowNewFolderButton = false })
                return dialog.ShowDialog(this) == DialogResult.OK ? new[] { dialog.SelectedPath } : new string[0];
        using (var dialog = new OpenFileDialog { Title = "选择角色文件。PNG 角色请同时选闭嘴和张嘴两张", Filter = OwnCharacters.PickFilter, Multiselect = true })
            return dialog.ShowDialog(this) == DialogResult.OK ? dialog.FileNames : new string[0];
    }

    void SaveCharacter(Dictionary<string, object> message)
    {
        string id = (string)message["id"];
        try
        {
            ownCharacters.Save(id, (string)message["name"], (string)message["kind"], Convert.ToDouble(message["zoom"]), Convert.ToDouble(message["y"]), (bool)message["swapped"], (string)message["portrait"], (string)message["soft"]);
            ChangeSettings(new Dictionary<string, object> { { "character", id } });
            ShowState();
            Tell(new { type = "character-saved" });
        }
        catch (Exception e) { Tell(new { type = "character-saved", error = e is ImportException ? e.Message : "没能保存：" + e.Message }); }
    }

    void RemoveCharacter(string id)
    {
        var one = ownCharacters.All().FirstOrDefault(c => c.id == id);
        if (one == null) return;
        string text = "删除导入的角色“" + one.name + "”？\n只删除这里的副本，你原来的文件不受影响。";
        if (!auto && MessageBox.Show(this, text, "删除角色", MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
        ownCharacters.Remove(id);
        ChangeSettings(new Dictionary<string, object>());
        ShowState();
    }

    async Task StartDoubao()
    {
        var used = Used;
        bool own = RealtimeService.Ids.Contains(used.speaker);
        if (used.speaker != "doubao" && !own || inCall) throw new InvalidOperationException("这种通话不使用豆包");
        inCall = true;
        string key = keys.Read(used.speaker);
        if (key == null) { Tell(new { type = "doubao-failed", error = "还没有选择" + KeyRing.CompanyName(used.speaker) + " Key" }); return; }
        if (used.speaker == "qwen" && keys.PlaceOf("qwen") == null) { Tell(new { type = "doubao-failed", error = "还没有填阿里云的业务空间 ID" }); return; }
        int mine = call;
        await noteSaved;
        await LoadCompanion();
        if (call != mine) return; // cancelled meanwhile
        string instructions = Instructions() + (used.Guidance() == "" ? "" : "\n\n" + used.Guidance());
        if (own) doubao = new RealtimeCall(RealtimeService.For(used.speaker, used.RealtimeVoice(), instructions, keys.PlaceOf(used.speaker), Hello), realtimeApi == null ? null : realtimeApi + "/" + used.speaker, key);
        else doubao = new DoubaoCall(doubaoApi, key, instructions, settings.volcanoVoice, settings.Speed());
        doubao.Event += data => view.CoreWebView2.PostWebMessageAsJson("{\"type\":\"doubao-event\",\"event\":" + data + "}");
        doubao.Failed += error => Tell(new { type = "doubao-failed", error = error });
        doubao.Start();
    }

    string Persona() { return File.ReadAllText(Path.Combine(root, "persona.md"), Encoding.UTF8); }

    /// <summary>How to follow the user's tone, apart from the persona, which is the user's own text.</summary>
    string Tone() { return settings.followTone ? "\n\n" + File.ReadAllText(Path.Combine(root, "tone.md"), Encoding.UTF8).Trim() : ""; }

    // ---- Settings and keys ----

    /// <summary>What the AI says first, or null.</summary>
    string Hello { get { return opening != null ? "喂，" + opening : settings.greet ? Greeting(DateTime.Now.Hour) : null; } }

    void SetWorkspace(string typed)
    {
        string place = RealtimeService.Place(typed);
        if (place != null || typed.Trim() == "") keys.SetPlace("qwen", place);
        ShowState();
        if (place == null && typed.Trim() != "") Tell(new { type = "wrong-place" });
    }

    /// <summary>What the page shows. Of the keys it learns only the names.</summary>
    void ShowState()
    {
        var names = VolcanoVoices.NamesAndIds;
        Tell(new {
            type = "state", settings = settings, sounds = store.Sounds(), agent = DescribeCompanion(), client = Client != null, answered = opening != null, greeting = Hello, installed = CallTools.Installed(root, characterFolder).Select(c => c["id"]), characters = ownCharacters.All(), rvc = changer == null ? null : changer.Describe(), voices = store.Voices.Select(v => new { id = v.id, name = v.name }),
            volcanoVoices = Enumerable.Range(0, names.Length / 2).Select(i => new { id = names[i * 2 + 1], name = names[i * 2] }),
            keys = keys.Describe() });
        ShowBalance();
    }

    /// <summary>Goes on beside everything else.</summary>
    async void Later(Task task)
    {
        try { await task; }
        catch (Exception error) { Fail(error); }
    }

    void ChangeSettings(IDictionary<string, object> change)
    {
        settings = store.With(change);
        try { store.Save(settings); }
        catch (Exception e) { Fail(new IOException("设置这次有效，但没能保存：" + e.Message)); }
        saved = store.Stamp(keys.File);
    }

    async Task DesignVoice(string name, string description) { settings = await CallTools.Create(sessions, keys, store, name, description); }

    void DeleteKey(string use, string id)
    {
        string name = keys.NameOf(use, id);
        if (name == null) return;
        string text = "从这台电脑删除 " + KeyRing.CompanyName(use) + " 的“" + name + "”？\n以后要用时需要重新填写。";
        if (MessageBox.Show(this, text, "删除 Key", MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
        keys.Delete(use, id);
        ShowState();
    }

    void AskForKey(string use, string id)
    {
        using (var dialog = new KeyDialog(Font, KeyRing.CompanyName(use), id == "" ? keys.NewName(use) : keys.NameOf(use, id), id == "", (name, key) => keys.Save(use, id, name, key))) dialog.ShowDialog(this);
        ShowState();
    }

    void Fail(Exception e)
    {
        if (auto) FailCheck(e);
        else MessageBox.Show(this, e.Message, Title);
    }
}
