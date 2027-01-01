using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

// The unattended check: made-up keys and local stand-ins for OpenAI, Volcano speech and Doubao. The page's side is web/checks.js.
public partial class HostWindow
{
    string CheckSuffix { get { return "-check" + part; } } // parts that run at the same time have their own
    const string OpenAiTestKey = "sk-made-up-key-for-the-unattended-check";
    const string VolcanoTestKey = "volcano-made-up-key-for-the-unattended-check";
    const string CheckTitle = "MondchatVideochatUnattendedCheck";
    const string CheckArguments = "--auto-select-window-capture-source-by-title=" + CheckTitle;
    const string CheckDescription = "温暖的成年女声，标准普通话，语速适中。";
    const string CheckStyle = "轻声细语，带一点笑意。";

    string results;
    HttpListener standIn;
    string standInAnswer;
    readonly Queue<int> standInStatus = new Queue<int>();
    readonly List<string> requests = new List<string>();
    readonly VolcanoStandIn volcanoStandIn = new VolcanoStandIn(VolcanoTestKey);
    DoubaoStandIn doubaoStandIn = new DoubaoStandIn(VolcanoTestKey);
    readonly VoiceChangerStandIn changerStandIn = new VoiceChangerStandIn();
    readonly Queue<string[]> filesToImport = new Queue<string[]>();
    int changerProcess;
    string dialogError;

    void PrepareCheck()
    {
        results = Path.Combine(root, "results", part);
        Directory.CreateDirectory(Path.Combine(results, "ui"));
        voicesFile = Path.Combine(results, "voices-check.json");
        settingsFile = Path.Combine(results, "settings-check.json");
        string keysFile = Path.Combine(results, "keys-check.json");
        File.Delete(keysFile);
        keys = new KeyRing(keysFile, CheckSuffix);
        PrepareSpending();
        File.Delete(voicesFile);
        File.Delete(settingsFile);
        if (part != "dial") File.Delete(Path.Combine(results, CallSounds.FileName)); // there dial-check.mjs has put one
        CredentialStore.Write(OpenAiTarget + CheckSuffix, OpenAiTestKey);
        CredentialStore.Write(VolcanoTarget + CheckSuffix, VolcanoTestKey);

        var probe = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        int port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();
        // What the check shares: a small window of its own that keeps changing.
        var shared = new Form { Text = CheckTitle, ClientSize = new Size(480, 320), StartPosition = FormStartPosition.Manual, Location = new Point(40, 40) };
        var number = new Label { Dock = DockStyle.Fill, Font = new Font(Font.FontFamily, 48), TextAlign = ContentAlignment.MiddleCenter };
        shared.Controls.Add(number);
        var changes = new Timer { Interval = 100, Enabled = true };
        changes.Tick += delegate { number.Text = Environment.TickCount.ToString(); };
        Load += delegate { shared.Show(); };
        standIn = new HttpListener();
        standIn.Prefixes.Add("http://localhost:" + port + "/");
        standIn.Start();
        sessions = new LiveSessions("http://localhost:" + port + "/v1");
        balance = new Balance(Path.Combine(results, "balance-check.json"), CheckSuffix, "http://localhost:" + port);
        volcanoApi = "ws://localhost:" + port + "/volcano";
        doubaoApi = "ws://localhost:" + port + "/doubao";
        PrepareRealtime(port);
        // In place of vcclient-server: a process that only says where the stand-in is, and waits.
        changerProgram = Path.Combine(Environment.SystemDirectory, "cmd.exe");
        changerArguments = "/d /c echo vcclient-server: http://localhost:" + port + VoiceChangerStandIn.Path + " {token}& set /p x=";
        foreach (string file in new[] { "v1.pth", "测试声音.pth", "测试声音.index", "另一个.pth" }) File.WriteAllText(Path.Combine(results, file), file.StartsWith("v1") ? "v1" : "v2 " + file);
        filesToImport.Enqueue(new[] { "v1.pth" });
        filesToImport.Enqueue(new[] { "测试声音.index", "测试声音.pth" });
        filesToImport.Enqueue(new[] { "另一个.pth" });
        Load += delegate { ServeStandIn(); };
        if (part == "import") PrepareImports();
        if (part == "memory") NoteMs = 2000;
        if (part == "keys") doubaoStandIn = new DoubaoStandIn(SecondTestKey);
        var limit = new Timer { Interval = 400000, Enabled = true };
        limit.Tick += delegate { FailCheck(new TimeoutException("no result after 400 s")); };
    }

