using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;
using System.Web.Script.Serialization;

// Says why Volcano refused a connection: the HTTP status, its own code and message, and the log id its support asks for.
// Never a request header, and the key is cut out of what Volcano answers.
public static class VolcanoProblem
{
    public static string Explain(Exception e, string key)
    {
        for (; e != null; e = e.InnerException)
        {
            var web = e as WebException;
            var response = web == null ? null : web.Response as HttpWebResponse;
            if (response == null) continue;
            int status = (int)response.StatusCode;
            string text = (status == 401 || status == 403 ? "火山引擎 Key 无效，或没有开通这项服务" : "火山引擎拒绝连接") + "（HTTP " + status + "）" + Details(Body(response));
            string log = response.Headers["X-Tt-Logid"];
            if (!string.IsNullOrEmpty(log)) text += "。Logid：" + log;
            return text.Replace(key, "***");
        }
        return "连不上火山引擎，或连接中断";
    }

    public static string Body(HttpWebResponse response)
    {
        try { using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8)) return reader.ReadToEnd(); }
        catch (Exception) { return ""; }
    }

    public static string Details(string body)
    {
        try
        {
            string described = Describe((Dictionary<string, object>)new JavaScriptSerializer().DeserializeObject(body));
            if (described != "") return "，" + described;
        }
        catch (Exception) { }
        body = body.Trim();
        return body == "" ? "" : "：" + (body.Length > 200 ? body.Substring(0, 200) + "…" : body);
    }

    /// <summary>"错误码 …：…" from an error event or a refused connection, "" if there is neither.</summary>
    public static string Describe(Dictionary<string, object> data)
    {
        // Seen on 2026-12-28: {"type":"error","error":{"type":…,"code":…,"message":…}}. Older ones have the fields at the top.
        var error = Field(data, "error") as Dictionary<string, object> ?? data;
        object code = Field(error, "code") ?? Field(error, "status_code");
        object message = Field(error, "message") ?? Field(data, "message");
        return code == null && message == null ? "" : "错误码 " + (code ?? "无") + "：" + message;
    }

    public static object Field(Dictionary<string, object> data, string name)
    {
        object value;
        return data.TryGetValue(name, out value) ? value : null;
    }
}
