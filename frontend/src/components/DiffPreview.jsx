import { useState } from 'react'
import { Eye, Download, CheckCircle, AlertTriangle, Archive } from 'lucide-react'
import { previewChanges, generateInventory, exportDiffReport, exportAllReports } from '../api.js'
import ValidationPanel from './ValidationPanel.jsx'

const MONTHS = ['January','February','March','April','May','June',
                'July','August','September','October','November','December']

export default function DiffPreview({ uploadId, uploadMeta }) {
  const [diff, setDiff]       = useState(null)
  const [loading, setLoading] = useState(false)
  const [genMonth, setGenMonth] = useState(MONTHS[new Date().getMonth()])
  const [genYear, setGenYear]   = useState(new Date().getFullYear())
  const [generating, setGenerating] = useState(false)
  const [generated, setGenerated]   = useState(false)
  const [error, setError]     = useState(null)

  const loadPreview = async () => {
    if (!uploadId) { setError('Upload an inventory file first'); return }
    setLoading(true)
    setError(null)
    try {
      const res = await previewChanges(uploadId)
      setDiff(res.data)
    } catch (e) {
      setError(e.response?.data?.detail || e.message)
    } finally {
      setLoading(false)
    }
  }

  const handleGenerate = async () => {
    if (!confirm(`Generate ${genMonth} ${genYear} inventory? This will apply all RFC changes.`)) return
    setGenerating(true)
    setError(null)
    try {
      await generateInventory({ upload_id: uploadId, target_month: genMonth, target_year: genYear })
      setGenerated(true)
    } catch (e) {
      setError(e.message)
    } finally {
      setGenerating(false)
    }
  }

  if (!uploadId) {
    return (
      <div className="card p-12 text-center text-gray-400">
        <div className="text-4xl mb-3">📂</div>
        <div className="font-medium">Upload an inventory file first</div>
      </div>
    )
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-800">Preview & Generate</h1>
          <p className="text-gray-500 text-sm mt-1">Review all RFC-driven changes before generating the new inventory</p>
        </div>
        <button onClick={loadPreview} disabled={loading} className="btn-primary">
          <Eye size={15} /> {loading ? 'Loading…' : 'Load Preview'}
        </button>
      </div>

      {error && <div className="card p-4 bg-red-50 border-red-200 text-red-700 text-sm">{error}</div>}

      {diff && (
        <>
          {/* Count changes summary */}
          <div className="card p-4">
            <h2 className="font-semibold text-gray-700 mb-3">Count Changes by Sheet</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-gray-500 text-xs">
                    <th className="pb-2 font-semibold">Sheet</th>
                    <th className="pb-2 font-semibold text-right">Before</th>
                    <th className="pb-2 font-semibold text-right">Added</th>
                    <th className="pb-2 font-semibold text-right">Removed</th>
                    <th className="pb-2 font-semibold text-right">After</th>
                    <th className="pb-2 font-semibold text-right">Net</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {Object.entries(diff.sheets || {}).map(([name, data]) => {
                    const cc = diff.count_changes?.[name] || {}
                    const delta = cc.delta || 0
                    return (
                      <tr key={name}>
                        <td className="py-1.5 font-medium">{name}</td>
                        <td className="py-1.5 text-right text-gray-500">{cc.before ?? '—'}</td>
                        <td className="py-1.5 text-right text-green-600">+{data.adds?.length || 0}</td>
                        <td className="py-1.5 text-right text-red-500">-{data.removes?.length || 0}</td>
                        <td className="py-1.5 text-right font-semibold">{cc.after ?? '—'}</td>
                        <td className={`py-1.5 text-right font-bold ${delta > 0 ? 'text-green-600' : delta < 0 ? 'text-red-500' : 'text-gray-400'}`}>
                          {delta > 0 ? `+${delta}` : delta}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* RFC summary */}
          {diff.rfc_summary?.length > 0 && (
            <div className="card p-4">
              <h2 className="font-semibold text-gray-700 mb-3">RFC Traceability</h2>
              <div className="space-y-2">
                {diff.rfc_summary.map((r) => (
                  <div key={r.rfc_number} className="flex items-center gap-3 text-sm">
                    <span className="font-mono font-medium text-[#1F4E79]">{r.rfc_number}</span>
                    <span className="text-gray-600 flex-1">{r.title}</span>
                    <span className="badge-blue">{r.device_count} device{r.device_count !== 1 ? 's' : ''}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Per-sheet diffs */}
          {Object.entries(diff.sheets || {}).map(([sheetName, data]) => {
            const hasChanges = data.adds?.length || data.removes?.length || data.modifies?.length
            if (!hasChanges) return null
            return (
              <div key={sheetName} className="card overflow-hidden">
                <div className="px-4 py-3 bg-gray-50 border-b font-semibold text-gray-700 text-sm flex items-center gap-2">
                  {sheetName}
                  {data.adds?.length > 0 && <span className="badge-green">+{data.adds.length} add</span>}
                  {data.removes?.length > 0 && <span className="badge-red">-{data.removes.length} remove</span>}
                  {data.modifies?.length > 0 && <span className="badge-yellow">~{data.modifies.length} modify</span>}
                </div>
                <div className="overflow-x-auto max-h-60">
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-gray-100">
                      {data.adds?.map((d, i) => (
                        <tr key={`add-${i}`} className="bg-green-50">
                          <td className="px-3 py-1.5 w-16 text-green-700 font-medium">ADD</td>
                          <td className="px-3 py-1.5 font-mono">{d['CIName (DeviceName/Hostname)'] || d['Hostname'] || d['Host Name'] || '—'}</td>
                          <td className="px-3 py-1.5 font-mono text-gray-500">{d['Primary IP Address'] || d['IP Address'] || '—'}</td>
                          <td className="px-3 py-1.5 text-gray-400">{d['Region'] || '—'}</td>
                          <td className="px-3 py-1.5 text-blue-600 font-medium">{d._rfc}</td>
                        </tr>
                      ))}
                      {data.removes?.map((d, i) => (
                        <tr key={`rm-${i}`} className="bg-red-50">
                          <td className="px-3 py-1.5 w-16 text-red-700 font-medium">REMOVE</td>
                          <td className="px-3 py-1.5 font-mono line-through">{d['CIName (DeviceName/Hostname)'] || d['Hostname'] || '—'}</td>
                          <td className="px-3 py-1.5 font-mono text-gray-500">{d['Primary IP Address'] || '—'}</td>
                          <td className="px-3 py-1.5 text-gray-400">{d['Region'] || '—'}</td>
                          <td className="px-3 py-1.5 text-blue-600 font-medium">{d._rfc}</td>
                        </tr>
                      ))}
                      {data.modifies?.map((d, i) => (
                        <tr key={`mod-${i}`} className="bg-yellow-50">
                          <td className="px-3 py-1.5 w-16 text-yellow-700 font-medium">MODIFY</td>
                          <td className="px-3 py-1.5 font-mono">{d.after?.['CIName (DeviceName/Hostname)'] || '—'}</td>
                          <td className="px-3 py-1.5 font-mono text-gray-500">{d.after?.['Primary IP Address'] || '—'}</td>
                          <td className="px-3 py-1.5 text-gray-400">{d.after?.['Region'] || '—'}</td>
                          <td className="px-3 py-1.5 text-blue-600 font-medium">{d._rfc}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          })}

          {/* Validation */}
          <div className="card p-5">
            <h2 className="font-semibold text-gray-700 mb-4">Module 6 — Validation</h2>
            <ValidationPanel uploadId={uploadId} />
          </div>

          {/* Generate panel */}
          <div className="card p-5 space-y-4">
            <h2 className="font-semibold text-gray-700">Generate New Monthly Inventory</h2>
            <div className="flex items-center gap-3">
              <div>
                <label className="label">Target Month</label>
                <select className="input w-40" value={genMonth} onChange={(e) => setGenMonth(e.target.value)}>
                  {MONTHS.map((m) => <option key={m}>{m}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Year</label>
                <input className="input w-24" type="number" value={genYear} onChange={(e) => setGenYear(Number(e.target.value))} min={2024} max={2030} />
              </div>
            </div>

            <div className="flex gap-3 flex-wrap">
              <button
                onClick={handleGenerate}
                disabled={generating}
                className="btn-success"
              >
                <CheckCircle size={15} />
                {generating ? 'Generating…' : `Generate ${genMonth} ${genYear} Inventory`}
              </button>
              <button
                onClick={() => exportDiffReport(uploadId)}
                className="btn-secondary"
              >
                <Download size={15} /> Export Change Report
              </button>
              <button
                onClick={() => exportAllReports(uploadId)}
                className="btn-primary"
              >
                <Archive size={15} /> Download All Reports (ZIP)
              </button>
            </div>

            {generated && (
              <div className="flex items-center gap-2 text-green-700 text-sm font-medium">
                <CheckCircle size={16} />
                Inventory generated — check your downloads folder
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
