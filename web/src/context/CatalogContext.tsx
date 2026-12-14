import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { listAnime } from '../api/catalog'
import { animeList, animeMap } from '../data/anime'
import { mapCatalogItems } from '../data/apiCatalog'
import { DEMO_MODE } from '../lib/runtime'
import type { Anime } from '../types'

export type CatalogSource = 'loading' | 'demo' | 'api' | 'unavailable'

interface CatalogContextValue {
  items: Anime[]
  source: CatalogSource
  isLoading: boolean
  error: string | null
  refresh: () => Promise<void>
  apiIdFor: (slug: string) => string | undefined
}

const CatalogContext = createContext<CatalogContextValue | null>(null)
const REQUEST_TIMEOUT_MS = 5_000

export function CatalogProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Anime[]>(() => (DEMO_MODE ? animeList : []))
  const [source, setSource] = useState<CatalogSource>('loading')
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [apiIds, setApiIds] = useState<ReadonlyMap<string, string>>(() => new Map())
  const mountedRef = useRef(true)
  const requestId = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  const refresh = useCallback(async () => {
    const id = ++requestId.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    if (mountedRef.current) setIsLoading(true)
    try {
      const result = await listAnime(
        { pageSize: 48, sort: 'popularity' },
        { signal: controller.signal },
      )
      if (!mountedRef.current || id !== requestId.current) return
      setItems(mapCatalogItems(result.items, DEMO_MODE ? animeMap : undefined))
      setApiIds(new Map(result.items.map((item) => [item.slug, item.id])))
      setSource('api')
      setError(null)
    } catch (reason) {
      if (!mountedRef.current || id !== requestId.current) return
      if (DEMO_MODE) {
        setItems(animeList)
        setApiIds(new Map())
        setSource('demo')
      } else {
        // Keep the last successful catalog on a transient refresh failure so a
        // post-import reload cannot blank browse or the admin dropdowns.
        setSource((prev) => (prev === 'api' ? 'api' : 'unavailable'))
      }
      setError(reason instanceof Error ? reason.message : 'API unavailable')
    } finally {
      window.clearTimeout(timer)
      if (abortRef.current === controller) abortRef.current = null
      if (mountedRef.current && id === requestId.current) setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    let active = true
    queueMicrotask(() => {
      if (active) void refresh()
    })
    return () => {
      active = false
      mountedRef.current = false
      requestId.current += 1
      abortRef.current?.abort()
    }
  }, [refresh])

  const apiIdFor = useCallback((slug: string) => apiIds.get(slug), [apiIds])

  const value = useMemo<CatalogContextValue>(
    () => ({ items, source, isLoading, error, refresh, apiIdFor }),
    [items, source, isLoading, error, refresh, apiIdFor],
  )

  return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>
}

export function useCatalog(): CatalogContextValue {
  const value = useContext(CatalogContext)
  if (!value) throw new Error('useCatalog must be used inside CatalogProvider')
  return value
}
