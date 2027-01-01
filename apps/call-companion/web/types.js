// The kinds of call, and under "voice" what is different in a call without pictures. The rest of the page only uses these fields. The keys are the uses in host/KeyRing.cs. The ids are the "speaker" in settings.json.
import { DoubaoCall } from "./doubao-call.js";
import { LiveCall } from "./live-call.js";

// Prices as published on 2026-12-27, read again on 2026-12-30: developers.openai.com (USD a minute), volcengine.com (CNY a minute, CNY a character).
const LIVE = { audio: 0.05, video: 0.07 };
const DOUBAO = { audio: 0.2, video: 0.4 };
const CHARACTER = 3 / 10000;

const sum = ({ audio, video }, price) => (audio * price.audio + video * price.video) / 60;
const minutes = (seconds, price) => sum(seconds, price).toFixed(3);
const talk = (price) => (sharing) => (sharing ? price.video : price.audio);

export const TYPES = {
  openai: {
    name: "GPT-Live + OpenAI 声音",
    who: "GPT-Live 听、看、回答，自己说话",
    receives: "声音和画面只发给 OpenAI",
    price: "约 $0.05/分钟，共享画面时 $0.07",
    voice: { who: "GPT-Live 听、回答，自己说话", receives: "声音只发给 OpenAI", price: "约 $0.05/分钟" },
    keys: ["openai"],
    company: "OpenAI",
    cost: (seconds) => `$${minutes(seconds, LIVE)}`,
    dollars: (seconds) => sum(seconds, LIVE),
    dollarsAMinute: talk(LIVE),
    Call: LiveCall,
  },
  volcano: {
    name: "GPT-Live + 火山引擎声音",
    who: "GPT-Live 听、看、回答，火山引擎读出来",
    receives: "声音和画面发给 OpenAI，回复的文字再发给火山引擎",
    price: "约 $0.05/分钟，共享画面时 $0.07，另加 ¥3/万字",
    voice: { who: "GPT-Live 听、回答，火山引擎读出来", receives: "声音发给 OpenAI，回复的文字再发给火山引擎", price: "约 $0.05/分钟，另加 ¥3/万字" },
    keys: ["openai", "speech"],
    company: "OpenAI",
    also: "回复的文字发给火山引擎",
    cost: (seconds, characters) => `$${minutes(seconds, LIVE)} + ¥${(characters * CHARACTER).toFixed(3)}`,
    dollars: (seconds) => sum(seconds, LIVE),
    dollarsAMinute: talk(LIVE),
    yuan: (seconds, characters) => characters * CHARACTER,
    Call: LiveCall,
  },
  doubao: {
    name: "豆包 Seed 实时视频",
    who: "豆包听、看、回答，自己说话",
    receives: "声音和画面只发给火山引擎",
    price: "约 ¥0.2/分钟，共享画面时 ¥0.4",
    voice: { name: "豆包 Seed 实时语音", who: "豆包听、回答，自己说话", receives: "声音只发给火山引擎", price: "约 ¥0.2/分钟" },
    keys: ["doubao"],
    company: "火山引擎",
    cost: (seconds) => `¥${minutes(seconds, DOUBAO)}`,
    yuan: (seconds) => sum(seconds, DOUBAO),
    yuanAMinute: talk(DOUBAO),
    early: "现在就可以说话：接通前最后 1.5 秒会留住，接通后发给火山引擎",
    Call: DoubaoCall,
  },
  // From here on: only for voice calls. Written from the docs, links in README.md. Nobody has called them with a real key yet.
  ...Object.fromEntries(Object.entries({
    gemini: {
      name: "Gemini 4 Live", ai: "Gemini", company: "Google", sign: "$", most: 0.023, console: "https://aistudio.google.com/apikey",
      limit: "单次通话有时限，到了 Google 会断开，可以马上再打。",
      voices: [["Kore", "Kore（女声）"], ["Aoede", "Aoede（女声）"], ["Leda", "Leda（女声）"], ["Zephyr", "Zephyr（女声）"], ["Sulafat", "Sulafat（女声）"], ["Puck", "Puck（男声）"], ["Charon", "Charon（男声）"], ["Orus", "Orus（男声）"], ["Achird", "Achird（男声）"]],
    },
    grok: {
      name: "Grok 语音", ai: "Grok", company: "Grok", sign: "$", most: 0.08, console: "https://console.grok.com/",
      limit: "单次最长 120 分钟，到了服务商会断开。",
      voices: [["eve", "Eve（有活力）"], ["ara", "Ara（温暖友好）"], ["luna", "Luna（温柔耐心）"], ["carina", "Carina（柔和体贴）"], ["celeste", "Celeste（安心）"], ["iris", "Iris（开朗）"], ["leo", "Leo（沉稳有力）"], ["rex", "Rex（自信清楚）"], ["sal", "Sal（平顺）"], ["sirius", "Sirius（机灵俏皮）"]],
    },
    qwen: {
      name: "千问 3.8 Omni 实时语音", ai: "千问", company: "阿里云", price: "按 Token 计费：每百万音频 Token 输入 ¥6，输出 ¥12（北京）", console: "https://bailian.console.aliyun.com/",
      limit: "",
      voices: [["Tina", "甜甜（温暖甜美）"], ["Serena", "苏瑶（温柔）"], ["Cici", "绵绵（活泼软糯）"], ["Maia", "四月（知性温柔）"], ["Momo", "茉兔（俏皮）"], ["Cindy", "林欣宜（台湾腔）"], ["longanlingxin", "龙安灵心（知心温暖）"], ["Raymond", "林川野（清亮男声）"], ["Evan", "江晨（大学生男声）"], ["Theo Calm", "予安（沉静男声）"], ["Zane", "泽恩（磁性男声）"]],
    },
    glm: {
      name: "智谱 GLM-Realtime Flash", ai: "GLM", company: "智谱", sign: "¥", most: 0.18, console: "https://open.bigmodel.cn/",
      limit: "",
      voices: [["tongtong", "童童（默认女声）"], ["female-tianmei", "甜美女声"], ["female-shaonv", "少女音"], ["lovely_girl", "可爱女声"], ["xiaochen", "小陈"], ["male-qn-daxuesheng", "大学生男声"], ["male-qn-jingying", "精英男声"]],
    },
    step: {
      name: "阶跃 StepAudio 3 实时语音", ai: "阶跃", company: "阶跃星辰", sign: "¥", most: 0.65, console: "https://platform.stepfun.com/",
      limit: "单次最长 30 分钟，到了服务商会断开。官方没有写明这个模型支持哪些音色，选的不行就换一个。",
      voices: [["qingchunshaonv", "青春少女"], ["linjiajiejie", "邻家姐姐"], ["elegantgentle-female", "高雅女声"], ["livelybreezy-female", "活力女声"], ["wenrounansheng", "温柔男声"]],
    },
  }).map(([id, { ai, company, sign, most, price, ...rest }]) => [id, {
    ...rest, company, voiceOnly: true, keys: [id], Call: DoubaoCall,
    who: `${ai}${/\w$/.test(ai) ? " " : ""}听、回答，自己说话`,
    receives: `声音只发给${/^\w/.test(company) ? ` ${company}` : company}`,
    price: price ?? `${id === "gemini" ? "最多约" : "约"} ${sign}${most}/分钟`,
    // Without a price a minute there is nothing to add up: the bill counts tokens.
    unpriced: most ? undefined : "按 Token 计费，看账单",
    cost: ({ audio }) => `${sign}${((audio * most) / 60).toFixed(3)}`,
    service: { ai, company, answersGreeting: true },
  }])),
};
