// 在真正的瀏覽器裡走一遍：沒登入時各頁怎麼說、登入後恢復、編輯頁登入不會弄丟還沒存的內容、登出。
// 頁面讀工作目錄的檔案，/api/* 由 harness.mjs 在本機跑真的端點；Google 登入按鈕與地圖換成假的，不連外。
//   node tools/verify-access/browser.mjs            （SHOTS=資料夾 另存截圖）
// 需要 Playwright 與 Chrome（雲端環境已預裝；CHROME 可指定執行檔）。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { REPO, SITE, call, idToken, loadSite, read, seed, setEnv } from "./harness.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
let fail = 0;
const ok = (cond, msg) => { console.log((cond ? "  ✓ " : "  ✗ ") + msg); if (!cond) fail++; };
const SHOTS = process.env.SHOTS || "";
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

setEnv();
const site = await loadSite();
const { GOOGLE_CLIENT_ID } = await import("../../netlify/lib/research-access.mjs");

// 假的 Google 登入元件：畫一顆按鈕，按下去就用 window.__cred 當憑證
const GSI = `window.google={accounts:{oauth2:{},id:{initialize(c){window.__gsi=c},renderButton(el,o){window.__gsiLocale=o.locale;
  const b=document.createElement("button");b.id="fakeGoogle";b.textContent="使用 Google 帳號登入";b.style.cssText="height:40px;padding:0 16px";
  b.onclick=()=>window.__gsi.callback({credential:window.__cred});el.appendChild(b)}}}};`;
const STUB = "(()=>{const h={get:(t,k)=>k===Symbol.toPrimitive?(()=>0):k==='then'?undefined:P,apply:()=>P,construct:()=>P};const P=new Proxy(function(){},h);window.L=P;window.XLSX=P;window.pdfjsLib=P;window.mammoth=P;})();";

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
async function open(opts = {}) {
  const ctx = await browser.newContext({ timezoneId: "Asia/Taipei", viewport: opts.viewport || { width: 1100, height: 900 } });
  if (opts.lang) await ctx.addInitScript((l) => localStorage.setItem("heals_lang", l), opts.lang);
  await ctx.addInitScript((c) => { window.__cred = c; }, idToken({ aud: GOOGLE_CLIENT_ID, email: opts.email || "cyckaper@gmail.com" }));
  const hits = [], errors = [];
  await ctx.route(/.*/, async (r) => {
    const q = r.request(), u = new URL(q.url());
    if (u.origin !== SITE) {
      if (u.href.startsWith("https://accounts.google.com/gsi/client")) return opts.noGoogle ? r.abort() : r.fulfill({ body: GSI, contentType: "application/javascript" });
      if (u.pathname.endsWith(".js")) return r.fulfill({ body: STUB, contentType: "application/javascript" });
      return r.abort();
    }
    if (u.pathname.startsWith("/api/")) {
      hits.push(q.method() + " " + u.pathname + u.search.replace(/&?t=\d+/, "").replace(/\?$/, ""));
      const h = await q.allHeaders();
      const res = await call(site, q.method(), u.pathname + u.search, { headers: Object.fromEntries(Object.entries(h).filter(([k]) => !k.startsWith(":"))), body: q.postData() ?? undefined });
      const headers = Object.fromEntries(res.headers);
      return r.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
    }
    let f = path.join(REPO, u.pathname === "/" ? "index.html" : u.pathname);
    if (!fs.existsSync(f) && fs.existsSync(f + ".html")) f += ".html";
    if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: "" });
    return r.fulfill({ body: fs.readFileSync(f), contentType: f.endsWith(".js") ? "application/javascript" : "text/html" });
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  return { ctx, page, hits, errors };
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + ".png"), fullPage: true }); };
const gate = (page) => page.locator("#raGate");

console.log("\n首頁：專案清單照樣看得到，監看人數要登入");
{
  seed();
  const { ctx, page, hits, errors } = await open();
  await page.clock.install();
  await page.goto(SITE + "/");
  await page.waitForSelector("#fakeGoogle");
  ok(await page.locator("#activeGrid .card").count() === 1, "沒登入仍列得出專案");
  ok(await page.locator(".livebadge").count() === 0, "沒登入看不到測試中人數");
  await shot(page, "首頁_未登入");
  const n = hits.filter((x) => x.includes("/api/live")).length;
  await page.clock.runFor(95000);
  await page.waitForTimeout(200);
  ok(hits.filter((x) => x.includes("/api/live")).length === n, "沒登入時不再每 30 秒打一次監看端點");
  await page.fill("#pid", "zz"); await page.click("#createBtn");
  await page.waitForFunction(() => document.getElementById("createMsg").textContent);
  ok(/要先登入/.test(await page.textContent("#createMsg")), "建立專案會說要先登入");
  await page.click("#langBtn");
  ok(/Researcher sign-in/.test(await gate(page).textContent()) && await page.evaluate(() => window.__gsiLocale) === "en", "切成英文，登入區塊與按鈕一起換");
  await page.click("#langBtn");
  await page.click("#fakeGoogle");
  await page.waitForSelector("#raOut");
  await page.waitForSelector(".livebadge");
  ok(await gate(page).count() === 0 && await page.locator(".livebadge").count() === 1, "登入後登入區塊收起、人數出現");
  await shot(page, "首頁_已登入");
  await page.fill("#pid", "zz"); await page.fill("#pname", "新專案"); await page.click("#createBtn");
  await page.waitForFunction(() => /已建立/.test(document.getElementById("createMsg").textContent));
  ok(read("heals-projects", "registry").projects.some((p) => p.id === "zz"), "登入後可以建立專案");
  await page.click("#raOut");
  await page.waitForSelector("#raGate");
  ok(await page.locator("#raOut").count() === 0, "登出後回到未登入");
  ok(!errors.length, "頁面沒有錯誤" + (errors.length ? "：" + errors.join("；") : ""));
  await ctx.close();
}

