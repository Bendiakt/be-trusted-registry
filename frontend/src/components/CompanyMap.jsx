/**
 * CompanyMap — admin-only map of located companies (Leaflet + Geoapify raster tiles,
 * OpenStreetMap data).
 *
 * Data: GET /api/admin/companies/map → { data: [{ id, name, lat, lng, level, city, country, address, precision }], counts }
 * Key:  VITE_GEOAPIFY_BROWSER_KEY (build-time; restrict it to the mydd.work origin in the
 *       Geoapify project). It is only used to load map tiles. Without it, a list is shown instead.
 * Leaflet is loaded on demand so it stays out of the main bundle.
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'

const LEVEL_COLORS = ['#888888', '#CD7F32', '#A8A9AD', '#C9A84C']
const TILE_STYLE = 'dark-matter'
const ATTRIBUTION = 'Powered by <a href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer">Geoapify</a>'
  + ' | <a href="https://openmaptiles.org/" target="_blank" rel="noopener noreferrer">© OpenMapTiles</a>'
  + ' <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>'

export function tileUrl (key) {
  return `https://maps.geoapify.com/v1/tile/${TILE_STYLE}/{z}/{x}/{y}{r}.png?apiKey=${encodeURIComponent(key)}`
}

/** Loads Leaflet (JS + CSS) once per page. */
async function loadLeaflet () {
  const [mod] = await Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')])
  return mod.default || mod
}

/** Popup content built from text nodes (company names are user input). */
function popupNode (p) {
  const div = document.createElement('div')
  const strong = document.createElement('strong'); strong.textContent = p.name
  const line = document.createElement('div'); line.textContent = `L${p.level} · ${p.city || ''} ${p.country || ''}`
  const addr = document.createElement('div'); addr.textContent = p.address || ''; addr.style.fontSize = '12px'
  div.append(strong, line, addr)
  return div
}

export default function CompanyMap ({ apiKey = import.meta.env.VITE_GEOAPIFY_BROWSER_KEY }) {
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
    let map = null
    loadLeaflet().then(L => {
      if (cancelled || !ref.current) return
      map = L.map(ref.current, { center: [24, 30], zoom: 2, worldCopyJump: true })
      L.tileLayer(tileUrl(apiKey), { maxZoom: 20, attribution: ATTRIBUTION }).addTo(map)
      if (!points.length) return
      const latLngs = []
      for (const p of points) {
        L.circleMarker([p.lat, p.lng], {
          radius: 7, color: '#111', weight: 1,
          fillColor: LEVEL_COLORS[p.level] || LEVEL_COLORS[0], fillOpacity: 0.95,
        }).bindTooltip(p.name).bindPopup(popupNode(p)).addTo(map)
        latLngs.push([p.lat, p.lng])
      }
      if (latLngs.length === 1) map.setView(latLngs[0], 12)
      else map.fitBounds(latLngs, { padding: [30, 30] })
    }).catch(() => { if (!cancelled) setError(t('admin.map.maps_error')) })
    return () => { cancelled = true; if (map) map.remove() }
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
