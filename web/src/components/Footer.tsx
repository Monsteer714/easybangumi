import { Link } from 'react-router-dom'
import { LogoMark } from './Logo'

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="site-footer__brand">
        <LogoMark />
        <div>
          <strong>EasyBangumi</strong>
          <span>ANIME TRACKER</span>
        </div>
      </div>
      <div className="site-footer__meta">
        <span>数据来源 Bangumi</span>
        <Link to="/manage">架构与入库</Link>
        <span>© 2026 EasyBangumi</span>
      </div>
    </footer>
  )
}
