const aiDot = document.getElementById("aiDot");
const aiLabel = document.getElementById("aiLabel");
const aiAction = document.getElementById("aiAction");
const aiKeyArea = document.getElementById("aiKeyArea");
const aiKeyStatus = document.getElementById("aiKeyStatus");

// ── AI status ───────────────────────────────────────────────────

function setAIStatus(state, text) {
  aiDot.className = "ai-dot ai-dot-" + state;
  aiLabel.textContent = text;
}

function showDownloadButton() {
  const btn = document.createElement("button");
  btn.className = "ai-download-btn";
  btn.textContent = "Download Model";
  btn.addEventListener("click", () => {
    btn.disabled = true;
    btn.textContent = "Downloading...";
    chrome.runtime.sendMessage({ type: "downloadModel" }, (result) => {
      if (result && result.success) {
        setAIStatus("on", "Gemini Nano active");
        btn.remove();
      } else {
        const err = result?.error || "unknown error";
        setAIStatus("download", "Download failed: " + err);
        btn.textContent = "Retry Download";
        btn.disabled = false;
      }
    });
  });
  aiAction.appendChild(btn);
}

// ── API key management ──────────────────────────────────────────

function showKeyInput() {
  aiKeyArea.innerHTML = "";
  const row = document.createElement("div");
  row.className = "ai-key-row";

  const input = document.createElement("input");
  input.type = "password";
  input.className = "ai-key-input";
  input.placeholder = "AIza...";
  row.appendChild(input);

  const btn = document.createElement("button");
  btn.className = "ai-key-btn";
  btn.textContent = "Save";
  btn.addEventListener("click", () => {
    const key = input.value.trim();
    if (!key) return;
    btn.disabled = true;
    btn.textContent = "Saving...";
    chrome.runtime.sendMessage({ type: "saveApiKey", key }, (result) => {
      if (result && result.success) {
        showKeySaved();
        setAIStatus("on", "Gemini API active");
        aiKeyStatus.textContent = "";
      } else {
        btn.disabled = false;
        btn.textContent = "Save";
        aiKeyStatus.textContent = "Failed to save key";
      }
    });
  });
  row.appendChild(btn);

  aiKeyArea.appendChild(row);
}

function showKeySaved() {
  aiKeyArea.innerHTML = "";
  const row = document.createElement("div");
  row.className = "ai-key-saved";

  const label = document.createElement("span");
  label.textContent = "API key saved";
  row.appendChild(label);

  const btn = document.createElement("button");
  btn.className = "ai-key-btn ai-key-btn-danger";
  btn.textContent = "Clear";
  btn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "clearApiKey" }, () => {
      showKeyInput();
      aiKeyStatus.textContent = "Key removed";
      // Re-check status without key
      checkStatus();
    });
  });
  row.appendChild(btn);

  aiKeyArea.appendChild(row);
}

// ── Init ────────────────────────────────────────────────────────

async function checkStatus() {
  try {
    const result = await Promise.race([
      new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: "checkAI" }, resolve);
      }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("timeout")), 3000)
      ),
    ]);

    if (!result) {
      setAIStatus("off", "AI unavailable");
      showKeyInput();
      return;
    }

    const { available, hasApiKey } = result;

    // Show key UI
    if (hasApiKey) {
      showKeySaved();
    } else {
      showKeyInput();
    }

    // Overall status — API key takes priority
    if (hasApiKey) {
      setAIStatus("on", "Gemini API active");
    } else if (available === "readily") {
      setAIStatus("on", "Gemini Nano active");
    } else if (available === "after-download" || available === "downloadable") {
      setAIStatus("download", "Nano model available to download");
      showDownloadButton();
    } else {
      setAIStatus("off", "No AI — add API key or enable Nano");
    }
  } catch (e) {
    setAIStatus("off", "AI check failed");
    showKeyInput();
  }
}

checkStatus();
