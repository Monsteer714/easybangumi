import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles/base.css'
import './styles/components.css'
import './styles/pages-core.css'
import './styles/pages-watch.css'
import './styles/pages-rooms.css'
import './styles/pages-history.css'
import './styles/pages-activity.css'
import './styles/pages-manage.css'
import './styles/pages-home.css'
import './styles/typography.css'
import './styles/site-shell.css'
import './styles/pages-index.css'
import './styles/theme-light.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
