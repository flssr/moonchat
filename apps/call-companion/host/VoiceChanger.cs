using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

// Changes a voice with the user's own RVC model on this computer. The work is done by vcclient-server.exe
// (github.com/w-okada/voice-changer, v3, MIT), a program without a window that this class starts, talks to on 127.0.0.1
// with a random token, and ends. It keeps the imported models and the settings of each in its data folder.
// API: docs/api.md there. Runs on the window's thread only.
public class VoiceChanger
{
    const int LaunchMs = 15000;
    const int LoadMs = 90000;
    public const int InputRate = 16000; // all that RVC listens to
    const int OutputRate = 24000;

    /// <summary>What Describe returns is different now.</summary>
    public event Action Changed;
    /// <summary>During a call: 16-bit PCM at 24 kHz, and how many samples of the call's input it was made from.</summary>
    public event Action<byte[], long> Audio;
    /// <summary>The program or the connection is gone.</summary>
    public event Action<string> Failed;

    /// <summary>starting, missing, empty (no model), files (shared files are missing), loading, ready or failed</summary>
    public string State = "starting";
    /// <summary>Why the last thing asked for didn't work, or "".</summary>
    public string Problem = "";
    public string Name { get { return selected == null ? "" : (string)selected["name"]; } }
    /// <summary>What the conversion itself holds back, in ms, besides the length of a block.</summary>
    public double Latency;
    public int ProcessId { get { return process.Id; } }

