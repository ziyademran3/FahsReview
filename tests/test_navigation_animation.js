// tests/test_navigation_animation.js
// Unit tests for Phase 4: Page transitions, Tab switches, History row stagger,
// Analysis interruption on navigation (finishing instantly), button preservation,
// and About page animation using real GSAP.

const assert = require("assert");
const path = require("path");

// Mock Element for Node environment
class MockElement {
  constructor(tag, id = "", className = "") {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.className = className;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.nodeType = 1;
    this.hidden = false;
    this.disabled = false;
    this.textContent = "";
    this.value = "";

    const styleProps = {};
    this.style = new Proxy({
      _props: styleProps,
      setProperty(k, v) { styleProps[k] = String(v); },
      removeProperty(k) { delete styleProps[k]; },
      getPropertyValue(k) { return styleProps[k] || ""; },
    }, {
      has(t, prop) { return true; },
      get(t, prop) {
        if (prop in t) return t[prop];
        return styleProps[prop] || "";
      },
      set(t, prop, val) {
        if (prop in t) { t[prop] = val; return true; }
        styleProps[prop] = String(val);
        return true;
      }
    });

    if (id) this.attributes.set("id", id);
    if (className) this.attributes.set("class", className);

    return new Proxy(this, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === "innerHTML") return target._getInnerHTML();
        if (prop === "outerHTML") return target._getOuterHTML();
        return undefined;
      },
      set(target, prop, val) {
        if (prop === "innerHTML") {
          target._setInnerHTML(val);
          return true;
        }
        target[prop] = val;
        return true;
      }
    });
  }

  _getText() {
    if (this.children.length === 0) return this.textContent || "";
    return this.children.map(c => typeof c === "string" ? c : c.textContent).join("");
  }

  _getInnerHTML() {
    return this.children.map(c => typeof c === "string" ? c : c.outerHTML).join("");
  }

  _setInnerHTML(html) {
    this.children = [];
    if (html) {
      this.textContent = html.replace(/<[^>]+>/g, "");
    }
  }

  _getOuterHTML() {
    const tag = this.tagName.toLowerCase();
    const attrs = [];
    if (this.id) attrs.push(`id="${this.id}"`);
    if (this.className) attrs.push(`class="${this.className}"`);
    if (this.hidden) attrs.push("hidden");

    // Reconstruct style attribute from style._props
    const styleKeys = Object.keys(this.style._props);
    if (styleKeys.length) {
      const styleStr = styleKeys.map(k => `${k}: ${this.style._props[k]}`).join("; ");
      attrs.push(`style="${styleStr}"`);
    } else if (this.attributes.has("style")) {
      attrs.push(`style="${this.attributes.get("style")}"`);
    }

    for (const [k, v] of this.attributes.entries()) {
      if (k !== "id" && k !== "class" && k !== "style" && k !== "hidden") {
        attrs.push(`${k}="${v}"`);
      }
    }
    const attrStr = attrs.length ? " " + attrs.join(" ") : "";
    return `<${tag}${attrStr}>${this.children.map(c => typeof c === "string" ? c : c.outerHTML).join("")}</${tag}>`;
  }

  getAttribute(k) {
    if (k === "id") return this.id || null;
    if (k === "class") return this.className || null;
    if (k === "style") {
      const keys = Object.keys(this.style._props);
      if (keys.length) return keys.map(p => `${p}: ${this.style._props[p]}`).join("; ");
      return this.attributes.get("style") || null;
    }
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }

  hasAttribute(k) {
    if (k === "id") return Boolean(this.id);
    if (k === "class") return Boolean(this.className);
    if (k === "style") return Object.keys(this.style._props).length > 0 || this.attributes.has("style");
    return this.attributes.has(k);
  }

  setAttribute(k, v) {
    if (k === "id") { this.id = String(v); return; }
    if (k === "class") { this.className = String(v); return; }
    if (k === "style") {
      this.style._props = {};
      String(v).split(";").forEach(pair => {
        const idx = pair.indexOf(":");
        if (idx > -1) {
          const prop = pair.slice(0, idx).trim();
          const val = pair.slice(idx + 1).trim();
          if (prop) this.style._props[prop] = val;
        }
      });
      this.attributes.set("style", v);
      return;
    }
    this.attributes.set(k, String(v));
  }

  removeAttribute(k) {
    if (k === "id") { this.id = ""; return; }
    if (k === "class") { this.className = ""; return; }
    if (k === "style") { this.style._props = {}; this.attributes.delete("style"); return; }
    this.attributes.delete(k);
  }

  appendChild(child) {
    if (typeof child !== "string" && child.parentNode) {
      child.parentNode.removeChild(child);
    }
    this.children.push(child);
    if (typeof child !== "string") child.parentNode = this;
    return child;
  }

  insertBefore(newNode, refNode) {
    if (typeof newNode !== "string" && newNode.parentNode) {
      newNode.parentNode.removeChild(newNode);
    }
    const idx = this.children.indexOf(refNode);
    if (idx === -1) {
      this.children.push(newNode);
    } else {
      this.children.splice(idx, 0, newNode);
    }
    if (typeof newNode !== "string") newNode.parentNode = this;
    return newNode;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      if (typeof child !== "string") child.parentNode = null;
    }
    return child;
  }

  remove() {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  addEventListener() {}
  removeEventListener() {}

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }

  querySelectorAll(sel) {
    const results = [];
    const match = (el) => {
      if (!el || typeof el === "string") return;
      if (sel.startsWith("#") && el.id === sel.slice(1)) results.push(el);
      else if (sel.startsWith(".")) {
        const classes = sel.slice(1).split(".");
        const elClasses = el.className ? el.className.split(" ") : [];
        if (classes.every(c => elClasses.includes(c))) results.push(el);
      }
      else if (el.tagName && el.tagName.toLowerCase() === sel.toLowerCase()) results.push(el);
      for (const ch of el.children) match(ch);
    };
    for (const ch of this.children) match(ch);
    return results;
  }

  get classList() {
    const self = this;
    return {
      add(...classes) {
        const cur = new Set(self.className ? self.className.split(" ").filter(Boolean) : []);
        classes.forEach(c => cur.add(c));
        self.className = Array.from(cur).join(" ");
      },
      remove(...classes) {
        const cur = new Set(self.className ? self.className.split(" ").filter(Boolean) : []);
        classes.forEach(c => cur.delete(c));
        self.className = Array.from(cur).join(" ");
      },
      contains(c) {
        return self.className ? self.className.split(" ").includes(c) : false;
      },
      toggle(c, force) {
        if (force === true) this.add(c);
        else if (force === false) this.remove(c);
        else if (this.contains(c)) this.remove(c);
        else this.add(c);
      }
    };
  }

  get firstChild() {
    return this.children[0] || null;
  }

  get offsetParent() {
    return this.parentNode || null;
  }

  getBoundingClientRect() {
    return { width: 200, height: 40, top: 0, left: 0 };
  }
}

