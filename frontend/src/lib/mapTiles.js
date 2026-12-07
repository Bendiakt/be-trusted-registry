import { apiUrl } from './api'

/** Tile URL template for the admin map: tiles are proxied by the backend (admin session only). */
export function tileUrl () {
  return apiUrl('/api/admin/map-tiles/{z}/{x}/{y}{r}.png')
}
