import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'

// StrictMode intentionally omitted: its dev-only double-invocation of renders
// and effects would skew the performance counters shown in the banner.
createRoot(document.getElementById('root')!).render(<App />)
