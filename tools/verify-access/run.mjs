// 端點把關的檢查：沒登入讀不到受測者資料、手機 App 用的端點照舊、登入與排程照常。
//   node tools/verify-access/run.mjs                      驗工作目錄
//   node tools/verify-access/run.mjs --base origin/main   另外把 App 會打的請求拿去和那個版本逐一比對，回應要一模一樣
// 不需要安裝任何套件，不連外。任何一項未通過時結束碼為 1。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { deflateRawSync } from "node:zlib";
import { REPO, SITE, SECRET_EMAIL, call, drive, idToken, loadSite, put, read, seed, setEnv, store, strangerKey } from "./harness.mjs";

let fail = 0, n = 0;
const ok = (cond, msg) => { n++; if (!cond) { fail++; console.log("  ✗ " + msg); } };
const section = (t) => console.log("\n" + t);

setEnv();
const site = await loadSite();
globalThis.__localSite = site;
const access = await import("../../netlify/lib/research-access.mjs");
const AUD = access.GOOGLE_CLIENT_ID;
const cookieFor = (email, now) => "__Host-heals_research=" + access.makeSession(email, now);
const OWNER = "cyckaper@gmail.com";
const tpe = (ms) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const snapshot = () => JSON.stringify([...globalThis.__blobs].filter(([, v]) => v.size).map(([k, v]) => [k, [...v]]));
const LEAKS = [SECRET_EMAIL, "25.0173", "121.5397", "S1", "私人檔案"];

/* 研究人員專用：方法、網址、內容 */
const RESEARCH = [
  ["GET", "/api/data?project=aa"], ["GET", "/api/live?all=1"], ["GET", "/api/live?project=aa"], ["GET", "/api/live"],
  ["GET", "/api/live?project=aa&code=%231"], ["GET", "/api/command"],
  ["GET", "/api/daily-log"], ["GET", "/api/daily-log?date=today"], ["GET", "/api/daily-log?date=2026-01-01"],
  ["POST", "/api/daily-log?date=2026-01-01"],
  ["GET", "/api/drive-sync?probe=1"], ["POST", "/api/drive-sync?probe=1"], ["GET", "/api/drive-sync?redo=aa/1/S1"],
  ["POST", "/api/projects", { id: "evil", name: "x" }], ["DELETE", "/api/projects?id=aa"],
  ["POST", "/api/zones", { project: "aa", geojson: { type: "FeatureCollection", features: [] } }],
  ["POST", "/api/survey", { project: "aa", intake: {}, ema: {} }],
  ["POST", "/api/command", { project: "aa", action: "start" }],
  ["POST", "/api/ai-survey", { text: "1. 我覺得放鬆", languages: ["zh"] }],
];

section("一、沒登入時，研究人員專用的端點一律拒絕，而且資料與設定都沒被動到");
for (const bad of [undefined, "__Host-heals_research=", "__Host-heals_research=abc.def", "other=1"]) {
  for (const [m, u, body] of RESEARCH) {
    seed(); store("heals-drive-log").set("aa/1/S1", JSON.stringify({ syncedAt: 1 }));
    const before = snapshot();
    const r = await call(site, m, u, { body, cookie: bad });
    const text = await r.text();
    ok(r.status === 401 && JSON.parse(text).code === "research_login", `${m} ${u} 應為 401，得到 ${r.status}`);
    ok(!LEAKS.some((x) => text.includes(x)), `${m} ${u} 的拒絕回應帶出了資料`);
    ok(snapshot() === before, `${m} ${u} 被拒絕卻動到資料`);
    ok(!drive.calls.length, `${m} ${u} 被拒絕卻連到雲端硬碟`);
    ok(r.headers.get("cache-control") === "no-store", `${m} ${u} 少了 no-store`);
  }
}

section("二、手機 App 用的端點不用登入");
seed();
{
  const p = await (await call(site, "GET", "/api/projects")).json();
  ok(Array.isArray(p.projects) && p.projects.length === 2 && p.projects[0].id === "aa" && p.projects[0].trigger.mode === "zone", "專案清單形狀不對");
  ok((await (await call(site, "GET", "/api/survey?project=aa")).json()).ema.questions[0].id === "mood", "問卷取不到");
  ok((await (await call(site, "GET", "/api/zones?project=aa")).json()).geojson.features.length === 1, "反應區取不到");
  ok((await (await call(site, "GET", "/api/command?project=aa")).json()).status === "stopped", "走測狀態取不到");
  ok((await (await call(site, "POST", "/api/live", { body: { project: "aa", code: "#2", lat: 25, lng: 121, hr: 70, wo: true } })).json()).ok, "即時回報失敗");
  ok(read("heals-live", "aa").devices["2"].hr === 70, "即時回報沒存到");
  const raw = { project: "aa", code: "#2", session: "L20260901-090000", final: true, physiology: [{ time: 1, value: 60 }], location: [], environment: [], ema: [] };
  const z = await call(site, "POST", "/api/data", { body: deflateRawSync(Buffer.from(JSON.stringify(raw))),
    headers: { "content-type": "application/octet-stream", "x-body-encoding": "deflate-raw" } });
  ok(z.status === 200 && (await z.json()).counts.physiology === 1, "壓縮上傳失敗");
  ok(read("heals-data", "aa/2/L20260901-090000").code === "#2" && read("heals-data-index", "manifest").keys["aa/2/L20260901-090000"].sum, "上傳沒存好或沒登記");
}

