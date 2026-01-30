const planPill = document.getElementById("planPill");
const resultDiv = document.getElementById("result");
const noteDiv = document.getElementById("note");

const scanBtn = document.getElementById("scan");
const upgradeBtn = document.getElementById("upgrade");

const haveKeyBtn = document.getElementById("haveKey");
const keyBox = document.getElementById("keyBox");
const licenseKeyInput = document.getElementById("licenseKey");
const activateProBtn = document.getElementById("activatePro");
const keyStatus = document.getElementById("keyStatus");

const FREE_LIMIT = 25;

function setPlanPill(text) {
  planPill.textContent = text;
}

function renderStatus(state) {
  if (!state) return;

  if (state.isPro) {
    setPlanPill("✅ Pro — unlimited scans");
    noteDiv.textContent = "";
    upgradeBtn.style.display = "none";
  } else {
    setPlanPill(`Free plan — ${state.remaining}/${FREE_LIMIT} scans left today`);
    upgradeBtn.style.display = "block";

    if (state.remaining === 0) {
      noteDiv.textContent = "You’ve hit today’s free limit. Upgrade to keep scanning.";
    } else {
      noteDiv.textContent = "";
    }
  }
}

function refreshStatus() {
  chrome.runtime.sendMessage({ action: "get_status" }, (resp) => {
    if (chrome.runtime.lastError || !resp?.ok) {
      setPlanPill("❌ Could not load plan");
      noteDiv.textContent = chrome.runtime.lastError?.message || "";
      return;
    }
    renderStatus(resp.state);
  });
}

// ✅ Load status immediately
refreshStatus();

// ✅ Upgrade button
upgradeBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "open_upgrade" });
});

// ✅ Toggle key box
haveKeyBtn.addEventListener("click", () => {
  keyBox.style.display = keyBox.style.display === "none" ? "block" : "none";
  keyStatus.textContent = "";
});

// ✅ Activate Pro (MVP)
activateProBtn.addEventListener("click", () => {
  const key = (licenseKeyInput.value || "").trim();
  if (!key) {
    keyStatus.textContent = "❌ Please paste your license key.";
    return;
  }

  keyStatus.textContent = "Activating…";

  chrome.runtime.sendMessage({ action: "activate_key", key }, (resp) => {
    if (chrome.runtime.lastError || !resp?.ok) {
      keyStatus.textContent = "❌ Activation failed.";
      return;
    }

    keyStatus.textContent = "✅ Pro activated on this browser.";
    refreshStatus();
  });
});

// ✅ Re-scan current email
scanBtn.addEventListener("click", () => {
  resultDiv.textContent = "🔍 Scanning…";

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs?.[0];
    if (!tab?.id) {
      resultDiv.textContent = "❌ No active tab.";
      return;
    }

    chrome.tabs.sendMessage(tab.id, { action: "analyze_email" }, (resp) => {
      if (chrome.runtime.lastError) {
        resultDiv.textContent = "❌ Open Gmail and open an email first.";
        return;
      }
      if (resp?.error) {
        resultDiv.textContent = `⚠️ ${resp.error}`;
        return;
      }

      // wait a bit for background to store the response
      setTimeout(() => {
        chrome.storage.local.get("scamAnalysis", (data) => {
          try {
            const parsed = JSON.parse(data.scamAnalysis);

            if (parsed.category === "paywall") {
              resultDiv.textContent = "🚫 Free limit reached";
              noteDiv.textContent = parsed.reasoning || "Upgrade to keep scanning.";
              refreshStatus();
              return;
            }

            const verdict =
              parsed.verdict === "YES" ? "⚠️ Scam Detected" : "✅ No Scam Detected";

            resultDiv.textContent = verdict;
            refreshStatus();
          } catch {
            resultDiv.textContent = "⚠️ No readable result.";
            refreshStatus();
          }
        });
      }, 600);
    });
  });
});
chrome.runtime.sendMessage(
  { action: "activate_pro", licenseKey },
  (data) => {
    if (data.ok) {
      keyStatus.textContent = "✅ Pro activated!";
    } else {
      keyStatus.textContent = `❌ ${data.message}`;
    }
  }
);
