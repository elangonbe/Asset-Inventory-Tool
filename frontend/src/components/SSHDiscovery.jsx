import { useState, useEffect, useRef } from 'react'
import { Zap, StopCircle } from 'lucide-react'
import DeviceInputPanel from './DeviceInputPanel.jsx'
import LocationContext  from './LocationContext.jsx'
import DiscoveryResults from './DiscoveryResults.jsx'
import { startDiscovery, getDiscovery, cancelDiscovery, addDeviceToRFC, addNeighborToQueue, updateDiscoveryDevice } from '../api.js'

const DEFAULT_CREDS = { username: '', password: '', secret: '' }
const DEFAULT_SSH   = { port: 22, timeout: 30, max_threads: 10, jump_host: '' }
const DEFAULT_LOC   = { region: '', location: '', location_type: '', site_name: '' }

export default function SSHDiscovery({ uploadId, rfcQueue, setRfcQueue }) {
  const [devices, setDevices]       = useState([{ ip: '', device_type: 'cisco_ios', target_sheet: 'Switches' }])
  const [credentials, setCredentials] = useState(DEFAULT_CREDS)
  const [sshSettings, setSshSettings] = useState(DEFAULT_SSH)
  const [locationCtx, setLocationCtx] = useState(DEFAULT_LOC)

  const [sessionId, setSessionId]   = useState(null)
  const [session, setSession]       = useState(null)
  const [error, setError]           = useState(null)
  const [running, setRunning]       = useState(false)
  const pollRef = useRef(null)

  const validDevices = devices.filter((d) => d.ip.trim())

  const startPoll = (sid) => {
    if (pollRef.current) clearInterval(pollRef.current)
    pollRef.current = setInterval(async () => {
      try {
        const res = await getDiscovery(sid)
        setSession(res.data)
        if (res.data.status !== 'running') {
          clearInterval(pollRef.current)
          pollRef.current = null
          setRunning(false)
        }
      } catch {
        clearInterval(pollRef.current)
        setRunning(false)
      }
    }, 2000)
  }

  useEffect(() => () => pollRef.current && clearInterval(pollRef.current), [])

  const handleStart = async () => {
    if (!validDevices.length) { setError('Add at least one device IP'); return }
    if (!credentials.username || !credentials.password) { setError('Username and password required'); return }
    setError(null)
    setRunning(true)

    try {
      const payload = {
        devices: validDevices,
        credentials,
        location_context: locationCtx,
        ssh_settings: { ...sshSettings, jump_host: sshSettings.jump_host || null },
      }
      const res = await startDiscovery(payload)
      const sid = res.data.session_id
      setSessionId(sid)
      setSession({ status: 'running', total: validDevices.length, completed: 0, results: [] })
      startPoll(sid)
    } catch (e) {
      setError(e.response?.data?.detail || e.message)
      setRunning(false)
    }
  }

  const handleCancel = async () => {
    if (sessionId) await cancelDiscovery(sessionId).catch(() => {})
    if (pollRef.current) clearInterval(pollRef.current)
    setRunning(false)
  }

  const handleAddToRFC = async (device, rfcId) => {
    if (!rfcId) { alert('Select an RFC first'); return }

    // Build a device row appropriate for the target sheet
    const deviceRow = {
      'CIName (DeviceName/Hostname)': device.hostname || '',
      'Primary IP Address': device.ip,
      'Model name': device.model_name || '',
      'Model ID': device.model_id || '',
      'Serial number': device.serial_number || '',
      'OEM': device.oem || '',
      'Region': device.region || locationCtx.region,
      'Location': device.location || locationCtx.location,
      'Location Type': device.location_type || locationCtx.location_type,
      'CI Type': 'Network',
    }

    try {
      await addDeviceToRFC({
        rfc_id: rfcId,
        device: deviceRow,
        sheet_name: device.target_sheet,
        change_type: 'Add',
      })
      alert(`Added ${device.hostname || device.ip} to RFC`)
    } catch (e) {
      alert('Failed to add to RFC: ' + (e.response?.data?.detail || e.message))
    }
  }

  const handleAddNeighborForSSH = async (neighbor, sourceDevice) => {
    if (!sessionId || !neighbor.ip) { alert('Neighbor has no IP — cannot SSH into it'); return }
    try {
      await addNeighborToQueue(sessionId, {
        neighbor_ip: neighbor.ip,
        hostname: neighbor.hostname,
        device_type: neighbor.device_category === 'AP' ? 'cisco_xe' : 'cisco_ios',
        target_sheet: neighbor.device_category === 'AP' ? 'Wireless Access Points' : 'Switches',
        region: sourceDevice.region,
        location: sourceDevice.location,
        location_type: sourceDevice.location_type,
      })
      // Refresh session
      const res = await getDiscovery(sessionId)
      setSession(res.data)
      alert(`${neighbor.hostname} (${neighbor.ip}) queued for SSH discovery`)
    } catch (e) {
      alert('Error: ' + (e.response?.data?.detail || e.message))
    }
  }

  const handleUpdateDevice = async (deviceIp, updates) => {
    if (!sessionId) return
    await updateDiscoveryDevice(sessionId, deviceIp, updates)
    setSession((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        results: prev.results.map((device) =>
          device.ip === deviceIp ? { ...device, ...updates } : device
        ),
      }
    })
  }

  const handleRetryFailed = (failedIPs) => {
    // Re-add failed IPs to devices list and restart
    setDevices(failedIPs.map((ip) => {
      const existing = session?.results?.find((r) => r.ip === ip)
      return { ip, device_type: existing?.device_type || 'cisco_ios', target_sheet: existing?.target_sheet || 'Switches' }
    }))
    setSession(null)
    setSessionId(null)
    setRunning(false)
  }

  return (
    <div className="flex gap-4 h-full">
      {/* ── LEFT: Device Input ───────────────────────────── */}
      <div className="w-80 shrink-0 space-y-4">
        <div className="card p-4">
          <h2 className="font-semibold text-gray-700 mb-3 text-sm">Location Context</h2>
          <p className="text-xs text-gray-400 mb-3">Applied to all devices in this batch</p>
          <LocationContext value={locationCtx} onChange={setLocationCtx} />
        </div>

        <DeviceInputPanel
          devices={devices}
          setDevices={setDevices}
          credentials={credentials}
          setCredentials={setCredentials}
          sshSettings={sshSettings}
          setSshSettings={setSshSettings}
        />

        {error && (
          <div className="card p-3 bg-red-50 border-red-200 text-red-700 text-xs">{error}</div>
        )}

        {running ? (
          <button onClick={handleCancel} className="btn-danger w-full">
            <StopCircle size={16} /> Cancel Discovery
          </button>
        ) : (
          <button
            onClick={handleStart}
            disabled={!validDevices.length || !credentials.username || !credentials.password}
            className="btn-primary w-full"
          >
            <Zap size={16} /> Start Discovery ({validDevices.length} device{validDevices.length !== 1 ? 's' : ''})
          </button>
        )}

        {running && (
          <div className="text-center">
            <div className="inline-flex items-center gap-2 text-blue-600 text-xs font-medium animate-pulse">
              <span className="inline-block w-2 h-2 rounded-full bg-blue-500"></span>
              Discovery running… {session?.completed || 0}/{session?.total || 0} complete
            </div>
            {session?.total > 0 && (
              <div className="mt-2 h-1.5 bg-gray-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-500 rounded-full transition-all"
                  style={{ width: `${((session?.completed || 0) / session.total) * 100}%` }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── RIGHT: Results ───────────────────────────────── */}
      <div className="flex-1 min-w-0">
        <DiscoveryResults
          session={session}
          sessionId={sessionId}
          onRetryFailed={handleRetryFailed}
          onAddToRFC={handleAddToRFC}
          onUpdateDevice={handleUpdateDevice}
          rfcQueue={rfcQueue}
          onAddNeighborForSSH={handleAddNeighborForSSH}
        />
      </div>
    </div>
  )
}
