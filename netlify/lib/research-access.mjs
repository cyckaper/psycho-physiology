// research-access.mjs — 研究人員專用端點的把關（各端點共用，2026-12-25 起）
// ------------------------------------------------------------------
// 讀人的端點分兩類。新增端點時先想清楚屬於哪一類，拿不準就歸第一類（預設拒絕）：
//
//   研究人員專用 → 開頭一律先呼叫 requireResearch(req)
//     GET  /api/data · /api/live · /api/daily-log · /api/command（列出全部）
//     POST /api/projects · /api/zones · /api/survey · /api/command · /api/ai-survey，DELETE /api/projects
//     /api/drive-sync 的 probe／redo 與詳細結果
//
//   手機 App 需要 → 不能要求登入（App 沒有登入功能，也沒有地方安全保存密鑰）
//     GET  /api/projects                               專案清單；**回應形狀不可改**，App 不看 HTTP 狀態，
//                                                      收到別種 JSON 會把手機上的專案清單清空
//     GET  /api/survey · /api/zones · /api/command，都要帶 ?project=
//     POST /api/live · /api/data                       即時回報與上傳
//
// 登入：在網頁按「用 Google 帳號登入」，後端核對 Google 簽發的身分憑證（ID token），
// 信箱在名單內才發 30 天的登入 cookie。沒有通行碼，也沒有要記、要定期換的密鑰。
// 名單＝負責人的 Gmail，加上環境變數 RESEARCH_EMAILS（逗號分隔，選用；改完要重新部署）。
import { createHmac, createPublicKey, timingSafeEqual, verify as verifySignature } from "node:crypto";

// 與 console.html 的「存到 Google Drive」同一個 OAuth 用戶端；用戶端 ID 不是秘密
export const GOOGLE_CLIENT_ID = "309456202456-3krmslurdcrmma84a1te4nqqvjmnb9jh.apps.googleusercontent.com";

const OWNER = "cyckaper@gmail.com";
// __Host- 前綴：瀏覽器只接受本站、HTTPS、不帶 Domain 的寫入，其他 *.healsdesign.org 站台蓋不掉
const COOKIE = "__Host-heals_research";
const SESSION_DAYS = 30;

const env = (k) => String((typeof process !== "undefined" && process.env && process.env[k]) || "").trim();

export function allowedEmails() {
  return new Set([OWNER, ...env("RESEARCH_EMAILS").split(/[\s,;]+/)]
    .map((s) => s.toLowerCase()).filter((s) => s.includes("@")));
}

/* ---- 登入 cookie ---- */

// 簽章金鑰由站上既有的伺服器端密鑰推導（HMAC 是單向的，推不回原值），不必另外設定環境變數。
// 那把密鑰換掉時，所有登入自動失效，重新按一次 Google 登入即可。
function signingKey() {
  const base = env("GDRIVE_OAUTH_REFRESH_TOKEN") || env("GDRIVE_OAUTH_CLIENT_SECRET")
    || env("GDRIVE_SA_KEY") || env("ANTHROPIC_API_KEY");
  return base.length >= 16 ? createHmac("sha256", base).update("heals-research-session-v1").digest() : null;
}
export const loginReady = () => signingKey() !== null;

export function makeSession(email, now = Date.now()) {
  const key = signingKey();
  if (!key) return null;
  const body = Buffer.from(JSON.stringify({ e: email, x: now + SESSION_DAYS * 864e5 })).toString("base64url");
  return body + "." + createHmac("sha256", key).update(body).digest("base64url");
}
export const sessionCookie = (value) =>
  COOKIE + "=" + value + "; Path=/; Max-Age=" + SESSION_DAYS * 86400 + "; HttpOnly; Secure; SameSite=Strict";
export const clearedCookie = () => COOKIE + "=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict";

