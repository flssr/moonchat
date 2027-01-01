using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;

// For the unattended check of several keys, see web/checks-keys.js. Only made-up keys, under names of their own.
public partial class HostWindow
{
    const string SecondTestKey = "volcano-second-made-up-key-for-the-unattended-check";
    readonly List<string> addedKeys = new List<string>();

    void CheckKey(Dictionary<string, object> message)
    {
        string use = message.ContainsKey("use") ? (string)message["use"] : "", id = message.ContainsKey("id") ? (string)message["id"] : "";
        string problem = null;
        switch ((string)message["what"])
        {
            case "save":
                string secret = (string)message["secret"];
                problem = keys.Save(use, id, (string)message["name"], secret == "second" ? SecondTestKey : secret == "third" ? "openai-third-made-up-key-for-the-check" : secret);
                break;
            case "delete": keys.Delete(use, id); break;
            case "dialog":
                using (var dialog = new KeyDialog(Font, "火山引擎", "实时视频", true, (name, key) => keys.Save("doubao", "", name, key)))
                {
                    dialog.Show(this);
                    dialog.SaveButton.PerformClick(); // without a key
                    problem = dialog.State.Text;
                    using (var picture = new Bitmap(dialog.Width, dialog.Height))
                    {
                        dialog.DrawToBitmap(picture, new Rectangle(Point.Empty, dialog.Size));
                        picture.Save(Path.Combine(results, "key-dialog.png"));
                    }
                }
                break;
        }
        RememberAdded();
        ShowState();
        Tell(new { type = "key-checked", problem = problem, stored = File.Exists(Path.Combine(results, "keys-check.json")) ? File.ReadAllText(Path.Combine(results, "keys-check.json")) : "", second = keys.Read("doubao") == SecondTestKey, first = keys.Read("speech") == VolcanoTestKey });
    }

    void RememberAdded()
    {
        string file = Path.Combine(results, "keys-check.json");
        if (!File.Exists(file)) return;
        foreach (var company in json.Deserialize<KeyRing.Saved>(File.ReadAllText(file)).keys)
            foreach (var key in company.Value.Where(k => k.id != "1")) addedKeys.Add("Mondchat-videochat/" + company.Key + "-api-key/" + key.id + CheckSuffix);
    }

    void DeleteAddedKeys() { foreach (string target in addedKeys.Distinct()) CredentialStore.Delete(target); }
}
