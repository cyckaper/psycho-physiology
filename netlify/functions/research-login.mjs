// research-login.mjs — 研究人員登入 /api/research-login
// GET              → { signedIn, email, ready }（網頁用來判斷要不要顯示登入鈕）
// POST {credential} → 核對 Google 身分憑證，信箱在名單內就發 30 天的登入 cookie
// DELETE           → 登出
// 名單與核對規則在 netlify/lib/research-access.mjs。這裡不記錄任何人的信箱或憑證。
import {
  allowedEmails, clearedCookie, fromOtherSite, loginReady, makeSession, sessionCookie, sessionEmail,
  verifyGoogleCredential,
} from "../lib/research-access.mjs";

const HEADERS = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };
const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { ...HEADERS, ...extra } });

export default async (req) => {
  if (req.method === "GET") {
    const email = sessionEmail(req);
    return json({ signedIn: !!email, email, ready: loginReady() });
  }
  if (req.method !== "POST" && req.method !== "DELETE") return json({ error: "method not allowed" }, 405);
  if (fromOtherSite(req)) return json({ error: "不接受其他網站送來的登入", code: "research_origin" }, 403);
  if (req.method === "DELETE") return json({ ok: true }, 200, { "Set-Cookie": clearedCookie() });

  if (!loginReady()) return json({ error: "登入功能尚未設定", code: "research_not_ready" }, 503);
  let body;
  try { body = await req.json(); } catch (_) { return json({ error: "invalid json" }, 400); }

  let email;
  try { email = await verifyGoogleCredential(body && body.credential); }
  catch (e) { return json({ error: String(e.message || e), code: "research_bad_credential" }, 401); }
  if (!allowedEmails().has(email)) {
    return json({ error: email + " 不在研究人員名單裡", code: "research_not_listed" }, 403);
  }
  return json({ ok: true, email }, 200, { "Set-Cookie": sessionCookie(makeSession(email)) });
};

export const config = {
  path: "/api/research-login",
  rateLimit: { action: "rate_limit", windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
