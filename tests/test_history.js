// tests/test_history.js
// Unit tests for Audit History deduplication, legacy schema support, and storage management.

const assert = require("assert");
const { createHistoryManager, getTypeLabel, formatDate } = require("../static/history-store.js");

console.log("Running Audit History deduplication and redesign tests...\n");

// Lightweight DOM mock for testing renderHistory in Node
class MockElement {
  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.style = {};
    this.classList = new Set();
    this.dataset = {};
    this.attributes = {};
    this._textContent = "";
    this._listeners = {};
    this.hidden = false;
  }

  get textContent() {
    if (this.children.length > 0) {
      return this.children.map(c => typeof c === "string" ? c : c.textContent).join("");
    }
    return this._textContent;
  }

  set textContent(val) {
    this.children = [];
    this._textContent = String(val);
  }

  setAttribute(name, val) {
    this.attributes[name] = String(val);
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  replaceChildren(...nodes) {
    this.children = nodes.filter(Boolean);
  }

  appendChild(node) {
    this.children.push(node);
    return node;
  }

  append(...nodes) {
    nodes.forEach(n => this.appendChild(n));
  }

  addEventListener(type, handler) {
    this._listeners[type] = handler;
  }

  click() {
    if (this._listeners.click) {
      this._listeners.click({ currentTarget: this });
    }
  }

  querySelector(selector) {
    if (selector.startsWith("#")) {
      const id = selector.slice(1);
      const findById = (el) => {
        if (el.attributes?.id === id) return el;
        for (const child of el.children) {
          if (typeof child === "object") {
            const res = findById(child);
            if (res) return res;
          }
        }
        return null;
      };
      return findById(this);
    }
    return null;
  }

  querySelectorAll(selector) {
    const results = [];
    const walk = (el) => {
      if (selector === "tr" && el.tagName === "TR") results.push(el);
      if (selector === "td" && el.tagName === "TD") results.push(el);
      if (selector === ".pill" && (el.attributes?.class || "").includes("pill")) results.push(el);
      for (const child of el.children) {
        if (typeof child === "object") walk(child);
      }
    };
    walk(this);
    return results;
  }
}

class MockDocument {
  constructor() {
    this.elements = {};
  }
  createElement(tagName) {
    return new MockElement(tagName);
  }
  register(id, el) {
    el.setAttribute("id", id);
    this.elements[id] = el;
  }
  querySelector(sel) {
    if (sel.startsWith("#")) {
      return this.elements[sel.slice(1)] || null;
    }
    return null;
  }
}

class MockStorage {
  constructor() {
    this.store = {};
  }
  getItem(key) {
    return Object.prototype.hasOwnProperty.call(this.store, key) ? this.store[key] : null;
  }
  setItem(key, value) {
    this.store[key] = String(value);
  }
  removeItem(key) {
    delete this.store[key];
  }
  clear() {
    this.store = {};
  }
}

const mockLocalStorage = new MockStorage();
const mockSessionStorage = new MockStorage();
const mockDoc = new MockDocument();

const historyList = mockDoc.createElement("tbody");
mockDoc.register("history-list", historyList);

const clearHistoryBtn = mockDoc.createElement("button");
mockDoc.register("clear-history-btn", clearHistoryBtn);

const kpiSaved = mockDoc.createElement("div");
mockDoc.register("history-kpi-saved", kpiSaved);

const kpiReviews = mockDoc.createElement("div");
mockDoc.register("history-kpi-reviews", kpiReviews);

const kpiLastDate = mockDoc.createElement("div");
mockDoc.register("history-kpi-last-date", kpiLastDate);

const kpiLastDesc = mockDoc.createElement("div");
mockDoc.register("history-kpi-last-desc", kpiLastDesc);

const historyManager = createHistoryManager({
  document: mockDoc,
  historyList,
  clearHistoryBtn,
  localStorage: mockLocalStorage,
  sessionStorage: mockSessionStorage,
});

// 1. Save first batch audit
const audit1 = {
  id: "audit_1700000000000",
  type: "batch",
  date: "2026-11-13T10:00:00.000Z",
  total_reviews: 40,
  lower_count: 35,
  borderline_count: 4,
  higher_count: 1,
  model_score_summary: {
    threshold: 0.53,
    min_score: 0.05,
    max_score: 0.91,
    mean_score: 0.12,
  },
  model_version: "v1.1",
  classification_mode: "three_category",
};

