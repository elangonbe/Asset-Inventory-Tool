import { useState, useEffect, useCallback } from 'react'
import {
  Upload, Search, FileText, Eye, BarChart2, ScrollText, Wifi,
  LogOut, Trash2, User,
} from 'lucide-react'
import axios from 'axios'
import { motion, AnimatePresence } from 'framer-motion'

import LoginPage        from './components/LoginPage.jsx'
import UploadInventory  from './components/UploadInventory.jsx'
import SSHDiscovery     from './components/SSHDiscovery.jsx'
import RFCEntryForm     from './components/RFCEntryForm.jsx'
import DiffPreview      from './components/DiffPreview.jsx'
import SearchView       from './components/SearchView.jsx'
import EOLDashboard     from './components/EOLDashboard.jsx'
import AuditLog         from './components/AuditLog.jsx'

const TABS = [
  { id: 'upload',   label: 'Upload Inventory',    icon: Upload },
  { id: 'discover', label: 'SSH Discovery',        icon: Wifi },
  { id: 'rfc',      label: 'RFC Changes',          icon: FileText },
  { id: 'preview',  label: 'Preview & Generate',  icon: Eye },
  { id: 'search',   label: 'Search',              icon: Search },
  { id: 'eol',      label: 'EOL Dashboard',        icon: BarChart2 },
  { id: 'audit',    label: 'RFC Audit',            icon: ScrollText },
]

// ── localStorage keys ─────────────────────────────────────────────────────────
const LS_AUTH      = 'kellanova_auth'
const LS_USER      = 'kellanova_user'
const LS_UPLOAD_ID = 'kellanova_upload_id'
const LS_META      = 'kellanova_upload_meta'
const LS_RFC       = 'kellanova_rfc_queue'
const LS_TAB       = 'kellanova_active_tab'

function lsGet(key, fallback = null) {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : JSON.parse(v)
  } catch { return fallback }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch {}
}
function lsDel(...keys) {
  keys.forEach((k) => { try { localStorage.removeItem(k) } catch {} })
}

