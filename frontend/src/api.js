import axios from 'axios'

const api = axios.create({ baseURL: '/api' })

// ── Session ────────────────────────────────────────────────────────────────

export const getSession    = () => api.get('/session')
export const clearSession  = () => api.delete('/session')

// ── Inventory ──────────────────────────────────────────────────────────────

export const uploadInventory = (file) => {
  const fd = new FormData()
  fd.append('file', file)
  return api.post('/inventory/upload', fd)
}
export const getInventorySummary = (uploadId) =>
  api.get(`/inventory/${uploadId}/summary`)
export const listSheets = (uploadId) =>
  api.get(`/inventory/${uploadId}/sheets`)
export const getSheet = (uploadId, sheetName) =>
  api.get(`/inventory/${uploadId}/sheet/${encodeURIComponent(sheetName)}`)

// ── Discovery ──────────────────────────────────────────────────────────────

export const startDiscovery = (payload) =>
  api.post('/discovery/start', payload)
export const getDiscovery = (sessionId) =>
  api.get(`/discovery/${sessionId}`)
export const cancelDiscovery = (sessionId) =>
  api.delete(`/discovery/${sessionId}`)
export const updateDiscoveryDevice = (sessionId, deviceIp, updates) =>
  api.patch(`/discovery/${sessionId}/device/${encodeURIComponent(deviceIp)}`, updates)
export const addNeighborToQueue = (sessionId, body) =>
  api.post(`/discovery/${sessionId}/add-neighbor`, body)
export const exportDiscovery = (sessionId) =>
  downloadFile(`/api/export/discovery/${sessionId}`)

// ── RFC ────────────────────────────────────────────────────────────────────

export const listRFCs = () => api.get('/rfc')
export const createRFC = (body) => api.post('/rfc', body)
export const updateRFC = (id, updates) => api.put(`/rfc/${id}`, updates)
export const deleteRFC = (id) => api.delete(`/rfc/${id}`)
export const addDeviceToRFC = (body) => api.post('/rfc/add-device', body)
export const removeDeviceFromRFC = (rfcId, deviceId) =>
  api.delete(`/rfc/${rfcId}/devices/${deviceId}`)

// ── Preview & Generate ─────────────────────────────────────────────────────

export const previewChanges = (uploadId) =>
  api.get('/preview', { params: { upload_id: uploadId } })
export const generateInventory = (body) =>
  downloadFile('/api/generate', 'POST', body)

// ── Validation ─────────────────────────────────────────────────────────────

export const validateInventory = (uploadId) =>
  api.get('/validate', { params: { upload_id: uploadId } })
export const exportValidation = (uploadId) =>
  downloadFile(`/api/validate/export?upload_id=${uploadId}`)

// ── Search ─────────────────────────────────────────────────────────────────

export const searchInventory = (uploadId, params) =>
  api.get('/search', { params: { upload_id: uploadId, ...params } })

// ── EOL ────────────────────────────────────────────────────────────────────

export const getEOL = (uploadId) =>
  api.get('/eol', { params: { upload_id: uploadId } })
export const exportEOL = (uploadId) =>
  downloadFile(`/api/export/eol?upload_id=${uploadId}`)

// ── Audit ──────────────────────────────────────────────────────────────────

export const getAudit = (params) => api.get('/audit', { params })
export const clearAudit = () => api.delete('/audit')

// ── Exports ────────────────────────────────────────────────────────────────

export const exportDiffReport = (uploadId) =>
  downloadFile(`/api/export/diff-report?upload_id=${uploadId}`)

export const exportAllReports = (uploadId) =>
  downloadFile(`/api/export/all?upload_id=${uploadId}`)

// ── Helper ─────────────────────────────────────────────────────────────────

function downloadFile(url, method = 'GET', body = null) {
  return fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
    .then(async (res) => {
      if (!res.ok) {
        const text = await res.text()
        throw new Error(text || `HTTP ${res.status}`)
      }
      const disposition = res.headers.get('content-disposition') || ''
      const match = disposition.match(/filename="?([^"]+)"?/)
      const filename = match ? match[1] : 'download.xlsx'
      const blob = await res.blob()
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = filename
      link.click()
      URL.revokeObjectURL(link.href)
    })
}
