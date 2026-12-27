// tests/test_csv_parser.js
// Unit tests for CSV parser, advisory word counter, whitespace parity, and formula protection.

const assert = require("assert");
const {
  PYTHON_SPACE_REGEX,
  PYTHON_SPACE_GLOBAL,
  PYTHON_SPACE_TRIM,
  countWordsAdvisory,
  detectDelimiter,
  parseCsv,
  classifyRowExclusion,
  processBatchFileRows,
  escapeCsvField,
  serializeCsvWithFormulaProtection,
  computeScoreHistogram,
  KNOWN_DATE_HEADERS,
  KNOWN_REVIEWER_HEADERS,
  KNOWN_TEXT_HEADERS,
  detectDateColumn,
  detectReviewerColumn,
} = require("../static/csv-utils.js");
const { escapeHtml } = require("../static/app.js");
const { createHistoryManager } = require("../static/history-store.js");

console.log("Running Phase 3 pure parser and logic tests...\n");

// -------------------------------------------------------------
// Test Suite 1: Python-Compatible Whitespace Parity & Word Counting
// -------------------------------------------------------------
console.log("Suite 1: Whitespace parity and advisory word counter");

// 1.1 Python whitespace characters: U+001C-U+001F
{
  const text = "word1\x1cword2\x1dword3\x1eword4\x1fword5";
  const count = countWordsAdvisory(text);
  assert.strictEqual(count, 5, `Expected 5 words for U+001C-U+001F separators, got ${count}`);
}

// 1.2 U+0085 (next line)
{
  const text = "one\x85two\x85three\x85four\x85five";
  const count = countWordsAdvisory(text);
  assert.strictEqual(count, 5, `Expected 5 words for U+0085 separator, got ${count}`);
}

// 1.3 NBSP (U+00A0)
{
  const text = "first\u00A0second\u00A0third\u00A0fourth\u00A0fifth";
  const count = countWordsAdvisory(text);
  assert.strictEqual(count, 5, `Expected 5 words for NBSP separator, got ${count}`);
}

// 1.4 Tabs & newlines
{
  const text = "\t\tone\t\ntwo\r\nthree\t\tfour\t\nfive\r\n";
  const count = countWordsAdvisory(text);
  assert.strictEqual(count, 5, `Expected 5 words for mixed tabs/newlines, got ${count}`);
}

// 1.5 Mixed Unicode spaces (En Quad, Em Quad, Ideographic space U+3000)
{
  const text = "alpha\u2000beta\u2001gamma\u2003delta\u3000epsilon";
  const count = countWordsAdvisory(text);
  assert.strictEqual(count, 5, `Expected 5 words for mixed Unicode spaces, got ${count}`);
}

// 1.6 NFC normalization parity
{
  // Decomposed e + combining acute (NFD) vs precomposed é (NFC)
  const nfd = "cafe\u0301 au lait s'il vous plait";
  const count = countWordsAdvisory(nfd);
  assert.strictEqual(count, 6, `Expected 6 words for NFC normalized string, got ${count}`);
}

// 1.7 Hyphenated words and punctuation
{
  const text = "This is a well-made, top-quality device!";
  const count = countWordsAdvisory(text);
  assert.strictEqual(count, 6, `Expected 6 words for hyphenated sentence, got ${count}`);
}

// 1.8 Word boundaries: 4, 5, 300, 301 words
{
  const w4 = "one two three four";
  const w5 = "one two three four five";
  const w300 = Array(300).fill("word").join(" ");
  const w301 = Array(301).fill("word").join(" ");

  assert.strictEqual(countWordsAdvisory(w4), 4);
  assert.strictEqual(countWordsAdvisory(w5), 5);
  assert.strictEqual(countWordsAdvisory(w300), 300);
  assert.strictEqual(countWordsAdvisory(w301), 301);
}
console.log("  ✔ Suite 1 passed.\n");

// -------------------------------------------------------------
// Test Suite 2: Exclusion Priority & Classification
// -------------------------------------------------------------
console.log("Suite 2: Exclusion priority");

// 2.1 Cell over 10,000 characters -> ONLY "Cell too long"
{
  const longCell = "word ".repeat(2500); // 12,500 characters
  assert.ok(longCell.length > 10000);
  const seen = new Map();
  const res = classifyRowExclusion(longCell, 1, seen, true);
  assert.strictEqual(res.status, "excluded");
  assert.strictEqual(res.reason, "Cell too long");
}

// 2.2 Text under 10,000 characters but over 300 words -> ONLY "Outside word range", NEVER "Cell too long"
{
  const words305 = Array(305).fill("supercalifragilistic").join(" ");
  assert.ok(words305.length < 10000, `Length is ${words305.length}`);
  const seen = new Map();
  const res = classifyRowExclusion(words305, 2, seen, true);
  assert.strictEqual(res.status, "excluded");
  assert.strictEqual(res.reason, "Outside word range (305 words)");
  assert.notStrictEqual(res.reason, "Cell too long");
}

// 2.3 Text with fewer than 5 words -> "Outside word range (N words)"
{
  const shortText = "Just three words";
  const seen = new Map();
  const res = classifyRowExclusion(shortText, 3, seen, true);
  assert.strictEqual(res.status, "excluded");
  assert.strictEqual(res.reason, "Outside word range (3 words)");
}

// 2.4 Empty text -> "Empty"
{
  const empty1 = "   \t\r\n   ";
  const seen = new Map();
  const res = classifyRowExclusion(empty1, 4, seen, true);
  assert.strictEqual(res.status, "excluded");
  assert.strictEqual(res.reason, "Empty");
}

// 2.5 Valid text between 5 and 300 words -> "ready"
{
  const validText = "This is a completely normal valid product review for testing.";
  const seen = new Map();
  const res = classifyRowExclusion(validText, 5, seen, true);
  assert.strictEqual(res.status, "ready");
  assert.strictEqual(res.words, 10);
  assert.strictEqual(res.text, validText);
}
console.log("  ✔ Suite 2 passed.\n");

// -------------------------------------------------------------
// Test Suite 3: Duplicates & Checkbox State
// -------------------------------------------------------------
console.log("Suite 3: Duplicates handling (checked vs unchecked)");

