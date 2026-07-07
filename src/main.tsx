import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import AppAlternate from './AppAlternate.tsx'
import './index.css'

// StrictMode intentionally omitted: its dev-only double-invocation of renders
// and effects would skew the performance counters shown in the banner.
// Load the stripped-down Portal (unmount) harness at /?alt.
const Root = new URLSearchParams(location.search).has('alt') ? AppAlternate : App
createRoot(document.getElementById('root')!).render(<Root />)
