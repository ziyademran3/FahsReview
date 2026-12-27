// tests/test_results_ui.js
// Unit tests for Donut math, edge cases, borderline display, table sorting+filtering,
// real DOM row building protection, and byte-identical CSV export against main baseline.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
  DONUT_RADIUS,
  DONUT_CIRCUMFERENCE,
  computeSingleDonut,
  computeBatchDonut,
  computeScaleLayout,
  resolveModelParams,
  renderDonutSvgString,
  createResultTableRow,
  serializeMultipleBatchCsv,
  escapeHtml,
} = require("../static/app.js");
const {
  renderBehavioralSignalsCard,
  mapSignalStatusText,
  formatCsvRowList,
  buildPriorityRowMap,
  buildSmartBatchSummary,
} = require("../static/batch-csv.js");
const { escapeCsvField } = require("../static/csv-utils.js");

console.log("Running Results UI Redesign Unit Tests...\n");

// -------------------------------------------------------------
// Test Suite 1: Single Review Donut Math & API Classification Sync
// -------------------------------------------------------------
console.log("Suite 1: Single-review donut math & API classification sync");

{
  // 1.1 Lower score (dominant OR): score 0.17
  const lowerResult = computeSingleDonut({
    probabilityCg: 0.17,
    classification: "lower",
    borderlineBand: { lo: 0.28, hi: 0.67 },
    threshold: 0.53,
  });
  assert.strictEqual(lowerResult.centerMain, "83%");
  assert.strictEqual(lowerResult.centerSub, "Original");
  assert.strictEqual(lowerResult.centerIsBorderline, false);
  assert.strictEqual(lowerResult.slices.length, 2);
  const sumLen = lowerResult.slices.reduce((acc, s) => acc + s.length, 0);
  assert.ok(Math.abs(sumLen - DONUT_CIRCUMFERENCE) < 0.01, "Slice lengths must sum to circumference");
  assert.strictEqual(lowerResult.slices[0].dashoffset, "0");
  assert.strictEqual(lowerResult.slices[1].dashoffset, String(-lowerResult.slices[0].length));
}

{
  // 1.2 Higher score (dominant CG): score 0.82
  const higherResult = computeSingleDonut({
    probabilityCg: 0.82,
    classification: "higher",
    borderlineBand: { lo: 0.28, hi: 0.67 },
    threshold: 0.53,
  });
  assert.strictEqual(higherResult.centerMain, "82%");
  assert.strictEqual(higherResult.centerSub, "AI-generated");
  assert.strictEqual(higherResult.centerIsBorderline, false);
  assert.strictEqual(higherResult.slices.length, 2);
}

{
  // 1.3 Borderline score (must NOT look conclusive; shows "Borderline" and "Check manually")
  const borderlineResult = computeSingleDonut({
    probabilityCg: 0.45,
    classification: "borderline",
    borderlineBand: { lo: 0.28, hi: 0.67 },
    threshold: 0.53,
  });
  assert.strictEqual(borderlineResult.centerMain, "Borderline", "Center must show Borderline");
  assert.strictEqual(borderlineResult.centerSub, "Check manually", "Center subtext must show Check manually");
  assert.strictEqual(borderlineResult.centerIsBorderline, true);
  // Slices must still reflect the actual probability split (55% OR, 45% CG)
  assert.strictEqual(borderlineResult.slices.length, 2);
  assert.strictEqual(borderlineResult.slices[0].pct, 55);
  assert.strictEqual(borderlineResult.slices[1].pct, 45);
}

{
  // 1.4 Exact boundaries check: 0.28 and 0.67 must use API classification
  // Boundary 0.28: API classifies as borderline
  const boundaryLo = computeSingleDonut({
    probabilityCg: 0.28,
    classification: "borderline",
    borderlineBand: { lo: 0.28, hi: 0.67 },
    threshold: 0.53,
  });
  assert.strictEqual(boundaryLo.centerMain, "Borderline", "Score 0.28 with API borderline must show Borderline");
  assert.strictEqual(boundaryLo.centerIsBorderline, true);

  // Boundary 0.67: API classifies as borderline
  const boundaryHi = computeSingleDonut({
    probabilityCg: 0.67,
    classification: "borderline",
    borderlineBand: { lo: 0.28, hi: 0.67 },
    threshold: 0.53,
  });
  assert.strictEqual(boundaryHi.centerMain, "Borderline", "Score 0.67 with API borderline must show Borderline");
  assert.strictEqual(boundaryHi.centerIsBorderline, true);

  // Just below boundary: 0.2799 -> Lower
  const justBelow = computeSingleDonut({
    probabilityCg: 0.2799,
    classification: "lower",
    borderlineBand: { lo: 0.28, hi: 0.67 },
    threshold: 0.53,
  });
  assert.strictEqual(justBelow.centerMain, "72%");
  assert.strictEqual(justBelow.centerSub, "Original");

  // Just above boundary: 0.6701 -> Higher
  const justAbove = computeSingleDonut({
    probabilityCg: 0.6701,
    classification: "higher",
    borderlineBand: { lo: 0.28, hi: 0.67 },
    threshold: 0.53,
  });
  assert.strictEqual(justAbove.centerMain, "67%");
  assert.strictEqual(justAbove.centerSub, "AI-generated");
}

{
  // 1.5 Single review 100% OR (score 0.0) -> Single clean circle, no dasharray gap
  const fullOr = computeSingleDonut({
    probabilityCg: 0.0,
    classification: "lower",
  });
  assert.strictEqual(fullOr.slices.length, 1);
  assert.strictEqual(fullOr.slices[0].isFull, true);
  assert.strictEqual(fullOr.slices[0].color, "#0a2cf5");
  assert.strictEqual(fullOr.centerMain, "100%");
  assert.strictEqual(fullOr.centerSub, "Original");
  const svg = renderDonutSvgString(fullOr);
  assert.ok(!svg.includes("stroke-dasharray"), "100% single slice should not use dasharray");
}

