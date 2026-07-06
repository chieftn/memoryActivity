import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Cross-origin isolation is required for performance.measureUserAgentSpecificMemory().
const crossOriginIsolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: { headers: crossOriginIsolation },
  preview: { headers: crossOriginIsolation },
})
