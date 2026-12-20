// tests/test_csv_animation.js
// Unit test for Phase 3 CSV batch animation interruption and stale snapshot prevention.

const assert = require("assert");
const fs = require("fs");
const path = require("path");

// Minimal Mock DOM for Node testing
class MockElement {
  constructor(tag, id = "", className = "") {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.className = className;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.nodeType = 1;
    this.transform = {
      baseVal: {
        consolidate: () => ({ matrix: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } }),
        numberOfItems: 0,
      }
    };

    const styleProps = {};
    this.style = new Proxy({
      _props: styleProps,
      setProperty(k, v) { styleProps[k] = String(v); },
      removeProperty(k) { delete styleProps[k]; },
      getPropertyValue(k) { return styleProps[k] || ""; },
    }, {
      has(t, prop) {
        return true;
      },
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

    return new Proxy(this, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === "textContent") return target._getText();
        if (prop === "innerHTML") return target._getInnerHTML();
        if (prop === "outerHTML") return target._getOuterHTML();
        return undefined;
      },
      set(target, prop, value) {
        if (prop === "textContent") {
          target._setText(value);
          return true;
        }
        if (prop === "innerHTML") {
          target._setInnerHTML(value);
          return true;
        }
        target[prop] = value;
        return true;
      }
    });
  }

  _getText() {
    let text = "";
    for (const c of this.children) {
      if (typeof c === "string") text += c;
      else if (c && c._getText) text += c._getText();
    }
    return text;
  }

  _setText(val) {
    this.children = [String(val)];
  }

  _getInnerHTML() {
    return this.children.map(c => typeof c === "string" ? c : c._getOuterHTML()).join("");
  }

  _setInnerHTML(html) {
    const trimmed = String(html).trim();
    if (trimmed.startsWith("<svg")) {
      const parsed = parseSvgStringToMockElement(trimmed);
      this.children = [parsed];
      parsed.parentNode = this;
      return;
    }
    this.children = [String(html)];
  }

  _getOuterHTML() {
    const tag = this.tagName.toLowerCase();
    const attrs = [];
    if (this.id) attrs.push(`id="${this.id}"`);
    if (this.className) attrs.push(`class="${this.className}"`);
    for (const [k, v] of this.attributes.entries()) {
      attrs.push(`${k}="${v}"`);
    }
    const styleKeys = Object.keys(this.style._props);
    if (styleKeys.length > 0) {
      const s = styleKeys.map(k => `${k}: ${this.style._props[k]}`).join("; ");
      attrs.push(`style="${s}"`);
    }
    const attrStr = attrs.length ? " " + attrs.join(" ") : "";
    if (tag === "circle" && this.children.length === 0) {
      return `<circle${attrStr} />`;
    }
    return `<${tag}${attrStr}>${this._getInnerHTML()}</${tag}>`;
  }

  setAttribute(k, v) {
    if (k === "id") { this.id = String(v); return; }
    if (k === "class") { this.className = String(v); return; }
    if (k === "style") {
      this.style._props = {};
      const parts = String(v).split(";");
      for (const p of parts) {
        const [sk, sv] = p.split(":").map(s => s.trim());
        if (sk && sv) this.style._props[sk] = sv;
      }
      return;
    }
    this.attributes.set(k, String(v));
  }

  getAttribute(k) {
    if (k === "id") return this.id || null;
    if (k === "class") return this.className || null;
    if (k === "style") {
      const keys = Object.keys(this.style._props);
      if (keys.length === 0) return null;
      return keys.map(pk => `${pk}: ${this.style._props[pk]}`).join("; ");
    }
    return this.attributes.get(k) || null;
  }

  hasAttribute(k) {
    if (k === "id") return Boolean(this.id);
    if (k === "class") return Boolean(this.className);
    if (k === "style") return Object.keys(this.style._props).length > 0;
    return this.attributes.has(k);
  }

  removeAttribute(k) {
    if (k === "id") { this.id = ""; return; }
    if (k === "class") { this.className = ""; return; }
    if (k === "style") { this.style._props = {}; return; }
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

  remove() {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      if (typeof child !== "string") child.parentNode = null;
    }
    return child;
  }

  removeEventListener() {}
  addEventListener() {}

  closest(sel) {
    let cur = this;
    while (cur) {
      if (sel === ".card" && cur.className && cur.className.includes("card")) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  get firstChild() {
    return this.children[0] || null;
  }

  get offsetParent() {
    return this.parentNode || (mockDoc && mockDoc.body) || null;
  }

  get ownerSVGElement() {
    let cur = this.parentNode;
    while (cur) {
      if (cur.tagName === "SVG") return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  getBBox() {
    return { x: 0, y: 0, width: 54, height: 100 };
  }

  getCTM() {
    return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse() { return this; } };
  }

  get nextElementSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    const idx = siblings.indexOf(this);
    for (let i = idx + 1; i < siblings.length; i++) {
      if (siblings[i] instanceof MockElement) return siblings[i];
    }
    return null;
  }

  querySelectorAll(sel) {
    const res = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (c instanceof MockElement) {
          if (mockMatches(c, sel)) res.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return res;
  }

  querySelector(sel) {
    const list = this.querySelectorAll(sel);
    return list[0] || null;
  }
}

function mockMatches(node, sel) {
  if (sel.startsWith("#")) return node.id === sel.slice(1);
  if (sel.startsWith(".")) {
    const classes = sel.split(".").filter(Boolean);
    const nodeClasses = (node.className || "").split(/\s+/).filter(Boolean);
    return classes.every(c => nodeClasses.includes(c));
  }
  if (sel.includes("[")) {
    const match = sel.match(/^([a-zA-Z0-9_-]+)\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (match) {
      const [, tag, attr, val] = match;
      if (node.tagName !== tag.toUpperCase()) return false;
      if (val !== undefined) return node.getAttribute(attr) === val;
      return node.hasAttribute(attr);
    }
  }
  return node.tagName === sel.toUpperCase();
}

function parseSvgStringToMockElement(svgStr) {
  const trimmed = svgStr.trim();
  const svgEl = new MockElement("svg");
  const svgOpenMatch = trimmed.match(/^<svg([^>]*)>/i);
  if (svgOpenMatch) {
    const attrRegex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
    let m;
    while ((m = attrRegex.exec(svgOpenMatch[1])) !== null) {
      svgEl.setAttribute(m[1], m[2]);
    }
  }

  // Find circles
  const circleRegex = /<circle([^>]*)\/>/g;
  let cm;
  while ((cm = circleRegex.exec(trimmed)) !== null) {
    const cEl = new MockElement("circle");
    const attrRegex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
    let m;
    while ((m = attrRegex.exec(cm[1])) !== null) {
      cEl.setAttribute(m[1], m[2]);
    }
    svgEl.appendChild(cEl);
  }

  // Find texts
  const textRegex = /<text([^>]*)>([^<]*)<\/text>/g;
  let tm;
  while ((tm = textRegex.exec(trimmed)) !== null) {
    const tEl = new MockElement("text");
    const attrRegex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
    let m;
    while ((m = attrRegex.exec(tm[1])) !== null) {
      tEl.setAttribute(m[1], m[2]);
    }
    tEl.textContent = tm[2];
    svgEl.appendChild(tEl);
  }

  return svgEl;
}

// Minimal mock document
const docMap = new Map();
const mockDoc = {
  register(el) {
    if (el.id) docMap.set("#" + el.id, el);
    return el;
  },
  querySelector(sel) {
    if (docMap.has(sel)) return docMap.get(sel);
    for (const el of docMap.values()) {
      const found = el.querySelector(sel);
      if (found) return found;
    }
    return null;
  },
  querySelectorAll(sel) {
    const res = [];
    for (const el of docMap.values()) {
      if (mockMatches(el, sel)) res.push(el);
      const sub = el.querySelectorAll(sel);
      for (const s of sub) if (!res.includes(s)) res.push(s);
    }
    return res;
  },
  createElement(tag) {
    return new MockElement(tag);
  },
  createElementNS(ns, tag) {
    return new MockElement(tag);
  },
};

mockDoc.documentElement = new MockElement("html");
mockDoc.body = new MockElement("body");
mockDoc.register(new MockElement("textarea", "single-review-text"));

// Setup global window and document BEFORE loading GSAP
global.getComputedStyle = (el) => ({
  getPropertyValue: (prop) => (el && el.style ? (typeof el.style.getPropertyValue === "function" ? el.style.getPropertyValue(prop) : el.style[prop] || "") : ""),
});

global.window = {
  document: mockDoc,
  getComputedStyle: global.getComputedStyle,
  matchMedia: () => ({ matches: false, addEventListener: () => {}, addListener: () => {} }),
  addEventListener: () => {},
  removeEventListener: () => {},
  location: { hash: "" },
};
global.document = mockDoc;

// Load real GSAP
const gsapModule = require("../static/vendor/gsap/gsap.min.js");
const gsap = gsapModule.gsap || gsapModule;
global.gsap = gsap;

// Assemble mock DOM hierarchy for CSV batch results
const container = mockDoc.register(new MockElement("div", "batch-results-container"));

const batchKpis = mockDoc.register(new MockElement("div", "batch-kpis"));
for (let i = 0; i < 4; i++) {
  const card = new MockElement("div", "", "card kpi");
  batchKpis.appendChild(card);
}
container.appendChild(batchKpis);

const kpiAnalyzed = mockDoc.register(new MockElement("span", "batch-kpi-analyzed"));
const kpiDuplicates = mockDoc.register(new MockElement("span", "batch-kpi-duplicates"));
const kpiMean = mockDoc.register(new MockElement("span", "batch-kpi-mean"));
const kpiThreshold = mockDoc.register(new MockElement("span", "batch-kpi-threshold"));
const kpiHigher = mockDoc.register(new MockElement("span", "batch-kpi-higher"));
const kpiHigherPct = mockDoc.register(new MockElement("span", "batch-kpi-higher-pct"));

const histCard = new MockElement("div", "", "card");
const histSvg = mockDoc.register(new MockElement("svg", "batch-histogram-svg"));
histCard.appendChild(histSvg);
container.appendChild(histCard);

const donutCard = new MockElement("div", "", "card");
const batchDonut = mockDoc.register(new MockElement("div", "batch-donut"));
donutCard.appendChild(batchDonut);
container.appendChild(donutCard);

const donutCenterCount = mockDoc.register(new MockElement("span", "batch-donut-center-count"));
const donutLo = mockDoc.register(new MockElement("span", "batch-donut-lo"));
const donutBo = mockDoc.register(new MockElement("span", "batch-donut-bo"));
const donutHi = mockDoc.register(new MockElement("span", "batch-donut-hi"));

const tableCard = new MockElement("div", "", "card");
const batchResultsTable = mockDoc.register(new MockElement("table", "batch-results-table"));
const tbody = mockDoc.register(new MockElement("tbody", "batch-results-tbody"));
batchResultsTable.appendChild(tbody);
tableCard.appendChild(batchResultsTable);
container.appendChild(tableCard);

const highestCard = mockDoc.register(new MockElement("div", "batch-highest-scoring-card", "card"));
const highestList = mockDoc.register(new MockElement("div", "batch-highest-scoring-list"));
highestCard.appendChild(highestList);
container.appendChild(highestCard);

// Require app.js
const app = require("../static/app.js");
const {
  animateCsvAnalysis,
  abortCsvAnimation,
  abortActiveAnalyses,
  setupDonutSweep,
  addDonutCenterAnimation,
  executeMultipleAnalysis,
  animateMultipleAnalysis,
  computeBatchDonut,
  computeSingleDonut,
  renderDonutSvgString,
} = app;

assert.strictEqual(typeof animateCsvAnalysis, "function", "animateCsvAnalysis must be exported");
assert.strictEqual(typeof abortCsvAnimation, "function", "abortCsvAnimation must be exported");
assert.strictEqual(typeof setupDonutSweep, "function", "setupDonutSweep must be exported");
assert.strictEqual(typeof addDonutCenterAnimation, "function", "addDonutCenterAnimation must be exported");
assert.strictEqual(typeof animateMultipleAnalysis, "function", "animateMultipleAnalysis must be exported");

console.log("Running Phase 3 Round 3 CSV Animation Interruption & Snapshots Test...\n");

function setTableAndReviews(rowCount = 3, rvCount = 2) {
  tbody.children = [];
  for (let i = 0; i < rowCount; i++) {
    const tr = new MockElement("tr");
    const td = new MockElement("td");
    td.textContent = `Row ${i + 1}`;
    tr.appendChild(td);
    tbody.appendChild(tr);
  }

  highestList.children = [];
  for (let i = 0; i < rvCount; i++) {
    const rv = new MockElement("div", "", "rv");
    rv.textContent = `Review sample ${i + 1}`;
    highestList.appendChild(rv);
  }
}

// Helper to populate histogram DOM
function setHistogramDom(counts, lo = 0.28, hi = 0.67, thresh = 0.53) {
  histSvg.children = [];

  const band = new MockElement("rect");
  band.setAttribute("fill", "#eef0f6");
  histSvg.appendChild(band);

  const threshLine = new MockElement("line");
  threshLine.setAttribute("stroke-dasharray", "4 4");
  histSvg.appendChild(threshLine);

  const threshText = new MockElement("text");
  threshText.textContent = `Threshold ${thresh.toFixed(2)}`;
  histSvg.appendChild(threshText);

  const bandText = new MockElement("text");
  bandText.textContent = `Borderline band ${lo.toFixed(2)} \u2013 ${hi.toFixed(2)}`;
  histSvg.appendChild(bandText);

  counts.forEach((cnt) => {
    const bar = new MockElement("rect");
    bar.setAttribute("width", "54");
    histSvg.appendChild(bar);

    const txt = new MockElement("text");
    txt.textContent = String(cnt);
    histSvg.appendChild(txt);
  });
}

// -------------------------------------------------------------
// STEP 1: Render values for Analysis A and start animation A
// -------------------------------------------------------------
console.log("Step 1: Setting up Analysis A...");

kpiAnalyzed.textContent = "10";
kpiDuplicates.textContent = "0 duplicates removed";
kpiMean.textContent = "0.25";
kpiThreshold.textContent = "Threshold 0.53";
kpiHigher.textContent = "1 of 10";
kpiHigherPct.textContent = "10.0% of reviews";

batchDonut.style.background = "conic-gradient(#0a2cf5 0 80.00%, #4b5563 80.00% 90.00%, #f2705e 90.00% 100%)";
donutCenterCount.textContent = "10";
donutLo.textContent = "8 (80.0%)";
donutBo.textContent = "1 (10.0%)";
donutHi.textContent = "1 (10.0%)";

setHistogramDom([8, 1, 1]);
setTableAndReviews(2, 1);

// Trigger Animation A
animateCsvAnalysis({
  analyzedCount: 10,
  lowerCount: 8,
  borderlineCount: 1,
  higherCount: 1,
  threshold: 0.53,
  duplicatesRemoved: 0,
  meanScore: 0.25,
  scores: [0.1, 0.2, 0.5],
  borderlineBand: { lo: 0.28, hi: 0.67 },
});

// Verify Animation A zeroed the text fields
assert.strictEqual(kpiAnalyzed.textContent, "0", "A should zero analyzed count");
assert.strictEqual(donutCenterCount.textContent, "0", "A should zero donut center");
assert.strictEqual(batchDonut.style.background, "conic-gradient(#eeeeee 0% 100%)", "A should zero donut background");

// -------------------------------------------------------------
// STEP 2: Before A finishes, render NEW values for Analysis B
// (Simulating batch-csv.js synchronous DOM updates upon fetch resolution)
// -------------------------------------------------------------
console.log("Step 2: Analysis B finishes while A is still animating; updating DOM to B...");

const expectedB = {
  analyzed: "50",
  duplicates: "3 duplicates removed",
  mean: "0.78",
  threshold: "Threshold 0.53",
  higher: "42 of 50",
  higherPct: "84.0% of reviews",
  donutCenter: "50",
  donutLo: "5 (10.0%)",
  donutBo: "3 (6.0%)",
  donutHi: "42 (84.0%)",
  donutBg: "conic-gradient(#0a2cf5 0 10.00%, #4b5563 10.00% 16.00%, #f2705e 16.00% 100%)",
  counts: [5, 3, 42],
};

kpiAnalyzed.textContent = expectedB.analyzed;
kpiDuplicates.textContent = expectedB.duplicates;
kpiMean.textContent = expectedB.mean;
kpiThreshold.textContent = expectedB.threshold;
kpiHigher.textContent = expectedB.higher;
kpiHigherPct.textContent = expectedB.higherPct;

batchDonut.style.background = expectedB.donutBg;
donutCenterCount.textContent = expectedB.donutCenter;
donutLo.textContent = expectedB.donutLo;
donutBo.textContent = expectedB.donutBo;
donutHi.textContent = expectedB.donutHi;

setHistogramDom(expectedB.counts);
setTableAndReviews(5, 3);

// When animateCsvAnalysis(B) starts, it calls abortCsvAnimation({ restore: false })
// to kill A and clear A's in-flight inline styles without touching B's rendered values.
// We capture preAnimationBHtml after clearing A's in-flight styles to represent the pre-animation B markup.
abortCsvAnimation({ restore: false });
const preAnimationBHtml = container.innerHTML;

// -------------------------------------------------------------
// STEP 3: Start Animation B
// -------------------------------------------------------------
console.log("Step 3: Triggering Animation B...");

animateCsvAnalysis({
  analyzedCount: 50,
  lowerCount: 5,
  borderlineCount: 3,
  higherCount: 42,
  threshold: 0.53,
  duplicatesRemoved: 3,
  meanScore: 0.78,
  scores: [0.7, 0.8, 0.9],
  borderlineBand: { lo: 0.28, hi: 0.67 },
});

// Complete Animation B
console.log("Step 4: Completing Animation B...");
gsap.globalTimeline.progress(1);

// -------------------------------------------------------------
// STEP 4: Assertions
// -------------------------------------------------------------
console.log("Step 5: Verifying all assertions against B's expected values...");

// 1. KPIs match B verbatim
assert.strictEqual(kpiAnalyzed.textContent, expectedB.analyzed, "KPI Analyzed must equal B's value (50)");
assert.strictEqual(kpiDuplicates.textContent, expectedB.duplicates, "KPI Duplicates must equal B's value");
assert.strictEqual(kpiMean.textContent, expectedB.mean, "KPI Mean must equal B's value (0.78)");
assert.strictEqual(kpiThreshold.textContent, expectedB.threshold, "KPI Threshold must equal B's value");
assert.strictEqual(kpiHigher.textContent, expectedB.higher, "KPI Higher must equal B's value (42 of 50)");
assert.strictEqual(kpiHigherPct.textContent, expectedB.higherPct, "KPI Higher % must equal B's value (84.0% of reviews)");

// 2. Donut center & legends match B verbatim
assert.strictEqual(donutCenterCount.textContent, expectedB.donutCenter, "Donut center must equal B's value (50)");
assert.strictEqual(donutLo.textContent, expectedB.donutLo, "Donut Lo legend must equal B's value");
assert.strictEqual(donutBo.textContent, expectedB.donutBo, "Donut Bo legend must equal B's value");
assert.strictEqual(donutHi.textContent, expectedB.donutHi, "Donut Hi legend must equal B's value");

// 3. Donut background matches B's background
assert.strictEqual(batchDonut.style.background, expectedB.donutBg, "Donut background must equal B's gradient");

// 4. Bar labels match B
const barLabels = histSvg.querySelectorAll("text");
const countLabels = Array.from(barLabels).filter(t => !t.textContent.includes("Threshold") && !t.textContent.includes("Borderline"));
assert.strictEqual(countLabels.length, 3, "Must have 3 bar count labels");
assert.strictEqual(countLabels[0].textContent, "5", "Bar 0 count must equal 5");
assert.strictEqual(countLabels[1].textContent, "3", "Bar 1 count must equal 3");
assert.strictEqual(countLabels[2].textContent, "42", "Bar 2 count must equal 42");

// 5. Container innerHTML exactly matches preAnimationBHtml
assert.strictEqual(container.innerHTML, preAnimationBHtml, "Container innerHTML must match pre-animation B markup exactly");

// 6. Test reduced-motion path: ensure abortCsvAnimation({restore:false}) kills previous running animation
console.log("Step 6: Testing reduced-motion early return abort behavior...");
kpiAnalyzed.textContent = "100";
animateCsvAnalysis({
  analyzedCount: 100,
  lowerCount: 10,
  borderlineCount: 10,
  higherCount: 80,
  threshold: 0.53,
  duplicatesRemoved: 0,
  meanScore: 0.8,
  scores: [],
  borderlineBand: { lo: 0.28, hi: 0.67 },
});
// Now simulate reduced motion setting
global.window.matchMedia = () => ({ matches: true, addEventListener: () => {}, addListener: () => {} });
// Change DOM to C
kpiAnalyzed.textContent = "200";
animateCsvAnalysis({
  analyzedCount: 200,
  lowerCount: 20,
  borderlineCount: 20,
  higherCount: 160,
  threshold: 0.53,
  duplicatesRemoved: 0,
  meanScore: 0.8,
  scores: [],
  borderlineBand: { lo: 0.28, hi: 0.67 },
});
// When reduced motion early return runs with restore:false, it must NOT restore 100 over 200
assert.strictEqual(kpiAnalyzed.textContent, "200", "Reduced motion early return must not overwrite DOM with stale snapshots");
// And advancing timeline does nothing because previous timeline was killed
gsap.globalTimeline.progress(1);
assert.strictEqual(kpiAnalyzed.textContent, "200", "Older timeline was killed and cannot keep animating or overwrite 200");

console.log("\nALL CSV ANIMATION INTERRUPTION & DOM MATCH TESTS PASSED CLEANLY!\n");

// -------------------------------------------------------------
// PART 2: Multiple Reviews Donut Center Count & SVG Parity
// -------------------------------------------------------------
console.log("--- Testing Multiple Reviews Donut Center Count & SVG Parity ---");
global.window.matchMedia = () => ({ matches: false, addEventListener: () => {}, addListener: () => {} });

// Register Multiple reviews elements in mock DOM
const multipleDonutPane = mockDoc.register(new MockElement("div", "multiple-donut-pane"));
const multipleKpis = mockDoc.register(new MockElement("div", "multiple-kpis"));
for (let i = 0; i < 4; i++) {
  multipleKpis.appendChild(new MockElement("div", "", "card kpi"));
}
const multipleKpiAnalyzed = mockDoc.register(new MockElement("span", "multiple-kpi-analyzed"));
const multipleKpiDuplicates = mockDoc.register(new MockElement("span", "multiple-kpi-duplicates"));
const multipleKpiMean = mockDoc.register(new MockElement("span", "multiple-kpi-mean"));
const multipleKpiThreshold = mockDoc.register(new MockElement("span", "multiple-kpi-threshold"));
const multipleKpiHigher = mockDoc.register(new MockElement("span", "multiple-kpi-higher"));
const multipleKpiHigherPct = mockDoc.register(new MockElement("span", "multiple-kpi-higher-pct"));

const multipleVerdictCard = mockDoc.register(new MockElement("div", "multiple-verdict-card", "card"));
const multipleVerdictLoCount = mockDoc.register(new MockElement("span", "multiple-verdict-lo-count"));
const multipleVerdictLoPct = mockDoc.register(new MockElement("span", "multiple-verdict-lo-pct"));
const multipleVerdictBoCount = mockDoc.register(new MockElement("span", "multiple-verdict-bo-count"));
const multipleVerdictBoPct = mockDoc.register(new MockElement("span", "multiple-verdict-bo-pct"));
const multipleVerdictHiCount = mockDoc.register(new MockElement("span", "multiple-verdict-hi-count"));
const multipleVerdictHiPct = mockDoc.register(new MockElement("span", "multiple-verdict-hi-pct"));

const multipleResultsCard = mockDoc.register(new MockElement("div", "multiple-results-card", "card"));
const multipleResultsTable = mockDoc.register(new MockElement("table", "multiple-results-table"));
const multipleResultsTbody = mockDoc.register(new MockElement("tbody", "multiple-results-tbody"));
multipleResultsCard.appendChild(multipleResultsTable);
multipleResultsTable.appendChild(multipleResultsTbody);

// 1. Initial Render with total: 8
const batchDonutData8 = computeBatchDonut({
  total: 8,
  counts: { lower: 5, borderline: 2, higher: 1 },
});
multipleDonutPane.innerHTML = renderDonutSvgString(batchDonutData8);
const multipleDonutSvg = multipleDonutPane.querySelector("svg");
assert.ok(multipleDonutSvg, "Multiple donut SVG must exist");

const preAnimationSvgHtml8 = multipleDonutSvg.outerHTML;

// Check texts before animation starts
const textsBefore = multipleDonutSvg.querySelectorAll("text");
assert.strictEqual(textsBefore.length, 2, "Must have 2 center texts");
assert.strictEqual(textsBefore[0].textContent, "8", "First text must be 8");
assert.strictEqual(textsBefore[1].textContent, "reviews", "Second text must be reviews");

// 2. Start Animation for 8 reviews
animateMultipleAnalysis({
  analyzedCount: 8,
  duplicatesRemoved: 0,
  lowerCount: 5,
  boCount: 2,
  hiCount: 1,
  meanScore: 0.35,
  threshold: 0.53,
  loPct: 63,
  boPct: 25,
  hiPct: 13,
  targetHigherPct: 13,
});

// Immediately after starting: center number is zeroed and visible; sub-label is hidden
assert.strictEqual(textsBefore[0].textContent, "0", "Center number must start at 0");
assert.strictEqual(textsBefore[1].style.visibility, "hidden", "Sub-label must be hidden initially");

// 3. Advance to mid-sweep
gsap.globalTimeline.time(gsap.globalTimeline.time() + 0.5);
const midVal1 = parseInt(textsBefore[0].textContent, 10);
assert.ok(midVal1 >= 0 && midVal1 <= 8, `Center count at mid-sweep must be between 0 and 8 (was ${midVal1})`);

// Advance further
gsap.globalTimeline.time(gsap.globalTimeline.time() + 0.3);
const midVal2 = parseInt(textsBefore[0].textContent, 10);
assert.ok(midVal2 >= midVal1 && midVal2 <= 8, `Center count must be increasing (midVal1=${midVal1}, midVal2=${midVal2})`);
assert.notStrictEqual(textsBefore[1].style.visibility, "hidden", "Sub-label must have faded in during sweep");

// 4. Advance to completion
gsap.globalTimeline.progress(1);
assert.strictEqual(textsBefore[0].textContent, "8", "Center count must settle on 8 exactly");
assert.strictEqual(textsBefore[1].textContent, "reviews", "Center sub-label must be reviews");
assert.strictEqual(multipleDonutSvg.outerHTML, preAnimationSvgHtml8, "Final donut SVG outerHTML must be identical to pre-animation SVG");

console.log("✔ Multiple reviews donut center count-up & SVG parity passed.");

// 5. Test Interruption: start A (10 reviews), then before it completes start B (25 reviews)
console.log("Testing Multiple reviews animation interruption...");
const batchDonutData10 = computeBatchDonut({
  total: 10,
  counts: { lower: 7, borderline: 2, higher: 1 },
});
multipleDonutPane.innerHTML = renderDonutSvgString(batchDonutData10);
animateMultipleAnalysis({
  analyzedCount: 10,
  duplicatesRemoved: 0,
  lowerCount: 7,
  boCount: 2,
  hiCount: 1,
  meanScore: 0.40,
  threshold: 0.53,
  loPct: 70,
  boPct: 20,
  hiPct: 10,
  targetHigherPct: 10,
});

// Advance slightly so it's in flight
gsap.globalTimeline.time(gsap.globalTimeline.time() + 0.3);

// Now new analysis B arrives with total 25
const batchDonutData25 = computeBatchDonut({
  total: 25,
  counts: { lower: 15, borderline: 5, higher: 5 },
});
multipleDonutPane.innerHTML = renderDonutSvgString(batchDonutData25);
const svg25 = multipleDonutPane.querySelector("svg");
const preAnimationSvgHtml25 = svg25.outerHTML;

animateMultipleAnalysis({
  analyzedCount: 25,
  duplicatesRemoved: 1,
  lowerCount: 15,
  boCount: 5,
  hiCount: 5,
  meanScore: 0.45,
  threshold: 0.53,
  loPct: 60,
  boPct: 20,
  hiPct: 20,
  targetHigherPct: 20,
});

// Complete B
gsap.globalTimeline.progress(1);

const texts25 = svg25.querySelectorAll("text");
assert.strictEqual(texts25[0].textContent, "25", "Interrupted run followed by new one ends on new total (25)");
assert.strictEqual(texts25[1].textContent, "reviews", "Sub-label ends on reviews");
assert.strictEqual(svg25.outerHTML, preAnimationSvgHtml25, "SVG outerHTML must match pre-animation B markup exactly");

console.log("✔ Multiple reviews animation interruption passed.");

// 6. Test Single Review Donut Behavior
console.log("Testing Single Review Donut center behavior (numeric vs borderline)...");
// Case 1: Non-borderline (82%)
const singleDonutData82 = computeSingleDonut({
  probabilityCg: 0.82,
  classification: "higher",
});
const singleSvg82 = parseSvgStringToMockElement(renderDonutSvgString(singleDonutData82));
const preSvgHtml82 = singleSvg82.outerHTML;

const sweep82 = setupDonutSweep(singleSvg82, gsap, { countCenter: true });
assert.strictEqual(sweep82.canCountCenter, true, "82% matches numeric pattern, canCountCenter must be true");
assert.strictEqual(singleSvg82.querySelectorAll("text")[0].textContent, "0%", "Initial center text must be zeroed to 0%");

const tl82 = gsap.timeline();
addDonutCenterAnimation(tl82, sweep82, "start+=0.2");
tl82.time(0.5);
const midVal82 = parseInt(singleSvg82.querySelectorAll("text")[0].textContent, 10);
assert.ok(midVal82 >= 0 && midVal82 <= 82, "Mid-animation value must be between 0 and 82");
tl82.progress(1);
sweep82.cleanup();
assert.strictEqual(singleSvg82.querySelectorAll("text")[0].textContent, "82%", "Final value must be restored to 82%");
assert.strictEqual(singleSvg82.outerHTML, preSvgHtml82, "Single review 82% SVG outerHTML must be identical to pre-animation SVG");

// Case 2: Borderline ("Borderline")
const singleDonutDataBo = computeSingleDonut({
  probabilityCg: 0.50,
  classification: "borderline",
});
const singleSvgBo = parseSvgStringToMockElement(renderDonutSvgString(singleDonutDataBo));
const preSvgHtmlBo = singleSvgBo.outerHTML;

const sweepBo = setupDonutSweep(singleSvgBo, gsap, { countCenter: true });
assert.strictEqual(sweepBo.canCountCenter, false, "Borderline is non-numeric, canCountCenter must be false");
assert.strictEqual(singleSvgBo.querySelectorAll("text")[0].textContent, "Borderline", "Borderline text must NOT be zeroed");
assert.strictEqual(singleSvgBo.querySelectorAll("text")[0].style.visibility, "hidden", "Borderline text must be hidden initially");

const tlBo = gsap.timeline();
addDonutCenterAnimation(tlBo, sweepBo, "start+=0.2");
tlBo.progress(1);
sweepBo.cleanup();
assert.strictEqual(singleSvgBo.querySelectorAll("text")[0].textContent, "Borderline", "Borderline text must equal Borderline on complete");
assert.strictEqual(singleSvgBo.outerHTML, preSvgHtmlBo, "Single review Borderline SVG outerHTML must be identical to pre-animation SVG");

console.log("✔ Single review donut center behavior passed.\n");

// 7. Test abortActiveAnalyses aborts running CSV animation and restores snapshots
console.log("Testing abortActiveAnalyses aborts running CSV animation...");
setHistogramDom([5, 3, 2]);
setTableAndReviews(2, 2);
kpiAnalyzed.textContent = "10";
kpiDuplicates.textContent = "0 duplicates removed";
kpiMean.textContent = "0.45";
kpiThreshold.textContent = "0.53";
kpiHigher.textContent = "2";
kpiHigherPct.textContent = "20%";

animateCsvAnalysis({
  analyzedCount: 10,
  lowerCount: 5,
  borderlineCount: 3,
  higherCount: 2,
  threshold: 0.53,
  duplicatesRemoved: 0,
  meanScore: 0.45,
  scores: [0.1, 0.2, 0.45, 0.8, 0.9],
  borderlineBand: { lo: 0.28, hi: 0.67 },
});

// While running mid-animation (e.g. at progress 0.2):
gsap.globalTimeline.time(0.2);
assert.notStrictEqual(highestCard.style.opacity, "", "During animation, elements have active opacity style");

// Navigation away triggers abortActiveAnalyses()
abortActiveAnalyses();

// Verify that the animation was aborted and all snapshots and props restored:
assert.strictEqual(highestCard.style.opacity, "", "Opacity must be cleared after abortActiveAnalyses");
assert.strictEqual(highestCard.style.transform, "", "Transform must be cleared after abortActiveAnalyses");
assert.strictEqual(kpiAnalyzed.textContent, "10", "KPI analyzed text must equal pre-animation snapshot value");
assert.strictEqual(kpiDuplicates.textContent, "0 duplicates removed", "KPI duplicates must equal snapshot");
assert.strictEqual(kpiMean.textContent, "0.45", "KPI mean must equal snapshot");
assert.strictEqual(kpiHigher.textContent, "2", "KPI higher must equal snapshot");
console.log("✔ abortActiveAnalyses aborted CSV animation and restored pre-animation state.\n");

console.log("ALL UNIT TESTS PASSED CLEANLY!");
process.exit(0);
