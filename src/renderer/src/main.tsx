import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { I18nProvider } from './i18n'
import './styles/fonts'
import './styles/index.css'
import { applyDensity, recoverLayoutReset, resolveDensity, storedDensity } from './lib/density'
import { storedUiScale, zoomFor } from './lib/uiScale'
import { installCaptionInsets } from './lib/captionInsets'
import { isMac } from './lib/platform'

// Apply the saved UI zoom and density before first paint so there's no visible
// resize on load. Settings ▸ 一般 lets them change both; this reads whatever
// they last chose, and falls back to the default in lib/uiScale.
recoverLayoutReset()
const scale = storedUiScale()
document.body.style.setProperty('--app-zoom', String(zoomFor(scale)))
applyDensity(resolveDensity(scale, storedDensity()))

// Where the OS draws its window buttons, as two root custom properties — after
// the zoom above, because the reservation is divided by it.
installCaptionInsets(isMac)

// A file dropped outside a drop zone would otherwise make the browser open it,
// navigating away from the app. Only the default action is cancelled; React
// handlers on a real drop zone still run.
for (const type of ['dragover', 'drop']) document.addEventListener(type, (e) => e.preventDefault())

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </React.StrictMode>
)
