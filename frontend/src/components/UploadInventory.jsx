import { useState, useRef } from 'react'
import { Upload, CheckCircle, AlertTriangle, XCircle, FileSpreadsheet } from 'lucide-react'
import { uploadInventory } from '../api.js'

const SHEET_ICONS = {
  'Routers': '🔀',
  'Routers (F5)': '⚖️',
  'Routers (Security)': '🛡️',
  'Switches': '🔌',
  'External Switches': '🔌',
  'Wireless Access Points': '📡',
  'Wireless WLC': '📶',
  'SDWAN': '🌐',
}

export default function UploadInventory({ onSuccess, uploadMeta }) {
  const [dragging, setDragging] = useState(false)
  const [loading, setLoading]   = useState(false)
  const [error, setError]       = useState(null)
  const inputRef = useRef()

  const handleFile = async (file) => {
    if (!file) return
    setLoading(true)
    setError(null)
    try {
      const res = await uploadInventory(file)
      onSuccess(res.data)
    } catch (e) {
      setError(e.response?.data?.detail || e.message)
    } finally {
      setLoading(false)
    }
  }

  const onDrop = (e) => {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files[0]
    if (file) handleFile(file)
  }

  if (uploadMeta) {
    const { filename, summary, validation_issues, sheet_names } = uploadMeta
    const { per_sheet } = summary
    return (
      <div className="space-y-6">
        {/* Success header */}
        <div className="card p-5 flex items-start gap-4">
          <CheckCircle className="text-green-500 mt-0.5 shrink-0" size={24} />
          <div className="flex-1">
            <div className="font-semibold text-green-700">Inventory loaded successfully</div>
            <div className="text-gray-500 text-xs mt-0.5 flex items-center gap-2">
              <FileSpreadsheet size={12} />
              {filename}
            </div>
          </div>
          <button
            onClick={() => { onSuccess(null); window.location.reload() }}
            className="btn-secondary text-xs"
          >
            Upload different file
          </button>
        </div>

        {/* Sheet summary grid */}
        <div>
          <h2 className="text-base font-semibold text-gray-700 mb-3">Device Count Summary</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {sheet_names.map((name) => (
              <div key={name} className="card p-4 flex items-center gap-3">
                <div className="text-2xl">{SHEET_ICONS[name] || '📄'}</div>
                <div>
                  <div className="text-xl font-bold text-[#1F4E79]">
                    {per_sheet?.[name] ?? 0}
                  </div>
                  <div className="text-xs text-gray-500 leading-tight">{name}</div>
                </div>
              </div>
            ))}
            {per_sheet?.Total !== undefined && (
              <div className="card p-4 flex items-center gap-3 border-[#1F4E79] border-2">
                <div className="text-2xl">📊</div>
                <div>
                  <div className="text-xl font-bold text-[#1F4E79]">{per_sheet.Total}</div>
                  <div className="text-xs text-gray-500">Total Devices</div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Validation issues */}
        {validation_issues?.length > 0 && (
          <div className="card p-4">
            <h3 className="font-semibold text-amber-700 flex items-center gap-2 mb-3">
              <AlertTriangle size={16} /> Structural Issues Detected ({validation_issues.length})
            </h3>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {validation_issues.map((issue, i) => (
                <div key={i} className={`flex items-start gap-2 text-xs rounded px-2 py-1 ${
                  issue.level === 'error' ? 'bg-red-50 text-red-700' : 'bg-yellow-50 text-yellow-700'
                }`}>
                  {issue.level === 'error' ? <XCircle size={12} className="mt-0.5 shrink-0" /> : <AlertTriangle size={12} className="mt-0.5 shrink-0" />}
                  <span><strong>{issue.sheet}:</strong> {issue.message}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div>
        <h1 className="text-xl font-bold text-gray-800">Upload Inventory</h1>
        <p className="text-gray-500 text-sm mt-1">Upload the previous month's master Excel file to begin</p>
      </div>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => inputRef.current?.click()}
        className={`card p-12 text-center cursor-pointer transition-colors ${
          dragging ? 'border-blue-500 bg-blue-50' : 'hover:border-blue-400 hover:bg-gray-50'
        } ${loading ? 'opacity-50 pointer-events-none' : ''}`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,.xls"
          className="hidden"
          onChange={(e) => handleFile(e.target.files[0])}
        />
        <div className="text-5xl mb-4">📂</div>
        {loading ? (
          <div className="text-blue-600 font-medium animate-pulse">Parsing inventory…</div>
        ) : (
          <>
            <div className="text-gray-600 font-medium">Drop your Excel file here, or click to browse</div>
            <div className="text-gray-400 text-xs mt-2">Supports .xlsx and .xls — Kellanova Master Asset format</div>
          </>
        )}
      </div>

      {error && (
        <div className="card p-4 bg-red-50 border-red-200 flex items-start gap-3">
          <XCircle className="text-red-500 shrink-0 mt-0.5" size={18} />
          <div>
            <div className="font-semibold text-red-700">Upload failed</div>
            <div className="text-red-600 text-xs mt-1">{error}</div>
          </div>
        </div>
      )}

      <div className="card p-4 bg-blue-50 border-blue-200">
        <div className="font-semibold text-blue-700 text-xs mb-2">Expected Sheet Names</div>
        <div className="flex flex-wrap gap-2">
          {Object.keys(SHEET_ICONS).map((s) => (
            <span key={s} className="badge-blue">{s}</span>
          ))}
          <span className="badge-blue">+ Summary tab (month name)</span>
        </div>
      </div>
    </div>
  )
}
