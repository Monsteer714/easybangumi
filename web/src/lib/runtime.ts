/**
 * Demo mode is opt-in. Production builds and the default dev server use the
 * real API only; set `VITE_DEMO_MODE=true` (or run `npm run dev:demo`) to load
 * the local seed catalog, sample streams, and mock admin data.
 */
export const DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true'
