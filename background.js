/**
 * LinkedIn BS Detector — Background Service Worker
 *
 * AI routing priority:
 *   1. Gemini API key (cloud, Gemini 2.0 Flash) — if saved
 *   2. On-device Gemini Nano (Chrome Prompt API) — if "readily" available
 *   3. Falls back to regex-only in content script
 *
 * For on-device Nano, enable:
 *   chrome://flags/#optimization-guide-on-device-model
 *   chrome://flags/#prompt-api-for-gemini-nano-multimodal-input
 */

let _aiSession = null;
let _aiStatus = null; // null | "readily" | "after-download" | "no" | "error"
let _downloadProgress = null;

// ── API key helpers ─────────────────────────────────────────────

async function getApiKey() {
  const data = await chrome.storage.local.get("geminiApiKey");
  return data.geminiApiKey || null;
}

async function hasApiKey() {
  return !!(await getApiKey());
}

async function promptGeminiAPI(prompt) {
  const key = await getApiKey();
  if (!key) throw new Error("No API key");

  const resp = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=" + key,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
      }),
    }
  );

  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error("Gemini API " + resp.status + ": " + body.slice(0, 200));
  }

  const data = await resp.json();
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Empty Gemini API response");
  return text;
}

// ── On-device Nano helpers ──────────────────────────────────────

async function checkNano() {
  if (typeof LanguageModel === "undefined") {
    if (typeof self !== "undefined" && self.ai && self.ai.languageModel) {
      try {
        const caps = await self.ai.languageModel.capabilities();
        _aiStatus = caps.available || "no";
        return _aiStatus;
      } catch (e) {
        _aiStatus = "error";
        return "error";
      }
    }
    _aiStatus = "no";
    return "no";
  }

  try {
    const status = await LanguageModel.availability();
    _aiStatus = status || "no";
    console.log("[BS Detector SW] LanguageModel.availability():", _aiStatus);
    return _aiStatus;
  } catch (e) {
    console.log("[BS Detector SW] availability() error:", e.message);
    _aiStatus = "error";
    return "error";
  }
}

async function getSession() {
  if (_aiSession) return _aiSession;

  const createFn = typeof LanguageModel !== "undefined"
    ? LanguageModel.create.bind(LanguageModel)
    : (self.ai && self.ai.languageModel)
      ? self.ai.languageModel.create.bind(self.ai.languageModel)
      : null;

  if (!createFn) throw new Error("No LanguageModel API");

  const options = {
    initialPrompts: [
      { role: "system", content: "You are a concise analyst. Always respond in the exact format requested." },
    ],
  };

  if (_aiStatus && _aiStatus !== "readily") {
    options.monitor = (m) => {
      m.addEventListener("downloadprogress", (e) => {
        _downloadProgress = { loaded: e.loaded, total: e.total };
        console.log(`[BS Detector SW] Download: ${Math.round(e.loaded * 100)}%`);
      });
    };
  }

  console.log("[BS Detector SW] Creating Nano session...");
  _aiSession = await createFn(options);
  _downloadProgress = null;
  _aiStatus = "readily";
  console.log("[BS Detector SW] Nano session created");
  return _aiSession;
}

async function promptNano(text) {
  const session = await getSession();
  if (!session) throw new Error("No Nano session");
  return await session.prompt(text);
}

// ── Message handler ─────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  if (msg.type === "checkAI") {
    (async () => {
      const nanoStatus = await checkNano();
      const keyExists = await hasApiKey();
      console.log("[BS Detector SW] checkAI:", { nano: nanoStatus, hasApiKey: keyExists });
      sendResponse({ available: nanoStatus, hasApiKey: keyExists });
    })();
    return true;
  }

  if (msg.type === "getAIStatus") {
    (async () => {
      const keyExists = await hasApiKey();
      sendResponse({
        available: _aiStatus,
        downloadProgress: _downloadProgress,
        hasApiKey: keyExists,
      });
    })();
    return true;
  }

  if (msg.type === "saveApiKey") {
    chrome.storage.local.set({ geminiApiKey: msg.key }, () => {
      console.log("[BS Detector SW] API key saved");
      sendResponse({ success: true });
    });
    return true;
  }

  if (msg.type === "clearApiKey") {
    chrome.storage.local.remove("geminiApiKey", () => {
      console.log("[BS Detector SW] API key cleared");
      sendResponse({ success: true });
    });
    return true;
  }

  if (msg.type === "downloadModel") {
    (async () => {
      try {
        console.log("[BS Detector SW] Download requested, status:", _aiStatus);
        await getSession();
        sendResponse({ success: true, available: "readily" });
      } catch (e) {
        console.log("[BS Detector SW] Download/create failed:", e.message);
        sendResponse({ success: false, error: e.message });
      }
    })();
    return true;
  }

  if (msg.type === "analyzeWithAI") {
    (async () => {
      // Priority: API key → on-device Nano
      const keyExists = await hasApiKey();

      if (keyExists) {
        try {
          const response = await promptGeminiAPI(msg.prompt);
          sendResponse({ success: true, response, source: "api" });
          return;
        } catch (e) {
          console.log("[BS Detector SW] Gemini API failed:", e.message);
          // Fall through to Nano
        }
      }

      if (_aiStatus === "readily" || _aiSession) {
        try {
          const response = await promptNano(msg.prompt);
          sendResponse({ success: true, response, source: "nano" });
          return;
        } catch (e) {
          _aiSession = null;
          console.log("[BS Detector SW] Nano failed:", e.message);
        }
      }

      sendResponse({ success: false, error: "No AI source available" });
    })();
    return true;
  }

  return false;
});

console.log("[BS Detector SW] Service worker loaded");
