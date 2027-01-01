using System;
using System.Collections.Generic;
using System.IO;

// For the unattended check of calls that a client asks for, see dial-check.mjs and web/checks-dial.js.
public partial class HostWindow
{
    /// <summary>What Jadekaninchen, or another program, does while this window is open.</summary>
    void CheckOutside(Dictionary<string, object> message)
    {
        string query = "";
        if (message.ContainsKey("keys"))
        {
            bool restore = (string)message["keys"] == "restore";
            if (restore) CredentialStore.Write(VolcanoTarget + CheckSuffix, VolcanoTestKey);
            else CredentialStore.Delete(VolcanoTarget + CheckSuffix);
            // Adding a key writes the list of names, too.
            SettingsStore.Write(keys.File, restore ? "{\"keys\":{},\"chosen\":{\"doubao\":\"1\"}}" : "{\"keys\":{},\"chosen\":{}}");
        }
        if (message.ContainsKey("save")) query = new CallTools(root, agent, part).Save(json.Serialize(message["save"]));
        if (message.ContainsKey("sounds")) CheckSounds((string)message["sounds"]);
        if (message.ContainsKey("client")) File.WriteAllText(ClientFile, Path.Combine(Environment.SystemDirectory, "cmd.exe")); // never started here
        string wishFile = Path.Combine(results, "open-calls.txt");
        Tell(new { type = "outside", query = query.Length, wish = File.Exists(wishFile) ? File.ReadAllText(wishFile) : "" });
    }

    /// <summary>As Mondchat's settings do.</summary>
    void CheckSounds(string text) { SettingsStore.Write(Path.Combine(results, CallSounds.FileName), text); }
}
