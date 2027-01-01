using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// What is left to pay calls with. Volcano tells its balance to whoever has an access key that may read the bills. OpenAI has no
// such question: there the user types in what its page shows, and the estimate of each call is taken off here.
public class Balance
{
    public const string Api = "https://billing.volcengineapi.com";
    const string Question = "Action=QueryBalanceAcct&Version=2022-01-01";
    const string Region = "cn-beijing"; // any will do: the bills belong to no region
    const string Nothing = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"; // SHA-256 of an empty body
    const string Target = "Mondchat-videochat/volcano-billing-access-key";
    const int WaitSeconds = 10;

    public class Typed { public decimal amount, spent; public string at; }

    // A client of its own: a slow answer here has nothing to do with the call.
    static readonly HttpClient Http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = Timeout.InfiniteTimeSpan };
    readonly string file, target, api;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();

    public Balance(string file, string suffix, string api) { this.file = file; target = Target + suffix; this.api = api; }

    // ---- OpenAI: typed in, for each key, because another key may be billed to someone else ----

    Dictionary<string, Typed> Load()
    {
        try { if (File.Exists(file)) return json.Deserialize<Dictionary<string, Typed>>(File.ReadAllText(file)) ?? new Dictionary<string, Typed>(); }
        catch (Exception) { } // only an estimate: it is typed in again
        return new Dictionary<string, Typed>();
    }

    public object OpenAi(string key)
    {
        Typed one;
        return key != "" && Load().TryGetValue(key, out one) ? new { left = one.amount - one.spent, at = one.at } : null;
    }

    /// <summary>null forgets it.</summary>
    public void Type(string key, decimal? amount)
    {
        if (key == "") return;
        var all = Load();
        if (amount == null) all.Remove(key);
        else all[key] = new Typed { amount = Math.Max(0, Math.Min(1000000, amount.Value)), at = DateTime.Now.ToString("yyyy-MM-dd HH:mm") };
        SettingsStore.Write(file, json.Serialize(all));
    }

    public void Spend(string key, decimal dollars)
    {
        var all = Load();
        if (dollars <= 0 || !all.ContainsKey(key)) return;
        all[key].spent += dollars;
        SettingsStore.Write(file, json.Serialize(all));
    }

    // ---- Volcano ----

    public bool CanAsk { get { return CredentialStore.Read(target) != null; } }

    /// <summary>Returns what is wrong, or null.</summary>
    public string SaveKey(string id, string secret)
    {
        id = (id ?? "").Trim();
        secret = (secret ?? "").Trim();
        if (id == "" || secret == "") return "两个都要填";
        if (!Regex.IsMatch(id, @"^[\x21-\x7e]{8,200}$") || !Regex.IsMatch(secret, @"^[\x21-\x7e]{8,200}$")) return "里面有空格或中文，请重新复制";
        CredentialStore.Write(target, id + "\n" + secret);
        return null;
    }

    public void DeleteKey() { CredentialStore.Delete(target); }

    /// <summary>The available balance in CNY. Throws LiveException with what to tell the user.</summary>
    public async Task<decimal> AskVolcano()
    {
        string saved = CredentialStore.Read(target);
        if (saved == null) throw new LiveException("还没有设置余额查询密钥");
        string id = saved.Split('\n')[0], secret = saved.Split('\n')[1];
        var address = new Uri(api + "/?" + Question);
        string time = DateTime.UtcNow.ToString("yyyyMMdd'T'HHmmss'Z'", CultureInfo.InvariantCulture);
        var request = new HttpRequestMessage(HttpMethod.Get, address);
        request.Headers.ConnectionClose = true;
        request.Headers.TryAddWithoutValidation("X-Date", time);
        request.Headers.TryAddWithoutValidation("Authorization", Sign(id, secret, address.Authority, time));
        string text;
        HttpStatusCode status;
        try
        {
            using (var limit = new CancellationTokenSource(TimeSpan.FromSeconds(WaitSeconds)))
            using (var response = await Http.SendAsync(request, limit.Token))
            {
                status = response.StatusCode;
                text = await response.Content.ReadAsStringAsync();
            }
        }
        catch (HttpRequestException) { throw new LiveException("连不上火山引擎"); }
        catch (OperationCanceledException) { throw new LiveException("火山引擎没有及时回应"); }
        Dictionary<string, object> answer = null;
        try { answer = json.DeserializeObject(text) as Dictionary<string, object>; }
        catch (Exception) { }
        var result = Part(answer, "Result");
        decimal amount;
        if (status == HttpStatusCode.OK && result != null && decimal.TryParse(Convert.ToString(Field(result, "AvailableBalance"), CultureInfo.InvariantCulture), NumberStyles.Number, CultureInfo.InvariantCulture, out amount)) return amount;
        // Only its code: the message may repeat the access key.
        string code = Convert.ToString(Field(Part(Part(answer, "ResponseMetadata"), "Error"), "Code"));
        code = Regex.IsMatch(code, @"^[\w.]{1,60}$") && code != id ? "，" + code : "";
        bool refused = status == HttpStatusCode.Unauthorized || status == HttpStatusCode.Forbidden;
        throw new LiveException((refused ? "密钥无效，或没有查看余额的权限" : "火山引擎没有给出余额") + "（" + (int)status + code + "）", (int)status);
    }

    static object Field(Dictionary<string, object> data, string name) { return data == null ? null : VolcanoProblem.Field(data, name); }
    static Dictionary<string, object> Part(Dictionary<string, object> data, string name) { return Field(data, name) as Dictionary<string, object>; }

    /// <summary>The Authorization header, as docs.volcengine.com/docs/api-signature-call-guide/signature-method describes.</summary>
    public static string Sign(string id, string secret, string host, string time)
    {
        string scope = time.Substring(0, 8) + "/" + Region + "/billing/request";
        string request = "GET\n/\n" + Question + "\nhost:" + host + "\nx-date:" + time + "\n\nhost;x-date\n" + Nothing;
        string hash;
        using (var sha = SHA256.Create()) hash = Hex(sha.ComputeHash(Encoding.UTF8.GetBytes(request)));
        byte[] key = Encoding.UTF8.GetBytes(secret);
        foreach (string part in scope.Split('/')) key = Mac(key, part);
        return "HMAC-SHA256 Credential=" + id + "/" + scope + ", SignedHeaders=host;x-date, Signature=" + Hex(Mac(key, "HMAC-SHA256\n" + time + "\n" + scope + "\n" + hash));
    }

    static byte[] Mac(byte[] key, string text) { using (var mac = new HMACSHA256(key)) return mac.ComputeHash(Encoding.UTF8.GetBytes(text)); }
    static string Hex(byte[] bytes) { return string.Concat(bytes.Select(b => b.ToString("x2"))); }
}