{
  // 1.6 Single review 100% CG (score 1.0) -> Single clean circle
  const fullCg = computeSingleDonut({
    probabilityCg: 1.0,
    classification: "higher",
  });
  assert.strictEqual(fullCg.slices.length, 1);
  assert.strictEqual(fullCg.slices[0].isFull, true);
  assert.strictEqual(fullCg.slices[0].color, "#f2705e");
  assert.strictEqual(fullCg.centerMain, "100%");
  assert.strictEqual(fullCg.centerSub, "AI-generated");
  const svg = renderDonutSvgString(fullCg);
  assert.ok(!svg.includes("stroke-dasharray"), "100% single slice should not use dasharray");
}

{
  // 1.7 Donut seam & arc edge values: 0%, 1%, 25%, 50%, 75%, 99%, 100%
  // Verifies clean meeting at top and bottom with no gap, no overlap, and single arc for 0% and 100%
  const edgeCases = [
    { pct: 0, score: 0.0, expectedArcs: 1, expectedColor: "#0a2cf5", expectedMain: "100%", expectedSub: "Original", hasDash: false },
    { pct: 1, score: 0.01, expectedArcs: 2, expectedOrPct: 99, expectedCgPct: 1, hasDash: true },
    { pct: 25, score: 0.25, expectedArcs: 2, expectedOrPct: 75, expectedCgPct: 25, hasDash: true },
    { pct: 50, score: 0.50, expectedArcs: 2, expectedOrPct: 50, expectedCgPct: 50, hasDash: true },
    { pct: 75, score: 0.75, expectedArcs: 2, expectedOrPct: 25, expectedCgPct: 75, hasDash: true },
    { pct: 99, score: 0.99, expectedArcs: 2, expectedOrPct: 1, expectedCgPct: 99, hasDash: true },
    { pct: 100, score: 1.0, expectedArcs: 1, expectedColor: "#f2705e", expectedMain: "100%", expectedSub: "AI-generated", hasDash: false },
  ];

  edgeCases.forEach(({ pct, score, expectedArcs, expectedColor, expectedMain, expectedSub, expectedOrPct, expectedCgPct, hasDash }) => {
    const classification = score < 0.28 ? "lower" : (score <= 0.67 ? "borderline" : "higher");
    const result = computeSingleDonut({
      probabilityCg: score,
      classification,
      borderlineBand: { lo: 0.28, hi: 0.67 },
      threshold: 0.53,
    });

    if (expectedArcs === 1) {
      assert.strictEqual(result.slices.length, 1, `Edge case ${pct}% must have exactly 1 slice`);
      assert.strictEqual(result.slices[0].isFull, true, `Edge case ${pct}% slice must be isFull`);
      assert.strictEqual(result.slices[0].color, expectedColor, `Edge case ${pct}% color mismatch`);
      assert.strictEqual(result.centerMain, expectedMain, `Edge case ${pct}% centerMain mismatch`);
      assert.strictEqual(result.centerSub, expectedSub, `Edge case ${pct}% centerSub mismatch`);
      const svgStr = renderDonutSvgString(result);
      assert.ok(!svgStr.includes("stroke-dasharray"), `Edge case ${pct}% must not use dasharray`);
      assert.ok(svgStr.includes(`stroke="${expectedColor}"`), `Edge case ${pct}% SVG must contain stroke color`);
    } else {
      assert.strictEqual(result.slices.length, 2, `Edge case ${pct}% must have 2 slices`);
      assert.strictEqual(result.slices[0].isFull, false);
      assert.strictEqual(result.slices[1].isFull, false);
      assert.strictEqual(result.slices[0].pct, expectedOrPct, `Edge case ${pct}% OR pct mismatch`);
      assert.strictEqual(result.slices[1].pct, expectedCgPct, `Edge case ${pct}% CG pct mismatch`);
      const sumLen = result.slices.reduce((acc, s) => acc + s.length, 0);
      assert.ok(Math.abs(sumLen - DONUT_CIRCUMFERENCE) < 0.01, `Edge case ${pct}% lengths must sum to circumference`);
      const svgStr = renderDonutSvgString(result);
      assert.ok(svgStr.includes("stroke=\"#0a2cf5\""), `Edge case ${pct}% must contain OR blue stroke`);
      assert.ok(svgStr.includes("stroke=\"#f2705e\""), `Edge case ${pct}% must contain CG coral stroke`);
      assert.ok(svgStr.includes("stroke-linecap=\"butt\""), `Edge case ${pct}% must specify butt cap`);
    }
  });
}