{
  const textA = "This is a great product that I bought last week.";
  const textACopy = "  this is a great product that i bought last week.  "; // same normalized key
  const textB = "Another completely different review with sufficient word count.";

  // When deduplicate = true
  const seenChecked = new Map();
  const r1 = classifyRowExclusion(textA, 1, seenChecked, true);
  const r2 = classifyRowExclusion(textACopy, 2, seenChecked, true);
  const r3 = classifyRowExclusion(textB, 3, seenChecked, true);

  assert.strictEqual(r1.status, "ready");
  assert.strictEqual(r2.status, "excluded");
  assert.strictEqual(r2.reason, "Duplicate of row 1");
  assert.strictEqual(r3.status, "ready");

  // When deduplicate = false
  const seenUnchecked = new Map();
  const u1 = classifyRowExclusion(textA, 1, seenUnchecked, false);
  const u2 = classifyRowExclusion(textACopy, 2, seenUnchecked, false);
  const u3 = classifyRowExclusion(textB, 3, seenUnchecked, false);

  assert.strictEqual(u1.status, "ready");
  assert.strictEqual(u2.status, "ready");
  assert.strictEqual(u3.status, "ready");
}
console.log("  ✔ Suite 3 passed.\n");

// -------------------------------------------------------------
// Test Suite 4: CSV Parsing (Pure State Machine)
// -------------------------------------------------------------
console.log("Suite 4: Pure CSV Parser");

// 4.1 Quoted commas and newlines
{
  const csv = 'Header1,Header2\n"Review with, comma","Second col"\n"Line 1\nLine 2","Simple"';
  const rows = parseCsv(csv, ",");
  assert.strictEqual(rows.length, 3);
  assert.deepStrictEqual(rows[0], ["Header1", "Header2"]);
  assert.deepStrictEqual(rows[1], ["Review with, comma", "Second col"]);
  assert.deepStrictEqual(rows[2], ["Line 1\nLine 2", "Simple"]);
}

// 4.2 Escaped quotes ("")
{
  const csv = 'col\n"He said ""Hello world"" to everyone"';
  const rows = parseCsv(csv, ",");
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[1][0], 'He said "Hello world" to everyone');
}

// 4.3 Delimiters: semicolon and tab
{
  const csvSemi = 'ColA;ColB\nValA;ValB';
  const rowsSemi = parseCsv(csvSemi, ";");
  assert.deepStrictEqual(rowsSemi, [["ColA", "ColB"], ["ValA", "ValB"]]);

  const csvTab = "ColA\tColB\nValA\tValB";
  const rowsTab = parseCsv(csvTab, "\t");
  assert.deepStrictEqual(rowsTab, [["ColA", "ColB"], ["ValA", "ValB"]]);
}

// 4.4 UTF-8 BOM stripping
{
  const csvBom = "\uFEFFCol1,Col2\nVal1,Val2";
  const rows = parseCsv(csvBom, ",");
  assert.strictEqual(rows[0][0], "Col1");
}

// 4.5 Unclosed quote error
{
  const unclosed = 'Col1,Col2\n"Unclosed quote text,Val2';
  assert.throws(() => parseCsv(unclosed, ","), /Unclosed quote/);
}

// 4.6 Mixed line endings: CRLF, LF, CR mixes
{
  const mixedCsv = "Header1,Header2\r\nRow1Val1,Row1Val2\nRow2Val1,Row2Val2\rRow3Val1,Row3Val2";
  const rows = parseCsv(mixedCsv, ",");
  assert.strictEqual(rows.length, 4);
  assert.deepStrictEqual(rows[0], ["Header1", "Header2"]);
  assert.deepStrictEqual(rows[1], ["Row1Val1", "Row1Val2"]);
  assert.deepStrictEqual(rows[2], ["Row2Val1", "Row2Val2"]);
  assert.deepStrictEqual(rows[3], ["Row3Val1", "Row3Val2"]);
}

// 4.7 0-byte file (empty string)
{
  const emptyCsv = "";
  const rows = parseCsv(emptyCsv, ",");
  assert.deepStrictEqual(rows, []);
}

// 4.8 Header-only file
{
  const headerOnly = "Review,Rating\r\n";
  const rows = parseCsv(headerOnly, ",");
  assert.strictEqual(rows.length, 1);
  assert.deepStrictEqual(rows[0], ["Review", "Rating"]);
}

// 4.9 Delimiter detection
{
  assert.strictEqual(detectDelimiter("col1,col2,col3\na,b,c"), ",");
  assert.strictEqual(detectDelimiter("col1;col2;col3\na;b;c"), ";");
  assert.strictEqual(detectDelimiter("col1\tcol2\tcol3\na\tb\tc"), "\t");
}
console.log("  ✔ Suite 4 passed.\n");

// -------------------------------------------------------------
// Test Suite 5: Batch Process Reconciliation
// -------------------------------------------------------------
console.log("Suite 5: Batch file processing and reconciliation equation");

{
  const parsed = [
    ["Review", "Rating"],
    ["This is a valid review number one for testing.", "5"],
    ["", "4"], // Empty
    ["Short text", "3"], // Outside word range (2 words)
    ["This is a valid review number one for testing.", "5"], // Duplicate of row 2
    ["Another completely different valid review with good details.", "5"], // Ready
  ];

  const processedDedup = processBatchFileRows(parsed, 0, true);
  assert.strictEqual(processedDedup.hasHeader, true);
  assert.strictEqual(processedDedup.dataRowsCount, 5);
  assert.strictEqual(processedDedup.readyCount, 2);
  assert.strictEqual(processedDedup.emptyCount, 1);
  assert.strictEqual(processedDedup.cellTooLongCount, 0);
  assert.strictEqual(processedDedup.outsideWordRangeCount, 1);
  assert.strictEqual(processedDedup.duplicateCount, 1);

  // Reconciliation equation: dataRows = ready + empty + cellTooLong + outsideRange + duplicates
  assert.strictEqual(
    processedDedup.dataRowsCount,
    processedDedup.readyCount +
      processedDedup.emptyCount +
      processedDedup.cellTooLongCount +
      processedDedup.outsideWordRangeCount +
      processedDedup.duplicateCount
  );

  // When deduplicate is false
  const processedNoDedup = processBatchFileRows(parsed, 0, false);
  assert.strictEqual(processedNoDedup.dataRowsCount, 5);
  assert.strictEqual(processedNoDedup.readyCount, 3);
  assert.strictEqual(processedNoDedup.duplicateCount, 0);
  assert.strictEqual(
    processedNoDedup.dataRowsCount,
    processedNoDedup.readyCount +
      processedNoDedup.emptyCount +
      processedNoDedup.cellTooLongCount +
      processedNoDedup.outsideWordRangeCount +
      processedNoDedup.duplicateCount
  );

  // 5.2 0-byte file processing
  const pEmpty = processBatchFileRows([], 0, true);
  assert.strictEqual(pEmpty.totalRows, 0);
  assert.strictEqual(pEmpty.dataRowsCount, 0);
  assert.strictEqual(pEmpty.readyCount, 0);

  // 5.3 Header-only single-row file processing
  const pHeaderOnly = processBatchFileRows([["Review", "Rating"]], 0, true);
  assert.strictEqual(pHeaderOnly.readyCount, 0);
  assert.strictEqual(pHeaderOnly.outsideWordRangeCount, 1);
  assert.strictEqual(pHeaderOnly.dataRowsCount, 1);

  // 5.4 Exactly 500 rows
  const rows500 = [["Review"]];
  for (let i = 0; i < 500; i++) {
    rows500.push([`This is distinct valid review number ${i + 1} with sufficient length.`]);
  }
  const p500 = processBatchFileRows(rows500, 0, true);
  assert.strictEqual(p500.dataRowsCount, 500);
  assert.strictEqual(p500.readyCount, 500);

  // 5.5 Exactly 501 rows
  const rows501 = [["Review"]];
  for (let i = 0; i < 501; i++) {
    rows501.push([`This is distinct valid review number ${i + 1} with sufficient length.`]);
  }
  const p501 = processBatchFileRows(rows501, 0, true);
  assert.strictEqual(p501.dataRowsCount, 501);
  assert.strictEqual(p501.readyCount, 501);
}
console.log("  ✔ Suite 5 passed.\n");

