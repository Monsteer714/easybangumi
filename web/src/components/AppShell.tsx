import { Outlet } from 'react-router-dom'
import { SiteHeader } from './SiteHeader'
import { useCatalog } from '../context/CatalogContext'

export function AppShell() {
  const { source, isLoading } = useCatalog()

  return (
    <div className="app-shell">
      <SiteHeader variant="solid" />
      {!isLoading && source === 'unavailable' && (
        <div className="catalog-banner" role="status">
          目录 API 暂不可达，页面不会用演示数据代替。请确认后端已启动。
        </div>
      )}
      <div className="app-shell__main">
        <Outlet />
      </div>
    </div>
  )
}