// Global environment setup for GSAP
const elementsRegistry = new Map();
const mockDoc = {
  elementsRegistry,
  register(el) {
    if (el.id) elementsRegistry.set("#" + el.id, el);
    return el;
  },
  getElementById(id) {
    return elementsRegistry.get("#" + id) || null;
  },
  querySelector(sel) {
    if (elementsRegistry.has(sel)) return elementsRegistry.get(sel);
    if (sel.startsWith("#")) {
      for (const el of elementsRegistry.values()) {
        if (el.id === sel.slice(1)) return el;
      }
    }
    if (sel.startsWith(".")) {
      const c = sel.slice(1);
      for (const el of elementsRegistry.values()) {
        if (el.className && el.className.split(" ").includes(c)) return el;
      }
    }
    return null;
  },
  querySelectorAll(sel) {
    const matches = [];
    if (sel.startsWith("#")) {
      const el = elementsRegistry.get(sel);
      if (el) matches.push(el);
    } else if (sel.startsWith(".")) {
      const c = sel.slice(1);
      for (const el of elementsRegistry.values()) {
        if (el.className && el.className.split(" ").includes(c)) matches.push(el);
      }
    } else if (sel.includes("tr")) {
      const list = elementsRegistry.get("#history-list");
      if (list) return list.querySelectorAll("tr");
    }
    return matches;
  },
  createElement(tag) { return new MockElement(tag); },
  createElementNS(ns, tag) { return new MockElement(tag); },
  createDocumentFragment() { return new MockElement("fragment"); },
};

mockDoc.documentElement = new MockElement("html");
mockDoc.body = new MockElement("body");

global.getComputedStyle = (el) => ({
  getPropertyValue: (prop) => (el && el.style ? (typeof el.style.getPropertyValue === "function" ? el.style.getPropertyValue(prop) : el.style[prop] || "") : ""),
});

let mockReducedMotion = false;
global.window = {
  document: mockDoc,
  getComputedStyle: global.getComputedStyle,
  matchMedia: (query) => ({
    matches: query.includes("reduce") ? mockReducedMotion : !mockReducedMotion,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }),
  addEventListener: () => {},
  removeEventListener: () => {},
  location: { hash: "" },
};
global.document = mockDoc;

// Load real GSAP
const gsapModule = require("../static/vendor/gsap/gsap.min.js");
const gsap = gsapModule.gsap || gsapModule;
global.gsap = gsap;

// Build required DOM tree for app.js
const navAnalyze = mockDoc.register(new MockElement("a", "nav-analyze", "nav"));
const navCsvBatch = mockDoc.register(new MockElement("a", "nav-csv-batch", "nav"));
const navHistory = mockDoc.register(new MockElement("a", "nav-history", "nav"));

const analyzeSection = mockDoc.register(new MockElement("section", "analyze-section", "view"));
const csvBatchSection = mockDoc.register(new MockElement("section", "csv-batch-section", "view"));
const historySection = mockDoc.register(new MockElement("section", "history-section", "view"));
csvBatchSection.hidden = true;
historySection.hidden = true;

const tabSingle = mockDoc.register(new MockElement("button", "tab-single", "tab on"));
const tabMultiple = mockDoc.register(new MockElement("button", "tab-multiple", "tab"));
const singleViewWrap = mockDoc.register(new MockElement("div", "single-view-wrap"));
singleViewWrap.style.display = "flex";
const multipleViewWrap = mockDoc.register(new MockElement("div", "multiple-view-wrap"));
multipleViewWrap.style.display = "none";

analyzeSection.appendChild(tabSingle);
analyzeSection.appendChild(tabMultiple);
analyzeSection.appendChild(singleViewWrap);
analyzeSection.appendChild(multipleViewWrap);

const singleAnalyzeBtn = mockDoc.register(new MockElement("button", "single-analyze-btn"));
const multipleAnalyzeBtn = mockDoc.register(new MockElement("button", "multiple-analyze-btn"));
const csvSubmitBtn = mockDoc.register(new MockElement("button", "csv-submit-btn"));

