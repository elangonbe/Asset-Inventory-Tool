import { useState, useEffect } from 'react'
import { ScrollText, Search, ChevronDown, ChevronRight, Trash2 } from 'lucide-react'
import { getAudit, clearAudit } from '../api.js'

export default function AuditLog() {
  const [records, setRecords]   = useState([])
  const [loading, setLoading]   = useState(false)
  const [expanded, setExpanded] = useState({})
  const [filters, setFilters]   = useState({ rfc_number: '', hostname: '', from_date: '', to_date: '' })

  const load = async () => {
    setLoading(true)
    try {
      const params = {}
      if (filters.rfc_number) params.rfc_number = filters.rfc_number
      if (filters.hostname)   params.hostname   = filters.hostname
      if (filters.from_date)  params.from_date  = filters.from_date
      if (filters.to_date)    params.to_date    = filters.to_date
      const res = await getAudit(params)
      setRecords(res.data.records)
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  const setF = (k, v) => setFilters({ ...filters, [k]: v })
  const toggleExpand = (id) => setExpanded({ ...expanded, [id]: !expanded[id] })

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-800">RFC Audit Trail</h1>
          <p className="text-gray-500 text-sm mt-1">Persistent history of all RFC changes applied to inventory</p>
        </div>
        {records.length > 0 && (
          <button 
            onClick={async () => {
              if (confirm('Are you sure you want to clear the entire RFC audit history? This action cannot be undone.')) {
                await clearAudit()
                load()
              }
            }} 
            className="btn-danger text-sm"
          >
            <Trash2 size={14} /> Clear History
          </button>
        )}
      </div>

      {/* Filters */}
      <div className="card p-4 space-y-3">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label className="label">RFC Number</label>
            <input className="input text-xs" placeholder="RFC-2026-0412" value={filters.rfc_number} onChange={(e) => setF('rfc_number', e.target.value)} />
          </div>
          <div>
            <label className="label">Hostname</label>
            <input className="input text-xs" placeholder="switch-01" value={filters.hostname} onChange={(e) => setF('hostname', e.target.value)} />
          </div>
          <div>
            <label className="label">From Date</label>
            <input className="input text-xs" type="date" value={filters.from_date} onChange={(e) => setF('from_date', e.target.value)} />
          </div>
          <div>
            <label className="label">To Date</label>
            <input className="input text-xs" type="date" value={filters.to_date} onChange={(e) => setF('to_date', e.target.value)} />
          </div>
        </div>
        <button onClick={load} disabled={loading} className="btn-primary text-sm">
          <Search size={14} /> {loading ? 'Searching…' : 'Search'}
        </button>
      </div>

      {/* Records */}
      {records.length === 0 ? (
        <div className="card p-10 text-center text-gray-400">
          <ScrollText className="mx-auto mb-2" size={32} />
          <div className="font-medium">No audit records found</div>
          <div className="text-xs mt-1">Records appear here after you generate a new inventory</div>
        </div>
      ) : (
        <div className="space-y-3">
          {records.map((rec) => (
            <div key={rec.rfc_id || rec.rfc_number} className="card overflow-hidden">
              <div className="px-4 py-3 bg-gray-50 border-b flex items-start gap-3">
                <button onClick={() => toggleExpand(rec.rfc_id)}>
                  {expanded[rec.rfc_id] ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </button>
                <div className="flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-semibold text-[#1F4E79]">{rec.rfc_number}</span>
                    <span className="text-gray-400 text-xs">{rec.rfc_date}</span>
                    <span className={`badge-${rec.change_type === 'Add' ? 'green' : rec.change_type === 'Remove' ? 'red' : 'yellow'}`}>
                      {rec.change_type}
                    </span>
                    <span className="badge-gray">{rec.device_changes?.length || 0} devices</span>
                  </div>
                  <div className="text-sm font-medium text-gray-800 mt-0.5">{rec.title}</div>
                  <div className="text-xs text-gray-400">
                    Engineer: {rec.engineer_name} · Recorded: {new Date(rec.recorded_at).toLocaleString()}
                  </div>
                </div>
              </div>

              {expanded[rec.rfc_id] && rec.device_changes?.length > 0 && (
                <div className="divide-y divide-gray-100">
                  <div className="px-4 py-2 bg-gray-50 grid grid-cols-5 gap-2 text-xs font-semibold text-gray-500">
                    <span>Change</span><span>Sheet</span><span>Hostname</span><span>IP</span><span>Details</span>
                  </div>
                  {rec.device_changes.map((dc, i) => (
                    <div key={i} className="px-4 py-2 grid grid-cols-5 gap-2 text-xs hover:bg-gray-50">
                      <span className={`font-medium ${dc.change_type === 'Add' ? 'text-green-600' : dc.change_type === 'Remove' ? 'text-red-600' : 'text-yellow-600'}`}>
                        {dc.change_type}
                      </span>
                      <span className="badge-blue w-fit">{dc.sheet}</span>
                      <span className="font-mono">{dc.hostname || '—'}</span>
                      <span className="font-mono text-gray-500">{dc.ip || '—'}</span>
                      <span className="text-gray-400">
                        {dc.change_type === 'Modify' ? '← before / after →' : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
