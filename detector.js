/**
 * LinkedIn BS Detector — v2
 *
 * Goals:
 * - Detect *formulaic/manipulative* LinkedIn patterns with fewer false positives
 * - Produce a single 0–10 score + detailed evidence (spans + context)
 * - Normalize for length, weight patterns, and add "human markers" to reduce score
 *
 * Notes:
 * - This is NOT an "AI detector". It's a "formula/slop detector".
 * - Regex patterns are compiled per-run to avoid shared lastIndex/state issues.
 */

const BSDetector = (() => {
  // ────────────────────────────────────────────────────────────────
  // Utilities
  // ────────────────────────────────────────────────────────────────

  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

  function wordCount(text) {
    const words = text.trim().match(/\S+/g);
    return words ? words.length : 0;
  }

  function sentenceCount(text) {
    // Simple heuristic: split on terminal punctuation.
    const s = text
      .split(/(?<=[.!?…])\s+/)
      .map((x) => x.trim())
      .filter(Boolean);
    return Math.max(1, s.length);
  }

  function getContext(text, start, end, radius = 45) {
    const s = Math.max(0, start - radius);
    const e = Math.min(text.length, end + radius);
    return text.slice(s, e).replace(/\s+/g, " ").trim();
  }

  function compileRegex(r) {
    // Recompile each run to avoid global regex mutation issues.
    return new RegExp(r.source, r.flags);
  }

  function collectRegexHits(text, regex) {
    const r = compileRegex(regex);
    const hits = [];
    let m;
    while ((m = r.exec(text)) !== null) {
      const start = m.index;
      const end = m.index + (m[0]?.length ?? 0);
      hits.push({
        match: m[0],
        start,
        end,
        context: getContext(text, start, end),
      });
      // guard against zero-length loops
      if (r.lastIndex === m.index) r.lastIndex++;
    }
    return hits;
  }

  // ────────────────────────────────────────────────────────────────
  // Pattern definitions (weighted + severity tiers)
  // ────────────────────────────────────────────────────────────────

  /**
   * severity:
   * - "hard": high confidence manipulation (comment gate, DM gate, follow bait)
   * - "medium": formulaic/meta narration
   * - "soft": rhetorical scaffolding / style tropes
   */
  const PATTERNS = [
    {
      id: "false-insider",
      name: "False Insider",
      severity: "medium",
      weight: 1.5,
      description: "Pretending to reveal a 'secret' that isn't secret",
      matchers: [
        /nobody\s+(?:ever\s+)?(?:tells|told)\s+you\s+(?:about|that)\b/gi,
        /\bno\s*one\s+(?:ever\s+)?talks?\s+about\b/gi,
        /\bhere'?s?\s+what\s+(?:they|no\s*one|nobody)\s+(?:don'?t|won'?t|doesn'?t)\s+(?:want\s+you\s+to\s+)?(?:know|tell|say|mention)\b/gi,
        /\b(?:the\s+)?(?:secret|truth)\s+(?:about|that)\b/gi,
        /\bwhat\s+(?:most|many)\s+people\s+(?:don'?t|won'?t|never)\s+(?:realize|understand|know|see)\b/gi,
        /\blet\s+you\s+in\s+on\s+(?:a\s+)?(?:little\s+)?secret\b/gi,
        /\b(?:unpopular|hot)\s+(?:opinion|take)\s*:/gi,
      ],
      capPerPattern: 3,
    },
    {
      id: "performative-observation",
      name: "Performative Observation",
      severity: "medium",
      weight: 1.25,
      description: "Sweeping claims about groups to position superiority",
      matchers: [
        /\b(?:most|many|too\s+many)\s+(?:\w+\s+)?(?:marketers?|founders?|leaders?|teams?|companies|people|professionals?|managers?|ceos?|entrepreneurs?|developers?|engineers?|designers?|creators?|builders?)\s+(?:do|get|make|have|fail|struggle|miss|don'?t|are\s+doing)\b/gi,
        /\bi'?ve\s+seen\s+(?:too\s+many|countless|hundreds?\s+of|dozens?\s+of)\b/gi,
        /\b(?:the\s+)?(?:biggest|most\s+common|number\s+one|#1)\s+mistake\s+(?:i\s+see|people\s+make|most)\b/gi,
      ],
      capPerPattern: 3,
    },
    {
      id: "noticing-verbs",
      name: "Noticing Verbs",
      severity: "soft",
      weight: 0.75,
      description: "Announcing your observation instead of making it",
      matchers: [
        /\bi\s+(?:see|notice|observe)\s+this\s+(?:all\s+the\s+time|constantly|everywhere|daily|weekly|every\s+day)\b/gi,
        /\bsomething\s+i'?ve\s+(?:been\s+)?(?:noticing|observing|seeing|watching)\b/gi,
        /\bi\s+(?:can'?t\s+stop|keep)\s+(?:thinking|noticing|seeing|observing)\b/gi,
      ],
      capPerPattern: 2,
    },
    {
      id: "self-referential-simplicity",
      name: "Self-Referential Simplicity",
      severity: "soft",
      weight: 0.75,
      description: "Calling something simple instead of being simple",
      matchers: [
        /\bthe\s+(?:answer|solution|fix|key|secret|goal|idea|concept|formula|trick|hack)\s+is\s+(?:actually\s+)?(?:simple|straightforward|obvious|clear|easy)\b/gi,
        /\bit'?s\s+(?:actually\s+)?(?:simpler|easier|more\s+straightforward)\s+than\s+(?:you\s+think|it\s+(?:sounds|looks|seems))\b/gi,
        /\blet\s+me\s+(?:simplify|break)\s+(?:this|it)\s+down\b/gi,
      ],
      capPerPattern: 2,
    },
    {
      id: "meta-narration",
      name: "Meta-Narration",
      severity: "medium",
      weight: 1.25,
      description: "Narrating what you're about to say instead of saying it",
      matchers: [
        /\bbefore\s+you\s+(?:scroll|swipe|skip|leave|move\s+on|click\s+away)\b/gi,
        /\bstay\s+with\s+me\b/gi,
        /\bhear\s+me\s+out\b/gi,
        /\bi'?m\s+about\s+to\s+(?:tell|show|share|reveal|explain)\b/gi,
        /\bhere'?s?\s+(?:why|what|how)\s+(?:this|it|that)\s+matters?\b/gi,
        /\bread\s+(?:this|that)\s+(?:again|twice|carefully)\b/gi,
        /\blet\s+that\s+sink\s+in\b/gi,
        /\bstop\s+(?:scrolling|what\s+you'?re\s+doing|everything)\b/gi,
        /\bthis\s+(?:is\s+(?:the\s+part|where)|might\s+(?:surprise|shock|change))\b/gi,
      ],
      capPerPattern: 3,
    },
    {
      id: "resume-authority",
      name: "Resume Authority",
      severity: "soft",
      weight: 0.9,
      description: "Citing bio as argument",
      matchers: [
        /\bi'?ve\s+(?:spent|dedicated|devoted)\s+(?:\d+\+?\s+)?(?:years?|decades?)\s+(?:studying|working|building|researching)\b/gi,
        /\bafter\s+(?:\d+\+?\s+)?(?:years?|decades?)\s+(?:of\s+)?(?:experience|working|building|leading)\b/gi,
        /\bwith\s+(?:over|more\s+than|nearly)\s+(?:\d+\+?\s+)?(?:years?|decades?)\s+(?:of\s+)?(?:experience|expertise)\b/gi,
      ],
      capPerPattern: 2,
    },

    // Engagement bait is split into HARD and SOFT buckets
    {
      id: "engagement-bait-hard",
      name: "Engagement Bait (Hard)",
      severity: "hard",
      weight: 3.0,
      description: "Comment/DM/follow gates, algorithm gaming",
      matchers: [
        /\bcomment\s+["']?\w+["']?\s+(?:and|&)\s+i'?ll\s+(?:send|share|dm|give)\b/gi,
        /\b(?:dm|message)\s+me\s+(?:for|if|and\s+i'?ll)\b/gi,
        /\bfollow\s+(?:me|along)\s+(?:for|to)\b/gi,
        /\btag\s+someone\s+who\b/gi,
        /\bsave\s+this\b/gi,
        /\bbookmark\s+this\b/gi,
      ],
      capPerPattern: 4,
    },
    {
      id: "engagement-bait-soft",
      name: "Engagement CTA (Soft)",
      severity: "soft",
      weight: 0.35,
      description: "Light CTA like 'what do you think?' (often sincere)",
      matchers: [
        /\bwhat\s+do\s+you\s+think\??\b/gi,
        /\blet\s+me\s+know\s+(?:in\s+the\s+comments?|below)?\b/gi,
        /\bshare\s+your\s+(?:thoughts?|experience|take)\b/gi,
      ],
      capPerPattern: 2,
    },

    {
      id: "humble-brag",
      name: "Humble Brag",
      severity: "medium",
      weight: 1.25,
      description: "The classic 'thrilled to announce' disguised as humility",
      matchers: [
        /\bi'?m\s+(?:thrilled|excited|honored|humbled|proud|delighted|grateful|blessed|beyond\s+(?:thrilled|excited|grateful))\s+to\s+(?:share|announce|reveal|say|let\s+you\s+know)\b/gi,
        /\b(?:thrilled|excited|honored|humbled|proud|delighted|grateful)\s+to\s+(?:be\s+)?(?:joining|starting|launching|announcing|sharing)\b/gi,
        /\b(?:big|exciting|huge|major|incredible)\s+(?:news|announcement|update|milestone)\b/gi,
        /\b(?:dream\s+(?:job|role|company|opportunity)|pinch\s+me)\b/gi,
        /\b(?:can'?t\s+believe|still\s+can'?t\s+believe|surreal)\s+(?:i'?m|that|this|it)\b/gi,
        /\bnever\s+(?:in\s+)?(?:a\s+)?(?:my\s+)?(?:million|wildest)\s+(?:years?|dreams?)\b/gi,
      ],
      capPerPattern: 3,
    },
    {
      id: "hypophora",
      name: "Hypophora",
      severity: "soft",
      weight: 0.75,
      description: "Rhetorical questions used as structural crutches",
      matchers: [
        /\b(?:so\s+)?what\s+(?:happened|changed|went\s+wrong|does\s+this\s+mean|can\s+you\s+do|should\s+you\s+do|'?s\s+the\s+(?:point|lesson|takeaway|answer|result|solution))\?\s*/gi,
        /\b(?:want\s+to\s+know|guess)\s+(?:what|the\s+(?:best|worst)\s+part)\?/gi,
        /\b(?:so\s+)?why\s+(?:does\s+this|does\s+it|should\s+you|am\s+i|do\s+i)\s+(?:matter|work|care)\?/gi,
        /\b(?:and|but|so)\s+(?:what|here'?s\s+what)\s+(?:did\s+i|do\s+(?:you|we))\s+(?:do|learn|find|discover)\?/gi,
      ],
      capPerPattern: 3,
    },
    {
      id: "fake-vulnerability",
      name: "Fake Vulnerability",
      severity: "medium",
      weight: 1.0,
      description: "Performed vulnerability to manufacture engagement",
      matchers: [
        /\bi\s+(?:was|'?m)\s+(?:scared|afraid|terrified|nervous|hesitant)\s+to\s+(?:post|share|say|write|admit)\s+this\b/gi,
        /\bthis\s+(?:might|may|could)\s+be\s+(?:controversial|unpopular|polarizing)\s+but\b/gi,
        /\bi\s+(?:almost\s+)?didn'?t\s+(?:post|share|publish)\s+this\b/gi,
        /\bi\s+(?:debated|hesitated|struggled)\s+(?:whether\s+to\s+)?(?:post|share|publish)(?:ing)?\s+this\b/gi,
        /\bhere\s+goes\s+nothing\b/gi,
        /\bi'?m\s+(?:going\s+to\s+)?(?:be\s+)?(?:brutally\s+)?honest\s+(?:with\s+you|here|for\s+a\s+(?:second|moment))\b/gi,
        /\bvulnerable\s+post\b/gi,
      ],
      capPerPattern: 3,
    },
    {
      id: "transformation-narrative",
      name: "Transformation Narrative",
      severity: "soft",
      weight: 0.75,
      description: "\"What started as X is now Y\" — vague origin-story arc",
      matchers: [
        /\bwhat\s+(?:began|started|was)\s+(?:as\s+)?(?:a\s+)?(?:simple|small|tiny|quick|little|humble|side)\b/gi,
        /\b(?:is\s+now|has\s+(?:become|turned\s+into|evolved\s+into|grown\s+into))\s+(?:something\s+)?(?:real|bigger|more|much\s+more|a\s+full)\b/gi,
        /\b(?:went|going)\s+from\s+(?:\w+\s+){0,3}to\s+(?:\w+\s+){0,3}(?:in\s+(?:just\s+)?\d+\s+(?:days?|weeks?|hours?|months?))\b/gi,
        /\bfrom\s+(?:zero|0|nothing|an?\s+idea|a\s+sketch|concept)\s+to\s+(?:\w+\s+){0,4}(?:in\s+(?:just\s+)?\d+)\b/gi,
        /\bbuilt\s+(?:an?\s+)?(?:\w+\s+)?(?:app|tool|product|saas|platform|mvp)\s+in\s+(?:just\s+)?\d+\s+(?:days?|weeks?|hours?)\b/gi,
      ],
      capPerPattern: 2,
    },

    {
      id: "not-x-its-y",
      name: "Not X, It's Y",
      severity: "medium",
      weight: 1.0,
      description: 'The "it’s not X, it’s Y" reframe',
      matchers: [
        /\bit'?s\s+not\s+(?:about\s+)?(?:\w+[\s,]*){1,5}[,;—-]\s*it'?s\s+(?:about\s+)?\b/gi,
        /\b(?:that'?s\s+not|this\s+isn'?t|it\s+isn'?t)\s+(?:a\s+)?(?:\w+[\s,]*){1,3}[.!?]\s*(?:that'?s|this\s+is|it'?s)\s+(?:a\s+)?\b/gi,
      ],
      capPerPattern: 2,
    },

    // Programmatic rhetoric patterns
    {
      id: "staccato",
      name: "Staccato Broetry",
      severity: "soft",
      weight: 0.9,
      description: "Repeated short, punctuated lines as cadence crutch",
      matchers: [],
      capPerPattern: 2,
      detect: (text) => detectStaccato(text),
    },
    {
      id: "anaphora",
      name: "Anaphora",
      severity: "soft",
      weight: 0.9,
      description: "3+ consecutive lines with the same starting bigram",
      matchers: [],
      capPerPattern: 2,
      detect: (text) => detectAnaphora(text),
    },

    // Surface tells (low weight, normalize by length)
    {
      id: "em-dash-overuse",
      name: "Em-Dash Overuse",
      severity: "soft",
      weight: 0.4,
      description: "High em-dash density relative to sentences",
      matchers: [],
      capPerPattern: 1,
      detect: (text) => detectEmDashOveruse(text),
    },
    {
      id: "emoji-number-lists",
      name: "Emoji Number Lists",
      severity: "soft",
      weight: 0.35,
      description: "1️⃣ 2️⃣ 3️⃣ bullet formatting",
      matchers: [],
      capPerPattern: 1,
      detect: (text) => detectEmojiNumberLists(text),
    },
    {
      id: "unicode-faux-bold",
      name: "Unicode Faux Bold",
      severity: "soft",
      weight: 0.35,
      description: "Mathematical bold unicode characters used as formatting",
      matchers: [],
      capPerPattern: 1,
      detect: (text) => detectUnicodeBold(text),
    },
  ];

  // ────────────────────────────────────────────────────────────────
  // Programmatic detectors (return span hits)
  // ────────────────────────────────────────────────────────────────

  function detectEmojiNumberLists(text) {
    const re =
      /[1-9]️⃣|🔟|[\u2776-\u277F]|[\u2780-\u2789]|[\u278A-\u2793]/g;
    const m = [...text.matchAll(re)];
    if (m.length >= 3) {
      // one aggregate hit; keep it simple
      return [
        {
          match: `${m.length} numbered emoji bullets`,
          start: 0,
          end: 0,
          context: "Detected multiple numbered emoji bullets.",
        },
      ];
    }
    return [];
  }

  function detectUnicodeBold(text) {
    const re =
      /[\u{1D400}-\u{1D433}\u{1D468}-\u{1D49B}\u{1D5D4}-\u{1D607}\u{1D63C}-\u{1D66F}\u{1D6A8}-\u{1D6E1}\u{1D756}-\u{1D78F}]/gu;
    const m = [...text.matchAll(re)];
    if (m.length >= 5) {
      return [
        {
          match: "Unicode faux-bold detected",
          start: m[0].index ?? 0,
          end: (m[0].index ?? 0) + 1,
          context: getContext(text, m[0].index ?? 0, (m[0].index ?? 0) + 1),
        },
      ];
    }
    return [];
  }

  function detectEmDashOveruse(text) {
    const em = [...text.matchAll(/—/g)];
    if (em.length < 2) return [];

    const sCount = sentenceCount(text);
    // more meaningful than words: em-dashes per sentence
    const ratio = em.length / sCount;

    // Thresholds tuned to be conservative:
    // - ratio >= 0.6 is pretty heavy (e.g., 6 em-dashes in 10 sentences)
    if (ratio >= 0.6) {
      return [
        {
          match: `${em.length} em-dashes / ${sCount} sentences`,
          start: em[0].index ?? 0,
          end: (em[0].index ?? 0) + 1,
          context: "High em-dash density relative to sentence count.",
        },
      ];
    }
    return [];
  }

  function lineOffsets(text) {
    // compute starting index of each non-empty line in original text
    const lines = text.split("\n");
    const offsets = [];
    let pos = 0;
    for (const line of lines) {
      offsets.push(pos);
      pos += line.length + 1; // +1 for '\n'
    }
    return { lines, offsets };
  }

  function detectStaccato(text) {
    const { lines, offsets } = lineOffsets(text);
    const nonEmptyIdx = lines
      .map((l, i) => ({ l, i }))
      .filter((x) => x.l.trim().length > 0);

    const hits = [];

    // Look for 4 short lines within a window of 6 non-empty lines (more conservative than 3/3).
    for (let i = 0; i < nonEmptyIdx.length; i++) {
      const window = nonEmptyIdx.slice(i, i + 6);
      if (window.length < 4) break;

      const shortPunctLines = window.filter(({ l }) => {
        const t = l.trim();
        const wc = t.split(/\s+/).filter(Boolean).length;
        const ends = /[.!?…]$/.test(t);
        const oneSentence = !/[;:]/.test(t); // reduce list-y false positives
        return wc >= 1 && wc <= 7 && ends && oneSentence;
      });

      if (shortPunctLines.length >= 4) {
        const first = shortPunctLines[0].i;
        const last = shortPunctLines[shortPunctLines.length - 1].i;
        const start = offsets[first];
        const end = offsets[last] + lines[last].length;

        hits.push({
          match: `Staccato run (${shortPunctLines.length} short lines)`,
          start,
          end,
          context: getContext(text, start, end),
        });

        i += 5; // skip ahead
      }
    }

    return hits;
  }

  function detectAnaphora(text) {
    const { lines, offsets } = lineOffsets(text);
    const nonEmpty = lines
      .map((l, i) => ({ line: l.trim(), i }))
      .filter((x) => x.line.length > 0);

    const hits = [];

    const getStartBigram = (line) =>
      line
        .split(/\s+/)
        .slice(0, 2)
        .join(" ")
        .toLowerCase()
        .replace(/[^a-z'\s]/g, "");

    for (let i = 0; i < nonEmpty.length - 2; i++) {
      const start = getStartBigram(nonEmpty[i].line);
      if (start.length < 3) continue;

      let run = 1;
      for (let j = i + 1; j < nonEmpty.length; j++) {
        if (getStartBigram(nonEmpty[j].line) === start) run++;
        else break;
      }

      if (run >= 3) {
        const firstLineIdx = nonEmpty[i].i;
        const lastLineIdx = nonEmpty[i + run - 1].i;
        const s = offsets[firstLineIdx];
        const e = offsets[lastLineIdx] + lines[lastLineIdx].length;

        hits.push({
          match: `Anaphora run ("${start}…") x${run}`,
          start: s,
          end: e,
          context: getContext(text, s, e),
        });

        i += run - 1;
      }
    }

    return hits;
  }

  // ────────────────────────────────────────────────────────────────
  // Human-marker (counter-signal) scoring
  // ────────────────────────────────────────────────────────────────

  function humanMarkers(text) {
    const markers = [];

    // Dates / times (rough)
    const dateHits = [...text.matchAll(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2}(?:,\s+\d{4})?\b/gi)];
    if (dateHits.length) markers.push({ id: "dates", strength: 0.6 });

    // Concrete numbers (not just "10x" but any digits)
    const nums = [...text.matchAll(/\b\d{2,}\b/g)];
    if (nums.length >= 2) markers.push({ id: "numbers", strength: 0.5 });

    // Proper nouns heuristic: Capitalized words not at sentence start (very rough)
    const proper = [...text.matchAll(/\b[A-Z][a-z]{2,}\b/g)];
    if (proper.length >= 6) markers.push({ id: "proper-nouns", strength: 0.35 });

    // First-person anecdote markers
    const anecdote = [...text.matchAll(/\b(i|my|we|our)\b/gi)];
    if (anecdote.length >= 6) markers.push({ id: "first-person", strength: 0.4 });

    // Quotes (actual dialogue)
    const quotes = [...text.matchAll(/[“"][^”"]+[”"]/g)];
    if (quotes.length >= 1) markers.push({ id: "quotes", strength: 0.35 });

    // Messiness: parentheses, dashes, ellipses (humans do this too; mild)
    const messy = [...text.matchAll(/\.\.\.|—|[\(\)]/g)];
    if (messy.length >= 6) markers.push({ id: "messy-formatting", strength: 0.15 });

    return markers;
  }

  function computeHumanDiscount(text) {
    const markers = humanMarkers(text);
    // Sum with diminishing returns
    let discount = 0;
    for (const m of markers) {
      discount += m.strength * (1 - discount); // saturating
    }
    // max 55% discount
    return { markers, discount: clamp(discount, 0, 0.55) };
  }

  // ────────────────────────────────────────────────────────────────
  // Scoring
  // ────────────────────────────────────────────────────────────────

  function severityMultiplier(severity) {
    switch (severity) {
      case "hard":
        return 1.0;
      case "medium":
        return 0.75;
      case "soft":
      default:
        return 0.5;
    }
  }

  function capHits(hits, cap) {
    if (!cap || hits.length <= cap) return hits;
    return hits.slice(0, cap);
  }

  function analyze(text) {
    if (!text || text.trim().length < 20) return null;

    const wc = wordCount(text);
    const sc = sentenceCount(text);

    const patternResults = [];
    let rawScore = 0;

    for (const p of PATTERNS) {
      let hits = [];

      for (const rx of p.matchers || []) {
        hits.push(...collectRegexHits(text, rx));
      }

      if (typeof p.detect === "function") {
        hits.push(...p.detect(text));
      }

      if (hits.length === 0) continue;

      hits = capHits(hits, p.capPerPattern);

      const sevMult = severityMultiplier(p.severity);

      // normalize by length so long posts don't automatically get punished
      // hitsNormalized: roughly 1.0 around 150 words
      const lenNorm = clamp(150 / Math.max(40, wc), 0.5, 1.5);

      // diminishing returns per pattern
      const hitValue = hits.reduce((sum, _h, idx) => sum + 1 / (1 + idx * 0.9), 0);

      const patternScore = p.weight * sevMult * hitValue * lenNorm;

      rawScore += patternScore;

      patternResults.push({
        id: p.id,
        name: p.name,
        severity: p.severity,
        description: p.description,
        weight: p.weight,
        count: hits.length,
        score: patternScore,
        hits,
      });
    }

    // Apply human-marker discount
    const { markers, discount } = computeHumanDiscount(text);
    const discountedScore = rawScore * (1 - discount);

    // Clamp to 0–10
    const finalScore = clamp(discountedScore, 0, 10);

    // Helpful rollups
    const bySeverity = patternResults.reduce(
      (acc, p) => {
        acc[p.severity] = (acc[p.severity] || 0) + p.score;
        return acc;
      },
      { hard: 0, medium: 0, soft: 0 }
    );

    // Sort most impactful patterns first
    patternResults.sort((a, b) => b.score - a.score);

    return {
      score: Math.round(finalScore * 10) / 10,
      wordCount: wc,
      sentenceCount: sc,
      rawScore: Math.round(rawScore * 100) / 100,
      discount: Math.round(discount * 100) / 100,
      humanMarkers: markers,
      severityBreakdown: {
        hard: Math.round(bySeverity.hard * 100) / 100,
        medium: Math.round(bySeverity.medium * 100) / 100,
        soft: Math.round(bySeverity.soft * 100) / 100,
      },
      patterns: patternResults,
      version: "2.0.0",
    };
  }

  // Optional: keep an async AI hook, but keep it separate from scoring.
  // If you do include an LLM, treat it as a *second opinion* not a truth source.
  async function analyzeWithAI(_text) {
    throw new Error("analyzeWithAI not included in v2. Keep LLM opinion separate.");
  }

  return { analyze, analyzeWithAI, PATTERNS };
})();