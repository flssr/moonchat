using System;

// The character, the call type, the voices and how the AI speaks. Saved as is in settings.json.
public class VoiceSettings
{
    public string voice = "marin"; // of GPT-Live
    public string eagerness = "medium"; // GPT-Live only
    public string pace = "normal";
    public string style = "";
    public string speaker = "openai"; // the call type: GPT-Live with its own voice, "volcano" GPT-Live with Volcano's, "doubao" Doubao alone
    public string voiceSpeaker = ""; // the call type for voice calls, "": the same. Only these can also use the services in RealtimeService
    public string geminiVoice = "Kore", grokVoice = "eve", qwenVoice = "Tina", glmVoice = "tongtong", stepVoice = "qingchunshaonv";
    public string volcanoVoice = DefaultVolcanoVoice; // for "volcano" and "doubao"
    public string volcanoKind = "stock"; // or "cloned"
    public bool rvc = false; // GPT-Live's own voice goes through VoiceChanger, which keeps its other settings itself
    public bool greet = true; // the AI speaks first
    public bool followTone = true; // tone.md goes with the instructions, and Volcano is told how to sound
    public bool useMemory = true; // Jadekaninchen's memories of the chat go with the instructions
    public bool keepCalls = true; // a summary of the call goes into them
    public string character = "claude"; // or the id of an imported one
    public string expressions = "natural"; // how much the character's face shows: or "less", "off"

    // Vivi 2.0, from docs.volcengine.com/docs/doubao-voice/tone-list-3
    public const string DefaultVolcanoVoice = "zh_female_vv_uranus_bigtts";

    /// <summary>These settings as a voice or a video call uses them.</summary>
    public VoiceSettings For(bool voiceCall)
    {
        var used = (VoiceSettings)MemberwiseClone();
        if (voiceCall && voiceSpeaker != "") used.speaker = voiceSpeaker;
        return used;
    }

    public string RealtimeVoice() { return speaker == "gemini" ? geminiVoice : speaker == "grok" ? grokVoice : speaker == "qwen" ? qwenVoice : speaker == "glm" ? glmVoice : stepVoice; }

    /// <summary>For the instructions. Only Doubao has a parameter for the pace that is used, and Volcano's voice isn't told.</summary>
    public string Guidance()
    {
        string text = speaker == "volcano" || speaker == "doubao" ? "" : pace == "slow" ? "语速放慢一些，从容地说。" : pace == "fast" ? "语速加快一些，但吐字要清楚。" : "";
        text += style;
        return text == "" ? "" : "说话方式：" + text;
    }

    /// <summary>For Doubao, -50 (half the speed) to 100 (twice).</summary>
    public int Speed() { return pace == "slow" ? -20 : pace == "fast" ? 20 : 0; }

    /// <summary>The page is not trusted to send only what its controls offer.</summary>
    public VoiceSettings Clean()
    {
        eagerness = OneOf(eagerness, "medium", "low", "high");
        pace = OneOf(pace, "normal", "slow", "fast");
        speaker = OneOf(speaker, "openai", "volcano", "doubao");
        voiceSpeaker = OneOf(voiceSpeaker, "", "openai", "volcano", "doubao", "gemini", "grok", "qwen", "glm", "step");
        var usual = new VoiceSettings();
        geminiVoice = Or(Short(geminiVoice, 100), usual.geminiVoice);
        grokVoice = Or(Short(grokVoice, 100), usual.grokVoice);
        qwenVoice = Or(Short(qwenVoice, 100), usual.qwenVoice);
        glmVoice = Or(Short(glmVoice, 100), usual.glmVoice);
        stepVoice = Or(Short(stepVoice, 100), usual.stepVoice);
        volcanoKind = OneOf(volcanoKind, "stock", "cloned");
        if (!OwnCharacters.IsId(character)) character = OneOf(character, "claude", "astra", "gemini", "grok", "deepseek", "glm", "kimi", "minimax", "qwen"); // as in web/characters.js
        expressions = OneOf(expressions, "natural", "less", "off");
        style = Short(style, 300);
        volcanoVoice = Short(volcanoVoice, 100);
        if (volcanoVoice == "") { volcanoVoice = DefaultVolcanoVoice; volcanoKind = "stock"; }
        return this;
    }

    static string OneOf(string value, params string[] allowed) { return Array.IndexOf(allowed, value) < 0 ? allowed[0] : value; }

    static string Or(string text, string otherwise) { return text == "" ? otherwise : text; }

    static string Short(string text, int length)
    {
        text = (text ?? "").Trim();
        return text.Length > length ? text.Substring(0, length) : text;
    }
}
