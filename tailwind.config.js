/** @type {import('tailwindcss').Config} */
const token = (name) => `var(--${name})`

export default {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{ts,tsx}'],
  theme: {
    // Only the app's own tokens, so every colour follows the light and dark theme
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      bg: token('bg'),
      panel: token('panel'),
      hover: token('hover'),
      track: token('track'),
      line: token('line'),
      control: token('control'),
      ink: token('ink'),
      muted: token('muted'),
      'on-ink': token('on-ink'),
      critical: token('critical'),
      good: token('good')
    },
    extend: {
      fontFamily: { sans: ['"Segoe UI Variable Text"', '"Segoe UI"', 'system-ui', 'sans-serif'] }
    }
  },
  plugins: []
}