    // What the page then "picks": see checkImports in web/checks.js.
    void PrepareImports()
    {
        string old = Path.Combine(results, "imported");
        if (Directory.Exists(old)) Directory.Delete(old, true);
        filesToImport.Clear();
        foreach (string name in new[] { "closed", "open", "闭眼" })
            using (var picture = new Bitmap(400, 600))
            using (var g = Graphics.FromImage(picture))
            {
                g.FillEllipse(Brushes.SandyBrown, 80, 40, 240, 260);
                g.FillRectangle(Brushes.SteelBlue, 100, 300, 200, 300);
                foreach (int x in new[] { 140, 220 }) g.FillEllipse(Brushes.Black, x, name == "闭眼" ? 150 : 135, 40, name == "闭眼" ? 6 : 36);
                g.FillEllipse(Brushes.DarkRed, 170, 220, 60, name == "open" ? 50 : 6);
                picture.Save(Path.Combine(results, name + ".png"), System.Drawing.Imaging.ImageFormat.Png);
            }
        File.WriteAllText(Path.Combine(results, "live2d.moc3"), "MOC3");
        File.WriteAllText(Path.Combine(results, "notes.docx"), "x");
        File.WriteAllText(Path.Combine(results, "broken.vrm"), "not a vrm, but long enough to look at");
        File.WriteAllText(Path.Combine(results, "broken.zip"), "not a zip");
        Zip("pack.zip", zip => {
            string pack = Path.Combine(characterFolder, "glm");
            foreach (string file in Directory.GetFiles(pack, "*", SearchOption.AllDirectories)) Entry(zip, "glm/" + file.Substring(pack.Length + 1).Replace('\\', '/'), File.ReadAllBytes(file));
        });
        Zip("escape.zip", zip => Entry(zip, "../../escaped.png", new byte[10]));
        Zip("live2d.zip", zip => Entry(zip, "model/x.model3.json", new byte[10]));
        Zip("bomb.zip", zip => { var zeros = new byte[1024 * 1024]; using (var s = zip.CreateEntry("a.png").Open()) for (int i = 0; i < 257; i++) s.Write(zeros, 0, zeros.Length); });
    }

    void Zip(string name, Action<ZipArchive> fill)
    {
        using (var zip = new ZipArchive(File.Create(Path.Combine(results, name)), ZipArchiveMode.Create)) fill(zip);
    }

    static void Entry(ZipArchive zip, string name, byte[] content) { using (var s = zip.CreateEntry(name).Open()) s.Write(content, 0, content.Length); }