    readonly string program, arguments;
    readonly string token = RandomToken();
    readonly HttpClient http = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromMinutes(5) };
    readonly ClientWebSocket socket = new ClientWebSocket();
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
    readonly IntPtr job = CreateJobObject(IntPtr.Zero, null);
    Process process;
    string address;
    List<Dictionary<string, object>> models = new List<Dictionary<string, object>>();
    Dictionary<string, object> selected;
    double missingBytes, arrivedBytes;
    bool busy, over, inCall;
    long sent, before; // samples: since connecting, and of these before the call
    Task sending = Task.FromResult(0);

    public VoiceChanger(string program, string arguments)
    {
        this.program = program;
        this.arguments = arguments;
    }

    public object Describe()
    {
        var settings = selected == null ? null : (Dictionary<string, object>)selected["settings"];
        return new {
            state = State, problem = Problem, busy = busy, program = program,
            models = models.Select(m => new { id = m["id"], name = m["name"] }), selected = selected == null ? null : selected["id"],
            hasIndex = selected != null && (bool)selected["has_index"],
            pitch = settings == null ? 0 : settings["pitch_shift"], index = settings == null ? 0 : settings["index_ratio"],
            missingMb = Math.Round(missingBytes / 1e6), arrivedMb = Math.Round(arrivedBytes / 1e6) };
    }

    // ---- The program ----

    public async void Start()
    {
        if (!File.Exists(program)) { State = "missing"; Changed(); return; }
        try
        {
            address = await Launch();
            if (over) return;
            http.DefaultRequestHeaders.Add("Authorization", "Bearer " + token);
            var info = await Api("GET", "/info");
            // It would take the first graphics card, often the slow one inside the processor.
            await Api("PATCH", "/settings", new { backend = info["recommended_backend"], gpu_device = GraphicsCards.Largest(), noise_gate = true, prevent_sleep = false });
            await Api("PUT", "/route", new { input = "ws", output = "ws" });
            socket.Options.Proxy = null;
            socket.Options.SetRequestHeader("Authorization", "Bearer " + token);
            await socket.ConnectAsync(new Uri(address.Replace("http://", "ws://") + "/ws/audio"), CancellationToken.None);
            await Send(Encoding.UTF8.GetBytes(json.Serialize(new { type = "hello", sample_rate = InputRate, format = "i16", channels = 1, out_sample_rate = OutputRate, out_format = "i16" })), WebSocketMessageType.Text);
            Receive();
        }
        catch (Exception e) { Fail("变声程序没能启动：" + Innermost(e)); return; }
        Do("", Load);
    }

    async Task<string> Launch()
    {
        var started = new TaskCompletionSource<string>();
        process = new Process { EnableRaisingEvents = true, StartInfo = new ProcessStartInfo(program, arguments.Replace("{token}", token)) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true } };
        // Both are read to the end, or the program would stop at a full pipe.
        process.OutputDataReceived += (s, e) =>
        {
            var found = Regex.Match(e.Data ?? "", @"^vcclient-server: (http://\S+)");
            if (found.Success) started.TrySetResult(found.Groups[1].Value);
        };
        process.ErrorDataReceived += delegate { };
        process.Exited += delegate { started.TrySetException(new IOException("它自己退出了")); };
        process.Start();
        EndWithThisProcess(process);
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        if (await Task.WhenAny(started.Task, Task.Delay(LaunchMs)) != started.Task) throw new TimeoutException("它没有及时回应");
        return await started.Task;
    }

    /// <summary>Ends the program this class has started.</summary>
    public void Stop()
    {
        if (over) return;
        over = true;
        inCall = false;
        socket.Dispose();
        http.Dispose();
        CloseHandle(job); // ends what is in it
    }

    void Fail(string reason)
    {
        if (over) return;
        bool during = inCall;
        Stop();
        State = "failed";
        Problem = reason;
        busy = false;
        Changed();
        if (during) Failed(reason);
    }

    // ---- Models. One thing at a time; the page disables its controls meanwhile. ----

    public void Import(string model, string index)
    {
        Do("导入失败：", async () =>
        {
            string id = selected == null ? null : (string)selected["id"];
            if (model != null)
            {
                var added = await Upload("POST", "/models/upload?name=" + Uri.EscapeDataString(Path.GetFileNameWithoutExtension(model)), model);
                id = (string)((Dictionary<string, object>)added["model"])["id"];
                await Api("POST", "/models/" + id + "/select");
            }
            if (index != null)
            {
                if (id == null) throw new IOException("请先导入 .pth 模型");
                await Upload("PUT", "/models/" + id + "/index", index);
                await Api("PATCH", "/settings", new { index_ratio = 0.5 });
            }
            await Load();
        });
    }

    public void Select(string id)
    {
        Do("", async () => { await Api("POST", "/models/" + Uri.EscapeDataString(id) + "/select"); await Load(); });
    }

    public void Remove(string id)
    {
        Do("没能删除：", async () =>
        {
            await Api("DELETE", "/models/" + Uri.EscapeDataString(id));
            await Refresh();
            if (selected == null && models.Count > 0) await Api("POST", "/models/" + models[0]["id"] + "/select");
            await Load();
        });
    }

    public void Set(double pitch, double index)
    {
        Do("", async () => { await Api("PATCH", "/settings", new { pitch_shift = pitch, index_ratio = index }); await Load(); });
    }

    public void Download()
    {
        Do("下载失败：", async () => { await Api("POST", "/shared-models/download"); await Task.Delay(300); await Load(); });
    }

    async void Do(string failed, Func<Task> work)
    {
        if (busy || over) return;
        busy = true;
        Problem = "";
        Changed();
        try { await work(); }
        catch (Exception e)
        {
            if (over) return;
            Problem = failed + Innermost(e);
            if (State == "loading" || State == "starting") State = "failed";
        }
        busy = false;
        if (!over) Changed();
    }

    /// <summary>Gets the chosen model ready, unless something is missing.</summary>
    async Task Load()
    {
        List<Dictionary<string, object>> needed;
        while (true)
        {
            needed = await Refresh();
            if (selected == null) { State = "empty"; return; }
            var error = needed.FirstOrDefault(f => (string)f["state"] == "error");
            if (error != null) Problem = "共用文件没有下载完：" + error["error"];
            if (!needed.Any(f => (string)f["state"] == "downloading" || (string)f["state"] == "verifying")) break;
            State = "files";
            Changed();
            await Task.Delay(500);
        }
        if (needed.Count > 0) { State = "files"; return; }
        State = "loading";
        Changed();
        var status = (Dictionary<string, object>)(await Api("POST", "/start?wait_ms=" + LoadMs))["status"];
        if ((string)status["state"] != "running") throw new IOException("模型没能载入：" + (status["last_error"] ?? "等太久了"));
        Latency = Convert.ToDouble(((Dictionary<string, object>)status["engine"])["latency_sec"]) * 1000;
        State = "ready";
    }

    /// <summary>Reads the models. Returns the shared files the chosen one still needs.</summary>
    async Task<List<Dictionary<string, object>>> Refresh()
    {
        var all = await Api("GET", "/models");
        models = ((IEnumerable)all["models"]).Cast<Dictionary<string, object>>().ToList();
        selected = models.FirstOrDefault(m => (string)m["id"] == (string)all["selected"]);
        var needed = new List<Dictionary<string, object>>();
        if (selected != null)
        {
            // The list can still have the settings from before the last change.
            selected["settings"] = ((Dictionary<string, object>)(await Api("GET", "/settings"))["settings"])["model"];
            var files = (Dictionary<string, object>)(await Api("GET", "/status"))["shared_models"];
            string embedder = (string)selected["embedder"];
            needed.Add((Dictionary<string, object>)files["hubert"]);
            if (embedder != "contentvec") needed[0] = ((IEnumerable)files["embedders"]).Cast<Dictionary<string, object>>().First(f => (string)f["name"] == embedder);
            if ((bool)selected["has_f0"]) needed.Add((Dictionary<string, object>)files["rmvpe"]);
            needed.RemoveAll(f => (string)f["state"] == "ready");
        }
        missingBytes = needed.Sum(f => Convert.ToDouble(f["total"]));
        arrivedBytes = needed.Sum(f => Convert.ToDouble(f["bytes"]));
        return needed;
    }

    Task<Dictionary<string, object>> Api(string method, string path, object body = null)
    {
        return Request(method, path, body == null ? null : new StringContent(json.Serialize(body), Encoding.UTF8, "application/json"));
    }

    async Task<Dictionary<string, object>> Upload(string method, string path, string file)
    {
        using (var stream = File.OpenRead(file)) return await Request(method, path, new StreamContent(stream, 1 << 20));
    }

    async Task<Dictionary<string, object>> Request(string method, string path, HttpContent content)
    {
        using (var request = new HttpRequestMessage(new HttpMethod(method), address + "/api/v1" + path) { Content = content })
        using (var reply = await http.SendAsync(request))
        {
            string text = await reply.Content.ReadAsStringAsync();
            if (reply.IsSuccessStatusCode) return (Dictionary<string, object>)json.DeserializeObject(text);
            if (text.Contains("only RVC v2")) throw new IOException("只支持 RVC v2 的模型");
            if (text.Contains("not a supported RVC v2 model")) throw new IOException("这不是能用的 RVC v2 模型文件");
            string message = "HTTP " + (int)reply.StatusCode;
            try { message = (string)((Dictionary<string, object>)((Dictionary<string, object>)json.DeserializeObject(text))["error"])["message"]; }
            catch (Exception) { } // not JSON
            throw new IOException(message);
        }
    }

    // ---- Sound during a call ----

    public void Begin()
    {
        before = sent;
        inCall = State == "ready";
    }

    public void End() { inCall = false; }

    /// <summary>16-bit mono PCM at 16 kHz.</summary>
    public void Sound(byte[] pcm)
    {
        if (!inCall) return;
        sent += pcm.Length / 2;
        Send(pcm, WebSocketMessageType.Binary);
    }

    Task Send(byte[] data, WebSocketMessageType type) { return sending = SendAfter(sending, data, type); }

    async Task SendAfter(Task earlier, byte[] data, WebSocketMessageType type)
    {
        await earlier;
        try { await socket.SendAsync(new ArraySegment<byte>(data), type, true, CancellationToken.None); }
        catch (Exception) { } // Receive reports a broken connection.
    }

    async void Receive()
    {
        const int Header = 24;
        var buffer = new byte[65536];
        var message = new MemoryStream();
        try
        {
            while (true)
            {
                var got = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
                if (got.MessageType == WebSocketMessageType.Close) break;
                message.Write(buffer, 0, got.Count);
                if (!got.EndOfMessage) continue;
                byte[] data = message.ToArray();
                message.SetLength(0);
                if (got.MessageType != WebSocketMessageType.Binary || !inCall) continue;
                long end = BitConverter.ToInt64(data, 8) - before;
                if (end > 0) Audio(data.Skip(Header).ToArray(), end);
            }
        }
        catch (Exception) { }
        Fail("变声程序停了");
    }

    // ---- Small things ----

    static string Innermost(Exception e)
    {
        while (e.InnerException != null) e = e.InnerException;
        return e.Message;
    }

    static string RandomToken()
    {
        var bytes = new byte[32];
        using (var random = new RNGCryptoServiceProvider()) random.GetBytes(bytes);
        return BitConverter.ToString(bytes).Replace("-", "");
    }

    // Windows ends the program together with this process, even when that crashes.
    void EndWithThisProcess(Process child)
    {
        const int ExtendedLimits = 9, KillOnClose = 0x2000, FlagsOffset = 16;
        var limits = new byte[144]; // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, 64 bit
        BitConverter.GetBytes(KillOnClose).CopyTo(limits, FlagsOffset);
        if (SetInformationJobObject(job, ExtendedLimits, limits, limits.Length) && AssignProcessToJobObject(job, child.Handle)) return;
        int error = Marshal.GetLastWin32Error();
        child.Kill();
        throw new System.ComponentModel.Win32Exception(error);
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] info, int length);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
}

