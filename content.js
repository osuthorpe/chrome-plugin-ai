/**
 * LinkedIn BS Detector — Content Script (v2)
 *
 * Finds posts via [data-testid="mainFeed"] and uses innerText
 * to extract post content. Badges are inserted directly into feed items.
 *
 * Two-tier detection:
 *   1 pattern  → "LIKELY BS" warning (post stays visible)
 *   2+ patterns → "BS DETECTED" (post collapsed)
 */

(() => {
  const SCAN_INTERVAL = 2500;
  const MIN_TEXT_LENGTH = 80;
  const BADGE_ATTR = "data-bs-scanned";

  // ── Emoji map for v2 pattern IDs ──────────────────────────────

  const PATTERN_EMOJI = {
    "false-insider": "1\uFE0F\u20E3",
    "performative-observation": "2\uFE0F\u20E3",
    "noticing-verbs": "3\uFE0F\u20E3",
    "self-referential-simplicity": "4\uFE0F\u20E3",
    "hypophora": "5\uFE0F\u20E3",
    "meta-narration": "\uD83D\uDCE2",
    "resume-authority": "7\uFE0F\u20E3",
    "engagement-bait-hard": "\uD83C\uDFA3",
    "engagement-bait-soft": "\uD83D\uDCAC",
    "humble-brag": "\uD83C\uDFBA",
    "fake-vulnerability": "\uD83E\uDD7A",
    "transformation-narrative": "\uD83E\uDD8B",
    "not-x-its-y": "\uD83D\uDD04",
    "staccato": "6\uFE0F\u20E3",
    "anaphora": "\uD83D\uDD01",
    "em-dash-overuse": "\u3030\uFE0F",
    "emoji-number-lists": "\uD83D\uDD22",
    "unicode-faux-bold": "\uD835\uDDD5",
  };

  function emojiFor(id) {
    return PATTERN_EMOJI[id] || "\u26A0\uFE0F";
  }

  // ── AI integration ──────────────────────────────────────────────

  let _aiAvailable = false;
  let _scanning = false;

  async function initAI() {
    try {
      const result = await Promise.race([
        new Promise((resolve) => {
          chrome.runtime.sendMessage({ type: "checkAI" }, resolve);
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("timeout")), 3000)
        ),
      ]);
      _aiAvailable = result && (result.available === "readily" || result.hasApiKey);
      console.log(
        "[BS Detector] AI status:", result?.available,
        "apiKey:", !!result?.hasApiKey,
        _aiAvailable ? "(active)" : "(inactive)"
      );
    } catch (e) {
      _aiAvailable = false;
      console.log("[BS Detector] AI check failed:", e.message);
    }
  }

  function buildAIPrompt(text) {
    return (
      "Analyze this LinkedIn post for formulaic rhetoric, engagement bait, " +
      "and lazy writing patterns. Rate BS from 0-10 (0=genuine, 10=peak slop). " +
      "Respond ONLY with JSON: {\"score\": N, \"reason\": \"brief explanation\"}\n\n" +
      "Post:\n\"\"\"\n" + text.slice(0, 2000) + "\n\"\"\""
    );
  }

  async function runAIAnalysis(text) {
    try {
      const prompt = buildAIPrompt(text);
      const result = await Promise.race([
        new Promise((resolve) => {
          chrome.runtime.sendMessage(
            { type: "analyzeWithAI", prompt },
            resolve
          );
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("AI timeout")), 15000)
        ),
      ]);
      if (!result || !result.success) return null;
      const match = result.response.match(/\{[\s\S]*?\}/);
      if (match) {
        const parsed = JSON.parse(match[0]);
        return {
          score: Math.max(0, Math.min(10, Number(parsed.score) || 0)),
          reason: String(parsed.reason || "").slice(0, 200),
        };
      }
    } catch (e) {
      console.log("[BS Detector] AI analysis failed:", e.message);
    }
    return null;
  }

  // ── Find feed items ─────────────────────────────────────────────

  function getFeedItems() {
    const feed = document.querySelector(
      '[data-testid="mainFeed"], [data-component-type="LazyColumn"]'
    );
    if (feed) {
      return Array.from(feed.children);
    }

    const main = document.querySelector("main, #workspace");
    if (main) {
      let best = main;
      let bestCount = 0;
      const walk = (el, depth) => {
        if (depth > 6) return;
        if (el.children.length > bestCount && el.children.length > 2) {
          best = el;
          bestCount = el.children.length;
        }
        for (const child of el.children) {
          walk(child, depth + 1);
        }
      };
      walk(main, 0);
      if (best !== main) {
        return Array.from(best.children);
      }
    }

    return [];
  }

  // ── Extract post text ───────────────────────────────────────────

  function extractPostText(feedItem) {
    let bestText = "";
    let bestEl = null;

    const ltrEls = feedItem.querySelectorAll('[dir="ltr"]');
    if (ltrEls.length > 0) {
      const fragments = [];
      for (const el of ltrEls) {
        const t = (el.innerText || "").trim();
        if (t.length > 10) fragments.push(t);
      }
      if (fragments.length > 0) {
        bestText = fragments.join("\n");
      }
    }

    if (bestText.length < MIN_TEXT_LENGTH) {
      const candidates = feedItem.querySelectorAll("div, span, p, article");
      for (const el of candidates) {
        const t = (el.innerText || "").trim();
        if (
          t.length > bestText.length &&
          t.length >= MIN_TEXT_LENGTH &&
          t.length < (feedItem.innerText || "").length * 0.9 &&
          t.split(/\n/).some((line) => line.trim().length > 40)
        ) {
          bestText = t;
          bestEl = el;
        }
      }
    }

    if (bestText.length < MIN_TEXT_LENGTH) {
      bestText = (feedItem.innerText || "").trim();
    }

    if (bestText.length < MIN_TEXT_LENGTH) return null;
    return { text: bestText.slice(0, 5000), element: bestEl || feedItem };
  }

  // ── Badge creation (no innerHTML — safe with Trusted Types) ─────

  function createBadge(analysis, level, aiResult) {
    const isWarn = level === "warn";
    const badge = document.createElement("div");
    badge.className = "bs-detector-badge" + (isWarn ? " bs-detector-badge-warn" : "");

    // Header row
    const header = document.createElement("div");
    header.className = "bs-detector-header";

    const label = document.createElement("span");
    label.className = "bs-detector-label" + (isWarn ? " bs-detector-label-warn" : "");
    label.textContent = isWarn ? "LIKELY BS" : "BS DETECTED";
    header.appendChild(label);

    // Score indicator — only show when >= 1 (rounded)
    const roundedScore = Math.round(analysis.score || 0);
    if (roundedScore >= 1) {
      const scoreTag = document.createElement("span");
      scoreTag.className = "bs-tag bs-tag-score";
      scoreTag.textContent = roundedScore + "/10";
      scoreTag.title = "BS score (0 = genuine, 10 = peak BS)";
      header.appendChild(scoreTag);
    }

    if (aiResult) {
      const aiTag = document.createElement("span");
      aiTag.className = "bs-tag bs-tag-ai";
      aiTag.textContent = "\uD83E\uDDE0 AI " + Math.round(aiResult.score) + "/10";
      aiTag.title = aiResult.reason || "AI analysis";
      header.appendChild(aiTag);
    }

    const tagsContainer = document.createElement("div");
    tagsContainer.className = "bs-tags";
    for (const p of analysis.patterns) {
      const tag = document.createElement("span");
      tag.className = "bs-tag";
      tag.title = p.description;
      tag.textContent = emojiFor(p.id) + " " + p.name;
      tagsContainer.appendChild(tag);
    }
    header.appendChild(tagsContainer);

    const toggle = document.createElement("span");
    toggle.className = "bs-detector-toggle";
    toggle.textContent = "\u25BC"; // ▼
    header.appendChild(toggle);

    // Details panel (hidden by default)
    const details = document.createElement("div");
    details.className = "bs-detector-details";
    details.style.display = "none";

    const list = document.createElement("ul");
    list.className = "bs-detector-patterns";

    for (const p of analysis.patterns) {
      const li = document.createElement("li");

      const emoji = document.createElement("span");
      emoji.className = "bs-pattern-emoji";
      emoji.textContent = emojiFor(p.id);
      li.appendChild(emoji);

      const name = document.createElement("span");
      name.className = "bs-pattern-name";
      name.textContent = p.name;
      li.appendChild(name);

      const count = document.createElement("span");
      count.className = "bs-pattern-count";
      count.textContent = p.count + "x";
      li.appendChild(count);

      const desc = document.createElement("div");
      desc.className = "bs-pattern-desc";
      desc.textContent = p.description;
      li.appendChild(desc);

      const examples = document.createElement("div");
      examples.className = "bs-pattern-examples";
      for (const h of p.hits.slice(0, 3)) {
        const code = document.createElement("code");
        code.textContent = '"' + (h.match || h.context || "").slice(0, 100) + '"';
        examples.appendChild(code);
      }
      li.appendChild(examples);

      list.appendChild(li);
    }
    details.appendChild(list);

    if (aiResult && aiResult.reason) {
      const aiOpinion = document.createElement("div");
      aiOpinion.className = "bs-detector-ai-opinion";
      const aiIcon = document.createElement("span");
      aiIcon.className = "bs-tag bs-tag-ai";
      aiIcon.textContent = "\uD83E\uDDE0 AI";
      aiOpinion.appendChild(aiIcon);
      const aiText = document.createElement("span");
      aiText.textContent = " " + aiResult.reason;
      aiOpinion.appendChild(aiText);
      details.appendChild(aiOpinion);
    }

    const disclaimer = document.createElement("p");
    disclaimer.className = "bs-detector-disclaimer";
    disclaimer.textContent =
      "These patterns \u2260 AI. But AI or not, it's lazy writing.";
    details.appendChild(disclaimer);

    // Toggle behavior
    header.addEventListener("click", () => {
      const open = details.style.display !== "none";
      details.style.display = open ? "none" : "block";
      toggle.textContent = open ? "\u25BC" : "\u25B2"; // ▼ / ▲
    });

    badge.appendChild(header);
    badge.appendChild(details);
    return badge;
  }

  // ── Warn a post (1 signal — post stays visible) ─────────────────

  function warnPost(item, analysis, aiResult) {
    console.log(
      "[BS Detector] WARNED (score " + analysis.score + ") " +
        analysis.patterns.length + " pattern:" +
        (aiResult ? " [AI " + aiResult.score + "/10]" : ""),
      analysis.patterns.map((p) => emojiFor(p.id) + " " + p.name).join(", ")
    );
    const badge = createBadge(analysis, "warn", aiResult);
    item.classList.add("bs-detector-warned");
    item.insertBefore(badge, item.firstChild);
  }

  // ── Flag a post with the badge + collapse (2+ signals) ─────────

  function flagPost(item, analysis, aiResult) {
    const totalHits = analysis.patterns.reduce((sum, p) => sum + p.count, 0);
    console.log(
      "[BS Detector] FLAGGED (score " + analysis.score + ") " +
        analysis.patterns.length + " patterns, " + totalHits + " hits:" +
        (aiResult ? " [AI " + aiResult.score + "/10]" : ""),
      analysis.patterns.map((p) => emojiFor(p.id) + " " + p.name).join(", ")
    );
    const badge = createBadge(analysis, null, aiResult);

    // Wrap original post content in a collapsible container
    const wrapper = document.createElement("div");
    wrapper.className = "bs-detector-post-wrapper";
    while (item.firstChild) {
      wrapper.appendChild(item.firstChild);
    }
    wrapper.style.display = "none";

    // "Show Post" / "Hide Post" toggle
    const revealBtn = document.createElement("button");
    revealBtn.className = "bs-detector-reveal-btn";
    revealBtn.textContent = "Show Post";
    revealBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const hidden = wrapper.style.display === "none";
      wrapper.style.display = hidden ? "" : "none";
      revealBtn.textContent = hidden ? "Hide Post" : "Show Post";
      item.classList.toggle("bs-detector-expanded", hidden);
    });
    badge.appendChild(revealBtn);

    item.classList.add("bs-detector-flagged");
    item.appendChild(badge);
    item.appendChild(wrapper);
  }

  // ── Scan loop ───────────────────────────────────────────────────

  async function scan() {
    if (_scanning) return;
    _scanning = true;

    try {
      const items = getFeedItems();
      let scanned = 0;
      let flagged = 0;

      for (const item of items) {
        if (item.hasAttribute(BADGE_ATTR)) continue;

        const rawText = (item.innerText || "").trim();
        if (rawText.length < MIN_TEXT_LENGTH) {
          item.setAttribute(BADGE_ATTR, "skip");
          continue;
        }

        const content = extractPostText(item);
        if (!content) {
          item.setAttribute(BADGE_ATTR, "notext");
          continue;
        }

        item.setAttribute(BADGE_ATTR, "scanning");
        scanned++;

        const analysis = BSDetector.analyze(content.text);

        // AI enhancement — only for posts regex already flagged
        let aiResult = null;
        if (_aiAvailable && analysis && analysis.patterns.length > 0) {
          aiResult = await runAIAnalysis(content.text);
        }

        item.setAttribute(BADGE_ATTR, "done");

        if (analysis && analysis.patterns.length >= 2) {
          flagged++;
          flagPost(item, analysis, aiResult);
        } else if (analysis && analysis.patterns.length === 1) {
          flagged++;
          warnPost(item, analysis, aiResult);
        }
      }

      if (scanned > 0) {
        console.log(
          "[BS Detector] Scanned " + scanned +
            " post(s), flagged " + flagged +
            " (total feed items: " + items.length + ")" +
            (_aiAvailable ? " [AI on]" : "")
        );
      }
    } finally {
      _scanning = false;
    }
  }

  // ── Debug: log what we can see ──────────────────────────────────

  function debugFeed() {
    console.log("[BS Detector] === DEBUG v2 (weighted scoring) ===");
    console.log("[BS Detector] BSDetector available:", typeof BSDetector !== "undefined");

    const feed = document.querySelector(
      '[data-testid="mainFeed"], [data-component-type="LazyColumn"]'
    );
    console.log("[BS Detector] Feed container found:", !!feed);
    if (feed) {
      console.log("[BS Detector] Feed children:", feed.children.length);
      Array.from(feed.children).slice(0, 8).forEach((child, i) => {
        const rawLen = (child.innerText || "").trim().length;
        if (rawLen < MIN_TEXT_LENGTH) {
          console.log("[BS Detector] Child " + i + " (" + rawLen + " chars): skipped (too short)");
          return;
        }
        const content = extractPostText(child);
        if (!content) {
          console.log("[BS Detector] Child " + i + ": no text extracted");
          return;
        }
        console.log(
          "[BS Detector] Child " + i + " extracted (" + content.text.length + " chars of " + rawLen + " raw):"
        );
        console.log("[BS Detector] >>> " + content.text.slice(0, 400));
        const test = BSDetector.analyze(content.text);
        console.log(
          "[BS Detector] Child " + i + " analysis:",
          test ? "score " + test.score + ", " + test.patterns.length + " patterns" : "null"
        );
        if (test && test.patterns.length > 0) {
          console.log(
            "[BS Detector] Child " + i + " DETECTED:",
            test.patterns.map((p) => emojiFor(p.id) + " " + p.name + " (" + p.score.toFixed(1) + ")").join(", ")
          );
        }
      });
    } else {
      const main = document.querySelector("main");
      console.log("[BS Detector] <main> found:", !!main);
    }
  }

  // ── Init ────────────────────────────────────────────────────────

  console.log("[BS Detector] v2 loaded (weighted scoring), waiting for LinkedIn to render...");

  initAI(); // check AI availability in background

  setTimeout(() => {
    debugFeed();
    scan();
  }, 3000);

  setInterval(() => scan(), SCAN_INTERVAL);

  const observer = new MutationObserver(() => {
    clearTimeout(observer._timer);
    observer._timer = setTimeout(() => scan(), 800);
  });
  observer.observe(document.body, { childList: true, subtree: true });
})();
