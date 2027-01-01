using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using System.Windows.Media.Imaging;
using Timer = System.Windows.Forms.Timer;

// An AI calls the user. Until "接听" there is no microphone, no camera, no connection and no cost: this window only shows
// who calls and why, and says on its output what the user did. It never takes the keyboard and never answers by itself.
public class RingWindow : Form
{
    const int RingMs = 30000, OpensMs = 20000, FadeMs = 1500;
    static readonly Color Back = Color.FromArgb(32, 31, 38), Quiet = Color.FromArgb(58, 56, 68), Soft = Color.FromArgb(188, 184, 200);
    static readonly Color Green = Color.FromArgb(31, 138, 76), Red = Color.FromArgb(192, 57, 62);

    readonly string script, folder, results;
    readonly long agent, user;
    readonly bool auto, test;
    readonly string reason;
    readonly float scale;
    readonly RingTone tone;
    readonly Label about;
    readonly List<Control> buttons = new List<Control>();
    readonly Timer clock = new Timer { Interval = 200 };
    readonly Stopwatch rings = new Stopwatch();
    readonly int ringMs = RingMs;
    string outcome;
    bool stillRang;
    EventWaitHandle opened;

    /// <summary>What Jadekaninchen asks for: name, portrait, reason, test. check: only for the unattended check.</summary>
    public RingWindow(string script, string folder, long agent, long user, Dictionary<string, object> ask, bool auto)
    {
        this.script = script;
        this.folder = folder;
        this.agent = agent;
        this.user = user;
        this.auto = auto;
        results = Path.Combine(folder, @"results\ring");
        test = (bool)ask["test"];
        reason = (string)ask["reason"];
        string name = (string)ask["name"];
        using (var graphics = CreateGraphics()) scale = graphics.DpiX / 96;

        Text = name + "来电";
        AccessibleRole = AccessibleRole.Alert;
        Font = new Font("Microsoft YaHei UI", 9f);
        BackColor = Back;
        ForeColor = Color.White;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        ClientSize = new Size(S(372), S(196));
        var area = Screen.PrimaryScreen.WorkingArea;
        Location = new Point(area.Right - Width - S(20), area.Bottom - Height - S(20));

        Controls.Add(new PictureBox { Image = Face((string)ask["portrait"], name, S(72)), Bounds = R(20, 20, 72, 72), AccessibleName = name });
        Controls.Add(Line(name, 11.5f, FontStyle.Bold, Color.White, R(106, 18, 190, 26)));
        about = Line(test ? "试拨，不会接通" : "想和你视频通话", 9f, FontStyle.Regular, Soft, R(106, 44, 190, 20));
        Controls.Add(about);
        var why = Line(reason, 9.5f, FontStyle.Regular, Color.White, R(106, 68, 250, 60));
        why.AutoEllipsis = true;
        Controls.Add(why);

        var mute = Press("静音", Back, R(296, 14, 34, 28), null);
        mute.Font = new Font("Segoe MDL2 Assets", 11f);
        mute.Text = "\uE767";
        var chosen = CallSounds.Load(Path.Combine(auto ? results : folder, CallSounds.FileName));
        bool sounds = chosen.ring != CallSounds.Off;
        mute.Visible = sounds;
        mute.Click += delegate
        {
            tone.Stop();
            mute.Text = "\uE74F";
            mute.AccessibleName = "已静音";
        };
        var close = Press("不接，关闭", Back, R(332, 14, 28, 28), "declined");
        close.Font = new Font("Segoe MDL2 Assets", 8f);
        close.Text = "\uE8BB";
        Press("接听", Green, R(20, 142, 104, 36), "answered");
        Press("不接", Red, R(132, 142, 104, 36), "declined");
        Press("今天别再打", Quiet, R(244, 142, 108, 36), "none-today");

        tone = new RingTone(folder, sounds ? chosen.ring + "-ring" : null, chosen.volume, auto);
        FormClosing += delegate { Decide("declined"); };
        FormClosed += delegate { clock.Stop(); tone.Dispose(); };
        Shown += delegate
        {
            Say("ringing");
            rings.Start();
            clock.Start();
            if (sounds) tone.Start(true, FadeMs);
        };
        clock.Tick += delegate { Look(); };
        if (auto && ask.ContainsKey("check")) ringMs = PrepareCheck((Dictionary<string, object>)ask["check"]);
    }

