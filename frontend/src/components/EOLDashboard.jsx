import { useState, useEffect } from 'react'
import { BarChart2, Download, RefreshCw } from 'lucide-react'
import { getEOL, exportEOL } from '../api.js'

const STATUS_CONFIG = {
  expired:      { label: 'Expired',           color: 'bg-red-500',    textColor: 'text-red-700',    bg: 'bg-red-50',    border: 'border-red-200' },
  warning_6m:   { label: 'EOS ≤ 6 months',    color: 'bg-orange-400', textColor: 'text-orange-700', bg: 'bg-orange-50', border: 'border-orange-200' },
  warning_12m:  { label: 'EOS ≤ 12 months',   color: 'bg-yellow-400', textColor: 'text-yellow-700', bg: 'bg-yellow-50', border: 'border-yellow-200' },
  ok:           { label: 'OK (> 12 months)',   color: 'bg-green-500',  textColor: 'text-green-700',  bg: 'bg-green-50',  border: 'border-green-200' },
  not_announced:{ label: 'Not Announced',      color: 'bg-gray-400',   textColor: 'text-gray-600',   bg: 'bg-gray-50',   border: 'border-gray-200' },
}

export default function EOLDashboard({ uploadId }) {
  const [data, setData]     = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError]   = useState(null)
  const [view, setView]     = useState('summary')    // summary | by_region | by_type | all
  const [filterStatus, setFilterStatus] = useState('all')

  const load = async () => {
    if (!uploadId) return
    setLoading(true)
    setError(null)
    try {
      const res = await getEOL(uploadId)
      setData(res.data)
    } catch (e) {
      setError(e.response?.data?.detail || e.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { if (uploadId) load() }, [uploadId])

  if (!uploadId) {
    return <div className="card p-12 text-center text-gray-400"><BarChart2 className="mx-auto mb-2" size={32} /><div>Upload an inventory to view EOL analysis</div></div>
  }

  return (
    <div className="space-y-6 max-w-screen-xl">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-800">EOL / EOS Dashboard</h1>
          <p className="text-gray-500 text-sm mt-1">End-of-life and end-of-support status across all inventory</p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} disabled={loading} className="btn-secondary text-sm">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
          {data && (
            <button onClick={() => exportEOL(uploadId)} className="btn-secondary text-sm">
              <Download size={14} /> Export Report
            </button>
          )}
        </div>
      </div>

      {error && <div className="card p-3 bg-red-50 border-red-200 text-red-700 text-sm">{error}</div>}

      {loading && <div className="text-center text-blue-600 animate-pulse py-8">Loading EOL analysis…</div>}

      {data && (
        <>
          {/* Summary cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {Object.entries(STATUS_CONFIG).map(([key, cfg]) => (
              <div key={key} className={`card p-4 ${cfg.bg} ${cfg.border} border cursor-pointer transition-transform hover:scale-[1.02]`}
                   onClick={() => setFilterStatus(filterStatus === key ? 'all' : key)}>
                <div className={`text-2xl font-bold ${cfg.textColor}`}>{data.summary?.[key] ?? 0}</div>
                <div className={`text-xs font-medium mt-1 ${cfg.textColor}`}>{cfg.label}</div>
                {filterStatus === key && <div className="text-xs text-gray-500 mt-1">▼ filtered</div>}
              </div>
            ))}
          </div>

          {/* View tabs */}
          <div className="flex gap-1 bg-gray-100 p-1 rounded-lg w-fit">
            {[['summary','Summary'],['by_region','By Region'],['by_type','By Device Type'],['all','All Devices']].map(([v,l]) => (
              <button key={v} onClick={() => setView(v)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${view === v ? 'bg-white shadow' : 'text-gray-500 hover:text-gray-700'}`}>
                {l}
              </button>
            ))}
          </div>

          {/* Summary view: stacked bars per device type */}
          {view === 'summary' && (
            <div className="card p-5">
              <h2 className="font-semibold text-gray-700 mb-4">EOS Status by Device Type</h2>
              <div className="space-y-4">
                {Object.entries(data.by_device_type || {}).map(([sheet, statuses]) => {
                  const total = Object.values(statuses).reduce((s, arr) => s + arr.length, 0)
                  if (total === 0) return null
                  return (
                    <div key={sheet}>
                      <div className="flex justify-between text-xs text-gray-600 mb-1">
                        <span className="font-medium">{sheet}</span>
                        <span className="text-gray-400">{total} devices</span>
                      </div>
                      <div className="flex h-5 rounded overflow-hidden gap-px">
                        {Object.entries(STATUS_CONFIG).map(([key, cfg]) => {
                          const count = statuses[key]?.length || 0
                          if (count === 0) return null
                          return (
                            <div key={key} className={`${cfg.color} transition-all`}
                                 style={{ width: `${(count / total) * 100}%` }}
                                 title={`${cfg.label}: ${count}`} />
                          )
                        })}
                      </div>
                      <div className="flex gap-3 mt-1 flex-wrap">
                        {Object.entries(STATUS_CONFIG).map(([key, cfg]) => {
                          const count = statuses[key]?.length || 0
                          if (count === 0) return null
                          return <span key={key} className={`text-xs ${cfg.textColor}`}>{cfg.label}: {count}</span>
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* By Region view */}
          {view === 'by_region' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {Object.entries(data.by_region || {}).map(([region, statuses]) => {
                const total = Object.values(statuses).reduce((s, arr) => s + arr.length, 0)
                return (
                  <div key={region} className="card p-4">
                    <div className="flex justify-between items-center mb-3">
                      <span className="font-semibold text-[#1F4E79]">{region || '(No Region)'}</span>
                      <span className="badge-blue">{total}</span>
                    </div>
                    {Object.entries(STATUS_CONFIG).map(([key, cfg]) => {
                      const count = statuses[key]?.length || 0
                      if (count === 0) return null
                      return (
                        <div key={key} className="flex items-center justify-between text-xs mb-1">
                          <span className={cfg.textColor}>{cfg.label}</span>
                          <span className="font-semibold">{count}</span>
                        </div>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          )}

          {/* All devices table */}
          {(view === 'all' || view === 'by_type') && (
            <div className="card overflow-hidden">
              <div className="overflow-x-auto max-h-[60vh] overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-[#1F4E79] text-white sticky top-0">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Hostname</th>
                      <th className="px-3 py-2 text-left font-medium">Region</th>
                      <th className="px-3 py-2 text-left font-medium">Device Type</th>
                      <th className="px-3 py-2 text-left font-medium">Model</th>
                      <th className="px-3 py-2 text-left font-medium">EOS Date</th>
                      <th className="px-3 py-2 text-left font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {(data.all_devices || [])
                      .filter((d) => filterStatus === 'all' || d.eos_status === filterStatus)
                      .map((d, i) => {
                        const cfg = STATUS_CONFIG[d.eos_status] || STATUS_CONFIG.not_announced
                        return (
                          <tr key={i} className={`${cfg.bg} hover:opacity-90`}>
                            <td className="px-3 py-1.5 font-mono font-medium">{d.hostname || '—'}</td>
                            <td className="px-3 py-1.5">{d.region || '—'}</td>
                            <td className="px-3 py-1.5"><span className="badge-blue">{d.sheet}</span></td>
                            <td className="px-3 py-1.5">{d.model || '—'}</td>
                            <td className="px-3 py-1.5 font-mono">{d.eos_date}</td>
                            <td className="px-3 py-1.5"><span className={`font-medium ${cfg.textColor}`}>{cfg.label}</span></td>
                          </tr>
                        )
                      })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