    async Task OnCheckMessage(Dictionary<string, object> message)
    {
        switch ((string)message["type"])
        {
            case "mock-answer": standInAnswer = (string)message["sdp"]; break;
            case "check-statuses": foreach (object status in (object[])message["statuses"]) standInStatus.Enqueue(Convert.ToInt32(status)); break;
            case "check-volcano":
                volcanoStandIn.Refusals = Convert.ToInt32(message["refusals"]);
                volcanoStandIn.RoundTrip = Convert.ToInt32(message["roundTrip"]);
                volcanoStandIn.SynthesisMs = Convert.ToInt32(message["synthesis"]);
                volcanoStandIn.CharacterMs = Convert.ToInt32(message["character"]);
                volcanoStandIn.OnlyOne = (bool)message["onlyOne"];
                volcanoStandIn.OneSession = (bool)message["oneSession"];
                volcanoStandIn.IdleMs = Convert.ToInt32(message["idle"]);
                volcanoStandIn.QuietMs = Convert.ToInt32(message["quiet"]);
                break;
            case "check-volcano-fault":
                volcanoStandIn.Silent = Convert.ToInt32(message["silent"]);
                volcanoStandIn.Hanging = Convert.ToInt32(message["hanging"]);
                volcanoStandIn.Errors = Convert.ToInt32(message["errors"]);
                break;
            case "check-volcano-drop": volcanoStandIn.DropNext = true; break;
            case "check-volcano-texts":
                Tell(new { type = "texts", texts = volcanoStandIn.Texts, additions = volcanoStandIn.Additions, connections = volcanoStandIn.Connections.Count });
                break;
            case "check-doubao":
                if (message.ContainsKey("refusals")) doubaoStandIn.Refusals = Convert.ToInt32(message["refusals"]);
                if (message.ContainsKey("late")) doubaoStandIn.LateMs = Convert.ToInt32(message["late"]);
                if (message.ContainsKey("greets")) doubaoStandIn.GreetMs = Convert.ToInt32(message["greets"]);
                if (message.ContainsKey("refuseSession")) doubaoStandIn.RefuseSession = true;
                if (message.ContainsKey("say")) foreach (object data in (object[])message["say"]) doubaoStandIn.Say(data);
                if (message.ContainsKey("error")) doubaoStandIn.Repeat((string)message["error"]);
                if (message.ContainsKey("drop")) doubaoStandIn.Drop();
                break;
            case "check-rvc":
                if (message.ContainsKey("delay")) changerStandIn.DelayMs = Convert.ToInt32(message["delay"]);
                if (message.ContainsKey("drop")) changerStandIn.Drop();
                if (message.ContainsKey("remove")) changerProgram = Path.Combine(results, "missing.exe");
                break;
            case "check-counts":
                if (changer != null && changer.State != "missing") changerProcess = changer.ProcessId;
                Tell(new { type = "counts", openai = requests.Count, volcano = volcanoStandIn.Connections.Count + volcanoStandIn.Texts.Count, doubao = doubaoStandIn.Saw.Count, sounds = doubaoStandIn.Sounds, pictures = doubaoStandIn.Pictures, loudest = doubaoStandIn.Loudest, loud = doubaoStandIn.Loud, fastest = doubaoStandIn.Fastest, saw = doubaoStandIn.Saw.Where(s => s[0] != '{'), size = doubaoStandIn.PictureSize,
                    rvc = changerStandIn.Connections, rvcSamples = changerStandIn.Samples, rvcStarted = changerProcess != 0, rvcRunning = System.Diagnostics.Process.GetProcesses().Any(p => p.Id == changerProcess && changerProcess != 0) });
                break;
            case "check-resize":
                ClientSize = new Size(Convert.ToInt32(message["width"]), Convert.ToInt32(message["height"]));
                Tell(new { type = "resized" });
                break;
            case "check-pick":
                filesToImport.Enqueue(((object[])message["files"]).Select(f => ((string)f).Replace("{characters}", characterFolder).Replace("{sample}", Path.Combine(root, "samples"))).ToArray());
                break;
            case "check-file": File.WriteAllBytes(Path.Combine(results, Path.GetFileName((string)message["name"])), Convert.FromBase64String((string)message["content"])); Tell(new { type = "filed" }); break;
            case "check-folders": Tell(new { type = "folders", folders = Directory.GetDirectories(Path.Combine(results, "imported")).Select(Path.GetFileName), escaped = File.Exists(Path.Combine(results, "escaped.png")) || File.Exists(Path.Combine(results, "imported", "escaped.png")) }); break;
            case "check-reload": settings = store.Load(); ShowState(); break;
            case "check-picture": await Picture((string)message["name"]); Tell(new { type = "pictured" }); break;
            // Screen sharing needs a real user gesture, which a script click is not.
            case "user-click": await DevTools("Runtime.evaluate", new { expression = "document.getElementById(" + json.Serialize(message["id"]) + ").click()", userGesture = true }); break;
            case "check-realtime": CheckRealtime(message); break;
            case "check-key": CheckKey(message); break;
            case "check-memory": CheckMemory(message); break;
            case "check-outside": CheckOutside(message); break;
            case "check-spending": await CheckSpending(message); break;
            case "check-asked": Asked((string)message["what"]); Tell(new { type = "was-asked" }); break;
            case "results": Finish(message["results"]); break;
        }
    }

    string[] CheckFiles() { return filesToImport.Dequeue().Select(f => Path.Combine(results, f)).ToArray(); }

    Task<string> DevTools(string method, object arguments) { return view.CoreWebView2.CallDevToolsProtocolMethodAsync(method, json.Serialize(arguments)); }

    async Task Picture(string name)
    {
        foreach (var size in new[] { new Size(900, 600), new Size(1920, 1080) })
        {
            await DevTools("Emulation.setDeviceMetricsOverride", new { width = size.Width, height = size.Height, deviceScaleFactor = 1, mobile = false });
            await Task.Delay(350);
            var shot = (Dictionary<string, object>)json.DeserializeObject(await DevTools("Page.captureScreenshot", new { format = "png" }));
            File.WriteAllBytes(Path.Combine(results, "ui", name + "-" + size.Width + "x" + size.Height + ".png"), Convert.FromBase64String((string)shot["data"]));
        }
        await DevTools("Emulation.clearDeviceMetricsOverride", new { });
    }

