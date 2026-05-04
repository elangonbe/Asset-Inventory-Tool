import { useState, useEffect } from 'react'
import {
  Plus, Trash2, ChevronDown, ChevronRight, FileText,
  Search, X, MinusCircle, CheckCircle, CheckSquare, Square,
} from 'lucide-react'
import {
  listRFCs, createRFC, deleteRFC,
  removeDeviceFromRFC, addDeviceToRFC, searchInventory,
} from '../api.js'
import ManualDeviceForm from './ManualDeviceForm.jsx'

const CHANGE_TYPES  = ['Add', 'Remove', 'Modify']
const BLANK_RFC = {
  rfc_number: '', rfc_date: new Date().toISOString().split('T')[0],
  title: '', description: '', engineer_name: '', change_type: 'Remove',
}

function hostname(dev) {
  return dev['CIName (DeviceName/Hostname)'] || dev['Hostname'] || dev['Host Name'] || dev['CIName'] || '—'
}
function ipAddr(dev) {
  return dev['Primary IP Address'] || dev['IP Address'] || dev['Primary ASA IP Address'] || dev['IP Address/Mask'] || dev['FXOS IP Address'] || '—'
}
function modelName(dev) {
  // Prefer Model ID because in some sheets 'Model name' accidentally contains the Serial Number or is blank
  return dev['Model ID'] || dev['Model name'] || dev['Model Name'] || dev['Appliance Model'] || '—'
}

// ── Assign-to-RFC modal (shared by single + bulk remove) ─────────────────────
function AssignModal({ devices, rfcQueue, onConfirm, onCancel, loading }) {
  const [rfcId, setRfcId] = useState(() => rfcQueue[0]?.id || '')
  const count = devices.length

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 px-4">
      <div className="bg-white rounded-2xl shadow-2xl p-6 w-full max-w-md space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center shrink-0">
            <MinusCircle size={18} className="text-red-600" />
          </div>
          <div>
            <h2 className="font-bold text-gray-800">Mark {count} Device{count !== 1 ? 's' : ''} for Removal</h2>
            <p className="text-gray-500 text-sm">They will be removed when you generate the next inventory.</p>
          </div>
        </div>

        {/* Device list preview */}
        <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2 max-h-36 overflow-y-auto space-y-1">
          {devices.map((d, i) => (
            <div key={i} className="text-xs font-mono text-red-800">
              {hostname(d.device)} <span className="text-red-500">· {d.sheet}</span>
            </div>
          ))}
        </div>

        {/* RFC picker */}
        <div>
          <label className="label">Assign to RFC *</label>
          {rfcQueue.length === 0 ? (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
              No RFCs exist — create one first.
            </p>
          ) : (
            <select className="input" value={rfcId} onChange={(e) => setRfcId(e.target.value)}>
              {rfcQueue.map((r) => (
                <option key={r.id} value={r.id}>{r.rfc_number} — {r.title}</option>
              ))}
            </select>
          )}
        </div>

        <div className="flex gap-3 pt-1">
          <button onClick={onCancel} className="btn-secondary flex-1">Cancel</button>
          <button
            onClick={() => onConfirm(rfcId)}
            disabled={loading || !rfcId}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium disabled:opacity-50 transition-colors"
          >
            <MinusCircle size={14} />
            {loading ? 'Adding…' : `Confirm Removal`}
          </button>
        </div>
      </div>
    </div>
  )
}

