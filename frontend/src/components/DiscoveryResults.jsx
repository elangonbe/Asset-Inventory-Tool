import { useEffect, useState } from 'react'
import { RefreshCw, Download, Plus, Edit3, Check, X, ChevronDown, ChevronRight } from 'lucide-react'
import NeighborPanel from './NeighborPanel.jsx'

const STATUS_BADGE = {
  success:     <span className="badge-green">✅ Success</span>,
  warning:     <span className="badge-yellow">⚠️ Partial</span>,
  failed:      <span className="badge-red">❌ Failed</span>,
  in_progress: <span className="badge-blue animate-pulse">🔄 Running</span>,
  pending:     <span className="badge-gray">⏳ Pending</span>,
}

const TARGET_SHEETS = [
  'Routers','Switches','Wireless WLC','Wireless Access Points',
  'SDWAN','Routers (Security)','Routers (F5)','External Switches',
]

const REGIONS = ['KNA','KEU','KAP','KLA','MENAT']

const EDITABLE_FIELDS = [
  'hostname', 'model_name', 'model_id', 'serial_number', 'oem',
  'ios_version', 'region', 'location', 'location_type', 'site_name', 'target_sheet',
]

const FIELD_LABELS = {
  hostname: 'Hostname',
  model_name: 'Model',
  model_id: 'Model ID',
  serial_number: 'Serial',
  oem: 'OEM',
  ios_version: 'IOS Version',
  region: 'Region',
  location: 'Location',
  location_type: 'Location Type',
  site_name: 'Site Name',
  target_sheet: 'Target Sheet',
}

const LOCATION_TYPES = ['Plant', 'Corporate Office', 'Data center', 'Warehouse', 'RSO', 'Distribution Center', 'Branch Office']

function MissingBadge({ device }) {
  const missing = EDITABLE_FIELDS.filter((field) => !String(device[field] || '').trim())
  if (missing.length === 0) return <span className="badge-green">Complete</span>
  return (
    <span className="badge-yellow" title={missing.map((field) => FIELD_LABELS[field]).join(', ')}>
      {missing.length} missing
    </span>
  )
}

function EditableCell({ value, onSave, placeholder = 'click to edit', className = '' }) {
  const [editing, setEditing] = useState(false)
  const [val, setVal]         = useState(value || '')

  if (editing) {
    return (
      <span className="flex items-center gap-1">
        <input
          className="border border-blue-400 rounded px-1 py-0.5 text-xs w-28 focus:outline-none focus:ring-1 focus:ring-blue-400"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { onSave(val); setEditing(false) } if (e.key === 'Escape') setEditing(false) }}
          autoFocus
        />
        <button onClick={() => { onSave(val); setEditing(false) }} className="text-green-600"><Check size={11} /></button>
        <button onClick={() => setEditing(false)} className="text-red-500"><X size={11} /></button>
      </span>
    )
  }
  return (
    <button
      onClick={() => setEditing(true)}
      className="flex items-center gap-1 group text-left"
      title="Click to edit"
    >
      <span className={`${value ? 'text-gray-800' : 'text-amber-600 italic'} ${className}`}>
        {value || placeholder}
      </span>
      <Edit3 size={10} className="opacity-0 group-hover:opacity-50 text-gray-400 shrink-0" />
    </button>
  )
}

function EditableSelect({ value, options, onSave, placeholder = 'Select...' }) {
  return (
    <select
      className={`input text-xs py-0.5 min-w-28 ${value ? '' : 'border-amber-300 text-amber-700'}`}
      value={value || ''}
      onChange={(e) => onSave(e.target.value)}
    >
      <option value="">{placeholder}</option>
      {options.map((option) => <option key={option} value={option}>{option}</option>)}
    </select>
  )
}

