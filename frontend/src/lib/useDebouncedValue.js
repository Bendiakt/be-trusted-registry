import { useEffect, useState } from 'react'

/**
 * `value`, updated only once it has stopped changing for `delayMs`.
 * Used for search boxes: one request per pause in typing instead of one per key,
 * which kept anonymous visitors under the registry rate limit (30 req/min per IP).
 */
export default function useDebouncedValue (value, delayMs = 300) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(id)
  }, [value, delayMs])
  return debounced
}