    int S(int size) { return (int)Math.Round(size * scale); }
    Rectangle R(int x, int y, int w, int h) { return new Rectangle(S(x), S(y), S(w), S(h)); }

    // In front of everything, in no list of windows, and never active: what the user types goes on where it was.
    protected override CreateParams CreateParams
    {
        get
        {
            const int TopMost = 0x8, ToolWindow = 0x80, NoActivate = 0x8000000, Shadow = 0x20000;
            var made = base.CreateParams;
            made.ExStyle |= TopMost | ToolWindow | NoActivate;
            made.ClassStyle |= Shadow;
            return made;
        }
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int round = 2;
        try { DwmSetWindowAttribute(Handle, 33, ref round, 4); } catch (Exception) { } // before Windows 11
    }

    Label Line(string text, float size, FontStyle style, Color color, Rectangle place)
    {
        return new Label { Text = text, UseMnemonic = false, Font = new Font(Font.FontFamily, size, style), ForeColor = color, Bounds = place };
    }

    Button Press(string label, Color color, Rectangle place, string means)
    {
        var button = new RingButton { Text = label, AccessibleName = label, BackColor = color, ForeColor = Color.White, Bounds = place, Radius = S(8) };
        if (means != null) button.Click += delegate { Decide(means); };
        Controls.Add(button);
        buttons.Add(button);
        return button;
    }

    void Look()
    {
        if (outcome == null)
        {
            // Answered nowhere, or the user has started a call of their own meanwhile.
            if (rings.ElapsedMilliseconds >= ringMs || Presence.InCall(auto)) Decide("missed");
            return;
        }
        if (opened == null || opened.WaitOne(0) || rings.ElapsedMilliseconds > OpensMs) Close();
    }

    void Decide(string what)
    {
        if (outcome != null) return;
        outcome = what;
        tone.Stop();
        stillRang = tone.Playing;
        Say(what);
        if (what != "answered") { if (Visible) BeginInvoke((Action)Close); return; }
        foreach (var button in buttons) button.Visible = false;
        about.Text = test ? "试拨成功" : "正在接通…";
        rings.Restart();
        if (test) { clock.Interval = 1500; return; }
        Answer();
    }

    // A program of its own, which goes on when Jadekaninchen ends.
    void Answer()
    {
        Opening.Leave(auto ? results : folder, agent, reason);
        opened = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\Mondchat-video-call" + (auto ? "-check" : "") + "-" + agent + "-here");
        opened.Reset();
        AllowSetForegroundWindow(-1);
        string arguments = "-NoProfile -ExecutionPolicy Bypass -STA -File \"" + script + "\" -Agent " + agent + " -User " + user + (auto ? " -Auto -Part ring" : "");
        Process.Start(new ProcessStartInfo("powershell.exe", arguments) { UseShellExecute = true, WindowStyle = ProcessWindowStyle.Hidden }).Dispose();
    }

    static void Say(string word)
    {
        try { Console.Out.WriteLine(word); Console.Out.Flush(); }
        catch (IOException) { } // Jadekaninchen has ended
    }

    // ---- The portrait ----

    static Bitmap Face(string file, string name, int size)
    {
        var face = new Bitmap(size, size);
        using (var g = Graphics.FromImage(face))
        using (var circle = new GraphicsPath())
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            circle.AddEllipse(0, 0, size - 1, size - 1);
            using (var picture = Read(file))
            {
                g.FillPath(new SolidBrush(Color.FromArgb(236, 226, 240)), circle);
                if (picture != null)
                    using (var brush = new TextureBrush(new Bitmap(picture, size, size))) g.FillPath(brush, circle);
                else
                    TextRenderer.DrawText(g, name.Substring(0, char.IsHighSurrogate(name[0]) ? 2 : 1), new Font("Microsoft YaHei UI", 20f), new Rectangle(0, 0, size, size), Color.FromArgb(110, 70, 120), TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            }
        }
        return face;
    }

