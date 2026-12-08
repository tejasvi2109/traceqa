// Tailwind v4 runs as a single PostCSS plugin (no tailwind.config.js needed:
// theme tokens live in CSS via @theme, see src/app/globals.css).
const config = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};

export default config;
