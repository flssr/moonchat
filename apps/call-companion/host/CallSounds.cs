using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

// What the user chose to hear around a call. Only Mondchat's settings write it (its lib/call_sounds.dart); here it is
// read before each ring and call.
public class CallSounds
{
    public const string FileName = "sounds.json", Off = "off";
    static readonly string[] Styles = { "bounce", "bubble", "pixel" }; // the files in ..\sounds

    public string ring = Styles[0], wait = Styles[0];
    public int volume = 70; // of both

    /// <summary>Anything missing or wrong is as if nothing had been chosen: the call matters more.</summary>
    public static CallSounds Load(string file)
    {
        var chosen = new CallSounds();
        try
        {
            if (!File.Exists(file)) return chosen;
            var saved = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(file, Encoding.UTF8));
            object value;
            if (saved.TryGetValue("ring", out value)) chosen.ring = Style(value);
            if (saved.TryGetValue("wait", out value)) chosen.wait = Style(value);
            if (saved.TryGetValue("volume", out value) && value is int) chosen.volume = Math.Max(0, Math.Min(100, (int)value));
        }
        catch (Exception) { }
        return chosen;
    }

    static string Style(object value) { return value as string == Off || Array.IndexOf(Styles, value as string) >= 0 ? (string)value : Styles[0]; }
}