function cookieValue(req) {
  for (const part of String(req.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return "";
}

/** 這個請求是哪位研究人員送的；沒登入、過期、被竄改，或信箱已移出名單，都回 null */
export function sessionEmail(req, now = Date.now()) {
  const key = signingKey();
  if (!key) return null;
  const m = /^([A-Za-z0-9_-]{1,600})\.([A-Za-z0-9_-]{43})$/.exec(cookieValue(req));
  if (!m) return null;
  const want = createHmac("sha256", key).update(m[1]).digest();
  const got = Buffer.from(m[2], "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let p;
  try { p = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")); } catch (_) { return null; }
  if (!p || typeof p.e !== "string" || !(Number(p.x) > now)) return null;
  return allowedEmails().has(p.e) ? p.e : null;
}

/** 會改資料的請求必須來自本站網頁：別的網頁不能借用已登入的瀏覽器 */
export function fromOtherSite(req) {
  if (req.method === "GET" || req.method === "HEAD") return false;
  const origin = req.headers.get("origin");
  if (!origin) return false;                       // 不是瀏覽器跨頁送出的；沒有登入 cookie 一樣過不了
  let host;
  try { host = new URL(origin).host; } catch (_) { return true; }
  return host !== new URL(req.url).host && host !== req.headers.get("host");
}

/** 通過回 null；否則回要直接送出的 { status, body } */
export function requireResearch(req) {
  if (fromOtherSite(req)) {
    return { status: 403, body: { error: "不接受其他網站送來的修改", code: "research_origin" } };
  }
  if (sessionEmail(req)) return null;
  return { status: 401, body: {
    error: "這項功能只開放給研究人員，請先在網頁上登入。Research staff only — please sign in on the website.",
    code: "research_login",
  } };
}

/* ---- Google 身分憑證 ---- */

let certs = { until: 0, keys: [] };
async function googleKeys(fresh) {
  if (!fresh && certs.until > Date.now()) return certs.keys;
  const r = await fetch("https://www.googleapis.com/oauth2/v3/certs");
  if (!r.ok) throw new Error("拿不到 Google 的公開金鑰（HTTP " + r.status + "）");
  const d = await r.json();
  const age = Number((/max-age=(\d+)/.exec(r.headers.get("cache-control") || "") || [])[1]) || 3600;
  certs = { until: Date.now() + Math.min(age, 86400) * 1000, keys: Array.isArray(d.keys) ? d.keys : [] };
  return certs.keys;
}

/** 核對 Google 簽發的 ID token，通過回小寫信箱；任何一項不符就丟錯 */
export async function verifyGoogleCredential(credential, { now = Date.now(), keys = googleKeys } = {}) {
  const jwt = String(credential || "");
  const parts = jwt.split(".");
  if (jwt.length > 4096 || parts.length !== 3) throw new Error("登入憑證格式不對");
  const decode = (s) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
  let head, claims;
  try { head = decode(parts[0]); claims = decode(parts[1]); } catch (_) { throw new Error("登入憑證格式不對"); }

  // 只認 RS256：憑證自己寫的 alg 不能信，否則可以改成 none 或 HS256 繞過簽章
  if (!head || head.alg !== "RS256" || typeof head.kid !== "string") throw new Error("登入憑證的簽章方式不對");
  const pick = (list) => (Array.isArray(list) ? list : []).find((k) => k && k.kid === head.kid && k.kty === "RSA");
  const jwk = pick(await keys(false)) || pick(await keys(true));   // Google 換金鑰時，快取裡的舊清單會找不到
  if (!jwk) throw new Error("登入憑證的簽章金鑰不是 Google 的");
  const signed = verifySignature("RSA-SHA256", Buffer.from(parts[0] + "." + parts[1]),
    createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(parts[2], "base64url"));
  if (!signed) throw new Error("登入憑證的簽章不對");

  const sec = now / 1000;
  if (claims.aud !== GOOGLE_CLIENT_ID) throw new Error("登入憑證不是發給這個網站的");
  if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") throw new Error("登入憑證不是 Google 發的");
  if (!(Number(claims.exp) > sec) || Number(claims.iat) > sec + 300) throw new Error("登入憑證已過期，請再按一次登入");

  // 只收 Google 能保證「現在還是本人」的信箱：Gmail，或信箱網域就是 Google Workspace 網域（hd）的帳號
  const email = String(claims.email || "").trim().toLowerCase();
  const hd = String(claims.hd || "").trim().toLowerCase();
  const owned = email.endsWith("@gmail.com") || (hd !== "" && email.endsWith("@" + hd));
  if (claims.email_verified !== true || !owned) throw new Error("這個 Google 帳號的信箱無法確認是本人");
  return email;
}
