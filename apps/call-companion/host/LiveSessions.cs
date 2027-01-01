using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

public class LiveException : Exception
{
    public readonly int Status;
    public LiveException(string message, int status = 0) : base(message) { Status = status; }
}

// A built-in voice has no description. Saved as is in voices.json.
public class Voice
{
    public string id;
    public string name;
    public string description;
    public override string ToString() { return name; }
}

// Creates voices and GPT-Live sessions: the only place that sends the key, and only to this API.
public class LiveSessions
{
    public const string Model = "gpt-live-1.2";
    // OpenAI documents designed voices with 1.1 only. It takes no video.
    public const string FallbackModel = "gpt-live-1.1";

    public const string ShortStart = "每次回答先用两到六个字的自然短句开头，后面跟逗号或句号，再接着说。开头要贴合对方刚说的话，每次都不一样，不要用固定的口头禅。";

    static readonly HttpClient Http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = Timeout.InfiniteTimeSpan };
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
    readonly string api;

    public LiveSessions(string api)
    {
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        this.api = api;
    }

    /// <summary>Every success saves one more voice at OpenAI, so this is never retried.</summary>
    public async Task<Voice> CreateVoice(string key, string name, string description)
    {
        var body = new { type = "prompt", name = name, prompt = description, model = "auto" };
        var created = await Post("/audio/voices", key, body, 120, "OpenAI 没有及时回应。声音可能已经创建，请先到 OpenAI 项目里查看，再决定要不要重试");
        return new Voice { id = (string)created["id"], name = name, description = description };
    }

    /// <summary>Returns the id of the session and the answer to the offer.</summary>
    public async Task<string[]> CreateSession(string key, string model, string offer, string persona, Voice voice, VoiceSettings settings)
    {
        bool designed = voice.description != null;
        string instructions = persona;
        // Volcano can begin as soon as there is something it can say on its own.
        if (settings.speaker == "volcano") instructions += "\n\n" + ShortStart;
        if (designed) instructions += "\n\n你的声音：" + voice.description;
        if (settings.Guidance() != "") instructions += "\n\n" + settings.Guidance();
        var session = new Dictionary<string, object> {
            { "model", model },
            { "instructions", instructions },
            { "store", false },
            { "audio", new { output = new { voice = designed ? (object)new { id = voice.id } : voice.id } } },
            { "delegation", new { type = "client" } },
            { "client", new { data_channel = new { allowed_client_events = new[] { "session.close", "session.commentary.append", "session.thinking.append" } } } }
        };
        if (settings.eagerness != "medium") session["speech_eagerness"] = settings.eagerness;
        var body = new { session = session, transport = new { type = "webrtc", sdp = offer } };
        var created = await Post("/live/sessions", key, body, 30, "OpenAI 没有及时回应");
        return new[] { (string)((Dictionary<string, object>)created["session"])["id"], (string)((Dictionary<string, object>)created["transport"])["sdp"] };
    }

    /// <summary>One text answer, from the Responses API.</summary>
    public Task<Dictionary<string, object>> Respond(string key, object body) { return Post("/responses", key, body, 20, "OpenAI 没有及时回应"); }

    /// <summary>Ends a session whose call was given up before the page was connected to it.</summary>
    public async void HangUp(string key, string id)
    {
        try { await Post("/live/sessions/" + Uri.EscapeDataString(id) + "/hangup", key, null, 10, ""); }
        catch (Exception) { } // nobody is connected to it any more, so there is nothing else to do
    }

    async Task<Dictionary<string, object>> Post(string path, string key, object body, int seconds, string late)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, api + path);
        // .NET silently resends a request when a reused connection turns out to be closed.
        request.Headers.ConnectionClose = true;
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        if (body != null) request.Content = new StringContent(json.Serialize(body), Encoding.UTF8, "application/json");
        HttpResponseMessage response;
        try { response = await Http.SendAsync(request, new CancellationTokenSource(TimeSpan.FromSeconds(seconds)).Token); }
        catch (HttpRequestException) { throw new LiveException("连不上 OpenAI，请检查网络或代理"); }
        catch (TaskCanceledException) { throw new LiveException(late); }
        string text = await response.Content.ReadAsStringAsync();
        if (!response.IsSuccessStatusCode) throw new LiveException(Explain(response.StatusCode, text), (int)response.StatusCode);
        return json.DeserializeObject(text) as Dictionary<string, object>;
    }

    string Explain(HttpStatusCode status, string text)
    {
        // OpenAI's 401 text repeats part of the key, so it is never shown.
        if (status == HttpStatusCode.Unauthorized) return "API Key 无效（401）";
        string code = "", message = "";
        try
        {
            var error = (Dictionary<string, object>)((Dictionary<string, object>)json.DeserializeObject(text))["error"];
            code = Convert.ToString(error["code"]);
            message = Convert.ToString(error["message"]);
        }
        catch (Exception) { }
        return string.Format("OpenAI 返回 {0} {1}：{2}", (int)status, code, message);
    }
}
