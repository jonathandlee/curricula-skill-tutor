(() => {
  try {
    const stored = window.localStorage.getItem("curricula:theme");
    const prefersDark =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    const isDark = stored === "dark" || (stored === "system" && prefersDark);
    const root = document.documentElement;
    root.dataset.theme = isDark ? "dark" : "light";
    root.classList.toggle("dark", isDark);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", isDark ? "#131516" : "#f6f2ea");
  } catch {
    // Ignore storage access restrictions
  }
})();
