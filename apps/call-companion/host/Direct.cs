using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Timer = System.Windows.Forms.Timer;

// What the clients ask of this window when they start it, or start it again while it is open: to call at once (""), to do so without
// pictures ("voice"), or to
// show the settings or one of their dialogs. And the way back, to the page about calls in Jadekaninchen.
public partial class HostWindow
{
    public static readonly string[] Wishes = { "", "setup", "import", "rvc", "voice-test", "voice" };

    readonly List<RegisteredWaitHandle> asked = new List<RegisteredWaitHandle>();
    string wish; // null when started by hand
    bool pageReady;
    int cameForward;
    EventWaitHandle here;
    string saved; // the stamp of the settings as this window knows them
    Task noteSaved = Task.FromResult(0);

    // The memory check starts it twice and only looks at the window.
    bool Obeys { get { return !auto || part == "dial" || part == "ring"; } }

    /// <summary>signals: one for each of the wishes, set by a second start, and one that answers it.</summary>
    void ListenFor(EventWaitHandle[] signals)
    {
        if (signals.Length == 0) return;
        here = signals[Wishes.Length];
        for (int i = 0; i < Wishes.Length; i++)
        {
            string what = Wishes[i];
            asked.Add(ThreadPool.RegisterWaitForSingleObject(signals[i], delegate { if (IsHandleCreated) BeginInvoke((Action)(() => Asked(what))); }, null, -1, false));
        }
        FormClosed += delegate { foreach (var one in asked) one.Unregister(null); };
    }

    async void Asked(string what)
    {
        here.Set();
        if (!inCall) opening = TakeOpening() ?? opening;
        cameForward++;
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        if (!pageReady) { wish = what; return; }
        if (inCall || !Obeys) return;
        try
        {
            await Reload();
            Tell(new { type = "asked", what = what });
        }
        catch (Exception e) { Fail(e); }
    }

    async Task Reload()
    {
        settings = store.Load();
        saved = store.Stamp(keys.File);
        await LoadCompanion();
        UpdateChanger();
        ShowState();
    }

    /// <summary>Jadekaninchen may change the settings while this window is open.</summary>
    void WatchSettings()
    {
        saved = store.Stamp(keys.File);
        var timer = new Timer { Interval = 1000, Enabled = true };
        timer.Tick += async delegate
        {
            try { if (pageReady && !inCall && saved != store.Stamp(keys.File)) await Reload(); }
            catch (IOException) { } // just being written: the next look finds it
        };
        FormClosed += delegate { timer.Dispose(); };
    }

    // Jadekaninchen writes where it is when it starts, and looks for the wish while it runs.
    string ClientFile { get { return Path.Combine(auto ? results : root, "client.txt"); } }

    string Client
    {
        get
        {
            if (agent == 0 || !File.Exists(ClientFile)) return null;
            string program = File.ReadAllText(ClientFile, Encoding.UTF8).Trim();
            return program.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) && Path.IsPathRooted(program) && File.Exists(program) ? program : null;
        }
    }

    void OpenClient()
    {
        string program = Client;
        if (program == null) return;
        SettingsStore.Write(Path.Combine(Path.GetDirectoryName(ClientFile), "open-calls.txt"), agent.ToString());
        if (auto) return;
        AllowSetForegroundWindow(-1);
        System.Diagnostics.Process.Start(program).Dispose(); // the one that runs comes forward
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool AllowSetForegroundWindow(int process);
}
