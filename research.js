/* research.js — 研究人員登入（全站共用，2026-12-25 起）
 * 受測者資料、即時監看、每日紀錄，以及新增或修改專案／範圍／問卷，後端只給登入的研究人員。
 * 各頁打這些端點時一律用 apiFetch() 代替 fetch()：沒登入時它會在頁面上方放出 Google 登入按鈕，
 * 並丟出看得懂的錯誤（e.research === true），各頁原本的 catch 直接把訊息顯示出來就好。
 * 手機 App 用的端點（專案清單、問卷、反應區）不用登入，照舊用 fetch()。
 *
 * 載入順序：緊接在 i18n.js 之後，同步載入、不可 defer——各頁的內嵌 script 一執行就會呼叫 apiFetch()。
 * 頁面可放 <div id="raSlot"></div> 指定登入區塊的位置；登入成功時若定義了 window.onResearchLogin
 * 就呼叫它（編輯頁用，免得重新整理把還沒存的內容弄丟），否則重新整理。
 */
(function (global) {
  "use strict";

  // 與後端 netlify/lib/research-access.mjs、console.html 的 Drive 上傳同一個用戶端 ID（不是秘密）
  var CLIENT_ID = "309456202456-3krmslurdcrmma84a1te4nqqvjmnb9jh.apps.googleusercontent.com";
  var LOGIN = "/api/research-login";
  var EMAIL_KEY = "heals_research_email";   // 只拿來決定要不要顯示「登出」；真正的登入狀態在後端核對的 cookie
  var locked = false;                       // 這一頁已知沒登入：輪詢據此停下，不再白打後端

  function t(k) { return global.I18N ? global.I18N.t(k) : k; }
  function el(tag, cls, key) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (key) { n.setAttribute("data-i18n", key); n.textContent = t(key); }   // 切語言時由 I18N.apply() 一起換
    return n;
  }
  function remembered() { try { return global.localStorage.getItem(EMAIL_KEY) || ""; } catch (e) { return ""; } }
  function remember(email) {
    try { if (email) global.localStorage.setItem(EMAIL_KEY, email); else global.localStorage.removeItem(EMAIL_KEY); }
    catch (e) { /* 隱私模式忽略 */ }
  }

  /* ---- 打後端 ---- */
  function apiFetch(url, opts) {
    return global.fetch(url, opts).then(function (r) {
      if (r.status !== 401) return r;
      return r.clone().json().catch(function () { return null; }).then(function (d) {
        if (!d || d.code !== "research_login") return r;
        lock();
        var err = new Error(t("ra.need"));
        err.research = true;
        throw err;
      });
    });
  }
  /* 編輯頁一開就先問一次：等到按儲存才發現沒登入就太晚了 */
  function check() {
    return global.fetch(LOGIN, { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d) return;
        if (d.signedIn) { remember(d.email); mountSignOut(); } else lock();
      })
      .catch(function () { /* 問不到就算了，存檔時後端仍會把關 */ });
  }

  /* ---- 登入區塊 ---- */
  function lock() {
    locked = true;
    remember("");
    var out = document.getElementById("raOut");
    if (out) out.remove();
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", showGate);
    else showGate();
  }
  function showGate() {
    if (document.getElementById("raGate")) return;
    style();
    var box = el("section", "ra-gate");
    box.id = "raGate";
    box.appendChild(el("h2", "", "ra.title"));
    box.appendChild(el("p", "", "ra.body"));
    var btn = el("div", "ra-btn"); btn.id = "raBtn";
    box.appendChild(btn);
    var msg = el("p", "ra-msg"); msg.id = "raMsg"; msg.setAttribute("role", "status");
    box.appendChild(msg);
    box.appendChild(el("p", "ra-small", "ra.part"));

    var slot = document.getElementById("raSlot"), wrap = document.querySelector(".wrap");
    if (slot) slot.appendChild(box);
    else if (wrap) wrap.insertBefore(box, wrap.firstChild);
    else document.body.insertBefore(box, document.body.firstChild);
    loadGoogle();
  }
  function say(text) { var m = document.getElementById("raMsg"); if (m) m.textContent = text; }

  /* ---- Google 登入按鈕 ---- */
  function googleReady() { return !!(global.google && global.google.accounts && global.google.accounts.id); }
  function loadGoogle() {
    say(t("ra.loading"));
    if (googleReady()) return drawButton();
    var s = document.querySelector('script[src^="https://accounts.google.com/gsi/client"]');
    if (!s) {
      s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      document.head.appendChild(s);
    }
    var tries = 0;
    (function wait() {                    // console.html 自己也會載入這支，用輪詢等它好，不管是誰載的
      if (googleReady()) return drawButton();
      if (++tries > 75) return say(t("ra.loadFail"));
      global.setTimeout(wait, 200);
    })();
  }
  var inited = false;
  function drawButton() {
    var box = document.getElementById("raBtn");
    if (!box) return;
    if (!inited) {
      global.google.accounts.id.initialize({ client_id: CLIENT_ID, callback: onCredential, ux_mode: "popup", auto_select: false });
      inited = true;
      // 切語言時按鈕也換語言（I18N.apply() 會改 <html lang>）
      new MutationObserver(drawButton).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
    }
    box.textContent = "";
    global.google.accounts.id.renderButton(box, {
      type: "standard", theme: "outline", size: "large", text: "signin_with",
      locale: (global.I18N && global.I18N.lang === "en") ? "en" : "zh_TW"
    });
    say("");
  }
  function onCredential(resp) {
    say(t("ra.checking"));
    global.fetch(LOGIN, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: resp && resp.credential })
    })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.d.error || "HTTP");
        remember(res.d.email);
        if (typeof global.onResearchLogin !== "function") return global.location.reload();
        locked = false;
        var gate = document.getElementById("raGate");
        if (gate) gate.remove();
        mountSignOut();
        global.onResearchLogin(res.d.email);
      })
      .catch(function (e) { say(t("ra.fail") + e.message); });
  }

  /* ---- 登出：放在語言切換鈕旁邊，共用電腦用完可以按 ---- */
  function mountSignOut() {
    var email = remembered(), slot = document.getElementById("langSlot");
    if (!email || !slot || document.getElementById("raOut")) return;
    style();
    var b = el("button", "ra-out", "ra.out");
    b.id = "raOut"; b.type = "button"; b.title = email;
    b.addEventListener("click", function () {
      global.fetch(LOGIN, { method: "DELETE" }).catch(function () {}).then(function () {
        remember("");
        global.location.reload();
      });
    });
    slot.insertBefore(b, slot.firstChild);
  }

  function style() {
    if (document.getElementById("raStyle")) return;
    var s = document.createElement("style");
    s.id = "raStyle";
    s.textContent =
      ".ra-gate{background:#fffdf7;border:1px solid #cfc6a8;border-left:4px solid #b8694a;border-radius:10px;" +
      "padding:16px 18px;margin:0 0 20px;line-height:1.65;color:#33352a}" +
      ".ra-gate h2{font-size:1.05rem;margin:0 0 6px}" +
      ".ra-gate p{font-size:.92rem;margin:0 0 10px;max-width:60em}" +
      ".ra-gate .ra-btn{min-height:44px;max-width:320px}" +
      ".ra-gate .ra-msg{color:#b8694a;margin:6px 0 0}.ra-gate .ra-msg:empty{display:none}" +
      ".ra-gate .ra-small{font-size:.82rem;color:#6b6f5a;margin:10px 0 0}" +
      ".ra-out{font:inherit;font-size:13px;background:none;color:#6b6f5a;border:0;padding:4px 10px;cursor:pointer;text-decoration:underline}";
    document.head.appendChild(s);
  }

  global.apiFetch = apiFetch;
  global.RA = { check: check, get locked() { return locked; } };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountSignOut);
  else mountSignOut();
})(window);
