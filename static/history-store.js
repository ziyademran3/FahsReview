((root, factory) => {
  const validation = (typeof module === "object" && typeof module.exports === "object")
    ? require("./csv-utils.js")
    : (root.FakeReviewValidation || root.FakeReviewCsvUtils);
  const api = factory(root, validation);
  if (typeof module === "object" && typeof module.exports === "object") {
    module.exports = api;
  }
  if (root) {
    root.FakeReviewHistory = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, (root, validation) => {
  const HISTORY_STORAGE_KEY = "machine_generation_estimator_history_v2";
  const LEGACY_HISTORY_KEY = "machine_generation_estimator_history_v1";
  const ALLOWED_TYPES = new Set(["single", "batch", "url", "csv"]);
  const ALLOWED_CLASSIFICATION_MODES = new Set(["binary", "three_category"]);
  const { isNonNegInt, isFiniteNum } = validation;

  const getTypeLabel = (type) => {
    switch (type) {
      case "single":
        return "Single";
      case "batch":
        return "Batch (paste)";
      case "csv":
        return "CSV";
      case "url":
        return "URL";
      default:
        return type ? type.charAt(0).toUpperCase() + type.slice(1) : "Single";
    }
  };

  const formatDate = (isoString) => {
    try {
      const d = new Date(isoString);
      if (Number.isNaN(d.getTime())) return isoString || "-";
      return d.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
    } catch {
      return isoString || "-";
    }
  };

  const formatKpiDate = (isoString) => {
    try {
      const d = new Date(isoString);
      if (Number.isNaN(d.getTime())) return "-";
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    } catch {
      return "-";
    }
  };

  const createHistoryManager = ({
    document: doc,
    historyList,
    clearHistoryBtn,
    exportCsvBtn = null,
    detailCard = null,
    detailTitle = null,
    detailBody = null,
    detailCloseBtn = null,
    localStorage,
    sessionStorage,
    onBeforeRender = null,
  }) => {
    let storageWriteError = false;
    let storageReadError = false;

    try {
      if (localStorage) localStorage.removeItem(LEGACY_HISTORY_KEY);
      if (sessionStorage) {
        sessionStorage.removeItem(LEGACY_HISTORY_KEY);
        sessionStorage.removeItem(HISTORY_STORAGE_KEY);
      }
    } catch {
      // Storage access may be restricted
    }

    const isValidDateString = (value) => {
      if (typeof value !== "string" && !(value instanceof Date)) return false;
      const date = new Date(value);
      return !Number.isNaN(date.getTime());
    };

    const validateAndCleanEntry = (entry) => {
      if (!entry || typeof entry !== "object") return null;
      const {
        id, type, date, total_reviews, lower_count, borderline_count, higher_count,
        model_score_summary, model_version, classification_mode,
      } = entry;

      if ((typeof id !== "string" && typeof id !== "number") || !ALLOWED_TYPES.has(type)) return null;
      if (!isValidDateString(date)) return null;

      const safeBorderline = isNonNegInt(borderline_count) ? borderline_count : 0;
      const safeLower = isNonNegInt(lower_count) ? lower_count : 0;
      const safeHigher = isNonNegInt(higher_count) ? higher_count : 0;
      const safeTotal = isNonNegInt(total_reviews) ? total_reviews : (safeLower + safeBorderline + safeHigher);

      if (safeLower + safeBorderline + safeHigher !== safeTotal) return null;

      // Handle old-schema entries with or without classification_mode
      let mode = classification_mode;
      if (!mode || !ALLOWED_CLASSIFICATION_MODES.has(mode)) {
        mode = safeBorderline > 0 ? "three_category" : "binary";
      }

      if (!model_score_summary || typeof model_score_summary !== "object") return null;
      const { threshold, min_score, max_score, mean_score } = model_score_summary;
      if (![threshold, min_score, max_score, mean_score].every(isFiniteNum)) return null;

      const safeVersion = (typeof model_version === "string" && model_version.trim()) ? model_version.trim() : "v1.1";

      return {
        id: String(id),
        type,
        date: typeof date === "string" ? date : new Date(date).toISOString(),
        total_reviews: safeTotal,
        lower_count: safeLower,
        borderline_count: safeBorderline,
        higher_count: safeHigher,
        model_score_summary: {
          threshold: Number(threshold),
          min_score: Number(min_score),
          max_score: Number(max_score),
          mean_score: Number(mean_score),
        },
        model_version: safeVersion,
        classification_mode: mode,
      };
    };

    const loadHistory = () => {
      if (!localStorage) return [];
      try {
        const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
          storageReadError = true;
          return [];
        }

        let needsSave = false;
        const validEntries = [];
        for (const item of parsed) {
          const cleaned = validateAndCleanEntry(item);
          if (cleaned) {
            validEntries.push(cleaned);
            if (JSON.stringify(cleaned) !== JSON.stringify(item)) needsSave = true;
          } else {
            needsSave = true;
          }
        }
        if (needsSave) {
          try {
            localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(validEntries));
          } catch {
            storageWriteError = true;
          }
        }
        storageReadError = false;
        return validEntries;
      } catch {
        storageReadError = true;
        return [];
      }
    };

    const deleteAudit = (id) => {
      if (!localStorage) return;
      try {
        const history = loadHistory();
        const updated = history.filter((item) => String(item.id) !== String(id));
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(updated));
        storageWriteError = false;
      } catch {
        storageWriteError = true;
      }
      renderHistory();
    };

    const clearHistory = () => {
      if (!localStorage) return;
      try {
        localStorage.removeItem(HISTORY_STORAGE_KEY);
        storageWriteError = false;
        storageReadError = false;
      } catch {
        storageWriteError = true;
      }
      renderHistory();
    };

    const renderHistory = () => {
      if (typeof onBeforeRender === "function") {
        onBeforeRender();
      }
      const activeDoc = doc || (typeof document !== "undefined" ? document : null);
      const rawHistory = loadHistory();

      // Order the table newest first
      const history = [...rawHistory].sort((a, b) => {
        const timeA = new Date(a.date).getTime();
        const timeB = new Date(b.date).getTime();
        return (Number.isNaN(timeB) ? 0 : timeB) - (Number.isNaN(timeA) ? 0 : timeA);
      });

      // Update KPI cards if present in the document
      if (activeDoc) {
        const kpiSaved = activeDoc.querySelector("#history-kpi-saved");
        const kpiReviews = activeDoc.querySelector("#history-kpi-reviews");
        const kpiLastDate = activeDoc.querySelector("#history-kpi-last-date");
        const kpiLastDesc = activeDoc.querySelector("#history-kpi-last-desc");

        if (kpiSaved) kpiSaved.textContent = String(history.length);
        if (kpiReviews) {
          const totalRev = history.reduce((sum, item) => sum + (item.total_reviews || 0), 0);
          kpiReviews.textContent = String(totalRev);
        }
        if (kpiLastDate && kpiLastDesc) {
          if (history.length > 0) {
            const latest = history[0];
            kpiLastDate.textContent = formatKpiDate(latest.date);
            const revWord = latest.total_reviews === 1 ? "review" : "reviews";
            kpiLastDesc.textContent = `${getTypeLabel(latest.type)} · ${latest.total_reviews} ${revWord}`;
          } else {
            kpiLastDate.textContent = "-";
            kpiLastDesc.textContent = "-";
          }
        }
      }

      if (!historyList) return;
      if (typeof historyList.replaceChildren === "function") {
        historyList.replaceChildren();
      } else {
        historyList.innerHTML = "";
      }

      if (storageWriteError || storageReadError) {
        if (activeDoc) {
          const tr = activeDoc.createElement("tr");
          const td = activeDoc.createElement("td");
          td.colSpan = 9;
          td.className = "history-status-error";
          td.textContent = "History storage unavailable";
          tr.appendChild(td);
          historyList.appendChild(tr);
        }
        return;
      }

      if (!history.length) {
        if (activeDoc) {
          const tr = activeDoc.createElement("tr");
          tr.className = "history-empty-row";
          const td = activeDoc.createElement("td");
          td.colSpan = 9;
          td.className = "history-empty-cell";
          td.textContent = "No past estimates recorded in this browser.";
          tr.appendChild(td);
          historyList.appendChild(tr);
        }
        return;
      }

      history.forEach((audit) => {
        if (!activeDoc) return;
        const tr = activeDoc.createElement("tr");

        // Date
        const tdDate = activeDoc.createElement("td");
        tdDate.setAttribute("data-label", "Date");
        tdDate.textContent = formatDate(audit.date);

        // Type
        const tdType = activeDoc.createElement("td");
        tdType.setAttribute("data-label", "Type");
        tdType.textContent = getTypeLabel(audit.type);

        // Reviews
        const tdReviews = activeDoc.createElement("td");
        tdReviews.setAttribute("data-label", "Reviews");
        tdReviews.textContent = String(audit.total_reviews);

        // Lower
        const tdLower = activeDoc.createElement("td");
        tdLower.setAttribute("data-label", "Lower");
        const loPill = activeDoc.createElement("span");
        loPill.className = "pill lo";
        loPill.textContent = String(audit.lower_count);
        tdLower.appendChild(loPill);

        // Borderline
        const tdBorderline = activeDoc.createElement("td");
        tdBorderline.setAttribute("data-label", "Borderline");
        const boPill = activeDoc.createElement("span");
        boPill.className = "pill bo";
        boPill.textContent = String(audit.borderline_count);
        tdBorderline.appendChild(boPill);

        // Higher
        const tdHigher = activeDoc.createElement("td");
        tdHigher.setAttribute("data-label", "Higher");
        const hiPill = activeDoc.createElement("span");
        hiPill.className = "pill hi";
        hiPill.textContent = String(audit.higher_count);
        tdHigher.appendChild(hiPill);

        // Mean Score
        const tdMean = activeDoc.createElement("td");
        tdMean.setAttribute("data-label", "Mean Score");
        tdMean.textContent = audit.model_score_summary
          ? audit.model_score_summary.mean_score.toFixed(2)
          : "-";

        // Model
        const tdModel = activeDoc.createElement("td");
        tdModel.setAttribute("data-label", "Model");
        tdModel.textContent = audit.model_version || "B1";

        // Action (Delete first to preserve child index, plus Details)
        const tdAction = activeDoc.createElement("td");
        tdAction.setAttribute("data-label", "Action");
        tdAction.style.display = "flex";
        tdAction.style.gap = "6px";
        tdAction.style.flexWrap = "wrap";
        const deleteBtn = activeDoc.createElement("button");
        deleteBtn.className = "btn btn-delete";
        deleteBtn.type = "button";
        deleteBtn.style.cssText = "padding:6px 12px;font-size:12px;cursor:pointer";
        deleteBtn.textContent = "Delete";
        deleteBtn.setAttribute("data-id", audit.id);
        deleteBtn.setAttribute("aria-label", `Delete audit from ${formatDate(audit.date)}`);
        let deleteConfirmTimer = null;
        deleteBtn.addEventListener("click", () => {
          if (deleteBtn.dataset.confirming === "true") {
            if (deleteConfirmTimer) clearTimeout(deleteConfirmTimer);
            deleteAudit(audit.id);
            return;
          }
          deleteBtn.dataset.confirming = "true";
          deleteBtn.textContent = "Confirm?";
          deleteBtn.style.color = "var(--danger-text)";
          deleteBtn.style.borderColor = "var(--danger-border)";
          deleteConfirmTimer = setTimeout(() => {
            deleteBtn.dataset.confirming = "";
            deleteBtn.textContent = "Delete";
            deleteBtn.style.color = "";
            deleteBtn.style.borderColor = "";
          }, 3500);
        });
        tdAction.appendChild(deleteBtn);

        if (detailCard && detailBody) {
          const viewBtn = activeDoc.createElement("button");
          viewBtn.className = "btn btn-xs";
          viewBtn.type = "button";
          viewBtn.textContent = "Details";
          viewBtn.setAttribute("aria-label", `View details for audit from ${formatDate(audit.date)}`);
          viewBtn.addEventListener("click", () => showAuditDetail(audit));
          tdAction.appendChild(viewBtn);
        }

        tr.append(tdDate, tdType, tdReviews, tdLower, tdBorderline, tdHigher, tdMean, tdModel, tdAction);
        historyList.appendChild(tr);
      });
    };

    const showAuditDetail = (audit) => {
      if (!detailCard || !detailBody || !audit) return;
      const activeDoc = doc || (typeof document !== "undefined" ? document : null);
      if (!activeDoc) return;
      if (detailTitle) {
        detailTitle.textContent = `${getTypeLabel(audit.type)} Audit · ${formatDate(audit.date)}`;
      }
      const total = audit.total_reviews || 0;
      const pct = (n) => (total > 0 ? `${((n / total) * 100).toFixed(1)}%` : "0.0%");
      const summary = audit.model_score_summary || {};
      const rows = [
        ["Type", getTypeLabel(audit.type)],
        ["Reviews analyzed", String(total)],
        ["Lower band", `${audit.lower_count} (${pct(audit.lower_count)})`],
        ["Borderline band", `${audit.borderline_count} (${pct(audit.borderline_count)})`],
        ["Higher band", `${audit.higher_count} (${pct(audit.higher_count)})`],
        ["Mean / Min / Max score", `${Number(summary.mean_score ?? 0).toFixed(2)} / ${Number(summary.min_score ?? 0).toFixed(2)} / ${Number(summary.max_score ?? 0).toFixed(2)}`],
        ["Threshold & Model", `${Number(summary.threshold ?? 0.49).toFixed(2)} · Model ${audit.model_version || "B1"}`],
      ];
      if (typeof detailBody.replaceChildren === "function") {
        detailBody.replaceChildren();
      } else {
        detailBody.innerHTML = "";
      }
      rows.forEach(([label, val]) => {
        const dr = activeDoc.createElement("div");
        dr.className = "dr";
        const s1 = activeDoc.createElement("span");
        s1.textContent = label;
        const s2 = activeDoc.createElement("span");
        s2.textContent = val;
        dr.appendChild(s1);
        dr.appendChild(s2);
        detailBody.appendChild(dr);
      });
      detailCard.hidden = false;
      if (typeof detailCard.scrollIntoView === "function") {
        detailCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    };

    const serializeHistoryCsv = (entries) => {
      const headers = ["Date", "Type", "Reviews", "Lower", "Borderline", "Higher", "Mean Score", "Min Score", "Max Score", "Threshold", "Model"];
      const rows = [headers];
      (entries || []).forEach((item) => {
        const s = item.model_score_summary || {};
        rows.push([
          item.date,
          getTypeLabel(item.type),
          String(item.total_reviews),
          String(item.lower_count),
          String(item.borderline_count),
          String(item.higher_count),
          Number(s.mean_score ?? 0).toFixed(4),
          Number(s.min_score ?? 0).toFixed(4),
          Number(s.max_score ?? 0).toFixed(4),
          Number(s.threshold ?? 0.49).toFixed(2),
          item.model_version || "B1",
        ]);
      });
      if (validation && typeof validation.serializeCsvWithFormulaProtection === "function") {
        return validation.serializeCsvWithFormulaProtection(rows);
      }
      return rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    };

    const triggerDownload = (content, mimeType, filename) => {
      const activeDoc = doc || (typeof document !== "undefined" ? document : null);
      if (!activeDoc || typeof Blob === "undefined" || typeof URL === "undefined") return;
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = activeDoc.createElement("a");
      a.href = url;
      a.download = filename;
      activeDoc.body.appendChild(a);
      a.click();
      activeDoc.body.removeChild(a);
      URL.revokeObjectURL(url);
    };

    const isDuplicate = (a, b) => {
      if (!a || !b) return false;
      if (a.id === b.id) return true;
      if (a.type !== b.type || a.total_reviews !== b.total_reviews) return false;
      if (a.lower_count !== b.lower_count || a.borderline_count !== b.borderline_count || a.higher_count !== b.higher_count) return false;
      if (a.model_version !== b.model_version) return false;
      const meanA = a.model_score_summary?.mean_score;
      const meanB = b.model_score_summary?.mean_score;
      if (typeof meanA === "number" && typeof meanB === "number" && Math.abs(meanA - meanB) > 1e-4) return false;
      const timeA = new Date(a.date).getTime();
      const timeB = new Date(b.date).getTime();
      if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && Math.abs(timeA - timeB) < 10000) {
        return true;
      }
      return false;
    };

    const saveAuditToHistory = (entry) => {
      const cleaned = validateAndCleanEntry(entry);
      if (!cleaned) return;
      try {
        const history = loadHistory();
        if (history.some((item) => isDuplicate(cleaned, item))) {
          return;
        }
        const updated = [cleaned, ...history.filter((item) => item.id !== cleaned.id)].slice(0, 10);
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(updated));
        storageWriteError = false;
      } catch {
        storageWriteError = true;
      }
      renderHistory();
    };

    if (detailCloseBtn && detailCard) {
      detailCloseBtn.addEventListener("click", () => {
        detailCard.hidden = true;
      });
    }

    if (exportCsvBtn) {
      exportCsvBtn.addEventListener("click", () => {
        const entries = loadHistory();
        if (!entries.length) return;
        const csvText = "\uFEFF" + serializeHistoryCsv(entries);
        const d = new Date().toISOString().slice(0, 10);
        triggerDownload(csvText, "text/csv;charset=utf-8;", `fahsreview-history-${d}.csv`);
      });
    }

    if (clearHistoryBtn) {
      let clearConfirmTimer = null;
      clearHistoryBtn.addEventListener("click", () => {
        if (clearHistoryBtn.dataset.confirming === "true") {
          if (clearConfirmTimer) clearTimeout(clearConfirmTimer);
          clearHistoryBtn.dataset.confirming = "";
          clearHistoryBtn.textContent = "Clear history";
          clearHistoryBtn.style.color = "";
          clearHistoryBtn.style.borderColor = "";
          clearHistory();
          return;
        }
        clearHistoryBtn.dataset.confirming = "true";
        clearHistoryBtn.textContent = "Confirm clear?";
        clearHistoryBtn.style.color = "var(--danger-text)";
        clearHistoryBtn.style.borderColor = "var(--danger-border)";
        clearConfirmTimer = setTimeout(() => {
          clearHistoryBtn.dataset.confirming = "";
          clearHistoryBtn.textContent = "Clear history";
          clearHistoryBtn.style.color = "";
          clearHistoryBtn.style.borderColor = "";
        }, 3500);
      });
    }

    return {
      loadHistory,
      renderHistory,
      saveAuditToHistory,
      clearHistory,
      deleteAudit,
      validateAndCleanEntry,
      serializeHistoryCsv,
      getTypeLabel,
      formatDate,
    };
  };

  return { createHistoryManager, getTypeLabel, formatDate };
});