// Single analysis result elements
const singleResultEmpty = mockDoc.register(new MockElement("div", "single-result-empty"));
const singleResultContent = mockDoc.register(new MockElement("div", "single-result-content"));
const singleScoreVal = mockDoc.register(new MockElement("span", "single-score-val"));
const singleScoreTrack = mockDoc.register(new MockElement("div", "single-score-track"));
const singleScorePin = mockDoc.register(new MockElement("div", "single-score-pin"));
singleScoreTrack.appendChild(singleScorePin);
const singlePillVal = mockDoc.register(new MockElement("span", "single-pill-val"));
const singleVerdictCard = mockDoc.register(new MockElement("div", "single-verdict-card"));
const singleInfluenceCard = mockDoc.register(new MockElement("details", "single-influence-card"));
const verdictOrVal = mockDoc.register(new MockElement("span", "verdict-or-val"));
const verdictCgVal = mockDoc.register(new MockElement("span", "verdict-cg-val"));
const singleDonutPane = mockDoc.register(new MockElement("div", "single-donut-pane"));

const singleSvg = new MockElement("svg");
const singleCircle = new MockElement("circle");
singleCircle.setAttribute("cx", "82");
singleCircle.setAttribute("cy", "82");
singleCircle.setAttribute("r", "66");
singleCircle.setAttribute("stroke-width", "28");
singleSvg.appendChild(singleCircle);
const singleCenterText = new MockElement("text");
singleCenterText.textContent = "82%";
singleSvg.appendChild(singleCenterText);
singleDonutPane.appendChild(singleSvg);

// Multiple analysis result elements
const multipleKpis = mockDoc.register(new MockElement("section", "multiple-kpis"));
const multipleKpiAnalyzed = mockDoc.register(new MockElement("div", "multiple-kpi-analyzed"));
const multipleKpiDuplicates = mockDoc.register(new MockElement("div", "multiple-kpi-duplicates"));
const multipleKpiMean = mockDoc.register(new MockElement("div", "multiple-kpi-mean"));
const multipleKpiThreshold = mockDoc.register(new MockElement("div", "multiple-kpi-threshold"));
const multipleKpiHigher = mockDoc.register(new MockElement("div", "multiple-kpi-higher"));
const multipleKpiHigherPct = mockDoc.register(new MockElement("div", "multiple-kpi-higher-pct"));

for (let i = 0; i < 4; i++) {
  const card = new MockElement("div", `kpi-card-${i}`, "card kpi");
  multipleKpis.appendChild(card);
}

const multipleVerdictCard = mockDoc.register(new MockElement("div", "multiple-verdict-card"));
const multipleResultsCard = mockDoc.register(new MockElement("div", "multiple-results-card"));
const multipleResultsTbody = mockDoc.register(new MockElement("tbody", "multiple-results-tbody"));
const multipleVerdictLoCount = mockDoc.register(new MockElement("span", "multiple-verdict-lo-count"));
const multipleVerdictLoPct = mockDoc.register(new MockElement("span", "multiple-verdict-lo-pct"));
const multipleVerdictBoCount = mockDoc.register(new MockElement("span", "multiple-verdict-bo-count"));
const multipleVerdictBoPct = mockDoc.register(new MockElement("span", "multiple-verdict-bo-pct"));
const multipleVerdictHiCount = mockDoc.register(new MockElement("span", "multiple-verdict-hi-count"));
const multipleVerdictHiPct = mockDoc.register(new MockElement("span", "multiple-verdict-hi-pct"));
const multipleDonutPane = mockDoc.register(new MockElement("div", "multiple-donut-pane"));

const multipleDonutSvg = new MockElement("svg");
const multipleCircle = new MockElement("circle");
multipleCircle.setAttribute("cx", "82");
multipleCircle.setAttribute("cy", "82");
multipleCircle.setAttribute("r", "66");
multipleCircle.setAttribute("stroke-width", "28");
multipleDonutSvg.appendChild(multipleCircle);
const multipleCenterText = new MockElement("text");
multipleCenterText.textContent = "5";
multipleDonutSvg.appendChild(multipleCenterText);
multipleDonutPane.appendChild(multipleDonutSvg);

const historyKpiSaved = mockDoc.register(new MockElement("div", "history-kpi-saved"));
historyKpiSaved.textContent = "5";
const historyKpiReviews = mockDoc.register(new MockElement("div", "history-kpi-reviews"));
historyKpiReviews.textContent = "42";
const historyKpiLastDate = mockDoc.register(new MockElement("div", "history-kpi-last-date"));
historyKpiLastDate.textContent = "Nov 17";
const historyKpiLastDesc = mockDoc.register(new MockElement("div", "history-kpi-last-desc"));
historyKpiLastDesc.textContent = "CSV · 30 reviews";

historySection.appendChild(historyKpiSaved);
historySection.appendChild(historyKpiReviews);
historySection.appendChild(historyKpiLastDate);
historySection.appendChild(historyKpiLastDesc);

const historyList = mockDoc.register(new MockElement("tbody", "history-list"));
const historyTable = mockDoc.register(new MockElement("table", "history-table"));
historyTable.appendChild(historyList);
historySection.appendChild(historyTable);

