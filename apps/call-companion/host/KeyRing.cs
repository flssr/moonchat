using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

// The API keys of all companies, and which one each kind of call uses. The keys themselves are only in Windows Credential
// Manager; keys.json holds their names. The file is read anew each time because several call windows may be open.
public class KeyRing
{
    public class Entry { public string id, name, place; } // place: for Qwen, whose keys belong to a workspace with an address of its own
    public class Saved
    {
        public Dictionary<string, List<Entry>> keys = new Dictionary<string, List<Entry>>();
        public Dictionary<string, string> chosen = new Dictionary<string, string>();
    }

    /// <summary>What a key can be chosen for, and whose it is: GPT-Live, Volcano's voice, Doubao, and the services for voice calls.</summary>
    static readonly Dictionary<string, string> Uses = new Dictionary<string, string> { { "openai", "openai" }, { "speech", "volcano" }, { "doubao", "volcano" },
        { "gemini", "gemini" }, { "grok", "grok" }, { "qwen", "qwen" }, { "glm", "glm" }, { "step", "step" } };
    static readonly Dictionary<string, string> Names = new Dictionary<string, string> { { "openai", "OpenAI" }, { "volcano", "火山引擎" }, { "gemini", "Google" }, { "grok", "Grok" }, { "qwen", "阿里云" }, { "glm", "智谱" }, { "step", "阶跃星辰" } };
    // The one key per company from before there were several. Its place in Credential Manager stays.
    const string First = "1";

    readonly string file, suffix;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();

    public KeyRing(string file, string suffix) { this.file = file; this.suffix = suffix; }

    public string File { get { return file; } }

    public static string CompanyName(string use) { return Names[Uses[use]]; }

    string Target(string company, string id) { return "Mondchat-videochat/" + company + "-api-key" + (id == First ? "" : "/" + id) + suffix; }

    Saved Load()
    {
        var saved = System.IO.File.Exists(file) ? json.Deserialize<Saved>(System.IO.File.ReadAllText(file)) : new Saved();
        foreach (string company in Uses.Values.Distinct())
        {
            if (!saved.keys.ContainsKey(company)) saved.keys[company] = new List<Entry>();
            var list = saved.keys[company];
            if (!list.Any(k => k.id == First)) list.Insert(0, new Entry { id = First, name = "Key 1" });
            list.RemoveAll(k => CredentialStore.Read(Target(company, k.id)) == null);
        }
        return saved;
    }

    void Store(Saved saved) { SettingsStore.Write(file, json.Serialize(saved)); }

    // With several keys and none chosen the user has to choose: another key may be billed to someone else.
    static Entry Chosen(Saved saved, string use)
    {
        var list = saved.keys[Uses[use]];
        string id;
        saved.chosen.TryGetValue(use, out id);
        return list.FirstOrDefault(k => k.id == id) ?? (list.Count == 1 ? list[0] : null);
    }

    public string Read(string use)
    {
        var chosen = Chosen(Load(), use);
        return chosen == null ? null : CredentialStore.Read(Target(Uses[use], chosen.id));
    }

    public string IdOf(string use)
    {
        var chosen = Chosen(Load(), use);
        return chosen == null ? null : chosen.id;
    }

    public string PlaceOf(string use)
    {
        var chosen = Chosen(Load(), use);
        return chosen == null ? null : chosen.place;
    }

    public void SetPlace(string use, string place)
    {
        var saved = Load();
        var chosen = Chosen(saved, use);
        if (chosen == null) return;
        chosen.place = place;
        Store(saved);
    }

    public string NameOf(string use)
    {
        var chosen = Chosen(Load(), use);
        return chosen == null ? null : chosen.name;
    }

    public string NameOf(string use, string id)
    {
        var found = Load().keys[Uses[use]].FirstOrDefault(k => k.id == id);
        return found == null ? null : found.name;
    }

    /// <summary>For the page: names and ids only.</summary>
    public object Describe()
    {
        var saved = Load();
        return Uses.Keys.ToDictionary(use => use, use =>
        {
            var chosen = Chosen(saved, use);
            return new { list = saved.keys[Uses[use]], chosen = chosen == null ? "" : chosen.id };
        });
    }

    public string NewName(string use)
    {
        var names = Load().keys[Uses[use]].Select(k => k.name).ToList();
        return Enumerable.Range(1, names.Count + 1).Select(n => "Key " + n).First(n => !names.Contains(n));
    }

    public void Choose(string use, string id)
    {
        var saved = Load();
        if (!Uses.ContainsKey(use) || !saved.keys[Uses[use]].Any(k => k.id == id)) return;
        saved.chosen[use] = id;
        Store(saved);
    }

    /// <summary>Adds a key (id "") and chooses it for this use only, or renames one and, with a secret, replaces it. Returns what is wrong, or null.</summary>
    public string Save(string use, string id, string name, string secret)
    {
        name = Regex.Replace(name ?? "", @"[\s\p{C}]+", " ").Trim();
        secret = (secret ?? "").Trim();
        var saved = Load();
        var list = saved.keys[Uses[use]];
        var entry = list.FirstOrDefault(k => k.id == id);
        if (id != "" && entry == null) return "这个 Key 已经不在了";
        if (name == "" || name.Length > 20) return "名字要有 1 到 20 个字";
        if (list.Any(k => k != entry && k.name == name)) return "已经有一个叫“" + name + "”的 Key";
        if (secret == "" && entry == null) return "还没有填 Key";
        if (secret != "" && !Regex.IsMatch(secret, @"^[\x21-\x7e]{8,1000}$")) return "Key 里有空格或中文，请重新复制";
        // The other uses keep the key they have used so far, also when that was the only one.
        foreach (string other in Uses.Keys)
        {
            var now = Chosen(saved, other);
            if (now != null) saved.chosen[other] = now.id;
        }
        if (entry == null)
        {
            entry = new Entry { id = "k" + Guid.NewGuid().ToString("N").Substring(0, 12) };
            list.Add(entry);
            saved.chosen[use] = entry.id;
        }
        if (secret != "") CredentialStore.Write(Target(Uses[use], entry.id), secret);
        entry.name = name;
        Store(saved);
        return null;
    }

    public void Delete(string use, string id)
    {
        var saved = Load();
        var list = saved.keys[Uses[use]];
        if (list.RemoveAll(k => k.id == id) == 0) return;
        CredentialStore.Delete(Target(Uses[use], id));
        foreach (string other in Uses.Keys.Where(u => Uses[u] == Uses[use] && saved.chosen.ContainsKey(u) && saved.chosen[u] == id)) saved.chosen.Remove(other);
        Store(saved);
    }
}