    async void ServeStandIn()
    {
        try
        {
            while (true) await AnswerStandIn(await standIn.GetContextAsync());
        }
        catch (Exception e) { requests.Add(e.Message); }
    }

    async Task AnswerStandIn(HttpListenerContext context)
    {
        string path = context.Request.Url.AbsolutePath;
        if (path == "/volcano") { volcanoStandIn.Serve(context); return; }
        if (path.StartsWith(VoiceChangerStandIn.Path + "/")) { changerStandIn.Serve(context); return; }
        if (path.StartsWith("/realtime/")) { realtimeStandIn.Serve(context); return; }
        if (path == "/doubao") { doubaoStandIn.Serve(context); return; }
        if (path == "/") { AnswerBalance(context); return; }
        bool keyArrived = context.Request.Headers["Authorization"] == "Bearer " + OpenAiTestKey;
        int status = standInStatus.Count > 0 && !path.EndsWith("/hangup") ? standInStatus.Dequeue() : 201;
        object answer;
        string text;
        using (var reader = new StreamReader(context.Request.InputStream, Encoding.UTF8)) text = await reader.ReadToEndAsync();
        var body = json.DeserializeObject(text) as Dictionary<string, object>;
        if (path == "/v1/live/sessions/live_test/hangup")
        {
            requests.Add(string.Format("{0} {1} key={2} {3}", context.Request.HttpMethod, path, keyArrived, text));
            answer = new { };
            status = 200;
        }
        else if (path == "/v1/responses" && text.Contains("\"goodbye\""))
        {
            judged.Add(text);
            await Task.Delay(300);
            answer = GoodbyeAnswer();
        }
        else if (path == "/v1/responses")
        {
            noteRequests.Add(new { key = keyArrived, status = status, body = body });
            answer = NoteAnswer();
        }
        else if (path == "/v1/audio/voices")
        {
            requests.Add(string.Format("{0} {1} key={2} {3} -> {4}", context.Request.HttpMethod, path, keyArrived, text, status));
            answer = new { @object = "audio.voice", id = "voice_check", name = body["name"], created_at = 0, type = "prompt", prompt = body["prompt"] };
        }
        else
        {
            var session = (Dictionary<string, object>)body["session"];
            instructionsSeen.Add((string)session["instructions"]);
            string offer = (string)((Dictionary<string, object>)body["transport"])["sdp"];
            object voice = ((Dictionary<string, object>)((Dictionary<string, object>)session["audio"])["output"])["voice"];
            requests.Add(string.Format("{0} {1} key={2} {3} voice={4} eagerness={5} added={6} offer={7} video={8} -> {9}", context.Request.HttpMethod, path, keyArrived, session["model"], json.Serialize(voice), session.ContainsKey("speech_eagerness") ? session["speech_eagerness"] : "-", AfterPersona((string)session["instructions"]), offer.StartsWith("v=0"), Regex.IsMatch(offer, "m=video [1-9]"), status));
            while (status < 400 && standInAnswer == null) await Task.Delay(20);
            answer = new { session = new { id = "live_test" }, transport = new { type = "webrtc", sdp = standInAnswer } };
        }
        // Like OpenAI, a 401 repeats the key: it must not get any further than LiveSessions.
        if (status >= 400) answer = new { error = new { code = "check_" + status, message = status == 401 ? "Incorrect API key provided: " + OpenAiTestKey : "refused by the stand-in" } };
        byte[] reply = Encoding.UTF8.GetBytes(json.Serialize(answer));
        context.Response.StatusCode = status;
        context.Response.ContentType = "application/json";
        context.Response.OutputStream.Write(reply, 0, reply.Length);
        context.Response.Close();
    }

    string AfterPersona(string instructions)
    {
        if (!instructions.StartsWith(Persona())) return "no persona";
        string tone = "\n\n" + File.ReadAllText(Path.Combine(root, "tone.md"), Encoding.UTF8).Trim(), rest = instructions.Substring(Persona().Length);
        if (!rest.Contains(Ending())) return "nothing about the end";
        rest = rest.Replace(Ending(), "");
        return "[" + (rest.StartsWith(tone) ? "{tone}" + rest.Substring(tone.Length) : rest).Replace("\n", "|") + "]";
    }

