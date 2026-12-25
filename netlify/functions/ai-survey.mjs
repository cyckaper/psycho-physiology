// ai-survey.mjs — 問卷解析代理 /api/ai-survey
// POST {text, languages:["zh","en",...], defaultLang}
//   → {ok:true, title:{lang:...}, questions:[{id, text:{lang:...}}]}
// 把 PDF/Word 抽出的問卷原文交給 Claude（Haiku 級），抽出題項並翻成所選語言（草稿性質）。
// 需要環境變數 ANTHROPIC_API_KEY（Netlify → Site configuration → Environment variables）。
// 每次呼叫都花 AI 費用，只給登入的研究人員用。
// 約定：CORS *、Cache-Control no-store。
import { requireResearch } from "../lib/research-access.mjs";

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
};

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: HEADERS });

// 要換模型改這兩行就好。模型會退役：cyc-hub 的每日檢查會在排定退役前自動換成同級的新模型。
// THINKING 的寫法跟著模型走，每個模型接受的值不同（對照表在 cyc-hub 的 security/MODELS.md）。
const MODEL = "claude-haiku-5-5";
const THINKING = { type: "disabled" };   // 不先思考
const MAX_TOKENS = 6800;  // 舊模型時是 5000；新模型同樣的字多約三成 token
const MAX_TEXT = 12000;   // 原文截長，控制時間與費用
const MAX_Q = 60;

const ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

function sanitizeLoc(obj, langs) {
  const out = {};
  if (obj && typeof obj === "object") {
    langs.forEach((l) => {
      if (typeof obj[l] === "string" && obj[l].trim()) out[l] = obj[l].trim();
    });
  }
  return out;
}

// 從模型的回答裡取出 JSON：從每一個 { 開始試著讀出一個完整的物件，取最後一個讀得出來的。
// 模型偶爾會在 JSON 前後多寫幾個字，直接 JSON.parse 整段會失敗。
function readJson(text) {
  let last = null;
  for (let i = text.indexOf("{"); i >= 0; ) {
    let depth = 0, str = false, esc = false, end = -1;
    for (let k = i; k < text.length; k++) {
      const c = text[k];
      if (str) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') str = false; }
      else if (c === '"') str = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) { end = k; break; }
    }
    let next = i + 1;
    if (end > 0) { try { last = JSON.parse(text.slice(i, end + 1)); next = end + 1; } catch { /* 不是 JSON，往後找 */ } }
    i = text.indexOf("{", next);
  }
  return last && Array.isArray(last.questions) ? last : null;
}

export default async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: HEADERS });
  }
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const deny = requireResearch(req);
  if (deny) return json(deny.body, deny.status);

  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    return json({ error: "後端尚未設定 ANTHROPIC_API_KEY 環境變數" }, 500);
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid json" }, 400);
  }

  const text = String(body.text || "").slice(0, MAX_TEXT).trim();
  if (!text) return json({ error: "缺少問卷原文" }, 400);

  const langs =
    Array.isArray(body.languages) && body.languages.length
      ? body.languages.filter((l) => typeof l === "string").slice(0, 7)
      : ["zh"];
  const defaultLang = langs.includes(body.defaultLang) ? body.defaultLang : langs[0];

  const system = [
    "你是問卷量表解析器。輸入是從 PDF 或 Word 抽出的問卷原文。",
    "任務：抽出「題項」——受測者要逐題作答的敘述句或問句。",
    "忽略：填答說明、計分方式、量尺刻度行、版權宣告、文獻引用、標號雜訊。",
    "不要編造原文沒有的題目；題項順序照原文。",
    "每題給一個語意化英數 id：小寫開頭、可含數字與底線（如 mood、fascination_1）。",
    "text 需涵蓋語言代碼：" + langs.join("、") + "。原文語言照抄原句，其餘語言翻譯（草稿即可）。",
    "只輸出 JSON，無任何其他文字、無 markdown 圍欄，格式：",
    '{"title":{"' + defaultLang + '":"問卷標題"},"questions":[{"id":"mood","text":{"zh":"...","en":"..."}}]}',
    "title 若原文沒有明確標題可省略。題數上限 " + MAX_Q + "。",
  ].join("\n");

  let resp;
  try {
    resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        thinking: THINKING,
        system,
        messages: [{ role: "user", content: "問卷原文如下：\n\n" + text }],
      }),
    });
  } catch (e) {
    return json({ error: "無法連線 AI 服務：" + e.message }, 502);
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    return json({ error: "AI 服務回應 " + resp.status + "：" + errText.slice(0, 300) }, 502);
  }

  let data;
  try {
    data = await resp.json();
  } catch {
    return json({ error: "AI 回應非 JSON" }, 502);
  }

  const raw = (Array.isArray(data.content) ? data.content : [])
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("");

  const parsed = readJson(raw);
  if (!parsed) return json({ error: "AI 輸出無法解析，請縮短或整理原文後重試" }, 502);

  const seen = new Set();
  const questions = (Array.isArray(parsed.questions) ? parsed.questions : [])
    .slice(0, MAX_Q)
    .map((q) => {
      let id = typeof q.id === "string" ? q.id.trim() : "";
      if (!ID_RE.test(id) || seen.has(id)) id = "";   // 不合規或重複 → 留空給後端自動編號
      if (id) seen.add(id);
      return { id, text: sanitizeLoc(q.text, langs) };
    })
    .filter((q) => Object.keys(q.text).length > 0);

  if (!questions.length) {
    return json({ error: "原文中沒有解析出題項，請確認內容或手動貼入題目文字" }, 422);
  }

  return json({
    ok: true,
    title: sanitizeLoc(parsed.title, langs),
    questions,
  });
};

export const config = { path: "/api/ai-survey" };
