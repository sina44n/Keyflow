import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { initPwaInstall } from './utils/pwaInstall'

// Capture early beforeinstallprompt and register minimal PWA worker once at boot
if (typeof window !== 'undefined') {
  initPwaInstall()
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
