using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

// Plays one of the files in ..\sounds, once or over and over without a gap. A sound that can't be played is only silent:
// the call matters more. Quieter than the file by the volume the user chose.
public class RingTone : IDisposable
{
    const int Header = 44, Begin = 4, End = 8, Mapper = -1;

    readonly List<IntPtr> memory = new List<IntPtr>(), headers = new List<IntPtr>();
    readonly byte[] sound;
    readonly double level;
    IntPtr output;

    public readonly string Name;
    public string Problem { get; private set; }
    public bool Playing { get { return output != IntPtr.Zero; } }

    /// <summary>name: null for no sound at all. silent: goes the same way but is not heard, for the unattended check.</summary>
    public RingTone(string root, string name, int volume, bool silent)
    {
        if (name == null) return;
        Name = name;
        level = silent ? 0 : Level(volume);
        try { sound = File.ReadAllBytes(Path.Combine(root, "sounds", name + ".wav")); }
        catch (Exception e) { Problem = e.Message; }
    }

    /// <summary>0 to 100 as heard, not as measured. As in web/waiting-tone.js and Mondchat's lib/sound_preview.dart.</summary>
    public static double Level(int volume) { return Math.Pow(Math.Max(0, Math.Min(100, volume)) / 100.0, 2); }

    /// <summary>fadeMs: how long it takes to reach its full volume.</summary>
    public void Start(bool again, int fadeMs)
    {
        if (Playing || sound == null) return;
        var format = new byte[18]; // WAVEFORMATEX
        Array.Copy(sound, 20, format, 0, 16);
        int failed = waveOutOpen(out output, Mapper, format, IntPtr.Zero, IntPtr.Zero, 0);
        if (failed != 0) { output = IntPtr.Zero; Problem = "waveOut " + failed; return; }
        // The first time through is a buffer of its own, as only that one fades in. The second goes on where it ends.
        Queue(fadeMs, 0, 1);
        if (again) Queue(0, Begin | End, -1);
    }

    void Queue(int fadeMs, int flags, int times)
    {
        var data = new byte[sound.Length - Header];
        double fade = fadeMs / 1000.0 * BitConverter.ToInt32(sound, 28);
        for (int i = 0; i + 1 < data.Length; i += 2)
        {
            short value = (short)(BitConverter.ToInt16(sound, Header + i) * level * (i < fade ? i / fade : 1));
            data[i] = (byte)value;
            data[i + 1] = (byte)(value >> 8);
        }
        IntPtr at = Marshal.AllocHGlobal(data.Length);
        Marshal.Copy(data, 0, at, data.Length);
        memory.Add(at);
        var head = new WaveHeader { data = at, length = data.Length };
        int size = Marshal.SizeOf(head);
        IntPtr header = Marshal.AllocHGlobal(size);
        memory.Add(header);
        Marshal.StructureToPtr(head, header, false);
        headers.Add(header);
        waveOutPrepareHeader(output, header, size);
        head = (WaveHeader)Marshal.PtrToStructure(header, typeof(WaveHeader));
        head.flags |= flags;
        head.loops = times;
        Marshal.StructureToPtr(head, header, false);
        waveOutWrite(output, header, size);
    }

    /// <summary>How much has been heard, in milliseconds.</summary>
    public long PlayedMs
    {
        get
        {
            if (!Playing) return 0;
            var time = new int[3]; // MMTIME: the kind, then the value
            time[0] = 4; // bytes
            waveOutGetPosition(output, time, 12);
            return (uint)time[1] * 1000L / BitConverter.ToInt32(sound, 28);
        }
    }

    public void Stop()
    {
        if (!Playing) return;
        waveOutReset(output);
        foreach (var header in headers) waveOutUnprepareHeader(output, header, Marshal.SizeOf(typeof(WaveHeader)));
        waveOutClose(output);
        output = IntPtr.Zero;
        foreach (var one in memory) Marshal.FreeHGlobal(one);
        memory.Clear();
        headers.Clear();
    }

    public void Dispose() { Stop(); }

    [StructLayout(LayoutKind.Sequential)]
    struct WaveHeader
    {
        public IntPtr data;
        public int length, recorded;
        public IntPtr user;
        public int flags, loops;
        public IntPtr next, reserved;
    }

    [DllImport("winmm.dll")] static extern int waveOutOpen(out IntPtr output, int device, byte[] format, IntPtr callback, IntPtr instance, int flags);
    [DllImport("winmm.dll")] static extern int waveOutPrepareHeader(IntPtr output, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveOutUnprepareHeader(IntPtr output, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveOutWrite(IntPtr output, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveOutReset(IntPtr output);
    [DllImport("winmm.dll")] static extern int waveOutClose(IntPtr output);
    [DllImport("winmm.dll")] static extern int waveOutGetPosition(IntPtr output, int[] time, int size);
}
