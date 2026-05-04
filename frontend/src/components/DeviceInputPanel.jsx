import { useState, useRef } from 'react'
import { Plus, Trash2, Upload } from 'lucide-react'

const DEVICE_TYPES = [
  { value: 'cisco_ios',    label: 'Cisco IOS' },
  { value: 'cisco_xe',     label: 'Cisco IOS-XE / WLC 9800' },
  { value: 'cisco_nxos',   label: 'Cisco NX-OS' },
  { value: 'aruba_aoscx',  label: 'Aruba AOS-CX' },
  { value: 'aruba_os',     label: 'Aruba AOS Legacy' },
]

const TARGET_SHEETS = [
  'Routers', 'Switches', 'Wireless WLC', 'Wireless Access Points',
  'SDWAN', 'Routers (Security)', 'Routers (F5)', 'External Switches',
]

const EMPTY_DEVICE = { ip: '', device_type: 'cisco_ios', target_sheet: 'Switches' }

export default function DeviceInputPanel({ devices, setDevices, credentials, setCredentials, sshSettings, setSshSettings }) {
  const [mode, setMode]       = useState('single')  // single | bulk | csv
  const [bulkText, setBulkText] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const csvRef = useRef()

  const addDevice = () => setDevices([...devices, { ...EMPTY_DEVICE }])
  const removeDevice = (i) => setDevices(devices.filter((_, idx) => idx !== i))
  const updateDevice = (i, key, val) =>
    setDevices(devices.map((d, idx) => idx === i ? { ...d, [key]: val } : d))

  const applyBulkText = () => {
    const lines = bulkText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    const parsed = lines.map((ip) => ({
      ip,
      device_type: 'cisco_ios',
      target_sheet: 'Switches',
    }))
    setDevices(parsed)
  }

  const handleCSV = (e) => {
    const file = e.target.files[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      const text = ev.target.result
      const lines = text.split('\n').slice(1) // skip header
      const parsed = lines
        .map((l) => {
          const [ip, device_type, target_sheet] = l.split(',').map((s) => s.trim())
          return ip ? { ip, device_type: device_type || 'cisco_ios', target_sheet: target_sheet || 'Switches' } : null
        })
        .filter(Boolean)
      setDevices(parsed)
    }
    reader.readAsText(file)
  }

  const setCredField = (k, v) => setCredentials({ ...credentials, [k]: v })
  const setSSH = (k, v) => setSshSettings({ ...sshSettings, [k]: v })

  return (
    <div className="space-y-4">
      {/* SSH Credentials */}
      <div className="card p-4 space-y-3">
        <h3 className="font-semibold text-gray-700 text-sm">SSH Credentials</h3>
        <div>
          <label className="label">Username</label>
          <input className="input" value={credentials.username} onChange={(e) => setCredField('username', e.target.value)} placeholder="admin" autoComplete="off" />
        </div>
        <div>
          <label className="label">Password</label>
          <input className="input" type="password" value={credentials.password} onChange={(e) => setCredField('password', e.target.value)} placeholder="••••••••" autoComplete="new-password" />
        </div>
        <div>
          <label className="label">Enable Secret (optional)</label>
          <input className="input" type="password" value={credentials.secret} onChange={(e) => setCredField('secret', e.target.value)} placeholder="••••••••" autoComplete="new-password" />
        </div>
      </div>

      {/* Mode selector */}
      <div className="card p-4 space-y-3">
        <div className="flex gap-1 bg-gray-100 p-1 rounded-lg">
          {[['single','Single'], ['bulk','Bulk Paste'], ['csv','Upload CSV']].map(([v,l]) => (
            <button key={v} onClick={() => setMode(v)}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${mode === v ? 'bg-white shadow text-blue-700' : 'text-gray-500 hover:text-gray-700'}`}>
              {l}
            </button>
          ))}
        </div>

        {/* Single mode */}
        {mode === 'single' && (
          <div className="space-y-3">
            {devices.map((d, i) => (
              <div key={i} className="grid grid-cols-[1fr_auto] gap-2">
                <div className="space-y-2">
                  <input
                    className="input font-mono text-xs"
                    placeholder="192.168.1.1"
                    value={d.ip}
                    onChange={(e) => updateDevice(i, 'ip', e.target.value)}
                  />
                  <select className="input text-xs" value={d.device_type} onChange={(e) => updateDevice(i, 'device_type', e.target.value)}>
                    {DEVICE_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                  <select className="input text-xs" value={d.target_sheet} onChange={(e) => updateDevice(i, 'target_sheet', e.target.value)}>
                    {TARGET_SHEETS.map((s) => <option key={s}>{s}</option>)}
                  </select>
                </div>
                <button onClick={() => removeDevice(i)} className="self-start p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50 rounded">
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
            <button onClick={addDevice} className="btn-secondary w-full text-xs">
              <Plus size={13} /> Add Device
            </button>
          </div>
        )}

        {/* Bulk paste mode */}
        {mode === 'bulk' && (
          <div className="space-y-2">
            <label className="label">IP Addresses (one per line)</label>
            <textarea
              className="input font-mono text-xs resize-none"
              rows={8}
              placeholder={"10.0.0.1\n10.0.0.2\n10.0.0.3"}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
            />
            <div className="flex gap-2 items-center">
              <select className="input text-xs flex-1" onChange={(e) => {
                const val = e.target.value
                setDevices(devices.map((d) => ({ ...d, device_type: val })))
              }}>
                <option value="">All device type: select…</option>
                {DEVICE_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
              <select className="input text-xs flex-1" onChange={(e) => {
                const val = e.target.value
                setDevices(devices.map((d) => ({ ...d, target_sheet: val })))
              }}>
                <option value="">All target sheet: select…</option>
                {TARGET_SHEETS.map((s) => <option key={s}>{s}</option>)}
              </select>
            </div>
            <button onClick={applyBulkText} className="btn-primary w-full text-xs">
              Parse {bulkText.split('\n').filter(Boolean).length} IPs
            </button>
          </div>
        )}

        {/* CSV upload mode */}
        {mode === 'csv' && (
          <div className="space-y-3">
            <div className="text-xs text-gray-500">
              CSV columns: <code className="bg-gray-100 px-1 rounded">IP Address, Device Type, Target Sheet</code>
              <br />Download{' '}
              <a href="/templates/bulk_device_import_template.csv" download className="text-blue-600 underline">
                template CSV
              </a>
            </div>
            <input ref={csvRef} type="file" accept=".csv" className="hidden" onChange={handleCSV} />
            <button onClick={() => csvRef.current?.click()} className="btn-secondary w-full text-xs">
              <Upload size={13} /> Choose CSV file
            </button>
            {devices.length > 0 && (
              <div className="text-xs text-green-700 font-medium">✅ {devices.length} devices loaded from CSV</div>
            )}
          </div>
        )}
      </div>

      {/* Device count badge */}
      {devices.length > 0 && (
        <div className="text-center">
          <span className="badge-blue">{devices.length} device{devices.length !== 1 ? 's' : ''} queued for discovery</span>
        </div>
      )}

      {/* Advanced SSH settings */}
      <div className="card overflow-hidden">
        <button
          onClick={() => setShowAdvanced(!showAdvanced)}
          className="w-full px-4 py-3 text-left text-xs font-semibold text-gray-600 hover:bg-gray-50 flex justify-between items-center"
        >
          Advanced SSH Settings
          <span className="text-gray-400">{showAdvanced ? '▲' : '▼'}</span>
        </button>
        {showAdvanced && (
          <div className="px-4 pb-4 space-y-3 border-t">
            <div className="grid grid-cols-2 gap-3 mt-3">
              <div>
                <label className="label">SSH Port</label>
                <input className="input text-xs" type="number" value={sshSettings.port} onChange={(e) => setSSH('port', Number(e.target.value))} />
              </div>
              <div>
                <label className="label">Timeout (sec)</label>
                <input className="input text-xs" type="number" value={sshSettings.timeout} onChange={(e) => setSSH('timeout', Number(e.target.value))} />
              </div>
              <div>
                <label className="label">Parallel Threads</label>
                <input className="input text-xs" type="number" value={sshSettings.max_threads} onChange={(e) => setSSH('max_threads', Number(e.target.value))} />
              </div>
              <div>
                <label className="label">Jump Host IP</label>
                <input className="input text-xs font-mono" placeholder="optional" value={sshSettings.jump_host || ''} onChange={(e) => setSSH('jump_host', e.target.value)} />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
