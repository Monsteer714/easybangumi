import { useEffect } from 'react'
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom'
import { AppShell } from './components/AppShell'
import { BangumiCallbackNotice } from './components/BangumiCallbackNotice'
import { AnimeRedirect, BrowseRedirect } from './components/LegacyRedirects'
import { AuthProvider } from './context/AuthContext'
import { CatalogProvider } from './context/CatalogContext'
import { LibraryProvider } from './context/LibraryContext'
import { ThemeProvider } from './context/ThemeContext'
import { ToastProvider } from './context/ToastContext'
import { ActivityPage } from './pages/ActivityPage'
import { HomePage } from './pages/HomePage'
import { IndexPage } from './pages/IndexPage'
import { WatchPage } from './pages/WatchPage'
import { RoomsPage } from './pages/RoomsPage'
import { RoomPage } from './pages/RoomPage'
import { LibraryPage } from './pages/LibraryPage'
import { HistoryPage } from './pages/HistoryPage'
import { LoginPage } from './pages/LoginPage'
import { ManagePage } from './pages/ManagePage'
import { NotFoundPage } from './pages/NotFoundPage'

export function ScrollToTop() {
  const { pathname } = useLocation()
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [pathname])
  return null
}

export default function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <AuthProvider>
          <CatalogProvider>
            <LibraryProvider>
              <ToastProvider>
                <ScrollToTop />
                <BangumiCallbackNotice />
                <Routes>
                  <Route path="login" element={<LoginPage />} />
                  <Route path="/" element={<HomePage />} />
                  <Route path="index" element={<IndexPage />} />
                  <Route element={<AppShell />}>
                    <Route path="browse" element={<BrowseRedirect />} />
                    <Route path="anime/:slug" element={<AnimeRedirect />} />
                    <Route path="watch/:slug/:ep" element={<WatchPage />} />
                    <Route path="rooms" element={<RoomsPage />} />
                    <Route path="rooms/:roomId" element={<RoomPage />} />
                    <Route path="library" element={<LibraryPage />} />
                    <Route path="history" element={<HistoryPage />} />
                    <Route path="activity" element={<ActivityPage />} />
                    <Route path="manage" element={<ManagePage />} />
                    <Route path="*" element={<NotFoundPage />} />
                  </Route>
                </Routes>
              </ToastProvider>
            </LibraryProvider>
          </CatalogProvider>
        </AuthProvider>
      </BrowserRouter>
    </ThemeProvider>
  )
}