export default function RFCEntryForm({ uploadId, rfcQueue, setRfcQueue }) {
  const [form, setForm]         = useState(BLANK_RFC)
  const [expanded, setExpanded] = useState({})
  const [error, setError]       = useState(null)
  const [loading, setLoading]   = useState(false)

  // ── Per-RFC device multi-select ───────────────────────────────────────────
  // deviceSel: { [rfcId]: Set<deviceId> }
  const [deviceSel, setDeviceSel] = useState({})

  const toggleDeviceSel = (rfcId, devId) => {
    setDeviceSel((prev) => {
      const cur = new Set(prev[rfcId] || [])
      cur.has(devId) ? cur.delete(devId) : cur.add(devId)
      return { ...prev, [rfcId]: cur }
    })
  }

  const toggleAllDevices = (rfc) => {
    const allIds = (rfc.devices || []).map((d) => d.id)
    setDeviceSel((prev) => {
      const cur = prev[rfc.id] || new Set()
      const allSelected = allIds.length > 0 && allIds.every((id) => cur.has(id))
      return { ...prev, [rfc.id]: allSelected ? new Set() : new Set(allIds) }
    })
  }

  const handleBulkDeleteDevices = async (rfcId) => {
    const sel = deviceSel[rfcId]
    if (!sel || sel.size === 0) return
    if (!confirm(`Delete ${sel.size} device${sel.size !== 1 ? 's' : ''} from this RFC?`)) return
    for (const devId of sel) {
      await removeDeviceFromRFC(rfcId, devId).catch(() => {})
    }
    setRfcQueue(rfcQueue.map((r) =>
      r.id === rfcId
        ? { ...r, devices: (r.devices || []).filter((d) => !sel.has(d.id)) }
        : r
    ))
    setDeviceSel((prev) => ({ ...prev, [rfcId]: new Set() }))
  }

  // ── Remove search ─────────────────────────────────────────────────────────
  const [searchQ, setSearchQ]           = useState('')
  const [searchResults, setSearchResults] = useState(null)
  const [searching, setSearching]       = useState(false)
  const [selectedRows, setSelectedRows] = useState(new Set())  // keys: `sheet|hostname`
  const [pendingDevices, setPendingDevices] = useState(null)   // array of {device, sheet}
  const [assigning, setAssigning]       = useState(false)
  const [addedKeys, setAddedKeys]       = useState(new Set())

  // Sync with server on mount
  useEffect(() => {
    listRFCs().then((r) => setRfcQueue(r.data.rfcs)).catch(() => {})
  }, [])

  const setField = (k, v) => setForm({ ...form, [k]: v })

  // ── RFC create ────────────────────────────────────────────────────────────
  const handleCreate = async () => {
    if (!form.rfc_number || !form.title || !form.engineer_name) {
      setError('RFC Number, Title, and Engineer Name are required')
      return
    }
    setError(null)
    setLoading(true)
    try {
      const res = await createRFC(form)
      setRfcQueue([...rfcQueue, res.data])
      setForm(BLANK_RFC)
    } catch (e) {
      setError(e.response?.data?.detail || e.message)
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteRFC = async (id) => {
    if (!confirm('Delete this RFC and all its device changes?')) return
    await deleteRFC(id).catch(() => {})
    setRfcQueue(rfcQueue.filter((r) => r.id !== id))
  }

  const handleRemoveDevice = async (rfcId, deviceId) => {
    await removeDeviceFromRFC(rfcId, deviceId).catch(() => {})
    setRfcQueue(rfcQueue.map((r) =>
      r.id === rfcId ? { ...r, devices: r.devices.filter((d) => d.id !== deviceId) } : r
    ))
  }

  const toggleExpand = (id) => setExpanded({ ...expanded, [id]: !expanded[id] })

  // ── Device search ─────────────────────────────────────────────────────────
  const runSearch = async () => {
    if (!uploadId || !searchQ.trim()) { setSearchResults(null); return }
    setSearching(true)
    setSelectedRows(new Set())
    try {
      const res = await searchInventory(uploadId, { q: searchQ.trim() })
      setSearchResults(res.data)
    } catch {}
    finally { setSearching(false) }
  }

  const rowKey = (row) => `${row._sheet}|${hostname(row)}`

  const toggleRow = (row) => {
    const k = rowKey(row)
    setSelectedRows((prev) => {
      const next = new Set(prev)
      next.has(k) ? next.delete(k) : next.add(k)
      return next
    })
  }

  const toggleAll = () => {
    if (!searchResults?.results?.length) return
    const eligible = searchResults.results.filter((r) => !addedKeys.has(rowKey(r)))
    if (selectedRows.size === eligible.length) {
      setSelectedRows(new Set())
    } else {
      setSelectedRows(new Set(eligible.map(rowKey)))
    }
  }

  const openRemoveModal = (devices) => setPendingDevices(devices)

  const confirmRemoval = async (rfcId) => {
    if (!rfcId || !pendingDevices?.length) return
    setAssigning(true)
    const newKeys = new Set(addedKeys)
    const newQueue = [...rfcQueue]
    try {
      for (const { device, sheet } of pendingDevices) {
        const res = await addDeviceToRFC({
          rfc_id: rfcId,
          device,
          sheet_name: sheet,
          change_type: 'Remove',
        })
        const k = `${sheet}|${hostname(device)}`
        newKeys.add(k)
        const idx = newQueue.findIndex((r) => r.id === rfcId)
        if (idx >= 0) newQueue[idx] = { ...newQueue[idx], devices: [...(newQueue[idx].devices || []), res.data] }
      }
      setAddedKeys(newKeys)
      setRfcQueue(newQueue)
      setSelectedRows(new Set())
      setPendingDevices(null)
    } catch (e) {
      alert(e.response?.data?.detail || e.message)
    } finally {
      setAssigning(false)
    }
  }

  // Called from ManualDeviceForm when a device is added
  const handleManualDeviceAdded = (rfcId, entry) => {
    setRfcQueue(rfcQueue.map((r) =>
      r.id === rfcId ? { ...r, devices: [...(r.devices || []), entry] } : r
    ))
  }

  const anyRFCs = rfcQueue.length > 0
  const visibleResults = searchResults?.results?.slice(0, 100) || []
  const eligibleRows   = visibleResults.filter((r) => !addedKeys.has(rowKey(r)))
  const allEligibleSelected = eligibleRows.length > 0 && eligibleRows.every((r) => selectedRows.has(rowKey(r)))

  return (
    <div className="max-w-5xl space-y-6">
      <div>
        <h1 className="text-xl font-bold text-gray-800">RFC Change Entries</h1>
        <p className="text-gray-500 text-sm mt-1">
          Log network changes — add, remove, or modify devices under formal RFC numbers
        </p>
      </div>

      {/* ── 1. REMOVE DEVICES — SEARCH ──────────────────────────────────────── */}
      <div className="card p-5 space-y-4 border-l-4 border-red-400">
        <div className="flex items-center gap-2">
          <MinusCircle size={18} className="text-red-500" />
          <h2 className="font-semibold text-gray-700">Remove Devices from Inventory</h2>
        </div>
        <p className="text-xs text-gray-500">
          Search the loaded inventory, tick one or many devices, then click <strong>Mark for Removal</strong>.
        </p>

        {!uploadId && (
          <div className="bg-amber-50 border border-amber-200 text-amber-700 text-xs rounded-lg px-3 py-2">
            ⚠️ Upload an inventory first.
          </div>
        )}
        {!anyRFCs && uploadId && (
          <div className="bg-blue-50 border border-blue-200 text-blue-700 text-xs rounded-lg px-3 py-2">
            ℹ️ Create an RFC below first, then come back to assign removals to it.
          </div>
        )}

        {uploadId && (
          <div className="flex gap-2">
            <input
              className="input flex-1"
              placeholder="Search hostname, IP, serial, model…"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && runSearch()}
            />
            <button onClick={runSearch} disabled={searching} className="btn-primary">
              <Search size={14} /> {searching ? 'Searching…' : 'Search'}
            </button>
            {searchResults && (
              <button onClick={() => { setSearchResults(null); setSearchQ(''); setSelectedRows(new Set()) }}
                      className="btn-secondary px-2" title="Clear">
                <X size={14} />
              </button>
            )}
          </div>
        )}

        {/* Results */}
        {searchResults && (
          <div className="space-y-2">
            {/* Bulk toolbar */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-xs text-gray-600">
                <button
                  onClick={toggleAll}
                  className="flex items-center gap-1 text-blue-600 hover:text-blue-800 font-medium"
                >
                  {allEligibleSelected
                    ? <CheckSquare size={14} />
                    : <Square size={14} />
                  }
                  {allEligibleSelected ? 'Deselect All' : 'Select All'}
                </button>
                <span className="text-gray-400">·</span>
                <span>{searchResults.count} result{searchResults.count !== 1 ? 's' : ''}</span>
                {searchResults.match_type === 'token' && (
                  <span className="text-amber-600">(token match)</span>
                )}
              </div>

              {selectedRows.size > 0 && (
                <button
                  onClick={() => {
                    const devs = visibleResults
                      .filter((r) => selectedRows.has(rowKey(r)))
                      .map((r) => ({ device: r, sheet: r._sheet }))
                    openRemoveModal(devs)
                  }}
                  disabled={!anyRFCs}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium transition-colors disabled:opacity-40"
                >
                  <MinusCircle size={13} />
                  Mark {selectedRows.size} for Removal
                </button>
              )}
            </div>

            {searchResults.count === 0 ? (
              <div className="text-center text-gray-400 text-sm py-4">No devices found for "{searchQ}"</div>
            ) : (
              <div className="overflow-x-auto max-h-72 overflow-y-auto rounded-lg border border-gray-200">
                <table className="w-full text-xs">
                  <thead className="bg-gray-100 sticky top-0">
                    <tr>
                      <th className="w-8 px-2 py-2">
                        <input
                          type="checkbox"
                          checked={allEligibleSelected}
                          onChange={toggleAll}
                          className="rounded"
                        />
                      </th>
                      <th className="px-3 py-2 text-left font-medium text-gray-600">Sheet</th>
                      <th className="px-3 py-2 text-left font-medium text-gray-600">Hostname</th>
                      <th className="px-3 py-2 text-left font-medium text-gray-600">IP Address</th>
                      <th className="px-3 py-2 text-left font-medium text-gray-600">Model</th>
                      <th className="px-3 py-2 text-left font-medium text-gray-600">Region</th>
                      <th className="px-3 py-2 text-left font-medium text-gray-600">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {visibleResults.map((row, i) => {
                      const k = rowKey(row)
                      const done    = addedKeys.has(k)
                      const checked = selectedRows.has(k)
                      return (
                        <tr
                          key={i}
                          className={`cursor-pointer transition-colors
                            ${done ? 'bg-red-50 opacity-70' : checked ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
                          onClick={() => !done && toggleRow(row)}
                        >
                          <td className="px-2 py-1.5 text-center" onClick={(e) => e.stopPropagation()}>
                            {done
                              ? <CheckCircle size={14} className="text-green-500 mx-auto" />
                              : <input type="checkbox" checked={checked} onChange={() => toggleRow(row)} className="rounded" />
                            }
                          </td>
                          <td className="px-3 py-1.5 whitespace-nowrap">
                            <span className="badge-blue">{row._sheet}</span>
                          </td>
                          <td className="px-3 py-1.5 font-mono font-medium text-gray-800 whitespace-nowrap">
                            {hostname(row)}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-gray-500 whitespace-nowrap">{ipAddr(row)}</td>
                          <td className="px-3 py-1.5 text-gray-600 max-w-[140px] truncate">
                            {modelName(row)}
                          </td>
                          <td className="px-3 py-1.5 text-gray-500">{row['Region'] || '—'}</td>
                          <td className="px-3 py-1.5" onClick={(e) => e.stopPropagation()}>
                            {done ? (
                              <span className="flex items-center gap-1 text-green-600 font-medium">
                                <CheckCircle size={12} /> Added
                              </span>
                            ) : (
                              <button
                                disabled={!anyRFCs}
                                onClick={() => openRemoveModal([{ device: row, sheet: row._sheet }])}
                                className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium bg-red-100 text-red-700 hover:bg-red-200 disabled:opacity-40 transition-colors"
                              >
                                <MinusCircle size={11} /> Remove
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── 2. MANUAL DEVICE ENTRY ───────────────────────────────────────────── */}
        <ManualDeviceForm uploadId={uploadId} rfcQueue={rfcQueue} onDeviceAdded={handleManualDeviceAdded} />

      {/* ── 3. CREATE RFC FORM ──────────────────────────────────────────────── */}
      <div className="card p-5 space-y-4 border-l-4 border-[#1F4E79]">
        <h2 className="font-semibold text-gray-700">Create New RFC</h2>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">RFC Number *</label>
            <input className="input" placeholder="RFC-2026-0501" value={form.rfc_number}
              onChange={(e) => setField('rfc_number', e.target.value)} />
          </div>
          <div>
            <label className="label">RFC Date *</label>
            <input className="input" type="date" value={form.rfc_date}
              onChange={(e) => setField('rfc_date', e.target.value)} />
          </div>
          <div className="col-span-2">
            <label className="label">RFC Title *</label>
            <input className="input" placeholder="Remove decommissioned switches — Seattle DC"
              value={form.title} onChange={(e) => setField('title', e.target.value)} />
          </div>
          <div className="col-span-2">
            <label className="label">Description</label>
            <textarea className="input resize-none" rows={2} placeholder="Additional details…"
              value={form.description} onChange={(e) => setField('description', e.target.value)} />
          </div>
          <div>
            <label className="label">Engineer Name *</label>
            <input className="input" placeholder="John Smith" value={form.engineer_name}
              onChange={(e) => setField('engineer_name', e.target.value)} />
          </div>
          <div>
            <label className="label">Change Type</label>
            <select className="input" value={form.change_type}
              onChange={(e) => setField('change_type', e.target.value)}>
              {CHANGE_TYPES.map((t) => <option key={t}>{t}</option>)}
            </select>
          </div>
        </div>
        {error && <div className="text-red-600 text-xs">{error}</div>}
        <button onClick={handleCreate} disabled={loading} className="btn-primary">
          <Plus size={15} /> Create RFC
        </button>
      </div>

      {/* ── 4. RFC QUEUE ─────────────────────────────────────────────────────── */}
      <div>
        <h2 className="font-semibold text-gray-700 mb-3">
          RFC Queue — {rfcQueue.length} RFC{rfcQueue.length !== 1 ? 's' : ''} pending
        </h2>

        {rfcQueue.length === 0 ? (
          <div className="card p-8 text-center text-gray-400">
            <FileText className="mx-auto mb-2 text-gray-300" size={32} />
            <div className="font-medium">No RFCs yet</div>
            <div className="text-xs mt-1">Create one above, then search for devices to remove or add manually</div>
          </div>
        ) : (
          <div className="space-y-3">
            {rfcQueue.map((rfc) => (
              <div key={rfc.id} className="card overflow-hidden">
                <div className="px-4 py-3 flex items-center gap-3 bg-gray-50 border-b">
                  <button onClick={() => toggleExpand(rfc.id)}>
                    {expanded[rfc.id] ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-semibold text-[#1F4E79]">{rfc.rfc_number}</span>
                      <span className="text-gray-500 text-xs">{rfc.rfc_date}</span>
                      <span className={`badge-${rfc.change_type === 'Add' ? 'green' : rfc.change_type === 'Remove' ? 'red' : 'yellow'}`}>
                        {rfc.change_type}
                      </span>
                      <span className="badge-gray">
                        {rfc.devices?.length || 0} device{(rfc.devices?.length || 0) !== 1 ? 's' : ''}
                      </span>
                    </div>
                    <div className="text-sm font-medium text-gray-800 mt-0.5">{rfc.title}</div>
                    <div className="text-xs text-gray-400">Engineer: {rfc.engineer_name}</div>
                  </div>
                  <button onClick={() => handleDeleteRFC(rfc.id)}
                    className="p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50 rounded shrink-0">
                    <Trash2 size={15} />
                  </button>
                </div>

                {expanded[rfc.id] && (
                  <div className="divide-y divide-gray-100">
                    {rfc.description && (
                      <div className="px-4 py-2 text-xs text-gray-500 italic">{rfc.description}</div>
                    )}
                    {(!rfc.devices || rfc.devices.length === 0) ? (
                      <div className="px-4 py-3 text-xs text-gray-400 italic">
                        No devices added yet — search above or fill in the manual form
                      </div>
                    ) : (
                      <>
                        {/* ── Bulk-select toolbar ─────────────────────────────── */}
                        {(() => {
                          const sel = deviceSel[rfc.id] || new Set()
                          const allIds = (rfc.devices || []).map((d) => d.id)
                          const allSelected = allIds.length > 0 && allIds.every((id) => sel.has(id))
                          return (
                            <div className="px-4 py-2 bg-gray-50 flex items-center gap-3 text-xs">
                              <button
                                onClick={() => toggleAllDevices(rfc)}
                                className="flex items-center gap-1.5 text-blue-600 hover:text-blue-800 font-medium"
                              >
                                {allSelected ? <CheckSquare size={13} /> : <Square size={13} />}
                                {allSelected ? 'Deselect All' : 'Select All'}
                              </button>
                              <span className="text-gray-300">|</span>
                              <span className="text-gray-500">{rfc.devices.length} device{rfc.devices.length !== 1 ? 's' : ''}</span>
                              {sel.size > 0 && (
                                <button
                                  onClick={() => handleBulkDeleteDevices(rfc.id)}
                                  className="ml-auto flex items-center gap-1.5 px-3 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium transition-colors"
                                >
                                  <Trash2 size={12} />
                                  Delete {sel.size} selected
                                </button>
                              )}
                            </div>
                          )
                        })()}

                        {/* ── Device rows ──────────────────────────────────────── */}
                        {rfc.devices.map((dc) => {
                          const dev = dc.device || {}
                          const sel = deviceSel[rfc.id] || new Set()
                          const checked = sel.has(dc.id)
                          return (
                            <div
                              key={dc.id}
                              onClick={() => toggleDeviceSel(rfc.id, dc.id)}
                              className={`px-4 py-2 flex items-center gap-3 text-xs cursor-pointer transition-colors
                                ${checked ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleDeviceSel(rfc.id, dc.id)}
                                onClick={(e) => e.stopPropagation()}
                                className="rounded shrink-0"
                              />
                              <span className={`badge-${dc.change_type === 'Add' ? 'green' : dc.change_type === 'Remove' ? 'red' : 'yellow'} shrink-0`}>
                                {dc.change_type}
                              </span>
                              <span className="font-mono font-medium">{hostname(dev)}</span>
                              <span className="text-gray-400 font-mono">{ipAddr(dev)}</span>
                              <span className="badge-gray">{dc.sheet_name}</span>
                              {dev['Model name'] && <span className="text-gray-400 hidden sm:inline">{dev['Model name']}</span>}
                              <button
                                onClick={(e) => { e.stopPropagation(); handleRemoveDevice(rfc.id, dc.id) }}
                                className="ml-auto text-red-400 hover:text-red-600 p-0.5 shrink-0"
                                title="Remove from RFC"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          )
                        })}
                      </>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── Assign-to-RFC modal ───────────────────────────────────────────────── */}
      {pendingDevices && (
        <AssignModal
          devices={pendingDevices}
          rfcQueue={rfcQueue}
          loading={assigning}
          onConfirm={confirmRemoval}
          onCancel={() => setPendingDevices(null)}
        />
      )}
    </div>
  )
}
