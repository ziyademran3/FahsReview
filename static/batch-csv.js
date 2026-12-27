((root, factory) => {
  const csvUtils = typeof module === "object" && typeof module.exports === "object"
    ? require("./csv-utils.js")
    : root.FakeReviewCsvUtils;
  const api = factory(root, csvUtils);
  if (typeof module === "object" && typeof module.exports === "object") {
    module.exports = api;
  }
  if (root) {
    root.FakeReviewBatchCsv = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, (root, csvUtils) => {
  const {
    detectDelimiter,
    parseCsv,
    processBatchFileRows,
    computeScoreHistogram,
    serializeCsvWithFormulaProtection,
    detectCsvHeadersAndColumns,
    isKnownReviewHeader,
    escapeHtml: csvEscapeHtml,
    DONUT_BORDERLINE_COLOR,
    formatBandBound,
  } = csvUtils || {};

  const defaultEscapeHtml = csvEscapeHtml || ((str) => (str == null ? "" : String(str)));

  const formatCsvRowList = (rowNumbers) => {
    if (!Array.isArray(rowNumbers) || rowNumbers.length === 0) {
      return "rows unknown in your CSV file (header = row 1)";
    }
    const prefix = rowNumbers.length === 1 ? "row" : "rows";
    return `${prefix} ${rowNumbers.join(", ")} in your CSV file (header = row 1)`;
  };

  const mapSignalStatusText = (signalKey, signalObj) => {
    if (!signalObj || typeof signalObj !== "object") {
      return "Not checked: details unavailable";
    }
    const status = signalObj.status;
    const reason = typeof signalObj.reason === "string" ? signalObj.reason.trim() : "";

    if (signalKey === "near_copies") {
      if (status === "flagged") {
        const count = signalObj.clusters_count ?? (Array.isArray(signalObj.clusters) ? signalObj.clusters.length : 0);
        return `Pattern found: ${count} ${count === 1 ? "cluster" : "clusters"}`;
      }
      if (status === "hidden") {
        if (reason.startsWith("Fewer than ")) {
          return `Not enough data: ${reason}`;
        }
        if (reason.startsWith("No review pairs found") || reason.startsWith("No clusters of 2 or more")) {
          if (typeof signalObj.cutoff === "number") {
            return `Checked: no pattern found (cutoff ${signalObj.cutoff.toFixed(2)})`;
          }
          return "Checked: no pattern found";
        }
      }
      return "Not checked: details unavailable";
    }

    if (signalKey === "posting_bursts") {
      if (status === "flagged") {
        const count = signalObj.bursts_count ?? (Array.isArray(signalObj.bursts) ? signalObj.bursts.length : 0);
        return `Pattern found: ${count} ${count === 1 ? "burst window" : "burst windows"}`;
      }
      if (status === "disabled") {
        return reason ? `Not checked: ${reason}` : "Not checked: details unavailable";
      }
      if (status === "ignored") {
        return reason ? `Ignored: ${reason}` : "Not checked: details unavailable";
      }
      if (status === "hidden") {
        if (reason === "No date column provided") {
          return "Not checked: no date column detected";
        }
        if (reason.startsWith("Guard failed: fewer than ") || reason.startsWith("Guard failed: total date span ")) {
          return `Not enough data: ${reason}`;
        }
        if (reason.startsWith("Guard failed: no 3-day window reached ")) {
          return "Checked: no pattern found";
        }
      }
      return "Not checked: details unavailable";
    }

    if (signalKey === "repeated_reviewers") {
      if (status === "flagged") {
        const count = signalObj.repeated_reviewers_count ?? (Array.isArray(signalObj.repeated_reviewers) ? signalObj.repeated_reviewers.length : 0);
        return `Pattern found: ${count} reviewer ${count === 1 ? "ID" : "IDs"} appeared 3+ times`;
      }
      if (status === "ignored") {
        return reason ? `Ignored: ${reason}` : "Not checked: details unavailable";
      }
      if (status === "hidden") {
        if (reason === "No reviewer ID column provided") {
          return "Not checked: no reviewer ID column detected";
        }
        if (reason === "No usable reviewer IDs (all empty or placeholders)") {
          return "Not checked: no usable reviewer IDs";
        }
        if (reason.startsWith("No reviewer IDs appeared ")) {
          return "Checked: no pattern found";
        }
      }
      return "Not checked: details unavailable";
    }

    return "Not checked: details unavailable";
  };

  const renderScoreHistogram = (svgEl, scores, borderlineBand, threshold, counts3, computeScoreHistogramFn) => {
    if (!svgEl) return;
    const lo = typeof borderlineBand?.lo === "number" && Number.isFinite(borderlineBand.lo) ? borderlineBand.lo : null;
    const hi = typeof borderlineBand?.hi === "number" && Number.isFinite(borderlineBand.hi) ? borderlineBand.hi : null;
    const thresh = typeof threshold === "number" && Number.isFinite(threshold) ? threshold : null;
    const hasBand = lo !== null && hi !== null;
    const hist = computeScoreHistogramFn ? computeScoreHistogramFn(scores, 10) : { counts: Array(10).fill(0), total: 0 };

    const lowerCount = counts3?.lower ?? 0;
    const boCount = counts3?.borderline ?? 0;
    const hiCount = counts3?.higher ?? 0;

    svgEl.setAttribute(
      "aria-label",
      hasBand
        ? `Histogram of review counts by model score. ${lowerCount} reviews score below ${formatBandBound(lo)}, ${boCount} are borderline, ${hiCount} are above ${formatBandBound(hi)}.`
        : `Histogram of review counts by model score. ${lowerCount} Lower, ${boCount} Borderline, ${hiCount} Higher.`
    );

    const maxCount = Math.max(...hist.counts, 1);
    let scaleCeil = 4;
    if (maxCount > 4 && maxCount <= 10) scaleCeil = 10;
    else if (maxCount > 10 && maxCount <= 20) scaleCeil = 20;
    else if (maxCount > 20) scaleCeil = Math.ceil(maxCount / 10) * 10;

    const yTicks = [scaleCeil, scaleCeil * 0.75, scaleCeil * 0.5, scaleCeil * 0.25, 0];
    const yGridLines = [30.0, 77.5, 125.0, 172.5, 220.0];

    let svgHtml = `<g font-size="11" fill="#6b7280" font-family="Inter,sans-serif">`;
    if (hasBand) {
      const bandX = 40 + lo * 660;
      const bandW = (hi - lo) * 660;
      svgHtml += `<rect x="${bandX.toFixed(1)}" y="30" width="${bandW.toFixed(1)}" height="190" fill="#eef0f6"/>`;
    }

    svgHtml += `<g stroke="#e3e6ef">`;
    for (let i = 0; i < 5; i++) {
      svgHtml += `<line x1="40" y1="${yGridLines[i].toFixed(1)}" x2="700" y2="${yGridLines[i].toFixed(1)}"/>`;
    }
    svgHtml += `</g>`;

    for (let i = 0; i < 5; i++) {
      const tickVal = Number.isInteger(yTicks[i]) ? String(yTicks[i]) : yTicks[i].toFixed(1);
      svgHtml += `<text x="28" y="${(yGridLines[i] + 4).toFixed(1)}" text-anchor="end">${tickVal}</text>`;
    }

    for (let i = 0; i < 10; i++) {
      const barX = 40 + i * 66 + 6;
      const count = hist.counts[i];
      const barH = scaleCeil > 0 ? (count / scaleCeil) * 190 : 0;
      const barY = 220.0 - barH;
      const center = (i + 0.5) / 10;
      const color = hasBand ? (center < lo ? "#0a2cf5" : (center > hi ? "#f2705e" : DONUT_BORDERLINE_COLOR)) : "#0a2cf5";

      if (barH > 0) {
        svgHtml += `<rect x="${barX}" y="${barY.toFixed(1)}" width="54" height="${barH.toFixed(1)}" rx="4" fill="${color}"/>`;
        svgHtml += `<text x="${barX + 27}" y="${(barY - 6).toFixed(1)}" text-anchor="middle" fill="#1a1d3a" font-weight="600">${count}</text>`;
      }
    }

    if (thresh !== null) {
      const threshX = 40 + thresh * 660;
      svgHtml += `<line x1="${threshX.toFixed(1)}" y1="30" x2="${threshX.toFixed(1)}" y2="220" stroke="#1a1d3a" stroke-dasharray="4 4"/>`;
      svgHtml += `<text x="${threshX.toFixed(1)}" y="22" text-anchor="middle" fill="#1a1d3a" font-weight="600">Threshold ${thresh.toFixed(2)}</text>`;
    }
    if (hasBand) {
      svgHtml += `<text x="700" y="22" text-anchor="end">Borderline band ${formatBandBound(lo)} \u2013 ${formatBandBound(hi)}</text>`;
    }

    for (let i = 0; i <= 10; i++) {
      const x = 40 + i * 66;
      const label = i === 10 ? "1" : (i * 0.1).toFixed(1).replace(/\.0$/, "");
      svgHtml += `<text x="${x}" y="240" text-anchor="middle">${label}</text>`;
    }
    svgHtml += `<text x="370" y="262" text-anchor="middle">Model Score (number of reviews per 0.1 range)</text>`;
    svgHtml += `</g>`;

    svgEl.innerHTML = svgHtml;
  };

  const renderHighestScoringList = (doc, listEl, reviews, escapeHtmlFn = defaultEscapeHtml, onInspectReview = null) => {
    if (!listEl || !doc) return;
    listEl.innerHTML = "";
    const getScore = (r) => (typeof r.probability_cg === "number" ? r.probability_cg : r.score);
    const top3 = (reviews || [])
      .filter(r => typeof getScore(r) === "number")
      .slice()
      .sort((a, b) => getScore(b) - getScore(a))
      .slice(0, 3);

    top3.forEach((item, idx) => {
      const numericScore = getScore(item);
      const scoreVal = numericScore.toFixed(2);
      const pillClass = item.classification === "higher" ? "hi" : (item.classification === "borderline" ? "bo" : "lo");
      const pillText = item.classification ? (item.classification.charAt(0).toUpperCase() + item.classification.slice(1)) : "Higher";

      if (idx > 0) {
        const sep = doc.createElement("div");
        sep.className = "rv-sep";
        listEl.appendChild(sep);
      }

      const itemDiv = doc.createElement("div");
      itemDiv.className = "rv";
      const displayText = item.text.length > 120 ? item.text.slice(0, 117) + "…" : item.text;
      itemDiv.innerHTML = `
        <div class="sc ${pillClass}">${scoreVal}</div>
        <div>
          <div style="font-size:12px;line-height:1.5">${escapeHtmlFn(displayText)}</div>
          <div class="rv-actions" style="margin-top:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="pill ${pillClass}">${pillText}</span></div>
        </div>
      `;
      if (typeof onInspectReview === "function" && typeof itemDiv.querySelector === "function") {
        const actionsWrap = itemDiv.querySelector(".rv-actions");
        if (actionsWrap) {
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "btn btn-xs";
          btn.textContent = "Inspect signals";
          btn.addEventListener("click", () => onInspectReview({
            text: item.text,
            score: numericScore,
            classification: item.classification || "higher",
            triggerEl: btn,
          }));
          actionsWrap.appendChild(btn);
        }
      }
      listEl.appendChild(itemDiv);
    });
  };

  const buildPriorityRowMap = (signals) => {
    const map = new Map();
    if (!signals || typeof signals !== "object") return map;
    const addRows = (rowNumbers, reason) => {
      if (!Array.isArray(rowNumbers)) return;
      rowNumbers.forEach((rn) => {
        if (!map.has(rn)) map.set(rn, new Set());
        map.get(rn).add(reason);
      });
    };
    const nc = signals.near_copies;
    if (nc && nc.status === "flagged" && Array.isArray(nc.clusters)) {
      nc.clusters.forEach((c) => addRows(c.row_numbers, "Near-copy"));
    }
    const pb = signals.posting_bursts;
    if (pb && pb.status === "flagged" && Array.isArray(pb.bursts)) {
      pb.bursts.forEach((b) => addRows(b.row_numbers, "Posting burst"));
    }
    const rr = signals.repeated_reviewers;
    if (rr && rr.status === "flagged" && Array.isArray(rr.repeated_reviewers)) {
      rr.repeated_reviewers.forEach((r) => addRows(r.row_numbers, "Repeated reviewer"));
    }
    return map;
  };

  const buildSmartBatchSummary = ({
    analyzedCount = 0,
    counts3 = {},
    meanScore = 0,
    threshold = null,
    behavioralSignals = null,
    priorityCount = 0,
    trimmedCount = 0,
  }) => {
    if (!analyzedCount) return "No valid reviews were analyzed in this batch.";
    const lo = counts3?.lower ?? 0;
    const bo = counts3?.borderline ?? 0;
    const hi = counts3?.higher ?? 0;
    const pct = (n) => `${Math.round((n / analyzedCount) * 100)}%`;

    const parts = [];
    if (hi >= lo && hi >= bo && hi > 0) {
      parts.push(`${hi} of ${analyzedCount} reviews (${pct(hi)}) scored Higher (AI-leaning), with ${lo} Lower (${pct(lo)}) and ${bo} Borderline (${pct(bo)}).`);
    } else if (lo >= hi && lo >= bo && lo > 0) {
      parts.push(`Most reviews (${lo} of ${analyzedCount}, ${pct(lo)}) scored Lower, while ${hi} (${pct(hi)}) scored Higher and ${bo} (${pct(bo)}) fell in the Borderline zone.`);
    } else {
      parts.push(`${analyzedCount} reviews analyzed: ${lo} Lower (${pct(lo)}), ${bo} Borderline (${pct(bo)}), and ${hi} Higher (${pct(hi)}).`);
    }

    if (typeof threshold === "number" && Number.isFinite(threshold)) {
      parts.push(`Mean score is ${meanScore.toFixed(2)} (threshold ${threshold.toFixed(2)}).`);
    }

    if (behavioralSignals && typeof behavioralSignals === "object" && behavioralSignals.status !== "unavailable") {
      const flagged = [];
      if (behavioralSignals.near_copies?.status === "flagged") {
        const c = behavioralSignals.near_copies.clusters_count ?? behavioralSignals.near_copies.clusters?.length ?? 0;
        flagged.push(`${c} near-copy ${c === 1 ? "cluster" : "clusters"}`);
      }
      if (behavioralSignals.posting_bursts?.status === "flagged") {
        const b = behavioralSignals.posting_bursts.bursts_count ?? behavioralSignals.posting_bursts.bursts?.length ?? 0;
        flagged.push(`${b} posting ${b === 1 ? "burst" : "bursts"}`);
      }
      if (behavioralSignals.repeated_reviewers?.status === "flagged") {
        const r = behavioralSignals.repeated_reviewers.repeated_reviewers_count ?? behavioralSignals.repeated_reviewers.repeated_reviewers?.length ?? 0;
        flagged.push(`${r} repeated ${r === 1 ? "reviewer" : "reviewers"}`);
      }
      if (flagged.length) {
        parts.push(`Behavioral checks flagged ${flagged.join(", ")}.`);
      } else {
        parts.push("No behavioral anomalies were flagged in this batch.");
      }
    }

    if (priorityCount > 0) {
      parts.push(`${priorityCount} ${priorityCount === 1 ? "review" : "reviews"} scored Higher/Borderline and also appeared in behavioral patterns — prioritize checking ${priorityCount === 1 ? "it" : "these"} first.`);
    }
    if (trimmedCount > 0) {
      parts.push(`Note: ${trimmedCount} valid ${trimmedCount === 1 ? "row" : "rows"} beyond the batch limit were omitted.`);
    }
    return parts.join(" ");
  };

  const renderExcludedRowsDetails = (doc, { detailsEl, summaryEl, tbodyEl, noteEl, rows, titlePrefix = "Excluded rows" }) => {
    if (!detailsEl || !tbodyEl || !doc) return;
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) {
      detailsEl.hidden = true;
      if (typeof detailsEl.open === "boolean") detailsEl.open = false;
      tbodyEl.innerHTML = "";
      if (noteEl) noteEl.textContent = "";
      return;
    }

    detailsEl.hidden = false;
    if (summaryEl) summaryEl.textContent = `${titlePrefix} (${list.length})`;
    tbodyEl.innerHTML = "";

    const MAX_DISPLAY = 100;
    const visible = list.slice(0, MAX_DISPLAY);
    visible.forEach((item) => {
      const tr = doc.createElement("tr");
      const tdRow = doc.createElement("td");
      tdRow.className = "col-num";
      tdRow.textContent = String(item.originalRowIndex ?? item.row ?? "—");

      const tdText = doc.createElement("td");
      const rawText = String(item.text ?? "").trim();
      tdText.textContent = rawText ? (rawText.length > 90 ? rawText.slice(0, 87) + "…" : rawText) : "(empty)";

      const tdReason = doc.createElement("td");
      tdReason.textContent = String(item.reason ?? "Excluded");

      tr.appendChild(tdRow);
      tr.appendChild(tdText);
      tr.appendChild(tdReason);
      tbodyEl.appendChild(tr);
    });

    if (noteEl) {
      noteEl.textContent = list.length > MAX_DISPLAY
        ? `Showing first ${MAX_DISPLAY} of ${list.length} rows. Use Export CSV to view all excluded rows.`
        : "";
    }
  };

  const renderBehavioralSignalsCard = (doc, signals) => {
    const card = doc.querySelector("#batch-behavioral-signals-card");
    if (!card) return;

    const disclaimerEl = doc.querySelector("#behavioral-signals-disclaimer");
    const unavailableEl = doc.querySelector("#behavioral-signals-unavailable");
    const rowsEl = doc.querySelector("#behavioral-signals-rows");
    const detailsEl = doc.querySelector("#behavioral-signals-details");

    if (rowsEl) rowsEl.innerHTML = "";
    if (detailsEl) detailsEl.innerHTML = "";

    card.hidden = false;

    if (!signals || typeof signals !== "object" || signals.status === "unavailable") {
      if (disclaimerEl) {
        disclaimerEl.hidden = true;
        disclaimerEl.textContent = "";
      }
      if (unavailableEl) {
        unavailableEl.hidden = false;
        unavailableEl.textContent = "Pattern checks unavailable for this batch.";
      }
      return;
    }

    if (unavailableEl) {
      unavailableEl.hidden = true;
      unavailableEl.textContent = "";
    }

    if (disclaimerEl) {
      disclaimerEl.hidden = false;
      disclaimerEl.textContent = signals.disclaimer || "Behavioral signals are patterns that may suggest manipulation, human review needed. They are never proof, never combined into the model score, and never constitute a single 'fake' verdict.";
    }

    const signalDefs = [
      { key: "near_copies", label: "Near-copies / templated text" },
      { key: "posting_bursts", label: "Posting bursts" },
      { key: "repeated_reviewers", label: "Repeated reviewers" },
    ];

    if (rowsEl) {
      signalDefs.forEach(({ key, label }) => {
        const dr = doc.createElement("div");
        dr.className = "dr";
        const nameSpan = doc.createElement("span");
        nameSpan.textContent = label;
        const valSpan = doc.createElement("span");
        valSpan.textContent = mapSignalStatusText(key, signals[key]);
        dr.appendChild(nameSpan);
        dr.appendChild(valSpan);
        rowsEl.appendChild(dr);
      });
    }

    if (!detailsEl) return;

    const makeDetailsSection = (titleText) => {
      const wrapper = doc.createElement("div");
      wrapper.className = "influence-body";
      const details = doc.createElement("details");
      details.className = "influence-card";
      const summary = doc.createElement("summary");
      summary.className = "influence-summary";
      const arrow = doc.createElement("span");
      arrow.className = "influence-arrow";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "\u25B8";
      const title = doc.createElement("span");
      title.className = "file-name-badge";
      title.textContent = titleText;
      summary.appendChild(arrow);
      summary.appendChild(title);
      const body = doc.createElement("div");
      body.className = "influence-body";
      details.appendChild(summary);
      details.appendChild(body);
      wrapper.appendChild(details);
      return { wrapper, details, body };
    };

    const nc = signals.near_copies;
    if (nc && nc.status === "flagged" && Array.isArray(nc.clusters) && nc.clusters.length > 0) {
      const { wrapper, body } = makeDetailsSection(`Cluster details (${nc.clusters.length})`);
      const chainNote = doc.createElement("p");
      chainNote.className = "muted";
      chainNote.textContent = "Members in a cluster may be linked in a chain, so not every pair in the cluster necessarily reaches the cut-off.";
      body.appendChild(chainNote);

      const ul = doc.createElement("ul");
      ul.className = "l";
      nc.clusters.forEach((cluster, idx) => {
        const li = doc.createElement("li");
        const lowSim = typeof cluster.lowest_similarity === "number" ? cluster.lowest_similarity.toFixed(4) : String(cluster.lowest_similarity ?? "");
        const highSim = typeof cluster.highest_similarity === "number" ? cluster.highest_similarity.toFixed(4) : String(cluster.highest_similarity ?? "");
        const headerDiv = doc.createElement("div");
        headerDiv.textContent = `Cluster ${idx + 1}: ${cluster.member_count} reviews · linked-pair similarity ${lowSim} to ${highSim} · ${formatCsvRowList(cluster.row_numbers)}`;
        li.appendChild(headerDiv);

        if (Array.isArray(cluster.sample_texts) && cluster.sample_texts.length > 0) {
          const previewList = doc.createElement("ul");
          previewList.className = "l";
          cluster.sample_texts.forEach((txt) => {
            const pLi = doc.createElement("li");
            pLi.className = "muted";
            pLi.textContent = String(txt ?? "");
            previewList.appendChild(pLi);
          });
          li.appendChild(previewList);
        }
        ul.appendChild(li);
      });
      body.appendChild(ul);
      detailsEl.appendChild(wrapper);
    }

    const pb = signals.posting_bursts;
    if (pb && pb.status === "flagged" && Array.isArray(pb.bursts) && pb.bursts.length > 0) {
      const { wrapper, body } = makeDetailsSection(`Burst window details (${pb.bursts.length})`);
      const ul = doc.createElement("ul");
      ul.className = "l";
      pb.bursts.forEach((burst) => {
        const li = doc.createElement("li");
        li.textContent = `${burst.start_date} to ${burst.end_date}: ${burst.review_count} reviews (expected ${burst.expected_count}, ${burst.burst_ratio}x rate) · ${formatCsvRowList(burst.row_numbers)}`;
        ul.appendChild(li);
      });
      body.appendChild(ul);
      detailsEl.appendChild(wrapper);
    }

    const rr = signals.repeated_reviewers;
    if (rr && rr.status === "flagged" && Array.isArray(rr.repeated_reviewers) && rr.repeated_reviewers.length > 0) {
      const { wrapper, body } = makeDetailsSection(`Repeated reviewer details (${rr.repeated_reviewers.length})`);
      const contextNote = doc.createElement("p");
      contextNote.className = "muted";
      contextNote.textContent = rr.single_product_context_note || "Treated as meaningful primarily for reviews of a single-product upload (repeated reviews across different products are common and expected).";
      body.appendChild(contextNote);

      const ul = doc.createElement("ul");
      ul.className = "l";
      rr.repeated_reviewers.forEach((item) => {
        const li = doc.createElement("li");
        li.textContent = `${String(item.reviewer_id ?? "")} (${item.count} reviews) · ${formatCsvRowList(item.row_numbers)}`;
        ul.appendChild(li);
      });
      body.appendChild(ul);
      detailsEl.appendChild(wrapper);
    }

    const rowNote = doc.createElement("p");
    rowNote.className = "muted";
    rowNote.textContent = "Row numbers refer to your CSV file (header = row 1). The # column in the table below counts only the analyzed reviews, so it can differ when rows were excluded.";
    detailsEl.appendChild(rowNote);
  };

  const initBatchCsv = ({
    document: doc = (typeof document !== "undefined" ? document : null),
    window: win = (typeof window !== "undefined" ? window : null),
    inputConfig = { min_words: 5, max_words: 300, max_batch_reviews: 500, max_review_chars: 10000 },
    saveAuditToHistory = () => {},
    escapeHtml = defaultEscapeHtml,
    onAnalysisComplete = null,
    onReset = null,
    onInspectReview = null,
  } = {}) => {
    if (!doc) return null;

    const csvBatchForm = doc.querySelector("#csv-batch-form");
    const fileDropZone = doc.querySelector("#file-drop-zone");
    if (!csvBatchForm && !fileDropZone) return null;

    const csvFileInput = doc.querySelector("#csv-file-input");
    const browseBtn = doc.querySelector("#browse-btn");
    const fileSelectedInfo = doc.querySelector("#file-selected-info");
    const fileNameBadge = doc.querySelector("#file-name-badge");
    const removeFileBtn = doc.querySelector("#remove-file-btn");
    const toggleCsvPreviewBtn = doc.querySelector("#toggle-csv-preview-btn");
    const csvSubmitBtn = doc.querySelector("#csv-submit-btn");
    const cancelBatchBtn = doc.querySelector("#cancel-batch-btn");
    const csvErrorMessage = doc.querySelector("#csv-error-message");

    const csvPreviewContainer = doc.querySelector("#csv-preview-container");
    const csvColumnConfig = doc.querySelector("#csv-column-config");
    const previewTotalRows = doc.querySelector("#preview-total-rows");
    const previewValidRows = doc.querySelector("#preview-valid-rows");
    const previewExcludedRows = doc.querySelector("#preview-excluded-rows");
    const csvColumnSelect = doc.querySelector("#csv-column-select");
    const csvColumnStatusBadge = doc.querySelector("#csv-column-status-badge");
    const csvHeaderToggle = doc.querySelector("#csv-header-toggle");
    const csvDetectedSignalsInfo = doc.querySelector("#csv-detected-signals-info");
    const csvColumnPreviewWrap = doc.querySelector("#csv-column-preview-wrap");
    const csvColumnPreviewThead = doc.querySelector("#csv-column-preview-thead");
    const csvColumnPreviewTbody = doc.querySelector("#csv-column-preview-tbody");

    const batchResultsContainer = doc.querySelector("#batch-results-container");
    const batchKpiAnalyzed = doc.querySelector("#batch-kpi-analyzed");
    const batchKpiDuplicates = doc.querySelector("#batch-kpi-duplicates");
    const batchKpiMean = doc.querySelector("#batch-kpi-mean");
    const batchKpiThreshold = doc.querySelector("#batch-kpi-threshold");
    const batchKpiHigher = doc.querySelector("#batch-kpi-higher");
    const batchKpiHigherPct = doc.querySelector("#batch-kpi-higher-pct");

    const batchHistogramSvg = doc.querySelector("#batch-histogram-svg");
    const batchDonut = doc.querySelector("#batch-donut");
    const batchDonutCenterCount = doc.querySelector("#batch-donut-center-count");
    const batchDonutLo = doc.querySelector("#batch-donut-lo");
    const batchDonutBo = doc.querySelector("#batch-donut-bo");
    const batchDonutHi = doc.querySelector("#batch-donut-hi");

    const exportCsvBtn = doc.querySelector("#export-csv-btn");
    const batchFilterSeg = doc.querySelector("#batch-filter-seg");
    const batchFilterAll = doc.querySelector("#batch-filter-all");
    const batchFilterLo = doc.querySelector("#batch-filter-lo");
    const batchFilterBo = doc.querySelector("#batch-filter-bo");
    const batchFilterHi = doc.querySelector("#batch-filter-hi");
    const batchFilterPriority = doc.querySelector("#batch-filter-priority");

    const csvLimitWarning = doc.querySelector("#csv-limit-warning");
    const csvPreviewExcludedDetails = doc.querySelector("#csv-preview-excluded-details");
    const csvPreviewExcludedSummary = doc.querySelector("#csv-preview-excluded-summary");
    const csvPreviewExcludedTbody = doc.querySelector("#csv-preview-excluded-tbody");
    const csvPreviewExcludedNote = doc.querySelector("#csv-preview-excluded-note");

    const batchSmartSummary = doc.querySelector("#batch-smart-summary");
    const batchSmartSummaryText = doc.querySelector("#batch-smart-summary-text");
    const batchLimitWarning = doc.querySelector("#batch-limit-warning");
    const batchExcludedDetails = doc.querySelector("#batch-excluded-details");
    const batchExcludedSummary = doc.querySelector("#batch-excluded-summary");
    const batchExcludedTbody = doc.querySelector("#batch-excluded-tbody");
    const batchExcludedNote = doc.querySelector("#batch-excluded-note");

    const batchResultsTable = doc.querySelector("#batch-results-table");
    const batchResultsTbody = doc.querySelector("#batch-results-tbody");
    const batchPaginationControls = doc.querySelector("#batch-pagination-controls");
    const batchPaginationInfo = doc.querySelector("#batch-pagination-info");
    const batchPrevBtn = doc.querySelector("#batch-prev-btn");
    const batchNextBtn = doc.querySelector("#batch-next-btn");
    const batchHighestScoringList = doc.querySelector("#batch-highest-scoring-list");

    let csvBatchState = {
      file: null,
      processed: null,
      abortController: null,
      batchResponse: null,
      allRows: [],
      filter: "all",
      sortKey: "score",
      sortDir: "desc",
      currentPage: 1,
      pageSize: 10,
    };

    const resetBatchFileState = () => {
      if (typeof onReset === "function") {
        onReset();
      }
      if (csvBatchState.abortController) {
        csvBatchState.abortController.abort();
        csvBatchState.abortController = null;
      }
      csvBatchState = {
        file: null,
        processed: null,
        parsed: null,
        selectedColumnIndex: null,
        detection: null,
        abortController: null,
        batchResponse: null,
        allRows: [],
        filter: "all",
        sortKey: "score",
        sortDir: "desc",
        currentPage: 1,
        pageSize: 10,
      };
      if (csvFileInput) csvFileInput.value = "";
      if (fileDropZone) fileDropZone.classList.remove("dragover");
      if (fileSelectedInfo) fileSelectedInfo.hidden = true;
      if (removeFileBtn) removeFileBtn.hidden = true;
      if (toggleCsvPreviewBtn) toggleCsvPreviewBtn.style.display = "none";
      if (cancelBatchBtn) cancelBatchBtn.hidden = true;
      if (csvPreviewContainer) csvPreviewContainer.hidden = true;
      if (csvColumnConfig) csvColumnConfig.hidden = false;
      if (batchResultsContainer) batchResultsContainer.hidden = true;
      const sigCard = doc.querySelector("#batch-behavioral-signals-card");
      if (sigCard) sigCard.hidden = true;
      const sigRows = doc.querySelector("#behavioral-signals-rows");
      if (sigRows) sigRows.innerHTML = "";
      const sigDetails = doc.querySelector("#behavioral-signals-details");
      if (sigDetails) sigDetails.innerHTML = "";
      if (csvErrorMessage) csvErrorMessage.textContent = "";
      if (csvColumnSelect) csvColumnSelect.innerHTML = "";
      if (csvColumnStatusBadge) {
        csvColumnStatusBadge.style.display = "none";
        csvColumnStatusBadge.textContent = "";
      }
      if (csvDetectedSignalsInfo) csvDetectedSignalsInfo.textContent = "";
      if (csvColumnPreviewWrap) csvColumnPreviewWrap.hidden = true;
      if (csvColumnPreviewThead) csvColumnPreviewThead.innerHTML = "";
      if (csvColumnPreviewTbody) csvColumnPreviewTbody.innerHTML = "";
      if (csvLimitWarning) {
        csvLimitWarning.hidden = true;
        csvLimitWarning.textContent = "";
      }
      if (csvPreviewExcludedDetails) {
        csvPreviewExcludedDetails.hidden = true;
        if (typeof csvPreviewExcludedDetails.open === "boolean") csvPreviewExcludedDetails.open = false;
      }
      if (csvPreviewExcludedTbody) csvPreviewExcludedTbody.innerHTML = "";
      if (batchSmartSummary) batchSmartSummary.hidden = true;
      if (batchSmartSummaryText) batchSmartSummaryText.textContent = "";
      if (batchLimitWarning) {
        batchLimitWarning.hidden = true;
        batchLimitWarning.textContent = "";
      }
      if (batchExcludedDetails) {
        batchExcludedDetails.hidden = true;
        if (typeof batchExcludedDetails.open === "boolean") batchExcludedDetails.open = false;
      }
      if (batchExcludedTbody) batchExcludedTbody.innerHTML = "";
      if (batchFilterPriority) batchFilterPriority.hidden = true;
      if (csvHeaderToggle) csvHeaderToggle.checked = true;
      syncCsvSubmitButton();
      if (browseBtn && typeof browseBtn.focus === "function") {
        browseBtn.focus();
      }
    };

    const syncCsvSubmitButton = () => {
      if (!csvSubmitBtn) return;
      csvSubmitBtn.removeAttribute("aria-busy");
      if (!csvBatchState.file) {
        csvSubmitBtn.hidden = true;
        csvSubmitBtn.disabled = true;
        csvSubmitBtn.textContent = "Analyze reviews \u2192";
        return;
      }
      csvSubmitBtn.hidden = false;
      if (csvBatchState.selectedColumnIndex === null) {
        csvSubmitBtn.disabled = true;
        csvSubmitBtn.textContent = "Select a review column \u2192";
      } else if (csvBatchState.processed && csvBatchState.processed.readyCount > 0) {
        const limit = inputConfig?.max_batch_reviews || 500;
        const countToSend = Math.min(csvBatchState.processed.readyCount, limit);
        csvSubmitBtn.disabled = false;
        csvSubmitBtn.textContent = csvBatchState.processed.readyCount > limit
          ? `Analyze first ${countToSend} reviews \u2192`
          : `Analyze ${countToSend} reviews \u2192`;
      } else {
        csvSubmitBtn.disabled = true;
        csvSubmitBtn.textContent = "No valid reviews in this column";
      }
    };

    const renderBatchHistogram = (scores, borderlineBand, threshold, counts3) => {
      renderScoreHistogram(batchHistogramSvg, scores, borderlineBand, threshold, counts3, computeScoreHistogram);
    };

    const renderBatchDonut = (total, counts3) => {
      if (!batchDonut) return;
      const loCount = counts3?.lower ?? 0;
      const boCount = counts3?.borderline ?? 0;
      const hiCount = counts3?.higher ?? 0;

      const loPct = total > 0 ? (loCount / total * 100) : 0;
      const boPct = total > 0 ? (boCount / total * 100) : 0;
      const hiPct = total > 0 ? (hiCount / total * 100) : 0;

      const c1 = loPct;
      const c2 = loPct + boPct;

      if (total > 0) {
        batchDonut.style.background = `conic-gradient(var(--chart-or, #0a2cf5) 0 ${c1.toFixed(2)}%, var(--chart-bo, ${DONUT_BORDERLINE_COLOR}) ${c1.toFixed(2)}% ${c2.toFixed(2)}%, var(--chart-cg, #f2705e) ${c2.toFixed(2)}% 100%)`;
        batchDonut.removeAttribute("data-empty");
      } else {
        batchDonut.style.background = "conic-gradient(#eeeeee 0% 100%)";
        batchDonut.setAttribute("data-empty", "true");
      }
      batchDonut.setAttribute("aria-label", `${loCount} lower, ${boCount} borderline, ${hiCount} higher`);

      if (batchDonutCenterCount) batchDonutCenterCount.textContent = String(total);
      if (batchDonutLo) batchDonutLo.textContent = `${loCount} (${loPct.toFixed(1)}%)`;
      if (batchDonutBo) batchDonutBo.textContent = `${boCount} (${boPct.toFixed(1)}%)`;
      if (batchDonutHi) batchDonutHi.textContent = `${hiCount} (${hiPct.toFixed(1)}%)`;
    };

    const renderBatchResultsTable = () => {
      if (!batchResultsTbody) return;

      let rows = csvBatchState.allRows.slice();

      // Filter
      if (csvBatchState.filter === "priority") {
        rows = rows.filter(r => r.isPriority);
      } else if (csvBatchState.filter !== "all") {
        rows = rows.filter(r => r.classification === csvBatchState.filter);
      }

      // Sort
      rows.sort((a, b) => {
        let valA, valB;
        if (csvBatchState.sortKey === "index") {
          valA = a.index;
          valB = b.index;
        } else if (csvBatchState.sortKey === "or") {
          valA = typeof a.score === "number" ? (1 - a.score) : -1;
          valB = typeof b.score === "number" ? (1 - b.score) : -1;
        } else if (csvBatchState.sortKey === "classification") {
          valA = a.classification || "";
          valB = b.classification || "";
        } else {
          valA = typeof a.score === "number" ? a.score : -1;
          valB = typeof b.score === "number" ? b.score : -1;
        }

        let cmp = 0;
        if (typeof valA === "number" && typeof valB === "number") {
          cmp = valA - valB;
        } else {
          cmp = String(valA).localeCompare(String(valB));
        }
        return csvBatchState.sortDir === "desc" ? -cmp : cmp;
      });

      // Pagination
      const totalFiltered = rows.length;
      const totalPages = Math.ceil(totalFiltered / csvBatchState.pageSize) || 1;
      if (csvBatchState.currentPage > totalPages) csvBatchState.currentPage = totalPages;
      if (csvBatchState.currentPage < 1) csvBatchState.currentPage = 1;

      const startIdx = (csvBatchState.currentPage - 1) * csvBatchState.pageSize;
      const endIdx = Math.min(startIdx + csvBatchState.pageSize, totalFiltered);
      const pageRows = rows.slice(startIdx, endIdx);

      batchResultsTbody.innerHTML = "";
      pageRows.forEach(r => {
        const tr = doc.createElement("tr");
        const hasScore = typeof r.score === "number";
        const scoreText = hasScore ? r.score.toFixed(2) : "—";
        const orText = hasScore ? `${Math.round((1 - r.score) * 100)}%` : "—";
        const cgText = hasScore ? `${Math.round(r.score * 100)}%` : "—";
        const pillClass = r.classification === "higher" ? "hi" : (r.classification === "borderline" ? "bo" : (r.classification === "lower" ? "lo" : ""));
        const pillHtml = pillClass
          ? `<span class="pill ${pillClass}">${r.classification.charAt(0).toUpperCase() + r.classification.slice(1)}</span>`
          : `<span>${escapeHtml(r.classification || "")}</span>`;
        const priorityHtml = r.isPriority
          ? `<span class="priority-badge" title="${escapeHtml((r.priorityReasons || []).join(", "))}">Pattern + AI</span>`
          : "";
        const displayText = r.text.length > 90 ? r.text.slice(0, 87) + "…" : r.text;

        tr.innerHTML = `<td class="col-num">${r.index}</td><td>${escapeHtml(displayText)}</td><td class="col-num">${scoreText}</td><td class="col-num">${orText}</td><td class="col-num">${cgText}</td><td>${pillHtml}${priorityHtml}</td>`;
        if (typeof onInspectReview === "function") {
          const tdAction = doc.createElement("td");
          if (hasScore) {
            const inspectBtn = doc.createElement("button");
            inspectBtn.type = "button";
            inspectBtn.className = "btn btn-xs";
            inspectBtn.textContent = "Inspect";
            inspectBtn.setAttribute("aria-label", `Inspect signals for row ${r.index}`);
            inspectBtn.addEventListener("click", () => onInspectReview({
              text: r.text,
              score: r.score,
              classification: r.classification,
              triggerEl: inspectBtn,
            }));
            tdAction.appendChild(inspectBtn);
          } else {
            tdAction.textContent = "—";
          }
          tr.appendChild(tdAction);
        }
        batchResultsTbody.appendChild(tr);
      });

      if (batchPaginationControls) {
        batchPaginationControls.style.display = totalPages > 1 ? "flex" : "none";
      }
      if (batchPaginationInfo) {
        batchPaginationInfo.textContent = totalFiltered > 0
          ? `Showing ${startIdx + 1}–${endIdx} of ${totalFiltered}`
          : "Showing 0 of 0";
      }
      if (batchPrevBtn) batchPrevBtn.disabled = csvBatchState.currentPage <= 1;
      if (batchNextBtn) batchNextBtn.disabled = csvBatchState.currentPage >= totalPages;

      const indIdx = doc.querySelector("#batch-sort-index-ind");
      const indScore = doc.querySelector("#batch-sort-score-ind");
      const indOr = doc.querySelector("#batch-sort-or-ind");
      const indCg = doc.querySelector("#batch-sort-cg-ind");
      const indClass = doc.querySelector("#batch-sort-class-ind");
      if (indIdx) indIdx.textContent = csvBatchState.sortKey === "index" ? (csvBatchState.sortDir === "asc" ? "↑" : "↓") : "↕";
      if (indScore) indScore.textContent = csvBatchState.sortKey === "score" ? (csvBatchState.sortDir === "asc" ? "↑" : "↓") : "↕";
      if (indOr) indOr.textContent = csvBatchState.sortKey === "or" ? (csvBatchState.sortDir === "asc" ? "↑" : "↓") : "↕";
      if (indCg) indCg.textContent = csvBatchState.sortKey === "cg" ? (csvBatchState.sortDir === "asc" ? "↑" : "↓") : "↕";
      if (indClass) indClass.textContent = csvBatchState.sortKey === "classification" ? (csvBatchState.sortDir === "asc" ? "↑" : "↓") : "↕";
    };

    const renderHighestScoringReviews = (completedReviews) => {
      renderHighestScoringList(doc, batchHighestScoringList, completedReviews, escapeHtml, onInspectReview);
    };

    const renderColumnPicker = () => {
      if (!csvBatchState.parsed || !csvBatchState.parsed.length) return;
      const parsed = csvBatchState.parsed;
      const hasHeader = csvHeaderToggle ? csvHeaderToggle.checked : true;
      const detection = detectCsvHeadersAndColumns
        ? detectCsvHeadersAndColumns(parsed, hasHeader)
        : { totalRows: parsed.length, numColumns: parsed[0]?.length || 1, hasHeader, headers: parsed[0] || ["Column 1"], candidateColumns: [], autoSelectedColIndex: 0, needsUserSelection: false, previewRows: parsed.slice(hasHeader ? 1 : 0, 4) };

      csvBatchState.detection = detection;

      if (csvColumnSelect) {
        csvColumnSelect.innerHTML = "";
        if (detection.needsUserSelection && csvBatchState.selectedColumnIndex === null) {
          const defaultOpt = doc.createElement("option");
          defaultOpt.value = "";
          defaultOpt.disabled = true;
          defaultOpt.selected = true;
          defaultOpt.textContent = "Choose a column to analyze…";
          csvColumnSelect.appendChild(defaultOpt);
        }

        detection.headers.forEach((headerName, idx) => {
          const opt = doc.createElement("option");
          opt.value = String(idx);
          opt.textContent = `Column ${idx + 1}: ${headerName}`;
          if (csvBatchState.selectedColumnIndex === idx) {
            opt.selected = true;
          }
          csvColumnSelect.appendChild(opt);
        });
      }

      if (csvColumnStatusBadge) {
        if (detection.autoSelectedColIndex !== null && csvBatchState.selectedColumnIndex === detection.autoSelectedColIndex) {
          csvColumnStatusBadge.style.display = "inline-block";
          csvColumnStatusBadge.className = "pill lo";
          csvColumnStatusBadge.textContent = `Using column: "${detection.headers[detection.autoSelectedColIndex]}"`;
        } else if (csvBatchState.selectedColumnIndex !== null) {
          csvColumnStatusBadge.style.display = "inline-block";
          csvColumnStatusBadge.className = "pill lo";
          csvColumnStatusBadge.textContent = `Selected: "${detection.headers[csvBatchState.selectedColumnIndex]}"`;
        } else {
          csvColumnStatusBadge.style.display = "inline-block";
          csvColumnStatusBadge.className = "pill bo";
          csvColumnStatusBadge.textContent = detection.candidateColumns.length > 1
            ? "Multiple candidate columns. Please select one."
            : "Please select the review column.";
        }
      }

      if (csvColumnPreviewWrap && csvColumnPreviewThead && csvColumnPreviewTbody) {
        csvColumnPreviewWrap.hidden = false;
        csvColumnPreviewThead.innerHTML = "";
        csvColumnPreviewTbody.innerHTML = "";

        const trHead = doc.createElement("tr");
        detection.headers.forEach((hName, idx) => {
          const th = doc.createElement("th");
          th.textContent = hName;
          if (csvBatchState.selectedColumnIndex === idx && th.classList) {
            th.classList.add("csv-col-selected");
          }
          trHead.appendChild(th);
        });
        csvColumnPreviewThead.appendChild(trHead);

        const rowsToShow = detection.previewRows || [];
        rowsToShow.forEach((row) => {
          const tr = doc.createElement("tr");
          detection.headers.forEach((_, colIdx) => {
            const td = doc.createElement("td");
            const rawVal = colIdx < row.length ? row[colIdx] : "";
            td.textContent = rawVal.length > 80 ? rawVal.slice(0, 77) + "…" : rawVal;
            if (csvBatchState.selectedColumnIndex === colIdx && td.classList) {
              td.classList.add("csv-cell-selected");
            }
            tr.appendChild(td);
          });
          csvColumnPreviewTbody.appendChild(tr);
        });
      }

      if (csvBatchState.selectedColumnIndex !== null) {
        const processed = processBatchFileRows
          ? processBatchFileRows(parsed, csvBatchState.selectedColumnIndex, true, inputConfig, hasHeader)
          : null;
        csvBatchState.processed = processed;
        if (processed) {
          if (previewTotalRows) previewTotalRows.textContent = String(processed.totalRows);
          if (previewValidRows) previewValidRows.textContent = String(processed.readyCount);
          if (previewExcludedRows) previewExcludedRows.textContent = String(processed.excluded.length);

          if (csvDetectedSignalsInfo) {
            const dateStr = processed.dateColumn || "not detected";
            const revStr = processed.reviewerColumn || "not detected";
            csvDetectedSignalsInfo.textContent = `Optional columns for pattern checks: date = ${dateStr}; reviewer = ${revStr}`;
          }

          const maxBatch = inputConfig?.max_batch_reviews || 500;
          if (csvLimitWarning) {
            if (processed.readyCount > maxBatch) {
              const omitted = processed.readyCount - maxBatch;
              csvLimitWarning.hidden = false;
              csvLimitWarning.textContent = `Batch limit reached: this file has ${processed.readyCount} valid reviews. Only the first ${maxBatch} will be analyzed (${omitted} remaining ${omitted === 1 ? "row" : "rows"} will not be sent).`;
            } else {
              csvLimitWarning.hidden = true;
              csvLimitWarning.textContent = "";
            }
          }

          renderExcludedRowsDetails(doc, {
            detailsEl: csvPreviewExcludedDetails,
            summaryEl: csvPreviewExcludedSummary,
            tbodyEl: csvPreviewExcludedTbody,
            noteEl: csvPreviewExcludedNote,
            rows: processed.excluded,
            titlePrefix: "Excluded rows",
          });
        }
      } else {
        csvBatchState.processed = null;
        if (csvDetectedSignalsInfo) csvDetectedSignalsInfo.textContent = "";
        if (previewTotalRows) previewTotalRows.textContent = String(detection.totalRows);
        if (previewValidRows) previewValidRows.textContent = "0";
        if (previewExcludedRows) previewExcludedRows.textContent = "0";
        if (csvLimitWarning) {
          csvLimitWarning.hidden = true;
          csvLimitWarning.textContent = "";
        }
        if (csvPreviewExcludedDetails) csvPreviewExcludedDetails.hidden = true;
      }
      syncCsvSubmitButton();
    };

    const handleSelectedFile = (file, autoSubmit = false) => {
      if (!file) return;
      if (csvErrorMessage) csvErrorMessage.textContent = "";

      if (file.size === 0) {
        resetBatchFileState();
        if (csvErrorMessage) csvErrorMessage.textContent = "The selected file is empty (0 bytes). Please upload a CSV file containing review text.";
        return;
      }

      if (file.size > 2 * 1024 * 1024) {
        resetBatchFileState();
        if (csvErrorMessage) csvErrorMessage.textContent = "File exceeds 2 MB size limit.";
        return;
      }

      csvBatchState.file = file;
      if (fileNameBadge) fileNameBadge.textContent = file.name;
      if (fileSelectedInfo) fileSelectedInfo.hidden = false;
      if (removeFileBtn) removeFileBtn.hidden = false;
      if (toggleCsvPreviewBtn) toggleCsvPreviewBtn.style.display = "none";

      const reader = new FileReader();
      reader.onload = (e) => {
        const text = e.target.result;
        const delimiter = detectDelimiter ? detectDelimiter(text) : ",";
        let parsed;
        try {
          parsed = parseCsv ? parseCsv(text, delimiter) : [];
        } catch (err) {
          resetBatchFileState();
          if (csvErrorMessage) csvErrorMessage.textContent = "CSV parsing error: " + err.message;
          return;
        }

        if (!parsed || !parsed.length) {
          resetBatchFileState();
          if (csvErrorMessage) csvErrorMessage.textContent = "The selected file contains no rows.";
          return;
        }

        csvBatchState.parsed = parsed;
        const initialDetection = detectCsvHeadersAndColumns
          ? detectCsvHeadersAndColumns(parsed)
          : { hasHeader: true, autoSelectedColIndex: 0 };

        if (csvHeaderToggle) {
          csvHeaderToggle.checked = initialDetection.hasHeader;
        }
        csvBatchState.selectedColumnIndex = initialDetection.autoSelectedColIndex;

        if (csvPreviewContainer) csvPreviewContainer.hidden = false;
        if (csvColumnConfig) csvColumnConfig.hidden = false;
        renderColumnPicker();

        if (autoSubmit && csvBatchState.processed?.readyCount > 0) {
          executeBatchAnalysis();
        }
      };
      reader.onerror = () => {
        if (csvErrorMessage) csvErrorMessage.textContent = "Failed to read the selected file.";
      };
      reader.readAsText(file);
    };

    if (csvColumnSelect) {
      csvColumnSelect.addEventListener("change", (e) => {
        const val = e.target.value;
        if (val !== "") {
          csvBatchState.selectedColumnIndex = Number(val);
          if (batchResultsContainer) batchResultsContainer.hidden = true;
          renderColumnPicker();
        }
      });
    }

    if (csvHeaderToggle) {
      csvHeaderToggle.addEventListener("change", () => {
        if (batchResultsContainer) batchResultsContainer.hidden = true;
        const hasHeader = csvHeaderToggle.checked;
        const detection = detectCsvHeadersAndColumns
          ? detectCsvHeadersAndColumns(csvBatchState.parsed, hasHeader)
          : null;
        csvBatchState.selectedColumnIndex = detection ? detection.autoSelectedColIndex : null;
        renderColumnPicker();
      });
    }

    if (browseBtn && csvFileInput) {
      browseBtn.addEventListener("click", () => csvFileInput.click());
    }

    if (csvFileInput) {
      csvFileInput.addEventListener("change", (e) => {
        if (e.target.files?.length) handleSelectedFile(e.target.files[0]);
      });
    }

    if (fileDropZone) {
      fileDropZone.addEventListener("dragover", (e) => {
        e.preventDefault();
        fileDropZone.classList.add("dragover");
      });
      fileDropZone.addEventListener("dragleave", () => fileDropZone.classList.remove("dragover"));
      fileDropZone.addEventListener("drop", (e) => {
        e.preventDefault();
        fileDropZone.classList.remove("dragover");
        if (e.dataTransfer?.files?.length) handleSelectedFile(e.dataTransfer.files[0]);
      });
    }

    if (removeFileBtn) removeFileBtn.addEventListener("click", resetBatchFileState);

    const downloadSampleCsvBtn = doc.querySelector("#download-sample-csv-btn");
    if (downloadSampleCsvBtn) {
      downloadSampleCsvBtn.addEventListener("click", () => {
        const sampleCsv = [
          "review,date,reviewer_id",
          "\"I bought this coffee maker last month and it works reliably every morning, though the beep is a bit loud.\",2026-11-10,reviewer_101",
          "\"The keyboard keys feel tactile and sturdy for long typing sessions, and the battery easily lasts two weeks.\",2026-11-12,reviewer_102",
          "\"Decent desk lamp for the price. Brightness levels are useful, although the base feels slightly light.\",2026-11-14,reviewer_103",
          "\"Arrived on time and fits as expected. Nothing fancy, just does what the product listing describes.\",2026-11-15,reviewer_104",
        ].join("\n");
        const blob = new Blob([sampleCsv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = doc.createElement("a");
        a.href = url;
        a.download = "sample_reviews.csv";
        doc.body.appendChild(a);
        a.click();
        doc.body.removeChild(a);
        URL.revokeObjectURL(url);
      });
    }

    const isMobileView = () => typeof window !== "undefined" && (
      (typeof window.matchMedia === "function" && window.matchMedia("(max-width: 900px)").matches) ||
      window.innerWidth <= 900
    );

    if (toggleCsvPreviewBtn) {
      toggleCsvPreviewBtn.addEventListener("click", () => {
        if (!csvPreviewContainer) return;
        const isHidden = csvPreviewContainer.hidden;
        csvPreviewContainer.hidden = !isHidden;
        if (isHidden && csvColumnConfig) csvColumnConfig.hidden = false;
        toggleCsvPreviewBtn.textContent = isHidden
          ? "\u2715 Hide column settings"
          : "\u2699 Edit column / preview";
      });
    }

    if (cancelBatchBtn) {
      cancelBatchBtn.addEventListener("click", () => {
        if (csvBatchState.abortController) {
          csvBatchState.abortController.abort();
          csvBatchState.abortController = null;
        }
        cancelBatchBtn.hidden = true;
        syncCsvSubmitButton();
      });
    }

    const executeBatchAnalysis = async () => {
      if (!csvBatchState.processed || !csvBatchState.processed.readyToSend.length) return;

      const readyToSend = csvBatchState.processed.readyToSend.slice(0, inputConfig.max_batch_reviews);
      const reviews = readyToSend.map(r => r.text);

      const payload = { reviews };
      if (csvBatchState.processed.dateColumn) {
        payload.dates = readyToSend.map(r => r.date ?? null);
      }
      if (csvBatchState.processed.reviewerColumn) {
        payload.reviewer_ids = readyToSend.map(r => r.reviewer_id ?? null);
      }
      if (csvBatchState.processed.dateColumn || csvBatchState.processed.reviewerColumn) {
        payload.row_numbers = readyToSend.map(r => r.originalRowIndex);
      }

      if (csvErrorMessage) csvErrorMessage.textContent = "";
      if (csvSubmitBtn) {
        csvSubmitBtn.disabled = true;
        csvSubmitBtn.setAttribute("aria-busy", "true");
        csvSubmitBtn.textContent = "Analyzing…";
      }
      if (cancelBatchBtn) cancelBatchBtn.hidden = false;

      csvBatchState.abortController = new AbortController();

      try {
        const getApiBaseUrl = () => {
          if (typeof document === "undefined" || typeof document.querySelector !== "function") {
            return "";
          }
          const meta = document.querySelector('meta[name="api-base-url"]');
          return meta && meta.content ? meta.content.trim().replace(/\/+$/, "") : "";
        };
        const res = await fetch(`${getApiBaseUrl()}/analyze-batch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: csvBatchState.abortController.signal,
        });

        if (!res.ok) {
          throw new Error(`Batch request failed (${res.status})`);
        }

        const data = await res.json();
        csvBatchState.batchResponse = data;

        const analyzedCount = data.analyzed_reviews || 0;
        const loCount = data.three_category_counts?.lower ?? 0;
        const boCount = data.three_category_counts?.borderline ?? 0;
        const hiCount = data.three_category_counts?.higher ?? 0;
        const threshold = typeof data.threshold === "number"
          ? data.threshold
          : (typeof inputConfig?.decision_threshold === "number" ? inputConfig.decision_threshold : null);
        const effectiveBand = (typeof data.borderline_band?.lo === "number" && typeof data.borderline_band?.hi === "number")
          ? data.borderline_band
          : (typeof inputConfig?.borderline_low === "number" && typeof inputConfig?.borderline_high === "number"
              ? { lo: inputConfig.borderline_low, hi: inputConfig.borderline_high }
              : null);
        const dupCount = csvBatchState.processed.duplicateCount ?? 0;

        const completedReviews = data.reviews.filter(r => r.status === "completed" && typeof r.probability_cg === "number");
        const scores = completedReviews.map(r => r.probability_cg);
        const meanScore = scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length) : 0;

        // Populate KPIs
        const excludedCount = (csvBatchState.processed?.excluded?.length || 0) + (data.skipped_reviews || 0);
        const dupLabel = `${dupCount} ${dupCount === 1 ? "duplicate" : "duplicates"} removed`;
        if (batchKpiAnalyzed) batchKpiAnalyzed.textContent = String(analyzedCount);
        if (batchKpiDuplicates) {
          batchKpiDuplicates.textContent = excludedCount > 0
            ? `${dupLabel} · ${excludedCount} excluded / skipped`
            : dupLabel;
        }
        if (batchKpiMean) batchKpiMean.textContent = meanScore.toFixed(2);
        if (batchKpiThreshold) batchKpiThreshold.textContent = threshold !== null ? `Threshold ${threshold.toFixed(2)}` : "Threshold —";
        if (batchKpiHigher) batchKpiHigher.textContent = `${hiCount} of ${analyzedCount}`;
        const hiPct = analyzedCount > 0 ? (hiCount / analyzedCount * 100) : 0;
        if (batchKpiHigherPct) batchKpiHigherPct.textContent = `${hiPct.toFixed(1)}% of reviews`;

        // Render Histogram
        renderBatchHistogram(scores, effectiveBand, threshold, data.three_category_counts);

        // Render Donut
        renderBatchDonut(analyzedCount, data.three_category_counts);

        const priorityMap = buildPriorityRowMap(data.behavioral_signals);
        let priorityCount = 0;

        // Store rows for table & pagination
        csvBatchState.allRows = data.reviews.map((r, idx) => {
          const isComp = r.status === "completed";
          const score = isComp && typeof r.probability_cg === "number" ? r.probability_cg : null;
          const classification = r.classification || (isComp ? (score >= threshold ? "higher" : "lower") : (r.skip_reason || "Skipped"));
          const origIdx = readyToSend[idx]?.originalRowIndex ?? (idx + 1);
          const reasons = priorityMap.get(origIdx);
          const isPriority = Boolean(
            isComp &&
            (classification === "higher" || classification === "borderline") &&
            reasons &&
            reasons.size > 0
          );
          if (isPriority) priorityCount++;
          return {
            index: idx + 1,
            originalRowIndex: origIdx,
            text: r.text,
            score,
            classification,
            status: r.status,
            skip_reason: r.skip_reason || "",
            isPriority,
            priorityReasons: reasons ? Array.from(reasons) : [],
          };
        });

        // Filter button counts
        if (batchFilterAll) batchFilterAll.textContent = `All ${analyzedCount}`;
        if (batchFilterLo) batchFilterLo.textContent = `Lower ${loCount}`;
        if (batchFilterBo) batchFilterBo.textContent = `Borderline ${boCount}`;
        if (batchFilterHi) batchFilterHi.textContent = `Higher ${hiCount}`;
        if (batchFilterPriority) {
          batchFilterPriority.hidden = priorityCount === 0;
          batchFilterPriority.textContent = `Priority ${priorityCount}`;
        }

        const totalValidInCsv = csvBatchState.processed?.readyCount ?? readyToSend.length;
        const maxBatch = inputConfig?.max_batch_reviews || 500;
        const trimmedCount = Math.max(0, totalValidInCsv - readyToSend.length);

        if (batchSmartSummary && batchSmartSummaryText) {
          batchSmartSummaryText.textContent = buildSmartBatchSummary({
            analyzedCount,
            counts3: data.three_category_counts,
            meanScore,
            threshold,
            behavioralSignals: data.behavioral_signals,
            priorityCount,
            trimmedCount,
          });
          batchSmartSummary.hidden = false;
        }
        if (batchLimitWarning) {
          if (trimmedCount > 0) {
            batchLimitWarning.hidden = false;
            batchLimitWarning.textContent = `Showing results for the first ${maxBatch} of ${totalValidInCsv} valid reviews (${trimmedCount} remaining ${trimmedCount === 1 ? "row was" : "rows were"} not sent).`;
          } else {
            batchLimitWarning.hidden = true;
            batchLimitWarning.textContent = "";
          }
        }

        const serverSkippedRows = data.reviews
          .map((r, idx) => ({
            originalRowIndex: readyToSend[idx]?.originalRowIndex ?? (idx + 1),
            text: r.text,
            reason: r.skip_reason || "Skipped by model",
            status: r.status,
          }))
          .filter((r) => r.status !== "completed");
        const allExcludedRows = [
          ...(csvBatchState.processed?.excluded || []),
          ...serverSkippedRows,
        ].sort((a, b) => Number(a.originalRowIndex) - Number(b.originalRowIndex));
        renderExcludedRowsDetails(doc, {
          detailsEl: batchExcludedDetails,
          summaryEl: batchExcludedSummary,
          tbodyEl: batchExcludedTbody,
          noteEl: batchExcludedNote,
          rows: allExcludedRows,
          titlePrefix: "Excluded & Skipped Rows",
        });

        // Reset filter/sort/page
        csvBatchState.filter = "all";
        csvBatchState.sortKey = "score";
        csvBatchState.sortDir = "desc";
        csvBatchState.currentPage = 1;
        if (batchFilterSeg) {
          batchFilterSeg.querySelectorAll("button").forEach(btn => btn.classList.remove("on"));
          if (batchFilterAll) batchFilterAll.classList.add("on");
        }

        renderBatchResultsTable();
        renderHighestScoringReviews(completedReviews);
        renderBehavioralSignalsCard(doc, data.behavioral_signals);

        if (batchResultsContainer) batchResultsContainer.hidden = false;

        if (csvPreviewContainer) csvPreviewContainer.hidden = true;
        if (toggleCsvPreviewBtn) {
          toggleCsvPreviewBtn.style.display = "inline-flex";
          toggleCsvPreviewBtn.textContent = "\u2699 Edit column / preview";
        }

        if (isMobileView()) {
          const batchChartsRow = doc.querySelector("#batch-charts-row") || doc.querySelector("#batch-tables-row") || batchResultsContainer;
          if (batchChartsRow && typeof batchChartsRow.scrollIntoView === "function") {
            batchChartsRow.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        }

        // Audit History entry
        saveAuditToHistory({
          id: "audit_csv_" + Date.now(),
          type: "csv",
          date: new Date().toISOString(),
          total_reviews: analyzedCount,
          lower_count: loCount,
          borderline_count: boCount,
          higher_count: hiCount,
          model_score_summary: {
            threshold,
            min_score: scores.length ? Math.min(...scores) : 0,
            max_score: scores.length ? Math.max(...scores) : 0,
            mean_score: meanScore,
          },
          model_version: "B1",
          classification_mode: "three_category",
        });

        if (typeof onAnalysisComplete === "function") {
          try {
            onAnalysisComplete({
              analyzedCount,
              lowerCount: loCount,
              borderlineCount: boCount,
              higherCount: hiCount,
              threshold,
              duplicatesRemoved: dupCount,
              meanScore,
              scores,
              borderlineBand: data.borderline_band,
              completedReviews,
            });
          } catch (animErr) {
            console.error("onAnalysisComplete animation error:", animErr);
          }
        }

      } catch (err) {
        if (err.name !== "AbortError") {
          if (csvErrorMessage) csvErrorMessage.textContent = err.message;
        }
      } finally {
        if (cancelBatchBtn) cancelBatchBtn.hidden = true;
        syncCsvSubmitButton();
        csvBatchState.abortController = null;
      }
    };

    if (csvBatchForm) {
      csvBatchForm.addEventListener("submit", (e) => {
        e.preventDefault();
        executeBatchAnalysis();
      });
    }

    // Filter Buttons
    if (batchFilterSeg) {
      batchFilterSeg.addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-filter]");
        if (!btn) return;
        batchFilterSeg.querySelectorAll("button").forEach(b => b.classList.remove("on"));
        btn.classList.add("on");
        csvBatchState.filter = btn.getAttribute("data-filter") || "all";
        csvBatchState.currentPage = 1;
        renderBatchResultsTable();
      });
    }

    // Table Headers Sorting
    if (batchResultsTable) {
      batchResultsTable.querySelectorAll("th[data-sort]").forEach(th => {
        th.addEventListener("click", () => {
          const key = th.getAttribute("data-sort");
          if (csvBatchState.sortKey === key) {
            csvBatchState.sortDir = csvBatchState.sortDir === "asc" ? "desc" : "asc";
          } else {
            csvBatchState.sortKey = key;
            csvBatchState.sortDir = (key === "score") ? "desc" : "asc";
          }
          renderBatchResultsTable();
        });
      });
    }

    // Pagination buttons
    if (batchPrevBtn) {
      batchPrevBtn.addEventListener("click", () => {
        if (csvBatchState.currentPage > 1) {
          csvBatchState.currentPage--;
          renderBatchResultsTable();
        }
      });
    }
    if (batchNextBtn) {
      batchNextBtn.addEventListener("click", () => {
        csvBatchState.currentPage++;
        renderBatchResultsTable();
      });
    }

    // Export CSV Button
    if (exportCsvBtn) {
      exportCsvBtn.addEventListener("click", () => {
        if (!csvBatchState.allRows.length && !csvBatchState.processed?.excluded?.length) return;

        const headers = ["Row", "Review", "Status", "Model Score", "Classification", "Reason"];
        const exportRows = [headers];

        const sentRows = csvBatchState.allRows.map(r => [
          String(r.originalRowIndex),
          r.text,
          r.status === "completed" ? "Analyzed" : "Skipped by the model",
          typeof r.score === "number" ? r.score.toFixed(4) : "",
          r.classification || "",
          r.skip_reason || "",
        ]);

        const excludedRows = (csvBatchState.processed?.excluded || []).map(ex => [
          String(ex.originalRowIndex),
          ex.text,
          "Excluded before analysis",
          "",
          "",
          ex.reason,
        ]);

        const combined = [...sentRows, ...excludedRows];
        combined.sort((a, b) => Number(a[0]) - Number(b[0]));
        combined.forEach(row => exportRows.push(row));

        const csvContent = serializeCsvWithFormulaProtection
          ? serializeCsvWithFormulaProtection(exportRows)
          : exportRows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");

        const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const link = doc.createElement("a");
        link.setAttribute("href", url);

        const now = new Date();
        const pad = (n) => String(n).padStart(2, "0");
        const year = now.getFullYear();
        const month = pad(now.getMonth() + 1);
        const day = pad(now.getDate());
        const hours = pad(now.getHours());
        const minutes = pad(now.getMinutes());
        link.setAttribute("download", `fahsreview-audit-${year}-${month}-${day}-${hours}${minutes}.csv`);

        doc.body.appendChild(link);
        link.click();
        doc.body.removeChild(link);
        URL.revokeObjectURL(url);
      });
    }

    return {
      resetBatchFileState,
      executeBatchAnalysis,
      handleSelectedFile,
      renderBatchHistogram,
      renderBatchDonut,
      renderBatchResultsTable,
      renderBehavioralSignalsCard,
      mapSignalStatusText,
      formatCsvRowList,
      getState: () => csvBatchState,
    };
  };

  return {
    initBatchCsv,
    defaultEscapeHtml,
    renderScoreHistogram,
    renderHighestScoringList,
    renderBehavioralSignalsCard,
    buildPriorityRowMap,
    buildSmartBatchSummary,
    renderExcludedRowsDetails,
    mapSignalStatusText,
    formatCsvRowList,
  };
});
