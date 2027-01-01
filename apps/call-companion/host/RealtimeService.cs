using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

// How each service for voice calls is spoken to, and its events put into the few that the page knows. Written from the
// documentation on 2026-12-30; the links are in README.md. Not one of them has been called with a real key so far.
public abstract class RealtimeService
{
    public Action<object> Say, Send; // to the page, to the service
    public Action Ready;
    public Action<string> Refused;

    public string Company, Address, Voice, Instructions, Hello;
    /// <summary>The header for the key, or null when it goes into the address.</summary>
    public string KeyHeader = "Authorization";

    public abstract object Setup();
    public abstract object Sound(byte[] pcm); // 16 bit, mono, 16 kHz
    public abstract void Greet(string text);
    public abstract void Handle(Dictionary<string, object> data);

    public static readonly string[] Ids = { "gemini", "grok", "qwen", "glm", "step" };

    /// <summary>place: for Qwen the workspace of the key, as Place() made it. hello: what the AI says first, or null.</summary>
    public static RealtimeService For(string id, string voice, string instructions, string place, string hello)
    {
        RealtimeService service;
        switch (id)
        {
            case "gemini": service = new GeminiService(); break;
            case "grok": service = new GrokService(); break;
            case "qwen": service = new QwenService { Address = "wss://" + place + "/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime" }; break;
            case "glm": service = new GlmService(); break;
            case "step": service = new StepService(); break;
            default: throw new ArgumentException(id);
        }
        service.Voice = voice;
        service.Instructions = instructions;
        service.Hello = hello;
        return service;
    }

    /// <summary>The host of a workspace from its id (then in Beijing) or its address, or null. The key is only ever sent to Aliyun.</summary>
    public static string Place(string text)
    {
        text = Regex.Replace((text ?? "").Trim(), "^(https|wss)://|/.*$", "").ToLowerInvariant();
        if (Regex.IsMatch(text, @"^[a-z0-9][a-z0-9-]{2,62}$")) return text + ".cn-beijing.maas.aliyuncs.com";
        return Regex.IsMatch(text, @"^[a-z0-9][a-z0-9-]{2,62}\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$") ? text : null;
    }

    protected static object Field(Dictionary<string, object> data, params string[] path)
    {
        object value = data;
        foreach (string name in path)
        {
            var at = value as Dictionary<string, object>;
            if (at == null || !at.TryGetValue(name, out value)) return null;
        }
        return value;
    }

    protected static string Text(Dictionary<string, object> data, params string[] path) { return Field(data, path) as string ?? ""; }

    protected string Problem(Dictionary<string, object> data) { return Company + " 返回" + VolcanoProblem.Describe(data); }

    protected static string SayThis(string text) { return "（电话刚接通，对方还没有说话。请你先开口，原样说出下面这句，不要加别的话：" + text + "）"; }

    // ---- What the page is told ----

    protected bool Speaking; // an answer has begun and is neither complete nor cut
    bool unheard; // the page may still be playing one

    protected void Begin()
    {
        Speaking = unheard = true;
        Say(new { type = "response.created" });
    }

    protected void Voiced(string audio) { if (audio != "") Say(new { type = "response.output_audio.delta", delta = audio }); }
    protected void Spoke(string words) { if (words != "") Say(new { type = "response.output_text.delta", delta = words }); }
    protected void Heard(string words) { if (words != "") Say(new { type = "conversation.item.input_audio_transcription.delta", delta = words }); }
    protected void Understood() { Say(new { type = "conversation.item.input_audio_transcription.completed" }); }

    protected void Done()
    {
        Speaking = false;
        Say(new { type = "response.done" });
    }

    /// <summary>The user talks over the answer. What has arrived already must not be heard any more either.</summary>
    protected void Cut()
    {
        Speaking = false;
        if (!unheard) return;
        unheard = false;
        Say(new { type = "response.canceled" });
    }
}

// ai.google.dev/api/live
public class GeminiService : RealtimeService
{
    public GeminiService()
    {
        Company = "Google";
        KeyHeader = null;
        Address = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
    }

    public override object Setup()
    {
        return new { setup = new {
            model = "models/gemini-4-live",
            generationConfig = new { responseModalities = new[] { "AUDIO" }, speechConfig = new { voiceConfig = new { prebuiltVoiceConfig = new { voiceName = Voice } } } },
            systemInstruction = new { parts = new[] { new { text = Instructions } } },
            inputAudioTranscription = new { }, outputAudioTranscription = new { },
            contextWindowCompression = new { slidingWindow = new { } } } };
    }

    public override object Sound(byte[] pcm) { return new { realtimeInput = new { audio = new { data = Convert.ToBase64String(pcm), mimeType = "audio/pcm;rate=16000" } } }; }