// Asks for the access key that may read Volcano's balance. A saved one is never shown again.
public class BillingDialog : Form
{
    public readonly TextBox IdBox = new TextBox { UseSystemPasswordChar = true, Location = new Point(12, 32), Width = 476 };
    public readonly TextBox SecretBox = new TextBox { UseSystemPasswordChar = true, Location = new Point(12, 90), Width = 476 };
    public readonly Label State = new Label { Location = new Point(12, 214), Size = new Size(300, 22), ForeColor = Color.Firebrick };
    public readonly Button SaveButton = new Button { Text = "保存", Location = new Point(332, 212) };

    /// <summary>save(id, secret) returns what is wrong, or null.</summary>
    public BillingDialog(Font font, Func<string, string, string> save)
    {
        Font = font;
        Text = "火山引擎余额查询密钥";
        ClientSize = new Size(500, 252);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MaximizeBox = MinimizeBox = false;
        var cancel = new Button { Text = "取消", Location = new Point(413, 212), DialogResult = DialogResult.Cancel };
        Controls.AddRange(new Control[] {
            new Label { Text = "Access Key ID", AutoSize = true, Location = new Point(12, 10) }, IdBox,
            new Label { Text = "Secret Access Key", AutoSize = true, Location = new Point(12, 68) }, SecretBox,
            new Label { Text = "这不是通话用的 API Key，而是账号的访问密钥，在火山引擎控制台的“密钥管理”里创建。建议新建一个子用户，只给它查看账单的权限，用它的密钥；不要用主账号的。\n只保存在这台电脑的 Windows 凭据管理器，只用来查询余额。", Location = new Point(12, 122), Size = new Size(476, 84) },
            State, SaveButton, cancel });
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        AcceptButton = SaveButton;
        CancelButton = cancel;
        SaveButton.Click += delegate
        {
            string problem = save(IdBox.Text, SecretBox.Text);
            State.Text = problem;
            if (problem == null) DialogResult = DialogResult.OK;
        };
    }
}