export default function DiscoveryResults({
  session, sessionId, onRetryFailed, onAddToRFC, onUpdateDevice, rfcQueue, onAddNeighborForSSH,
}) {
  const [selected, setSelected]     = useState(new Set())
  const [bulkRfcId, setBulkRfcId]   = useState('')
  const results = session?.results || []

  // keep bulkRfcId in sync if rfcQueue changes
  useEffect(() => { if (!bulkRfcId && rfcQueue[0]) setBulkRfcId(rfcQueue[0].id) }, [bulkRfcId, rfcQueue])

  const total   = results.length
  const success = results.filter((r) => r.status === 'success').length
  const warning = results.filter((r) => r.status === 'warning').length
  const failed  = results.filter((r) => r.status === 'failed').length
  const neighbors = results.reduce((s, r) => s + (r.neighbors?.length || 0), 0)

  const toggleSelect = (ip) => {
    const s = new Set(selected)
    s.has(ip) ? s.delete(ip) : s.add(ip)
    setSelected(s)
  }
  const toggleAll = () => {
    if (selected.size === results.length) setSelected(new Set())
    else setSelected(new Set(results.map((r) => r.ip)))
  }

  const addSelectedToRFC = () => {
    const rfcId = bulkRfcId || rfcQueue[0]?.id
    if (!rfcId) { alert('Create an RFC first in the RFC Changes tab.'); return }
    results.filter((r) => selected.has(r.ip)).forEach((r) => onAddToRFC(r, rfcId))
    setSelected(new Set())
  }

  const retryFailed = () => {
    const failedIPs = results.filter((r) => r.status === 'failed').map((r) => r.ip)
    onRetryFailed(failedIPs)
  }

  if (!session) {
    return (
      <div className="card p-12 text-center text-gray-400">
        <div className="text-4xl mb-3">🔍</div>
        <div className="font-medium">Discovery results will appear here</div>
        <div className="text-xs mt-1">Start discovery from the left panel</div>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {/* Summary bar */}
      <div className="card p-3 flex flex-wrap items-center gap-4 text-sm">
        <span className="font-semibold text-gray-600">Total: {total}</span>
        <span className="badge-green">✅ {success}</span>
        <span className="badge-yellow">⚠️ {warning}</span>
        <span className="badge-red">❌ {failed}</span>
        <span className="badge-blue">🔗 {neighbors} neighbors</span>
        <span className={`ml-auto badge-${session.status === 'completed' ? 'green' : session.status === 'running' ? 'blue' : 'gray'}`}>
          {session.status === 'running' ? `Running (${session.completed}/${session.total})…` : session.status}
        </span>
      </div>

      {/* Bulk action bar */}
      {selected.size > 0 && (
        <div className="card p-2 flex items-center gap-2 flex-wrap bg-blue-50 border-blue-200">
          <span className="text-xs text-blue-700 font-medium">{selected.size} device{selected.size !== 1 ? 's' : ''} selected</span>
          <span className="text-xs text-blue-600">→ Add to:</span>
          <select
            className="input text-xs py-0.5 max-w-[200px]"
            value={bulkRfcId}
            onChange={(e) => setBulkRfcId(e.target.value)}
          >
            {rfcQueue.length === 0
              ? <option value="">No RFCs — create one first</option>
              : rfcQueue.map((r) => (
                  <option key={r.id} value={r.id}>{r.rfc_number} — {r.title}</option>
                ))
            }
          </select>
          <button
            onClick={addSelectedToRFC}
            disabled={!bulkRfcId && rfcQueue.length === 0}
            className="btn-primary text-xs py-1"
          >
            <Plus size={12} /> Add {selected.size} to RFC
          </button>
          <button onClick={() => setSelected(new Set())} className="btn-secondary text-xs py-1">Clear</button>
        </div>
      )}

      {/* Actions */}
      <div className="flex gap-2 flex-wrap">
        {failed > 0 && (
          <button onClick={retryFailed} className="btn-secondary text-xs">
            <RefreshCw size={12} /> Retry Failed ({failed})
          </button>
        )}
        {sessionId && (
          <a href={`/api/export/discovery/${sessionId}`} className="btn-secondary text-xs" download>
            <Download size={12} /> Export Discovery Report
          </a>
        )}
        <button onClick={toggleAll} className="btn-secondary text-xs ml-auto">
          {selected.size === results.length ? 'Deselect All' : 'Select All'}
        </button>
      </div>

      {/* Results table */}
      <div className="card overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-[#1F4E79] text-white sticky top-0">
            <tr>
              <th className="w-8 px-3 py-2"><input type="checkbox" onChange={toggleAll} checked={selected.size === results.length && results.length > 0} className="rounded" /></th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">IP</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Hostname</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Model</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Model ID</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Serial</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">OEM</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">IOS Ver</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Region</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Target Sheet</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Status</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Neighbors</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {results.map((r) => (
              <DeviceRow
                key={r.ip}
                device={r}
                selected={selected.has(r.ip)}
                onToggle={() => toggleSelect(r.ip)}
                onAddToRFC={(rfcId) => onAddToRFC(r, rfcId)}
                onUpdateDevice={(updates) => onUpdateDevice(r.ip, updates)}
                onAddNeighborForSSH={(n) => onAddNeighborForSSH(n, r)}
                rfcQueue={rfcQueue}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function DeviceRow({ device, selected, onToggle, onAddToRFC, onUpdateDevice, onAddNeighborForSSH, rfcQueue }) {
  const [rfcTarget, setRfcTarget] = useState(rfcQueue[0]?.id || '')
  const [detailsOpen, setDetailsOpen] = useState(false)

  const saveField = (field, value) => {
    if (String(device[field] || '') === String(value || '')) return
    onUpdateDevice({ [field]: value })
  }

  return (
    <>
      <tr className={`hover:bg-gray-50 ${selected ? 'bg-blue-50' : ''}`}>
        <td className="px-3 py-2 text-center">
          <input type="checkbox" checked={selected} onChange={onToggle} className="rounded" />
        </td>
        <td className="px-3 py-2 font-mono text-gray-700 whitespace-nowrap">
          <button
            onClick={() => setDetailsOpen(!detailsOpen)}
            className="inline-flex items-center gap-1 text-left hover:text-blue-700"
            title="Edit device details"
          >
            {detailsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {device.ip}
          </button>
        </td>
        <td className="px-3 py-2 font-mono font-medium">
          <EditableCell value={device.hostname} onSave={(value) => saveField('hostname', value)} placeholder="add hostname" />
        </td>
        <td className="px-3 py-2">
          <EditableCell value={device.model_name} onSave={(value) => saveField('model_name', value)} placeholder="add model" />
        </td>
        <td className="px-3 py-2 font-mono">
          <EditableCell value={device.model_id} onSave={(value) => saveField('model_id', value)} placeholder="add model ID" />
        </td>
        <td className="px-3 py-2 font-mono">
          <EditableCell value={device.serial_number} onSave={(value) => saveField('serial_number', value)} placeholder="add serial" />
        </td>
        <td className="px-3 py-2">
          <EditableCell value={device.oem} onSave={(value) => saveField('oem', value)} placeholder="add OEM" />
        </td>
        <td className="px-3 py-2">
          <EditableCell value={device.ios_version} onSave={(value) => saveField('ios_version', value)} placeholder="add version" />
        </td>
        <td className="px-3 py-2">
          <EditableSelect value={device.region} options={REGIONS} onSave={(value) => saveField('region', value)} placeholder="Region" />
        </td>
        <td className="px-3 py-2 whitespace-nowrap">
          <EditableSelect value={device.target_sheet} options={TARGET_SHEETS} onSave={(value) => saveField('target_sheet', value)} placeholder="Target sheet" />
        </td>
        <td className="px-3 py-2 whitespace-nowrap">
          <div className="flex flex-col gap-1 items-start">
            {STATUS_BADGE[device.status] || <span className="badge-gray">{device.status}</span>}
            <MissingBadge device={device} />
          </div>
          {device.error_message && (
            <div className="text-red-500 text-xs mt-0.5 max-w-[160px] truncate" title={device.error_message}>
              {device.error_message}
            </div>
          )}
        </td>
        <td className="px-3 py-2">
          <NeighborPanel
            neighbors={device.neighbors}
            sourceIp={device.ip}
            onAddNeighbor={(n) => onAddNeighborForSSH(n, device)}
          />
        </td>
        <td className="px-3 py-2">
          {device.status !== 'running' && device.status !== 'pending' && (
            <div className="flex items-center gap-1">
              <select
                className="input text-xs py-0.5 w-28"
                value={rfcTarget}
                onChange={(e) => setRfcTarget(e.target.value)}
              >
                {rfcQueue.length === 0
                  ? <option value="">No RFC</option>
                  : rfcQueue.map((r) => <option key={r.id} value={r.id}>{r.rfc_number}</option>)
                }
              </select>
              <button
                onClick={() => rfcTarget && onAddToRFC(rfcTarget)}
                disabled={!rfcTarget}
                className="btn-primary text-xs py-0.5 px-2 whitespace-nowrap"
                title="Add to RFC"
              >
                <Plus size={11} />
              </button>
            </div>
          )}
        </td>
      </tr>
      {detailsOpen && (
        <tr className={selected ? 'bg-blue-50' : 'bg-gray-50'}>
          <td></td>
          <td colSpan={12} className="px-3 py-3">
            <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-5 gap-3">
              <div>
                <label className="label">Location</label>
                <EditableCell value={device.location} onSave={(value) => saveField('location', value)} placeholder="add location" className="min-h-8" />
              </div>
              <div>
                <label className="label">Location Type</label>
                <EditableSelect value={device.location_type} options={LOCATION_TYPES} onSave={(value) => saveField('location_type', value)} placeholder="Location type" />
              </div>
              <div>
                <label className="label">Site Name</label>
                <EditableCell value={device.site_name} onSave={(value) => saveField('site_name', value)} placeholder="add site" />
              </div>
              <div>
                <label className="label">Device Type</label>
                <EditableCell value={device.device_type} onSave={(value) => saveField('device_type', value)} placeholder="add type" />
              </div>
              <div>
                <label className="label">Primary IP</label>
                <div className="font-mono text-xs text-gray-700 pt-2">{device.ip}</div>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}
