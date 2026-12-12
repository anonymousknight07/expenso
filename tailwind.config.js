import typography from "@tailwindcss/typography";

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        // Accent: ember orange. The token keeps its historical name ("yellow")
        // so existing utilities (text-yellow, bg-yellow/10 ...) follow the new brand.
        yellow: {
          DEFAULT: "#EA5A0C",
          50: "#FFF4EC",
          100: "#FFE6D3",
          200: "#FFC9A3",
          300: "#FFA668",
          400: "#F97F36",
          500: "#EA5A0C",
          600: "#D14A04",
          700: "#B03C03",
          800: "#8A3006",
          900: "#5E2205",
        },
        amber: {
          200: "#FFE6D3",
          300: "#FFC9A3",
          400: "#F97F36",
          500: "#EA5A0C",
          600: "#D14A04",
          700: "#B03C03",
          800: "#8A3006",
        },
        ink: {
          DEFAULT: "#111111",
          soft: "#1c1c1c",
          card: "#ffffff",
          raise: "#f6f6f6",
        },
        canvas: "#F0F0F0",
        ember: {
          900: "#4a0000",
          800: "#7a0b00",
          700: "#a81500",
          600: "#d13a05",
          500: "#e8590c",
          300: "#f6a05a",
          200: "#fbd29a",
          100: "#fde7c4",
        },
      },
      fontFamily: {
        sans: ["DM Sans", "Inter", "system-ui", "Helvetica", "Arial", "sans-serif"],
        serif: ["DM Sans", "Inter", "system-ui", "sans-serif"],
      },
      borderRadius: {
        "4xl": "2rem",
      },
      boxShadow: {
        card: "0 1px 2px rgba(17,17,17,0.04), 0 8px 24px -12px rgba(17,17,17,0.10)",
        pop: "0 20px 50px -20px rgba(17,17,17,0.35)",
      },
    },
  },
  plugins: [typography],
};
