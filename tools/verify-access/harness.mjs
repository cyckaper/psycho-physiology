// 把 netlify/functions 的端點搬到本機跑：@netlify/blobs 換成記憶體版，Google 的公開金鑰與雲端硬碟換成假的。
// 不連外、不花錢、不碰線上資料；run.mjs 與 browser.mjs 共用。
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createSign, generateKeyPairSync } from "node:crypto";

export const REPO = fileURLToPath(new URL("../../", import.meta.url));

/* ---- 記憶體版 Netlify Blobs（只實作本站用到的四個方法） ---- */
const STUB = `
const root = globalThis.__blobs ||= new Map();
export function getStore(o) {
  const name = typeof o === "string" ? o : o.name;
  if (!root.has(name)) root.set(name, new Map());
  const m = root.get(name);
  return {
    async get(k, opt) { if (!m.has(k)) return null; const v = m.get(k); return opt && opt.type === "json" ? JSON.parse(v) : v; },
    async setJSON(k, v) { m.set(k, JSON.stringify(v)); },
    async delete(k) { m.delete(k); },
    async list(q = {}) { return { blobs: [...m.keys()].filter((k) => k.startsWith(q.prefix || "")).map((key) => ({ key })) }; },
  };
}`;
const HOOK = `export async function resolve(s, c, n) {
  if (s === "@netlify/blobs") return { url: ${JSON.stringify("data:text/javascript," + encodeURIComponent(STUB))}, shortCircuit: true };
  return n(s, c);
}`;
register("data:text/javascript," + encodeURIComponent(HOOK));

export const blobs = () => (globalThis.__blobs ||= new Map());
export const store = (name) => { if (!blobs().has(name)) blobs().set(name, new Map()); return blobs().get(name); };
export const put = (name, key, value) => store(name).set(key, JSON.stringify(value));
export const read = (name, key) => { const v = store(name).get(key); return v == null ? null : JSON.parse(v); };

/** 載入某個資料夾底下 netlify/functions 的全部端點；回傳 path → handler（排程放在 crons） */
export async function loadSite(root = REPO) {
  const dir = path.join(root, "netlify/functions");
  const routes = {}, crons = {}, configs = {};
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".mjs"))) {
    const m = await import(pathToFileURL(path.join(dir, f)).href);
    if (m.config && m.config.path) { routes[m.config.path] = m.default; configs[m.config.path] = m.config; }
    else if (m.config && m.config.schedule) crons[f.replace(".mjs", "")] = m.default;
  }
  return { routes, crons, configs };
}

export const SITE = "https://site.test";
export async function call(site, method, url, { headers = {}, body, cookie } = {}) {
  const u = new URL(url, SITE);
  const h = new Headers(headers);
  if (cookie) h.set("cookie", cookie);
  if (body != null && !h.has("content-type")) h.set("content-type", "application/json");
  const payload = body == null ? undefined : typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body);
  const handler = site.routes[u.pathname];
  if (!handler) return new Response("not found", { status: 404 });
  return handler(new Request(u, { method, headers: h, body: payload }));
}

/* ---- 假的 Google：自己產生一把金鑰當「Google 的公開金鑰」，雲端硬碟只記下被呼叫了什麼 ---- */
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const KID = "test-kid";
const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
export function idToken(claims, { alg = "RS256", kid = KID, key = pair.privateKey, tamper } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg, kid, typ: "JWT" });
  let body = b64({ iss: "https://accounts.google.com", iat: now, exp: now + 3600, email_verified: true, ...claims });
  const sig = alg === "none" ? "" : createSign("RSA-SHA256").update(head + "." + body).sign(key).toString("base64url");
  if (tamper) body = b64({ iss: "https://accounts.google.com", iat: now, exp: now + 3600, email_verified: true, ...claims, ...tamper });
  return head + "." + body + "." + sig;
}
export const strangerKey = other.privateKey;