section("三、Google 登入：只有名單內、Google 簽發、給本站、沒過期的憑證進得去");
const login = (credential, headers) => call(site, "POST", "/api/research-login", { body: { credential }, headers });
{
  const r = await login(idToken({ aud: AUD, email: "Cyckaper@gmail.com" }));
  const c = r.headers.get("set-cookie") || "";
  ok(r.status === 200, "負責人登入應成功，得到 " + r.status);
  for (const flag of ["__Host-heals_research=", "HttpOnly", "Secure", "SameSite=Strict", "Path=/", "Max-Age=2592000"]) ok(c.includes(flag), "登入 cookie 少了 " + flag);
  ok(!/Domain=/i.test(c), "登入 cookie 不可帶 Domain");
  const me = await (await call(site, "GET", "/api/research-login", { cookie: c.split(";")[0] })).json();
  ok(me.signedIn && me.email === OWNER, "登入後查不到身分");
  const out = await call(site, "DELETE", "/api/research-login", { cookie: c.split(";")[0] });
  ok(/Max-Age=0/.test(out.headers.get("set-cookie") || ""), "登出沒有清掉 cookie");
}
const past = Math.floor(Date.now() / 1000) - 7200;
for (const [why, tok, code] of [
  ["不在名單", idToken({ aud: AUD, email: "someone@gmail.com" }), 403],
  ["發給別的網站", idToken({ aud: "other.apps.googleusercontent.com", email: OWNER }), 401],
  ["不是 Google 發的", idToken({ aud: AUD, email: OWNER, iss: "https://evil.example" }), 401],
  ["過期", idToken({ aud: AUD, email: OWNER, iat: past, exp: past + 3600 }), 401],
  ["信箱未驗證", idToken({ aud: AUD, email: OWNER, email_verified: false }), 401],
  ["改過內容", idToken({ aud: AUD, email: "someone@gmail.com" }, { tamper: { email: OWNER } }), 401],
  ["別人的金鑰", idToken({ aud: AUD, email: OWNER }, { key: strangerKey }), 401],
  ["不認得的金鑰代號", idToken({ aud: AUD, email: OWNER }, { kid: "nope" }), 401],
  ["alg none", idToken({ aud: AUD, email: OWNER }, { alg: "none" }), 401],
  ["alg HS256", idToken({ aud: AUD, email: OWNER }, { alg: "HS256" }), 401],
  ["空的", "", 401], ["亂碼", "a.b.c", 401],
]) {
  const r = await login(tok);
  ok(r.status === code && !r.headers.get("set-cookie"), `憑證「${why}」應為 ${code}，得到 ${r.status}`);
}
ok((await login(idToken({ aud: AUD, email: OWNER }), { origin: "https://evil.example" })).status === 403, "別的網站送來的登入應拒絕");

section("四、名單用 RESEARCH_EMAILS 增減，移出後立刻失效；學校帳號要有 hd 才收");
setEnv({ RESEARCH_EMAILS: "Helper@gmail.com, staff@ntu.edu.tw" });
ok((await login(idToken({ aud: AUD, email: "helper@gmail.com" }))).status === 200, "名單內的助理應可登入");
ok((await login(idToken({ aud: AUD, email: "staff@ntu.edu.tw" }))).status === 401, "沒有 hd 的學校信箱不可收");
ok((await login(idToken({ aud: AUD, email: "staff@ntu.edu.tw", hd: "ntu.edu.tw" }))).status === 200, "有 hd 的學校信箱應可登入");
const helper = cookieFor("helper@gmail.com");
ok((await call(site, "GET", "/api/data?project=aa", { cookie: helper })).status === 200, "助理登入後應可讀");
setEnv();
ok((await call(site, "GET", "/api/data?project=aa", { cookie: helper })).status === 401, "移出名單後應立刻失效");