    public override void Greet(string text)
    {
        Send(new { clientContent = new { turns = new[] { new { role = "user", parts = new[] { new { text = SayThis(text) } } } }, turnComplete = true } });
    }

    public override void Handle(Dictionary<string, object> data)
    {
        if (data.ContainsKey("setupComplete")) Ready();
        if (data.ContainsKey("error")) Refused(Problem(data));
        if (data.ContainsKey("goAway")) Refused("Google 说这次连接快到时限了（还剩 " + Text(data, "goAway", "timeLeft") + "），之后会断开，可以马上再打");
        var content = Field(data, "serverContent") as Dictionary<string, object>;
        if (content == null) return;
        Heard(Text(content, "inputTranscription", "text"));
        if (Equals(Field(content, "interrupted"), true)) Cut();
        string words = Text(content, "outputTranscription", "text");
        var parts = Field(content, "modelTurn", "parts") as IEnumerable;
        var sounds = parts == null ? new List<string>() : parts.OfType<Dictionary<string, object>>().Select(p => Text(p, "inlineData", "data")).Where(s => s != "").ToList();
        if (!Speaking && (words != "" || sounds.Count > 0)) Begin();
        Spoke(words);
        foreach (string sound in sounds) Voiced(sound);
        if (Speaking && Equals(Field(content, "turnComplete"), true)) Done();
    }
}

// The other four have taken over the events of OpenAI's Realtime API, each with differences of its own.
public abstract class OpenAiLikeService : RealtimeService
{
    protected bool CancelsItself; // the service stops an answer when the user talks; the others are told to
    string answer = ""; // id of the answer under way
    bool dropped; // it was cut: what still comes of it is left out
    string growing = "", growingItem = "", doneItem = ""; // Grok's transcripts, which are sent whole each time

    protected abstract object Session();

    public override object Setup() { return new { type = "session.update", session = Session() }; }

    public override object Sound(byte[] pcm) { return new { type = "input_audio_buffer.append", audio = Convert.ToBase64String(pcm) }; }

    protected static object UserText(string text)
    {
        return new { type = "conversation.item.create", item = new { type = "message", role = "user", content = new[] { new { type = "input_text", text = text } } } };
    }

    public override void Handle(Dictionary<string, object> data)
    {
        string type = Text(data, "type"), item = Text(data, "item_id"), about = Text(data, "response_id");
        switch (type)
        {
            case "session.updated": Ready(); break;
            case "input_audio_buffer.speech_started":
                Flush();
                if (Speaking)
                {
                    dropped = true;
                    if (!CancelsItself) Send(new { type = "response.cancel" });
                }
                Cut();
                break;
            case "conversation.item.input_audio_transcription.updated":
                if (item != "" && item == doneItem) break;
                if (item != growingItem) Flush();
                growingItem = item;
                growing = Text(data, "transcript");
                break;
            case "conversation.item.input_audio_transcription.completed":
                if (item != "" && item == doneItem) break;
                growing = growingItem = "";
                doneItem = item;
                Heard(Text(data, "transcript").Trim());
                if (!Speaking) Understood(); // otherwise it is about something that is being answered already
                break;
            case "conversation.item.input_audio_transcription.failed": break; // the model has heard the sound itself
            case "response.created":
                Ready(); // GLM may greet at once
                Flush();
                answer = Text(data, "response", "id");
                dropped = false;
                Begin();
                break;
            case "response.audio.delta":
            case "response.output_audio.delta":
                if (Goes(about)) Voiced(Text(data, "delta"));
                break;
            case "response.audio_transcript.delta":
            case "response.output_audio_transcript.delta":
                if (Goes(about)) Spoke(Text(data, "delta"));
                break;
            case "response.done":
                string id = Text(data, "response", "id");
                if (id != "" && answer != "" && id != answer) break;
                bool cut = dropped;
                dropped = false;
                if (Speaking) Done();
                if (!cut && Text(data, "response", "status") == "failed") Refused(Company + " 没能回答：" + Reason(data));
                break;
            case "error":
                // An answer can be over by the time it is to be stopped.
                if (Regex.IsMatch(Text(data, "error", "code") + Text(data, "error", "message"), "cancel", RegexOptions.IgnoreCase)) break;
                Refused(Problem(data));
                break;
        }
    }

    static string Reason(Dictionary<string, object> data)
    {
        string message = Text(data, "response", "status_details", "error", "message");
        return message != "" ? message : "没有说明原因";
    }

    bool Goes(string about)
    {
        if (dropped || about != "" && answer != "" && about != answer) return false;
        if (!Speaking) Begin();
        return true;
    }

