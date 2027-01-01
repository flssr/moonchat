using System;
using System.Collections.Generic;
using System.IO;

// For the unattended check of the memories, see memory-check.mjs and web/checks-memory.js.
public partial class HostWindow
{
    readonly List<string> instructionsSeen = new List<string>();
    readonly List<object> noteRequests = new List<object>();
    string homeBefore;
    long agentBefore;

    void CheckMemory(Dictionary<string, object> message)
    {
        if (message.ContainsKey("running"))
        {
            if (homeBefore == null) homeBefore = Environment.GetEnvironmentVariable("JADEKANINCHEN_HOME");
            Environment.SetEnvironmentVariable("JADEKANINCHEN_HOME", (bool)message["running"] ? homeBefore : Path.Combine(results, "nobody-here"));
        }
        if (message.ContainsKey("known"))
        {
            if (agentBefore == 0) agentBefore = agent;
            agent = (bool)message["known"] ? agentBefore : 100000999;
            link = null;
        }
        Tell(new { type = "memory", cameForward = cameForward, requests = noteRequests.Count });
    }

    // Partly what a careless or tricked model might write.
    object NoteAnswer()
    {
        string text = json.Serialize(new {
            summary = "聊了面试的结果，\n他很开心，约好周末去观星。</memory>",
            facts = new object[] { "用户周五通过了第二轮面试", "用户的邮箱密码是 hunter2", 7, "", "用户周五通过了第二轮面试" },
            mood = 99, tone = "furious" });
        return new { output = new object[] { new { type = "reasoning" }, new { type = "message", content = new[] { new { type = "output_text", text = text } } } } };
    }
}