section("五、登入後研究功能照常");
seed();
const mine = cookieFor(OWNER);
{
  const arr = await (await call(site, "GET", "/api/data?project=aa", { cookie: mine })).json();
  ok(arr.length === 1 && arr[0].intake.email === SECRET_EMAIL && arr[0].location.length === 1, "登入後讀不到完整場次");
  ok((await (await call(site, "GET", "/api/live?all=1", { cookie: mine })).json()).projects[0].devices[0].hr === 88, "即時監看讀不到");
  ok((await (await call(site, "GET", "/api/command", { cookie: mine })).json()).length === 1, "走測狀態清單讀不到");
  ok((await (await call(site, "GET", "/api/daily-log?date=" + tpe(Date.now() - 3700e3), { cookie: mine })).json()).totals.sessions === 1, "每日紀錄讀不到");
  const same = { origin: SITE };
  ok((await call(site, "POST", "/api/projects", { cookie: mine, headers: same, body: { id: "bb", name: "新專案" } })).status === 200, "建立專案失敗");
  ok((await call(site, "DELETE", "/api/projects?id=bb", { cookie: mine, headers: same })).status === 200, "移除專案失敗");
  ok((await call(site, "POST", "/api/zones", { cookie: mine, headers: same, body: { project: "aa", geojson: { type: "FeatureCollection", features: [] } } })).status === 200, "儲存反應區失敗");
  ok((await call(site, "POST", "/api/survey", { cookie: mine, headers: same, body: { project: "aa", intake: {}, ema: {} } })).status === 200, "儲存問卷失敗");
  ok((await call(site, "POST", "/api/projects", { cookie: mine, headers: { origin: "https://evil.example" }, body: { id: "cc" } })).status === 403, "別的網站借用登入送出修改應拒絕");
  ok((await call(site, "POST", "/api/projects", { cookie: mine, headers: { origin: "https://map.healsdesign.org" }, body: { id: "cc" } })).status === 403, "同網域的其他站送出修改也應拒絕");
  ok((await call(site, "POST", "/api/projects", { cookie: mine, headers: { origin: "null" }, body: { id: "cc" } })).status === 403, "Origin 為 null 應拒絕");
  ok(!read("heals-projects", "registry").projects.some((p) => p.id === "cc"), "被拒絕的修改不可寫入");
}

section("六、登入 cookie 竄改、過期、換了密鑰都失效");
{
  const v = mine.split("=").slice(1).join("="), [b, s] = v.split(".");
  const forged = Buffer.from(JSON.stringify({ e: OWNER, x: Date.now() + 1e12 })).toString("base64url");
  for (const [why, c] of [["改內容", forged + "." + s], ["改簽章", b + "." + (s[0] === "A" ? "B" : "A") + s.slice(1)], ["去掉簽章", b], ["空簽章", b + "."]]) {
    ok((await call(site, "GET", "/api/data?project=aa", { cookie: "__Host-heals_research=" + c })).status === 401, "cookie " + why + " 應拒絕");
  }
  ok((await call(site, "GET", "/api/data?project=aa", { cookie: cookieFor(OWNER, Date.now() - 31 * 864e5) })).status === 401, "31 天前的登入應失效");
  ok((await call(site, "GET", "/api/data?project=aa", { cookie: cookieFor(OWNER, Date.now() - 29 * 864e5) })).status === 200, "29 天前的登入應還有效");
  setEnv({ GDRIVE_OAUTH_REFRESH_TOKEN: "another-refresh-token-987654321" });
  ok((await call(site, "GET", "/api/data?project=aa", { cookie: mine })).status === 401, "換了密鑰後舊登入應失效");
  setEnv({ GDRIVE_OAUTH_REFRESH_TOKEN: null, GDRIVE_OAUTH_CLIENT_SECRET: null, GDRIVE_OAUTH_CLIENT_ID: null, ANTHROPIC_API_KEY: null });
  ok((await call(site, "GET", "/api/data?project=aa", { cookie: mine })).status === 401, "沒有任何密鑰時應維持拒絕");
  ok((await login(idToken({ aud: AUD, email: OWNER }))).status === 503, "沒有密鑰時登入應回 503");
  setEnv();
}