export default function App() {
  // ── Auth ────────────────────────────────────────────────────────────────────
  const [isAuth, setIsAuth]     = useState(() => lsGet(LS_AUTH, false))
  const [username, setUsername] = useState(() => lsGet(LS_USER, ''))

  // ── Inventory state — hydrated from localStorage ───────────────────────────
  const [uploadId, _setUploadId]     = useState(() => lsGet(LS_UPLOAD_ID, null))
  const [uploadMeta, _setUploadMeta] = useState(() => lsGet(LS_META, null))
  const [rfcQueue, _setRfcQueue]     = useState(() => lsGet(LS_RFC, []))
  const [activeTab, _setActiveTab]   = useState(() => lsGet(LS_TAB, 'upload'))

  // ── Persist helpers ────────────────────────────────────────────────────────
  const setUploadId = useCallback((id) => {
    _setUploadId(id)
    id ? lsSet(LS_UPLOAD_ID, id) : lsDel(LS_UPLOAD_ID)
  }, [])
  const setUploadMeta = useCallback((meta) => {
    _setUploadMeta(meta)
    meta ? lsSet(LS_META, meta) : lsDel(LS_META)
  }, [])
  const setRfcQueue = useCallback((q) => {
    const val = typeof q === 'function' ? q(_rfcQueueRef.current) : q
    _setRfcQueue(val)
    lsSet(LS_RFC, val)
  }, [])
  const setActiveTab = useCallback((t) => {
    _setActiveTab(t)
    lsSet(LS_TAB, t)
  }, [])

  // ref for setRfcQueue closure
  const _rfcQueueRef = { current: rfcQueue }
  useEffect(() => { _rfcQueueRef.current = rfcQueue })

  // ── On login: sync RFC queue from backend (persists across browser sessions) ──
  useEffect(() => {
    if (!isAuth) return
    axios.get('/api/rfc')
      .then((r) => {
        const serverRfcs = r.data?.rfcs
        if (Array.isArray(serverRfcs) && serverRfcs.length > 0) {
          // Merge: server is source of truth — replace local state
          _setRfcQueue(serverRfcs)
          lsSet(LS_RFC, serverRfcs)
        }
      })
      .catch(() => {})
  }, [isAuth]) // eslint-disable-line

  // ── On mount: verify upload_id is still valid on backend ──────────────────
  useEffect(() => {
    if (!uploadId) return
    axios.get(`/api/inventory/${uploadId}/summary`)
      .catch(() => {
        // Backend lost the session (was restarted without disk data)
        // Try to recover the saved session from backend startup
        axios.get('/api/session').then((r) => {
          const savedId = r.data?.upload_id
          if (savedId && savedId !== uploadId) {
            // Backend reloaded with a different id — update our pointer
            setUploadId(savedId)
          }
        }).catch(() => {
          // Backend truly has nothing — clear our stale pointer
          setUploadId(null)
          setUploadMeta(null)
        })
      })
  }, []) // eslint-disable-line

  // ── Login / Logout ─────────────────────────────────────────────────────────
  const handleLogin = (user) => {
    lsSet(LS_AUTH, true)
    lsSet(LS_USER, user)
    setIsAuth(true)
    setUsername(user)
  }
  const handleLogout = () => {
    lsSet(LS_AUTH, false)
    setIsAuth(false)
    setUsername('')
  }

  // ── Clear session ──────────────────────────────────────────────────────────
  const [showClearModal, setShowClearModal] = useState(false)

  const executeClear = async () => {
    try { await axios.delete('/api/session') } catch {}
    setUploadId(null)
    setUploadMeta(null)
    _setRfcQueue([])
    lsDel(LS_UPLOAD_ID, LS_META, LS_RFC)
    localStorage.setItem(LS_RFC, JSON.stringify([]))
    setActiveTab('upload')
    setShowClearModal(false)
  }

  // ── Upload success ─────────────────────────────────────────────────────────
  const handleUploadSuccess = (data) => {
    if (!data) {
      setUploadId(null)
      setUploadMeta(null)
      return
    }
    setUploadId(data.upload_id)
    setUploadMeta(data)
  }

  // ── Guard: not logged in ───────────────────────────────────────────────────
  if (!isAuth) return <LoginPage onLogin={handleLogin} />

  // ── Tab content ────────────────────────────────────────────────────────────
  const renderContent = () => {
    switch (activeTab) {
      case 'upload':   return <UploadInventory onSuccess={handleUploadSuccess} uploadMeta={uploadMeta} />
      case 'discover': return <SSHDiscovery uploadId={uploadId} rfcQueue={rfcQueue} setRfcQueue={setRfcQueue} />
      case 'rfc':      return <RFCEntryForm uploadId={uploadId} rfcQueue={rfcQueue} setRfcQueue={setRfcQueue} />
      case 'preview':  return <DiffPreview uploadId={uploadId} uploadMeta={uploadMeta} />
      case 'search':   return <SearchView uploadId={uploadId} />
      case 'eol':      return <EOLDashboard uploadId={uploadId} />
      case 'audit':    return <AuditLog />
      default:         return null
    }
  }

  return (
    <div className="min-h-screen flex flex-col">
      {/* ── Top bar ───────────────────────────────────────────────────────── */}
      <header className="bg-[#1F4E79] text-white shadow-lg">
        <div className="max-w-screen-2xl mx-auto px-4 py-2.5 flex items-center justify-between gap-4">
          {/* Brand */}
          <div className="flex items-center gap-3 shrink-0">
            <div className="text-2xl">📋</div>
            <div>
              <div className="font-bold text-base leading-tight">Kellanova Network Asset Inventory</div>
              <div className="text-blue-200 text-xs">Monthly inventory automation tool</div>
            </div>
          </div>

          {/* Right side actions */}
          <div className="flex items-center gap-2 flex-wrap justify-end">
            {/* Credentials banner */}
            <div className="hidden sm:flex items-center gap-1.5 bg-yellow-50 text-yellow-800 border border-yellow-300 rounded-lg px-2.5 py-1 text-xs font-medium">
              🔒 Credentials in memory only — cleared on refresh
            </div>

            {/* Clear session */}
            <button
              onClick={() => setShowClearModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-red-600 hover:bg-red-700 text-white transition-colors"
              title="Clear all session data"
            >
              <Trash2 size={13} /> Clear Session
            </button>

            {/* User + logout */}
            <div className="flex items-center gap-1.5 bg-blue-600 rounded-lg px-3 py-1.5 text-xs font-medium">
              <User size={13} />
              <span>{username}</span>
            </div>
            <button
              onClick={handleLogout}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-700 hover:bg-blue-800 transition-colors"
              title="Sign out"
            >
              <LogOut size={13} /> Sign out
            </button>
          </div>
        </div>

        {/* ── Tab nav ──────────────────────────────────────────────────────── */}
        <nav className="max-w-screen-2xl mx-auto px-4 flex gap-0.5 pb-0 overflow-x-auto">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium rounded-t-lg transition-colors whitespace-nowrap
                ${activeTab === id
                  ? 'bg-gray-50 text-[#1F4E79]'
                  : 'text-blue-100 hover:text-white hover:bg-blue-700'
                }`}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
        </nav>
      </header>

      {/* ── No inventory warning ──────────────────────────────────────────── */}
      {!uploadId && !['upload','audit'].includes(activeTab) && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-700 text-center py-1.5 text-xs font-medium">
          ⚠️ No inventory loaded —{' '}
          <button onClick={() => setActiveTab('upload')} className="underline font-semibold">
            Upload Inventory
          </button>{' '}
          first
        </div>
      )}

      {/* ── Main content ──────────────────────────────────────────────────── */}
      <main className="flex-1 max-w-screen-2xl mx-auto w-full px-4 py-6 overflow-hidden">
        <AnimatePresence mode="wait">
          <motion.div
            key={activeTab}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.2 }}
          >
            {renderContent()}
          </motion.div>
        </AnimatePresence>
      </main>

      <footer className="text-center text-gray-400 text-xs py-3 border-t">
        Kellanova Network Asset Inventory Tool — runs 100% locally, no internet required
      </footer>

      {/* ── Clear Session Modal ───────────────────────────────────────────── */}
      <AnimatePresence>
        {showClearModal && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-50 px-4"
          >
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white/90 backdrop-blur-xl rounded-3xl shadow-2xl p-7 w-full max-w-md border border-white/50"
            >
              <div className="flex items-center gap-4 mb-5">
                <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center shrink-0 shadow-inner">
                  <Trash2 size={20} className="text-red-600" />
                </div>
                <div>
                  <h2 className="font-bold text-slate-800 text-lg">Clear Session Data?</h2>
                  <p className="text-slate-500 text-sm">This will remove everything listed below.</p>
                </div>
              </div>

            <ul className="text-sm text-gray-600 space-y-1.5 mb-5 bg-gray-50 rounded-lg p-3">
              <li>🗂️ Loaded inventory file</li>
              <li>📋 All RFC entries and device changes</li>
              <li>🔍 Discovery session results</li>
              <li>💾 Saved session files on disk</li>
            </ul>

            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-5">
              ⚠️ The RFC Audit Trail is <strong>not</strong> deleted — past generated inventories remain in the audit log.
            </p>

              <div className="flex gap-3 mt-6">
                <button onClick={() => setShowClearModal(false)} className="btn-secondary flex-1 py-2.5">
                  Cancel
                </button>
                <button onClick={executeClear} className="btn-danger flex-1 py-2.5">
                  <Trash2 size={16} /> Yes, Clear
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
