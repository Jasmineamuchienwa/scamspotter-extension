console.log("[ScamSpotter] ✅ content.js injected");

let lastHashRequested = null;
let lastHashRendered = null;
let lastEmailKey = null;
let activeRequestId = null;
let isScanning = false;
let debounceTimer = null;
let observer = null;

/* -------------------------
   Hash helper
------------------------- */
function hashText(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }
  return hash;
}

/* -------------------------
   Gmail email identity key
------------------------- */
function currentEmailKey() {
  return window.location.hash || "";
}

/* -------------------------
   Top “active” banner
------------------------- */
(function showActiveBanner() {
  if (document.querySelector(".scamspotter-active-banner")) return;

  const banner = document.createElement("div");
  banner.className = "scamspotter-active-banner";

  banner.innerHTML = `
    <div style="
      max-width: 1100px;
      margin: 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    ">
      <div style="display:flex;align-items:center;gap:10px;">
        <span style="
          width:8px;
          height:8px;
          border-radius:50%;
          background:#34d399;
          box-shadow:0 0 6px rgba(52,211,153,0.8);
        "></span>
        <span style="font-weight:600;">
          ScamSpotter is monitoring this inbox
        </span>
      </div>

      <button aria-label="Dismiss ScamSpotter banner"
        style="
          background:none;
          border:none;
          color:#9ca3af;
          font-size:16px;
          cursor:pointer;
          padding:4px 6px;
        ">
        ✕
      </button>
    </div>
  `;

  Object.assign(banner.style, {
    position: "fixed",
    top: "64px",
    left: "0",
    width: "100%",
    background: "#111827",
    color: "#e5e7eb",
    fontSize: "13px",
    padding: "6px 14px",     // ✅ slightly smaller
    zIndex: "999999",
    borderBottom: "1px solid #1f2937",
  });

  document.body.appendChild(banner);

  banner.querySelector("button").addEventListener("click", () => {
    banner.style.opacity = "0";
    setTimeout(() => banner.remove(), 200);
  });
})();

/* -------------------------
   Gmail email body getter
------------------------- */
function getEmailBody() {
  const container = document.querySelector("div.a3s");
  if (!container) return null;

  const iframe = container.querySelector("iframe");
  if (iframe?.contentDocument?.body) return iframe.contentDocument.body;

  return container;
}

/* -------------------------
   Panel (single instance per email body)
------------------------- */
function ensurePanel(emailBody) {
  if (!emailBody) return null;

  let panel = emailBody.querySelector("#scamspotter-panel");
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "scamspotter-panel";
    panel.className = "scamspotter-ui";

    Object.assign(panel.style, {
      backgroundColor: "#202124",
      color: "#f8f9fa",
      padding: "12px 16px",
      marginBottom: "16px",
      fontSize: "14px",
      borderRadius: "10px",
      border: "1px solid #444",
      fontWeight: "600",
      boxShadow: "0 1px 2px rgba(0,0,0,0.2)",
      position: "relative",
      zIndex: "99999",
      pointerEvents: "auto",
    });

    // ✅ Event delegation — survives all innerHTML updates
    panel.addEventListener("click", (e) => {
      const upgradeBtn = e.target.closest("#scamspotter-upgrade-btn");
      if (!upgradeBtn) return;

      e.preventDefault();
      e.stopPropagation();

      chrome.runtime.sendMessage({ action: "open_upgrade" });
    });

    emailBody.prepend(panel);
  }

  return panel;
}

function setPanel(panel, title, reason, extraHtml = "") {
  if (!panel) return;

  const reasonHtml = reason
    ? `<div style="margin-top:6px;font-size:13px;font-weight:400;color:#cfcfcf;">💬 ${reason}</div>`
    : "";

  panel.innerHTML = `<div>${title}</div>${reasonHtml}${extraHtml}`;
}

/* -------------------------
   Highlighting
------------------------- */
function clearHighlights(container) {
  if (!container) return;
  container.querySelectorAll(".scamspotter-hl").forEach((el) => {
    el.replaceWith(document.createTextNode(el.textContent));
  });
}

