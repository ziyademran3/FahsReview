((root, factory) => {
  const csvUtils = typeof module === "object" && typeof module.exports === "object"
    ? require("./csv-utils.js")
    : root.FakeReviewCsvUtils;
  const batchCsv = typeof module === "object" && typeof module.exports === "object"
    ? require("./batch-csv.js")
    : root.FakeReviewBatchCsv;
  const api = factory(root, csvUtils, batchCsv);
  if (typeof module === "object" && typeof module.exports === "object") module.exports = api;
  if (root) root.FakeReviewApp = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (root, csvUtils, batchCsv) => {
  const {
    countWordsAdvisory,
    escapeHtml,
    isNonLatinText,
    initMobileNav,
    getApiBaseUrl: sharedGetApiBaseUrl,
    apiUrl: sharedApiUrl,
    DONUT_BORDERLINE_COLOR,
    formatBandBound,
  } = csvUtils || {};

  const DEFAULT_INPUT_CONFIG = {
    min_words: 5,
    max_words: 300,
    max_batch_reviews: 500,
    max_review_chars: 10000,
  };
  const inputConfig = {
    ...DEFAULT_INPUT_CONFIG,
    decision_threshold: null,
    borderline_low: null,
    borderline_high: null,
  };

  const isValidModelParams = (lo, threshold, hi) => (
    typeof lo === "number" && Number.isFinite(lo) &&
    typeof threshold === "number" && Number.isFinite(threshold) &&
    typeof hi === "number" && Number.isFinite(hi) &&
    0 <= lo && lo < threshold && threshold < hi && hi <= 1
  );

  const computeScaleLayout = (lo, threshold, hi) => {
    if (!isValidModelParams(lo, threshold, hi)) return null;
    const loPct = (lo * 100).toFixed(2);
    const boPct = ((hi - lo) * 100).toFixed(2);
    const hiPct = (hi * 100).toFixed(2);
    const hiWidthPct = ((1 - hi) * 100).toFixed(2);
    const threshPct = (threshold * 100).toFixed(2);
    return {
      loPct,
      boPct,
      hiPct,
      hiWidthPct,
      threshPct,
      gradient: `linear-gradient(90deg,#c9d3ff 0 ${loPct}%,#d1d5db ${loPct}% ${hiPct}%,#f9c2b9 ${hiPct}% 100%)`,
      loLabel: formatBandBound(lo),
      threshLabel: formatBandBound(threshold),
      hiLabel: formatBandBound(hi),
    };
  };

  const resolveModelParams = (responseData, config) => {
    const respThreshold = responseData && typeof responseData.threshold === "number" && Number.isFinite(responseData.threshold)
      ? responseData.threshold
      : null;
    const respLo = responseData && responseData.borderline_band && typeof responseData.borderline_band.lo === "number" && Number.isFinite(responseData.borderline_band.lo)
      ? responseData.borderline_band.lo
      : null;
    const respHi = responseData && responseData.borderline_band && typeof responseData.borderline_band.hi === "number" && Number.isFinite(responseData.borderline_band.hi)
      ? responseData.borderline_band.hi
      : null;

    const cfgThreshold = config && typeof config.decision_threshold === "number" && Number.isFinite(config.decision_threshold)
      ? config.decision_threshold
      : null;
    const cfgLo = config && typeof config.borderline_low === "number" && Number.isFinite(config.borderline_low)
      ? config.borderline_low
      : null;
    const cfgHi = config && typeof config.borderline_high === "number" && Number.isFinite(config.borderline_high)
      ? config.borderline_high
      : null;

    const threshold = respThreshold ?? cfgThreshold;
    const lo = respLo ?? cfgLo;
    const hi = respHi ?? cfgHi;
    return { threshold, lo, hi };
  };

  const DONUT_RADIUS = 60;
  const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;
  const DONUT_STROKE_WIDTH = 22;

  const computeSingleDonut = ({
    probabilityCg,
    classification,
    borderlineBand = null,
    threshold = null,
    radius = DONUT_RADIUS,
    strokeWidth = DONUT_STROKE_WIDTH,
  }) => {
    const C = 2 * Math.PI * radius;
    const score = Number.isFinite(probabilityCg) ? Math.max(0, Math.min(1, probabilityCg)) : 0.5;
    const probOr = 1 - score;
    const probCg = score;

    const lo = borderlineBand && Number.isFinite(borderlineBand.lo) ? borderlineBand.lo : inputConfig.borderline_low;
    const hi = borderlineBand && Number.isFinite(borderlineBand.hi) ? borderlineBand.hi : inputConfig.borderline_high;

    // Use API classification directly so it can never disagree with Review Results table
    // at boundaries (e.g. exactly lo and hi)
    const isBorderline = classification
      ? String(classification).toLowerCase() === "borderline"
      : (Number.isFinite(lo) && Number.isFinite(hi) ? (score >= lo && score <= hi) : false);

    let centerMain = "";
    let centerSub = "";
    let centerIsBorderline = isBorderline;

    if (isBorderline) {
      centerMain = "Borderline";
      centerSub = "Check manually";
    } else {
      const orDominant = probOr >= probCg;
      const dominantPct = Math.round((orDominant ? probOr : probCg) * 100);
      centerMain = `${dominantPct}%`;
      centerSub = orDominant ? "Original" : "AI-generated";
    }

    const orColor = "#0a2cf5";
    const cgColor = "#f2705e";

    const orPct = Math.round(probOr * 100);
    const cgPct = Math.round(probCg * 100);
    const ariaLabel = `Review verdict chart: ${orPct}% Original (OR), ${cgPct}% AI-generated (AI)${isBorderline ? ", Borderline - check manually" : ""}`;

    const slices = [];
    if (cgPct <= 0) {
      slices.push({ isFull: true, color: orColor, label: "Original (OR)", pct: 100, length: C });
    } else if (orPct <= 0) {
      slices.push({ isFull: true, color: cgColor, label: "AI-generated (AI)", pct: 100, length: C });
    } else {
      const lenOr = probOr * C;
      const lenCg = C - lenOr;
      slices.push({
        isFull: false,
        color: orColor,
        label: "Original (OR)",
        dasharray: `${lenOr} ${C}`,
        dashoffset: "0",
        length: lenOr,
        pct: orPct,
      });
      slices.push({
        isFull: false,
        color: cgColor,
        label: "AI-generated (AI)",
        dasharray: `${lenCg} ${C}`,
        dashoffset: `${-lenOr}`,
        length: lenCg,
        pct: cgPct,
      });
    }

    return {
      radius,
      strokeWidth,
      circumference: C,
      centerMain,
      centerSub,
      centerIsBorderline,
      slices,
      ariaLabel,
      probOr,
      probCg,
    };
  };

  const computeBatchDonut = ({
    total = 0,
    counts = { lower: 0, borderline: 0, higher: 0 },
    radius = DONUT_RADIUS,
    strokeWidth = DONUT_STROKE_WIDTH,
  }) => {
    const C = 2 * Math.PI * radius;
    const lowerCount = counts?.lower ?? 0;
    const boCount = counts?.borderline ?? 0;
    const hiCount = counts?.higher ?? 0;

    const lowerColor = "#0a2cf5";
    const boColor = DONUT_BORDERLINE_COLOR; // high contrast slate gray (contrast > 7:1 against white)
    const hiColor = "#f2705e";

    const centerMain = String(total);
    const centerSub = total === 1 ? "review" : "reviews";

    if (total <= 0) {
      return {
        radius,
        strokeWidth,
        circumference: C,
        total: 0,
        centerMain: "0",
        centerSub: "reviews",
        slices: [{ isEmpty: true, color: "#e5e7ef" }],
        ariaLabel: "Batch breakdown chart: 0 reviews analyzed",
      };
    }

    const loPct = Math.round((lowerCount / total) * 100);
    const boPct = Math.round((boCount / total) * 100);
    const hiPct = Math.round((hiCount / total) * 100);
    const ariaLabel = `Batch breakdown chart: ${lowerCount} Lower (${loPct}%), ${boCount} Borderline (${boPct}%), ${hiCount} Higher (${hiPct}%) of ${total} ${total === 1 ? "review" : "reviews"}`;

    if (lowerCount === total) {
      return {
        radius,
        strokeWidth,
        circumference: C,
        total,
        centerMain,
        centerSub,
        slices: [{ isFull: true, color: lowerColor, label: "Lower", count: total, pct: 100, length: C }],
        ariaLabel,
      };
    }
    if (boCount === total) {
      return {
        radius,
        strokeWidth,
        circumference: C,
        total,
        centerMain,
        centerSub,
        slices: [{ isFull: true, color: boColor, label: "Borderline", count: total, pct: 100, length: C }],
        ariaLabel,
      };
    }
    if (hiCount === total) {
      return {
        radius,
        strokeWidth,
        circumference: C,
        total,
        centerMain,
        centerSub,
        slices: [{ isFull: true, color: hiColor, label: "Higher", count: total, pct: 100, length: C }],
        ariaLabel,
      };
    }

    const activeSegments = [];
    if (lowerCount > 0) activeSegments.push({ key: "lower", count: lowerCount, color: lowerColor, label: "Lower", pct: loPct });
    if (boCount > 0) activeSegments.push({ key: "borderline", count: boCount, color: boColor, label: "Borderline", pct: boPct });
    if (hiCount > 0) activeSegments.push({ key: "higher", count: hiCount, color: hiColor, label: "Higher", pct: hiPct });

    const slices = [];
    let accumulatedLength = 0;

    activeSegments.forEach((seg, idx) => {
      const isLast = idx === activeSegments.length - 1;
      const segLength = isLast ? (C - accumulatedLength) : (seg.count / total) * C;
      slices.push({
        isFull: false,
        color: seg.color,
        label: seg.label,
        count: seg.count,
        pct: seg.pct,
        length: segLength,
        dasharray: `${segLength.toFixed(2)} ${(C - segLength).toFixed(2)}`,
        dashoffset: `${(-accumulatedLength).toFixed(2)}`,
      });
      accumulatedLength += segLength;
    });

    return {
      radius,
      strokeWidth,
      circumference: C,
      total,
      centerMain,
      centerSub,
      slices,
      ariaLabel,
    };
  };

  const renderDonutSvgString = (donutData) => {
    const { radius, strokeWidth, centerMain, centerSub, centerIsBorderline, slices, ariaLabel } = donutData;
    const size = (radius + strokeWidth) * 2;
    const center = size / 2;

    let paths = "";
    slices.forEach((s) => {
      if (s.isEmpty || s.isFull) {
        paths += `<circle cx="${center}" cy="${center}" r="${radius}" fill="none" stroke="${s.color}" stroke-width="${strokeWidth}" />`;
      } else {
        paths += `<circle cx="${center}" cy="${center}" r="${radius}" fill="none" stroke="${s.color}" stroke-width="${strokeWidth}" stroke-dasharray="${s.dasharray}" stroke-dashoffset="${s.dashoffset}" stroke-linecap="butt" transform="rotate(-90 ${center} ${center})" />`;
      }
    });

    let subLines = [];
    if (centerSub === "AI-generated" || centerSub === "AI-generated (AI)" || centerSub === "Computer-generated" || centerSub === "Computer-generated (CG)") {
      subLines = ["AI-", "generated"];
    } else if (centerSub === "Check manually") {
      subLines = ["Check", "manually"];
    } else if (Array.isArray(centerSub)) {
      subLines = centerSub;
    } else if (centerSub) {
      subLines = [centerSub];
    }

    const hasMultiSub = subLines.length > 1;
    let mainY;
    let mainSize;
    if (centerIsBorderline) {
      mainY = hasMultiSub ? (center - 6) : (center - 3);
      mainSize = "13";
    } else {
      mainY = hasMultiSub ? (center - 6) : (center - 2);
      mainSize = "28";
    }

    let subTextsSvg = "";
    if (hasMultiSub) {
      subTextsSvg = `
      <text x="${center}" y="${center + 8}" text-anchor="middle" font-size="10" font-weight="500" fill="#6b7280" font-family="'IBM Plex Sans',system-ui,sans-serif">${subLines[0]}</text>
      <text x="${center}" y="${center + 20}" text-anchor="middle" font-size="10" font-weight="500" fill="#6b7280" font-family="'IBM Plex Sans',system-ui,sans-serif">${subLines[1]}</text>`;
    } else if (subLines.length === 1) {
      const subY = center + 16;
      subTextsSvg = `
      <text x="${center}" y="${subY}" text-anchor="middle" font-size="11" font-weight="500" fill="#6b7280" font-family="'IBM Plex Sans',system-ui,sans-serif">${subLines[0]}</text>`;
    }

    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${ariaLabel}" style="display:block">
      <title>${escapeHtml(ariaLabel)}</title>
      ${paths}
      <text x="${center}" y="${mainY}" text-anchor="middle" font-size="${mainSize}" font-weight="700" fill="#1a1d3a" font-family="'Plus Jakarta Sans','IBM Plex Sans',system-ui,sans-serif">${centerMain}</text>${subTextsSvg}
    </svg>`;
  };

  const createResultTableRow = (row, doc = (typeof document !== "undefined" ? document : null), { onInspect = null } = {}) => {
    if (!doc || typeof doc.createElement !== "function") return null;
    const tr = doc.createElement("tr");

    // Col 1: #
    const tdIndex = doc.createElement("td");
    tdIndex.className = "col-num";
    tdIndex.textContent = String(row.index);
    tr.appendChild(tdIndex);

    // Col 2: Review (expandable button with textContent for security & accessibility)
    const tdReview = doc.createElement("td");
    const expandBtn = doc.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "review-expand-btn";
    expandBtn.setAttribute("aria-expanded", "false");
    expandBtn.setAttribute("aria-label", "Expand review text");
    expandBtn.textContent = row.text; // DOM textContent avoids any HTML injection
    if (typeof expandBtn.addEventListener === "function") {
      expandBtn.addEventListener("click", () => {
        const isExp = expandBtn.classList.toggle("expanded");
        expandBtn.setAttribute("aria-expanded", isExp ? "true" : "false");
        expandBtn.setAttribute("aria-label", isExp ? "Collapse review text" : "Expand review text");
      });
    }
    tdReview.appendChild(expandBtn);
    tr.appendChild(tdReview);

    // Col 3: Model Score
    const tdScore = doc.createElement("td");
    tdScore.className = "col-num";
    tdScore.textContent = typeof row.score === "number" ? row.score.toFixed(2) : "—";
    tr.appendChild(tdScore);

    // Col 4: OR %
    const tdOr = doc.createElement("td");
    tdOr.className = "col-num";
    tdOr.textContent = typeof row.score === "number" ? `${Math.round((1 - row.score) * 100)}%` : "—";
    tr.appendChild(tdOr);

    // Col 5: CG %
    const tdCg = doc.createElement("td");
    tdCg.className = "col-num";
    tdCg.textContent = typeof row.score === "number" ? `${Math.round(row.score * 100)}%` : "—";
    tr.appendChild(tdCg);

    // Col 6: Classification
    const tdClass = doc.createElement("td");
    const pill = doc.createElement("span");
    const pillClass = row.classification === "higher" ? "hi" : (row.classification === "borderline" ? "bo" : "lo");
    pill.className = `pill ${pillClass}`;
    pill.textContent = row.classification.charAt(0).toUpperCase() + row.classification.slice(1);
    tdClass.appendChild(pill);
    tr.appendChild(tdClass);

    if (typeof onInspect === "function") {
      const tdAction = doc.createElement("td");
      const inspectBtn = doc.createElement("button");
      inspectBtn.type = "button";
      inspectBtn.className = "btn btn-xs";
      inspectBtn.textContent = "Inspect";
      inspectBtn.setAttribute("aria-label", `Inspect signals for review ${row.index}`);
      if (typeof inspectBtn.addEventListener === "function") {
        inspectBtn.addEventListener("click", () => onInspect({
          text: row.text,
          score: row.score,
          classification: row.classification,
          triggerEl: inspectBtn,
        }));
      }
      tdAction.appendChild(inspectBtn);
      tr.appendChild(tdAction);
    }

    return tr;
  };

  const serializeMultipleBatchCsv = (rows) => {
    const headers = ["#", "Review", "Model Score", "Original (OR)", "AI-generated (AI)", "Classification"];
    const csvRows = [headers.join(",")];
    (rows || []).forEach(r => {
      let text = String(r.text ?? "");
      if (text.length > 0 && ["=", "+", "-", "@", "\t", "\r", "\n"].includes(text[0])) {
        text = "'" + text;
      }
      const escapedText = '"' + text.replace(/"/g, '""') + '"';
      const orPct = `${Math.round((1 - r.score) * 100)}%`;
      const cgPct = `${Math.round(r.score * 100)}%`;
      csvRows.push([r.index, escapedText, r.score.toFixed(2), orPct, cgPct, r.classification].join(","));
    });
    return csvRows.join("\n");
  };

  // Shared GSAP helpers (Phase 2 & Phase 3 refactoring)
  const setupDonutSweep = (donutSvg, gsapLib, { countCenter = false } = {}) => {
    if (!donutSvg) {
      return {
        maskCircle: null,
        donutTexts: [],
        canCountCenter: false,
        centerNumberText: null,
        centerSubTexts: [],
        centerSnapshot: null,
        cleanup: () => {},
      };
    }
    const sliceCircles = Array.from(donutSvg.querySelectorAll("circle"));
    let maskElement = null;
    let sliceGroup = null;
    let maskCircle = null;

    if (sliceCircles.length) {
      const firstCircle = sliceCircles[0];
      const cx = firstCircle.getAttribute("cx") || "82";
      const cy = firstCircle.getAttribute("cy") || "82";
      const r = parseFloat(firstCircle.getAttribute("r")) || DONUT_RADIUS;
      const sw = parseFloat(firstCircle.getAttribute("stroke-width")) || DONUT_STROKE_WIDTH;
      const circ = 2 * Math.PI * r;

      const maskId = "donut-sweep-mask-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
      const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
      const mask = document.createElementNS("http://www.w3.org/2000/svg", "mask");
      mask.setAttribute("id", maskId);
      mask.setAttribute("maskUnits", "userSpaceOnUse");

      maskCircle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      maskCircle.setAttribute("cx", cx);
      maskCircle.setAttribute("cy", cy);
      maskCircle.setAttribute("r", String(r));
      maskCircle.setAttribute("fill", "none");
      maskCircle.setAttribute("stroke", "#ffffff");
      maskCircle.setAttribute("stroke-width", String(sw + 4));
      maskCircle.setAttribute("stroke-linecap", "butt");
      maskCircle.setAttribute("stroke-dasharray", `${circ} ${circ}`);
      maskCircle.setAttribute("stroke-dashoffset", String(circ));
      maskCircle.setAttribute("transform", `rotate(-90 ${cx} ${cy})`);

      mask.appendChild(maskCircle);
      defs.appendChild(mask);
      donutSvg.insertBefore(defs, donutSvg.firstChild);
      maskElement = defs;

      // Wrap slice circles in a unrotated <g> so userSpaceOnUse mask starts at 12 o'clock in sync
      sliceGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
      donutSvg.insertBefore(sliceGroup, sliceCircles[0]);
      sliceCircles.forEach((c) => sliceGroup.appendChild(c));
      sliceGroup.setAttribute("mask", `url(#${maskId})`);
    }

    const donutTexts = Array.from(donutSvg.querySelectorAll("text"));
    const textSnapshots = donutTexts.map((el) => ({
      el,
      text: el.textContent,
      hasStyle: el.hasAttribute("style"),
      style: el.getAttribute("style"),
    }));

    const firstText = donutTexts[0] || null;
    const rawFirstText = firstText ? firstText.textContent.trim() : "";
    // Matches purely numeric or a percentage, e.g. "8", "82%", "12.5%"
    const match = countCenter ? rawFirstText.match(/^(\d+(?:\.\d+)?)(%?)$/) : null;
    const canCountCenter = Boolean(match);

    let centerSnapshot = null;
    let centerNumberText = null;
    let centerSubTexts = [];

    if (canCountCenter && firstText) {
      centerNumberText = firstText;
      centerSubTexts = donutTexts.slice(1);
      const targetVal = parseFloat(match[1]);
      const hasDecimals = match[1].includes(".");
      const decimals = hasDecimals ? match[1].split(".")[1].length : 0;
      const suffix = match[2] || "";

      centerSnapshot = {
        targetVal,
        decimals,
        suffix,
        originalText: textSnapshots[0].text,
      };

      // Set initial zero text for center number
      firstText.textContent = decimals > 0 ? (0).toFixed(decimals) + suffix : "0" + suffix;

      // Sub-label (e.g. "reviews") fades in with sweep; center number is visible immediately
      if (centerSubTexts.length && gsapLib) {
        gsapLib.set(centerSubTexts, { autoAlpha: 0 });
      }
    } else if (donutTexts.length && gsapLib) {
      // Non-numeric (e.g. "Borderline") or countCenter=false: hide all center texts until sweep ends
      gsapLib.set(donutTexts, { autoAlpha: 0 });
    }

    const cleanup = ({ restore = true } = {}) => {
      if (sliceGroup && sliceGroup.parentNode) {
        while (sliceGroup.firstChild) {
          donutSvg.insertBefore(sliceGroup.firstChild, sliceGroup);
        }
        sliceGroup.remove();
        sliceGroup = null;
      }
      if (maskElement && maskElement.parentNode) {
        maskElement.parentNode.removeChild(maskElement);
        maskElement = null;
      }
      if (donutTexts.length && gsapLib) {
        gsapLib.set(donutTexts, { clearProps: "opacity,visibility" });
      }
      if (restore) {
        textSnapshots.forEach(({ el, text, hasStyle, style }) => {
          if (!el) return;
          el.textContent = text;
          if (hasStyle && style !== null) {
            el.setAttribute("style", style);
          } else {
            el.removeAttribute("style");
          }
        });
      }
    };

    return {
      maskCircle,
      donutTexts,
      canCountCenter,
      centerNumberText,
      centerSubTexts,
      centerSnapshot,
      cleanup,
    };
  };

  const addCountUp = (timeline, { from = 0, to = 1, duration = 0.8, ease = "power2.out", onUpdate, onComplete }, position) => {
    const counter = { val: from };
    return timeline.to(counter, {
      val: to,
      duration,
      ease,
      onUpdate: () => {
        if (typeof onUpdate === "function") onUpdate(counter.val);
      },
      onComplete: () => {
        if (typeof onComplete === "function") onComplete();
      },
    }, position);
  };

  const addDonutCenterAnimation = (timeline, sweepInfo, position = "start+=0.2") => {
    if (!timeline || !sweepInfo) return;
    const { canCountCenter, centerNumberText, centerSubTexts, donutTexts, centerSnapshot } = sweepInfo;

    if (canCountCenter && centerNumberText && centerSnapshot) {
      const { targetVal, decimals, suffix } = centerSnapshot;

      // 1. Center number counts from 0 to total over ring sweep window (0.8s, power2.out)
      addCountUp(timeline, {
        from: 0,
        to: targetVal,
        duration: 0.8,
        ease: "power2.out",
        onUpdate: (val) => {
          centerNumberText.textContent = (decimals > 0 ? val.toFixed(decimals) : Math.round(val)) + suffix;
        },
        onComplete: () => {
          centerNumberText.textContent = centerSnapshot.originalText;
        },
      }, position);

      // 2. Sub-label ("reviews") fades in together with it (0.25s at position)
      if (centerSubTexts && centerSubTexts.length) {
        timeline.to(centerSubTexts, {
          autoAlpha: 1,
          duration: 0.25,
          ease: "power2.out",
        }, position);
      }
    } else if (donutTexts && donutTexts.length) {
      // Keep current fade-in near end of sweep for non-numeric labels such as "Borderline"
      timeline.to(donutTexts, {
        autoAlpha: 1,
        duration: 0.25,
        ease: "power2.out",
      }, "-=0.25");
    }
  };

  if (typeof document === "undefined") {
    return {
      DEFAULT_INPUT_CONFIG,
      escapeHtml,
      DONUT_RADIUS,
      DONUT_CIRCUMFERENCE,
      DONUT_STROKE_WIDTH,
      computeSingleDonut,
      computeBatchDonut,
      computeScaleLayout,
      resolveModelParams,
      renderDonutSvgString,
      createResultTableRow,
      serializeMultipleBatchCsv,
      setupDonutSweep,
      addCountUp,
      addDonutCenterAnimation,
      ...csvUtils,
    };
  }

  // Shell elements
  const navLinks = document.querySelectorAll(".side .nav");
  const navAnalyze = document.querySelector("#nav-analyze");
  const navCsvBatch = document.querySelector("#nav-csv-batch");
  const navHistory = document.querySelector("#nav-history");

  // GSAP animation setup (Phase 1, 2, 3 & 4)
  let singleAnalysisTl = null;
  let activeDonutCleanup = null;
  let multipleAnalysisTl = null;
  let csvAnalysisTl = null;
  let activeCsvDonutCleanup = null;
  let activeCsvTextSnapshots = null;
  let activeCsvSvgSnapshots = null;
  let activeCsvAnimatedHtmlElements = null;
  let isFirstPageLoad = true;
  let currentNavSection = null;
  let navigationTl = null;
  let activeNavCleanup = null;
  let tabSwitchTl = null;
  let activeTabCleanup = null;
  let batchCsvManager = null;
  const gsapInstance = typeof gsap !== "undefined" ? gsap : (typeof root !== "undefined" && root.gsap ? root.gsap : null);
  const clearAnimProps = (targets, props = "transform,opacity,visibility,transition") => {
    if (gsapInstance && targets) gsapInstance.set(targets, { clearProps: props });
  };

  const abortCsvAnimation = ({ restore = true } = {}) => {
    if (csvAnalysisTl) {
      csvAnalysisTl.kill();
      csvAnalysisTl = null;
    }
    if (typeof activeCsvDonutCleanup === "function") {
      activeCsvDonutCleanup({ restoreBg: restore });
      activeCsvDonutCleanup = null;
    }
    if (activeCsvTextSnapshots) {
      if (restore) {
        activeCsvTextSnapshots.forEach(({ el, text }) => {
          if (el) el.textContent = text;
        });
      }
      activeCsvTextSnapshots = null;
    }
    if (activeCsvSvgSnapshots) {
      if (restore) {
        activeCsvSvgSnapshots.forEach(({ el, hasStyle, style, hasTransform, transform }) => {
          if (!el) return;
          if (hasStyle && style !== null) {
            el.setAttribute("style", style);
          } else {
            el.removeAttribute("style");
          }
          if (hasTransform && transform !== null) {
            el.setAttribute("transform", transform);
          } else {
            el.removeAttribute("transform");
          }
          el.removeAttribute("data-svg-origin");
        });
      }
      activeCsvSvgSnapshots = null;
    }
    if (activeCsvAnimatedHtmlElements && activeCsvAnimatedHtmlElements.length) {
      clearAnimProps(activeCsvAnimatedHtmlElements);
      activeCsvAnimatedHtmlElements = null;
    }
  };

  const abortNavigationAnimation = ({ restore = true } = {}) => {
    if (activeNavCleanup) {
      activeNavCleanup({ restore });
      activeNavCleanup = null;
    }
    if (navigationTl) {
      navigationTl.kill();
      navigationTl = null;
    }
  };

  const abortTabSwitchAnimation = () => {
    if (activeTabCleanup) {
      activeTabCleanup();
      activeTabCleanup = null;
    }
    if (tabSwitchTl) {
      tabSwitchTl.kill();
      tabSwitchTl = null;
    }
  };

  const abortActiveAnalyses = () => {
    // 1. Single analysis: finish instantly so onComplete runs and writes final values & cleanups
    if (singleAnalysisTl) {
      const tl = singleAnalysisTl;
      singleAnalysisTl = null;
      tl.progress(1, false);
    }
    if (activeDonutCleanup) {
      activeDonutCleanup();
      activeDonutCleanup = null;
    }

    // 2. Multiple analysis: finish instantly so onComplete runs and writes final values & cleanups
    if (multipleAnalysisTl) {
      const tl = multipleAnalysisTl;
      multipleAnalysisTl = null;
      tl.progress(1, false);
    }

    // 3. Batch CSV: restore snapshots so no partial/stale values remain
    abortCsvAnimation({ restore: true });
  };

  const mm = (gsapInstance && typeof gsapInstance.matchMedia === "function") ? gsapInstance.matchMedia() : null;
  let isReducedMotionActive = false;

  if (mm) {
    mm.add({
      isReduced: "(prefers-reduced-motion: reduce)",
      isNormal: "(prefers-reduced-motion: no-preference)"
    }, (context) => {
      isReducedMotionActive = !!context.conditions.isReduced;
      return () => {
        abortActiveAnalyses();
        abortNavigationAnimation();
        abortTabSwitchAnimation();
      };
    });
  }

  const shouldReduceMotion = () => {
    if (isReducedMotionActive) return true;
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    }
    return false;
  };

  // Sections
  const analyzeSection = document.querySelector("#analyze-section");
  const csvBatchSection = document.querySelector("#csv-batch-section");
  const historySection = document.querySelector("#history-section");

  // Tab elements
  const tabSingle = document.querySelector("#tab-single");
  const tabMultiple = document.querySelector("#tab-multiple");
  const singleViewWrap = document.querySelector("#single-view-wrap");
  const multipleViewWrap = document.querySelector("#multiple-view-wrap");

  const setAnalysisTab = (tab, { animate = true } = {}) => {
    abortTabSwitchAnimation();

    const isMultiple = tab === "multiple";
    const incomingWrap = isMultiple ? multipleViewWrap : singleViewWrap;
    const outgoingWrap = isMultiple ? singleViewWrap : multipleViewWrap;
    const incomingTab = isMultiple ? tabMultiple : tabSingle;
    const outgoingTab = isMultiple ? tabSingle : tabMultiple;

    const isAlreadyActive =
      incomingTab &&
      incomingTab.classList.contains("on") &&
      incomingWrap &&
      incomingWrap.style.display === "flex";

    if (incomingTab) {
      incomingTab.classList.add("on");
      incomingTab.setAttribute("aria-selected", "true");
    }
    if (outgoingTab) {
      outgoingTab.classList.remove("on");
      outgoingTab.setAttribute("aria-selected", "false");
    }
    if (outgoingWrap) outgoingWrap.style.display = "none";
    if (incomingWrap) incomingWrap.style.display = "flex";

    if (isAlreadyActive) {
      return;
    }

    if (!animate || isFirstPageLoad || shouldReduceMotion() || !gsapInstance || !incomingWrap) {
      return;
    }

    const wrapStyle = incomingWrap.getAttribute("style");

    activeTabCleanup = () => {
      clearAnimProps(incomingWrap);
      if (wrapStyle !== null) {
        incomingWrap.setAttribute("style", wrapStyle);
      } else {
        incomingWrap.removeAttribute("style");
      }
    };

    try {
      gsapInstance.set(incomingWrap, { transition: "none" });
      tabSwitchTl = gsapInstance.timeline({
        defaults: { ease: "power2.out" },
        onComplete: () => {
          abortTabSwitchAnimation();
        },
      });

      tabSwitchTl.fromTo(
        incomingWrap,
        { autoAlpha: 0, y: 8 },
        { autoAlpha: 1, y: 0, duration: 0.25 }
      );
    } catch (err) {
      console.error("tabSwitchTl error:", err);
      abortTabSwitchAnimation();
    }
  };

  const scrollToTopOnNav = () => {
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      window.scrollTo({ top: 0, behavior: "auto" });
    }
  };

  if (tabSingle) {
    tabSingle.addEventListener("click", () => {
      if (window.location.hash === "#analyze" || window.location.hash === "") {
        setAnalysisTab("single", { animate: currentNavSection === analyzeSection && !isFirstPageLoad });
        scrollToTopOnNav();
      } else {
        window.location.hash = "#analyze";
      }
    });
  }
  if (tabMultiple) {
    tabMultiple.addEventListener("click", () => {
      if (window.location.hash === "#analyze-multiple") {
        setAnalysisTab("multiple", { animate: currentNavSection === analyzeSection && !isFirstPageLoad });
        scrollToTopOnNav();
      } else {
        window.location.hash = "#analyze-multiple";
      }
    });
  }

  // History elements & Manager
  const historyList = document.querySelector("#history-list");
  const clearHistoryBtn = document.querySelector("#clear-history-btn");
  const exportHistoryCsvBtn = document.querySelector("#export-history-csv-btn");
  const historyDetailCard = document.querySelector("#history-detail-card");
  const historyDetailTitle = document.querySelector("#history-detail-title");
  const historyDetailBody = document.querySelector("#history-detail-body");
  const historyDetailCloseBtn = document.querySelector("#history-detail-close-btn");

  let historyManager = { saveAuditToHistory: () => {}, renderHistory: () => {} };
  if (root.FakeReviewHistory) {
    historyManager = root.FakeReviewHistory.createHistoryManager({
      document,
      historyList,
      clearHistoryBtn,
      exportCsvBtn: exportHistoryCsvBtn,
      detailCard: historyDetailCard,
      detailTitle: historyDetailTitle,
      detailBody: historyDetailBody,
      detailCloseBtn: historyDetailCloseBtn,
      localStorage: root.localStorage,
      sessionStorage: root.sessionStorage,
      onBeforeRender: () => {
        abortNavigationAnimation({ restore: false });
      },
    });
  }
  const { saveAuditToHistory, renderHistory } = historyManager;

  // Navigation Hash Views
  const syncNavigationWithHash = () => {
    const hash = window.location.hash;
    navLinks.forEach((link) => {
      link.classList.remove("on", "active");
      link.removeAttribute("aria-current");
    });

    let incomingSection = null;
    let isHistory = false;

    if (hash === "#history") {
      document.title = "Audit History · FahsReview";
      if (analyzeSection) analyzeSection.hidden = true;
      if (csvBatchSection) csvBatchSection.hidden = true;
      if (historySection) {
        historySection.hidden = false;
        renderHistory();
        incomingSection = historySection;
        isHistory = true;
      }
      if (navHistory) {
        navHistory.classList.add("on", "active");
        navHistory.setAttribute("aria-current", "page");
      }
    } else if (hash === "#batch" || hash === "#csv-batch") {
      document.title = "Upload CSV · FahsReview";
      if (analyzeSection) analyzeSection.hidden = true;
      if (historySection) historySection.hidden = true;
      if (csvBatchSection) {
        csvBatchSection.hidden = false;
        incomingSection = csvBatchSection;
      }
      if (navCsvBatch) {
        navCsvBatch.classList.add("on", "active");
        navCsvBatch.setAttribute("aria-current", "page");
      }
    } else {
      document.title = "Analyze Reviews · FahsReview";
      if (csvBatchSection) csvBatchSection.hidden = true;
      if (historySection) historySection.hidden = true;
      if (analyzeSection) {
        analyzeSection.hidden = false;
        incomingSection = analyzeSection;
      }
      if (navAnalyze) {
        navAnalyze.classList.add("on", "active");
        navAnalyze.setAttribute("aria-current", "page");
      }
      const isSameSectionTabChange = (currentNavSection === analyzeSection && !isFirstPageLoad);
      if (hash === "#analyze-multiple" || hash.includes("tab=multiple")) {
        setAnalysisTab("multiple", { animate: isSameSectionTabChange });
      } else {
        setAnalysisTab("single", { animate: isSameSectionTabChange });
      }
    }

    if (isFirstPageLoad) {
      isFirstPageLoad = false;
      currentNavSection = incomingSection;
      return;
    }

    scrollToTopOnNav();

    if (currentNavSection === incomingSection) {
      return;
    }
    currentNavSection = incomingSection;

    // Abort running analysis animations and navigation transitions when switching between different sections
    abortActiveAnalyses();
    abortNavigationAnimation();

    if (!gsapInstance || shouldReduceMotion() || !incomingSection) {
      return;
    }

    const sectionStyle = incomingSection.getAttribute("style");
    const rows = isHistory && historyList
      ? Array.from(historyList.querySelectorAll("tr")).filter((r) => !r.classList.contains("history-empty-row")).slice(0, 15)
      : [];
    const rowSnapshots = rows.map((r) => ({ el: r, style: r.getAttribute("style") }));

    let countUpItems = [];
    const registerCountUp = (el, isFloat = false) => {
      if (!el) return;
      const text = el.textContent.trim();
      const num = isFloat ? parseFloat(text.replace(/,/g, "")) : parseInt(text.replace(/,/g, ""), 10);
      if (Number.isNaN(num)) return;
      const parts = isFloat ? text.split(".") : [];
      const decimals = isFloat ? (parts.length > 1 ? parts[1].length : 2) : 0;
      countUpItems.push({ el, originalText: el.textContent, target: num, decimals, hasComma: text.includes(",") });
      el.textContent = isFloat ? (0).toFixed(decimals) : "0";
    };
    if (isHistory) {
      // 1. KPI cards: "Audits saved" and "Reviews audited" (dates and captions stay static)
      registerCountUp(document.querySelector("#history-kpi-saved"));
      registerCountUp(document.querySelector("#history-kpi-reviews"));

      // 2. Table numeric cells for first 15 rows
      rows.forEach((tr) => {
        registerCountUp(tr.children[2]);
        for (const colIdx of [3, 4, 5]) {
          const td = tr.children[colIdx];
          if (td) registerCountUp(td.querySelector(".pill") || td);
        }
        registerCountUp(tr.children[6], true);
      });
    }

    activeNavCleanup = ({ restore = true } = {}) => {
      clearAnimProps([incomingSection, ...rows].filter(Boolean));
      if (sectionStyle !== null) {
        incomingSection.setAttribute("style", sectionStyle);
      } else {
        incomingSection.removeAttribute("style");
      }
      rowSnapshots.forEach(({ el, style }) => {
        if (!el) return;
        if (style !== null) el.setAttribute("style", style);
        else el.removeAttribute("style");
      });
      if (restore) {
        countUpItems.forEach(({ el, originalText }) => {
          if (el) el.textContent = originalText;
        });
      }
      countUpItems = [];
    };

    try {
      gsapInstance.set(incomingSection, { transition: "none" });
      navigationTl = gsapInstance.timeline({
        defaults: { ease: "power2.out" },
        onComplete: () => {
          abortNavigationAnimation({ restore: true });
        },
      });

      navigationTl.fromTo(
        incomingSection,
        { autoAlpha: 0, y: 8 },
        { autoAlpha: 1, y: 0, duration: 0.25 }
      );

      if (rows.length) {
        gsapInstance.set(rows, { transition: "none" });
        navigationTl.fromTo(
          rows,
          { autoAlpha: 0, y: 6 },
          { autoAlpha: 1, y: 0, duration: 0.25, stagger: 0.02 },
          0.05
        );
      }

      if (countUpItems.length) {
        const animObj = { progress: 0 };
        navigationTl.to(
          animObj,
          {
            progress: 1,
            duration: 0.6,
            ease: "power2.out",
            onUpdate: () => {
              const p = animObj.progress;
              countUpItems.forEach(({ el, target, decimals, hasComma }) => {
                if (!el) return;
                const v = target * p;
                if (decimals > 0) {
                  el.textContent = v.toFixed(decimals);
                } else {
                  const rounded = Math.round(v);
                  el.textContent = hasComma ? rounded.toLocaleString("en-US") : rounded.toString();
                }
              });
            },
          },
          0.05
        );
      }
    } catch (err) {
      console.error("navigationTl error:", err);
      abortNavigationAnimation({ restore: true });
    }
  };

  window.addEventListener("hashchange", syncNavigationWithHash);
  syncNavigationWithHash();

  // Mobile navigation drawer controls
  if (typeof initMobileNav === "function") {
    initMobileNav(document, typeof window !== "undefined" ? window : null);
  }

  // If page has no analyzeSection or review elements (e.g. standalone about.html), exit early
  const singleTextarea = document.querySelector("#single-review-text");
  if (!singleTextarea && !analyzeSection) return;

  // --- Load Config ---
  const singleWordCount = document.querySelector("#single-word-count");
  const multipleMeta = document.querySelector("#multiple-meta");
  const multipleTextarea = document.querySelector("#multiple-review-text");
  const fileDropSub = document.querySelector("#file-drop-sub");

  const updateWordCounts = () => {
    if (singleTextarea && singleWordCount) {
      const words = countWordsAdvisory ? countWordsAdvisory(singleTextarea.value) : singleTextarea.value.trim().split(/\s+/).filter(Boolean).length;
      singleWordCount.textContent = `${words} ${words === 1 ? "word" : "words"} · Reviews under ${inputConfig.min_words} or over ${inputConfig.max_words} words are not scored`;
    }
    if (multipleTextarea && multipleMeta) {
      const lines = multipleTextarea.value.split("\n").map(l => l.trim()).filter(Boolean);
      multipleMeta.textContent = `${lines.length} reviews detected · up to ${inputConfig.max_batch_reviews} reviews · each review ${inputConfig.min_words} to ${inputConfig.max_words} words`;
    }
  };

  const applyModelConfig = (params = resolveModelParams(null, inputConfig)) => {
    const { threshold, lo, hi } = params || {};
    const hasThreshold = typeof threshold === "number" && Number.isFinite(threshold);

    const singleThreshEl = document.querySelector("#single-threshold-val");
    const multipleThreshEl = document.querySelector("#multiple-kpi-threshold");
    const batchThreshEl = document.querySelector("#batch-kpi-threshold");
    if (singleThreshEl) singleThreshEl.textContent = hasThreshold ? `Model Score · threshold ${threshold.toFixed(2)}` : "Model Score · threshold —";
    if (multipleThreshEl) multipleThreshEl.textContent = hasThreshold ? `Threshold ${threshold.toFixed(2)}` : "Threshold —";
    if (batchThreshEl) batchThreshEl.textContent = hasThreshold ? `Threshold ${threshold.toFixed(2)}` : "Threshold —";

    const layout = computeScaleLayout(lo, threshold, hi);
    const singleScaleBar = document.querySelector("#single-scale-bar");
    const singleThresholdLine = document.querySelector("#single-threshold-line");
    const singleZoneLo = document.querySelector("#single-zone-lo");
    const singleZoneBo = document.querySelector("#single-zone-bo");
    const singleZoneHi = document.querySelector("#single-zone-hi");
    const singleTickLo = document.querySelector("#single-tick-lo");
    const singleTickThresh = document.querySelector("#single-tick-thresh");
    const singleTickHi = document.querySelector("#single-tick-hi");

    if (layout) {
      if (singleScaleBar) {
        singleScaleBar.style.background = layout.gradient;
        singleScaleBar.dataset.hasScale = "true";
        singleScaleBar.style.setProperty("--scale-lo-pct", `${layout.loPct}%`);
        singleScaleBar.style.setProperty("--scale-hi-pct", `${layout.hiPct}%`);
      }
      if (singleThresholdLine) {
        singleThresholdLine.style.left = `${layout.threshPct}%`;
        singleThresholdLine.style.display = "";
      }
      if (singleZoneLo) singleZoneLo.style.width = `${layout.loPct}%`;
      if (singleZoneBo) singleZoneBo.style.width = `${layout.boPct}%`;
      if (singleZoneHi) singleZoneHi.style.width = `${layout.hiWidthPct}%`;
      if (singleTickLo) {
        singleTickLo.hidden = false;
        singleTickLo.style.left = `${layout.loPct}%`;
        singleTickLo.textContent = layout.loLabel;
      }
      if (singleTickThresh) {
        singleTickThresh.hidden = false;
        singleTickThresh.style.left = `${layout.threshPct}%`;
        singleTickThresh.textContent = layout.threshLabel;
      }
      if (singleTickHi) {
        singleTickHi.hidden = false;
        singleTickHi.style.left = `${layout.hiPct}%`;
        singleTickHi.textContent = layout.hiLabel;
      }
      const singleScoreTicks = document.querySelector("#single-score-ticks");
      if (singleScoreTicks) {
        const threshNum = Number(layout.threshPct);
        const isCrowded = Math.abs(threshNum - Number(layout.loPct)) < 9 || Math.abs(Number(layout.hiPct) - threshNum) < 9;
        singleScoreTicks.classList.toggle("is-crowded", isCrowded);
      }
    } else {
      if (singleScaleBar) {
        singleScaleBar.style.background = "var(--border-input)";
        delete singleScaleBar.dataset.hasScale;
      }
      if (singleThresholdLine) singleThresholdLine.style.display = "none";
      if (singleZoneLo) singleZoneLo.style.width = "";
      if (singleZoneBo) singleZoneBo.style.width = "";
      if (singleZoneHi) singleZoneHi.style.width = "";
      if (singleTickLo) {
        singleTickLo.hidden = true;
        singleTickLo.textContent = "";
      }
      if (singleTickThresh) {
        singleTickThresh.hidden = true;
        singleTickThresh.textContent = "";
      }
      if (singleTickHi) {
        singleTickHi.hidden = true;
        singleTickHi.textContent = "";
      }
      const singleScoreTicks = document.querySelector("#single-score-ticks");
      if (singleScoreTicks) {
        singleScoreTicks.classList.remove("is-crowded");
      }
    }
  };

  const getApiBaseUrl = () => (
    typeof sharedGetApiBaseUrl === "function"
      ? sharedGetApiBaseUrl()
      : ""
  );
  const apiUrl = (path) => (
    typeof sharedApiUrl === "function"
      ? sharedApiUrl(path)
      : `${getApiBaseUrl()}${path}`
  );

  const loadInputConfig = async () => {
    try {
      const response = await fetch(apiUrl("/config"));
      if (response.ok) {
        const config = await response.json();
        for (const key of Object.keys(DEFAULT_INPUT_CONFIG)) {
          if (Number.isInteger(config[key]) && config[key] > 0) {
            inputConfig[key] = config[key];
          }
        }
        if (isValidModelParams(config.borderline_low, config.decision_threshold, config.borderline_high)) {
          inputConfig.decision_threshold = config.decision_threshold;
          inputConfig.borderline_low = config.borderline_low;
          inputConfig.borderline_high = config.borderline_high;
        }
      }
    } catch {
      Object.assign(inputConfig, DEFAULT_INPUT_CONFIG, {
        decision_threshold: null,
        borderline_low: null,
        borderline_high: null,
      });
    }
    updateWordCounts();
    applyModelConfig();
    if (fileDropSub) fileDropSub.textContent = `Supported format: .csv (up to 2 MB, max ${inputConfig.max_batch_reviews} reviews)`;
  };

  loadInputConfig();

  if (singleTextarea) singleTextarea.addEventListener("input", updateWordCounts);
  if (multipleTextarea) multipleTextarea.addEventListener("input", updateWordCounts);

  // --- Single Review Analysis ---
  const singleAnalyzeBtn = document.querySelector("#single-analyze-btn");
  const singleClearBtn = document.querySelector("#single-clear-btn");
  const singleInputError = document.querySelector("#single-input-error");
  const singleScoreVal = document.querySelector("#single-score-val");
  const singlePillVal = document.querySelector("#single-pill-val");
  const singleThresholdVal = document.querySelector("#single-threshold-val");
  const singleScorePin = document.querySelector("#single-score-pin");
  const verdictOrVal = document.querySelector("#verdict-or-val");
  const verdictCgVal = document.querySelector("#verdict-cg-val");
  const signalsOrContent = document.querySelector("#signals-or-content");
  const signalsOrCommon = document.querySelector("#signals-or-common");
  const signalsCgContent = document.querySelector("#signals-cg-content");
  const signalsCgCommon = document.querySelector("#signals-cg-common");

  const renderSignalsGroup = (container, signals, side) => {
    if (!container) return;
    container.innerHTML = "";
    const filtered = (signals || []).filter(sig => !String(sig.term || "").startsWith('chars "'));
    if (!filtered.length) {
      container.innerHTML = '<span class="muted" style="font-size:11px">No strong signals in this category.</span>';
      return;
    }
    const barClass = side === "cg" || side === "#f2705e" ? "signal-bar--cg" : "signal-bar--or";
    const maxStrength = Math.max(...filtered.map(s => s.strength || 0), 0.0001);
    filtered.forEach(sig => {
      const pct = Math.max(10, Math.min(100, Math.round((sig.strength / maxStrength) * 100)));
      const cleanTerm = String(sig.term || "").replace(/^word__/, "");
      const item = document.createElement("div");
      item.className = "signal-item";
      item.innerHTML = `<span class="signal-term">${escapeHtml(cleanTerm)}</span><span class="signal-track"><span class="signal-bar ${barClass}" style="width:${pct}%"></span></span>`;
      container.appendChild(item);
    });
  };

  let lastSingleCopySummary = "";
  const singleCopyBtn = document.querySelector("#single-copy-btn");
  if (singleCopyBtn) {
    singleCopyBtn.addEventListener("click", async () => {
      if (!lastSingleCopySummary) return;
      try {
        await navigator.clipboard.writeText(lastSingleCopySummary);
        singleCopyBtn.textContent = "Copied!";
        setTimeout(() => {
          singleCopyBtn.textContent = "Copy result";
        }, 2000);
      } catch {
        singleCopyBtn.textContent = "Copy failed";
        setTimeout(() => {
          singleCopyBtn.textContent = "Copy result";
        }, 2000);
      }
    });
  }

  const buildHighlightedReviewHtml = (text, data) => {
    const terms = [];
    const addTerms = (list, side) => {
      (list || []).forEach(sig => {
        const clean = String(sig.term || "").replace(/^word__/, "").trim();
        if (!clean || clean.startsWith("chars \"")) return;
        terms.push({ term: clean, side, strength: sig.strength || 0 });
      });
    };
    addTerms(data.signals_or, "or");
    addTerms(data.common_signals_or, "or");
    addTerms(data.signals_cg, "cg");
    addTerms(data.common_signals_cg, "cg");

    if (!terms.length) return "";

    // Prefer longer phrases first, then stronger signals
    terms.sort((a, b) => b.term.length - a.term.length || b.strength - a.strength);
    const matches = [];
    const occupied = [];
    const overlaps = (start, end) => occupied.some(([s, e]) => start < e && end > s);

    terms.forEach(({ term, side }) => {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
      const regex = new RegExp(`\\b${escaped}\\b`, "gi");
      let m;
      while ((m = regex.exec(text)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (!overlaps(start, end)) {
          occupied.push([start, end]);
          matches.push({ start, end, side });
        }
      }
    });

    if (!matches.length) return "";

    matches.sort((a, b) => a.start - b.start);
    let html = "";
    let cursor = 0;
    matches.forEach(({ start, end, side }) => {
      if (start > cursor) html += escapeHtml(text.slice(cursor, start));
      const markClass = side === "or" ? "signal-mark signal-mark--or" : "signal-mark signal-mark--cg";
      html += `<mark class="${markClass}">${escapeHtml(text.slice(start, end))}</mark>`;
      cursor = end;
    });
    if (cursor < text.length) html += escapeHtml(text.slice(cursor));
    return html;
  };

  const renderHighlightedReview = (text, data) => {
    const wrap = document.querySelector("#single-highlighted-wrap");
    const target = document.querySelector("#single-highlighted-text");
    if (!wrap || !target) return;

    const html = buildHighlightedReviewHtml(text, data);
    if (!html) {
      wrap.hidden = true;
      target.innerHTML = "";
      return;
    }
    target.innerHTML = html;
    wrap.hidden = false;
  };

  // --- Signals Inspector Modal (for Multiple & Batch CSV tables) ---
  const signalsCache = new Map();
  const signalsModal = document.querySelector("#signals-modal");
  const signalsModalCloseBtn = document.querySelector("#signals-modal-close-btn");
  const signalsModalMeta = document.querySelector("#signals-modal-meta");
  const signalsModalLoading = document.querySelector("#signals-modal-loading");
  const signalsModalError = document.querySelector("#signals-modal-error");
  const signalsModalContent = document.querySelector("#signals-modal-content");
  const signalsModalHighlighted = document.querySelector("#signals-modal-highlighted");
  const modalSignalsOrContent = document.querySelector("#modal-signals-or-content");
  const modalSignalsOrCommon = document.querySelector("#modal-signals-or-common");
  const modalSignalsCgContent = document.querySelector("#modal-signals-cg-content");
  const modalSignalsCgCommon = document.querySelector("#modal-signals-cg-common");
  let lastSignalsTriggerEl = null;

  const closeSignalsInspector = () => {
    if (!signalsModal) return;
    signalsModal.hidden = true;
    if (lastSignalsTriggerEl && typeof lastSignalsTriggerEl.focus === "function") {
      lastSignalsTriggerEl.focus();
    }
    lastSignalsTriggerEl = null;
  };

  if (signalsModalCloseBtn) {
    signalsModalCloseBtn.addEventListener("click", closeSignalsInspector);
  }
  if (signalsModal) {
    signalsModal.addEventListener("click", (e) => {
      if (e.target === signalsModal) closeSignalsInspector();
    });
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && signalsModal && !signalsModal.hidden) {
        closeSignalsInspector();
      }
    });
  }

  const renderModalSignalsPayload = (text, data) => {
    if (signalsModalHighlighted) {
      const html = buildHighlightedReviewHtml(text, data);
      signalsModalHighlighted.innerHTML = html || escapeHtml(text);
    }
    renderSignalsGroup(modalSignalsOrContent, data.signals_or, "#0a2cf5");
    renderSignalsGroup(modalSignalsOrCommon, data.common_signals_or, "#0a2cf5");
    renderSignalsGroup(modalSignalsCgContent, data.signals_cg, "#f2705e");
    renderSignalsGroup(modalSignalsCgCommon, data.common_signals_cg, "#f2705e");
    if (signalsModalContent) signalsModalContent.hidden = false;
  };

  const openSignalsInspector = async ({ text, score, classification, triggerEl = null }) => {
    if (!signalsModal || !text) return;
    lastSignalsTriggerEl = triggerEl;
    const clsLabel = classification ? (classification.charAt(0).toUpperCase() + classification.slice(1)) : "";
    const scoreStr = typeof score === "number" ? score.toFixed(2) : "—";
    if (signalsModalMeta) {
      signalsModalMeta.textContent = `Model Score: ${scoreStr}${clsLabel ? ` · ${clsLabel}` : ""}`;
    }
    if (signalsModalError) {
      signalsModalError.hidden = true;
      signalsModalError.textContent = "";
    }
    if (signalsModalContent) signalsModalContent.hidden = true;
    if (signalsModalLoading) signalsModalLoading.hidden = false;
    signalsModal.hidden = false;
    if (signalsModalCloseBtn && typeof signalsModalCloseBtn.focus === "function") {
      signalsModalCloseBtn.focus();
    }

    const cacheKey = text.trim();
    if (signalsCache.has(cacheKey)) {
      if (signalsModalLoading) signalsModalLoading.hidden = true;
      renderModalSignalsPayload(text, signalsCache.get(cacheKey));
      return;
    }

    try {
      const res = await fetch(apiUrl("/analyze"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || "Could not load signals for this review.");
      }
      const data = await res.json();
      signalsCache.set(cacheKey, data);
      if (signalsModalLoading) signalsModalLoading.hidden = true;
      renderModalSignalsPayload(text, data);
    } catch (err) {
      if (signalsModalLoading) signalsModalLoading.hidden = true;
      if (signalsModalError) {
        signalsModalError.hidden = false;
        signalsModalError.textContent = err?.message || "Could not load signals for this review.";
      }
    }
  };

  const executeSingleAnalysis = async () => {
    if (!singleTextarea) return;
    if (singleInputError) singleInputError.textContent = "";
    const text = singleTextarea.value.trim();
    if (!text) {
      if (singleInputError) singleInputError.textContent = "Please enter a review to analyze.";
      return;
    }
    const words = countWordsAdvisory ? countWordsAdvisory(text) : text.split(/\s+/).filter(Boolean).length;
    if (words < inputConfig.min_words) {
      if (singleInputError) singleInputError.textContent = `Review must contain at least ${inputConfig.min_words} words.`;
      return;
    }
    if (words > inputConfig.max_words) {
      if (singleInputError) singleInputError.textContent = `Review must contain no more than ${inputConfig.max_words} words.`;
      return;
    }

    if (isNonLatinText && isNonLatinText(text)) {
      if (singleInputError) singleInputError.textContent = "This tool supports English reviews only (non-Latin script detected).";
      return;
    }

    if (singleAnalyzeBtn) {
      singleAnalyzeBtn.disabled = true;
      singleAnalyzeBtn.setAttribute("aria-busy", "true");
      singleAnalyzeBtn.textContent = "Analyzing…";
    }

    try {
      const res = await fetch(apiUrl("/analyze"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || "Analysis request failed.");
      }
      const data = await res.json();
      const probCg = typeof data.probability_cg === "number" ? data.probability_cg : 0.5;
      const probOr = 1 - probCg;
      const resolved = resolveModelParams(data, inputConfig);
      const threshold = resolved.threshold;
      const classification = data.classification || (threshold !== null && probCg >= threshold ? "higher" : "lower");

      const targetCgPct = Math.round(probCg * 100);
      const targetOrPct = 100 - targetCgPct;

      // Kill previous analysis animation timeline before starting a new one (Correction 4)
      if (activeDonutCleanup) {
        activeDonutCleanup();
        activeDonutCleanup = null;
      }
      if (singleAnalysisTl) {
        singleAnalysisTl.kill();
        singleAnalysisTl = null;
      }

      const singleResultEmpty = document.querySelector("#single-result-empty");
      const singleResultContent = document.querySelector("#single-result-content");
      const singleVerdictCard = document.querySelector("#single-verdict-card");
      const singleInfluenceCard = document.querySelector("#single-influence-card");
      if (singleResultEmpty) singleResultEmpty.hidden = true;
      if (singleResultContent) singleResultContent.hidden = false;
      if (singleVerdictCard) singleVerdictCard.hidden = false;
      if (singleInfluenceCard) {
        singleInfluenceCard.hidden = false;
        singleInfluenceCard.open = false;
      }

      if (typeof window !== "undefined" && window.innerWidth <= 900) {
        const scrollTarget = singleVerdictCard || singleResultContent;
        if (scrollTarget && typeof scrollTarget.scrollIntoView === "function") {
          scrollTarget.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }

      const bandLo = resolved.lo;
      const bandHi = resolved.hi;
      applyModelConfig({ threshold, lo: bandLo, hi: bandHi });

      const clsLabel = classification.charAt(0).toUpperCase() + classification.slice(1);
      const thresholdSummary = threshold !== null ? threshold.toFixed(2) : "—";
      lastSingleCopySummary = `FahsReview Result: ${probCg.toFixed(2)} (${clsLabel}) | Original (OR): ${targetOrPct}% | AI-generated (AI): ${targetCgPct}% | Threshold: ${thresholdSummary}`;
      if (singleCopyBtn) {
        singleCopyBtn.hidden = false;
        singleCopyBtn.textContent = "Copy result";
      }

      const pillClass = classification === "higher" ? "hi" : classification === "borderline" ? "bo" : "lo";
      if (singlePillVal) {
        singlePillVal.className = "pill " + pillClass;
        singlePillVal.textContent = classification.charAt(0).toUpperCase() + classification.slice(1);
      }

      const singleDonutPane = document.querySelector("#single-donut-pane");
      if (singleDonutPane && computeSingleDonut && renderDonutSvgString) {
        const donutData = computeSingleDonut({
          probabilityCg: probCg,
          classification,
          borderlineBand: data.borderline_band,
          threshold,
        });
        singleDonutPane.innerHTML = renderDonutSvgString(donutData);
        singleDonutPane.setAttribute("aria-label", donutData.ariaLabel);
      }

      renderHighlightedReview(text, data);
      renderSignalsGroup(signalsOrContent, data.signals_or, "#0a2cf5");
      renderSignalsGroup(signalsOrCommon, data.common_signals_or, "#0a2cf5");
      renderSignalsGroup(signalsCgContent, data.signals_cg, "#f2705e");
      renderSignalsGroup(signalsCgCommon, data.common_signals_cg, "#f2705e");

      const pinPct = Math.min(100, Math.max(0, probCg * 100));
      const pinBorderColor = classification === "higher" ? "var(--pill-hi-text)" : classification === "borderline" ? "var(--pill-bo-text)" : "var(--primary)";
      if (singleScorePin) {
        singleScorePin.style.borderColor = pinBorderColor;
      }

      const donutSvg = singleDonutPane ? singleDonutPane.querySelector("svg") : null;

      const isHidden = analyzeSection && (analyzeSection.hidden || (singleViewWrap && singleViewWrap.style.display === "none"));
      if (!gsapInstance || shouldReduceMotion() || isHidden) {
        // Reduced motion or GSAP unavailable: set final state immediately with no animation (Correction 9)
        if (singleScoreVal) singleScoreVal.textContent = probCg.toFixed(2);
        if (verdictOrVal) verdictOrVal.textContent = `${targetOrPct}%`;
        if (verdictCgVal) verdictCgVal.textContent = `${targetCgPct}%`;
        if (singleScorePin) {
          singleScorePin.style.transition = "";
          singleScorePin.style.left = `${pinPct}%`;
          singleScorePin.style.transform = "";
        }
      } else {
        // Count-up initial display for verdict numbers (Phase 1b)
        if (verdictOrVal) verdictOrVal.textContent = "0%";
        if (verdictCgVal) verdictCgVal.textContent = "0%";

        // Measure track width before animating (Correction 2)
        const track = singleScorePin ? singleScorePin.parentElement : null;
        const trackWidth = track ? track.getBoundingClientRect().width : 0;
        const targetX = trackWidth > 0 ? (pinPct / 100) * trackWidth : 0;

        // Score pin setup: use transform x, not left (Correction 2)
        if (singleScorePin) {
          singleScorePin.style.transition = "none";
          singleScorePin.style.left = "0%";
          gsapInstance.set(singleScorePin, { x: 0 });
        }

        // Donut ring sweep mask setup (via shared setupDonutSweep with countCenter: true)
        const donutSweep = setupDonutSweep(donutSvg, gsapInstance, { countCenter: true });
        activeDonutCleanup = donutSweep.cleanup;

        // Set transition: "none" on every element GSAP animates at timeline start (Phase 1 review fix 1)
        const animatedElements = [
          singleResultContent,
          singlePillVal,
          singleScorePin,
          singleVerdictCard,
          singleInfluenceCard,
          ...(donutSvg ? [donutSvg] : []),
        ].filter(Boolean);
        gsapInstance.set(animatedElements, { transition: "none" });

        if (singleScoreVal) singleScoreVal.textContent = "0.00";

        singleAnalysisTl = gsapInstance.timeline({
          defaults: {
            ease: "power2.out",
            duration: 0.5,
          },
          onComplete: () => {
            // Set exact final formatted values on complete (Correction 5 & Phase 1b)
            if (singleScoreVal) singleScoreVal.textContent = probCg.toFixed(2);
            if (verdictOrVal) verdictOrVal.textContent = `${targetOrPct}%`;
            if (verdictCgVal) verdictCgVal.textContent = `${targetCgPct}%`;

            if (singleScorePin) {
              singleScorePin.style.left = `${pinPct}%`;
              clearAnimProps(singleScorePin, "transform,transition");
              singleScorePin.style.transition = "";
            }

            // Remove mask and restore exact pre-animation DOM on donut (Phase 1b)
            donutSweep.cleanup();
            activeDonutCleanup = null;

            // Clear props including transition on animated cards and svg (Phase 1 review fix 1)
            clearAnimProps([singleResultContent, singlePillVal, singleVerdictCard, singleInfluenceCard, donutSvg].filter(Boolean));
            singleAnalysisTl = null;
          },
        });

        // Entrance timeline: cards, count-up, pin glide, donut sweep, verdict count-up
        singleAnalysisTl
          .addLabel("start")
          .fromTo(singleResultContent,
            { autoAlpha: 0, y: 10 },
            { autoAlpha: 1, y: 0, duration: 0.4 },
            "start"
          )
          .fromTo(singlePillVal,
            { autoAlpha: 0, scale: 0.8 },
            { autoAlpha: 1, scale: 1, duration: 0.35, ease: "back.out(1.4)" },
            "start+=0.05"
          );

        addCountUp(singleAnalysisTl, {
          from: 0,
          to: probCg,
          duration: 0.55,
          ease: "power2.out",
          onUpdate: (val) => {
            if (singleScoreVal) singleScoreVal.textContent = val.toFixed(2);
          },
        }, "start");

        singleAnalysisTl
          .to(singleScorePin, {
            x: targetX,
            duration: 0.6,
            ease: "power2.out",
          }, "start")
          .fromTo(singleVerdictCard,
            { autoAlpha: 0, y: 10 },
            { autoAlpha: 1, y: 0, duration: 0.4 },
            "start+=0.05"
          );

        // Donut sweep: draw ring from empty (circ) to final (0), starts at start+=0.2, runs 0.8s (power2.out)
        if (donutSweep.maskCircle) {
          singleAnalysisTl.to(donutSweep.maskCircle, {
            attr: { "stroke-dashoffset": 0 },
            duration: 0.8,
            ease: "power2.out",
          }, "start+=0.2");
        }

        // Verdict count-up: count from 0% to target percentages, starts at start+=0.2, runs 0.8s (power2.out)
        addCountUp(singleAnalysisTl, {
          from: 0,
          to: 1,
          duration: 0.8,
          ease: "power2.out",
          onUpdate: (val) => {
            const curOr = Math.round(val * targetOrPct);
            const curCg = Math.round(val * targetCgPct);
            if (verdictOrVal) verdictOrVal.textContent = `${curOr}%`;
            if (verdictCgVal) verdictCgVal.textContent = `${curCg}%`;
          },
        }, "start+=0.2");

        // Donut center text: count-up if numeric %, or fade in near end if label ("Borderline")
        addDonutCenterAnimation(singleAnalysisTl, donutSweep, "start+=0.2");

        singleAnalysisTl.fromTo(singleInfluenceCard,
          { autoAlpha: 0, y: 10 },
          { autoAlpha: 1, y: 0, duration: 0.35 },
          "-=0.15"
        );
      }

      saveAuditToHistory({
        id: "audit_" + Date.now(),
        type: "single",
        date: new Date().toISOString(),
        total_reviews: 1,
        lower_count: classification === "lower" ? 1 : 0,
        borderline_count: classification === "borderline" ? 1 : 0,
        higher_count: classification === "higher" ? 1 : 0,
        model_score_summary: {
          threshold,
          min_score: probCg,
          max_score: probCg,
          mean_score: probCg,
        },
        model_version: "B1",
        classification_mode: "three_category",
      });
    } catch (err) {
      const msg = (err && err.message && err.message.includes("unsupported script"))
        ? "This tool supports English reviews only (non-Latin script detected)."
        : (err?.message || "Analysis request failed.");
      if (singleInputError) singleInputError.textContent = msg;
    } finally {
      if (singleAnalyzeBtn) {
        singleAnalyzeBtn.disabled = false;
        singleAnalyzeBtn.removeAttribute("aria-busy");
        singleAnalyzeBtn.textContent = "Analyze review";
      }
    }
  };

  const resetSingleState = () => {
    if (singleTextarea) singleTextarea.value = "";
    if (singleInputError) singleInputError.textContent = "";
    updateWordCounts();
    const singleResultEmpty = document.querySelector("#single-result-empty");
    const singleResultContent = document.querySelector("#single-result-content");
    const singleVerdictCard = document.querySelector("#single-verdict-card");
    const singleInfluenceCard = document.querySelector("#single-influence-card");
    if (singleResultEmpty) singleResultEmpty.hidden = false;
    if (singleResultContent) singleResultContent.hidden = true;
    if (singleVerdictCard) singleVerdictCard.hidden = true;
    if (singleInfluenceCard) {
      singleInfluenceCard.hidden = true;
      singleInfluenceCard.open = false;
    }
    if (singleScoreVal) singleScoreVal.textContent = "";
    if (singlePillVal) singlePillVal.textContent = "";
    if (verdictOrVal) verdictOrVal.textContent = "";
    if (verdictCgVal) verdictCgVal.textContent = "";
    const singleDonutPane = document.querySelector("#single-donut-pane");
    if (singleDonutPane) singleDonutPane.innerHTML = "";
    if (signalsOrContent) signalsOrContent.innerHTML = "";
    if (signalsOrCommon) signalsOrCommon.innerHTML = "";
    if (signalsCgContent) signalsCgContent.innerHTML = "";
    if (signalsCgCommon) signalsCgCommon.innerHTML = "";
    const highlightWrap = document.querySelector("#single-highlighted-wrap");
    const highlightText = document.querySelector("#single-highlighted-text");
    if (highlightWrap) highlightWrap.hidden = true;
    if (highlightText) highlightText.innerHTML = "";
    lastSingleCopySummary = "";
    if (singleCopyBtn) {
      singleCopyBtn.hidden = true;
      singleCopyBtn.textContent = "Copy result";
    }
  };

  if (singleAnalyzeBtn) singleAnalyzeBtn.addEventListener("click", executeSingleAnalysis);
  if (singleClearBtn) singleClearBtn.addEventListener("click", resetSingleState);

  const SAMPLE_REVIEWS = {
    human: "Love these socks! Super comfy and thick, my feet stay warm all day at work. Already ordered two more pairs in black.",
    ai: "This exceptional wireless speaker delivers an unparalleled audio experience with rich, immersive soundscapes and effortless connectivity. Crafted with sleek modern aesthetics, it seamlessly elevates any living space while offering remarkable battery longevity.",
    batch: [
      "Love these socks! Super comfy and thick, my feet stay warm all day at work. Already ordered two more pairs in black.",
      "Fits great on my Pixel 8. Buttons are clicky and the matte back doesnt show fingerprints.",
      "This exceptional wireless speaker delivers an unparalleled audio experience with rich, immersive soundscapes and effortless connectivity. Crafted with sleek modern aesthetics, it seamlessly elevates any living space while offering remarkable battery longevity.",
      "This exceptional wireless speaker delivers an unparalleled audio experience with rich, immersive soundscapes and effortless connectivity. Crafted with sleek modern aesthetics, it seamlessly elevates any living space while offering remarkable battery longevity.",
      "This remarkable kitchen appliance combines exceptional durability with sleek contemporary aesthetics, effortlessly elevating your daily culinary routine. Engineered with precision craftsmanship, it consistently delivers outstanding performance and unparalleled convenience.",
    ].join("\n"),
  };

  const singleSampleHumanBtn = document.querySelector("#single-sample-human-btn");
  const singleSampleAiBtn = document.querySelector("#single-sample-ai-btn");
  const multipleSampleBtn = document.querySelector("#multiple-sample-btn");

  const loadSingleSample = (sampleText) => {
    if (!singleTextarea) return;
    singleTextarea.value = sampleText;
    if (singleInputError) singleInputError.textContent = "";
    updateWordCounts();
    if (typeof singleTextarea.focus === "function") singleTextarea.focus();
  };

  if (singleSampleHumanBtn) {
    singleSampleHumanBtn.addEventListener("click", () => loadSingleSample(SAMPLE_REVIEWS.human));
  }
  if (singleSampleAiBtn) {
    singleSampleAiBtn.addEventListener("click", () => loadSingleSample(SAMPLE_REVIEWS.ai));
  }
  if (multipleSampleBtn && multipleTextarea) {
    multipleSampleBtn.addEventListener("click", () => {
      multipleTextarea.value = SAMPLE_REVIEWS.batch;
      if (multipleInputError) multipleInputError.textContent = "";
      updateWordCounts();
      if (typeof multipleTextarea.focus === "function") multipleTextarea.focus();
    });
  }



  // --- Multiple Reviews Analysis ---
  const multipleAnalyzeBtn = document.querySelector("#multiple-analyze-btn");
  const multipleClearBtn = document.querySelector("#multiple-clear-btn");
  const multipleDedupCheckbox = document.querySelector("#multiple-dedup-checkbox");
  const multipleInputError = document.querySelector("#multiple-input-error");
  const multipleKpiAnalyzed = document.querySelector("#multiple-kpi-analyzed");
  const multipleKpiDuplicates = document.querySelector("#multiple-kpi-duplicates");
  const multipleKpiMean = document.querySelector("#multiple-kpi-mean");
  const multipleKpiThreshold = document.querySelector("#multiple-kpi-threshold");
  const multipleKpiHigher = document.querySelector("#multiple-kpi-higher");
  const multipleKpiHigherPct = document.querySelector("#multiple-kpi-higher-pct");

  const multipleResultsTbody = document.querySelector("#multiple-results-tbody");
  const multipleExportCsvBtn = document.querySelector("#multiple-export-csv-btn");
  const btnFilterAll = document.querySelector("#btn-filter-all");
  const btnFilterLo = document.querySelector("#btn-filter-lo");
  const btnFilterBo = document.querySelector("#btn-filter-bo");
  const btnFilterHi = document.querySelector("#btn-filter-hi");

  let multipleBatchRows = [];
  let currentMultipleFilter = "all";
  let multipleSortCol = "index";
  let multipleSortAsc = true;

  const updateSortIndicators = () => {
    const cols = ["index", "score", "or", "cg", "class"];
    cols.forEach(col => {
      const th = document.querySelector(`#multiple-results-table th[data-sort="${col}"]`);
      const ind = document.querySelector(`#mult-sort-${col}-ind`);
      if (!th) return;
      if (multipleSortCol === col) {
        th.setAttribute("aria-sort", multipleSortAsc ? "ascending" : "descending");
        if (ind) ind.textContent = multipleSortAsc ? "↑" : "↓";
      } else {
        th.setAttribute("aria-sort", "none");
        if (ind) ind.textContent = "↕";
      }
    });
  };

  const renderMultipleResultsTable = () => {
    if (!multipleResultsTbody) return;
    multipleResultsTbody.innerHTML = "";
    let filtered = multipleBatchRows.slice();
    if (currentMultipleFilter !== "all") {
      filtered = filtered.filter(r => r.classification === currentMultipleFilter);
    }

    filtered.sort((a, b) => {
      let cmp = 0;
      if (multipleSortCol === "index") {
        cmp = a.index - b.index;
      } else if (multipleSortCol === "score" || multipleSortCol === "cg") {
        cmp = a.score - b.score;
      } else if (multipleSortCol === "or") {
        cmp = (1 - a.score) - (1 - b.score);
      } else if (multipleSortCol === "class" || multipleSortCol === "classification") {
        cmp = String(a.classification).localeCompare(String(b.classification));
      }
      return multipleSortAsc ? cmp : -cmp;
    });

    const frag = document.createDocumentFragment();

    filtered.forEach(row => {
      const tr = createResultTableRow(row, document, { onInspect: openSignalsInspector });
      if (tr) frag.appendChild(tr);
    });

    multipleResultsTbody.appendChild(frag);
    updateSortIndicators();
  };

  const updateMultipleFilterButtons = () => {
    const total = multipleBatchRows.length;
    if (total === 0) {
      if (btnFilterAll) btnFilterAll.textContent = "All";
      if (btnFilterLo) btnFilterLo.textContent = "Lower";
      if (btnFilterBo) btnFilterBo.textContent = "Borderline";
      if (btnFilterHi) btnFilterHi.textContent = "Higher";
      return;
    }
    const lowerCount = multipleBatchRows.filter(r => r.classification === "lower").length;
    const boCount = multipleBatchRows.filter(r => r.classification === "borderline").length;
    const hiCount = multipleBatchRows.filter(r => r.classification === "higher").length;

    if (btnFilterAll) btnFilterAll.textContent = `All ${total}`;
    if (btnFilterLo) btnFilterLo.textContent = `Lower ${lowerCount}`;
    if (btnFilterBo) btnFilterBo.textContent = `Borderline ${boCount}`;
    if (btnFilterHi) btnFilterHi.textContent = `Higher ${hiCount}`;
  };

  renderMultipleResultsTable();
  updateMultipleFilterButtons();

  const setMultipleFilter = (filter, btn) => {
    currentMultipleFilter = filter;
    document.querySelectorAll("#multiple-filter-seg button").forEach(b => b.classList.remove("on"));
    if (btn) btn.classList.add("on");
    renderMultipleResultsTable();
  };

  if (btnFilterAll) btnFilterAll.addEventListener("click", () => setMultipleFilter("all", btnFilterAll));
  if (btnFilterLo) btnFilterLo.addEventListener("click", () => setMultipleFilter("lower", btnFilterLo));
  if (btnFilterBo) btnFilterBo.addEventListener("click", () => setMultipleFilter("borderline", btnFilterBo));
  if (btnFilterHi) btnFilterHi.addEventListener("click", () => setMultipleFilter("higher", btnFilterHi));

  // Table header sorting (click and keyboard)
  const tableHeaders = document.querySelectorAll("#multiple-results-table th[data-sort]");
  tableHeaders.forEach(th => {
    const handleSort = () => {
      const col = th.getAttribute("data-sort");
      if (multipleSortCol === col) {
        multipleSortAsc = !multipleSortAsc;
      } else {
        multipleSortCol = col;
        multipleSortAsc = col === "score" ? false : true;
      }
      renderMultipleResultsTable();
    };
    th.addEventListener("click", handleSort);
    th.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        handleSort();
      }
    });
  });

  const animateMultipleAnalysis = ({
    analyzedCount,
    duplicatesRemoved,
    skippedCount = 0,
    skippedSummary = "",
    lowerCount,
    boCount,
    hiCount,
    meanScore,
    threshold,
    targetHigherPct,
  }) => {
    // Kill previous animation timeline before starting a new one
    if (multipleAnalysisTl) {
      multipleAnalysisTl.kill();
      multipleAnalysisTl = null;
    }

    const multipleKpis = document.querySelector("#multiple-kpis");
    const multipleKpiAnalyzed = document.querySelector("#multiple-kpi-analyzed");
    const multipleKpiDuplicates = document.querySelector("#multiple-kpi-duplicates");
    const multipleKpiMean = document.querySelector("#multiple-kpi-mean");
    const multipleKpiThreshold = document.querySelector("#multiple-kpi-threshold");
    const multipleKpiHigher = document.querySelector("#multiple-kpi-higher");
    const multipleKpiHigherPct = document.querySelector("#multiple-kpi-higher-pct");

    const multipleDonut = document.querySelector("#multiple-donut");
    const multipleDonutCenterCount = document.querySelector("#multiple-donut-center-count");
    const multipleDonutLo = document.querySelector("#multiple-donut-lo");
    const multipleDonutBo = document.querySelector("#multiple-donut-bo");
    const multipleDonutHi = document.querySelector("#multiple-donut-hi");
    const multipleHistogramCard = document.querySelector("#multiple-histogram-card");
    const multipleVerdictCard = document.querySelector("#multiple-verdict-card");
    const multipleResultsCard = document.querySelector("#multiple-results-card");
    const multipleResultsTbody = document.querySelector("#multiple-results-tbody");

    const exactLoPct = analyzedCount > 0 ? (lowerCount / analyzedCount * 100) : 0;
    const exactBoPct = analyzedCount > 0 ? (boCount / analyzedCount * 100) : 0;
    const exactHiPct = analyzedCount > 0 ? (hiCount / analyzedCount * 100) : 0;
    const mc1 = exactLoPct;
    const mc2 = exactLoPct + exactBoPct;

    const formatDupText = () => {
      const dupText = `${duplicatesRemoved} ${duplicatesRemoved === 1 ? "duplicate" : "duplicates"} removed`;
      if (skippedCount <= 0) return dupText;
      const reasonDetail = skippedSummary || "word limit / non-English";
      return `${dupText} · ${skippedCount} skipped (${reasonDetail})`;
    };

    const isHidden = analyzeSection && (analyzeSection.hidden || (multipleViewWrap && multipleViewWrap.style.display === "none"));
    if (!gsapInstance || shouldReduceMotion() || isHidden) {
      // Reduced motion or GSAP unavailable: set final state immediately with no animation
      if (multipleKpiAnalyzed) multipleKpiAnalyzed.textContent = String(analyzedCount);
      if (multipleKpiDuplicates) multipleKpiDuplicates.textContent = formatDupText();
      if (multipleKpiMean) multipleKpiMean.textContent = meanScore.toFixed(2);
      if (multipleKpiThreshold) multipleKpiThreshold.textContent = `Threshold ${threshold.toFixed(2)}`;
      if (multipleKpiHigher) multipleKpiHigher.textContent = `${hiCount} of ${analyzedCount}`;
      if (multipleKpiHigherPct) multipleKpiHigherPct.textContent = `${targetHigherPct}% of reviews`;

      if (multipleDonutCenterCount) multipleDonutCenterCount.textContent = String(analyzedCount);
      if (multipleDonutLo) multipleDonutLo.textContent = `${lowerCount} (${exactLoPct.toFixed(1)}%)`;
      if (multipleDonutBo) multipleDonutBo.textContent = `${boCount} (${exactBoPct.toFixed(1)}%)`;
      if (multipleDonutHi) multipleDonutHi.textContent = `${hiCount} (${exactHiPct.toFixed(1)}%)`;
      if (multipleDonut) {
        multipleDonut.style.background = analyzedCount > 0 ? computeConicSweep(1, mc1, mc2) : "conic-gradient(#eeeeee 0% 100%)";
        if (analyzedCount > 0) multipleDonut.removeAttribute("data-empty");
        else multipleDonut.setAttribute("data-empty", "true");
      }
      return;
    }

    // Initial count-up display
    if (multipleKpiAnalyzed) multipleKpiAnalyzed.textContent = "0";
    if (multipleKpiDuplicates) multipleKpiDuplicates.textContent = formatDupText();
    if (multipleKpiMean) multipleKpiMean.textContent = "0.00";
    if (multipleKpiThreshold) multipleKpiThreshold.textContent = `Threshold ${threshold.toFixed(2)}`;
    if (multipleKpiHigher) multipleKpiHigher.textContent = `0 of ${analyzedCount}`;
    if (multipleKpiHigherPct) multipleKpiHigherPct.textContent = "0% of reviews";

    if (multipleDonutCenterCount) multipleDonutCenterCount.textContent = "0";
    if (multipleDonutLo) multipleDonutLo.textContent = "0 (0.0%)";
    if (multipleDonutBo) multipleDonutBo.textContent = "0 (0.0%)";
    if (multipleDonutHi) multipleDonutHi.textContent = "0 (0.0%)";
    if (multipleDonut) {
      multipleDonut.style.background = "conic-gradient(#eeeeee 0% 100%)";
      multipleDonut.setAttribute("data-empty", "true");
    }

    const kpiCards = multipleKpis ? Array.from(multipleKpis.querySelectorAll(".card.kpi")) : [];
    const allRows = multipleResultsTbody ? Array.from(multipleResultsTbody.querySelectorAll("tr")) : [];
    const firstRows = allRows.slice(0, 15);

    // Set transition: "none" on every element GSAP animates at timeline start
    const animatedElements = [
      ...kpiCards,
      multipleHistogramCard,
      multipleVerdictCard,
      multipleResultsCard,
      ...firstRows,
    ].filter(Boolean);
    gsapInstance.set(animatedElements, { transition: "none" });

    multipleAnalysisTl = gsapInstance.timeline({
      defaults: {
        ease: "power2.out",
        duration: 0.5,
      },
      onComplete: () => {
        // Set exact final formatted values on complete
        if (multipleKpiAnalyzed) multipleKpiAnalyzed.textContent = String(analyzedCount);
        if (multipleKpiDuplicates) multipleKpiDuplicates.textContent = formatDupText();
        if (multipleKpiMean) multipleKpiMean.textContent = meanScore.toFixed(2);
        if (multipleKpiThreshold) multipleKpiThreshold.textContent = `Threshold ${threshold.toFixed(2)}`;
        if (multipleKpiHigher) multipleKpiHigher.textContent = `${hiCount} of ${analyzedCount}`;
        if (multipleKpiHigherPct) multipleKpiHigherPct.textContent = `${targetHigherPct}% of reviews`;

        if (multipleDonutCenterCount) multipleDonutCenterCount.textContent = String(analyzedCount);
        if (multipleDonutLo) multipleDonutLo.textContent = `${lowerCount} (${exactLoPct.toFixed(1)}%)`;
        if (multipleDonutBo) multipleDonutBo.textContent = `${boCount} (${exactBoPct.toFixed(1)}%)`;
        if (multipleDonutHi) multipleDonutHi.textContent = `${hiCount} (${exactHiPct.toFixed(1)}%)`;
        if (multipleDonut) {
          multipleDonut.style.background = analyzedCount > 0 ? computeConicSweep(1, mc1, mc2) : "conic-gradient(#eeeeee 0% 100%)";
          if (analyzedCount > 0) multipleDonut.removeAttribute("data-empty");
          else multipleDonut.setAttribute("data-empty", "true");
        }

        // Clear props on animated cards and rows
        clearAnimProps([...kpiCards, multipleHistogramCard, multipleVerdictCard, multipleResultsCard, ...firstRows].filter(Boolean));
        multipleAnalysisTl = null;
      },
    });

    // Entrance timeline: KPI cards stagger + count-up, verdict card reveal + donut sweep + legend counts, results card + first 15 rows
    multipleAnalysisTl
      .addLabel("start")
      .fromTo(kpiCards,
        { autoAlpha: 0, y: 10 },
        { autoAlpha: 1, y: 0, duration: 0.4, stagger: 0.06 },
        "start"
      );

    // KPI count-up
    addCountUp(multipleAnalysisTl, {
      from: 0,
      to: 1,
      duration: 0.6,
      ease: "power2.out",
      onUpdate: (progress) => {
        if (multipleKpiAnalyzed) multipleKpiAnalyzed.textContent = String(Math.round(progress * analyzedCount));
        if (multipleKpiMean) multipleKpiMean.textContent = (progress * meanScore).toFixed(2);
        if (multipleKpiHigher) multipleKpiHigher.textContent = `${Math.round(progress * hiCount)} of ${analyzedCount}`;
        if (multipleKpiHigherPct) multipleKpiHigherPct.textContent = `${Math.round(progress * targetHigherPct)}% of reviews`;
      },
    }, "start");

    // Reveal charts row cards
    multipleAnalysisTl.fromTo([multipleHistogramCard, multipleVerdictCard].filter(Boolean),
      { autoAlpha: 0, y: 10 },
      { autoAlpha: 1, y: 0, duration: 0.4, stagger: 0.08 },
      "start+=0.1"
    );

    // Donut sweep: 12 o'clock clockwise conic sweep over 0.8s (power2.out)
    if (multipleDonut) {
      if (analyzedCount > 0) multipleDonut.removeAttribute("data-empty");
      else multipleDonut.setAttribute("data-empty", "true");
      addCountUp(multipleAnalysisTl, {
        from: 0,
        to: 1,
        duration: 0.8,
        ease: "power2.out",
        onUpdate: (p) => {
          multipleDonut.style.background = analyzedCount > 0 ? computeConicSweep(p, mc1, mc2) : "conic-gradient(#eeeeee 0% 100%)";
        },
      }, "start+=0.2");
    }

    // Donut center & legend count-up (matching CSV Classification card)
    addCountUp(multipleAnalysisTl, {
      from: 0,
      to: analyzedCount,
      duration: 0.8,
      ease: "power2.out",
      onUpdate: (val) => {
        if (multipleDonutCenterCount) multipleDonutCenterCount.textContent = String(Math.round(val));
      },
    }, "start+=0.2");

    // Donut legend counts and percentages count-up
    addCountUp(multipleAnalysisTl, {
      from: 0,
      to: 1,
      duration: 0.8,
      ease: "power2.out",
      onUpdate: (progress) => {
        if (multipleDonutLo) multipleDonutLo.textContent = `${Math.round(progress * lowerCount)} (${(progress * exactLoPct).toFixed(1)}%)`;
        if (multipleDonutBo) multipleDonutBo.textContent = `${Math.round(progress * boCount)} (${(progress * exactBoPct).toFixed(1)}%)`;
        if (multipleDonutHi) multipleDonutHi.textContent = `${Math.round(progress * hiCount)} (${(progress * exactHiPct).toFixed(1)}%)`;
      },
    }, "start+=0.2");

    // Results card entrance
    multipleAnalysisTl.fromTo(multipleResultsCard,
      { autoAlpha: 0, y: 10 },
      { autoAlpha: 1, y: 0, duration: 0.4 },
      "start+=0.25"
    );

    // Results table: first 15 rows stagger
    if (firstRows.length) {
      multipleAnalysisTl.fromTo(firstRows,
        { autoAlpha: 0, y: 8 },
        { autoAlpha: 1, y: 0, duration: 0.3, stagger: 0.02, ease: "power2.out" },
        "start+=0.35"
      );
    }
  };

  const executeMultipleAnalysis = async () => {
    if (!multipleTextarea) return;
    if (multipleInputError) multipleInputError.textContent = "";
    const raw = multipleTextarea.value.trim();
    if (!raw) {
      if (multipleInputError) multipleInputError.textContent = "Please enter reviews to analyze.";
      return;
    }

    let lines = raw.split("\n").map(l => l.trim()).filter(Boolean);
    const initialCount = lines.length;
    if (multipleDedupCheckbox && multipleDedupCheckbox.checked) {
      lines = Array.from(new Set(lines));
    }
    const duplicatesRemoved = initialCount - lines.length;

    if (lines.length > inputConfig.max_batch_reviews) {
      if (multipleInputError) multipleInputError.textContent = `Batch exceeds limit of ${inputConfig.max_batch_reviews} reviews.`;
      return;
    }

    if (isNonLatinText && lines.every(isNonLatinText)) {
      if (multipleInputError) multipleInputError.textContent = "This tool supports English reviews only (non-Latin script detected).";
      return;
    }

    if (multipleAnalyzeBtn) {
      multipleAnalyzeBtn.disabled = true;
      multipleAnalyzeBtn.setAttribute("aria-busy", "true");
      multipleAnalyzeBtn.textContent = "Analyzing…";
    }

    try {
      const res = await fetch(apiUrl("/analyze-batch"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviews: lines }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Batch analysis failed.");
      }
      const data = await res.json();
      const analyzedCount = data.analyzed_reviews || 0;
      const skippedCount = data.skipped_reviews || 0;
      if (analyzedCount === 0) {
        if (multipleInputError) multipleInputError.textContent = "No valid English reviews found to analyze (reviews were skipped).";
        return;
      }
      const lowerCount = data.three_category_counts?.lower || 0;
      const boCount = data.three_category_counts?.borderline || 0;
      const hiCount = data.three_category_counts?.higher || 0;
      const resolvedBatch = resolveModelParams(data, inputConfig);
      const threshold = resolvedBatch.threshold;

      let totalScore = 0;
      let validScores = 0;
      let skippedLengthCount = 0;
      let skippedScriptCount = 0;
      let skippedOtherCount = 0;
      multipleBatchRows = [];

      data.reviews.forEach((r) => {
        if (r.status === "completed") {
          const score = typeof r.probability_cg === "number" ? r.probability_cg : 0.5;
          totalScore += score;
          validScores++;
          multipleBatchRows.push({
            index: multipleBatchRows.length + 1,
            text: r.text,
            score,
            classification: r.classification || (score >= threshold ? "higher" : "lower"),
          });
        } else {
          const reason = String(r.skip_reason || "").toLowerCase();
          if (reason.includes("word")) skippedLengthCount++;
          else if (reason.includes("script")) skippedScriptCount++;
          else skippedOtherCount++;
        }
      });

      const skipReasonParts = [];
      if (skippedLengthCount > 0) skipReasonParts.push("word limit");
      if (skippedScriptCount > 0) skipReasonParts.push("non-English");
      if (skippedOtherCount > 0) skipReasonParts.push("invalid");
      const skippedSummary = skipReasonParts.join(" / ");

      const meanScore = validScores > 0 ? (totalScore / validScores) : 0;
      const targetHigherPct = analyzedCount > 0 ? Math.round((hiCount / analyzedCount) * 100) : 0;

      // Kill previous animation timeline before re-rendering
      if (multipleAnalysisTl) {
        multipleAnalysisTl.kill();
        multipleAnalysisTl = null;
      }

      const multipleKpis = document.querySelector("#multiple-kpis");
      const multipleChartsRow = document.querySelector("#multiple-charts-row");
      const multipleVerdictCard = document.querySelector("#multiple-verdict-card");
      const multipleHistogramCard = document.querySelector("#multiple-histogram-card");
      const multipleHistogramSvg = document.querySelector("#multiple-histogram-svg");
      const multipleTablesRow = document.querySelector("#multiple-tables-row");
      const multipleResultsCard = document.querySelector("#multiple-results-card");
      const multipleHighestList = document.querySelector("#multiple-highest-scoring-list");

      const sharedBatchCsv = batchCsv || root?.FakeReviewBatchCsv;
      if (sharedBatchCsv && typeof sharedBatchCsv.renderScoreHistogram === "function" && multipleHistogramSvg) {
        const scores = multipleBatchRows.map(r => r.score).filter(s => typeof s === "number");
        sharedBatchCsv.renderScoreHistogram(
          multipleHistogramSvg,
          scores,
          data.borderline_band,
          threshold,
          { lower: lowerCount, borderline: boCount, higher: hiCount },
          csvUtils.computeScoreHistogram
        );
      }
      const multipleSmartSummary = document.querySelector("#multiple-smart-summary");
      const multipleSmartSummaryText = document.querySelector("#multiple-smart-summary-text");
      if (sharedBatchCsv && typeof sharedBatchCsv.buildSmartBatchSummary === "function" && multipleSmartSummary && multipleSmartSummaryText) {
        multipleSmartSummaryText.textContent = sharedBatchCsv.buildSmartBatchSummary({
          analyzedCount,
          counts3: { lower: lowerCount, borderline: boCount, higher: hiCount },
          meanScore,
          threshold,
        });
        multipleSmartSummary.hidden = false;
      }
      if (sharedBatchCsv && typeof sharedBatchCsv.renderHighestScoringList === "function" && multipleHighestList) {
        sharedBatchCsv.renderHighestScoringList(document, multipleHighestList, multipleBatchRows, escapeHtml, openSignalsInspector);
      }

      if (multipleKpis) multipleKpis.hidden = false;
      if (multipleChartsRow) multipleChartsRow.hidden = false;
      if (multipleVerdictCard) multipleVerdictCard.hidden = false;
      if (multipleHistogramCard) multipleHistogramCard.hidden = false;
      if (multipleTablesRow) multipleTablesRow.hidden = false;
      if (multipleResultsCard) multipleResultsCard.hidden = false;

      if (typeof window !== "undefined" && window.innerWidth <= 900) {
        const scrollTarget = multipleVerdictCard || multipleResultsCard;
        if (scrollTarget && typeof scrollTarget.scrollIntoView === "function") {
          scrollTarget.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }

      updateMultipleFilterButtons();
      renderMultipleResultsTable();

      animateMultipleAnalysis({
        analyzedCount,
        duplicatesRemoved,
        skippedCount,
        skippedSummary,
        lowerCount,
        boCount,
        hiCount,
        meanScore,
        threshold,
        targetHigherPct,
      });

      saveAuditToHistory({
        id: "audit_" + Date.now(),
        type: "batch",
        date: new Date().toISOString(),
        total_reviews: analyzedCount,
        lower_count: lowerCount,
        borderline_count: boCount,
        higher_count: hiCount,
        model_score_summary: {
          threshold,
          min_score: multipleBatchRows.length ? Math.min(...multipleBatchRows.map(r => r.score)) : 0,
          max_score: multipleBatchRows.length ? Math.max(...multipleBatchRows.map(r => r.score)) : 0,
          mean_score: meanScore,
        },
        model_version: "B1",
        classification_mode: "three_category",
      });
    } catch (err) {
      const msg = (err && err.message && err.message.includes("unsupported script"))
        ? "This tool supports English reviews only (non-Latin script detected)."
        : (err?.message || "Batch analysis failed.");
      if (multipleInputError) multipleInputError.textContent = msg;
    } finally {
      if (multipleAnalyzeBtn) {
        multipleAnalyzeBtn.disabled = false;
        multipleAnalyzeBtn.removeAttribute("aria-busy");
        multipleAnalyzeBtn.textContent = "Analyze reviews";
      }
    }
  };

  const resetMultipleState = () => {
    if (multipleAnalysisTl) {
      multipleAnalysisTl.kill();
      multipleAnalysisTl = null;
    }
    if (multipleTextarea) multipleTextarea.value = "";
    if (multipleInputError) multipleInputError.textContent = "";
    multipleBatchRows = [];
    updateWordCounts();
    const multipleKpis = document.querySelector("#multiple-kpis");
    const multipleSmartSummary = document.querySelector("#multiple-smart-summary");
    const multipleSmartSummaryText = document.querySelector("#multiple-smart-summary-text");
    const multipleChartsRow = document.querySelector("#multiple-charts-row");
    const multipleVerdictCard = document.querySelector("#multiple-verdict-card");
    const multipleHistogramCard = document.querySelector("#multiple-histogram-card");
    const multipleHistogramSvg = document.querySelector("#multiple-histogram-svg");
    const multipleTablesRow = document.querySelector("#multiple-tables-row");
    const multipleResultsCard = document.querySelector("#multiple-results-card");
    const multipleHighestList = document.querySelector("#multiple-highest-scoring-list");
    if (multipleKpis) multipleKpis.hidden = true;
    if (multipleSmartSummary) multipleSmartSummary.hidden = true;
    if (multipleSmartSummaryText) multipleSmartSummaryText.textContent = "";
    if (multipleChartsRow) multipleChartsRow.hidden = true;
    if (multipleVerdictCard) multipleVerdictCard.hidden = true;
    if (multipleHistogramCard) multipleHistogramCard.hidden = true;
    if (multipleHistogramSvg) multipleHistogramSvg.innerHTML = "";
    if (multipleTablesRow) multipleTablesRow.hidden = true;
    if (multipleResultsCard) multipleResultsCard.hidden = true;
    if (multipleHighestList) multipleHighestList.innerHTML = "";
    const multipleDonut = document.querySelector("#multiple-donut");
    if (multipleDonut) {
      multipleDonut.style.background = "#eeeeee";
      multipleDonut.setAttribute("data-empty", "true");
    }
    const multipleDonutCenterCount = document.querySelector("#multiple-donut-center-count");
    if (multipleDonutCenterCount) multipleDonutCenterCount.textContent = "0";
    const multipleDonutLo = document.querySelector("#multiple-donut-lo");
    if (multipleDonutLo) multipleDonutLo.textContent = "0 (0.0%)";
    const multipleDonutBo = document.querySelector("#multiple-donut-bo");
    if (multipleDonutBo) multipleDonutBo.textContent = "0 (0.0%)";
    const multipleDonutHi = document.querySelector("#multiple-donut-hi");
    if (multipleDonutHi) multipleDonutHi.textContent = "0 (0.0%)";
    if (multipleResultsTbody) multipleResultsTbody.innerHTML = "";
    if (multipleKpiAnalyzed) multipleKpiAnalyzed.textContent = "0";
    if (multipleKpiDuplicates) multipleKpiDuplicates.textContent = "0 duplicates removed";
    if (multipleKpiMean) multipleKpiMean.textContent = "-";
    if (multipleKpiHigher) multipleKpiHigher.textContent = "-";
    if (multipleKpiHigherPct) multipleKpiHigherPct.textContent = "";
    updateMultipleFilterButtons();
  };

  if (multipleAnalyzeBtn) multipleAnalyzeBtn.addEventListener("click", executeMultipleAnalysis);
  if (multipleClearBtn) multipleClearBtn.addEventListener("click", resetMultipleState);

  // Multiple review CSV export
  if (multipleExportCsvBtn) {
    multipleExportCsvBtn.addEventListener("click", () => {
      const csvContent = serializeMultipleBatchCsv(multipleBatchRows);
      const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      a.href = url;
      a.download = `fahsreview-batch-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    });
  }

  // --- Phase 4: Upload CSV Batch Logic & Animation ---
  const computeConicSweep = (p, c1, c2) => {
    const E = Math.max(0, Math.min(100, p * 100));
    if (E <= 0.001) {
      return "conic-gradient(#eeeeee 0% 100%)";
    }
    const orColor = "var(--chart-or, #0a2cf5)";
    const boColor = `var(--chart-bo, ${DONUT_BORDERLINE_COLOR})`;
    const cgColor = "var(--chart-cg, #f2705e)";
    const emptyColor = "var(--donut-empty, #eeeeee)";
    if (E <= c1) {
      return `conic-gradient(${orColor} 0 ${E.toFixed(2)}%, ${emptyColor} ${E.toFixed(2)}% 100%)`;
    }
    if (E <= c2) {
      return `conic-gradient(${orColor} 0 ${c1.toFixed(2)}%, ${boColor} ${c1.toFixed(2)}% ${E.toFixed(2)}%, ${emptyColor} ${E.toFixed(2)}% 100%)`;
    }
    if (E < 99.99) {
      return `conic-gradient(${orColor} 0 ${c1.toFixed(2)}%, ${boColor} ${c1.toFixed(2)}% ${c2.toFixed(2)}%, ${cgColor} ${c2.toFixed(2)}% ${E.toFixed(2)}%, ${emptyColor} ${E.toFixed(2)}% 100%)`;
    }
    return `conic-gradient(${orColor} 0 ${c1.toFixed(2)}%, ${boColor} ${c1.toFixed(2)}% ${c2.toFixed(2)}%, ${cgColor} ${c2.toFixed(2)}% 100%)`;
  };

  const animateCsvAnalysis = ({
    analyzedCount,
    lowerCount,
    borderlineCount,
    higherCount,
    threshold,
    duplicatesRemoved,
    meanScore,
    scores,
    borderlineBand,
  }) => {
    const isHidden = csvBatchSection && csvBatchSection.hidden;
    if (!gsapInstance || shouldReduceMotion() || isHidden) {
      abortCsvAnimation({ restore: false });
      return;
    }

    abortCsvAnimation({ restore: false });

    const batchKpis = document.querySelector("#batch-kpis");
    const kpiCards = batchKpis ? Array.from(batchKpis.querySelectorAll(".card.kpi")) : [];
    const batchKpiAnalyzed = document.querySelector("#batch-kpi-analyzed");
    const batchKpiDuplicates = document.querySelector("#batch-kpi-duplicates");
    const batchKpiMean = document.querySelector("#batch-kpi-mean");
    const batchKpiThreshold = document.querySelector("#batch-kpi-threshold");
    const batchKpiHigher = document.querySelector("#batch-kpi-higher");
    const batchKpiHigherPct = document.querySelector("#batch-kpi-higher-pct");

    const batchHistogramSvg = document.querySelector("#batch-histogram-svg");
    const scoreDistCard = batchHistogramSvg ? batchHistogramSvg.closest(".card") : null;
    const bandRect = batchHistogramSvg ? batchHistogramSvg.querySelector('rect[fill="#eef0f6"]') : null;
    const threshLine = batchHistogramSvg ? batchHistogramSvg.querySelector('line[stroke-dasharray="4 4"]') : null;
    const threshText = batchHistogramSvg ? Array.from(batchHistogramSvg.querySelectorAll("text")).find(t => t.textContent.includes("Threshold")) : null;
    const bandText = batchHistogramSvg ? Array.from(batchHistogramSvg.querySelectorAll("text")).find(t => t.textContent.includes("Borderline band")) : null;

    // Bar/label pairing: only treat rect.nextElementSibling as a count label if it is a <text>; otherwise skip (Review Fix 3)
    const barRects = batchHistogramSvg ? Array.from(batchHistogramSvg.querySelectorAll('rect[width="54"]')) : [];
    const barPairs = [];
    barRects.forEach(rect => {
      const next = rect.nextElementSibling;
      const isText = next && next.tagName && next.tagName.toLowerCase() === "text";
      barPairs.push({
        rect,
        label: isText ? next : null,
        targetCount: isText ? (parseInt(next.textContent, 10) || 0) : 0,
      });
    });
    const countTexts = barPairs.map(p => p.label).filter(Boolean);

    const batchDonut = document.querySelector("#batch-donut");
    const classificationCard = batchDonut ? batchDonut.closest(".card") : null;
    const batchDonutCenterCount = document.querySelector("#batch-donut-center-count");
    const batchDonutLo = document.querySelector("#batch-donut-lo");
    const batchDonutBo = document.querySelector("#batch-donut-bo");
    const batchDonutHi = document.querySelector("#batch-donut-hi");
    const batchDonutSvg = batchDonut ? batchDonut.querySelector("svg") : null;

    const batchResultsTable = document.querySelector("#batch-results-table");
    const resultsTableCard = batchResultsTable ? batchResultsTable.closest(".card") : null;
    const batchResultsTbody = document.querySelector("#batch-results-tbody");
    const firstRows = batchResultsTbody ? Array.from(batchResultsTbody.querySelectorAll("tr")).slice(0, 15) : [];

    const batchHighestScoringCard = document.querySelector("#batch-highest-scoring-card");
    const batchHighestScoringList = document.querySelector("#batch-highest-scoring-list");
    const topReviewItems = batchHighestScoringList ? Array.from(batchHighestScoringList.querySelectorAll(".rv")) : [];

    // Module-level references for complete abort/cleanup
    activeCsvAnimatedHtmlElements = [
      ...kpiCards,
      scoreDistCard,
      classificationCard,
      resultsTableCard,
      batchHighestScoringCard,
      ...firstRows,
      ...topReviewItems,
      ...(batchDonutSvg ? [batchDonutSvg] : []),
    ].filter(Boolean);

    const animatedSvgElements = [
      bandRect,
      bandText,
      threshLine,
      threshText,
      ...barRects,
      ...countTexts,
    ].filter(Boolean);

    // Snapshot SVG attributes before animation (Review 2 Fix 2)
    activeCsvSvgSnapshots = animatedSvgElements.map((el) => ({
      el,
      hasStyle: el.hasAttribute("style"),
      style: el.getAttribute("style"),
      hasTransform: el.hasAttribute("transform"),
      transform: el.getAttribute("transform"),
    }));

    // Snapshot text nodes verbatim before zeroing (Review Fix 2)
    activeCsvTextSnapshots = [
      { el: batchKpiAnalyzed, text: batchKpiAnalyzed ? batchKpiAnalyzed.textContent : "" },
      { el: batchKpiMean, text: batchKpiMean ? batchKpiMean.textContent : "" },
      { el: batchKpiHigher, text: batchKpiHigher ? batchKpiHigher.textContent : "" },
      { el: batchKpiHigherPct, text: batchKpiHigherPct ? batchKpiHigherPct.textContent : "" },
      { el: batchDonutCenterCount, text: batchDonutCenterCount ? batchDonutCenterCount.textContent : "" },
      { el: batchDonutLo, text: batchDonutLo ? batchDonutLo.textContent : "" },
      { el: batchDonutBo, text: batchDonutBo ? batchDonutBo.textContent : "" },
      { el: batchDonutHi, text: batchDonutHi ? batchDonutHi.textContent : "" },
      ...barPairs.map(p => ({ el: p.label, text: p.label ? p.label.textContent : "" })),
    ].filter(item => Boolean(item.el));

    const originalBg = batchDonut ? (batchDonut.style.background || "") : "";
    const loPct = analyzedCount > 0 ? (lowerCount / analyzedCount * 100) : 0;
    const boPct = analyzedCount > 0 ? (borderlineCount / analyzedCount * 100) : 0;
    const hiPct = analyzedCount > 0 ? (higherCount / analyzedCount * 100) : 0;
    const c1 = loPct;
    const c2 = loPct + boPct;

    const { maskCircle, donutTexts, cleanup: cleanupSvgDonut } = setupDonutSweep(batchDonutSvg, gsapInstance);
    activeCsvDonutCleanup = ({ restoreBg = true } = {}) => {
      cleanupSvgDonut();
      if (batchDonut && restoreBg) {
        if (originalBg) {
          batchDonut.style.background = originalBg;
        } else {
          batchDonut.style.removeProperty("background");
        }
      }
    };

    try {
      // Pre-animation zeroing
      if (batchKpiAnalyzed) batchKpiAnalyzed.textContent = "0";
      if (batchKpiMean) batchKpiMean.textContent = "0.00";
      if (batchKpiHigher) batchKpiHigher.textContent = `0 of ${analyzedCount}`;
      if (batchKpiHigherPct) batchKpiHigherPct.textContent = "0.0% of reviews";

      if (batchDonutCenterCount) batchDonutCenterCount.textContent = "0";
      if (batchDonutLo) batchDonutLo.textContent = "0 (0.0%)";
      if (batchDonutBo) batchDonutBo.textContent = "0 (0.0%)";
      if (batchDonutHi) batchDonutHi.textContent = "0 (0.0%)";

      if (batchDonut && !batchDonutSvg) {
        batchDonut.style.background = "conic-gradient(#eeeeee 0% 100%)";
        batchDonut.setAttribute("data-empty", "true");
      }

      if (barRects.length) {
        gsapInstance.set(barRects, { scaleY: 0, transformBox: "fill-box", transformOrigin: "bottom center" });
      }
      if (countTexts.length) {
        countTexts.forEach(t => { t.textContent = "0"; });
        gsapInstance.set(countTexts, { autoAlpha: 0 });
      }
      const bandAndThresh = [bandRect, bandText, threshLine, threshText].filter(Boolean);
      if (bandAndThresh.length) {
        gsapInstance.set(bandAndThresh, { autoAlpha: 0 });
      }

      const animatedElements = [
        ...activeCsvAnimatedHtmlElements,
        ...barRects,
        ...countTexts,
        ...bandAndThresh,
      ];
      gsapInstance.set(animatedElements, { transition: "none" });

      csvAnalysisTl = gsapInstance.timeline({
        defaults: {
          ease: "power2.out",
          duration: 0.5,
        },
        onComplete: () => {
          abortCsvAnimation({ restore: true });
        },
      });

      // Stagger KPI entrance & count up
      csvAnalysisTl
        .addLabel("start")
        .fromTo(kpiCards,
          { autoAlpha: 0, y: 10 },
          { autoAlpha: 1, y: 0, duration: 0.4, stagger: 0.06 },
          "start"
        );

      addCountUp(csvAnalysisTl, {
        from: 0,
        to: 1,
        duration: 0.6,
        ease: "power2.out",
        onUpdate: (p) => {
          if (batchKpiAnalyzed) batchKpiAnalyzed.textContent = String(Math.round(p * analyzedCount));
          if (batchKpiMean) batchKpiMean.textContent = (p * meanScore).toFixed(2);
          if (batchKpiHigher) batchKpiHigher.textContent = `${Math.round(p * higherCount)} of ${analyzedCount}`;
          if (batchKpiHigherPct) batchKpiHigherPct.textContent = `${(p * hiPct).toFixed(1)}% of reviews`;
        },
      }, "start");

      // Score Distribution & Classification cards entrance
      csvAnalysisTl.fromTo([scoreDistCard, classificationCard].filter(Boolean),
        { autoAlpha: 0, y: 10 },
        { autoAlpha: 1, y: 0, duration: 0.4, stagger: 0.06 },
        "start+=0.1"
      );

      // Histogram bars: grow from baseline with small stagger
      if (barPairs.length) {
        barPairs.forEach((pair, i) => {
          const barStartTime = "start+=" + (0.2 + (i * 0.04)).toFixed(3);
          csvAnalysisTl.fromTo(pair.rect,
            { scaleY: 0, transformBox: "fill-box", transformOrigin: "bottom center" },
            { scaleY: 1, duration: 0.45, ease: "power2.out" },
            barStartTime
          );

          if (pair.label) {
            // Count label fades in and counts up as the bar finishes growing (Review Fix 1)
            const labelStartTime = "start+=" + (0.2 + (i * 0.04) + 0.25).toFixed(3);
            csvAnalysisTl.to(pair.label, {
              autoAlpha: 1,
              duration: 0.2,
              ease: "power2.out",
            }, labelStartTime);

            addCountUp(csvAnalysisTl, {
              from: 0,
              to: pair.targetCount,
              duration: 0.2,
              ease: "power2.out",
              onUpdate: (val) => {
                pair.label.textContent = String(Math.round(val));
              },
            }, labelStartTime);
          }
        });
      }

      // Borderline band and threshold line fade in after the bars finish (Review Fix 1)
      const allBarsFinishedTime = barPairs.length > 0
        ? (0.2 + ((barPairs.length - 1) * 0.04) + 0.45)
        : 0.65;
      const bandFadeInTime = "start+=" + allBarsFinishedTime.toFixed(3);

      if (bandAndThresh.length) {
        csvAnalysisTl.fromTo(bandAndThresh,
          { autoAlpha: 0 },
          { autoAlpha: 1, duration: 0.35, ease: "power2.out" },
          bandFadeInTime
        );
      }

      // Classification donut sweep: reveal clockwise by clipping at E = p * 100 (Review Fix 4)
      if (maskCircle) {
        csvAnalysisTl.to(maskCircle, {
          attr: { "stroke-dashoffset": 0 },
          duration: 0.8,
          ease: "power2.out",
        }, "start+=0.2");
      } else if (batchDonut) {
        if (analyzedCount > 0) batchDonut.removeAttribute("data-empty");
        else batchDonut.setAttribute("data-empty", "true");
        addCountUp(csvAnalysisTl, {
          from: 0,
          to: 1,
          duration: 0.8,
          ease: "power2.out",
          onUpdate: (p) => {
            batchDonut.style.background = computeConicSweep(p, c1, c2);
          },
        }, "start+=0.2");
      }

      addCountUp(csvAnalysisTl, {
        from: 0,
        to: analyzedCount,
        duration: 0.8,
        ease: "power2.out",
        onUpdate: (val) => {
          if (batchDonutCenterCount) batchDonutCenterCount.textContent = String(Math.round(val));
        },
      }, "start+=0.2");

      addCountUp(csvAnalysisTl, {
        from: 0,
        to: 1,
        duration: 0.8,
        ease: "power2.out",
        onUpdate: (p) => {
          if (batchDonutLo) batchDonutLo.textContent = `${Math.round(p * lowerCount)} (${(p * loPct).toFixed(1)}%)`;
          if (batchDonutBo) batchDonutBo.textContent = `${Math.round(p * borderlineCount)} (${(p * boPct).toFixed(1)}%)`;
          if (batchDonutHi) batchDonutHi.textContent = `${Math.round(p * higherCount)} (${(p * hiPct).toFixed(1)}%)`;
        },
      }, "start+=0.2");

      if (donutTexts.length) {
        csvAnalysisTl.to(donutTexts, {
          autoAlpha: 1,
          duration: 0.25,
          ease: "power2.out",
        }, "start+=0.95");
      }

      csvAnalysisTl.fromTo([resultsTableCard, batchHighestScoringCard].filter(Boolean),
        { autoAlpha: 0, y: 10 },
        { autoAlpha: 1, y: 0, duration: 0.4, stagger: 0.06 },
        "start+=0.25"
      );

      if (firstRows.length) {
        csvAnalysisTl.fromTo(firstRows,
          { autoAlpha: 0, y: 8 },
          { autoAlpha: 1, y: 0, duration: 0.3, stagger: 0.02, ease: "power2.out" },
          "start+=0.35"
        );
      }

      if (topReviewItems.length) {
        csvAnalysisTl.fromTo(topReviewItems,
          { autoAlpha: 0, y: 8 },
          { autoAlpha: 1, y: 0, duration: 0.35, stagger: 0.05, ease: "power2.out" },
          "start+=0.35"
        );
      }
    } catch (animErr) {
      console.error("animateCsvAnalysis failure, aborting animation:", animErr);
      abortCsvAnimation({ restore: true });
    }
  };

  const batchCsvModule = batchCsv || root?.FakeReviewBatchCsv;
  if (batchCsvModule && typeof batchCsvModule.initBatchCsv === "function") {
    batchCsvManager = batchCsvModule.initBatchCsv({
      document,
      window: root,
      inputConfig,
      saveAuditToHistory,
      escapeHtml,
      onAnalysisComplete: animateCsvAnalysis,
      onInspectReview: openSignalsInspector,
      onReset: () => {
        abortCsvAnimation({ restore: true });
      },
    });
  }

  return {
    loadInputConfig,
    setAnalysisTab,
    escapeHtml,
    batchCsvManager,
    animateCsvAnalysis,
    abortCsvAnimation,
    setupDonutSweep,
    addDonutCenterAnimation,
    executeSingleAnalysis,
    executeMultipleAnalysis,
    animateMultipleAnalysis,
    computeBatchDonut,
    computeSingleDonut,
    computeScaleLayout,
    resolveModelParams,
    renderDonutSvgString,
    syncNavigationWithHash,
    abortNavigationAnimation,
    abortTabSwitchAnimation,
    abortActiveAnalyses,
  };
});
