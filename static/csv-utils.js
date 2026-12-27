((root, factory) => {
  const api = factory();
  if (typeof module === "object" && typeof module.exports === "object") {
    module.exports = api;
  } else {
    root.FakeReviewCsvUtils = api;
    root.FakeReviewValidation = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const isNonNegInt = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && Math.floor(value) === value;
  const isFiniteNum = (value) => typeof value === "number" && Number.isFinite(value);

  const validateBandAndThreshold = (band, threshold) => {
    if (!band || typeof band !== "object") return false;
    const { lo, hi } = band;
    if (!isFiniteNum(lo) || !isFiniteNum(hi) || !isFiniteNum(threshold)) return false;
    return 0 <= lo && lo < threshold && threshold < hi && hi <= 1;
  };

  const escapeHtml = (str) => {
    if (str == null) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  };

  const isNonLatinText = (text) => {
    const letters = Array.from(text || "").filter((c) => /\p{L}/u.test(c));
    if (!letters.length) return false;
    const latinLetters = letters.filter((c) => /\p{Script=Latin}/u.test(c));
    return (letters.length - latinLetters.length) / letters.length > 0.30;
  };

  const initMobileNav = (doc, win) => {
    if (!doc) return;
    const mobileMenuBtn = doc.querySelector("#mobile-menu-btn");
    const sidebarEl = doc.querySelector("#sidebar");
    const sidebarBackdrop = doc.querySelector("#sidebar-backdrop");
    const sidebarCloseBtn = doc.querySelector("#sidebar-close-btn");
    const navLinks = doc.querySelectorAll(".side .nav");

    const openMobileSidebar = () => {
      if (sidebarEl) sidebarEl.classList.add("open");
      if (sidebarBackdrop) sidebarBackdrop.classList.add("active");
      if (mobileMenuBtn) mobileMenuBtn.setAttribute("aria-expanded", "true");
      if (doc.body) doc.body.classList.add("nav-open");
      const firstTarget = sidebarCloseBtn || (navLinks && navLinks[0]);
      if (firstTarget && typeof firstTarget.focus === "function") firstTarget.focus();
    };

    const closeMobileSidebar = (restoreFocus = true) => {
      const wasOpen = sidebarEl && sidebarEl.classList.contains("open");
      if (sidebarEl) sidebarEl.classList.remove("open");
      if (sidebarBackdrop) sidebarBackdrop.classList.remove("active");
      if (mobileMenuBtn) mobileMenuBtn.setAttribute("aria-expanded", "false");
      if (doc.body) doc.body.classList.remove("nav-open");
      if (restoreFocus && wasOpen && mobileMenuBtn && typeof mobileMenuBtn.focus === "function") {
        mobileMenuBtn.focus();
      }
    };

    if (mobileMenuBtn) mobileMenuBtn.addEventListener("click", openMobileSidebar);
    if (sidebarCloseBtn) sidebarCloseBtn.addEventListener("click", () => closeMobileSidebar(true));
    if (sidebarBackdrop) sidebarBackdrop.addEventListener("click", () => closeMobileSidebar(true));
    if (navLinks && navLinks.length) {
      navLinks.forEach((link) => link.addEventListener("click", () => closeMobileSidebar(false)));
    }
    if (win && typeof win.addEventListener === "function") {
      win.addEventListener("keydown", (e) => {
        if (!sidebarEl || !sidebarEl.classList.contains("open")) return;
        if (e.key === "Escape") {
          closeMobileSidebar(true);
          return;
        }
        if (e.key === "Tab") {
          const focusables = Array.from(sidebarEl.querySelectorAll("button, a[href]")).filter(
            (el) => !el.disabled && el.offsetParent !== null
          );
          if (!focusables.length) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && doc.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && doc.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      });
    }
  };

  const DONUT_BORDERLINE_COLOR = "#4b5563";

  const formatBandBound = (value) => {
    if (!isFiniteNum(value)) return "";
    return value.toFixed(4).replace(/\.?0+$/, "");
  };

  const formatBandRange = (band) => {
    if (!band || !isFiniteNum(band.lo) || !isFiniteNum(band.hi)) return "";
    return `${formatBandBound(band.lo)}\u2013${formatBandBound(band.hi)}`;
  };

  const DEFAULT_INPUT_CONFIG = Object.freeze({ min_words: 5, max_words: 300, max_batch_reviews: 500, max_review_chars: 10000 });
  const MAX_BATCH_REVIEWS = DEFAULT_INPUT_CONFIG.max_batch_reviews;
  const PYTHON_SPACE_REGEX = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/;
  const PYTHON_SPACE_GLOBAL = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
  const PYTHON_SPACE_TRIM = /^[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g;

  const countWordsAdvisory = (value) => {
    if (!value) return 0;
    const normalized = value.normalize("NFC");
    const trimmed = normalized.replace(PYTHON_SPACE_TRIM, "");
    if (!trimmed) return 0;
    return trimmed.split(PYTHON_SPACE_GLOBAL).length;
  };

  const detectDelimiter = (text) => {
    let sample = text;
    if (sample.charCodeAt(0) === 0xfeff) sample = sample.slice(1);
    const lines = sample.split(/\r?\n/).slice(0, 5).filter((line) => line.trim().length > 0);
    if (!lines.length) return ",";
    const counts = { ",": 0, ";": 0, "\t": 0 };
    for (const line of lines) {
      counts[","] += (line.match(/,/g) || []).length;
      counts[";"] += (line.match(/;/g) || []).length;
      counts["\t"] += (line.match(/\t/g) || []).length;
    }
    if (counts["\t"] > counts[","] && counts["\t"] > counts[";"]) return "\t";
    if (counts[";"] > counts[","] && counts[";"] > counts["\t"]) return ";";
    return ",";
  };

  const parseCsv = (text, delimiter = ",") => {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const rows = [];
    let currentRow = [];
    let currentCell = "";
    let insideQuote = false;
    let i = 0;

    while (i < text.length) {
      const char = text[i];
      if (insideQuote) {
        if (char === '"') {
          if (i + 1 < text.length && text[i + 1] === '"') {
            currentCell += '"';
            i += 2;
          } else {
            insideQuote = false;
            i++;
          }
        } else {
          currentCell += char;
          i++;
        }
      } else if (char === '"') {
        insideQuote = true;
        i++;
      } else if (char === delimiter) {
        currentRow.push(currentCell);
        currentCell = "";
        i++;
      } else if (char === "\r" || char === "\n") {
        if (char === "\r" && text[i + 1] === "\n") i++;
        currentRow.push(currentCell);
        rows.push(currentRow);
        currentRow = [];
        currentCell = "";
        i++;
      } else {
        currentCell += char;
        i++;
      }
    }

    if (insideQuote) throw new Error("Unclosed quote in CSV file.");
    if (currentCell.length > 0 || currentRow.length > 0) {
      currentRow.push(currentCell);
      rows.push(currentRow);
    }
    return rows;
  };

  const KNOWN_REVIEW_HEADERS = Object.freeze([
    "review",
    "text",
    "review_text",
    "content",
    "comment",
  ]);
  const KNOWN_REVIEW_HEADER_SET = new Set([
    ...KNOWN_REVIEW_HEADERS,
    "reviews",
    "comments",
    "text_",
    "body",
    "review_body",
  ]);

  // Behavioral signal metadata header constants (must match src/signals.py exactly)
  const KNOWN_DATE_HEADERS = Object.freeze([
    "review_date",
    "date",
    "submission_date",
    "created_at",
    "timestamp",
    "post_date",
    "posted_at",
    "review_timestamp",
    "published_at",
  ]);

  const KNOWN_REVIEWER_HEADERS = Object.freeze([
    "reviewer_id",
    "reviewer",
    "author_id",
    "user_id",
    "reviewer_name",
    "author",
    "profile_id",
    "customer_id",
    "account_id",
  ]);

  const KNOWN_TEXT_HEADERS = Object.freeze([
    "text_",
    "review_text",
    "review",
    "text",
    "content",
    "body",
    "review_body",
    "comment",
    "comments",
  ]);

  const detectDateColumn = (headers) => {
    if (!Array.isArray(headers)) return null;
    for (let idx = 0; idx < headers.length; idx++) {
      const h = headers[idx];
      if (!h || typeof h !== "string") continue;
      const norm = h.trim().toLowerCase();
      if (norm === "time" || norm === "user") continue;
      if (KNOWN_DATE_HEADERS.includes(norm)) {
        return { index: idx, name: h.trim() };
      }
    }
    return null;
  };

  const detectReviewerColumn = (headers) => {
    if (!Array.isArray(headers)) return null;
    for (let idx = 0; idx < headers.length; idx++) {
      const h = headers[idx];
      if (!h || typeof h !== "string") continue;
      const norm = h.trim().toLowerCase();
      if (norm === "time" || norm === "user") continue;
      if (KNOWN_REVIEWER_HEADERS.includes(norm)) {
        return { index: idx, name: h.trim() };
      }
    }
    return null;
  };

  const isKnownReviewHeader = (name) => {
    if (!name || typeof name !== "string") return false;
    const clean = name.trim().toLowerCase().replace(/[\s-]+/g, "_");
    return KNOWN_REVIEW_HEADER_SET.has(clean);
  };

  const classifyRowExclusion = (rawCell, rowIndex, seenDuplicates, deduplicate, config = DEFAULT_INPUT_CONFIG) => {
    const trimmed = rawCell.replace(PYTHON_SPACE_TRIM, "");
    if (trimmed.length === 0) return { status: "excluded", reason: "Empty", words: 0 };
    if (rawCell.length > config.max_review_chars) return { status: "excluded", reason: "Cell too long", words: 0 };
    const wordCount = countWordsAdvisory(rawCell);
    if (wordCount < config.min_words || wordCount > config.max_words) {
      return { status: "excluded", reason: `Outside word range (${wordCount} words)`, words: wordCount };
    }
    if (isNonLatinText(rawCell)) {
      return { status: "excluded", reason: "Non-Latin script (English only)", words: wordCount };
    }
    if (deduplicate) {
      const key = rawCell.normalize("NFC").replace(PYTHON_SPACE_TRIM, "").toLowerCase().replace(PYTHON_SPACE_GLOBAL, " ");
      if (seenDuplicates.has(key)) return { status: "excluded", reason: `Duplicate of row ${seenDuplicates.get(key)}`, words: wordCount };
      seenDuplicates.set(key, rowIndex);
    }
    return { status: "ready", words: wordCount, text: rawCell };
  };

  const detectCsvHeadersAndColumns = (parsedRows, hasHeaderOverride = null) => {
    if (!parsedRows || !parsedRows.length) {
      return {
        totalRows: 0,
        numColumns: 0,
        hasHeader: false,
        headers: [],
        dataRows: [],
        candidateColumns: [],
        autoSelectedColIndex: null,
        needsUserSelection: false,
        previewRows: [],
      };
    }

    const firstRow = parsedRows[0];
    const numColumns = Math.max(...parsedRows.map((r) => r.length), 0);

    let hasHeader = false;
    if (typeof hasHeaderOverride === "boolean") {
      hasHeader = hasHeaderOverride;
    } else {
      // Auto-detect header if first row contains known review headers or common column descriptors
      hasHeader = parsedRows.length > 1 && firstRow.some((cell) => {
        const c = (cell || "").trim().toLowerCase();
        return isKnownReviewHeader(c) || /^(id|author|name|date|rating|score|title|category|user|verified|feedback|body)$/i.test(c);
      });
    }

    const headers = hasHeader
      ? firstRow.map((cell, idx) => (cell || "").trim() || `Column ${idx + 1}`)
      : Array.from({ length: numColumns }, (_, idx) => `Column ${idx + 1}`);

    const dataRows = hasHeader ? parsedRows.slice(1) : parsedRows;
    const previewRows = dataRows.slice(0, 3);

    const candidateColumns = [];
    if (hasHeader) {
      headers.forEach((h, idx) => {
        if (isKnownReviewHeader(h)) candidateColumns.push(idx);
      });
    }

    let autoSelectedColIndex = null;
    let needsUserSelection = false;

    if (numColumns <= 1) {
      autoSelectedColIndex = 0;
      needsUserSelection = false;
    } else if (hasHeader) {
      if (candidateColumns.length === 1) {
        autoSelectedColIndex = candidateColumns[0];
        needsUserSelection = false;
      } else {
        autoSelectedColIndex = null;
        needsUserSelection = true;
      }
    } else {
      autoSelectedColIndex = null;
      needsUserSelection = true;
    }

    return {
      totalRows: parsedRows.length,
      numColumns,
      hasHeader,
      headers,
      dataRows,
      candidateColumns,
      autoSelectedColIndex,
      needsUserSelection,
      previewRows,
    };
  };

  const processBatchFileRows = (parsedRows, colIndex, deduplicate, config = DEFAULT_INPUT_CONFIG, hasHeaderOverride = null) => {
    if (!parsedRows || !parsedRows.length) {
      return { totalRows: 0, dataRowsCount: 0, hasHeader: false, headers: [], readyToSend: [], excluded: [], readyCount: 0, emptyCount: 0, cellTooLongCount: 0, outsideWordRangeCount: 0, duplicateCount: 0, nonEnglishCount: 0 };
    }

    const detection = detectCsvHeadersAndColumns(parsedRows, hasHeaderOverride);
    const hasHeader = detection.hasHeader;
    const startIndex = hasHeader ? 1 : 0;
    const dataRows = parsedRows.slice(startIndex);
    const headers = detection.headers;

    const targetCol = (colIndex !== null && colIndex !== undefined && Number.isInteger(Number(colIndex)))
      ? Number(colIndex)
      : detection.autoSelectedColIndex;

    if (targetCol === null || targetCol === undefined || targetCol < 0) {
      return {
        totalRows: parsedRows.length,
        dataRowsCount: dataRows.length,
        hasHeader,
        headers,
        selectedColumnIndex: null,
        needsColumnSelection: true,
        detection,
        readyToSend: [],
        excluded: [],
        readyCount: 0,
        emptyCount: 0,
        cellTooLongCount: 0,
        outsideWordRangeCount: 0,
        duplicateCount: 0,
        nonEnglishCount: 0,
      };
    }

    const seenDuplicates = new Map();
    const readyToSend = [];
    const excluded = [];
    let emptyCount = 0;
    let cellTooLongCount = 0;
    let outsideWordRangeCount = 0;
    let duplicateCount = 0;
    let nonEnglishCount = 0;

    const dateColInfo = hasHeader ? detectDateColumn(headers) : null;
    const reviewerColInfo = hasHeader ? detectReviewerColumn(headers) : null;
    const dateColIdx = dateColInfo ? dateColInfo.index : null;
    const reviewerColIdx = reviewerColInfo ? reviewerColInfo.index : null;

    let nonNullDateCount = 0;
    let nonNullReviewerCount = 0;

    for (let rowIndex = 0; rowIndex < dataRows.length; rowIndex++) {
      const originalRowIndex = startIndex + rowIndex + 1;
      const rowCells = dataRows[rowIndex];
      const cellText = (targetCol < rowCells.length ? rowCells[targetCol] : "") || "";
      const result = classifyRowExclusion(cellText, originalRowIndex, seenDuplicates, deduplicate, config);
      if (result.status === "ready") {
        let dateVal = null;
        if (dateColIdx !== null && dateColIdx < rowCells.length) {
          const rawDate = rowCells[dateColIdx];
          if (rawDate != null) {
            const trimmed = String(rawDate).trim();
            if (trimmed !== "") {
              dateVal = trimmed.slice(0, 100);
              nonNullDateCount++;
            }
          }
        }

        let reviewerVal = null;
        if (reviewerColIdx !== null && reviewerColIdx < rowCells.length) {
          const rawRev = rowCells[reviewerColIdx];
          if (rawRev != null) {
            const trimmed = String(rawRev).trim();
            if (trimmed !== "") {
              reviewerVal = trimmed.slice(0, 100);
              nonNullReviewerCount++;
            }
          }
        }

        readyToSend.push({
          originalRowIndex,
          text: result.text,
          words: result.words,
          date: dateVal,
          reviewer_id: reviewerVal,
        });
      } else {
        excluded.push({ originalRowIndex, text: cellText, reason: result.reason, words: result.words });
        if (result.reason === "Empty") emptyCount++;
        else if (result.reason === "Cell too long") cellTooLongCount++;
        else if (result.reason.startsWith("Outside word range")) outsideWordRangeCount++;
        else if (result.reason.startsWith("Duplicate of")) duplicateCount++;
        else if (result.reason.startsWith("Non-Latin script")) nonEnglishCount++;
      }
    }

    // If a detected column is empty for all ready rows, treat as not detected
    const activeDateColumn = (dateColInfo && nonNullDateCount > 0) ? dateColInfo.name : null;
    const activeReviewerColumn = (reviewerColInfo && nonNullReviewerCount > 0) ? reviewerColInfo.name : null;

    return {
      totalRows: parsedRows.length,
      dataRowsCount: dataRows.length,
      hasHeader,
      headers,
      selectedColumnIndex: targetCol,
      selectedColumnName: headers[targetCol] || `Column ${targetCol + 1}`,
      needsColumnSelection: false,
      detection,
      dateColumn: activeDateColumn,
      reviewerColumn: activeReviewerColumn,
      detectedDateColumnHeader: dateColInfo ? dateColInfo.name : null,
      detectedReviewerColumnHeader: reviewerColInfo ? reviewerColInfo.name : null,
      readyToSend,
      excluded,
      readyCount: readyToSend.length,
      emptyCount,
      cellTooLongCount,
      outsideWordRangeCount,
      duplicateCount,
      nonEnglishCount,
    };
  };

  const escapeCsvField = (value) => {
    let text = String(value ?? "");
    if (text.length > 0 && ["=", "+", "-", "@", "\t", "\r", "\n"].includes(text[0])) text = "'" + text;
    if (/[",\r\n\t;]/.test(text) || text.startsWith("'")) text = '"' + text.replace(/"/g, '""') + '"';
    return text;
  };

  const serializeCsvWithFormulaProtection = (rows) => rows.map((row) => row.map(escapeCsvField).join(",")).join("\r\n");

  const computeScoreHistogram = (scores, numBins = 10) => {
    const counts = Array(numBins).fill(0);
    let total = 0;
    if (Array.isArray(scores)) {
      for (const item of scores) {
        const val = typeof item === "number" ? item : (item && typeof item.score === "number" ? item.score : (item && typeof item.probability_cg === "number" ? item.probability_cg : NaN));
        if (!Number.isFinite(val)) continue;
        const s = Math.max(0, Math.min(1, val));
        let idx = Math.floor(s * numBins);
        if (idx >= numBins) idx = numBins - 1;
        counts[idx]++;
        total++;
      }
    }
    return {
      counts,
      total,
      numBins,
    };
  };

  const getApiBaseUrl = (doc = (typeof document !== "undefined" ? document : null)) => {
    if (!doc || typeof doc.querySelector !== "function") {
      return "";
    }
    const meta = doc.querySelector('meta[name="api-base-url"]');
    return meta && meta.content ? meta.content.trim().replace(/\/+$/, "") : "";
  };

  const apiUrl = (path, doc = (typeof document !== "undefined" ? document : null)) => `${getApiBaseUrl(doc)}${path}`;

  return {
    isNonNegInt, isFiniteNum, validateBandAndThreshold, DONUT_BORDERLINE_COLOR, formatBandBound, formatBandRange,
    escapeHtml, isNonLatinText, initMobileNav, getApiBaseUrl, apiUrl,
    DEFAULT_INPUT_CONFIG, MAX_BATCH_REVIEWS, PYTHON_SPACE_REGEX, PYTHON_SPACE_GLOBAL, PYTHON_SPACE_TRIM,
    countWordsAdvisory, detectDelimiter, parseCsv, classifyRowExclusion, processBatchFileRows,
    KNOWN_REVIEW_HEADERS, isKnownReviewHeader, detectCsvHeadersAndColumns,
    KNOWN_DATE_HEADERS, KNOWN_REVIEWER_HEADERS, KNOWN_TEXT_HEADERS,
    detectDateColumn, detectReviewerColumn,
    escapeCsvField, serializeCsvWithFormulaProtection, computeScoreHistogram,
  };
});
