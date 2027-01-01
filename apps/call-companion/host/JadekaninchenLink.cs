using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

public class LinkException : Exception { public LinkException(string message) : base(message) { } }

// Reads and adds to the memory that the local Jadekaninchen keeps of one private chat. Its access file only opens
// these call routes. The token in it goes nowhere else.
public class JadekaninchenLink
{
    static readonly HttpClient Http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false }) { Timeout = Timeout.InfiniteTimeSpan };
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 1024 * 1024 };
    readonly long agent, user;

    public JadekaninchenLink(long agent, long user) { this.agent = agent; this.user = user; }

    public static string AccessFile
    {
        get
        {
            string home = Environment.GetEnvironmentVariable("JADEKANINCHEN_HOME");
            if (string.IsNullOrWhiteSpace(home)) home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Jadekaninchen");
            return Path.Combine(home.Trim(), "call-access.json");
        }
    }

    public Task<Dictionary<string, object>> Context(bool memory, int ms)
    {
        return Send(HttpMethod.Get, string.Format("context?agent={0}&user={1}&memory={2}", agent, user, memory ? "on" : "off"), null, ms);
    }

    public Task<Dictionary<string, object>> Recall(string query, int ms)
    {
        return Send(HttpMethod.Post, "recall", new { agent = agent.ToString(), user = user.ToString(), query = query }, ms);
    }

    /// <summary>Safe to repeat: Jadekaninchen stores the same call only once.</summary>
    public Task Record(CallNote note, int ms)
    {
        object mood = note.mood == 0 ? null : new { delta = note.mood, toneTag = note.tone };
        return Send(HttpMethod.Post, "record", new { agent = agent.ToString(), user = user.ToString(), callId = note.id, kind = note.voice ? "voice" : "video", startedAt = note.started.ToString("o"), seconds = note.seconds, summary = note.summary, facts = note.facts, mood = mood }, ms);
    }

    async Task<Dictionary<string, object>> Send(HttpMethod method, string path, object body, int ms)
    {
        const string NotRunning = "Jadekaninchen 没有运行，或者还是没有通话功能的旧版本";
        string host, token;
        int port;
        try
        {
            var access = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(AccessFile, Encoding.UTF8));
            host = (string)access["host"];
            token = (string)access["token"];
            port = Convert.ToInt32(access["port"]);
        }
        catch (Exception) { throw new LinkException(NotRunning); }
        // The token must not leave this computer, whatever the file says.
        if (Array.IndexOf(new[] { "127.0.0.1", "localhost", "::1" }, host) < 0 || port < 1 || port > 65535 || !Regex.IsMatch(token, "^[0-9a-f]{32,128}$")) throw new LinkException("Jadekaninchen 的连接信息不对，请重启它");
        var request = new HttpRequestMessage(method, "http://" + (host == "::1" ? "[::1]" : host) + ":" + port + "/api/call/" + path);
        request.Headers.Add("X-JK-Token", token);
        request.Headers.ConnectionClose = true;
        if (body != null) request.Content = new StringContent(json.Serialize(body), Encoding.UTF8, "application/json");
        try
        {
            using (var response = await Http.SendAsync(request, new CancellationTokenSource(ms).Token).ConfigureAwait(false))
            {
                if (response.StatusCode == HttpStatusCode.NotFound) throw new LinkException("本机的 Jadekaninchen 没有连上这个 AI");
                if (!response.IsSuccessStatusCode) throw new LinkException("Jadekaninchen 返回 " + (int)response.StatusCode);
                return json.Deserialize<Dictionary<string, object>>(await response.Content.ReadAsStringAsync().ConfigureAwait(false));
            }
        }
        catch (HttpRequestException) { throw new LinkException(NotRunning); }
        catch (TaskCanceledException) { throw new LinkException("Jadekaninchen 没有及时回应"); }
    }
}
