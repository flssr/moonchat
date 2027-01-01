using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Threading.Tasks;

// For the unattended check of goodbyes and balances, see web/checks-goodbye.js. Volcano's bills are a local stand-in, the access key is made up.
public partial class HostWindow
{
    const string BillingTestId = "AKLT-made-up-id-for-the-check", BillingTestSecret = "made-up-secret-for-the-check==";
    readonly List<string> judged = new List<string>();
    string balanceMode = "ok", balanceAmount = "92.50", balanceHost;
    int balanceAsks, balanceSigned;
    bool saysGoodbye;

    void PrepareSpending()
    {
        File.Delete(Path.Combine(results, "balance-check.json"));
        if (part == "goodbye") BalanceMs = 3000;
    }

    async void AnswerBalance(HttpListenerContext context)
    {
        balanceAsks++;
        var asked = context.Request;
        balanceHost = asked.UserHostName;
        if (asked.Url.Query == "?Action=QueryBalanceAcct&Version=2022-01-01" && asked.Headers["Authorization"] == Balance.Sign(BillingTestId, BillingTestSecret, balanceHost, asked.Headers["X-Date"])) balanceSigned++;
        string mode = balanceMode;
        if (mode == "hang") await Task.Delay(13000);
        // Like the real one, a refusal may repeat the access key.
        string text = mode == "refuse" ? "{\"ResponseMetadata\":{\"Error\":{\"Code\":\"AccessDenied\",\"Message\":\"no permission for " + BillingTestId + "\"}}}"
            : mode == "junk" ? "<html>" : "{\"ResponseMetadata\":{\"Service\":\"billing\"},\"Result\":{\"AccountID\":2100000000,\"ArrearsBalance\":\"0.00\",\"AvailableBalance\":\"" + balanceAmount + "\",\"CashBalance\":\"95.00\"}}";
        try
        {
            byte[] reply = Encoding.UTF8.GetBytes(text);
            context.Response.StatusCode = mode == "refuse" ? 403 : 200;
            context.Response.OutputStream.Write(reply, 0, reply.Length);
            context.Response.Close();
        }
        catch (Exception) { } // nobody waits any more
    }

    object GoodbyeAnswer() { return new { output = new object[] { new { type = "message", content = new[] { new { type = "output_text", text = json.Serialize(new { ended = saysGoodbye }) } } } } }; }

    async Task CheckSpending(Dictionary<string, object> message)
    {
        string problem = null;
        if (message.ContainsKey("mode")) balanceMode = (string)message["mode"];
        if (message.ContainsKey("amount")) balanceAmount = (string)message["amount"];
        if (message.ContainsKey("goodbye")) saysGoodbye = (bool)message["goodbye"];
        if (message.ContainsKey("key"))
        {
            if ((bool)message["key"]) problem = balance.SaveKey(BillingTestId, BillingTestSecret);
            else balance.DeleteKey();
            volcanoLeft = null;
            ShowBalance();
        }
        if (message.ContainsKey("dialog"))
            using (var dialog = new BillingDialog(Font, balance.SaveKey))
            {
                dialog.Show(this);
                dialog.SaveButton.PerformClick(); // without a key
                problem = dialog.State.Text;
                await Task.Delay(100);
                using (var picture = new Bitmap(dialog.Width, dialog.Height))
                {
                    dialog.DrawToBitmap(picture, new Rectangle(Point.Empty, dialog.Size));
                    picture.Save(Path.Combine(results, "ui", "billing-dialog.png"));
                }
            }
        // The signature was worked out once with another implementation of the signing guide.
        bool asInTheGuide = Balance.Sign(BillingTestId, BillingTestSecret, "billing.volcengineapi.com", "20250329T180937Z").EndsWith("Signature=c3ed3c4cddc7b6b9f9f8ee16fbd5a18a6eb5a466361d91ea1062e68af435c1a0");
        string files = string.Concat(Directory.GetFiles(results, "*.json").Select(File.ReadAllText));
        string stored = Path.Combine(results, "balance-check.json");
        Tell(new { type = "spending", problem = problem, asks = balanceAsks, signed = balanceSigned, asInTheGuide = asInTheGuide, judged = judged.Count, toldEnding = instructionsSeen.Count > 0 && instructionsSeen.All(i => i.Contains(FromFile("hangup.md"))) && doubaoStandIn.Saw.Where(s => s[0] == '{').All(s => s.Contains("通话可以由你这边结束")),
            leaked = files.Contains(BillingTestId) || files.Contains(BillingTestSecret), stored = File.Exists(stored) ? File.ReadAllText(stored) : "" });
    }
}
