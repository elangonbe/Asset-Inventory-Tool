/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        kellanova: {
          blue: '#1F4E79',
          red: '#C00000',
          gold: '#D4A017',
        },
      },
    },
  },
  plugins: [],
}
