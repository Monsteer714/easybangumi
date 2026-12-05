import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { listAnime } from '../api/catalog'
import { animeList, animeMap } from '../data/anime'
import { mapCatalogItems } from '../data/apiCatalog'
import type { Anime } from '../types'

export type CatalogSource = 'demo' | 'api'

interface CatalogContextValue {
  items: Anime[]
  source: CatalogSource
  isLoading: boolean
}

const CatalogContext = createContext<CatalogContextValue | null>(null)
const REQUEST_TIMEOUT_MS = 5_000

export function CatalogProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Anime[]>(animeList)
  const [source, setSource] = useState<CatalogSource>('demo')
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

    listAnime({ pageSize: 48, sort: 'popularity' }, { signal: controller.signal })
      .then((result) => {
        if (!active) return
        setItems(mapCatalogItems(result.items, animeMap))
        setSource('api')
      })
      .catch(() => {
        if (!active) return
        setSource('demo')
      })
      .finally(() => {
        window.clearTimeout(timer)
        if (active) setIsLoading(false)
      })

    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [])

  const value = useMemo<CatalogContextValue>(
    () => ({ items, source, isLoading }),
    [items, source, isLoading],
  )

  return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>
}

export function useCatalog(): CatalogContextValue {
  const value = useContext(CatalogContext)
  if (!value) throw new Error('useCatalog must be used inside CatalogProvider')
  return value
}