    // GDI+ can't read WebP; Windows' own codecs can.
    static Bitmap Read(string file)
    {
        if (string.IsNullOrEmpty(file) || !File.Exists(file)) return null;
        try
        {
            using (var from = File.OpenRead(file))
            {
                var png = new PngBitmapEncoder();
                png.Frames.Add(BitmapFrame.Create(from, BitmapCreateOptions.None, BitmapCacheOption.OnLoad));
                var to = new MemoryStream();
                png.Save(to);
                return new Bitmap(to);
            }
        }
        catch (Exception) { return null; }
    }

    // ---- The unattended check, see ring-check.mjs ----

    int PrepareCheck(Dictionary<string, object> check)
    {
        Directory.CreateDirectory(results);
        string press = (string)check["press"], shot = (string)check["shot"];
        var once = new Timer { Interval = Convert.ToInt32(check["after"]), Enabled = false };
        Shown += delegate { once.Start(); };
        once.Tick += delegate
        {
            once.Stop();
            using (var picture = new Bitmap(Width, Height))
            {
                DrawToBitmap(picture, new Rectangle(0, 0, Width, Height));
                picture.Save(Path.Combine(results, shot + ".png"));
            }
            var area = Screen.PrimaryScreen.WorkingArea;
            File.WriteAllText(Path.Combine(results, shot + ".txt"), string.Join(" ", new object[] {
                IsWindowVisible(Handle) ? "visible" : "HIDDEN", GetForegroundWindow() != Handle && ActiveForm != this ? "not-active" : "ACTIVE", TopMostNow() ? "in-front" : "BEHIND",
                area.Contains(Bounds) && Right > area.Right - S(40) && Bottom > area.Bottom - S(40) ? "lower-right" : "ELSEWHERE" }));
            string sound = tone.Problem ?? (tone.Playing ? tone.Name + " " + tone.PlayedMs : "silent");
            FormClosed += delegate { File.WriteAllText(Path.Combine(results, shot + "-sound.txt"), sound + (stillRang ? " STILL RINGING" : "")); };
            if (press == "close") Close();
            foreach (var button in buttons.ToArray()) if (button.AccessibleName == press) Tap(button);
        };
        return Convert.ToInt32(check["ms"]);
    }

    // As the mouse does it, without moving the user's.
    static void Tap(Control button)
    {
        IntPtr at = (IntPtr)((button.Height / 2 << 16) | button.Width / 2);
        PostMessage(button.Handle, 0x201, (IntPtr)1, at);
        PostMessage(button.Handle, 0x202, IntPtr.Zero, at);
    }

    bool TopMostNow() { return (GetWindowLong(Handle, -20) & 0x8) != 0; }

    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, int message, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int process);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
}

// Can be clicked but takes no focus: that would make the window active.
class RingButton : Button
{
    public int Radius;

    public RingButton()
    {
        SetStyle(ControlStyles.Selectable, false);
        FlatStyle = FlatStyle.Flat;
        FlatAppearance.BorderSize = 0;
        Cursor = Cursors.Hand;
        UseMnemonic = false;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        bool over = ClientRectangle.Contains(PointToClient(MousePosition));
        e.Graphics.Clear(Parent.BackColor);
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        using (var shape = new GraphicsPath())
        using (var fill = new SolidBrush(over ? ControlPaint.Light(BackColor, 0.25f) : BackColor))
        {
            int d = Radius * 2, w = Width - 1, h = Height - 1;
            shape.AddArc(0, 0, d, d, 180, 90);
            shape.AddArc(w - d, 0, d, d, 270, 90);
            shape.AddArc(w - d, h - d, d, d, 0, 90);
            shape.AddArc(0, h - d, d, d, 90, 90);
            shape.CloseFigure();
            e.Graphics.FillPath(fill, shape);
        }
        TextRenderer.DrawText(e.Graphics, Text, Font, ClientRectangle, ForeColor, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
    }
}
