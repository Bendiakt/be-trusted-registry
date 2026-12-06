/**
 * CompanyMap — admin-only map of located companies (Google Maps JavaScript API).
 *
 * Data: GET /api/admin/companies/map → { data: [{ id, name, lat, lng, level, city, country, address, precision }], counts }
 * Key:  VITE_GOOGLE_MAPS_BROWSER_KEY (build-time; restrict it to mydd.work referrers
 *       and the Maps JavaScript API in Google Cloud). Without it, a list is shown instead.
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'

const LEVEL_COLORS = ['#888888', '#CD7F32', '#A8A9AD', '#C9A84C']

let mapsPromise = null
/** Loads the Maps JS API once per page. */
export function loadGoogleMaps (key) {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'))
  if (window.google?.maps) return Promise.resolve(window.google.maps)
  if (mapsPromise) return mapsPromise
  mapsPromise = new Promise((resolve, reject) => {
    window.__myddMapsReady = () => resolve(window.google.maps)
    const s = document.createElement('script')
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__myddMapsReady`
    s.async = true
    s.onerror = () => { mapsPromise = null; reject(new Error('Google Maps failed to load')) }
    document.head.appendChild(s)
  })
  return mapsPromise
}

export default function CompanyMap ({ apiKey = import.meta.env.VITE_GOOGLE_MAPS_BROWSER_KEY }) {
  const { t } = useTranslation()
  const ref = useRef(null)
  const [points, setPoints] = useState([])
  const [counts, setCounts] = useState(null)
  const [error, setError]   = useState('')

  useEffect(() => {
    api.get('/api/admin/companies/map')
      .then(res => { setPoints(res.data?.data || []); setCounts(res.data?.counts || null) })
      .catch(() => setError(t('admin.map.load_error')))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!apiKey || !ref.current) return
    let cancelled = false
    loadGoogleMaps(apiKey).then(maps => {
      if (cancelled || !ref.current) return
      const map = new maps.Map(ref.current, { center: { lat: 24, lng: 30 }, zoom: 2, mapTypeControl: false, streetViewControl: false })
      if (!points.length) return
      const bounds = new maps.LatLngBounds()
      const info = new maps.InfoWindow()
      for (const p of points) {
        const marker = new maps.Marker({
          map, position: { lat: p.lat, lng: p.lng }, title: p.name,
          icon: { path: maps.SymbolPath.CIRCLE, scale: 7, fillColor: LEVEL_COLORS[p.level] || LEVEL_COLORS[0], fillOpacity: 0.95, strokeColor: '#111', strokeWeight: 1 },
        })
        marker.addListener('click', () => {
          const div = document.createElement('div')
          div.style.color = '#111'
          const strong = document.createElement('strong'); strong.textContent = p.name
          const line = document.createElement('div'); line.textContent = `L${p.level} · ${p.city || ''} ${p.country || ''}`
          const addr = document.createElement('div'); addr.textContent = p.address || ''; addr.style.fontSize = '12px'
          div.append(strong, line, addr)
          info.setContent(div)
          info.open({ map, anchor: marker })
        })
        bounds.extend({ lat: p.lat, lng: p.lng })
      }
      if (points.length === 1) { map.setCenter(bounds.getCenter()); map.setZoom(12) } else map.fitBounds(bounds)
    }).catch(() => { if (!cancelled) setError(t('admin.map.maps_error')) })
    return () => { cancelled = true }
  }, [apiKey, points]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div data-testid="company-map">
      {counts && (
        <div data-testid="company-map-counts" style={{ display: 'flex', gap: '1.25rem', fontSize: '0.85rem', color: '#aaa', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
          <span>{t('admin.map.located')}: <strong style={{ color: '#2ecc71' }}>{counts.located}</strong></span>
          <span>{t('admin.map.pending')}: <strong style={{ color: '#C9A84C' }}>{counts.pending}</strong></span>
          <span>{t('admin.map.not_located')}: <strong style={{ color: '#888' }}>{counts.not_located}</strong></span>
        </div>
      )}
      {error && <div style={{ color: '#ff6b6b', fontSize: '0.85rem', marginBottom: '0.75rem' }}>{error}</div>}
      {apiKey ? (
        <div ref={ref} data-testid="company-map-canvas" style={{ width: '100%', height: '520px', borderRadius: '10px', border: '1px solid #333', background: '#1a1a1a' }} />
      ) : (
        <>
          <div data-testid="company-map-no-key" style={{ color: '#C9A84C', fontSize: '0.85rem', marginBottom: '0.75rem' }}>{t('admin.map.no_key')}</div>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: '0.85rem', color: '#ccc' }}>
            {points.map(p => (
              <li key={p.id} style={{ padding: '0.35rem 0', borderBottom: '1px solid #222' }}>
                <strong>{p.name}</strong> · L{p.level} · {p.city} {p.country} — {p.lat.toFixed(4)}, {p.lng.toFixed(4)}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
