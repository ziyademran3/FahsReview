((root, factory) => {
  const api = factory();
  if (typeof module === "object" && typeof module.exports === "object") {
    module.exports = api;
  }
  if (root) {
    root.FakeReviewTheme = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const THEME_STORAGE_KEY = "fahsreview_theme";
  const LIGHT_THEME_COLOR = "#f5f7fb";
  const DARK_THEME_COLOR = "#0b1120";

  const SUN_SVG =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="4"></circle>' +
    '<path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>' +
    "</svg>";

  const MOON_SVG =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>' +
    "</svg>";

  const readStoredTheme = (storage) => {
    if (!storage) return null;
    try {
      const val = storage.getItem(THEME_STORAGE_KEY);
      return val === "dark" || val === "light" ? val : null;
    } catch {
      return null;
    }
  };

  const resolvePreferredTheme = (storage, win) => {
    const stored = readStoredTheme(storage);
    if (stored) return stored;
    if (win && typeof win.matchMedia === "function") {
      try {
        return win.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      } catch {
        return "light";
      }
    }
    return "light";
  };

  const applyTheme = (doc, theme) => {
    const active = theme === "dark" ? "dark" : "light";
    if (doc && doc.documentElement) {
      doc.documentElement.setAttribute("data-theme", active);
    }
    if (doc && typeof doc.querySelector === "function") {
      const meta = doc.querySelector('meta[name="theme-color"]');
      if (meta) {
        meta.setAttribute("content", active === "dark" ? DARK_THEME_COLOR : LIGHT_THEME_COLOR);
      }
    }
    return active;
  };

  const updateToggleButtons = (doc, theme) => {
    if (!doc || typeof doc.querySelectorAll !== "function") return;
    const isDark = theme === "dark";
    const buttons = doc.querySelectorAll("[data-theme-toggle]");
    buttons.forEach((btn) => {
      btn.setAttribute("aria-pressed", isDark ? "true" : "false");
      btn.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
      if (btn.dataset && btn.dataset.compact === "true") {
        btn.innerHTML = isDark ? SUN_SVG : MOON_SVG;
      } else {
        const label = isDark ? "Light mode" : "Dark mode";
        btn.innerHTML = `${isDark ? SUN_SVG : MOON_SVG}<span>${label}</span>`;
      }
    });
  };

  const initTheme = ({
    document: doc = (typeof document !== "undefined" ? document : null),
    window: win = (typeof window !== "undefined" ? window : null),
    localStorage: storage = (typeof localStorage !== "undefined" ? localStorage : null),
  } = {}) => {
    let current = applyTheme(doc, resolvePreferredTheme(storage, win));

    const bindControls = () => {
      updateToggleButtons(doc, current);
      if (!doc || typeof doc.querySelectorAll !== "function") return;
      doc.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
        if (btn.dataset && btn.dataset.themeBound === "true") return;
        if (btn.dataset) btn.dataset.themeBound = "true";
        btn.addEventListener("click", () => {
          current = current === "dark" ? "light" : "dark";
          applyTheme(doc, current);
          updateToggleButtons(doc, current);
          try {
            if (storage) storage.setItem(THEME_STORAGE_KEY, current);
          } catch {
            // Ignore storage errors in restricted contexts
          }
        });
      });
    };

    if (doc) {
      if (doc.readyState === "loading" && typeof doc.addEventListener === "function") {
        doc.addEventListener("DOMContentLoaded", bindControls);
      } else {
        bindControls();
      }
    }

    if (win && typeof win.matchMedia === "function") {
      try {
        const mq = win.matchMedia("(prefers-color-scheme: dark)");
        const onSystemChange = (e) => {
          if (readStoredTheme(storage)) return;
          current = applyTheme(doc, e.matches ? "dark" : "light");
          updateToggleButtons(doc, current);
        };
        if (typeof mq.addEventListener === "function") {
          mq.addEventListener("change", onSystemChange);
        } else if (typeof mq.addListener === "function") {
          mq.addListener(onSystemChange);
        }
      } catch {
        // Ignore matchMedia errors
      }
    }

    return {
      getTheme: () => current,
      setTheme: (next) => {
        current = applyTheme(doc, next);
        updateToggleButtons(doc, current);
        try {
          if (storage) storage.setItem(THEME_STORAGE_KEY, current);
        } catch {
          // Ignore storage errors
        }
        return current;
      },
      bindControls,
    };
  };

  if (typeof document !== "undefined") {
    initTheme();
  }

  return {
    THEME_STORAGE_KEY,
    LIGHT_THEME_COLOR,
    DARK_THEME_COLOR,
    resolvePreferredTheme,
    applyTheme,
    updateToggleButtons,
    initTheme,
  };
});