console.log("\n主控台、監看、每日紀錄：沒登入不顯示資料也不誤報「沒有資料」，登入後恢復");
for (const [name, url, sel, before, after] of [
  ["主控台", "/console.html?project=aa", "#feNote", /要先登入/, /1/],
  ["監看", "/live.html", "#stamp", /要先登入/, /更新於/],
  ["每日紀錄", "/daily.html", "#today", /要先登入/, /今天還沒有走測資料|測試專案/],
]) {
  seed();
  const { ctx, page, hits, errors } = await open();
  await page.goto(SITE + url);
  await page.waitForSelector("#fakeGoogle");
  await page.waitForFunction(([s, r]) => new RegExp(r).test(document.querySelector(s).textContent), [sel, before.source]);
  const txt = await page.evaluate(() => document.body.innerText);
  ok(!/undefined|participant-secret|今天還沒有走測資料|尚無資料/.test(txt), name + "：沒登入時沒有殘缺畫面或誤導的「沒有資料」");
  await shot(page, name + "_未登入");
  await page.click("#fakeGoogle");
  await page.waitForSelector("#raOut");
  await page.waitForFunction(([s, r]) => new RegExp(r).test(document.querySelector(s).textContent), [sel, after.source]);
  ok(await gate(page).count() === 0, name + "：登入後恢復（" + (await page.textContent(sel)).trim().slice(0, 40) + "）");
  if (name === "主控台") ok(await page.locator(".pcard").count() === 1, "主控台：登入後列出一張參與者卡片");
  await shot(page, name + "_已登入");
  ok(!errors.length, name + "：頁面沒有錯誤" + (errors.length ? "：" + errors.join("；") : ""));
  if (name === "監看") {
    ok(hits.filter((x) => x.startsWith("GET /api/live")).length <= 3, "監看：沒登入時停止輪詢");
  }
  await ctx.close();
}

console.log("\n編輯頁：一開就說要登入；登入時不重新整理，沒存的內容還在");
{
  seed();
  const { ctx, page, errors } = await open();
  await page.goto(SITE + "/project.html?id=aa");
  await page.waitForSelector("#fakeGoogle");
  await page.fill("#fName", "改了一半的名稱");
  await page.click("#fakeGoogle");
  await page.waitForSelector("#raOut");
  ok(await page.inputValue("#fName") === "改了一半的名稱", "設定頁：登入後打到一半的名稱還在");
  await page.click("#saveBtn");
  await page.waitForFunction(() => /已儲存/.test(document.getElementById("saveMsg").textContent));
  ok(read("heals-projects", "registry").projects.find((p) => p.id === "aa").name === "改了一半的名稱", "設定頁：登入後可以儲存");
  await page.goto(SITE + "/survey.html?project=aa");
  await page.waitForFunction(() => /已載入/.test(document.getElementById("note").textContent));
  await page.waitForTimeout(300);
  ok(await gate(page).count() === 0, "問卷頁：同一個瀏覽器已登入，不再出現登入區塊");
  await page.click("#btnSave");
  await page.waitForFunction(() => /已儲存/.test(document.getElementById("note").textContent));
  ok(true, "問卷頁：可以儲存");
  ok(!errors.length, "編輯頁沒有錯誤" + (errors.length ? "：" + errors.join("；") : ""));
  await ctx.close();
}
{
  seed();
  const { ctx, page, errors } = await open();
  await page.goto(SITE + "/zones.html?project=aa");
  await page.waitForSelector("#fakeGoogle");
  await page.click("#btnSave");
  await page.waitForFunction(() => /儲存失敗/.test(document.getElementById("note").textContent));
  ok(/要先登入/.test(await page.textContent("#note")), "範圍頁：沒登入存檔會說明原因");
  await shot(page, "範圍_未登入");
  ok(!errors.length, "範圍頁沒有錯誤" + (errors.length ? "：" + errors.join("；") : ""));
  await ctx.close();
}

console.log("\n進不去的情況要說得清楚");
{
  seed();
  const a = await open({ email: "someone@gmail.com" });
  await a.page.goto(SITE + "/live.html");
  await a.page.click("#fakeGoogle");
  await a.page.waitForFunction(() => /不在研究人員名單/.test(document.getElementById("raMsg").textContent));
  ok(true, "不在名單的帳號看得到原因");
  await a.ctx.close();
  const b = await open({ noGoogle: true, viewport: { width: 390, height: 800 } });
  await b.page.goto(SITE + "/daily.html");
  await b.page.waitForFunction(() => /載入不了/.test((document.getElementById("raMsg") || {}).textContent || ""), null, { timeout: 25000 });
  ok(true, "Google 連不到時會說明");
  ok(await b.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "手機寬度沒有橫向捲動");
  await shot(b.page, "手機_連不到Google");
  await b.ctx.close();
}

await browser.close();
console.log(fail ? `\n${fail} 項未通過` : "\n全部通過");
process.exit(fail ? 1 : 0);
