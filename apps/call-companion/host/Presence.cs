using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Whether the user can be disturbed now. Anything that can't be found out counts as yes, except a call.
public static class Presence
{
    const string Busy = "Local\\Mondchat-video-call-busy";
    static EventWaitHandle marker;

    /// <summary>Tells every other program of ours that a call is on. Windows drops it with the process.</summary>
    public static void MarkCall(bool on, bool auto)
    {
        if (on == (marker != null)) return;
        if (on) marker = new EventWaitHandle(false, EventResetMode.ManualReset, Busy + (auto ? "-check" : ""));
        else { marker.Dispose(); marker = null; }
    }

    public static bool InCall(bool auto)
    {
        EventWaitHandle found;
        if (!EventWaitHandle.TryOpenExisting(Busy + (auto ? "-check" : ""), out found)) return false;
        found.Dispose();
        return true;
    }

    /// <summary>One of the words Jadekaninchen knows, or null.</summary>
    public static string WhyNot(bool auto)
    {
        if (InCall(auto)) return "in-call";
        if (Locked()) return "locked";
        int state;
        if (SHQueryUserNotificationState(out state) == 0)
        {
            if (state == 1) return "locked"; // or a screen saver
            if (state == 2 || state == 3 || state == 4 || state == 7) return "full-screen";
        }
        if (CoversScreen(GetForegroundWindow())) return "full-screen";
        return DoNotDisturb() ? "do-not-disturb" : null;
    }

    static bool Locked()
    {
        const uint SwitchDesktopRight = 0x100;
        IntPtr desktop = OpenInputDesktop(0, false, SwitchDesktopRight);
        if (desktop == IntPtr.Zero) return true;
        CloseDesktop(desktop);
        return false;
    }

    // Games and players in a borderless window don't tell Windows.
    static bool CoversScreen(IntPtr window)
    {
        if (window == IntPtr.Zero || window == GetShellWindow()) return false;
        var name = new StringBuilder(64);
        GetClassName(window, name, name.Capacity);
        if (name.ToString() == "WorkerW" || name.ToString() == "Progman") return false;
        const int Style = -16, Caption = 0xC00000;
        if ((GetWindowLong(window, Style) & Caption) == Caption) return false;
        Area w;
        var screen = new Screen { size = Marshal.SizeOf(typeof(Screen)) };
        if (!GetWindowRect(window, out w) || !GetMonitorInfo(MonitorFromWindow(window, 2), ref screen)) return false;
        return w.left <= screen.all.left && w.top <= screen.all.top && w.right >= screen.all.right && w.bottom >= screen.all.bottom;
    }

    // Windows has no documented way to ask. Without an answer it counts as off.
    static bool DoNotDisturb()
    {
        ulong focusAssist = 0xD83063EA3BF1C75;
        int stamp, state = 0, size = 4;
        try { return NtQueryWnfStateData(ref focusAssist, IntPtr.Zero, IntPtr.Zero, out stamp, out state, ref size) == 0 && size == 4 && (state == 1 || state == 2); }
        catch (EntryPointNotFoundException) { return false; }
    }

    [StructLayout(LayoutKind.Sequential)] struct Area { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Screen { public int size; public Area all, work; public int flags; }
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int length);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Area area);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, int otherwise);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor, ref Screen info);
    [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
    [DllImport("ntdll.dll")] static extern int NtQueryWnfStateData(ref ulong name, IntPtr type, IntPtr scope, out int stamp, out int data, ref int size);
}