export const drive = { calls: [] };
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input && input.url ? input.url : input);
  const reply = (o, status = 200, headers = {}) =>
    new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...headers } });
  if (url === "https://www.googleapis.com/oauth2/v3/certs") {
    return reply({ keys: [{ ...pair.publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" }] },
      200, { "cache-control": "public, max-age=3600" });
  }
  if (url === "https://oauth2.googleapis.com/token") return reply({ access_token: "test-access-token" });
  if (url.startsWith("https://www.googleapis.com/")) {
    drive.calls.push((init.method || "GET") + " " + url.split("?")[0]);
    if (drive.fail) return reply({ error: "boom " + drive.fail }, 500);
    if (/\/files\/root-folder/.test(url)) return reply({ id: "root-folder", name: "HEALS" });
    if ((init.method || "GET") === "GET") return reply({ files: [{ id: "f1", name: "私人檔案.pdf" }] });
    return reply({ id: "new-" + drive.calls.length });
  }
  if (globalThis.__localSite && url.startsWith(SITE)) {      // 排程以 process.env.URL 打回自己的站
    return call(globalThis.__localSite, init.method || "GET", url, { headers: init.headers, body: init.body });
  }
  if (globalThis.__allowNet) return realFetch(input, init);
  throw new Error("測試不連外：" + url);
};

/* ---- 合成資料：一個專案、一位受測者、一場走測 ---- */
export const SECRET_EMAIL = "participant-secret@example.com";
export function seed() {
  blobs().clear();
  drive.calls.length = 0; drive.fail = null;
  const now = Date.now();
  put("heals-projects", "registry", { projects: [
    { id: "aa", name: "測試專案", note: "備註", status: "active", trigger: { mode: "zone" }, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-02-01T00:00:00Z" },
    { id: "old", name: "舊專案", note: "", status: "archived", trigger: { mode: "timed", intervalMinutes: 15 }, updatedAt: "2025-02-01T00:00:00Z" },
  ] });
  const rec = {
    project: "aa", code: "#1", session: "S1", uploadedAt: now - 3600e3, final: true,
    counts: { physiology: 1, location: 1, environment: 0, ema: 1, activity: 0, altitude: 0 },
    physiology: [{ metricType: "heart_rate", value: 71, unit: "bpm", time: now - 3700e3 }],
    location: [{ time: now - 3700e3, lat: 25.0173, lng: 121.5397, accuracyM: 5 }],
    environment: [], ema: [{ zoneId: "z1", answers: { mood: 4 } }], activity: [], altitude: [],
    intake: { email: SECRET_EMAIL },
  };
  put("heals-data", "aa/1/S1", rec);
  put("heals-data-index", "manifest", { keys: { "aa/1/S1": { t: rec.uploadedAt, final: true } } });
  put("heals-live", "aa", { devices: { 1: { code: "#1", session: "S1", lat: 25.0173, lng: 121.5397, hr: 88, hrAt: now, wo: true, t: now } } });
  put("heals-surveys", "aa", { project: "aa", updatedAt: 1, languages: ["zh"], defaultLang: "zh", counts: { intake: 0, ema: 1 },
    intake: { title: {}, questions: [] }, ema: { title: {}, questions: [{ id: "mood", type: "scale", text: { zh: "心情" }, required: true, min: 1, max: 5, low: {}, high: {} }] } });
  put("heals-zones", "aa", { project: "aa", updatedAt: 1, count: 1, geojson: { type: "FeatureCollection", features: [
    { type: "Feature", geometry: { type: "Polygon", coordinates: [[[121.5, 25], [121.6, 25], [121.6, 25.1], [121.5, 25]]] }, properties: { zoneId: "z1", name: "A", survey: "", repeatMinutes: 0 } }] } });
  put("heals-commands", "aa", { project: "aa", status: "stopped", session: "s1", startedAt: 1, stoppedAt: 2, updatedAt: 2 });
}

export function setEnv(extra = {}) {
  for (const k of ["RESEARCH_EMAILS", "GDRIVE_FOLDER_ID", "GDRIVE_OAUTH_CLIENT_ID", "GDRIVE_OAUTH_CLIENT_SECRET",
    "GDRIVE_OAUTH_REFRESH_TOKEN", "GDRIVE_SA_KEY", "ANTHROPIC_API_KEY", "URL"]) delete process.env[k];
  Object.assign(process.env, {
    GDRIVE_FOLDER_ID: "root-folder", GDRIVE_OAUTH_CLIENT_ID: "test-client", GDRIVE_OAUTH_CLIENT_SECRET: "test-secret-0123456789",
    GDRIVE_OAUTH_REFRESH_TOKEN: "test-refresh-token-0123456789", ANTHROPIC_API_KEY: "test-key-0123456789", URL: SITE, ...extra,
  });
  for (const k of Object.keys(extra)) if (extra[k] == null) delete process.env[k];
}