// -------------------------------------------------------------
// Test Suite 6: Formula Injection Protection & CSV Export Serialization
// -------------------------------------------------------------
console.log("Suite 6: Formula injection escaping & export serialization");

{
  assert.strictEqual(escapeCsvField("=SUM(A1:B10)"), '"\'=SUM(A1:B10)"');
  assert.strictEqual(escapeCsvField("+12345"), '"\'+12345"');
  assert.strictEqual(escapeCsvField("-200"), '"\'-200"');
  assert.strictEqual(escapeCsvField("@username"), '"\'@username"');
  assert.strictEqual(escapeCsvField("\tsecret"), '"\'\tsecret"');
  assert.strictEqual(escapeCsvField("\nsecret"), '"\'\nsecret"');
  assert.strictEqual(escapeCsvField("\rsecret"), '"\'\rsecret"');
  assert.strictEqual(escapeCsvField("Normal plain text"), "Normal plain text");
  assert.strictEqual(escapeCsvField('Text with "quotes" and, commas'), '"Text with ""quotes"" and, commas"');

  const rows = [
    ["Row", "Review", "Status", "Model Score", "Classification", "Reason"],
    ["1", '=HYPERLINK("bad")', "Analyzed", "0.9123", "Higher", ""],
    ["2", "Standard review text here", "Excluded before analysis", "", "", "Duplicate of row 1"],
    ["3", "Unsupported script review", "Skipped by the model", "", "", "Skipped: unsupported script"],
  ];
  const serialized = serializeCsvWithFormulaProtection(rows);
  assert.ok(serialized.includes('"\'=HYPERLINK(""bad"")"'));
  assert.ok(serialized.includes("Standard review text here"));
  assert.ok(serialized.includes("Analyzed"));
  assert.ok(serialized.includes("Skipped by the model"));
}
console.log("  ✔ Suite 6 passed.\n");

// -------------------------------------------------------------
// Test Suite 7: Score Histogram Bins & Edge Cases
// -------------------------------------------------------------
console.log("Suite 7: Score Histogram Bins & Edge Cases");