    void Flush()
    {
        if (growing == "") return;
        Heard(growing.Trim());
        doneItem = growingItem;
        growing = growingItem = "";
    }
}

// docs.grok.com/developers/model-capabilities/audio/speech-to-speech
public class GrokService : OpenAiLikeService
{
    public GrokService() { Company = "Grok"; Address = "wss://api.grok.com/v1/realtime?model=grok-voice-latest"; CancelsItself = true; }

    protected override object Session()
    {
        return new {
            instructions = Instructions, voice = Voice, turn_detection = new { type = "server_vad" },
            audio = new {
                input = new { format = new { type = "audio/pcm", rate = 16000 }, transcription = new { model = "grok-transcribe" } },
                output = new { format = new { type = "audio/pcm", rate = 24000 } } } };
    }

    // Speaks exactly this. No response.create after it.
    public override void Greet(string text) { Send(new { type = "conversation.item.create", item = new { type = "force_message", role = "assistant", content = new[] { new { type = "output_text", text = text } } } }); }
}

// help.aliyun.com/zh/model-studio/realtime, /client-events and /server-events
public class QwenService : OpenAiLikeService
{
    public QwenService() { Company = "阿里云"; }

    protected override object Session()
    {
        // It takes no text messages, so the greeting is part of the instructions.
        string first = Hello == null ? "" : "\n\n电话刚接通、对方还没有说话时，你先开口，原样说这一句：" + Hello;
        return new {
            modalities = new[] { "text", "audio" }, instructions = Instructions + first,
            audio = new { input = new { format = new { type = "pcm", sample_rate = 16000 } }, output = new { voice = Voice, format = new { type = "pcm", sample_rate = 24000 } } },
            input_audio_transcription = new { model = "qwen3-asr-flash-realtime" },
            turn_detection = new { type = "semantic_vad" } };
    }

    public override void Greet(string text) { Send(new { type = "response.create" }); }
}

// docs.bigmodel.cn/cn/guide/models/sound-and-video/glm-realtime
public class GlmService : OpenAiLikeService
{
    public GlmService() { Company = "智谱"; Address = "wss://open.bigmodel.cn/api/paas/v4/realtime"; CancelsItself = true; }

    protected override object Session()
    {
        var more = new Dictionary<string, object> { { "chat_mode", "audio" }, { "tts_source", "e2e" }, { "auto_search", false } };
        if (Hello != null) more["greeting_config"] = new { enable = true, content = Hello };
        return new {
            model = "glm-realtime-flash", modalities = new[] { "text", "audio" }, instructions = Instructions, voice = Voice,
            input_audio_format = "pcm16", output_audio_format = "pcm", // 16 and 24 kHz
            turn_detection = new { type = "server_vad", create_response = true, interrupt_response = true, prefix_padding_ms = 300, silence_duration_ms = 500, threshold = 0.5 },
            beta_fields = more };
    }

    public override void Greet(string text) { } // see greeting_config
}

// platform.stepfun.com/docs/zh/api-reference/realtime/chat
public class StepService : OpenAiLikeService
{
    short last;

    public StepService() { Company = "阶跃星辰"; Address = "wss://api.stepfun.com/v1/realtime?model=stepaudio-3-realtime"; }

    protected override object Session()
    {
        return new {
            modalities = new[] { "text", "audio" }, instructions = Instructions, voice = Voice, input_audio_format = "pcm16", output_audio_format = "pcm16",
            turn_detection = new { type = "server_vad", prefix_padding_ms = 500, silence_duration_ms = 300, energy_awakeness_threshold = 2500 } };
    }

    // The docs give no rate for the input. Their only example with one has 24 kHz, as pcm16 has in OpenAI's protocol.
    public override object Sound(byte[] pcm)
    {
        var more = new byte[pcm.Length / 4 * 6];
        int count = pcm.Length / 2;
        for (int i = 0; i < more.Length / 2; i++)
        {
            // Sample i lies at 2/3 i of the slower ones, counted from the last one of the packet before.
            int whole = i * 2 / 3, part = i * 2 % 3;
            int from = whole == 0 ? last : BitConverter.ToInt16(pcm, (whole - 1) * 2), to = BitConverter.ToInt16(pcm, whole * 2);
            var sample = (short)(from + (to - from) * part / 3);
            more[i * 2] = (byte)sample;
            more[i * 2 + 1] = (byte)(sample >> 8);
        }
        last = BitConverter.ToInt16(pcm, (count - 1) * 2);
        return base.Sound(more);
    }

    public override void Greet(string text)
    {
        Send(UserText(SayThis(text)));
        Send(new { type = "response.create" });
    }
}
