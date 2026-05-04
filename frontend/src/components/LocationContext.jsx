const REGIONS = ['KNA', 'KEU', 'KAP', 'KLA', 'MENAT']
const LOCATION_TYPES = ['Plant', 'Corporate Office', 'Data center', 'Warehouse', 'RSO']

export default function LocationContext({ value, onChange }) {
  const set = (key, val) => onChange({ ...value, [key]: val })

  return (
    <div className="space-y-3">
      <div>
        <label className="label">Region *</label>
        <select className="input" value={value.region || ''} onChange={(e) => set('region', e.target.value)}>
          <option value="">— Select Region —</option>
          {REGIONS.map((r) => <option key={r}>{r}</option>)}
        </select>
      </div>
      <div>
        <label className="label">Location</label>
        <input
          className="input"
          placeholder="e.g. India - Powai"
          value={value.location || ''}
          onChange={(e) => set('location', e.target.value)}
        />
      </div>
      <div>
        <label className="label">Location Type</label>
        <select className="input" value={value.location_type || ''} onChange={(e) => set('location_type', e.target.value)}>
          <option value="">— Select Type —</option>
          {LOCATION_TYPES.map((t) => <option key={t}>{t}</option>)}
        </select>
      </div>
      <div>
        <label className="label">Site Name</label>
        <input
          className="input"
          placeholder="e.g. Powai-DC-01"
          value={value.site_name || ''}
          onChange={(e) => set('site_name', e.target.value)}
        />
      </div>
    </div>
  )
}