function highlightPhrases(container, phrases) {
  if (!container || !Array.isArray(phrases) || phrases.length === 0) return;

  clearHighlights(container);

  const escaped = phrases
    .map((p) => (p || "").trim())
    .filter(Boolean)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

  if (!escaped.length) return;

  const regexes = escaped.map((p) => new RegExp(p, "gi"));

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes = [];

  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.nodeValue || !node.nodeValue.trim()) continue;
    if (regexes.some((re) => re.test(node.nodeValue))) nodes.push(node);
  }

  nodes.forEach((node) => {
    let html = node.nodeValue;
    regexes.forEach((re) => {
      html = html.replace(re, (match) => {
        return `<span class="scamspotter-hl" style="background:#ffe66d;font-weight:800;padding:0 2px;border-radius:3px;">${match}</span>`;
      });
    });

    const temp = document.createElement("span");
    temp.innerHTML = html;
    node.parentNode.replaceChild(temp, node);
  });
}

/* -------------------------
   Observer: notice email change
   ✅ DO NOT stop scanning just because panel exists
   ✅ Ignore mutations caused by ScamSpotter UI
------------------------- */
function startObserver() {
  if (observer) observer.disconnect();

  observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.target?.closest?.(".scamspotter-ui")) return;
      if (m.addedNodes) {
        for (const n of m.addedNodes) {
          if (n?.classList?.contains?.("scamspotter-ui")) return;
        }
      }
    }

    scheduleAutoScan();
  });

  observer.observe(document.body, { childList: true, subtree: true });
}

/* -------------------------
   Core scan
------------------------- */
function actuallyScan(emailText, emailBody, { force = false } = {}) {
  const emailKey = currentEmailKey();
  const hash = hashText(emailText);

  if (!force && emailKey && emailKey === lastEmailKey) return;
  if (!force && hash === lastHashRendered) return;
  if (!force && isScanning) return;

  lastEmailKey = emailKey;
  lastHashRequested = hash;
  isScanning = true;

  const requestId = crypto.randomUUID();
  activeRequestId = requestId;

  const panel = ensurePanel(emailBody);
  setPanel(panel, "🔍 Scanning...", "");

  chrome.runtime.sendMessage(
    { action: "analyze_email", content: emailText, requestId },
    (resp) => {
      if (requestId !== activeRequestId) return;

      isScanning = false;

      const data = resp?.data;
      const category = data?.category || "";
      const verdict = data?.verdict;
      const reasoning = data?.reasoning || data?.reason || "";
      const phrases = Array.isArray(data?.phrases) ? data.phrases : [];

      if (chrome.runtime.lastError || !data) {
        setPanel(
          panel,
          "❌ Scan failed",
          chrome.runtime.lastError?.message || "No response received."
        );
        return;
      }

      // ✅ PAYWALL (fixed: uses panel, not panelNow)
      if (category === "paywall") {
        setPanel(
          panel,
          "🚫 Free Limit Reached",
          reasoning || "Upgrade to Pro for unlimited scans.",
          `<div style="margin-top:10px;">
             <button id="scamspotter-upgrade-btn"
               style="width:100%;padding:10px;border:none;border-radius:8px;background:#fbbc04;color:#111;font-weight:800;cursor:pointer;">
               Upgrade to Pro
             </button>
           </div>`
        );

        lastHashRendered = hash;
        return;
      }

      if (!verdict) {
        setPanel(panel, "❌ Scan failed", "Server returned an invalid response.");
        return;
      }

      const title = verdict === "YES" ? "⚠️ Scam Detected" : "✅ No Scam Detected";
      setPanel(panel, title, reasoning);

      highlightPhrases(emailBody, phrases);

      lastHashRendered = hash;
    }
  );
}

/* -------------------------
   Debounced auto scan
------------------------- */
function scheduleAutoScan() {
  clearTimeout(debounceTimer);

  debounceTimer = setTimeout(() => {
    const emailBody = getEmailBody();
    if (!emailBody) return;

    const text = emailBody.innerText || "";
    if (!text.trim()) return;

    actuallyScan(text, emailBody, { force: false });
  }, 650);
}

/* -------------------------
   Gmail navigation: scan on thread change
------------------------- */
window.addEventListener("hashchange", () => {
  // ✅ don’t spam scans; treat as a new email open
  scheduleAutoScan();
});

/* -------------------------
   Manual scan from popup
------------------------- */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action !== "analyze_email") return;

  const emailBody = getEmailBody();
  if (!emailBody) {
    sendResponse({ error: "No email found." });
    return;
  }

  const text = emailBody.innerText || "";
  if (!text.trim()) {
    sendResponse({ error: "No readable email content." });
    return;
  }

  actuallyScan(text, emailBody, { force: true });
  sendResponse({ success: true });
});

/* -------------------------
   Start it
------------------------- */
startObserver();
scheduleAutoScan();
