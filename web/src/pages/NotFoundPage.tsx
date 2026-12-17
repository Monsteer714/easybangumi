import { Link } from 'react-router-dom'
import { Compass, Home, Radio } from 'lucide-react'
import { LogoMark } from '../components/Logo'

export function NotFoundPage() {
  return (
    <div className="page notfound-page">
      <div className="notfound-card">
        <span className="notfound-card__mark">
          <LogoMark />
        </span>
        <span className="notfound-card__code">404</span>
        <h1>页面不存在</h1>
        <p>链接可能已失效，或内容已被移除。</p>
        <div className="notfound-card__actions">
          <Link to="/" className="btn btn--primary btn--sm">
            <Home size={14} /> 回到首页
          </Link>
          <Link to="/index" className="btn btn--ghost btn--sm">
            <Compass size={14} /> 逛番剧索引
          </Link>
          <Link to="/rooms" className="btn btn--ghost btn--sm">
            <Radio size={14} /> 去放映室
          </Link>
        </div>
      </div>
    </div>
  )
}