    // Uses the real dialog: the first try fails and must not be repeated, the second one works.
    async Task CheckVoiceDialog()
    {
        standInStatus.Enqueue(500);
        using (var dialog = new VoiceDialog(Font, DesignVoice))
        {
            dialog.Show(this);
            dialog.NameBox.Text = "检查用声音";
            dialog.DescriptionBox.Text = CheckDescription;
            dialog.CreateButton.PerformClick();
            while (!dialog.CreateButton.Enabled) await Task.Delay(50);
            await Task.Delay(500);
            dialogError = dialog.State.Text;
            using (var picture = new Bitmap(dialog.Width, dialog.Height))
            {
                dialog.DrawToBitmap(picture, new Rectangle(Point.Empty, dialog.Size));
                picture.Save(Path.Combine(results, "voice-dialog.png"));
            }
            dialog.CreateButton.PerformClick();
            while (dialog.Visible) await Task.Delay(50);
        }
    }

    object CheckOpenAi()
    {
        const string Create = "POST /v1/audio/voices key=True {\"type\":\"prompt\",\"name\":\"检查用声音\",\"prompt\":\"" + CheckDescription + "\",\"model\":\"auto\"} -> ";
        const string Session = "POST /v1/live/sessions key=True ";
        const string Voice = " voice={\"id\":\"voice_check\"} eagerness=";
        const string Designed = Voice + "- added=[{tone}||你的声音：" + CheckDescription + "] offer=True ";
        const string Guided = "||说话方式：语速加快一些，但吐字要清楚。" + CheckStyle + "] offer=True ";
        const string AsSet = Session + "gpt-live-1.2" + Voice + "low added=[{tone}||你的声音：" + CheckDescription + Guided + "video=True -> 201";
        const string HungUp = "POST /v1/live/sessions/live_test/hangup key=True ";
        const string WithVolcano = Session + "gpt-live-1.2 voice=\"marin\" eagerness=low added=[{tone}||" + LiveSessions.ShortStart + "||说话方式：" + CheckStyle + "] offer=True video=True -> 201";
        var expected = new[] {
            Create + "500", Create + "201",
            Session + "gpt-live-1.2" + Designed + "video=True -> 400", Session + "gpt-live-1.1" + Designed + "video=False -> 201", // falls back
            Session + "gpt-live-1.2" + Designed + "video=True -> 400", Session + "gpt-live-1.1" + Designed + "video=False -> 400", // only once
            Session + "gpt-live-1.2" + Designed + "video=True -> 401", // other errors don't fall back
            Session + "gpt-live-1.2 voice=\"marin\" eagerness=- added=[{tone}] offer=True video=True -> 400", // nor does a built-in voice
            Session + "gpt-live-1.2 voice=\"bailin\" eagerness=low added=[{tone}" + Guided + "video=True -> 400", // from here with settings
            AsSet, HungUp, AsSet, HungUp, AsSet, // cancelled before the answer, before the connection, and before the session
            AsSet, AsSet, AsSet, AsSet, // connected, slow character, no character, and the rest
            AsSet, AsSet, AsSet, AsSet, AsSet, AsSet, // one for each new character, and Claude to compare
            AsSet, AsSet.Replace("{tone}", ""), // about the expressions, the second one without following the tone
            AsSet, AsSet, AsSet, AsSet, AsSet, // about the voice changer
            WithVolcano, WithVolcano, WithVolcano, WithVolcano, WithVolcano,
            WithVolcano, WithVolcano, // silent parts and other faults
            WithVolcano, WithVolcano.Replace("{tone}", ""), WithVolcano }; // the tone: on, off, and with a cloned voice
        string saved = File.ReadAllText(voicesFile);
        string settingsText = File.ReadAllText(settingsFile);
        string wantedText = json.Serialize(new VoiceSettings { greet = false, voice = "marin", eagerness = "low", pace = "fast", style = CheckStyle, speaker = "doubao", volcanoKind = "cloned", volcanoVoice = "S_check", character = "kimi" });
        return new {
            requestsAsExpected = requests.SequenceEqual(expected), requests = requests, dialogError = dialogError,
            savedSettings = Sorted(settingsText) == Sorted(wantedText), sameText = settingsText == wantedText, settingsText = settingsText, wantedText = wantedText,
            savedVoice = saved == json.Serialize(new[] { new Voice { id = "voice_check", name = "检查用声音", description = CheckDescription } }) };
    }