{
  // 1.7 Donut Center Label Chord Margin Check for Every Classification & Donut Variant
  // Inner radius = DONUT_RADIUS - DONUT_STROKE_WIDTH/2 (49px).
  // Margin >= 6px per side => estimated text width (fontSize * 0.6 * chars) < chord - 12px.
  const verifySvgTextMargins = (svgStr, desc) => {
    const DONUT_STROKE_WIDTH = 22;
    const rInner = DONUT_RADIUS - DONUT_STROKE_WIDTH / 2; // 49
    const center = DONUT_RADIUS + DONUT_STROKE_WIDTH; // 82
    const textMatches = Array.from(svgStr.matchAll(/<text([^>]*)>([^<]+)<\/text>/g));
    assert.ok(textMatches.length >= 2, `${desc}: must have at least 2 text elements`);

    textMatches.forEach((m) => {
      const attrs = m[1];
      const text = m[2].trim();
      const yVal = parseFloat(attrs.match(/y="([^"]+)"/)[1]);
      const fontSize = parseFloat(attrs.match(/font-size="([^"]+)"/)[1]);
      const dy = yVal - center;
      assert.ok(Math.abs(dy) < rInner, `${desc}: y=${yVal} must be inside inner radius ${rInner}`);

      const chord = 2 * Math.sqrt(rInner * rInner - dy * dy);
      const maxAllowed = chord - 12; // 6px on each side
      const estWidth = fontSize * 0.6 * text.length;
      assert.ok(
        estWidth < maxAllowed,
        `${desc}: text "${text}" (len ${text.length}, size ${fontSize}, y ${yVal}) est width ${estWidth.toFixed(2)}px >= max allowed ${maxAllowed.toFixed(2)}px (chord ${chord.toFixed(2)}px)`
      );
    });
  };

  const variants = [
    { name: "Single Review (Dominant OR)", data: computeSingleDonut({ probabilityCg: 0.17, classification: "lower" }) },
    { name: "Single Review (100% OR)", data: computeSingleDonut({ probabilityCg: 0.0, classification: "lower" }) },
    { name: "Single Review (Dominant CG)", data: computeSingleDonut({ probabilityCg: 0.82, classification: "higher" }) },
    { name: "Single Review (100% CG)", data: computeSingleDonut({ probabilityCg: 1.0, classification: "higher" }) },
    { name: "Single Review (Borderline)", data: computeSingleDonut({ probabilityCg: 0.45, classification: "borderline" }) },
    { name: "Multiple Reviews (1 review)", data: computeBatchDonut({ total: 1, counts: { lower: 1, borderline: 0, higher: 0 } }) },
    { name: "Multiple Reviews (8 reviews)", data: computeBatchDonut({ total: 8, counts: { lower: 4, borderline: 2, higher: 2 } }) },
    { name: "Multiple Reviews (500 reviews)", data: computeBatchDonut({ total: 500, counts: { lower: 250, borderline: 100, higher: 150 } }) },
    { name: "Upload CSV (0 reviews)", data: computeBatchDonut({ total: 0, counts: { lower: 0, borderline: 0, higher: 0 } }) },
    { name: "Upload CSV (30 reviews)", data: computeBatchDonut({ total: 30, counts: { lower: 12, borderline: 6, higher: 12 } }) },
  ];

  variants.forEach(({ name, data }) => {
    const svgStr = renderDonutSvgString(data);
    verifySvgTextMargins(svgStr, name);
  });
}

console.log("  ✔ Suite 1 passed.\n");

// -------------------------------------------------------------
// Test Suite 2: Batch Donut Math, Slices & Edge Cases
// -------------------------------------------------------------
console.log("Suite 2: Batch donut math, slices & edge cases");

{
  // 2.1 Empty batch (0 reviews)
  const emptyBatch = computeBatchDonut({
    total: 0,
    counts: { lower: 0, borderline: 0, higher: 0 },
  });
  assert.strictEqual(emptyBatch.centerMain, "0");
  assert.strictEqual(emptyBatch.centerSub, "reviews");
  assert.strictEqual(emptyBatch.slices.length, 1);
  assert.strictEqual(emptyBatch.slices[0].isEmpty, true);
  assert.strictEqual(emptyBatch.slices[0].color, "#e5e7ef");
  const svg = renderDonutSvgString(emptyBatch);
  assert.ok(svg.includes("stroke=\"#e5e7ef\""));
}

{
  // 2.2 Exactly 1 review (singular "review", 100% segment)
  const singleBatch = computeBatchDonut({
    total: 1,
    counts: { lower: 1, borderline: 0, higher: 0 },
  });
  assert.strictEqual(singleBatch.centerMain, "1");
  assert.strictEqual(singleBatch.centerSub, "review", "Singular 'review' for 1 review");
  assert.strictEqual(singleBatch.slices.length, 1);
  assert.strictEqual(singleBatch.slices[0].isFull, true);
  assert.strictEqual(singleBatch.slices[0].color, "#0a2cf5");
}

{
  // 2.3 100% in one segment (e.g. 5 Lower, 0 Borderline, 0 Higher)
  const allLower = computeBatchDonut({
    total: 5,
    counts: { lower: 5, borderline: 0, higher: 0 },
  });
  assert.strictEqual(allLower.slices.length, 1);
  assert.strictEqual(allLower.slices[0].isFull, true);
  assert.strictEqual(allLower.slices[0].color, "#0a2cf5");
  assert.strictEqual(allLower.centerMain, "5");
  assert.strictEqual(allLower.centerSub, "reviews");
}

{
  // 2.4 Empty segment in batch (2 Lower, 0 Borderline, 3 Higher)
  const emptyBorderline = computeBatchDonut({
    total: 5,
    counts: { lower: 2, borderline: 0, higher: 3 },
  });
  assert.strictEqual(emptyBorderline.slices.length, 2, "Only non-zero segments should have slices");
  assert.strictEqual(emptyBorderline.slices[0].label, "Lower");
  assert.strictEqual(emptyBorderline.slices[1].label, "Higher");
  const sumLen = emptyBorderline.slices.reduce((acc, s) => acc + s.length, 0);
  assert.ok(Math.abs(sumLen - DONUT_CIRCUMFERENCE) < 0.01, "Circumference must be preserved");
}

{
  // 2.5 33/33/33 rounding (counts 1, 1, 1, total 3)
  const threeWay = computeBatchDonut({
    total: 3,
    counts: { lower: 1, borderline: 1, higher: 1 },
  });
  assert.strictEqual(threeWay.slices.length, 3);
  const sumLen = threeWay.slices.reduce((acc, s) => acc + s.length, 0);
  assert.ok(Math.abs(sumLen - DONUT_CIRCUMFERENCE) < 0.0001, "No gaps or overlaps in 33/33/33 split");
}

{
  // 2.6 Target visual reference data: 5 reviews (2 Lower = 40%, 2 Borderline = 40%, 1 Higher = 20%)
  const targetSample = computeBatchDonut({
    total: 5,
    counts: { lower: 2, borderline: 2, higher: 1 },
  });
  assert.strictEqual(targetSample.centerMain, "5");
  assert.strictEqual(targetSample.centerSub, "reviews");
  assert.strictEqual(targetSample.slices.length, 3);
  assert.strictEqual(targetSample.slices[0].pct, 40);
  assert.strictEqual(targetSample.slices[1].pct, 40);
  assert.strictEqual(targetSample.slices[2].pct, 20);
  assert.strictEqual(targetSample.slices[1].color, "#4b5563", "Borderline uses high-contrast slate gray");
  const svg = renderDonutSvgString(targetSample);
  assert.ok(svg.includes("aria-label=\"Batch breakdown chart: 2 Lower (40%), 2 Borderline (40%), 1 Higher (20%) of 5 reviews\""));
}

