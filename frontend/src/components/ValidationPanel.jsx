import { useState } from 'react'
import { ShieldCheck, Download, CheckCircle, AlertTriangle, XCircle } from 'lucide-react'
import { validateInventory, exportValidation } from '../api.js'

export default function ValidationPanel({ uploadId }) {
  const [results, setResults] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError]     = useState(null)
  const [filter, setFilter]   = useState('all')

  const run = async () => {
    if (!uploadId) return
    setLoading(true)
    setError(null)
    try {
      const res = await validateInventory(uploadId)
      setResults(res.data)
    } catch (e) {
      setError(e.response?.data?.detail || e.message)
    } finally {
      setLoading(false)
    }
  }

  const filtered = results ? [
    ...(filter !== 'warning' && filter !== 'passed' ? results.errors.map((i) => ({ ...i, _type: 'error' })) : []),
    ...(filter !== 'error' && filter !== 'passed' ? results.warnings.map((i) => ({ ...i, _type: 'warning' })) : []),
    ...(filter !== 'error' && filter !== 'warning' ? results.passed.map((m) => ({ level: 'passed', message: m, sheet: '—', row: '—', _type: 'passed' })) : []),
  ] : []

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <button onClick={run} disabled={loading || !uploadId} className="btn-primary">
          <ShieldCheck size={15} /> {loading ? 'Validating…' : 'Run Validation'}
        </button>
        {results && (
          <button onClick={() => exportValidation(uploadId)} className="btn-secondary">
            <Download size={15} /> Export Report
          </button>
        )}
      </div>

      {error && <div className="card p-3 bg-red-50 border-red-200 text-red-700 text-sm">{error}</div>}

      {results && (
        <>
          {/* Summary */}
          <div className="grid grid-cols-3 gap-3">
            <div className="card p-4 text-center border-red-200 bg-red-50">
              <div className="text-2xl font-bold text-red-600">{results.summary.errors}</div>
              <div className="text-xs text-red-500 font-medium mt-0.5">Errors</div>
            </div>
            <div className="card p-4 text-center border-yellow-200 bg-yellow-50">
              <div className="text-2xl font-bold text-yellow-600">{results.summary.warnings}</div>
              <div className="text-xs text-yellow-500 font-medium mt-0.5">Warnings</div>
            </div>
            <div className="card p-4 text-center border-green-200 bg-green-50">
              <div className="text-2xl font-bold text-green-600">{results.summary.passed}</div>
              <div className="text-xs text-green-500 font-medium mt-0.5">Passed</div>
            </div>
          </div>

          {/* Filter */}
          <div className="flex gap-1 bg-gray-100 p-1 rounded-lg w-fit">
            {[['all','All'],['error','Errors'],['warning','Warnings'],['passed','Passed']].map(([v,l]) => (
              <button key={v} onClick={() => setFilter(v)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${filter === v ? 'bg-white shadow' : 'text-gray-500 hover:text-gray-700'}`}>
                {l}
              </button>
            ))}
          </div>

          {/* Items */}
          <div className="card overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold text-gray-500 w-20">Level</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-500 w-40">Sheet</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-500 w-16">Row</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-500">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filtered.length === 0 && (
                  <tr><td colSpan={4} className="px-3 py-6 text-center text-gray-400">No items</td></tr>
                )}
                {filtered.map((item, i) => (
                  <tr key={i} className={item._type === 'error' ? 'bg-red-50' : item._type === 'warning' ? 'bg-yellow-50' : 'bg-green-50'}>
                    <td className="px-3 py-1.5">
                      {item._type === 'error' && <span className="flex items-center gap-1 text-red-600 font-medium"><XCircle size={12} />Error</span>}
                      {item._type === 'warning' && <span className="flex items-center gap-1 text-yellow-600 font-medium"><AlertTriangle size={12} />Warning</span>}
                      {item._type === 'passed' && <span className="flex items-center gap-1 text-green-600 font-medium"><CheckCircle size={12} />Pass</span>}
                    </td>
                    <td className="px-3 py-1.5 text-gray-600">{item.sheet}</td>
                    <td className="px-3 py-1.5 text-gray-500">{item.row}</td>
                    <td className="px-3 py-1.5 text-gray-800">{item.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
