import { useState } from 'react'
import { ChevronDown, ChevronRight, Plus } from 'lucide-react'

export default function NeighborPanel({ neighbors, sourceIp, onAddNeighbor }) {
  const [open, setOpen] = useState(false)

  if (!neighbors || neighbors.length === 0) {
    return <span className="text-gray-400 text-xs italic">None found</span>
  }

  return (
    <div>
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 font-medium"
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        {neighbors.length} neighbor{neighbors.length !== 1 ? 's' : ''}
      </button>

      {open && (
        <div className="mt-2 rounded-lg border border-gray-200 overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50 text-gray-500">
              <tr>
                <th className="px-2 py-1.5 text-left font-medium">Hostname</th>
                <th className="px-2 py-1.5 text-left font-medium">IP</th>
                <th className="px-2 py-1.5 text-left font-medium">Type</th>
                <th className="px-2 py-1.5 text-left font-medium">Local Port</th>
                <th className="px-2 py-1.5 text-left font-medium">Remote Port</th>
                <th className="px-2 py-1.5 text-left font-medium">Protocol</th>
                <th className="px-2 py-1.5 text-left font-medium">Platform</th>
                <th className="px-2 py-1.5 text-left font-medium"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {neighbors.map((n, i) => (
                <tr key={i} className="bg-white hover:bg-gray-50">
                  <td className="px-2 py-1.5 font-mono font-medium text-gray-800">{n.hostname}</td>
                  <td className="px-2 py-1.5 font-mono text-gray-600">{n.ip || '—'}</td>
                  <td className="px-2 py-1.5">
                    <span className={n.device_category === 'AP' ? 'badge-blue' : 'badge-green'}>
                      {n.device_category === 'AP' ? '📡 AP' : '🔌 Switch'}
                    </span>
                  </td>
                  <td className="px-2 py-1.5 text-gray-500 font-mono">{n.local_interface || '—'}</td>
                  <td className="px-2 py-1.5 text-gray-500 font-mono">{n.remote_interface || '—'}</td>
                  <td className="px-2 py-1.5">
                    <span className={n.source === 'CDP' ? 'badge-blue' : 'badge-gray'}>{n.source}</span>
                  </td>
                  <td className="px-2 py-1.5 text-gray-400 max-w-[120px] truncate">{n.platform || '—'}</td>
                  <td className="px-2 py-1.5">
                    {n.ip && (
                      <button
                        onClick={() => onAddNeighbor(n)}
                        title="SSH into this neighbor"
                        className="flex items-center gap-1 text-blue-600 hover:text-blue-800 font-medium whitespace-nowrap"
                      >
                        <Plus size={12} /> Add
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