console.log("  ✔ Suite 2 passed.\n");

// -------------------------------------------------------------
// Test Suite 3: Real DOM Row Building & XSS Protection
// -------------------------------------------------------------
console.log("Suite 3: Real DOM row building & XSS protection");

// Lightweight DOM mock mirroring browser DOM node creation for Node.js
class MockDomNode {
  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.classList = new Set();
    this._textContent = "";
    this._listeners = {};
  }
  setAttribute(name, val) { this.attributes[name] = String(val); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  appendChild(child) { this.children.push(child); return child; }
  addEventListener(type, fn) { this._listeners[type] = fn; }
  get textContent() { return this._textContent; }
  set textContent(val) {
    this.children = [];
    this._textContent = String(val);
  }
  get innerHTML() {
    if (this.children.length > 0) {
      return this.children.map(c => c.outerHTML).join("");
    }
    return String(this._textContent)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }
  get outerHTML() {
    const tag = this.tagName.toLowerCase();
    const attrs = Object.entries(this.attributes)
      .map(([k, v]) => ` ${k}="${String(v).replace(/"/g, '&quot;')}"`)
      .join("");
    return `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
  }
  querySelector(sel) {
    const s = sel.toUpperCase();
    for (const child of this.children) {
      if (child.tagName === s) return child;
      const sub = child.querySelector(sel);
      if (sub) return sub;
    }
    return null;
  }
}

const mockDoc = {
  createElement: (tag) => new MockDomNode(tag),
};

{
  // 3.1 Script injection payload: must execute via REAL createResultTableRow from static/app.js
  const scriptPayload = '<script>alert("XSS")</script>';
  const row = { index: 1, text: scriptPayload, score: 0.85, classification: "higher" };
  const tr = createResultTableRow(row, mockDoc);
  assert.ok(tr, "createResultTableRow must return a table row node");

  assert.strictEqual(tr.querySelector("script"), null, "DOM must not contain <script> elements");
  assert.ok(!tr.outerHTML.includes("<script>"), "outerHTML must not contain executable script tags");
  assert.ok(tr.outerHTML.includes("&lt;script&gt;"), "Tags must be safe encoded text");
}

{
  // 3.2 img onerror payload in DOM review cell
  const imgPayload = '<img src=x onerror=alert(1)>';
  const row = { index: 2, text: imgPayload, score: 0.15, classification: "lower" };
  const tr = createResultTableRow(row, mockDoc);

  assert.strictEqual(tr.querySelector("img"), null, "DOM must not contain <img> elements");
  assert.ok(!tr.outerHTML.includes("<img"), "outerHTML must not contain <img> tags");
  assert.strictEqual(tr.getAttribute("onerror"), null, "Row element must not have onerror attribute");
  const button = tr.children[1].children[0];
  assert.strictEqual(button.getAttribute("onerror"), null, "Button element must not have onerror attribute");
  assert.ok(tr.outerHTML.includes("&lt;img src=x onerror=alert(1)&gt;"), "Markup must be safely HTML escaped");
}

{
  // 3.3 Mixed quotes and HTML attributes injection
  const quotePayload = `" onmouseover="alert('attack')" name='evil'`;
  const row = { index: 3, text: quotePayload, score: 0.45, classification: "borderline" };
  const tr = createResultTableRow(row, mockDoc);
  const button = tr.children[1].children[0];

  assert.strictEqual(button.getAttribute("onmouseover"), null, "Attributes must not be injected from review text");
  assert.strictEqual(button.getAttribute("name"), null, "Injected attributes must not be parsed");
  assert.ok(!tr.outerHTML.match(/<button[^>]*onmouseover/i), "Button tag must not have onmouseover attribute");
  assert.ok(!tr.outerHTML.match(/<button[^>]*name=/i), "Button tag must not have name attribute");
}

console.log("  ✔ Suite 3 passed.\n");

// -------------------------------------------------------------
// Test Suite 4: Sorting and Filtering Together
// -------------------------------------------------------------
console.log("Suite 4: Sorting and filtering together");

{
  const testRows = [
    { index: 1, text: "Review A", score: 0.17, classification: "lower" },
    { index: 2, text: "Review B", score: 0.41, classification: "borderline" },
    { index: 3, text: "Review C", score: 0.82, classification: "higher" },
    { index: 4, text: "Review D", score: 0.09, classification: "lower" },
    { index: 5, text: "Review E", score: 0.55, classification: "borderline" },
  ];

  // Helper simulating table filtering and sorting pipeline from renderMultipleResultsTable
  const filterAndSort = (rows, filter, sortCol, sortAsc) => {
    let result = rows.slice();
    if (filter !== "all") {
      result = result.filter(r => r.classification === filter);
    }
    result.sort((a, b) => {
      let cmp = 0;
      if (sortCol === "index") {
        cmp = a.index - b.index;
      } else if (sortCol === "score" || sortCol === "cg") {
        cmp = a.score - b.score;
      } else if (sortCol === "or") {
        cmp = (1 - a.score) - (1 - b.score);
      } else if (sortCol === "class") {
        cmp = a.classification.localeCompare(b.classification);
      }
      return sortAsc ? cmp : -cmp;
    });
    return result;
  };

  // 4.1 Filter: Lower only
  const lowerOnly = filterAndSort(testRows, "lower", "score", true);
  assert.strictEqual(lowerOnly.length, 2);
  assert.strictEqual(lowerOnly[0].index, 4); // score 0.09
  assert.strictEqual(lowerOnly[1].index, 1); // score 0.17

  // 4.2 Filter: Borderline sorted by score descending
  const boDesc = filterAndSort(testRows, "borderline", "score", false);
  assert.strictEqual(boDesc.length, 2);
  assert.strictEqual(boDesc[0].index, 5); // score 0.55
  assert.strictEqual(boDesc[1].index, 2); // score 0.41

  // 4.3 Filter: All sorted by OR % ascending (meaning score descending)
  const allOrAsc = filterAndSort(testRows, "all", "or", true);
  assert.strictEqual(allOrAsc[0].index, 3); // score 0.82 has lowest OR % (18%)
  assert.strictEqual(allOrAsc[allOrAsc.length - 1].index, 4); // score 0.09 has highest OR % (91%)

  // 4.4 Large batch (500 reviews) sort performance
  const largeBatch = [];
  for (let i = 1; i <= 500; i++) {
    const score = (i % 100) / 100;
    const classification = score < 0.28 ? "lower" : (score <= 0.67 ? "borderline" : "higher");
    largeBatch.push({ index: i, text: `Review ${i} text content`, score, classification });
  }

  const t0 = Date.now();
  const sortedLarge = filterAndSort(largeBatch, "borderline", "score", false);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 50, `Sorting 500 items took ${elapsed}ms, expected < 50ms`);
  assert.ok(sortedLarge.length > 0);
  assert.ok(sortedLarge[0].score >= sortedLarge[sortedLarge.length - 1].score);
}

