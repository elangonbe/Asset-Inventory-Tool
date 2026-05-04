import { useState } from 'react'
import { Search, Download, Info } from 'lucide-react'
import { searchInventory } from '../api.js'

const REGIONS       = ['', 'KNA', 'KEU', 'KAP', 'KLA', 'MENAT']
const LOCATION_TYPES= ['', 'Plant', 'Corporate Office', 'Data center', 'Warehouse', 'RSO']
const SHEETS = [
  '', 'Routers', 'Routers (F5)', 'Routers (Security)', 'Switches',
  'External Switches', 'Wireless Access Points', 'Wireless WLC', 'SDWAN',
]

export default function SearchView({ uploadId }) {
  const [query, setQuery]     = useState('')
  const [region, setRegion]   = useState('')
  const [sheet, setSheet]     = useState('')
  const [oem, setOem]         = useState('')
  const [locType, setLocType] = useState('')
  const [results, setResults] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError]     = useState(null)

  const doSearch = async (overrideQuery) => {
    if (!uploadId) { setError('Upload an inventory first'); return }
    setLoading(true)
    setError(null)
    const q = overrideQuery !== undefined ? overrideQuery : query
    try {
      const res = await searchInventory(uploadId, {
        q: q || undefined,
        region: region || undefined,
        sheet: sheet || undefined,
        oem: oem || undefined,
        location_type: locType || undefined,
      })
      setResults(res.data)
      if (overrideQuery !== undefined) setQuery(overrideQuery)
    } catch (e) {
      setError(e.response?.data?.detail || e.message)
    } finally {
      setLoading(false)
    }
  }

  const exportCSV = () => {
    if (!results?.results?.length) return
    const rows = results.results
    const keys = [...new Set(rows.flatMap(Object.keys))].filter((k) => !k.startsWith('_'))
    const csv = [keys.join(','), ...rows.map((r) =>
      keys.map((k) => JSON.stringify(r[k] ?? '')).join(',')
    )].join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'Kellanova_Search_Results.csv'
    a.click()
  }

  // Derive column headers from results
  const allKeys = results?.results?.length
    ? [...new Set(results.results.flatMap(Object.keys))].filter((k) => !k.startsWith('_'))
    : []

  // Build a helpful partial-query suggestion when token mode kicked in
  const tokenSuggestion = results?.match_type === 'token' && results.query
    ? (() => {
        const parts = results.query.split(/[-\s_]+/).filter(Boolean)
        return parts.length > 1
          ? `Showing results matching all of: ${parts.map(p => `"${p}"`).join(', ')}`
          : null
      })()
    : null

  // Highlight helper
  const highlight = (text, q) => {
    if (!q || !text) return String(text ?? '')
    const safeQ = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const regex = new RegExp(`(${safeQ})`, 'gi')
    const parts = String(text).split(regex)
    return parts.map((p, i) =>
      regex.test(p) ? <mark key={i} className="bg-yellow-200 rounded-sm px-0.5">{p}</mark> : p
    )
  }

  return (
    <div className="space-y-5 max-w-screen-xl">
      <div>
        <h1 className="text-xl font-bold text-gray-800">Search Inventory</h1>
        <p className="text-gray-500 text-sm mt-1">Search across all sheets by any field — hostname, IP, serial, model, location…</p>
      </div>

      {/* Search bar */}
      <div className="card p-4 space-y-3">
        <div className="flex gap-2">
          <input
            className="input flex-1"
            placeholder="e.g. us-seac-rtr, 10.1.2.3, C9300, N9K-C93180YC"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && doSearch()}
          />
          <button onClick={() => doSearch()} disabled={loading} className="btn-primary">
            <Search size={15} /> {loading ? 'Searching…' : 'Search'}
          </button>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label className="label">Region</label>
            <select className="input text-xs" value={region} onChange={(e) => setRegion(e.target.value)}>
              {REGIONS.map((r) => <option key={r} value={r}>{r || 'All Regions'}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Sheet / Device Type</label>
            <select className="input text-xs" value={sheet} onChange={(e) => setSheet(e.target.value)}>
              {SHEETS.map((s) => <option key={s} value={s}>{s || 'All Sheets'}</option>)}
            </select>
          </div>
          <div>
            <label className="label">OEM</label>
            <select className="input text-xs" value={oem} onChange={(e) => setOem(e.target.value)}>
              <option value="">All OEMs</option>
              <option>Cisco</option>
              <option>Aruba</option>
              <option>F5</option>
              <option>Silver Peak</option>
            </select>
          </div>
          <div>
            <label className="label">Location Type</label>
            <select className="input text-xs" value={locType} onChange={(e) => setLocType(e.target.value)}>
              {LOCATION_TYPES.map((t) => <option key={t} value={t}>{t || 'All Types'}</option>)}
            </select>
          </div>
        </div>
      </div>

      {error && <div className="card p-3 bg-red-50 border-red-200 text-red-700 text-sm">{error}</div>}

      {/* Results */}
      {results && (
        <div className="space-y-2">
          {/* Result header */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="text-sm text-gray-700 font-medium">
                {results.count} result{results.count !== 1 ? 's' : ''}
                {results.query && (
                  <span className="text-gray-400 font-normal"> for "{results.query}"</span>
                )}
              </span>
              {tokenSuggestion && (
                <span className="flex items-center gap-1 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2.5 py-0.5">
                  <Info size={11} /> {tokenSuggestion}
                </span>
              )}
            </div>
            {results.count > 0 && (
              <button onClick={exportCSV} className="btn-secondary text-xs">
                <Download size={12} /> Export CSV
              </button>
            )}
          </div>

          {results.count === 0 ? (
            <div className="card p-8 text-center space-y-3">
              <Search className="mx-auto text-gray-300" size={32} />
              <p className="text-gray-500 font-medium">No devices found for "{results.query}"</p>
              <p className="text-gray-400 text-xs">
                Try a shorter term — e.g.{' '}
                {results.query?.includes('-')
                  ? <>
                      <button
                        className="text-blue-600 underline font-medium"
                        onClick={() => doSearch(results.query.split('-').slice(0, 2).join('-'))}
                      >
                        {results.query.split('-').slice(0, 2).join('-')}
                      </button>
                      {' '}or{' '}
                      <button
                        className="text-blue-600 underline font-medium"
                        onClick={() => doSearch(results.query.split('-')[1] || results.query)}
                      >
                        {results.query.split('-')[1] || results.query}
                      </button>
                    </>
                  : 'part of the hostname, an IP address, or a serial number'
                }
              </p>
            </div>
          ) : (
            <div className="card overflow-x-auto max-h-[60vh] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-[#1F4E79] text-white sticky top-0">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Sheet</th>
                    {allKeys.slice(0, 12).map((k) => (
                      <th key={k} className="px-3 py-2 text-left font-medium whitespace-nowrap">{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {results.results.map((row, i) => (
                    <tr key={i} className="hover:bg-gray-50">
                      <td className="px-3 py-1.5 whitespace-nowrap">
                        <span className="badge-blue">{row._sheet}</span>
                      </td>
                      {allKeys.slice(0, 12).map((k) => (
                        <td key={k} className="px-3 py-1.5 max-w-[200px] truncate text-gray-700"
                            title={String(row[k] ?? '')}>
                          {results.match_type === 'exact' && results.query
                            ? highlight(row[k], results.query)
                            : (row[k] ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
