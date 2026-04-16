import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./renderer/index.html", "./renderer/src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      keyframes: {
        shake: {
          "0%, 100%": { transform: "translateX(0)" },
          "20%": { transform: "translateX(-8px)" },
          "40%": { transform: "translateX(8px)" },
          "60%": { transform: "translateX(-6px)" },
          "80%": { transform: "translateX(6px)" },
        },
      },
      animation: {
        shake: "shake 0.4s ease-in-out",
      },
      colors: {
        "bg-page": "var(--bg-page)",
        "bg-card": "var(--bg-card)",
        "bg-modal": "var(--bg-modal)",
        "fg-white": "var(--fg-white)",
        "fg-muted": "var(--fg-muted)",
        accent: "var(--accent)",
        "fg-blue": "var(--fg-blue)",
        "fg-green": "var(--fg-green)",
        "fg-yellow": "var(--fg-yellow)",
        "fg-red": "var(--fg-red)",
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
      },
    },
  },
  plugins: [],
};

export = config;
