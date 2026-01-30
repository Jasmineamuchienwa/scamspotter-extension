// background.js (launch-safe: talks to YOUR backend, not OpenAI directly)

chrome.runtime.onInstalled.addListener(() => {
  chrome.action.setIcon({
    path: {
      16: "icons/icon16.png",
      48: "icons/icon48.png",
      128: "icons/icon128.png",
    },
  });
});

console.log("[ScamSpotter] ✅ background.js loaded (freemium + dedupe)");

const API_URL = "https://scamspotter-backend.vercel.app/api/analyze";
const FREE_DAILY_LIMIT = 25;

function todayKey() {
  return new Date().toDateString();
}

// Fast, stable fingerprint (dedupe key) for the email content
function fingerprint(text) {
  let hash = 0;
  const s = (text || "").slice(0, 8000); // cap to avoid huge hashing cost
  for (let i = 0; i < s.length; i++) {
    hash = (hash << 5) - hash + s.charCodeAt(i);
    hash |= 0;
  }
  return String(hash);
}

async function getFreemiumState() {
  const data = await chrome.storage.local.get([
    "scanDate",
    "scanCount",
    "isPro",
    "scannedFingerprints"
  ]);

  const today = todayKey();
  const isPro = Boolean(data.isPro);

  // If day changed, we reset count + fingerprint cache
  let scanDate = data.scanDate === today ? today : today;
  let scanCount = data.scanDate === today ? (data.scanCount || 0) : 0;
  let scannedFingerprints = data.scannedFingerprints || {};

  if (data.scanDate !== today) {
    scanCount = 0;
    scannedFingerprints = {}; // wipe old days to keep storage small
  }

  const remaining = isPro ? Infinity : Math.max(0, FREE_DAILY_LIMIT - scanCount);

  return { isPro, scanDate, scanCount, remaining, scannedFingerprints };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // ✅ Popup asks for status
  if (message.action === "get_status") {
    getFreemiumState().then((state) => sendResponse({ ok: true, state }));
    return true;
  }

  // ✅ TEMP: allow toggling pro for testing (remove later)
  if (message.action === "set_pro") {
    chrome.storage.local.set({ isPro: Boolean(message.isPro) }, async () => {
      const state = await getFreemiumState();
      sendResponse({ ok: true, state });
    });
    return true;
  }

  // ✅ Main scan handler
  if (message.action !== "analyze_email") return;

  const emailContent = message.content || "";
  const requestId = message.requestId || crypto.randomUUID();

  (async () => {
    const today = todayKey();
    const state = await getFreemiumState();

    // Always ensure today's storage is consistent
    let scanCount = state.scanCount;
    let scannedFingerprints = state.scannedFingerprints;

    // Build per-day map
    scannedFingerprints[today] = scannedFingerprints[today] || {};

    // ✅ DEDUPE: only “charge” once per unique email per day
    const fp = fingerprint(emailContent);
    const alreadyCounted = Boolean(scannedFingerprints[today][fp]);

    // Paywall / increment ONLY if not already counted
    if (!alreadyCounted) {
      if (!state.isPro && scanCount >= FREE_DAILY_LIMIT) {
        const paywall = {
          requestId,
          verdict: "NO",
          category: "paywall",
          reasoning: `Free limit reached (${FREE_DAILY_LIMIT}/day). Upgrade to Pro for unlimited scans.`,
          phrases: [],
          tips: ["Upgrade to Pro to keep scanning."],
          scansUsed: scanCount,
          scansLimit: FREE_DAILY_LIMIT
        };

        await chrome.storage.local.set({
          scanDate: today,
          scanCount,
          scannedFingerprints,
          scamAnalysis: JSON.stringify(paywall),
          lastScanTime: new Date().toLocaleString(),
          lastScanText: emailContent,
        });

        sendResponse({ data: paywall });
        return;
      }

      // ✅ Count it ONCE
      scanCount += 1;
      scannedFingerprints[today][fp] = true;

      await chrome.storage.local.set({
        scanDate: today,
        scanCount,
        scannedFingerprints
      });
    }

    // call backend (even if already counted, still return analysis)
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emailContent, requestId })
      });

      const text = await res.text();
      const parsed = JSON.parse(text);

      await chrome.storage.local.set({
        scamAnalysis: JSON.stringify(parsed),
        lastScanTime: new Date().toLocaleString(),
        lastScanText: emailContent
      });

      sendResponse({ data: parsed });
    } catch (err) {
      console.error("[ScamSpotter] ❌ Backend request failed:", err);

      const fallback = {
        requestId,
        verdict: "NO",
        category: "server_error",
        reasoning: "Could not reach ScamSpotter server.",
        phrases: [],
        tips: ["Try again in a moment."]
      };

      await chrome.storage.local.set({ scamAnalysis: JSON.stringify(fallback) });
      sendResponse({ data: fallback });
    }
  })();

  return true; // keep async channel open
});
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === "open_upgrade") {
    chrome.tabs.create({
      url: "https://scamspotter.lemonsqueezy.com/checkout"
    });
  }
});
if (message.action === "activate_pro") {
  fetch("https://scamspotter-backend.vercel.app/api/activate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ licenseKey: message.licenseKey }),
  })
    .then(res => res.json())
    .then(async (data) => {
      if (data.ok) {
        await chrome.storage.local.set({ isPro: true });
      }
      sendResponse(data);
    })
    .catch(() => sendResponse({ ok: false, message: "Activation failed." }));

  return true; // keep sendResponse alive
}
