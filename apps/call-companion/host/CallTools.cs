using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// What Jadekaninchen starts for its page about calls, without a call window: -Query, -Save, and the dialogs for a key and
// a voice. Of the keys it learns the names. A key itself is only ever typed into the dialog here.
public class CallTools
{
    readonly string root;
    readonly SettingsStore store;
    readonly KeyRing keys;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };

    /// <summary>check: the part of the unattended check to use the files of, or null.</summary>
    public CallTools(string root, long agent, string check)
    {
        this.root = root;
        string folder = check == null ? root : Path.Combine(root, "results", check), end = check == null ? "" : "-check";
        string own = check == null ? "settings-agent-" + agent + ".json" : "settings-check.json";
        store = new SettingsStore(Path.Combine(folder, own), check == null ? Path.Combine(root, "settings.json") : null, Path.Combine(folder, "voices" + end + ".json"), Path.Combine(folder, "imported"), false);
        keys = new KeyRing(Path.Combine(folder, "keys" + end + ".json"), check == null ? "" : "-check" + check);
    }

    /// <summary>{ id, name, portrait } of the characters in that folder that web/characters.js knows.</summary>
    public static IEnumerable<Dictionary<string, string>> Installed(string root, string folder)
    {
        string list = File.ReadAllText(Path.Combine(root, @"web\characters.js"), Encoding.UTF8);
        return Regex.Matches(list, "^  (\\w+): \\{ name: \"([^\"]+)\"", RegexOptions.Multiline).Cast<Match>()
            .Where(m => File.Exists(Path.Combine(folder, m.Groups[1].Value, "rig.json")))
            .Select(m => new Dictionary<string, string> { { "id", m.Groups[1].Value }, { "name", m.Groups[2].Value }, { "portrait", Path.Combine(folder, m.Groups[1].Value, "avatar.png") } });
    }

    public string Query()
    {
        var names = VolcanoVoices.NamesAndIds;
        var characters = Installed(root, Path.Combine(root, "characters"));
        return json.Serialize(new {
            settings = store.Load(),
            characters = characters.Concat(store.Characters.All().Select(c => new Dictionary<string, string> { { "id", c.id }, { "name", c.name }, { "portrait", store.Characters.Portrait(c.id) } })),
            voices = store.Voices.Select(v => new { id = v.id, name = v.name }),
            volcanoVoices = Enumerable.Range(0, names.Length / 2).Select(i => new { id = names[i * 2 + 1], name = names[i * 2] }),
            keys = keys.Describe() });
    }

    /// <summary>{ settings: some of them, keys: { use: id } }. Returns the state after it.</summary>
    public string Save(string text)
    {
        var change = json.Deserialize<Dictionary<string, Dictionary<string, object>>>(text);
        Dictionary<string, object> part;
        if (change.TryGetValue("settings", out part)) store.Save(store.With(part));
        if (change.TryGetValue("keys", out part)) foreach (var one in part) keys.Choose(one.Key, one.Value as string);
        return Query();
    }

    // ---- Dialogs of their own ----

    public void AskForKey(string use)
    {
        Show(new KeyDialog(CallFont, KeyRing.CompanyName(use), keys.NewName(use), true, (name, key) => keys.Save(use, "", name, key)));
    }

    public void DesignVoice()
    {
        Show(new VoiceDialog(CallFont, (name, description) => Create(new LiveSessions("https://api.openai.com/v1"), keys, store, name, description)));
    }

    /// <summary>Creates a voice at OpenAI and chooses it.</summary>
    public static async Task<VoiceSettings> Create(LiveSessions sessions, KeyRing keys, SettingsStore store, string name, string description)
    {
        string key = keys.Read("openai");
        if (key == null) throw new LiveException("还没有选择 OpenAI Key");
        var voice = await sessions.CreateVoice(key, name, description);
        store.AddVoice(voice);
        var settings = store.With(new Dictionary<string, object> { { "voice", voice.id } });
        store.Save(settings);
        return settings;
    }

    static Font CallFont { get { return new Font("Microsoft YaHei UI", 9f); } }

    static void Show(Form dialog)
    {
        dialog.StartPosition = FormStartPosition.CenterScreen;
        dialog.Shown += delegate { dialog.Activate(); };
        using (dialog) dialog.ShowDialog();
    }
}