function populateMockHistoryRows(count = 20) {
  historyList.children = [];
  for (let i = 0; i < count; i++) {
    const tr = new MockElement("tr", `row-${i}`);
    const tdDate = new MockElement("td"); tdDate.textContent = "Nov 17, 2026";
    const tdType = new MockElement("td"); tdType.textContent = "Single";
    const tdReviews = new MockElement("td"); tdReviews.textContent = String(10 + i);
    const tdLower = new MockElement("td");
    const loPill = new MockElement("span", "", "pill lo"); loPill.textContent = String(5 + i);
    tdLower.appendChild(loPill);
    const tdBorderline = new MockElement("td");
    const boPill = new MockElement("span", "", "pill bo"); boPill.textContent = String(2 + i);
    tdBorderline.appendChild(boPill);
    const tdHigher = new MockElement("td");
    const hiPill = new MockElement("span", "", "pill hi"); hiPill.textContent = String(3 + i);
    tdHigher.appendChild(hiPill);
    const tdMean = new MockElement("td"); tdMean.textContent = (0.35 + i * 0.02).toFixed(2);
    const tdModel = new MockElement("td"); tdModel.textContent = "v1.1";
    const tdAction = new MockElement("td");
    const delBtn = new MockElement("button"); delBtn.textContent = "Delete";
    tdAction.appendChild(delBtn);

    tr.appendChild(tdDate);
    tr.appendChild(tdType);
    tr.appendChild(tdReviews);
    tr.appendChild(tdLower);
    tr.appendChild(tdBorderline);
    tr.appendChild(tdHigher);
    tr.appendChild(tdMean);
    tr.appendChild(tdModel);
    tr.appendChild(tdAction);

    historyList.appendChild(tr);
  }
}
populateMockHistoryRows(20);

mockDoc.register(new MockElement("textarea", "single-review-text"));

// Mock FakeReviewHistory and FakeReviewBatchCsv
let registeredHistoryOnBeforeRender = null;
let mockHistoryManager = null;
global.FakeReviewHistory = {
  createHistoryManager: ({ onBeforeRender } = {}) => {
    registeredHistoryOnBeforeRender = onBeforeRender;
    mockHistoryManager = {
      saveAuditToHistory: () => {},
      renderHistory: () => {
        if (typeof registeredHistoryOnBeforeRender === "function") registeredHistoryOnBeforeRender();
      },
    };
    return mockHistoryManager;
  }
};

global.FakeReviewBatchCsv = {
  initBatchCsv: () => ({
    getState: () => ({ processed: { readyCount: 5 } }),
    resetBatchFileState: () => {},
    executeBatchAnalysis: () => {},
  })
};

console.log("Running Phase 4 Navigation, Tab Switch & Animation Tests...\n");

// Load app.js
const app = require("../static/app.js");