// Finds the graphics card with the most memory of its own.
static class GraphicsCards
{
    /// <summary>Its number among the hardware cards in the order of DXGI, as vcclient-server counts them, or null.</summary>
    public static int? Largest()
    {
        var id = typeof(IDXGIFactory1).GUID;
        IDXGIFactory1 factory;
        if (CreateDXGIFactory1(ref id, out factory) != 0) return null;
        int? best = null;
        ulong most = 0;
        int number = 0;
        IDXGIAdapter1 card;
        for (uint i = 0; factory.EnumAdapters1(i, out card) == 0; i++)
        {
            Description about;
            if (card.GetDesc1(out about) != 0 || (about.Flags & 2) != 0) continue; // 2: made of software
            if (best == null || (ulong)about.DedicatedVideoMemory > most) { best = number; most = (ulong)about.DedicatedVideoMemory; }
            number++;
        }
        return best;
    }

    [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid id, out IDXGIFactory1 factory);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Description
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Name;
        public uint Vendor, Device, SubSystem, Revision;
        public UIntPtr DedicatedVideoMemory, DedicatedSystemMemory, SharedSystemMemory;
        public long Luid;
        public uint Flags;
    }

    // Only the last method of each is used. The others keep its place in the table.
    [ComImport, Guid("770aae78-f26f-4dba-a829-253c83d1b387"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDXGIFactory1
    {
        void A(); void B(); void C(); void D(); void E(); void F(); void G(); void H(); void I();
        [PreserveSig] int EnumAdapters1(uint index, out IDXGIAdapter1 adapter);
    }

    [ComImport, Guid("29038f61-3839-4626-91fd-086879011a05"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDXGIAdapter1
    {
        void A(); void B(); void C(); void D(); void E(); void F(); void G();
        [PreserveSig] int GetDesc1(out Description description);
    }
}
