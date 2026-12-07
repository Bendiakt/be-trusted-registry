import { useState, useCallback } from 'react'

// ── useToast ──────────────────────────────────────────────────────────────────
// Returns [toasts, showToast].
// showToast(message, type?) — type: 'success' | 'error' | 'info'
// Toasts auto-dismiss after 3.5 s.
export function useToast() {
  const [toasts, setToasts] = useState([])

  const showToast = useCallback((message, type = 'success') => {
    const id = Date.now() + Math.random()
    setToasts(prev => [...prev, { id, message, type }])
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id))
    }, 3500)
  }, [])

  return [toasts, showToast]
}