    /// <summary>.NET doesn't promise an order for the fields it writes.</summary>
    string Sorted(string text) { return string.Join("\n", json.Deserialize<Dictionary<string, object>>(text).OrderBy(p => p.Key, StringComparer.Ordinal).Select(p => p.Key + "=" + json.Serialize(p.Value))); }

    object CheckChanger()
    {
        const string Api = "/api/v1";
        string setup = "PATCH " + Api + "/settings " + json.Serialize(new { backend = "directml", gpu_device = GraphicsCards.Largest(), noise_gate = true, prevent_sleep = false });
        const string Route = "PUT " + Api + "/route {\"input\":\"ws\",\"output\":\"ws\"}";
        const string Hello = "{\"type\":\"hello\",\"sample_rate\":16000,\"format\":\"i16\",\"channels\":1,\"out_sample_rate\":24000,\"out_format\":\"i16\"}";
        const string StartIt = "POST " + Api + "/start?wait_ms=90000";
        string upload = "POST " + Api + "/models/upload?name=";
        var expected = new[] {
            setup, Route, Hello,
            upload + "v1 v1",
            upload + Uri.EscapeDataString("测试声音") + " v2 测试声音.pth", "POST " + Api + "/models/model-1/select",
            "PUT " + Api + "/models/model-1/index v2 测试声音.index", "PATCH " + Api + "/settings {\"index_ratio\":0.5}",
            "POST " + Api + "/shared-models/download", StartIt,
            "PATCH " + Api + "/settings {\"pitch_shift\":4,\"index_ratio\":0.5}", StartIt,
            "PATCH " + Api + "/settings {\"pitch_shift\":4,\"index_ratio\":0.75}", StartIt,
            upload + Uri.EscapeDataString("另一个") + " v2 另一个.pth", "POST " + Api + "/models/model-2/select", StartIt,
            "DELETE " + Api + "/models/model-2", "POST " + Api + "/models/model-1/select", StartIt,
            setup, Route, Hello, StartIt }; // started again after it was gone
        return new { asExpected = changerStandIn.Saw.SequenceEqual(expected), tokens = changerStandIn.Tokens.Count, unauthorized = changerStandIn.Unauthorized, saw = changerStandIn.Saw };
    }

    object CheckVolcano()
    {
        // Every connection: signed in, one session after another, one whole text in each, and said goodbye unless it was lost.
        const string Session = "100 \\{\"speaker\":\"(zh_female_xiaohe_uranus_bigtts|S_check)\",\"audio_params\":\\{\"format\":\"pcm\",\"sample_rate\":24000\\}(,\"additions\":\"\\{\\\\\"context_texts\\\\\":\\[\\\\\"请用[^\\\\\"]+\\\\\"\\]\\}\")?\\}\n";
        const string Shape = "^connect key=True seed-(tts|icl)-2\\.0 id=True( -> 403\n|\n1\n(" + Session + "(200 [^\n]+\n)?102\n)*(" + Session + "(200 [^\n]+\n)?)?(2\n)?)$";
        var connections = volcanoStandIn.Connections.Select(c => string.Join("\n", c) + "\n").ToList();
        var odd = connections.Where(c => !Regex.IsMatch(c, Shape) || c.Contains("BAD") || c.Contains("seed-icl") && c.Contains("additions") || c.Contains("seed-icl") != c.Contains("S_check") && !c.Contains("403")).ToList();
        // text, ms still to be heard, ms since its first and since its last piece, and how much of it makes a part
        var cuts = new List<string>();
        Action<string, double, long, long, int> cut = (text, ahead, waited, paused, want) =>
        {
            int got = VolcanoSpeech.PartEnd(text, ahead, waited, paused);
            if (got != want) cuts.Add(text + ": " + got + " instead of " + want);
        };
        cut("好的，", 0, 0, 0, 3); // the first comma is enough when nothing sounds
        cut("嗯，", 0, 0, 0, 0); // too short
        cut("好的，我先看", 5000, 0, 0, 0); // there is time: a longer part sounds better
        cut("我先看看这个。", 5000, 0, 100, 0);
        cut("我先看看这个。", 5000, 0, 150, 7);
        cut("我先看看这个问题。然后", 5000, 0, 0, 9);
        cut("他说：“好的。”然后", 0, 0, 0, 8); // the quotation mark stays with its sentence
        cut("圆周率是3.14159", 0, 1200, 0, 4); // never inside a number
        cut("价格是1,000元左右", 0, 1200, 0, 11);
        cut("现在是12：", 0, 0, 0, 0);
        cut("现在是12：30", 0, 1200, 0, 0);
        cut("这个叫GPT-Li", 0, 1200, 0, 0); // nor inside a Latin word
        cut("我们来看GPT-Li", 0, 1200, 0, 4);
        cut("Hello there. How", 0, 0, 0, 12);
        cut("当然，我先看", 0, 0, 0, 3); // the first sound as soon as possible
        cut("好的，我先看", 800, 0, 0, 0); // but no very short part later
        cut("他说：我先看", 0, 0, 0, 0); // an odd start
        cut("今天我们先", 0, 599, 0, 0);
        cut("今天我们先", 0, 600, 0, 5); // no mark for too long
        cut("今天我们先", 1000, 5000, 0, 0); // but only when it would get quiet
        cut("今天我们先", 500, 800, 0, 5);
        cut("今天我们先", 5000, 0, 600, 5);
        return new { asExpected = odd.Count == 0 && cuts.Count == 0, delayedAsExpected = connections.Count > 5, saw = odd.Concat(cuts), connections = volcanoStandIn.Connections, texts = volcanoStandIn.Texts };
    }

