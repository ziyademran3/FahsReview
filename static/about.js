// static/about.js
// Non-blocking KPI count-up for About the Model (card entrance is pure CSS).
(function (root) {
  "use strict";

  const initAboutAnimation = () => {
    const gsapLib = root.gsap;
    const doc = typeof root.document !== "undefined" ? root.document : null;
    const docEl = doc ? doc.documentElement : null;

    if (docEl && docEl.classList && docEl.classList.contains("gsap-fade-in")) {
      docEl.classList.remove("gsap-fade-in");
    }

    if (!gsapLib) {
      return;
    }

    // Check reduced motion
    const prefersReducedMotion =
      typeof root.matchMedia === "function" &&
      root.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReducedMotion) {
      return;
    }

    // Optional non-blocking count-up for KPI cards (supports integers, decimals, and ranges).
    // Restores each KPI's exact original text on completion; never alters card styles.
    const kpiSection = doc ? doc.querySelector(".kpis") : null;
    const kpiBigs = kpiSection && typeof kpiSection.querySelectorAll === "function"
      ? Array.from(kpiSection.querySelectorAll(".big"))
      : (doc
          ? [doc.querySelector(".big") || doc.querySelector(".card.kpi .big")].filter(Boolean)
          : []);

    kpiBigs.forEach((el) => {
      const originalText = el.textContent;
      const trimmed = originalText.trim();

      // Range format, e.g. "0.10 – 0.90"
      const rangeMatch = trimmed.match(/^([\d,]+(?:\.(\d+))?)\s*([–\-])\s*([\d,]+(?:\.(\d+))?)$/);
      if (rangeMatch) {
        const startTarget = parseFloat(rangeMatch[1].replace(/,/g, ""));
        const endTarget = parseFloat(rangeMatch[4].replace(/,/g, ""));
        const startDecimals = rangeMatch[2] ? rangeMatch[2].length : 0;
        const endDecimals = rangeMatch[5] ? rangeMatch[5].length : 0;
        const sep = ` ${rangeMatch[3]} `;
        if (Number.isNaN(startTarget) || Number.isNaN(endTarget)) return;

        el.textContent = `${(0).toFixed(startDecimals)}${sep}${(0).toFixed(endDecimals)}`;
        const state = { a: 0, b: 0 };
        gsapLib.to(state, {
          a: startTarget,
          b: endTarget,
          duration: 0.8,
          ease: "power2.out",
          onUpdate: () => {
            el.textContent = `${state.a.toFixed(startDecimals)}${sep}${state.b.toFixed(endDecimals)}`;
          },
          onComplete: () => {
            el.textContent = originalText;
          },
        });
        return;
      }

      // Single number (integer with commas or decimal, e.g. "50,000" or "0.50")
      const numMatch = trimmed.match(/^[\d,]+(?:\.(\d+))?$/);
      if (!numMatch) return;
      const target = parseFloat(trimmed.replace(/,/g, ""));
      const decimals = numMatch[1] ? numMatch[1].length : 0;
      if (Number.isNaN(target) || target <= 0) return;

      el.textContent = decimals > 0 ? (0).toFixed(decimals) : "0";
      const counter = { val: 0 };
      gsapLib.to(counter, {
        val: target,
        duration: 0.8,
        ease: "power2.out",
        onUpdate: () => {
          el.textContent = decimals > 0
            ? counter.val.toFixed(decimals)
            : Math.round(counter.val).toLocaleString("en-US");
        },
        onComplete: () => {
          el.textContent = originalText;
        },
      });
    });
  };

  const csvUtils = (typeof module === "object" && typeof module.exports === "object")
    ? require("./csv-utils.js")
    : root.FakeReviewCsvUtils;

  const initAboutMobileNav = () => {
    const doc = typeof root.document !== "undefined" ? root.document : null;
    if (csvUtils && typeof csvUtils.initMobileNav === "function") {
      csvUtils.initMobileNav(doc, root);
    }
  };

  if (typeof document !== "undefined") {
    if (document.querySelector(".kpis") || document.readyState !== "loading") {
      initAboutAnimation();
      initAboutMobileNav();
    } else {
      document.addEventListener("DOMContentLoaded", () => {
        initAboutAnimation();
        initAboutMobileNav();
      });
    }
  }

  const api = { initAboutAnimation, initAboutMobileNav };
  root.FakeReviewAbout = api;
  if (typeof module === "object" && typeof module.exports === "object") {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