async function runAllTests() {
// --- Test 1: First page load skips entrance animation ---
console.log("Test 1: First page load skips entrance animation...");
assert.strictEqual(analyzeSection.hidden, false);
assert.strictEqual(analyzeSection.style.opacity, "");
assert.strictEqual(analyzeSection.style.transform, "");
console.log("  ✔ Initial load skipped animation cleanly.\n");

// --- Test 2: Section transition outerHTML equality on complete ---
console.log("Test 2: Section transition outerHTML equality on complete...");
const preBatchOuterHtml = csvBatchSection.outerHTML;

global.window.location.hash = "#batch";
app.syncNavigationWithHash();

assert.strictEqual(analyzeSection.hidden, true, "Outgoing section must be hidden immediately");
assert.strictEqual(csvBatchSection.hidden, false, "Incoming section must be unhidden immediately");

// Advance GSAP timeline to completion
gsap.globalTimeline.progress(1);
// Outer HTML of csvBatchSection must equal its clean state (no leftover inline transform/opacity)
assert.strictEqual(csvBatchSection.style.opacity, "");
assert.strictEqual(csvBatchSection.style.transform, "");
assert.strictEqual(csvBatchSection.style.visibility, "");
assert.strictEqual(csvBatchSection.outerHTML, preBatchOuterHtml.replace(" hidden", ""), "Section outerHTML must match pre-animation markup");
console.log("  ✔ Section outerHTML matches pre-animation markup exactly on complete.\n");

// --- Test 3: Rapid switching A -> B -> C leaves only C visible with no leftover styles ---
console.log("Test 3: Rapid switching A -> B -> C leaves only C visible with no leftover styles...");
global.window.location.hash = "#analyze";
app.syncNavigationWithHash(); // Switch to A

global.window.location.hash = "#batch";
app.syncNavigationWithHash(); // Switch to B before A finishes

global.window.location.hash = "#history";
app.syncNavigationWithHash(); // Switch to C before B finishes

assert.strictEqual(analyzeSection.hidden, true, "Section A must be hidden");
assert.strictEqual(csvBatchSection.hidden, true, "Section B must be hidden");
assert.strictEqual(historySection.hidden, false, "Section C must be visible");

// Complete any active timeline
gsap.globalTimeline.progress(1);

assert.strictEqual(analyzeSection.style.opacity, "");
assert.strictEqual(analyzeSection.style.transform, "");
assert.strictEqual(csvBatchSection.style.opacity, "");
assert.strictEqual(csvBatchSection.style.transform, "");
assert.strictEqual(historySection.style.opacity, "");
assert.strictEqual(historySection.style.transform, "");
console.log("  ✔ Rapid switching cleanly aborts and leaves only C visible with no leftover styles.\n");

// --- Test 4: Audit History first 15 rows stagger & KPI/table count-up ---
console.log("Test 4: Audit History first 15 rows stagger & KPI/table count-up...");
global.window.location.hash = "#batch";
app.syncNavigationWithHash();
gsap.globalTimeline.progress(1);

// Set known values before navigating to #history (including thousands separator)
historyKpiSaved.textContent = "5";
historyKpiReviews.textContent = "1,234";
historyKpiLastDesc.textContent = "CSV · 30 reviews";
populateMockHistoryRows(20);

// Navigate to #history
global.window.location.hash = "#history";
app.syncNavigationWithHash();

const allRows = historyList.querySelectorAll("tr");
assert.strictEqual(allRows.length, 20);

// Verify initial count-up zero state
assert.strictEqual(historyKpiSaved.textContent, "0", "history-kpi-saved must be zeroed initially");
assert.strictEqual(historyKpiReviews.textContent, "0", "history-kpi-reviews must be zeroed initially");
assert.strictEqual(historyKpiLastDesc.textContent, "CSV · 30 reviews", "Last audit caption must remain static");

const firstRow = allRows[0];
assert.strictEqual(firstRow.children[2].textContent, "0", "Row 0 Reviews must be zeroed initially");
assert.strictEqual(firstRow.children[3].querySelector(".pill").textContent, "0", "Row 0 loPill must be zeroed initially");
assert.strictEqual(firstRow.children[4].querySelector(".pill").textContent, "0", "Row 0 boPill must be zeroed initially");
assert.strictEqual(firstRow.children[5].querySelector(".pill").textContent, "0", "Row 0 hiPill must be zeroed initially");
assert.strictEqual(firstRow.children[6].textContent, "0.00", "Row 0 Mean Score must be zeroed with 2 decimals");

// Rows beyond 15 must NOT be zeroed
const sixteenthRow = allRows[15];
assert.strictEqual(sixteenthRow.children[2].textContent, "25", "Row 15 (16th row) must not be zeroed");

// Mid-animation check: value must count up smoothly past 1 (not stuck at 1 due to unhandled commas in parseInt)
const navTlChildren = gsap.globalTimeline.getChildren();
const activeNavTl = navTlChildren[navTlChildren.length - 1];
if (activeNavTl) activeNavTl.progress(0.5);
const midKpi = parseInt(historyKpiReviews.textContent.replace(/,/g, ""), 10);
assert.ok(midKpi > 1 && midKpi <= 1234, `history-kpi-reviews mid-value (${midKpi}) must count up beyond 1 towards 1,234`);

// Advance timeline to completion
gsap.globalTimeline.progress(1);

assert.strictEqual(historyKpiSaved.textContent, "5", "history-kpi-saved restored to 5");
assert.strictEqual(historyKpiReviews.textContent, "1,234", "history-kpi-reviews restored verbatim to 1,234 with comma");
assert.strictEqual(firstRow.children[2].textContent, "10", "Row 0 Reviews restored to 10");
assert.strictEqual(firstRow.children[3].querySelector(".pill").textContent, "5", "Row 0 loPill restored to 5");
assert.strictEqual(firstRow.children[3].querySelector(".pill").className, "pill lo", "Badge markup preserved");
assert.strictEqual(firstRow.children[6].textContent, "0.35", "Row 0 Mean Score restored to 0.35");

allRows.forEach((r, idx) => {
  assert.strictEqual(r.style.opacity, "", `Row ${idx} opacity must be cleared`);
  assert.strictEqual(r.style.transform, "", `Row ${idx} transform must be cleared`);
  assert.strictEqual(r.style.visibility, "", `Row ${idx} visibility must be cleared`);
});
console.log("  ✔ Audit history first 15 rows staggered and KPIs/cells counted up and restored.\n");

// --- Test 4b: Interrupted History count-up restores exact final values ---
console.log("Test 4b: Interrupted History count-up restores exact final values...");
global.window.location.hash = "#batch";
app.syncNavigationWithHash();
gsap.globalTimeline.progress(1);

historyKpiSaved.textContent = "8";
historyKpiReviews.textContent = "95";
populateMockHistoryRows(5);

global.window.location.hash = "#history";
app.syncNavigationWithHash();

// While timeline is running (at progress 0.2), user navigates away to #analyze
assert.strictEqual(historyKpiSaved.textContent, "0");
global.window.location.hash = "#analyze";
app.syncNavigationWithHash();

// history KPIs must be fully restored to exact final values
assert.strictEqual(historyKpiSaved.textContent, "8", "Interrupted history-kpi-saved must restore to 8");
assert.strictEqual(historyKpiReviews.textContent, "95", "Interrupted history-kpi-reviews must restore to 95");
console.log("  ✔ Interrupted history navigation restored exact final values.\n");

// --- Test 4c: renderHistory() during count-up cancels without restoring stale snapshots ---
console.log("Test 4c: renderHistory() during count-up cancels without restoring stale snapshots...");
global.window.location.hash = "#batch";
app.syncNavigationWithHash();
gsap.globalTimeline.progress(1);

historyKpiSaved.textContent = "12";
historyKpiReviews.textContent = "120";
populateMockHistoryRows(5);

global.window.location.hash = "#history";
app.syncNavigationWithHash();

// During count-up, an audit deletion triggers renderHistory()
assert.strictEqual(historyKpiSaved.textContent, "0");
if (mockHistoryManager) {
  // simulate deletion updating DOM to 11
  historyKpiSaved.textContent = "11";
  historyKpiReviews.textContent = "110";
  mockHistoryManager.renderHistory();
}

// Stale snapshot "12" must NOT overwrite the new "11"
assert.strictEqual(historyKpiSaved.textContent, "11", "New value 11 must be preserved, not overwritten by stale snapshot");
assert.strictEqual(historyKpiReviews.textContent, "110", "New value 110 must be preserved");
console.log("  ✔ renderHistory() cancelled count-up with restore:false preserving fresh values.\n");

// --- Test 5: Tab switch Single <-> Multiple ---
console.log("Test 5: Tab switch Single <-> Multiple...");

// 5a. Cross-section navigation from #batch to #analyze-multiple keeps tab cross-fade off
global.window.location.hash = "#batch";
app.syncNavigationWithHash();
gsap.globalTimeline.progress(1);

// Navigate cross-section to #analyze-multiple
global.window.location.hash = "#analyze-multiple";
app.syncNavigationWithHash();

// multipleViewWrap should NOT have tab animation properties applied (tab animation was skipped with animate: false)
assert.strictEqual(multipleViewWrap.style.opacity, "", "Cross-section tab navigation must not animate tab wrap");
assert.strictEqual(multipleViewWrap.style.transform, "", "Cross-section tab navigation must not animate tab wrap");
assert.strictEqual(multipleViewWrap.style.display, "flex");
assert.strictEqual(singleViewWrap.style.display, "none");
gsap.globalTimeline.progress(1);

// 5b. Same-section tab change #analyze-multiple -> #analyze runs cross-fade
const preSingleWrapHtml = singleViewWrap.outerHTML;
global.window.location.hash = "#analyze";
app.syncNavigationWithHash();

assert.strictEqual(multipleViewWrap.style.display, "none", "Outgoing tab wrap hidden");
assert.strictEqual(singleViewWrap.style.display, "flex", "Incoming tab wrap shown");
assert.strictEqual(tabSingle.getAttribute("aria-selected"), "true");
assert.strictEqual(tabMultiple.getAttribute("aria-selected"), "false");

// Mid-tab-switch animation check
const tabChildren = gsap.globalTimeline.getChildren();
const activeTabTl = tabChildren[tabChildren.length - 1];
if (activeTabTl) activeTabTl.progress(0.5);
assert.notStrictEqual(singleViewWrap.style.opacity, "", "Same-section tab change must animate incoming tab");

// Complete timeline
gsap.globalTimeline.progress(1);
assert.strictEqual(singleViewWrap.style.opacity, "");
assert.strictEqual(singleViewWrap.style.transform, "");
assert.strictEqual(singleViewWrap.outerHTML, preSingleWrapHtml.replace('display: none', 'display: flex'));
console.log("  ✔ Tab switch cross-faded on same-section change and stayed off for cross-section navigation.\n");

// --- Test 6: In-flight request keeps buttons disabled/aria-busy after page switch ---
console.log("Test 6: In-flight request keeps buttons disabled/aria-busy after page switch...");
singleAnalyzeBtn.disabled = true;
singleAnalyzeBtn.setAttribute("aria-busy", "true");
singleAnalyzeBtn.textContent = "Analyzing…";

multipleAnalyzeBtn.disabled = true;
multipleAnalyzeBtn.setAttribute("aria-busy", "true");
multipleAnalyzeBtn.textContent = "Analyzing…";

csvSubmitBtn.disabled = true;
csvSubmitBtn.setAttribute("aria-busy", "true");
csvSubmitBtn.textContent = "Analyzing…";

// User switches to #batch while requests are in flight
global.window.location.hash = "#batch";
app.syncNavigationWithHash();

assert.strictEqual(singleAnalyzeBtn.disabled, true, "Single analyze button must stay disabled");
assert.strictEqual(singleAnalyzeBtn.getAttribute("aria-busy"), "true", "Single analyze button must keep aria-busy");
assert.strictEqual(singleAnalyzeBtn.textContent, "Analyzing…", "Single analyze button text must stay 'Analyzing…'");

assert.strictEqual(multipleAnalyzeBtn.disabled, true, "Multiple analyze button must stay disabled");
assert.strictEqual(multipleAnalyzeBtn.getAttribute("aria-busy"), "true", "Multiple analyze button must keep aria-busy");
assert.strictEqual(multipleAnalyzeBtn.textContent, "Analyzing…", "Multiple analyze button text must stay 'Analyzing…'");

assert.strictEqual(csvSubmitBtn.disabled, true, "CSV submit button must stay disabled");
assert.strictEqual(csvSubmitBtn.getAttribute("aria-busy"), "true", "CSV submit button must keep aria-busy");
assert.strictEqual(csvSubmitBtn.textContent, "Analyzing…", "CSV submit button text must stay 'Analyzing…'");
console.log("  ✔ In-flight request state (disabled, aria-busy, label) preserved during navigation.\n");

// --- Test 7a: Interrupted Single Analysis finishes instantly with exact final values ---
console.log("Test 7a: Interrupted Single Analysis finishes instantly with exact final values...");
global.window.location.hash = "#analyze";
app.syncNavigationWithHash();
app.setAnalysisTab("single", { animate: false });
gsap.globalTimeline.progress(1);

const singleReviewText = mockDoc.getElementById("single-review-text");
if (singleReviewText) {
  singleReviewText.value = "The room was spotless and the staff were exceptionally welcoming and friendly.";
}

global.fetch = () => Promise.resolve({
  ok: true,
  json: () => Promise.resolve({
    probability_cg: 0.82,
    threshold: 0.53,
    classification: "higher",
    borderline_band: [0.28, 0.67],
    signals_or: [],
    common_signals_or: [],
    signals_cg: [],
    common_signals_cg: [],
  })
});
global.window.fetch = global.fetch;

await app.executeSingleAnalysis();

// Interrupt mid-run by switching section to #history
global.window.location.hash = "#history";
app.syncNavigationWithHash();

// Assert final values were written by tl.progress(1, false)
assert.strictEqual(singleScoreVal.textContent, "0.82", "Single score must equal final 0.82");
assert.strictEqual(singleScorePin.style.left, "82%", "Single score pin must be at final 82%");
assert.strictEqual(verdictOrVal.textContent, "18%", "Verdict OR must equal final 18%");
assert.strictEqual(verdictCgVal.textContent, "82%", "Verdict CG must equal final 82%");

// Assert donut sweep mask was cleaned up
assert.strictEqual(singleDonutPane.querySelector("svg mask"), null, "Single donut sweep mask must be cleaned up");

// Assert animated elements have props cleared
assert.strictEqual(singleResultContent.style.opacity, "", "Result content opacity cleared");
assert.strictEqual(singleResultContent.style.transform, "", "Result content transform cleared");
assert.strictEqual(singleVerdictCard.style.opacity, "", "Verdict card opacity cleared");
assert.strictEqual(singleVerdictCard.style.transform, "", "Verdict card transform cleared");
console.log("  ✔ Single analysis interrupted mid-run wrote exact final values and cleared all styles.\n");

// --- Test 7b: Interrupted Multiple Analysis finishes instantly with exact final values ---
console.log("Test 7b: Interrupted Multiple Analysis finishes instantly with exact final values...");
global.window.location.hash = "#analyze";
app.syncNavigationWithHash();
app.setAnalysisTab("multiple", { animate: false });
gsap.globalTimeline.progress(1);

// Start Multiple Analysis
app.animateMultipleAnalysis({
  analyzedCount: 5,
  duplicatesRemoved: 1,
  lowerCount: 1,
  boCount: 0,
  hiCount: 4,
  meanScore: 0.75,
  threshold: 0.53,
  loPct: 20,
  boPct: 0,
  hiPct: 80,
  targetHigherPct: 80,
});

// User switches section mid-animation (e.g. to #history)
global.window.location.hash = "#history";
app.syncNavigationWithHash();

// Assert final values were written by tl.progress(1, false)
assert.strictEqual(multipleKpiAnalyzed.textContent, "5", "Analyzed count must equal final 5");
assert.strictEqual(multipleKpiMean.textContent, "0.75", "Mean score must equal final 0.75");
assert.strictEqual(multipleKpiHigher.textContent, "4 of 5", "Higher count must equal final '4 of 5'");
assert.strictEqual(multipleKpiHigherPct.textContent, "80% of reviews", "Higher pct must equal final '80% of reviews'");
assert.strictEqual(multipleVerdictHiCount.textContent, "4", "Verdict higher count must equal 4");
assert.strictEqual(multipleVerdictHiPct.textContent, "80%", "Verdict higher pct must equal 80%");

// Donut center must equal final value
assert.strictEqual(multipleDonutSvg.querySelector("text").textContent, "5", "Donut center must be 5");
// Donut mask must be cleaned up
assert.strictEqual(multipleDonutSvg.querySelector("mask"), null, "Donut sweep mask must be cleaned up");

// Animated elements must have all GSAP inline styles cleared
const multipleCards = multipleKpis.querySelectorAll(".card.kpi");
multipleCards.forEach((c, idx) => {
  assert.strictEqual(c.style.opacity, "", `KPI card ${idx} opacity must be cleared`);
  assert.strictEqual(c.style.transform, "", `KPI card ${idx} transform must be cleared`);
});
assert.strictEqual(multipleVerdictCard.style.opacity, "", "Verdict card opacity cleared");
assert.strictEqual(multipleVerdictCard.style.transform, "", "Verdict card transform cleared");
console.log("  ✔ Multiple analysis interrupted mid-run wrote exact final values and cleared all styles.\n");

// --- Test 8: Navigation inside the same section (#analyze to #analyze-multiple) does not abort analysis ---
console.log("Test 8: Navigation inside same section does not abort analysis...");
global.window.location.hash = "#analyze";
app.syncNavigationWithHash();
app.setAnalysisTab("multiple", { animate: false });
gsap.globalTimeline.progress(1);

// Start Multiple analysis again
app.animateMultipleAnalysis({
  analyzedCount: 10,
  duplicatesRemoved: 2,
  lowerCount: 2,
  boCount: 1,
  hiCount: 7,
  meanScore: 0.68,
  threshold: 0.53,
  loPct: 20,
  boPct: 10,
  hiPct: 70,
  targetHigherPct: 70,
});

// Navigate inside the same section (#analyze-multiple)
global.window.location.hash = "#analyze-multiple";
app.syncNavigationWithHash();

// Re-click active tab
app.setAnalysisTab("multiple");

// Finish timeline normally
gsap.globalTimeline.progress(1);
assert.strictEqual(multipleKpiAnalyzed.textContent, "10", "Analyzed count must complete to 10");
console.log("  ✔ Navigation inside same section and tab re-clicking preserved running analysis.\n");

// --- Test 9: Prefers-reduced-motion switches instantly without tweens ---
console.log("Test 9: Prefers-reduced-motion switches instantly without tweens...");
mockReducedMotion = true;

global.window.location.hash = "#history";
app.syncNavigationWithHash();

assert.strictEqual(historySection.hidden, false);
assert.strictEqual(csvBatchSection.hidden, true);
assert.strictEqual(historySection.style.opacity, "");
assert.strictEqual(historySection.style.transform, "");

mockReducedMotion = false;
console.log("  ✔ Reduced motion switches instantly with zero tweens.\n");

// --- Test 10: About page non-blocking KPI count-up without hiding content ---
console.log("Test 10: About page non-blocking KPI count-up without hiding content...");
const aboutModule = require("../static/about.js");

// Build mock cards for about page
const cardContainer = mockDoc.register(new MockElement("div", "about-main"));
const kpisSection = new MockElement("section", "about-kpis-sec", "kpis");
mockDoc.register(kpisSection);
cardContainer.appendChild(kpisSection);

const kpi1 = new MockElement("div", "about-kpi-1", "card kpi");
const big1 = new MockElement("div", "", "big");
big1.textContent = "40,432";
kpi1.appendChild(big1);
kpisSection.appendChild(kpi1);
mockDoc.register(kpi1);

const kpi2 = new MockElement("div", "about-kpi-2", "card kpi");
const big2 = new MockElement("div", "", "big");
big2.textContent = "0.53";
kpi2.appendChild(big2);
kpisSection.appendChild(kpi2);
mockDoc.register(kpi2);

const kpi3 = new MockElement("div", "about-kpi-3", "card kpi");
const big3 = new MockElement("div", "", "big");
big3.textContent = "0.28 – 0.67";
kpi3.appendChild(big3);
kpisSection.appendChild(kpi3);
mockDoc.register(kpi3);

const otherCards = [];
for (let i = 0; i < 3; i++) {
  const c = new MockElement("div", `about-other-card-${i}`, "card");
  cardContainer.appendChild(c);
  otherCards.push(c);
  mockDoc.register(c);
}
const allCards = [kpi1, kpi2, kpi3, ...otherCards];

aboutModule.initAboutAnimation();

// All 3 KPI count-ups start at 0 / 0.00 / 0.00 – 0.00
assert.strictEqual(big1.textContent, "0", "First KPI must start at 0");
assert.strictEqual(big2.textContent, "0.00", "Decision threshold must start at 0.00");
assert.strictEqual(big3.textContent, "0.00 – 0.00", "Borderline band must start at 0.00 – 0.00");

// Complete entrance animation
gsap.globalTimeline.progress(1);

// Verbatim restoration of all KPIs
assert.strictEqual(big1.textContent, "40,432", "First KPI must restore verbatim to 40,432");
assert.strictEqual(big2.textContent, "0.53", "Decision threshold must restore verbatim to 0.53");
assert.strictEqual(big3.textContent, "0.28 – 0.67", "Borderline band must restore verbatim to 0.28 – 0.67");

// Cards are not touched by about.js: no leftover inline styles or attributes
allCards.forEach((c, idx) => {
  assert.strictEqual(c.style.opacity, "", `About card ${idx} opacity must not be overridden`);
  assert.strictEqual(c.style.transform, "", `About card ${idx} transform must not be overridden`);
  assert.strictEqual(c.style.visibility, "", `About card ${idx} visibility must not be overridden`);
  assert.strictEqual(c.getAttribute("style"), null, `About card ${idx} style attribute must be untouched`);
});

// Missing GSAP test: when GSAP is not loaded, KPI value remains "40,432" untouched
const originalGsap = global.window.gsap;
delete global.window.gsap;
delete global.gsap;
big1.textContent = "40,432";
aboutModule.initAboutAnimation();
assert.strictEqual(big1.textContent, "40,432", "With GSAP missing, KPI must remain '40,432' untouched");
global.window.gsap = originalGsap;
global.gsap = originalGsap;

console.log("  ✔ About page first KPI counted up to 40,432 non-blockingly, restored verbatim, and kept '40,432' when GSAP missing.\n");

// --- Test 11: About page pure CSS entrance & no hidden-until-script state ---
console.log("Test 11: About page pure CSS entrance & no hidden-until-script state...");
const fs = require("fs");
const aboutHtml = fs.readFileSync(path.join(__dirname, "../static/about.html"), "utf8");

// 1. Must NOT contain "gsap-fade-in" and no setTimeout failsafe
assert.ok(
  !aboutHtml.includes("gsap-fade-in"),
  "about.html must NOT contain 'gsap-fade-in'"
);
assert.ok(
  !aboutHtml.includes("setTimeout"),
  "about.html must NOT contain any setTimeout failsafe"
);

// 2. No rule hides .card without animation (no static visibility:hidden or opacity:0 outside @keyframes)
const styleBlocks = Array.from(aboutHtml.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)).map(m => m[1]).join("\n");
const nonKeyframeStyles = styleBlocks.replace(/@keyframes[\s\S]*?\{[\s\S]*?\n\s*\}/g, "");
assert.ok(
  !/(\.card|\.kpi)[^{]*\{[^}]*visibility\s*:\s*hidden/i.test(nonKeyframeStyles),
  "No static rule may set visibility:hidden on .card"
);
assert.ok(
  !/(\.card|\.kpi)[^{]*\{[^}]*opacity\s*:\s*0/i.test(nonKeyframeStyles),
  "No static rule may set opacity:0 on .card"
);

// 3. Must use pure CSS keyframes entrance on .card with animation-fill-mode: backwards
assert.ok(aboutHtml.includes("@keyframes aboutCardIn"), "about.html must define @keyframes aboutCardIn");
assert.ok(aboutHtml.includes("animation: aboutCardIn"), "about.html must apply aboutCardIn to .card");
assert.ok(aboutHtml.includes("backwards"), "about.html must use animation-fill-mode: backwards");

// 4. Reduced motion must disable animations
assert.ok(
  aboutHtml.includes("@media (prefers-reduced-motion: reduce)"),
  "about.html must include prefers-reduced-motion media query"
);
assert.ok(
  aboutHtml.includes("animation: none !important"),
  "prefers-reduced-motion must set animation: none !important"
);

console.log("  ✔ About page verified: pure CSS entrance (backwards fill-mode), no hidden state, reduced-motion disabled, and no failsafe timers.\n");

console.log("ALL PHASE 4 NAVIGATION & ANIMATION TESTS PASSED CLEANLY!");
process.exit(0);
}

runAllTests().catch(err => {
  console.error("Test failure:", err);
  process.exit(1);
});
