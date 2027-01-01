using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Web.Script.Serialization;

// What is saved for the calls to one AI: its settings, the designed voices and the imported characters. The call window
// and Jadekaninchen (through -Query and -Save) both go through here, so there is one place for each setting.
public class SettingsStore
{
    readonly string file, general, voicesFile, imported, soundsFile;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    static readonly Voice[] BuiltIn = {
        new Voice { id = "marin", name = "Marin（通用）" },
        new Voice { id = "bailin", name = "Bailin（普通话女声）" },
        new Voice { id = "tanyang", name = "Tanyang（普通话男声）" } };

    public readonly OwnCharacters Characters;
    public List<Voice> Voices { get; private set; }

    /// <summary>general: where an AI without settings of its own starts from, or null. tidy: only for the window, whose import may be under way.</summary>
    public SettingsStore(string file, string general, string voicesFile, string imported, bool tidy)
    {
        this.file = file;
        this.general = general;
        this.voicesFile = voicesFile;
        this.imported = imported;
        soundsFile = Path.Combine(Path.GetDirectoryName(file), CallSounds.FileName);
        Characters = new OwnCharacters(imported, tidy);
        LoadVoices();
    }

    void LoadVoices()
    {
        Voices = BuiltIn.ToList();
        if (File.Exists(voicesFile)) Voices.AddRange(json.Deserialize<List<Voice>>(File.ReadAllText(voicesFile)));
    }

    public VoiceSettings Load()
    {
        LoadVoices();
        string from = File.Exists(file) || general == null ? file : general;
        return Usable(File.Exists(from) ? json.Deserialize<VoiceSettings>(File.ReadAllText(from)) : new VoiceSettings());
    }

    public CallSounds Sounds() { return CallSounds.Load(soundsFile); }

    // A voice or character may have been deleted since it was chosen.
    VoiceSettings Usable(VoiceSettings chosen)
    {
        chosen = (chosen ?? new VoiceSettings()).Clean();
        if (!Voices.Any(v => v.id == chosen.voice)) chosen.voice = BuiltIn[0].id;
        if (OwnCharacters.IsId(chosen.character) && !Characters.Has(chosen.character)) chosen.character = "claude";
        return chosen;
    }

    /// <summary>The saved settings with some of them changed. Whoever changes one doesn't undo what the other program changed.</summary>
    public VoiceSettings With(IDictionary<string, object> change)
    {
        var all = json.Deserialize<Dictionary<string, object>>(json.Serialize(Load()));
        foreach (var one in change) if (all.ContainsKey(one.Key)) all[one.Key] = one.Value;
        return Usable(json.ConvertToType<VoiceSettings>(all));
    }

    public void Save(VoiceSettings chosen) { Write(file, json.Serialize(chosen)); }

    public void AddVoice(Voice voice)
    {
        LoadVoices();
        Voices.Add(voice);
        try { Write(voicesFile, json.Serialize(Voices.Where(v => v.description != null))); }
        catch (Exception e) { throw new IOException("声音已创建，ID 是 " + voice.id + "，但没能写入 voices.json：" + e.Message + "。请不要重复创建"); }
    }

    /// <summary>Changes whenever something here was saved, by whichever program.</summary>
    public string Stamp(string keysFile)
    {
        return string.Join(" ", new[] { file, voicesFile, keysFile, soundsFile, imported }.Select(f => Directory.Exists(f) ? Directory.GetLastWriteTimeUtc(f).Ticks : File.GetLastWriteTimeUtc(f).Ticks));
    }

    /// <summary>The other program never sees half a file.</summary>
    public static void Write(string file, string text)
    {
        string fresh = file + "." + Guid.NewGuid().ToString("N").Substring(0, 8) + ".new";
        File.WriteAllText(fresh, text);
        for (int left = 5; ; left--)
        {
            try
            {
                if (File.Exists(file)) File.Replace(fresh, file, null);
                else File.Move(fresh, file);
                return;
            }
            catch (IOException)
            {
                if (left == 0) { File.Delete(fresh); throw; }
                System.Threading.Thread.Sleep(20); // just being read
            }
        }
    }
}