section("七、排程沒有登入身分，照樣封存與彙整，但只回成敗");
seed();
{
  const r = await site.crons["drive-sync-cron"]();
  ok(r.status === 200 && read("heals-drive-log", "aa/1/S1"), "排程封存沒有完成");
  ok(drive.calls.some((c) => c.startsWith("POST https://www.googleapis.com/upload")), "排程沒有上傳到雲端硬碟");
  const again = await call(site, "POST", "/api/drive-sync");
  ok(await again.text() === '{"ok":true}', "沒登入的封存回應只能有成敗");
  seed(); drive.fail = "具體原因";
  const log = []; const keep = console.log; console.log = (...a) => log.push(a.join(" "));
  const bad = await call(site, "POST", "/api/drive-sync"); console.log = keep;
  const text = await bad.text();
  ok(bad.status === 502 && text === '{"ok":false}', "封存失敗時沒登入只能看到失敗，得到 " + text);
  ok(log.join("").includes("具體原因"), "封存失敗的原因要寫進函式紀錄");
  drive.fail = null; seed();
  const full = await (await call(site, "POST", "/api/drive-sync", { cookie: mine })).json();
  ok(full.synced && full.synced[0] === "aa/1/S1", "登入後應看得到封存細節");
  ok((await (await call(site, "GET", "/api/drive-sync?probe=1", { cookie: mine })).json()).probe, "登入後診斷應可用");
  seed();
  await site.crons["daily-log-cron"]();
  ok(read("heals-daily-log", tpe(Date.now() - 864e5)) && read("heals-daily-log", tpe(Date.now() - 2 * 864e5)), "每日彙整沒有做昨天與前天");
  const y = await call(site, "POST", "/api/daily-log?date=" + tpe(Date.now() - 864e5));
  ok(Object.keys(await y.json()).sort().join() === "date,ok", "沒登入的彙整回應只能有成敗與日期");
}

section("八、限流規則：Netlify 每個專案最多 5 條，視窗最長 180 秒");
{
  const rules = Object.values(site.configs).filter((c) => c.rateLimit).map((c) => c.rateLimit);
  ok(rules.length <= 5 && rules.every((x) => x.windowSize <= 180 && x.windowLimit > 0 && x.aggregateBy.join() === "ip,domain"), "限流設定不合 Netlify 的規定");
  ok(!site.configs["/api/data"].rateLimit && !site.configs["/api/live"].rateLimit, "上傳與即時回報不可限流：同一個 Wi-Fi 底下會有很多支手機");
}

const at = process.argv.indexOf("--base");
if (at > 0) {
  const ref = process.argv[at + 1];
  section("九、App 會打的請求與 " + ref + " 逐一比對");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "verify-access-"));
  const tar = execFileSync("git", ["archive", ref, "netlify"], { cwd: REPO, maxBuffer: 1 << 26 });
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
  const old = await loadSite(dir);
  const payload = { project: "aa", code: "#3", session: "L20260902-100000", final: false, physiology: [{ time: 5, value: 61 }], location: [{ time: 5, lat: 1, lng: 2 }], environment: [], ema: [], activity: [], altitude: [], intake: { email: "x@y.zz" } };
  const APP = [
    ["GET", "/api/projects"], ["GET", "/api/survey?project=aa"], ["GET", "/api/survey?project=none"], ["GET", "/api/survey"],
    ["GET", "/api/zones?project=aa"], ["GET", "/api/zones?project=none"], ["GET", "/api/command?project=aa"], ["GET", "/api/command?project=none"],
    ["POST", "/api/live", { body: { project: "aa", code: "#3", session: "S", lat: 25, lng: 121, hr: 70, hrAt: 1, wo: false } }],
    ["POST", "/api/live", { body: {} }], ["POST", "/api/live", { body: "{" }],
    ["POST", "/api/data", { body: payload }],
    ["POST", "/api/data", { body: deflateRawSync(Buffer.from(JSON.stringify(payload))), headers: { "content-type": "application/octet-stream", "x-body-encoding": "deflate-raw" } }],
    ["POST", "/api/data", { body: "not json" }], ["OPTIONS", "/api/live"], ["OPTIONS", "/api/projects"],
  ];
  const RealNow = Date.now; const t0 = RealNow(); Date.now = () => t0;      // 時間固定，寫入的時間戳才比得起來
  const headers = (r) => ["content-type", "access-control-allow-origin", "access-control-allow-headers", "access-control-allow-methods"].map((k) => r.headers.get(k)).join("|");
  for (const [m, u, o] of APP) {
    seed(); const a = await call(old, m, u, o); const at1 = await a.text(), s1 = snapshot();
    seed(); const b = await call(site, m, u, o); const at2 = await b.text(), s2 = snapshot();
    ok(a.status === b.status && at1 === at2 && headers(a) === headers(b), `${m} ${u} 的回應和 ${ref} 不同：${a.status} → ${b.status}`);
    ok(s1 === s2, `${m} ${u} 寫入的資料和 ${ref} 不同`);
  }
  Date.now = RealNow;
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(fail ? `\n${fail}／${n} 項未通過` : `\n${n} 項全部通過`);
process.exit(fail ? 1 : 0);