historyManager.saveAuditToHistory(audit1);
let history = historyManager.loadHistory();
assert.strictEqual(history.length, 1, `Expected 1 history entry, got ${history.length}`);
console.log("✔ Test 1: Single audit saved successfully.");

// 2. Duplicate audit rejection
const auditDuplicate = {
  ...audit1,
  id: "audit_1700000000500",
  date: new Date(new Date(audit1.date).getTime() + 500).toISOString(),
};
historyManager.saveAuditToHistory(auditDuplicate);
history = historyManager.loadHistory();
assert.strictEqual(history.length, 1, `Expected duplicate audit to be rejected, got ${history.length}`);
console.log("✔ Test 2: Duplicate batch audit within short window rejected.");

// 3. Save CSV batch audit with type 'csv'
const csvAudit = {
  id: "audit_csv_1",
  type: "csv",
  date: "2026-11-14T12:00:00.000Z",
  total_reviews: 40,
  lower_count: 35,
  borderline_count: 4,
  higher_count: 1,
  model_score_summary: {
    threshold: 0.53,
    min_score: 0.04,
    max_score: 0.88,
    mean_score: 0.12,
  },
  model_version: "v1.1",
  classification_mode: "three_category",
};
historyManager.saveAuditToHistory(csvAudit);
history = historyManager.loadHistory();
assert.strictEqual(history.length, 2, `Expected 2 entries, got ${history.length}`);
assert.strictEqual(history[0].type, "csv");
console.log("✔ Test 3: CSV batch audit saved with type 'csv'.");

// 4. Type labels check
assert.strictEqual(getTypeLabel("single"), "Single");
assert.strictEqual(getTypeLabel("batch"), "Batch (paste)");
assert.strictEqual(getTypeLabel("csv"), "CSV");
assert.strictEqual(getTypeLabel("url"), "URL");
console.log("✔ Test 4: Type column labels conform to requirements.");

// 5. Backwards compatibility: load old-schema entries (with classification_mode and without it)
const oldEntryWithoutMode = {
  id: "old_entry_1",
  type: "single",
  date: "2026-11-11T09:00:00.000Z",
  total_reviews: 1,
  lower_count: 0,
  borderline_count: 1,
  higher_count: 0,
  model_score_summary: {
    threshold: 0.53,
    min_score: 0.58,
    max_score: 0.58,
    mean_score: 0.58,
  },
  model_version: "v1.1",
  // classification_mode omitted
};

const oldEntryWithBinaryMode = {
  id: "old_entry_2",
  type: "batch",
  date: "2026-11-10T08:00:00.000Z",
  total_reviews: 24,
  lower_count: 18,
  borderline_count: 0,
  higher_count: 6,
  model_score_summary: {
    threshold: 0.50,
    min_score: 0.02,
    max_score: 0.88,
    mean_score: 0.27,
  },
  model_version: "v1.0",
  classification_mode: "binary",
};

// Directly seed localStorage with old-schema items alongside new ones
mockLocalStorage.setItem(
  "machine_generation_estimator_history_v2",
  JSON.stringify([audit1, csvAudit, oldEntryWithoutMode, oldEntryWithBinaryMode])
);

history = historyManager.loadHistory();
assert.strictEqual(history.length, 4, `Expected 4 items including old entries, got ${history.length}`);
const loadedWithoutMode = history.find(e => e.id === "old_entry_1");
assert(loadedWithoutMode, "Old entry without classification_mode should be loaded");
assert.strictEqual(loadedWithoutMode.classification_mode, "three_category");

const loadedBinary = history.find(e => e.id === "old_entry_2");
assert(loadedBinary, "Old entry with binary classification_mode should be loaded");
assert.strictEqual(loadedBinary.classification_mode, "binary");
console.log("✔ Test 5: Old-schema entries (with and without classification_mode) load successfully.");

// 6. Test renderHistory: newest first order and old entries display
historyManager.renderHistory();
assert.strictEqual(historyList.children.length, 4, "Table should have 4 rows");

// Newest entry should be first (csvAudit is 2026-11-14)
const firstRowCells = historyList.children[0].children;
assert.strictEqual(firstRowCells[1].textContent, "CSV", "First row should be CSV (newest)");
assert.strictEqual(firstRowCells[2].textContent, "40", "First row should have 40 reviews");

// Old entries must render in table correctly
const rowIds = historyList.children.map(tr => {
  const btn = tr.children[8]?.children[0];
  return btn?.getAttribute("data-id");
});
assert(rowIds.includes("old_entry_1"), "Table should include row for old_entry_1");
assert(rowIds.includes("old_entry_2"), "Table should include row for old_entry_2");

