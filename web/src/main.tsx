import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles/base.css'
import './styles/components.css'
import './styles/pages-core.css'
import './styles/pages-watch.css'
import './styles/pages-rooms.css'
import './styles/pages-manage.css'
import './styles/typography.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