{
  // 7.1 Empty or non-array returns 10 zero bins and 0 total
  const emptyRes = computeScoreHistogram([]);
  assert.strictEqual(emptyRes.numBins, 10);
  assert.strictEqual(emptyRes.total, 0);
  assert.strictEqual(emptyRes.counts.length, 10);
  assert.deepStrictEqual(emptyRes.counts, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

  const nullRes = computeScoreHistogram(null);
  assert.strictEqual(nullRes.total, 0);
  assert.deepStrictEqual(nullRes.counts, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

  // 7.2 Specific edge cases: 0.0, 0.1, 0.5, 1.0
  // 0.0 -> bin 0 [0.0, 0.1)
  // 0.1 -> bin 1 [0.1, 0.2)
  // 0.5 -> bin 5 [0.5, 0.6)
  // 1.0 -> bin 9 [0.9, 1.0] (clamped into last bin)
  const edgeScores = [0.0, 0.1, 0.5, 1.0];
  const edgeRes = computeScoreHistogram(edgeScores);
  assert.strictEqual(edgeRes.total, 4);
  assert.strictEqual(edgeRes.counts[0], 1, "0.0 must be in bin 0");
  assert.strictEqual(edgeRes.counts[1], 1, "0.1 must be in bin 1");
  assert.strictEqual(edgeRes.counts[5], 1, "0.5 must be in bin 5");
  assert.strictEqual(edgeRes.counts[9], 1, "1.0 must be in bin 9");
  assert.strictEqual(edgeRes.counts.reduce((a, b) => a + b, 0), 4, "Bin counts must sum to reviews analyzed");

  // 7.3 Boundary tests: 0.0999 in bin 0, 0.1000 in bin 1, 0.4999 in bin 4, 0.5000 in bin 5, 0.9999 in bin 9, 1.0 in bin 9
  const boundaryRes = computeScoreHistogram([0.0999, 0.1000, 0.4999, 0.5000, 0.9999, 1.0]);
  assert.strictEqual(boundaryRes.counts[0], 1, "0.0999 must be in bin 0");
  assert.strictEqual(boundaryRes.counts[1], 1, "0.1000 must be in bin 1");
  assert.strictEqual(boundaryRes.counts[4], 1, "0.4999 must be in bin 4");
  assert.strictEqual(boundaryRes.counts[5], 1, "0.5000 must be in bin 5");
  assert.strictEqual(boundaryRes.counts[9], 2, "0.9999 and 1.0 must both be in bin 9");

  // 7.4 Bin counts must sum to reviews analyzed (with 40 sample scores)
  const sample40 = [
    0.02, 0.04, 0.05, 0.06, 0.07, 0.08, 0.08, 0.09, 0.09, 0.09,
    0.11, 0.12, 0.13, 0.14, 0.15, 0.16, 0.17, 0.18, 0.18, 0.19,
    0.21, 0.22, 0.25, 0.27, 0.31, 0.35, 0.42, 0.48, 0.51, 0.53,
    0.58, 0.62, 0.65, 0.69, 0.72, 0.78, 0.81, 0.86, 0.92, 0.98
  ];
  const res40 = computeScoreHistogram(sample40);
  assert.strictEqual(res40.total, 40);
  const sum40 = res40.counts.reduce((a, b) => a + b, 0);
  assert.strictEqual(sum40, 40, "Bin counts sum must equal total reviews analyzed");

  // 7.5 Object array input ({ score: ... } or { probability_cg: ... })
  const objScores = [{ score: 0.1 }, { probability_cg: 0.5 }, { score: 1.0 }];
  const resObj = computeScoreHistogram(objScores);
  assert.strictEqual(resObj.total, 3);
  assert.strictEqual(resObj.counts[1], 1);
  assert.strictEqual(resObj.counts[5], 1);
  assert.strictEqual(resObj.counts[9], 1);
  assert.strictEqual(resObj.counts.reduce((a, b) => a + b, 0), 3);
}
console.log("  ✔ Suite 7 passed.\n");

// -------------------------------------------------------------
// Test Suite 8: XSS Prevention & HTML Escaping in Batch Results
// -------------------------------------------------------------
console.log("Suite 8: XSS prevention and HTML escaping in batch review results");

{
  // 8.1 escapeHtml escapes basic script tag payload
  const scriptPayload = "<script>alert('xss')</script>";
  assert.strictEqual(
    escapeHtml(scriptPayload),
    "&lt;script&gt;alert(&#039;xss&#039;)&lt;/script&gt;",
    "Script tags and quotes must be HTML escaped"
  );

  // 8.2 escapeHtml escapes img onerror payload
  const imgPayload = '<img src=x onerror="alert(1)">';
  assert.strictEqual(
    escapeHtml(imgPayload),
    "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;",
    "Image onerror payloads must be escaped"
  );

  // 8.3 escapeHtml escapes svg onload and quotes
  const svgPayload = '<svg/onload="alert(document.domain)">';
  assert.strictEqual(
    escapeHtml(svgPayload),
    "&lt;svg/onload=&quot;alert(document.domain)&quot;&gt;",
    "SVG onload payload must be escaped"
  );

  // 8.4 escapeHtml handles null and undefined safely
  assert.strictEqual(escapeHtml(null), "");
  assert.strictEqual(escapeHtml(undefined), "");

  // 8.5 Batch results row markup generation with malicious review text
  const maliciousReview = '<img src=x onerror="alert(1)"> Great product!';
  const escapedText = escapeHtml(maliciousReview);
  const rowMarkup = `<td>1</td><td>${escapedText}</td><td>0.92</td><td>8%</td><td>92%</td><td><span class="pill hi">Higher</span></td>`;

  assert.ok(!rowMarkup.includes("<img"), "Batch result row must not contain executable <img tag");
  assert.ok(!rowMarkup.includes('onerror="'), "Batch result row must not contain unescaped onerror attribute");
  assert.ok(rowMarkup.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"), "Batch result row must contain properly escaped HTML entities");

  // 8.6 batch-csv module exports initBatchCsv cleanly
  const batchCsv = require("../static/batch-csv.js");
  assert.strictEqual(typeof batchCsv.initBatchCsv, "function", "batch-csv must export initBatchCsv");
  assert.strictEqual(typeof batchCsv.defaultEscapeHtml, "function", "batch-csv must export defaultEscapeHtml");
  assert.strictEqual(batchCsv.initBatchCsv(), null, "initBatchCsv returns null when document is undefined");

  // 8.7 Remove file button resets batch state, calls onReset, and focuses Choose file
  let focusCalled = false;
  let resetCalled = false;
  const createMockEl = (props = {}) => ({
    listeners: {},
    addEventListener(event, fn) { this.listeners[event] = fn; },
    click() { if (this.listeners.click) this.listeners.click(); },
    classList: { remove() {}, add() {}, toggle() {} },
    removeAttribute() {},
    setAttribute() {},
    ...props,
  });

  const mockElements = {
    "#csv-file-input": createMockEl({ value: "test.csv" }),
    "#browse-btn": createMockEl({
      focus() { focusCalled = true; },
    }),
    "#file-selected-info": createMockEl({ hidden: false }),
    "#file-name-badge": createMockEl({ textContent: "test.csv" }),
    "#remove-file-btn": createMockEl({ hidden: false }),
    "#csv-submit-btn": createMockEl({ hidden: false, disabled: false, textContent: "Analyze 10 reviews →" }),
    "#cancel-batch-btn": createMockEl({ hidden: false }),
    "#csv-error-message": createMockEl({ textContent: "Some error" }),
    "#csv-preview-container": createMockEl({ hidden: false }),
    "#batch-results-container": createMockEl({ hidden: false }),
    "#file-drop-zone": createMockEl(),
  };

  const fakeDoc = {
    querySelector(sel) {
      return mockElements[sel] || null;
    },
  };

  batchCsv.initBatchCsv({
    document: fakeDoc,
    window: {},
    onReset: () => { resetCalled = true; },
  });

  // Click Remove file button
  mockElements["#remove-file-btn"].click();

  assert.strictEqual(resetCalled, true, "onReset must be called when Remove file is clicked");
  assert.strictEqual(focusCalled, true, "Keyboard focus must move to #browse-btn (Choose file)");
  assert.strictEqual(mockElements["#csv-file-input"].value, "", "csvFileInput value must be cleared");
  assert.strictEqual(mockElements["#file-selected-info"].hidden, true, "fileSelectedInfo must be hidden");
  assert.strictEqual(mockElements["#remove-file-btn"].hidden, true, "removeFileBtn must be hidden");
  assert.strictEqual(mockElements["#csv-preview-container"].hidden, true, "csvPreviewContainer must be hidden");
  assert.strictEqual(mockElements["#batch-results-container"].hidden, true, "batchResultsContainer must be hidden");
  assert.strictEqual(mockElements["#csv-error-message"].textContent, "", "csvErrorMessage must be cleared");
  assert.strictEqual(mockElements["#csv-submit-btn"].disabled, true, "csvSubmitBtn must be disabled");
  assert.strictEqual(mockElements["#csv-submit-btn"].hidden, true, "csvSubmitBtn must be hidden when file is removed");
  assert.strictEqual(fakeDoc.querySelector("#csv-clear-btn"), null, "csv-clear-btn must not exist in DOM");
}
console.log("  ✔ Suite 8 passed.\n");

// -------------------------------------------------------------
// Test Suite 9: Column Selection, Header Detection & Non-English Skipping
// -------------------------------------------------------------
console.log("Suite 9: Column Selection, Header Detection & Non-English Skipping");
const { detectCsvHeadersAndColumns, isKnownReviewHeader } = require("../static/csv-utils.js");

// 9.1 Name column first, review column second -> auto-selects column 1
{
  const rows = [
    ["author", "review"],
    ["Alice", "This is a great product and works well."],
    ["Bob", "Loved the fast shipping and nice box."],
  ];
  const res = detectCsvHeadersAndColumns(rows, true);
  assert.strictEqual(res.hasHeader, true);
  assert.strictEqual(res.autoSelectedColIndex, 1);
  assert.strictEqual(res.needsUserSelection, false);
  assert.strictEqual(res.headers[1], "review");
}

// 9.2 Review column first, other columns following -> auto-selects column 0
{
  const rows = [
    ["review_text", "rating", "verified"],
    ["This toaster works perfectly every morning without burning.", "5", "yes"],
    ["Terrible experience broken out of the box completely.", "1", "no"],
  ];
  const res = detectCsvHeadersAndColumns(rows, true);
  assert.strictEqual(res.hasHeader, true);
  assert.strictEqual(res.autoSelectedColIndex, 0);
  assert.strictEqual(res.needsUserSelection, false);
  assert.strictEqual(res.headers[0], "review_text");
}

// 9.3 Case-insensitive and trimmed header matching
{
  const rows = [
    ["  USER_ID  ", "  COMMENT  "],
    ["u101", "Excellent quality build and very easy to set up."],
  ];
  const res = detectCsvHeadersAndColumns(rows, true);
  assert.strictEqual(res.autoSelectedColIndex, 1);
  assert.strictEqual(res.headers[1], "COMMENT");
}

// 9.4 Multiple candidate columns -> requires user selection (never guess!)
{
  const rows = [
    ["title", "review", "comment"],
    ["Great", "This is an amazing item to buy today.", "Good quality"],
  ];
  const res = detectCsvHeadersAndColumns(rows, true);
  assert.strictEqual(res.hasHeader, true);
  assert.strictEqual(res.needsUserSelection, true);
  assert.strictEqual(res.autoSelectedColIndex, null);
  assert.strictEqual(res.candidateColumns.length, 2);
  assert.deepStrictEqual(res.candidateColumns, [1, 2]);
}

// 9.5 No known header and multiple columns -> needs user selection with 3-row preview
{
  const rows = [
    ["id", "score", "notes"],
    ["1", "4.5", "Solid build and great battery life indeed."],
    ["2", "3.0", "Average performance could be much better overall."],
    ["3", "5.0", "Outstanding value for money arrived on time."],
    ["4", "2.0", "Broke after two days of regular use."],
  ];
  const res = detectCsvHeadersAndColumns(rows, true);
  assert.strictEqual(res.hasHeader, true);
  assert.strictEqual(res.needsUserSelection, true);
  assert.strictEqual(res.autoSelectedColIndex, null);
  assert.strictEqual(res.numColumns, 3);
  assert.strictEqual(res.previewRows.length, 3);
  assert.deepStrictEqual(res.previewRows[0], ["1", "4.5", "Solid build and great battery life indeed."]);
}

// 9.6 No header toggle override (hasHeaderOverride = false)
{
  const rows = [
    ["Alice", "This is the first review in the file."],
    ["Bob", "This is the second review in the file."],
    ["Charlie", "This is the third review in the file."],
  ];
  const res = detectCsvHeadersAndColumns(rows, false);
  assert.strictEqual(res.hasHeader, false);
  assert.strictEqual(res.needsUserSelection, true);
  assert.strictEqual(res.autoSelectedColIndex, null);
  assert.deepStrictEqual(res.headers, ["Column 1", "Column 2"]);
  assert.strictEqual(res.dataRows.length, 3);
  assert.strictEqual(res.previewRows.length, 3);
  assert.deepStrictEqual(res.previewRows[0], ["Alice", "This is the first review in the file."]);
}

// 9.7 Single column CSV (with header vs without header)
{
  const singleColWithHeader = [
    ["review"],
    ["Great product would definitely buy again anytime soon."],
  ];
  const res1 = detectCsvHeadersAndColumns(singleColWithHeader, true);
  assert.strictEqual(res1.numColumns, 1);
  assert.strictEqual(res1.autoSelectedColIndex, 0);
  assert.strictEqual(res1.needsUserSelection, false);

  const singleColNoHeader = [
    ["Great product would definitely buy again anytime soon."],
    ["Another wonderful review text here for this item."],
  ];
  const res2 = detectCsvHeadersAndColumns(singleColNoHeader, false);
  assert.strictEqual(res2.numColumns, 1);
  assert.strictEqual(res2.autoSelectedColIndex, 0);
  assert.strictEqual(res2.needsUserSelection, false);
  assert.strictEqual(res2.dataRows.length, 2);
}

// 9.8 UTF-8 BOM handling and quoted commas in CSV
{
  const csvWithBom = '\uFEFF"author","review","notes"\n"Alice","This product, while small, works wonderfully well.","note 1"';
  const parsedRows = parseCsv(csvWithBom, ",");
  const res = detectCsvHeadersAndColumns(parsedRows, true);
  assert.strictEqual(res.headers[0], "author");
  assert.strictEqual(res.headers[1], "review");
  assert.strictEqual(res.autoSelectedColIndex, 1);
  assert.strictEqual(res.dataRows[0][1], "This product, while small, works wonderfully well.");
}

// 9.9 Non-English rows skipping in classifyRowExclusion and processBatchFileRows
{
  const arabicRow = classifyRowExclusion("هذا تقييم رائع جدا للمنتج وتجربة ممتازة", 1, new Map(), false, { min_words: 5, max_words: 300 });
  assert.strictEqual(arabicRow.status, "excluded");
  assert.strictEqual(arabicRow.reason, "Non-Latin script (English only)");

  // English row with numbers, punctuation, emoji should pass Latin ratio check
  const mixedValidRow = classifyRowExclusion("Great coffee maker! Model #123 works 100% fine 👍😊", 2, new Map(), false, { min_words: 5, max_words: 300 });
  assert.strictEqual(mixedValidRow.status, "ready");

  // processBatchFileRows skipping non-English row and continuing valid rows
  const mixedRows = [
    ["review"],
    ["This is a valid English review for testing."],
    ["هذا تقييم بالعربية يجب أن يتم تخطيه"],
    ["Another valid English review that works properly."],
  ];
  const processed = processBatchFileRows(mixedRows, 0, false, { min_words: 5, max_words: 300 });
  assert.strictEqual(processed.readyCount, 2, "2 valid English reviews must be ready");
  assert.strictEqual(processed.excluded.length, 1, "1 Arabic review must be excluded");
  assert.strictEqual(processed.excluded[0].reason, "Non-Latin script (English only)");
  assert.strictEqual(processed.nonEnglishCount, 1);
}
console.log("  ✔ Suite 9 passed.\n");

// -------------------------------------------------------------
// Test Suite 10: Phase C3 Column Detection, Row Alignment & History Privacy
// -------------------------------------------------------------
console.log("Suite 10: Phase C3 column detection, row alignment & history privacy");

// 10.1 Auto-detection of known date headers & exclusion of generic 'time'
{
  const headers = ["Time", "Review_Date", "Product"];
  const dateCol = detectDateColumn(headers);
  assert.ok(dateCol !== null, "Expected date column to be detected");
  assert.strictEqual(dateCol.index, 1);
  assert.strictEqual(dateCol.name, "Review_Date");

  // Pure 'time' excluded
  const headersTimeOnly = ["time", "review"];
  assert.strictEqual(detectDateColumn(headersTimeOnly), null, "Generic 'time' must not match date column");
}

// 10.2 Auto-detection of known reviewer headers & exclusion of generic 'user'
{
  const headers = ["user", "Customer_Id", "body"];
  const revCol = detectReviewerColumn(headers);
  assert.ok(revCol !== null, "Expected reviewer column to be detected");
  assert.strictEqual(revCol.index, 1);
  assert.strictEqual(revCol.name, "Customer_Id");

  // Pure 'user' excluded
  const headersUserOnly = ["user", "review_text"];
  assert.strictEqual(detectReviewerColumn(headersUserOnly), null, "Generic 'user' must not match reviewer column");
}

// 10.3 Tie-breaking: first matching column in CSV order is chosen
{
  const headers = ["timestamp", "created_at", "review"];
  const dateCol = detectDateColumn(headers);
  assert.strictEqual(dateCol.index, 0);
  assert.strictEqual(dateCol.name, "timestamp");

  const revHeaders = ["user_id", "reviewer_name", "review"];
  const revCol = detectReviewerColumn(revHeaders);
  assert.strictEqual(revCol.index, 0);
  assert.strictEqual(revCol.name, "user_id");
}

// 10.4 Row record numbers vs physical lines: Quoted field with embedded newline
{
  // CSV has 3 records:
  // Record 1: header
  // Record 2: review with embedded newline across 2 physical lines
  // Record 3: regular review
  const csvText = 'review,date\n"First review line 1\nline 2 with enough words to be valid",2024-01-01\n"Second review with enough words to pass validation",2024-01-02';
  const parsed = parseCsv(csvText, ",");
  assert.strictEqual(parsed.length, 3, "CSV must parse into exactly 3 records despite embedded newline");

  const processed = processBatchFileRows(parsed, 0, true);
  assert.strictEqual(processed.readyToSend.length, 2);
  assert.strictEqual(processed.readyToSend[0].originalRowIndex, 2, "Record 2 must have originalRowIndex 2");
  assert.strictEqual(processed.readyToSend[1].originalRowIndex, 3, "Record 3 must have originalRowIndex 3");
}

// 10.5 Alignment test for each exclusion rule: empty, <5 words, >300 words, non-Latin, duplicate
{
  const longReview = Array(305).fill("word").join(" ");
  const parsed = [
    ["review", "date", "reviewer_id"], // Record 1 (header)
    ["Valid first review with enough words to be analyzed", "2024-01-10", "USR_1"], // Record 2: ready
    ["", "2024-01-11", "USR_2"], // Record 3: empty
    ["Too short", "2024-01-12", "USR_3"], // Record 4: <5 words
    [longReview, "2024-01-13", "USR_4"], // Record 5: >300 words
    ["هذا نص عربي لا يحتوي على كلمات لاتينية كافية", "2024-01-14", "USR_5"], // Record 6: non-Latin
    ["Valid first review with enough words to be analyzed", "2024-01-15", "USR_6"], // Record 7: duplicate
    ["Another distinct valid review that should be accepted and ready", "2024-01-16", "USR_7"], // Record 8: ready
  ];

  const processed = processBatchFileRows(parsed, 0, true);
  assert.strictEqual(processed.readyToSend.length, 2, "Only records 2 and 8 should be ready");
  assert.strictEqual(processed.excluded.length, 5, "Records 3, 4, 5, 6, 7 must be excluded");

  // Check 1:1 alignment
  assert.strictEqual(processed.readyToSend[0].originalRowIndex, 2);
  assert.strictEqual(processed.readyToSend[0].date, "2024-01-10");
  assert.strictEqual(processed.readyToSend[0].reviewer_id, "USR_1");

  assert.strictEqual(processed.readyToSend[1].originalRowIndex, 8);
  assert.strictEqual(processed.readyToSend[1].date, "2024-01-16");
  assert.strictEqual(processed.readyToSend[1].reviewer_id, "USR_7");
}

// 10.6 Empty date/reviewer becomes null, trimmed, and capped at 100 chars
{
  const longVal = "A".repeat(150);
  const parsed = [
    ["review", "date", "reviewer_id"],
    ["This review has enough words to be valid and tested", "   ", "  " + longVal + "  "],
  ];
  const processed = processBatchFileRows(parsed, 0, true);
  assert.strictEqual(processed.readyToSend.length, 1);
  assert.strictEqual(processed.readyToSend[0].date, null, "Whitespace date must become null");
  assert.strictEqual(processed.readyToSend[0].reviewer_id.length, 100, "Reviewer ID must be capped at 100 chars");
  assert.strictEqual(processed.readyToSend[0].reviewer_id, "A".repeat(100));
}

// 10.7 All ready rows having empty date/reviewer column treats column as not detected
{
  const parsed = [
    ["review", "date", "reviewer_id"],
    ["First valid review with enough words for analysis", "", ""],
    ["Second valid review with enough words for analysis", "  ", "  "],
  ];
  const processed = processBatchFileRows(parsed, 0, true);
  assert.strictEqual(processed.readyToSend.length, 2);
  assert.strictEqual(processed.dateColumn, null, "Empty column for all ready rows must be treated as not detected");
  assert.strictEqual(processed.reviewerColumn, null, "Empty column for all ready rows must be treated as not detected");
}

// 10.9 Header lists equality check against Python constants in src/signals.py
{
  const fs = require("fs");
  const path = require("path");
  const signalsPyPath = path.join(__dirname, "..", "src", "signals.py");
  const pyContent = fs.readFileSync(signalsPyPath, "utf-8");

  // Extract tuple strings
  const extractPyTuple = (varName) => {
    const regex = new RegExp(varName + "\\s*:\\s*tuple\\[str,\\s*\\.\\.\\.\\]\\s*=\\s*\\(([^)]+)\\)", "m");
    const m = pyContent.match(regex);
    assert.ok(m, `Variable ${varName} must be defined in src/signals.py`);
    return m[1].split(",").map(s => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  };

  const pyDateHeaders = extractPyTuple("KNOWN_DATE_HEADERS");
  const pyReviewerHeaders = extractPyTuple("KNOWN_REVIEWER_HEADERS");
  const pyTextHeaders = extractPyTuple("KNOWN_TEXT_HEADERS");

  assert.deepStrictEqual(Array.from(KNOWN_DATE_HEADERS), pyDateHeaders, "KNOWN_DATE_HEADERS must match src/signals.py exactly");
  assert.deepStrictEqual(Array.from(KNOWN_REVIEWER_HEADERS), pyReviewerHeaders, "KNOWN_REVIEWER_HEADERS must match src/signals.py exactly");
  assert.deepStrictEqual(Array.from(KNOWN_TEXT_HEADERS), pyTextHeaders, "KNOWN_TEXT_HEADERS must match src/signals.py exactly");
}

// 10.8 Privacy & Audit History allowlist: behavioral_signals is NOT saved to history
{
  const storageMock = {};
  const mockLocalStorage = {
    getItem: (k) => Object.prototype.hasOwnProperty.call(storageMock, k) ? storageMock[k] : null,
    setItem: (k, v) => { storageMock[k] = String(v); },
    removeItem: (k) => { delete storageMock[k]; },
    clear: () => { Object.keys(storageMock).forEach(k => delete storageMock[k]); },
  };

  const historyMgr = createHistoryManager({
    localStorage: mockLocalStorage,
  });

  const batchEntryWithSignals = {
    id: "audit_csv_test",
    type: "csv",
    date: new Date().toISOString(),
    total_reviews: 10,
    lower_count: 5,
    borderline_count: 3,
    higher_count: 2,
    model_score_summary: {
      threshold: 0.53,
      min_score: 0.1,
      mean_score: 0.45,
      max_score: 0.9,
    },
    // Sensitive fields that MUST NEVER be stored in localStorage/Audit History
    behavioral_signals: { near_copies: { clusters_count: 1 } },
    reviews: ["review 1", "review 2"],
    dates: ["2024-01-01"],
    reviewer_ids: ["USER_SECRET"],
  };

  historyMgr.saveAuditToHistory(batchEntryWithSignals);
  const saved = historyMgr.loadHistory()[0];

  assert.strictEqual(saved.total_reviews, 10);
  assert.strictEqual(saved.behavioral_signals, undefined, "behavioral_signals must NOT be saved to history");
  assert.strictEqual(saved.reviews, undefined, "reviews must NOT be saved to history");
  assert.strictEqual(saved.dates, undefined, "dates must NOT be saved to history");
  assert.strictEqual(saved.reviewer_ids, undefined, "reviewer_ids must NOT be saved to history");
}

// 10.10 Retry & Failure Safety: readyToSend preserves date/reviewer metadata for analysis retries
{
  const parsed = [
    ["review", "date", "reviewer_id"],
    ["Valid review with sufficient content to pass validation", "2024-01-01", "USR_MEM_TEST"],
  ];
  const processed = processBatchFileRows(parsed, 0, true);
  const readyToSend = processed.readyToSend;
  assert.strictEqual(readyToSend[0].date, "2024-01-01");
  assert.strictEqual(readyToSend[0].reviewer_id, "USR_MEM_TEST");

  // Build first outgoing payload (e.g. attempt 1)
  const payload1 = {
    reviews: readyToSend.map(r => r.text),
    dates: readyToSend.map(r => r.date ?? null),
    reviewer_ids: readyToSend.map(r => r.reviewer_id ?? null),
    row_numbers: readyToSend.map(r => r.originalRowIndex),
  };
  assert.strictEqual(payload1.dates[0], "2024-01-01");
  assert.strictEqual(payload1.reviewer_ids[0], "USR_MEM_TEST");

  // If request fails (e.g. 500/network error), user clicks Analyze again without re-uploading
  // Metadata must not be lost or undefined on retry
  const payloadRetry = {
    reviews: readyToSend.map(r => r.text),
    dates: readyToSend.map(r => r.date ?? null),
    reviewer_ids: readyToSend.map(r => r.reviewer_id ?? null),
    row_numbers: readyToSend.map(r => r.originalRowIndex),
  };
  assert.deepStrictEqual(payloadRetry, payload1, "Retry payload must be identical and not lose metadata");
}

console.log("  ✔ Suite 10 passed.\n");

// -------------------------------------------------------------
// Test Suite 11: Review column config hides after analysis & toggles
// -------------------------------------------------------------
console.log("Suite 11: Review column config hides after analysis & toggles");
(async () => {
  const createEl = (tag, props = {}) => {
    const listeners = {};
    return {
      tagName: tag.toUpperCase(),
      style: {},
      classList: { add() {}, remove() {}, contains() { return false; } },
      children: [],
      appendChild(child) { this.children.push(child); },
      addEventListener(evt, fn) { (listeners[evt] ||= []).push(fn); },
      click() { (listeners.click || []).forEach(fn => fn()); },
      dispatchEvent(evt) { (listeners[evt.type] || []).forEach(fn => fn(evt)); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      removeAttribute() {},
      setAttribute() {},
      ...props,
    };
  };

  const mockEls = {
    "#csv-batch-form": createEl("form"),
    "#file-drop-zone": createEl("div"),
    "#csv-file-input": createEl("input"),
    "#browse-btn": createEl("button", { focus() {} }),
    "#file-selected-info": createEl("div", { hidden: true }),
    "#file-name-badge": createEl("span"),
    "#remove-file-btn": createEl("button", { hidden: true }),
    "#toggle-csv-preview-btn": createEl("button", { style: { display: "none" } }),
    "#csv-submit-btn": createEl("button", { hidden: true, disabled: true }),
    "#cancel-batch-btn": createEl("button", { hidden: true }),
    "#csv-error-message": createEl("span"),
    "#csv-preview-container": createEl("div", { hidden: true }),
    "#csv-column-config": createEl("div", { hidden: false }),
    "#preview-total-rows": createEl("div"),
    "#preview-valid-rows": createEl("div"),
    "#preview-excluded-rows": createEl("div"),
    "#csv-column-select": createEl("select"),
    "#csv-column-status-badge": createEl("span"),
    "#csv-header-toggle": createEl("input", { checked: true }),
    "#csv-detected-signals-info": createEl("div"),
    "#csv-limit-warning": createEl("div", { hidden: true }),
    "#csv-preview-excluded-details": createEl("details", { hidden: true, open: false }),
    "#csv-preview-excluded-summary": createEl("span"),
    "#csv-preview-excluded-tbody": createEl("tbody"),
    "#csv-preview-excluded-note": createEl("div"),
    "#csv-column-preview-wrap": createEl("div", { hidden: true }),
    "#csv-column-preview-thead": createEl("thead"),
    "#csv-column-preview-tbody": createEl("tbody"),
    "#batch-results-container": createEl("div", { hidden: true }),
    "#batch-smart-summary": createEl("section", { hidden: true }),
    "#batch-smart-summary-text": createEl("p"),
    "#batch-limit-warning": createEl("div", { hidden: true }),
    "#batch-excluded-details": createEl("details", { hidden: true, open: false }),
    "#batch-excluded-summary": createEl("h2"),
    "#batch-excluded-tbody": createEl("tbody"),
    "#batch-excluded-note": createEl("div"),
    "#batch-behavioral-signals-card": createEl("section", { hidden: true }),
    "#behavioral-signals-disclaimer": createEl("p", { hidden: true }),
    "#behavioral-signals-unavailable": createEl("p", { hidden: true }),
    "#behavioral-signals-rows": createEl("div"),
    "#behavioral-signals-details": createEl("div"),
    "#batch-pagination-controls": createEl("div", { style: { display: "none" } }),
  };

  const fakeDoc = {
    querySelector(sel) { return mockEls[sel] || null; },
    createElement(tag) { return createEl(tag); },
  };

  const origFileReader = global.FileReader;
  const origFetch = global.fetch;
  let mockCsvContent = "review\nThis product works great and arrived on time.\nToo short\n";
  global.FileReader = class {
    readAsText() {
      this.onload({ target: { result: mockCsvContent } });
    }
  };
  global.fetch = async () => ({
    ok: true,
    async json() {
      return {
        analyzed_reviews: 1,
        threshold: 0.49,
        three_category_counts: { lower: 1, borderline: 0, higher: 0 },
        reviews: [{ status: "completed", probability_cg: 0.1, text: "This product works great and arrived on time." }],
        behavioral_signals: {
          disclaimer: "Behavioral signals are patterns for manual review.",
          near_copies: { status: "hidden", reason: "Fewer than 10 eligible reviews" },
          posting_bursts: { status: "hidden", reason: "No date column provided" },
          repeated_reviewers: { status: "hidden", reason: "No reviewer ID column provided" },
        },
      };
    },
  });

  try {
    const batchCsv = require("../static/batch-csv.js");
    const fileInput = mockEls["#csv-file-input"];
    batchCsv.initBatchCsv({
      document: fakeDoc,
      window: { innerWidth: 1280 },
    });

    // Simulate selecting a CSV file
    fileInput.files = [{ name: "reviews.csv", size: 128 }];
    fileInput.dispatchEvent({ type: "change", target: fileInput });

    assert.strictEqual(mockEls["#csv-preview-container"].hidden, false, "Batch Preview must be visible before analysis");
    assert.strictEqual(mockEls["#csv-column-config"].hidden, false, "Review column config must be visible before analysis");
    assert.strictEqual(mockEls["#csv-submit-btn"].hidden, false, "Submit button must become visible after selecting a CSV file");
    assert.strictEqual(mockEls["#csv-submit-btn"].disabled, false, "Submit button must be enabled for valid CSV reviews");

    // Submit analysis
    await mockEls["#csv-batch-form"].dispatchEvent({ type: "submit", preventDefault() {} });
    // Wait for async fetch microtasks
    await new Promise(r => setTimeout(r, 20));

    assert.strictEqual(mockEls["#batch-results-container"].hidden, false, "Results must be visible after analysis");
    assert.strictEqual(mockEls["#csv-preview-container"].hidden, true, "Batch Preview card must be hidden after analysis");
    assert.strictEqual(mockEls["#batch-behavioral-signals-card"].hidden, false, "Behavioral Patterns card must be rendered and visible after analysis");
    assert.strictEqual(mockEls["#behavioral-signals-rows"].children.length, 3, "Behavioral Patterns card must render all 3 signal status rows");
    assert.strictEqual(mockEls["#batch-pagination-controls"].style.display, "none", "Pagination controls must be hidden when totalPages <= 1");
    assert.strictEqual(mockEls["#toggle-csv-preview-btn"].style.display, "inline-flex", "Toggle button must be shown after analysis");

    // Toggle back open and closed
    mockEls["#toggle-csv-preview-btn"].click();
    assert.strictEqual(mockEls["#csv-preview-container"].hidden, false, "Clicking toggle shows Batch Preview card");
    mockEls["#toggle-csv-preview-btn"].click();
    assert.strictEqual(mockEls["#csv-preview-container"].hidden, true, "Clicking toggle again hides Batch Preview card");

    // Excluded rows must appear in both preview and post-analysis excluded details
    assert.strictEqual(mockEls["#csv-preview-excluded-details"].hidden, false, "Preview excluded details must show excluded row");
    assert.strictEqual(mockEls["#csv-preview-excluded-tbody"].children.length, 1);
    assert.strictEqual(mockEls["#batch-excluded-details"].hidden, false, "Post-analysis excluded details must show excluded row");

    // Over-500 limit warning & button label test
    const rows505 = ["review"];
    for (let i = 1; i <= 505; i++) {
      rows505.push(`Review number ${i} works reliably and meets my expectations cleanly.`);
    }
    mockCsvContent = rows505.join("\n");
    fileInput.files = [{ name: "large.csv", size: 40000 }];
    fileInput.dispatchEvent({ type: "change", target: fileInput });
    assert.strictEqual(mockEls["#csv-limit-warning"].hidden, false, "Over-500 warning banner must be visible");
    assert.ok(mockEls["#csv-limit-warning"].textContent.includes("505"), "Warning must state 505 valid reviews");
    assert.strictEqual(mockEls["#csv-submit-btn"].textContent, "Analyze first 500 reviews →", "Button must clarify first 500 reviews");

    console.log("  ✔ Suite 11 passed.\n");
    console.log("ALL 11 TEST SUITES PASSED CLEANLY!");
  } finally {
    global.FileReader = origFileReader;
    global.fetch = origFetch;
  }
})();
