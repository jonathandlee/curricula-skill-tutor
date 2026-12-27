import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        serif: ["var(--font-serif)", "Georgia", "Cambria", "serif"],
        sans: ["var(--font-sans)", "system-ui", "-apple-system", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "SFMono-Regular", "monospace"],
      },
      colors: {
        parchment: {
          50: "var(--bg-surface)",
          100: "var(--bg-canvas)",
          200: "var(--bg-recessed)",
          300: "var(--border-subtle)",
        },
        ink: {
          primary: "var(--ink-primary)",
          secondary: "var(--ink-secondary)",
          muted: "var(--ink-muted)",
        },
        pine: {
          DEFAULT: "var(--accent-primary)",
          hover: "var(--accent-primary-hover)",
          soft: "var(--accent-primary-soft)",
        },
        ochre: {
          DEFAULT: "var(--accent-ochre)",
          soft: "var(--accent-ochre-soft)",
        },
        emeraldStudio: {
          DEFAULT: "var(--status-mastered)",
          soft: "var(--status-mastered-soft)",
        },
        crimsonStudio: {
          DEFAULT: "var(--status-alert)",
          soft: "var(--status-alert-soft)",
        },
      },
    },
  },
  plugins: [],
};

export default config;
