using System;
using System.Collections.Generic;
using System.Linq;

// For the unattended check of voice calls, see web/checks-voice.js. Only made-up keys, under names of their own.
public partial class HostWindow
{
    RealtimeStandIn realtimeStandIn;

    static string RealtimeTestKey(string id) { return id + "-made-up-key+for/the-check"; }

    void PrepareRealtime(int port)
    {
        realtimeApi = "ws://localhost:" + port + "/realtime";
        realtimeStandIn = new RealtimeStandIn(RealtimeTestKey);
        if (part == "voice") foreach (string id in RealtimeService.Ids) CredentialStore.Write("Mondchat-videochat/" + id + "-api-key" + CheckSuffix, RealtimeTestKey(id));
    }

    void DeleteRealtimeKeys() { if (part == "voice") foreach (string id in RealtimeService.Ids) CredentialStore.Delete("Mondchat-videochat/" + id + "-api-key" + CheckSuffix); }

    void CheckRealtime(Dictionary<string, object> message)
    {
        if (message.ContainsKey("refuse")) realtimeStandIn.Refuse = Convert.ToInt32(message["refuse"]);
        if (message.ContainsKey("refuseSession")) realtimeStandIn.RefuseSession = true;
        if (message.ContainsKey("answer")) realtimeStandIn.Answer((string)message["answer"], Convert.ToInt32(message["seconds"]));
        if (message.ContainsKey("starts")) realtimeStandIn.Starts((bool)message["starts"]);
        if (message.ContainsKey("understands")) realtimeStandIn.Understands((string)message["understands"]);
        if (message.ContainsKey("complain")) realtimeStandIn.Complain();
        if (message.ContainsKey("drop")) realtimeStandIn.Drop();
        var last = realtimeStandIn.Calls.LastOrDefault();
        var places = new[] { "llm-Check1", " https://llm-check1.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/realtime ", "llm-x.evil.com", "llm-x.cn-beijing.maas.aliyuncs.com.evil.com", "a@evil.com", "" }.Select(RealtimeService.Place);
        Tell(new { type = "realtime", calls = realtimeStandIn.Calls.Count, last = last, inCall = inCall, open = doubao != null, title = Text, places = places,
            offers = requests.Where(r => r.Contains("/v1/live/sessions key")).Select(r => r.Contains("video=True")) });
    }
}