console.log("  ✔ Suite 4 passed.\n");

// -------------------------------------------------------------
// Test Suite 5: Export CSV Parity Against Golden Fixture from Main
// -------------------------------------------------------------
console.log("Suite 5: Export CSV parity against golden fixture from main");

{
  const sampleBatch = [
    { index: 1, text: "The screen is too slow and battery drains fast.", score: 0.17, classification: "lower" },
    { index: 2, text: 'Great device, "totally recommended" by friends!', score: 0.41, classification: "borderline" },
    { index: 3, text: "Excellent build quality with reliable features.", score: 0.82, classification: "higher" },
    { index: 4, text: "Another review, with comma, and special characters: $100 & 50%.", score: 0.28, classification: "borderline" },
  ];

  // 5.1 Read golden fixture produced by running original code from commit 9190006 on sampleBatch
  const fixturePath = path.join(__dirname, "fixtures", "export_golden.csv");
  assert.ok(fs.existsSync(fixturePath), "Golden fixture tests/fixtures/export_golden.csv must exist");
  const goldenCsv = fs.readFileSync(fixturePath, "utf-8");

  // 5.2 Execute the real export serialization function called by Export CSV button
  const actualCsv = serializeMultipleBatchCsv(sampleBatch);

  // 5.3 Character-by-character and exact line-ending parity (\n, not \r\n)
  assert.strictEqual(actualCsv, goldenCsv, "Export CSV output must match golden fixture from main exactly");
  assert.ok(!actualCsv.includes("\r\n"), "Export CSV must use LF (\\n) line endings matching main");
  assert.ok(actualCsv.includes("\n"), "Export CSV must contain \\n separators");
  assert.ok(!actualCsv.startsWith("\uFEFF"), "Export CSV on multiple reviews must not have BOM, matching main");

  // 5.4 Exact byte buffer comparison
  const goldenBytes = Buffer.from(goldenCsv, "utf-8");
  const actualBytes = Buffer.from(actualCsv, "utf-8");
  assert.strictEqual(actualBytes.length, goldenBytes.length, "Byte lengths must match");
  assert.ok(actualBytes.equals(goldenBytes), "Byte buffer contents must be 100% identical");

  // 5.5 Formula-protection parity between escapeCsvField (csv-utils.js) and serializeMultipleBatchCsv (app.js)
  const formulaPrefixes = ["=", "+", "-", "@", "\t", "\r", "\n"];
  for (const prefix of formulaPrefixes) {
    const sample = `${prefix}payload("q")`;
    const fromCsvUtils = escapeCsvField(sample);
    const fromAppCsv = serializeMultipleBatchCsv([
      { index: 1, text: sample, score: 0.5, classification: "borderline" },
    ]);
    const dataLine = fromAppCsv.split("\n").slice(1).join("\n");
    const prefixToken = "1,";
    const suffixToken = ",0.50,50%,50%,borderline";
    assert.ok(dataLine.startsWith(prefixToken) && dataLine.endsWith(suffixToken), "Unexpected CSV row shape");
    const reviewCell = dataLine.slice(prefixToken.length, dataLine.length - suffixToken.length);
    assert.strictEqual(
      reviewCell,
      fromCsvUtils,
      `Formula escaping mismatch for leading char ${JSON.stringify(prefix)}`
    );
    assert.ok(reviewCell.startsWith(`"'${prefix}`), `Expected leading quote+apostrophe for ${JSON.stringify(prefix)}`);
  }
}

console.log("  ✔ Suite 5 passed.\n");

// -------------------------------------------------------------
// Test Suite 6: Behavioral Signals Card (C4)
// -------------------------------------------------------------
console.log("Suite 6: Behavioral Signals Card (status mapping, DOM rendering, XSS, History/Export)");