    object CheckDoubao()
    {
        Func<string, string> create = tone => json.Serialize(new {
            type = "session.create",
            session = new {
                model = new Version(1, 3, 0, 0).ToString(), instructions = Persona() + tone + Ending() + "\n\n说话方式：" + CheckStyle,
                audio = new {
                    input = new { format = new { type = "pcm", rate = 16000 } },
                    output = new { format = new { type = "pcm_s16le", rate = 24000 }, voice = "S_check", speed = 20, loudness = 0 } } },
            extension = new { video = new { frame_format = "JPEG", frame_rate = 2 } } });
        string session = create("\n\n" + File.ReadAllText(Path.Combine(root, "tone.md"), Encoding.UTF8).Trim());
        var expected = new[] {
            "connect key=True -> 403",
            "connect key=True", session, "session.close", // cancelled before it has started
            "connect key=True", create(""), // the session is refused, and it doesn't follow the tone
            "connect key=True", session, "input_audio_mute.commit", "input_audio_unmute.commit", "session.close",
            "connect key=True", session }; // the last connection is dropped
        return new { asExpected = doubaoStandIn.Saw.SequenceEqual(expected), problem = doubaoStandIn.Problem, saw = doubaoStandIn.Saw };
    }

    void Finish(object page)
    {
        string stored = CredentialStore.Read(OpenAiTarget + CheckSuffix);
        if (part == "ring")
        {
            // Ends in the middle of a call, as if the user had closed the window.
            FormClosed += delegate { DeleteTestKeys(); File.WriteAllText(Path.Combine(results, "closed.txt"), inCall ? "IN A CALL" : "ok"); };
            File.WriteAllText(Path.Combine(results, "results.json"), json.Serialize(new { page = page, instructions = instructionsSeen, inCall = inCall }));
            Close();
            return;
        }
        DeleteTestKeys();
        if (part != "")
        {
            File.WriteAllText(Path.Combine(results, "results.json"), json.Serialize(part == "memory" ? (object)new { page = page, instructions = instructionsSeen, notes = noteRequests, doubao = doubaoStandIn.Saw } : new { page = page }));
            Close();
            return;
        }
        var report = new {
            page = page, openai = CheckOpenAi(), volcano = CheckVolcano(), doubao = CheckDoubao(), rvc = CheckChanger(), credentialRoundTrip = stored == OpenAiTestKey,
            credentialDeleted = keys.Read("openai") == null && keys.Read("speech") == null && keys.Read("doubao") == null };
        File.WriteAllText(Path.Combine(results, "results.json"), json.Serialize(report));
        Close();
    }

    void DeleteTestKeys()
    {
        CredentialStore.Delete(OpenAiTarget + CheckSuffix);
        CredentialStore.Delete(VolcanoTarget + CheckSuffix);
        DeleteAddedKeys();
        DeleteRealtimeKeys();
        balance.DeleteKey();
    }

    void FailCheck(Exception e)
    {
        DeleteTestKeys();
        File.WriteAllText(Path.Combine(results, "error.txt"), e.ToString());
        Close();
    }
}
