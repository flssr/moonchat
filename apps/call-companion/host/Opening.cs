using System;
using System.IO;
using System.Text;

// Why an AI called by itself: the first thing it says once the user has answered. The ring leaves it in a file for the call
// window, which may be open already, and which deletes it at once.
public static class Opening
{
    const int GoodForSeconds = 60;

    static string FileOf(string folder, long agent) { return Path.Combine(folder, "opening-" + agent + ".txt"); }

    public static void Leave(string folder, long agent, string reason) { File.WriteAllText(FileOf(folder, agent), reason, Encoding.UTF8); }

    /// <summary>Null unless the user has just answered.</summary>
    public static string Take(string folder, long agent)
    {
        string file = FileOf(folder, agent);
        if (!File.Exists(file)) return null;
        bool fresh = (DateTime.UtcNow - File.GetLastWriteTimeUtc(file)).TotalSeconds < GoodForSeconds;
        string reason = File.ReadAllText(file, Encoding.UTF8).Trim();
        File.Delete(file);
        return fresh && reason != "" ? reason : null;
    }
}
