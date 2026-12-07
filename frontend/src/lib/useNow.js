import { useEffect, useState } from 'react'

/**
 * Current time in ms, refreshed every `intervalMs`.
 * Rendering must stay pure, so components read the clock through this hook
 * instead of calling Date.now() while rendering. Relative labels
 * ("5 min ago", "expires in 3 days") also stay current while the page is open.
 */
export default function useNow (intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}