{
  // 6.1 formatCsvRowList
  assert.strictEqual(formatCsvRowList([]), "rows unknown in your CSV file (header = row 1)");
  assert.strictEqual(formatCsvRowList(null), "rows unknown in your CSV file (header = row 1)");
  assert.strictEqual(formatCsvRowList([4]), "row 4 in your CSV file (header = row 1)");
  assert.strictEqual(formatCsvRowList([2, 5, 11]), "rows 2, 5, 11 in your CSV file (header = row 1)");

  // 6.2 Exhaustive status mapping table driven by real backend fixture tests/fixtures/signals_reasons.json
  const fixtureReasonsPath = path.join(__dirname, "fixtures", "signals_reasons.json");
  assert.ok(fs.existsSync(fixtureReasonsPath), "tests/fixtures/signals_reasons.json must exist");
  const backendReasonEntries = JSON.parse(fs.readFileSync(fixtureReasonsPath, "utf-8"));
  assert.ok(backendReasonEntries.length >= 16, "Fixture must cover all reachable signal statuses/reasons");

  for (const entry of backendReasonEntries) {
    const uiText = mapSignalStatusText(entry.signal, entry.response);
    assert.ok(
      uiText.startsWith(entry.expected_prefix),
      `[${entry.id}] Expected UI text starting with "${entry.expected_prefix}", got "${uiText}"`
    );
    if (entry.id === "near_copies_fewer_than_10") {
      assert.ok(
        uiText.includes(entry.response.reason),
        `[${entry.id}] UI text must embed exact backend reason "${entry.response.reason}", got "${uiText}"`
      );
    }
  }
  assert.strictEqual(mapSignalStatusText("near_copies", null), "Not checked: details unavailable");

  // 6.2b Unknown status, unknown reason, empty reason, missing fields -> neutral fallback (NEVER "no pattern found")
  for (const key of ["near_copies", "posting_bursts", "repeated_reviewers", "unknown_signal"]) {
    assert.strictEqual(mapSignalStatusText(key, {}), "Not checked: details unavailable");
    assert.strictEqual(mapSignalStatusText(key, { status: "weird_status", reason: "some reason" }), "Not checked: details unavailable");
    assert.strictEqual(mapSignalStatusText(key, { status: "hidden", reason: "Unrecognized guard reason" }), "Not checked: details unavailable");
    assert.strictEqual(mapSignalStatusText(key, { status: "hidden", reason: "" }), "Not checked: details unavailable");
    assert.strictEqual(mapSignalStatusText(key, { status: "hidden" }), "Not checked: details unavailable");
  }
  assert.strictEqual(mapSignalStatusText("posting_bursts", { status: "disabled", reason: "" }), "Not checked: details unavailable");
  assert.strictEqual(mapSignalStatusText("posting_bursts", { status: "ignored" }), "Not checked: details unavailable");
  assert.strictEqual(mapSignalStatusText("repeated_reviewers", { status: "ignored", reason: "" }), "Not checked: details unavailable");

  // Minimal mock DOM helper for renderBehavioralSignalsCard
  const createMockDoc = () => {
    const makeEl = (tag) => {
      const el = {
        tagName: tag.toUpperCase(),
        className: "",
        hidden: false,
        textContent: "",
        _innerHTML: "",
        attrs: {},
        children: [],
        setAttribute(k, v) { this.attrs[k] = String(v); },
        appendChild(child) { this.children.push(child); return child; },
      };
      Object.defineProperty(el, "innerHTML", {
        get() { return this._innerHTML; },
        set(val) {
          this._innerHTML = String(val);
          if (val === "") this.children = [];
        },
      });
      return el;
    };

    const byId = {
      "#batch-behavioral-signals-card": makeEl("section"),
      "#behavioral-signals-disclaimer": makeEl("p"),
      "#behavioral-signals-unavailable": makeEl("p"),
      "#behavioral-signals-rows": makeEl("div"),
      "#behavioral-signals-details": makeEl("div"),
    };
    byId["#batch-behavioral-signals-card"].hidden = true;

    return {
      byId,
      querySelector(sel) { return byId[sel] || null; },
      createElement(tag) { return makeEl(tag); },
    };
  };

  // Helper to collect all textContent recursively from a mock element tree
  const collectText = (el) => {
    let out = el.textContent || "";
    for (const c of el.children || []) out += "\n" + collectText(c);
    return out;
  };
  // Helper to verify no element received non-empty innerHTML
  const assertNoUnsafeInnerHtml = (el) => {
    assert.strictEqual(el._innerHTML, "", `Unexpected innerHTML write on <${el.tagName}>`);
    for (const c of el.children || []) assertNoUnsafeInnerHtml(c);
  };

  // 6.3 Missing / unavailable states
  for (const input of [null, undefined, { status: "unavailable" }]) {
    const doc = createMockDoc();
    renderBehavioralSignalsCard(doc, input);
    assert.strictEqual(doc.byId["#batch-behavioral-signals-card"].hidden, false);
    assert.strictEqual(doc.byId["#behavioral-signals-disclaimer"].hidden, true);
    assert.strictEqual(doc.byId["#behavioral-signals-unavailable"].hidden, false);
    assert.strictEqual(
      doc.byId["#behavioral-signals-unavailable"].textContent,
      "Pattern checks unavailable for this batch."
    );
    assert.strictEqual(doc.byId["#behavioral-signals-rows"].children.length, 0);
    assert.strictEqual(doc.byId["#behavioral-signals-details"].children.length, 0);
  }

  // 6.4 Flagged state rendering + XSS protection
  const xssPayload = '<img src=x onerror=alert(1)>';
  const doc = createMockDoc();
  renderBehavioralSignalsCard(doc, {
    disclaimer: "Custom disclaimer " + xssPayload,
    near_copies: {
      status: "flagged",
      clusters_count: 1,
      clusters: [
        {
          member_count: 3,
          lowest_similarity: 0.8123,
          highest_similarity: 0.9456,
          row_numbers: [2, 5, 9],
          sample_texts: ["Great product " + xssPayload, "Second sample"],
        },
      ],
    },
    posting_bursts: {
      status: "flagged",
      bursts_count: 1,
      bursts: [
        {
          start_date: "2024-03-01",
          end_date: "2024-03-03",
          review_count: 8,
          expected_count: 1.5,
          burst_ratio: 5.3,
          row_numbers: [10, 11, 12],
        },
      ],
    },
    repeated_reviewers: {
      status: "flagged",
      repeated_reviewers_count: 1,
      repeated_reviewers: [
        {
          reviewer_id: "USR_" + xssPayload,
          count: 3,
          row_numbers: [3, 7, 15],
        },
      ],
    },
  });

  assert.strictEqual(doc.byId["#batch-behavioral-signals-card"].hidden, false);
  assert.strictEqual(doc.byId["#behavioral-signals-unavailable"].hidden, true);
  assert.strictEqual(doc.byId["#behavioral-signals-rows"].children.length, 3);
  assert.strictEqual(doc.byId["#behavioral-signals-details"].children.length, 4);

  const allText = collectText(doc.byId["#behavioral-signals-details"]) + "\n" + doc.byId["#behavioral-signals-disclaimer"].textContent;
  assert.ok(allText.includes("Row numbers refer to your CSV file (header = row 1). The # column in the table below counts only the analyzed reviews, so it can differ when rows were excluded."), "Row-number explanation note must be rendered");
  assert.ok(allText.includes("0.8123 to 0.9456"), "Cluster similarity range must be rendered");
  assert.ok(allText.includes("rows 2, 5, 9 in your CSV file (header = row 1)"), "Cluster row numbers must be rendered");
  assert.ok(allText.includes("linked in a chain"), "Chain note must be rendered");
  assert.ok(allText.includes("2024-03-01 to 2024-03-03: 8 reviews"), "Burst window must be rendered");
  assert.ok(allText.includes("USR_" + xssPayload), "Unmasked reviewer_id must be rendered as plain text");
  assert.ok(allText.includes("single-product"), "Single-product context note must be rendered");
  assertNoUnsafeInnerHtml(doc.byId["#behavioral-signals-details"]);
  assertNoUnsafeInnerHtml(doc.byId["#behavioral-signals-rows"]);

  // 6.5 History & Export CSV do not reference behavioral_signals
  const batchCsvSrc = fs.readFileSync(path.join(__dirname, "..", "static", "batch-csv.js"), "utf-8");
  const historyCallMatch = batchCsvSrc.match(/saveAuditToHistory\(\{[\s\S]*?\}\);/);
  assert.ok(historyCallMatch, "saveAuditToHistory call must exist in batch-csv.js");
  assert.ok(!historyCallMatch[0].includes("behavioral_signals"), "History entry must NOT include behavioral_signals");
}