// Check KPIs
assert.strictEqual(kpiSaved.textContent, "4", "KPI saved should be 4");
assert.strictEqual(kpiReviews.textContent, "105", "KPI reviews should be 40+40+1+24 = 105");
console.log("✔ Test 6: Table renders newest-first with correct KPI updates and old entries.");

// 7. Test delete one entry (including an old entry)
historyManager.deleteAudit("old_entry_1");
history = historyManager.loadHistory();
assert.strictEqual(history.length, 3, "Expected 3 entries after deleting old_entry_1");
assert(!history.some(e => e.id === "old_entry_1"), "old_entry_1 should be removed");
assert.strictEqual(historyList.children.length, 3, "Table should re-render with 3 rows");
console.log("✔ Test 7: Individual entry deletion works and re-renders table.");

// 8. Test Clear All
historyManager.clearHistory();
history = historyManager.loadHistory();
assert.strictEqual(history.length, 0, "History should be empty after clearHistory");
assert.strictEqual(historyList.children.length, 1, "Should show 1 row (empty state)");
assert(
  historyList.children[0].textContent.includes("No past estimates recorded in this browser."),
  "Should show empty state message"
);
assert.strictEqual(kpiSaved.textContent, "0", "KPI saved should be 0");
assert.strictEqual(kpiReviews.textContent, "0", "KPI reviews should be 0");
assert.strictEqual(kpiLastDate.textContent, "-", "KPI last date should be -");
assert.strictEqual(kpiLastDesc.textContent, "-", "KPI last desc should be -");
console.log("✔ Test 8: Clear All cleans history, updates KPIs to 0/-, and renders empty state.");

// 9. Test legacy 'url' record preservation, display, KPIs, and deletion
const legacyUrlEntry = {
  id: "old_url_1",
  type: "url",
  date: "2026-11-09T14:30:00.000Z",
  total_reviews: 12,
  lower_count: 8,
  borderline_count: 2,
  higher_count: 2,
  model_score_summary: {
    threshold: 0.49,
    min_score: 0.05,
    max_score: 0.89,
    mean_score: 0.31,
  },
  model_version: "v1.1",
  classification_mode: "three_category",
};

mockLocalStorage.setItem(
  "machine_generation_estimator_history_v2",
  JSON.stringify([legacyUrlEntry])
);

history = historyManager.loadHistory();
assert.strictEqual(history.length, 1, "Legacy 'url' entry should be loaded and preserved");
assert.strictEqual(history[0].type, "url", "Legacy 'url' entry should retain type 'url'");

historyManager.renderHistory();
assert.strictEqual(historyList.children.length, 1, "Table should render 1 row for legacy 'url' entry");
assert.strictEqual(historyList.children[0].children[1].textContent, "URL", "Type column should display 'URL'");
assert.strictEqual(kpiSaved.textContent, "1", "KPI saved should include legacy 'url' entry");
assert.strictEqual(kpiReviews.textContent, "12", "KPI reviews should include legacy 'url' entry count");

historyManager.deleteAudit("old_url_1");
history = historyManager.loadHistory();
assert.strictEqual(history.length, 0, "Legacy 'url' entry should be deletable");
assert.strictEqual(kpiSaved.textContent, "0", "KPI saved should return to 0 after deleting legacy 'url' entry");
console.log("✔ Test 9: Legacy 'url' record loads, renders 'URL', counts in KPIs, and deletes cleanly.");

// 10. Test serializeHistoryCsv & mobile data-label attributes
historyManager.saveAuditToHistory(audit1);
historyManager.renderHistory();
const renderedRow = historyList.children[0];
assert.strictEqual(renderedRow.children[0].getAttribute("data-label"), "Date");
assert.strictEqual(renderedRow.children[8].getAttribute("data-label"), "Action");
const csvOut = historyManager.serializeHistoryCsv(historyManager.loadHistory());
assert.ok(csvOut.startsWith("Date,Type,Reviews,Lower,Borderline,Higher,Mean Score,Min Score,Max Score,Threshold,Model"));
assert.ok(csvOut.includes("Batch (paste),40,35,4,1"));
console.log("✔ Test 10: History CSV serialization and mobile data-label attributes work cleanly.");

console.log("\nALL AUDIT HISTORY TESTS PASSED CLEANLY!");
