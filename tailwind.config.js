/** @type {import('tailwindcss').Config} */

// Frogfin fork: the app's accent is green, not purple. Upstream's purple-*
// classes are kept and point at Tailwind's green scale, so merges stay small.
const colors = require("tailwindcss/colors");

module.exports = {
  darkMode: "class",
  content: ["./app/**/*.{js,jsx,ts,tsx}", "./components/**/*.{js,jsx,ts,tsx}"],
  theme: {
    extend: {
      colors: { purple: colors.green },
    },
  },
  plugins: [],
};