console.log("  ✔ Suite 6 passed.\n");

// Suite 7: Single source of truth for threshold/band & stale-literal guard
console.log("Suite 7: Dynamic threshold/band config & stale-literal guard");
{
  // 7.1 resolveModelParams: (a) from /config, (b) from analyze response when /config failed, (c) null when neither exists
  const fromConfig = resolveModelParams(null, {
    decision_threshold: 0.49,
    borderline_low: 0.3875,
    borderline_high: 0.55,
  });
  assert.deepStrictEqual(fromConfig, { threshold: 0.49, lo: 0.3875, hi: 0.55 });

  const fromResponse = resolveModelParams(
    { threshold: 0.49, borderline_band: { lo: 0.3875, hi: 0.55 } },
    { decision_threshold: null, borderline_low: null, borderline_high: null }
  );
  assert.deepStrictEqual(fromResponse, { threshold: 0.49, lo: 0.3875, hi: 0.55 });

  const responseOverrides = resolveModelParams(
    { threshold: 0.6, borderline_band: { lo: 0.4, hi: 0.7 } },
    { decision_threshold: 0.49, borderline_low: 0.3875, borderline_high: 0.55 }
  );
  assert.deepStrictEqual(responseOverrides, { threshold: 0.6, lo: 0.4, hi: 0.7 });

  const neither = resolveModelParams(null, {
    decision_threshold: null,
    borderline_low: null,
    borderline_high: null,
  });
  assert.deepStrictEqual(neither, { threshold: null, lo: null, hi: null });

  // 7.2 computeScaleLayout: current values and an alternate set
  const currentLayout = computeScaleLayout(0.3875, 0.49, 0.55);
  assert.ok(currentLayout, "Current layout must be computed");
  assert.strictEqual(currentLayout.loPct, "38.75");
  assert.strictEqual(currentLayout.boPct, "16.25");
  assert.strictEqual(currentLayout.hiPct, "55.00");
  assert.strictEqual(currentLayout.hiWidthPct, "45.00");
  assert.strictEqual(currentLayout.threshPct, "49.00");
  assert.strictEqual(
    currentLayout.gradient,
    "linear-gradient(90deg,#c9d3ff 0 38.75%,#d1d5db 38.75% 55.00%,#f9c2b9 55.00% 100%)"
  );
  assert.strictEqual(currentLayout.loLabel, "0.3875");
  assert.strictEqual(currentLayout.threshLabel, "0.49");
  assert.strictEqual(currentLayout.hiLabel, "0.55");

  const altLayout = computeScaleLayout(0.25, 0.40, 0.70);
  assert.ok(altLayout, "Alternate layout must be computed");
  assert.strictEqual(altLayout.loPct, "25.00");
  assert.strictEqual(altLayout.boPct, "45.00");
  assert.strictEqual(altLayout.hiPct, "70.00");
  assert.strictEqual(altLayout.hiWidthPct, "30.00");
  assert.strictEqual(altLayout.threshPct, "40.00");
  assert.strictEqual(
    altLayout.gradient,
    "linear-gradient(90deg,#c9d3ff 0 25.00%,#d1d5db 25.00% 70.00%,#f9c2b9 70.00% 100%)"
  );
  assert.strictEqual(computeScaleLayout(null, null, null), null);
  assert.strictEqual(computeScaleLayout(0.6, 0.4, 0.7), null);

  // 7.3 Guard against stale hardcoded threshold/band literals in static/
  // Uses negative lookahead so 0.3875 (the real config value) is allowed.
  const staleRegex = /(?<!\d)(?:0\.38(?!\d)|0\.34(?!\d)|0\.54(?!\d)|33\.63|53\.88)/;
  const staticDir = path.join(__dirname, "..", "static");
  const filesToScan = ["index.html", "about.html", "app.js", "batch-csv.js", "about.js", "styles.css", "theme.js"];
  const offenders = [];
  for (const name of filesToScan) {
    const lines = fs.readFileSync(path.join(staticDir, name), "utf-8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (staleRegex.test(line)) {
        offenders.push(`static/${name}:${idx + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepStrictEqual(offenders, [], `Found stale threshold/band literals:\n${offenders.join("\n")}`);
}
console.log("  ✔ Suite 7 passed.\n");

// Suite 8: Priority overlap mapping, smart batch summary & row inspect action
console.log("Suite 8: Priority overlap mapping, smart batch summary & row inspect action");
{
  const priorityMap = buildPriorityRowMap({
    near_copies: { status: "flagged", clusters: [{ row_numbers: [2, 5] }] },
    posting_bursts: { status: "flagged", bursts: [{ row_numbers: [5, 9] }] },
    repeated_reviewers: { status: "hidden" },
  });
  assert.deepStrictEqual(Array.from(priorityMap.get(2)), ["Near-copy"]);
  assert.deepStrictEqual(Array.from(priorityMap.get(5)), ["Near-copy", "Posting burst"]);
  assert.strictEqual(priorityMap.get(12), undefined);

  const summary = buildSmartBatchSummary({
    analyzedCount: 10,
    counts3: { lower: 6, borderline: 2, higher: 2 },
    meanScore: 0.41,
    threshold: 0.49,
    behavioralSignals: {
      near_copies: { status: "flagged", clusters_count: 1 },
      posting_bursts: { status: "hidden" },
      repeated_reviewers: { status: "hidden" },
    },
    priorityCount: 2,
    trimmedCount: 25,
  });
  assert.ok(summary.includes("6 of 10"), "Summary must describe dominant Lower band");
  assert.ok(summary.includes("1 near-copy cluster"), "Summary must mention flagged near-copy cluster");
  assert.ok(summary.includes("2 reviews scored Higher/Borderline"), "Summary must highlight priority overlap");
  assert.ok(summary.includes("25 valid rows beyond the batch limit"), "Summary must mention trimmed rows");

  let inspectedPayload = null;
  const tr = createResultTableRow(
    { index: 1, text: "Great kettle works fast every morning.", score: 0.85, classification: "higher" },
    mockDoc,
    { onInspect: (payload) => { inspectedPayload = payload; } }
  );
  assert.strictEqual(tr.children.length, 7, "Row with onInspect must include 7th Signals action cell");
  const inspectBtn = tr.children[6].children[0];
  assert.strictEqual(inspectBtn.textContent, "Inspect");
  inspectBtn._listeners.click();
  assert.strictEqual(inspectedPayload.score, 0.85);
  assert.strictEqual(inspectedPayload.classification, "higher");
}
console.log("  ✔ Suite 8 passed.\n");

// Suite 9: Dark Mode theme preference & toggle (static/theme.js)
console.log("Suite 9: Dark Mode theme preference & toggle");
{
  const themeApi = require("../static/theme.js");

  // 9.1 Stored preference overrides system preference
  const memStorage = (() => {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
    };
  })();
  memStorage.setItem(themeApi.THEME_STORAGE_KEY, "dark");
  assert.strictEqual(themeApi.resolvePreferredTheme(memStorage, { matchMedia: () => ({ matches: false }) }), "dark");

  // 9.2 Always default to light mode when storage is empty or invalid (ignore OS dark mode)
  const emptyStorage = { getItem: () => null, setItem: () => {} };
  assert.strictEqual(themeApi.resolvePreferredTheme(emptyStorage, { matchMedia: () => ({ matches: true }) }), "light");
  assert.strictEqual(themeApi.resolvePreferredTheme(emptyStorage, { matchMedia: () => ({ matches: false }) }), "light");

  // 9.3 applyTheme sets data-theme and meta[name="theme-color"], and initTheme toggles & persists
  const attrs = {};
  const metaEl = { content: "", setAttribute(k, v) { if (k === "content") this.content = String(v); } };
  const listeners = new Map();
  const toggleBtn = {
    attrs: {},
    innerHTML: "",
    setAttribute(k, v) { this.attrs[k] = String(v); },
    addEventListener(evt, fn) { listeners.set(evt, fn); },
  };
  const fakeDoc = {
    documentElement: {
      dataset: {},
      setAttribute(k, v) { attrs[k] = String(v); if (k === "data-theme") this.dataset.theme = String(v); },
      getAttribute(k) { return attrs[k] || null; },
    },
    querySelector(sel) { return sel === 'meta[name="theme-color"]' ? metaEl : null; },
    querySelectorAll(sel) { return sel === "[data-theme-toggle]" ? [toggleBtn] : []; },
    readyState: "complete",
    addEventListener() {},
  };
  const fakeStorage = {
    saved: null,
    getItem() { return this.saved; },
    setItem(_k, v) { this.saved = String(v); },
  };
  const fakeWin = {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };

  const controller = themeApi.initTheme({ document: fakeDoc, window: fakeWin, localStorage: fakeStorage });
  assert.strictEqual(controller.getTheme(), "light");
  assert.strictEqual(attrs["data-theme"], "light");
  assert.strictEqual(metaEl.content, themeApi.LIGHT_THEME_COLOR);
  assert.strictEqual(toggleBtn.attrs["aria-pressed"], "false");

  // Simulate user click on toggle button
  listeners.get("click")();
  assert.strictEqual(controller.getTheme(), "dark");
  assert.strictEqual(attrs["data-theme"], "dark");
  assert.strictEqual(metaEl.content, themeApi.DARK_THEME_COLOR);
  assert.strictEqual(fakeStorage.saved, "dark");
  assert.strictEqual(toggleBtn.attrs["aria-pressed"], "true");
}
console.log("  ✔ Suite 9 passed.\n");

console.log("ALL 9 RESULTS UI TEST SUITES PASSED CLEANLY!");
