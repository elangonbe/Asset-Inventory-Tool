/**
 * ManualDeviceForm — single-device form AND bulk-paste import from Excel/CSV.
 */
import { useState, useEffect, useMemo } from 'react'
import { PlusCircle, ChevronDown, ChevronRight, ClipboardList, Table2, CheckCircle2, XCircle, Loader2, AlertTriangle } from 'lucide-react'
import { addDeviceToRFC, searchInventory } from '../api.js'

// ── Option lists ──────────────────────────────────────────────────────────────
const REGIONS        = ['KNA', 'KEU', 'KAP', 'KLA', 'MENAT']
const LOCATION_TYPES = ['Plant', 'Corporate Office', 'Data center', 'Warehouse', 'RSO', 'Distribution Center', 'Branch Office']
const OEMS           = ['Cisco', 'Aruba', 'F5 Networks', 'Silver Peak', 'Palo Alto', 'Juniper', 'HPE', 'Fortinet', 'Huawei']
const CI_TYPES_ROUTER   = ['Router', 'Core Router', 'Edge Router', 'Distribution Router']
const CI_TYPES_SWITCH   = ['Switch', 'Core Switch', 'Distribution Switch', 'Access Switch', 'Top-of-Rack Switch']
const CI_TYPES_SECURITY = ['Firewall', 'VPN Concentrator', 'IDS/IPS', 'UTM']
const CI_SUBTYPES_SWITCH = ['Layer 2', 'Layer 3', 'Stackable', 'Chassis-based', 'PoE']
const CI_SUBTYPES_AP     = ['802.11ac', '802.11ax (Wi-Fi 6)', '802.11n', 'Outdoor', 'Indoor']
const AP_TYPES   = ['Indoor', 'Outdoor']
const PROD_DEV   = ['Prod', 'Dev', 'Lab', 'Staging']
const CHANGE_TYPES = ['Add', 'Remove', 'Modify']

const TARGET_SHEETS = [
  'Routers', 'Routers (F5)', 'Routers (Security)',
  'Switches', 'External Switches',
  'Wireless Access Points', 'Wireless WLC', 'SDWAN',
]

const DEFAULT_SHEET_BY_KEYWORD = [
  { match: /\b(f5|load balancer|vip)\b/i, sheet: 'Routers (F5)' },
  { match: /\b(asa|firewall|security|vpn|palo alto|fortinet|ftd|fxos)\b/i, sheet: 'Routers (Security)' },
  { match: /\b(access point|\bap\b|wireless ap)\b/i, sheet: 'Wireless Access Points' },
  { match: /\b(wlc|controller|9800)\b/i, sheet: 'Wireless WLC' },
  { match: /\b(sdwan|v.?edge|silver peak|appliance)\b/i, sheet: 'SDWAN' },
  { match: /\b(router|rtr|isr|asr)\b/i, sheet: 'Routers' },
  { match: /\b(external switch|ext switch)\b/i, sheet: 'External Switches' },
  { match: /\b(switch|sw|c9300|c9200|nexus|n9k)\b/i, sheet: 'Switches' },
]

function inferSheetFromText(text, fallback = 'Switches') {
  const hit = DEFAULT_SHEET_BY_KEYWORD.find(({ match }) => match.test(text))
  return hit?.sheet || fallback
}

function inferSheetFromDevice(device, fallback = 'Switches') {
  return inferSheetFromText(Object.values(device).filter(Boolean).join(' '), fallback)
}

function fieldsForSheet(sheet) {
  return SHEET_FIELDS[sheet] || []
}

function fieldByKey(sheet, key) {
  return fieldsForSheet(sheet).find((f) => f.key === key)
}

function sheetKeyForMappedField(mappedKey, targetSheet) {
  if (!mappedKey || mappedKey === '__skip__') return mappedKey
  if (fieldByKey(targetSheet, mappedKey)) return mappedKey

  const targetFields = fieldsForSheet(targetSheet)
  const sourceField = Object.values(SHEET_FIELDS).flat().find((f) => f.key === mappedKey)
  if (sourceField) {
    const byLabel = targetFields.find((f) => f.label.toLowerCase() === sourceField.label.toLowerCase())
    if (byLabel) return byLabel.key
  }

  const normalized = mappedKey.toLowerCase()
  const aliases = [
    ['CIName (DeviceName/Hostname)', ['Hostname', 'Host Name']],
    ['Primary IP Address', ['IP Address', 'Primary ASA IP Address', 'IP Address/Mask']],
    ['Serial number', ['Serial Number']],
    ['Model name', ['Model Name', 'Appliance Model']],
    ['OEM', ['Manufacturer']],
    ['Location Type', ['Site Type']],
    ['Location', ['Site Name']],
  ]
  for (const [canonical, equivalents] of aliases) {
    const group = [canonical, ...equivalents].map((v) => v.toLowerCase())
    if (group.includes(normalized)) {
      const field = targetFields.find((f) => group.includes(f.key.toLowerCase()))
      if (field) return field.key
    }
  }
  return null
}

function extractFirst(regex, text) {
  return text.match(regex)?.[1]?.trim() || ''
}

function parsePromptDetails(prompt) {
  const text = prompt.trim()
  const lower = text.toLowerCase()
  const action = /\b(remove|delete|decommission|retire)\b/i.test(text)
    ? 'Remove'
    : /\b(modify|update|change)\b/i.test(text)
      ? 'Modify'
      : 'Add'
  const sheet = inferSheetFromText(text)
  const fields = fieldsForSheet(sheet)
  const device = {}

  const ip = extractFirst(/\b(\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?)\b/, text)
  const hostname = extractFirst(/\b(?:hostname|host|name|device)\s*[:=-]?\s*([a-z][a-z0-9._-]{2,})/i, text)
    || extractFirst(/\b([a-z][a-z0-9-]{2,}(?:-(?:sw|rtr|fw|ap|wlc|sdwan|lb|f5)[a-z0-9-]*|[a-z0-9-]*-(?:sw|rtr|fw|ap|wlc|sdwan|lb|f5)[a-z0-9-]*))\b/i, text)
  const model = extractFirst(/\b(?:model|model name)\s*[:=-]?\s*([A-Z0-9][A-Z0-9._-]{2,})/i, text)
  const modelId = extractFirst(/\b(?:model id|pid)\s*[:=-]?\s*([A-Z0-9][A-Z0-9._-]{2,})/i, text)
  const serial = extractFirst(/\b(?:serial|sn|s\/n)\s*[:=-]?\s*([A-Z0-9-]{4,})/i, text)
  const region = extractFirst(/\b(KNA|KEU|KAP|KLA|MENAT)\b/i, text).toUpperCase()
  const oem = extractFirst(/\b(?:oem|vendor|manufacturer)\s*[:=-]?\s*([a-z0-9 &.-]{2,})(?=\s+(?:model|serial|sn|region|location|site|ip|hostname)\b|$)/i, text)
  const location = extractFirst(/\b(?:location|site)\s*[:=-]?\s*([^,;]+)(?=\s+(?:model|serial|sn|region|oem|vendor|ip|hostname)\b|$)/i, text)

  const assign = (preferredKeys, value) => {
    if (!value) return
    const field = fields.find((f) => preferredKeys.includes(f.key))
    if (field) device[field.key] = value
  }

  assign(['CIName (DeviceName/Hostname)', 'Hostname', 'Host Name'], hostname)
  assign(['Primary IP Address', 'IP Address', 'Primary ASA IP Address', 'IP Address/Mask'], ip)
  assign(['Model name', 'Model Name', 'Appliance Model'], model)
  assign(['Model ID'], modelId || model)
  assign(['Serial number', 'Serial Number'], serial)
  assign(['Region'], region)
  assign(['OEM', 'Manufacturer'], oem)
  assign(['Location', 'Site Name'], location)

  if (fieldByKey(sheet, 'CI Type') && !device['CI Type']) {
    device['CI Type'] = sheet.includes('Switch') ? 'Switch'
      : sheet === 'Wireless Access Points' ? 'Access Point'
        : sheet === 'Wireless WLC' ? 'WLC'
          : sheet.includes('Security') ? 'Firewall'
            : sheet === 'Routers' ? 'Router'
              : ''
  }

  return { action, sheet, device }
}

// ── Field definitions per sheet ───────────────────────────────────────────────
const SHEET_FIELDS = {
  'Routers': [
    { key: 'Region',                       label: 'Region',           type: 'combobox', options: REGIONS,          required: true },
    { key: 'Location',                     label: 'Location / Site',  type: 'text',     placeholder: 'Seattle / Sumner, WA' },
    { key: 'Location Type',                label: 'Location Type',    type: 'combobox', options: LOCATION_TYPES },
    { key: 'CIName (DeviceName/Hostname)', label: 'Hostname',         type: 'text',     required: true, placeholder: 'us-seac-rtr901' },
    { key: 'Primary IP Address',           label: 'Primary IP',       type: 'text',     required: true, placeholder: '10.1.2.3' },
    { key: 'CI Type',                      label: 'CI Type',          type: 'combobox', options: CI_TYPES_ROUTER },
    { key: 'Model name',                   label: 'Model Name',       type: 'text',     placeholder: 'ASR1001-X' },
    { key: 'Model ID',                     label: 'Model ID',         type: 'text',     placeholder: 'ASR1001-HX' },
    { key: 'Serial number',                label: 'Serial Number',    type: 'text',     placeholder: 'TTM25210ABC' },
    { key: 'OEM',                          label: 'OEM / Vendor',     type: 'combobox', options: OEMS },
    { key: 'End of Sale',                  label: 'End of Sale',      type: 'date' },
    { key: 'End of Support',               label: 'End of Support',   type: 'date' },
  ],
  'Routers (F5)': [
    { key: 'Location',   label: 'Location / Site', type: 'text',     placeholder: 'Chicago DC' },
    { key: 'Hostname',   label: 'Hostname',         type: 'text',     required: true, placeholder: 'f5-chi-lb01' },
    { key: 'IP Address', label: 'IP Address',       type: 'text',     required: true, placeholder: '10.1.2.3' },
    { key: 'Comments',   label: 'Comments',         type: 'text',     placeholder: 'Production load balancer' },
    { key: '(Prod/Dev)', label: 'Prod / Dev',       type: 'combobox', options: PROD_DEV },
    { key: 'VIP subnet', label: 'VIP Subnet',       type: 'text',     placeholder: '10.10.10.0/24' },
    { key: 'Self IPs',   label: 'Self IPs',         type: 'text',     placeholder: '10.10.10.1, 10.10.10.2' },
  ],
  'Routers (Security)': [
    { key: 'Region',                  label: 'Region',           type: 'combobox', options: REGIONS, required: true },
    { key: 'Site Name',               label: 'Site Name',        type: 'text',     placeholder: 'Chicago HQ' },
    { key: 'Site Type',               label: 'Site Type',        type: 'combobox', options: LOCATION_TYPES },
    { key: 'CI Type',                 label: 'CI Type',          type: 'combobox', options: CI_TYPES_SECURITY },
    { key: 'CI Sub type',             label: 'CI Sub Type',      type: 'text',     placeholder: 'ASA, FTD, …' },
    { key: 'Manufacturer',            label: 'Manufacturer',     type: 'combobox', options: OEMS },
    { key: 'Model Name',              label: 'Model Name',       type: 'text',     placeholder: 'FPR-2110' },
    { key: 'Model ID',                label: 'Model ID',         type: 'text' },
    { key: 'Serial number',           label: 'Serial Number',    type: 'text' },
    { key: 'Host Name',               label: 'Hostname',         type: 'text',     required: true, placeholder: 'us-chi-asa01' },
    { key: 'Primary ASA IP Address',  label: 'Primary IP',       type: 'text',     required: true, placeholder: '10.1.2.3' },
    { key: 'FXOS IP Address',         label: 'FXOS IP',          type: 'text' },
    { key: 'End of Sale',             label: 'End of Sale',      type: 'date' },
    { key: 'End of Support',          label: 'End of Support',   type: 'date' },
  ],
  'Switches': [
    { key: 'Region',                       label: 'Region',           type: 'combobox', options: REGIONS,            required: true },
    { key: 'Location',                     label: 'Location / Site',  type: 'text',     placeholder: 'Chicago HQ' },
    { key: 'Location Type',                label: 'Location Type',    type: 'combobox', options: LOCATION_TYPES },
    { key: 'CIName (DeviceName/Hostname)', label: 'Hostname',         type: 'text',     required: true, placeholder: 'us-chi-sw01' },
    { key: 'Primary IP Address',           label: 'Primary IP',       type: 'text',     required: true, placeholder: '10.1.2.3' },
    { key: 'CI Type',                      label: 'CI Type',          type: 'combobox', options: CI_TYPES_SWITCH },
    { key: 'CI Sub type',                  label: 'CI Sub Type',      type: 'combobox', options: CI_SUBTYPES_SWITCH },
    { key: 'Model name',                   label: 'Model Name',       type: 'text',     placeholder: 'C9300-48P' },
    { key: 'Model ID',                     label: 'Model ID',         type: 'text',     placeholder: 'C9300-48P-E' },
    { key: 'Serial number',                label: 'Serial Number',    type: 'text' },
    { key: 'OEM',                          label: 'OEM / Vendor',     type: 'combobox', options: OEMS },
    { key: 'End of Sale',                  label: 'End of Sale',      type: 'date' },
    { key: 'End of Support',               label: 'End of Support',   type: 'date' },
  ],
  'External Switches': [
    { key: 'Region',                       label: 'Region',           type: 'combobox', options: REGIONS,        required: true },
    { key: 'Location',                     label: 'Location / Site',  type: 'text' },
    { key: 'Location Type',                label: 'Location Type',    type: 'combobox', options: LOCATION_TYPES },
    { key: 'CIName (DeviceName/Hostname)', label: 'Hostname',         type: 'text',     required: true },
    { key: 'Primary IP Address',           label: 'Primary IP',       type: 'text',     required: true },
    { key: 'Model ID',                     label: 'Model ID',         type: 'text' },
    { key: 'Serial number',                label: 'Serial Number',    type: 'text' },
    { key: 'OEM',                          label: 'OEM / Vendor',     type: 'combobox', options: OEMS },
    { key: 'End of Sale',                  label: 'End of Sale',      type: 'date' },
    { key: 'End of Support',               label: 'End of Support',   type: 'date' },
  ],
  'Wireless Access Points': [
    { key: 'Region',                       label: 'Region',           type: 'combobox', options: REGIONS,         required: true },
    { key: 'Location',                     label: 'Location / Site',  type: 'text' },
    { key: 'Location Type',                label: 'Location Type',    type: 'combobox', options: LOCATION_TYPES },
    { key: 'CIName (DeviceName/Hostname)', label: 'Hostname',         type: 'text',     required: true, placeholder: 'us-chi-ap-01' },
    { key: 'Primary IP Address',           label: 'Primary IP',       type: 'text' },
    { key: 'CI Type',                      label: 'CI Type',          type: 'text',     placeholder: 'Access Point' },
    { key: 'CI Sub type',                  label: 'CI Sub Type',      type: 'combobox', options: CI_SUBTYPES_AP },
    { key: 'Model name',                   label: 'Model Name',       type: 'text',     placeholder: 'C9120AXI' },
    { key: 'OEM',                          label: 'OEM / Vendor',     type: 'combobox', options: OEMS },
    { key: 'End of Sale',                  label: 'End of Sale',      type: 'date' },
    { key: 'End of Support',               label: 'End of Support',   type: 'date' },
    { key: 'AP Type (Indoor/Outdoor)',     label: 'AP Type',          type: 'combobox', options: AP_TYPES },
  ],
  'Wireless WLC': [
    { key: 'Region',                       label: 'Region',           type: 'combobox', options: REGIONS,         required: true },
    { key: 'Location',                     label: 'Location / Site',  type: 'text' },
    { key: 'Location Type',                label: 'Location Type',    type: 'combobox', options: LOCATION_TYPES },
    { key: 'CIName (DeviceName/Hostname)', label: 'Hostname',         type: 'text',     required: true, placeholder: 'us-chi-wlc01' },
    { key: 'Primary IP Address',           label: 'Primary IP',       type: 'text',     required: true },
    { key: 'CI Type',                      label: 'CI Type',          type: 'text',     placeholder: 'WLC' },
    { key: 'CI Sub type',                  label: 'CI Sub Type',      type: 'text' },
    { key: 'Model name',                   label: 'Model Name',       type: 'text',     placeholder: 'C9800-L' },
    { key: 'Model ID',                     label: 'Model ID',         type: 'text' },
    { key: 'Serial number',                label: 'Serial Number',    type: 'text' },
    { key: 'OEM',                          label: 'OEM / Vendor',     type: 'combobox', options: OEMS },
    { key: 'End of Sale',                  label: 'End of Sale',      type: 'date' },
    { key: 'End of Support',               label: 'End of Support',   type: 'date' },
  ],
  'SDWAN': [
    { key: 'Host Name',       label: 'Hostname',         type: 'text', required: true, placeholder: 'us-chi-sdwan-01' },
    { key: 'License',         label: 'License',          type: 'text', placeholder: 'BOOST-DNA, …' },
    { key: 'IP Address/Mask', label: 'IP / Mask',        type: 'text', required: true, placeholder: '10.1.2.3/30' },
    { key: 'Appliance Model', label: 'Appliance Model',  type: 'text', placeholder: 'ISR4331, vEdge 1000' },
    { key: 'Serial Number',   label: 'Serial Number',    type: 'text' },
    { key: 'Site Name',       label: 'Site Name',        type: 'text', placeholder: 'Chicago HQ' },
    { key: 'Location',        label: 'Location',         type: 'text', placeholder: 'Chicago, IL' },
  ],
}

// ── Bulk paste: header fuzzy-mapper ──────────────────────────────────────────
// Maps a pasted column header string → the correct schema field key for a sheet.
const GLOBAL_ALIASES = {
  'hostname':                       { 'Routers': 'CIName (DeviceName/Hostname)', 'Switches': 'CIName (DeviceName/Hostname)', 'External Switches': 'CIName (DeviceName/Hostname)', 'Wireless Access Points': 'CIName (DeviceName/Hostname)', 'Wireless WLC': 'CIName (DeviceName/Hostname)', 'Routers (F5)': 'Hostname', 'Routers (Security)': 'Host Name', 'SDWAN': 'Host Name' },
  'host name':                      { 'Routers (Security)': 'Host Name', 'SDWAN': 'Host Name' },
  'devicename':                     null, // → fallback exact
  'device name':                    null,
  'ciname (devicename/hostname)':   null,
  'primary ip address':             { 'Routers': 'Primary IP Address', 'Switches': 'Primary IP Address', 'External Switches': 'Primary IP Address', 'Wireless Access Points': 'Primary IP Address', 'Wireless WLC': 'Primary IP Address' },
  'primary ip':                     { 'Routers': 'Primary IP Address', 'Switches': 'Primary IP Address', 'External Switches': 'Primary IP Address', 'Wireless Access Points': 'Primary IP Address', 'Wireless WLC': 'Primary IP Address' },
  'ip address':                     { 'Routers (F5)': 'IP Address', 'Routers (Security)': 'Primary ASA IP Address' },
  'ip':                             { 'Routers (F5)': 'IP Address', 'Routers (Security)': 'Primary ASA IP Address' },
  'serial number':                  null,
  'serial no':                      null,
  'serialnumber':                   null,
  'sn':                             null,
  's/n':                            null,
  'model name':                     null,
  'model':                          null,
  'model id':                       null,
  'region':                         null,
  'location':                       null,
  'location type':                  null,
  'site name':                      null,
  'site type':                      null,
  'oem':                            null,
  'vendor':                         { '*': 'OEM' },
  'manufacturer':                   { 'Routers (Security)': 'Manufacturer' },
  'ci type':                        null,
  'device type':                    { '*': 'CI Type' },
  'type':                           { '*': 'CI Type' },
  'ci sub type':                    null,
  'ci sub':                         null,
  'end of sale':                    null,
  'eos date':                       { '*': 'End of Sale' },
  'end of support':                 null,
  'eosupport':                      { '*': 'End of Support' },
  'ap type (indoor/outdoor)':       null,
  'ap type':                        { 'Wireless Access Points': 'AP Type (Indoor/Outdoor)' },
  'license':                        null,
  'ip address/mask':                null,
  'appliance model':                null,
  'comments':                       null,
  'vip subnet':                     null,
  'self ips':                       null,
  'fxos ip address':                null,
  'fxos ip':                        { 'Routers (Security)': 'FXOS IP Address' },
  'primary asa ip address':         { 'Routers (Security)': 'Primary ASA IP Address' },
}

function fuzzyMapHeader(rawHeader, sheet, fields) {
  const h = rawHeader.toLowerCase().trim().replace(/\s+/g, ' ')

  // 1. Try exact key match (case-insensitive)
  for (const f of fields) {
    if (f.key.toLowerCase() === h) return f.key
  }

  // 2. Try alias lookup
  if (h in GLOBAL_ALIASES) {
    const alias = GLOBAL_ALIASES[h]
    if (alias === null) {
      // do exact key match above, then try label
    } else if (alias['*']) {
      // find field key in this sheet
      const target = alias['*']
      const f = fields.find(f => f.key === target)
      return f ? f.key : null
    } else if (alias[sheet]) {
      return alias[sheet]
    }
  }

  // 3. Try label match (case-insensitive)
  for (const f of fields) {
    if (f.label.toLowerCase() === h) return f.key
  }

  // 4. Fuzzy: check if pasted header contains known keywords
  for (const f of fields) {
    const fk = f.key.toLowerCase()
    const fl = f.label.toLowerCase()
    if (h === fk || h === fl) return f.key
    // Serial
    if ((h.includes('serial') || h === 'sn') && fk.includes('serial')) return f.key
    // Model name vs model id
    if (h === 'model name' && fk === 'model name') return f.key
    if (h === 'model id' && fk === 'model id') return f.key
    if (h === 'model' && fk === 'model name') return f.key
    // IP catch-all
    if (h.includes('primary ip') && fk.includes('primary ip')) return f.key
    // End dates
    if (h.includes('end of sale') && fk.includes('end of sale')) return f.key
    if (h.includes('end of support') && fk.includes('end of support')) return f.key
    // OEM/vendor/manufacturer
    if ((h === 'vendor' || h === 'oem' || h === 'manufacturer') && (fk === 'oem' || fk === 'manufacturer')) return f.key
    // CI sub
    if (h.includes('ci sub') && fk.includes('ci sub')) return f.key
  }

  return null // unmapped
}

// ── Data-driven column mapper (for headerless pastes like ITSM/ServiceNow) ──
// Looks at the actual VALUES in a column and infers the schema field.
const KNOWN_OEMS        = new Set(['cisco','aruba','f5 networks','f5','silver peak','palo alto','juniper','hpe','fortinet','huawei','apc','extreme','meraki'])
const KNOWN_REGIONS     = new Set(['kna','keu','kap','kla','menat'])
const KNOWN_LOC_TYPES   = new Set(['plant','corporate office','data center','data centre','warehouse','rso','distribution center','branch office','office','lab'])
const KNOWN_CI_SUBTYPES = new Set(['stacked','layer 2','layer 3','stackable','chassis-based','poe','indoor','outdoor','802.11ac','802.11ax','802.11n'])
const KNOWN_CI_TYPES    = new Set(['switch','router','access point','wlc','firewall','vpn','sdwan','ap'])
const ACTION_SKIP_WORDS = new Set(['add','remove','modify','change','update','delete','retire'])

function autoMapByData(colIdx, dataRows, fields) {
  const vals = dataRows.map(r => (r[colIdx] || '').trim()).filter(Boolean)
  if (vals.length === 0) return null

  // majority: true if >= threshold fraction of vals pass fn (default 55%)
  const majority = (fn, threshold = 0.55) => vals.filter(fn).length / vals.length >= threshold
  // superMajority: nearly-all check (80%) for more ambiguous patterns
  const superMaj  = (fn) => majority(fn, 0.8)

  // ── Skip columns ──────────────────────────────────────────────────────────
  // Action words (add/remove/modify)
  if (vals.every(v => ACTION_SKIP_WORDS.has(v.toLowerCase()))) return '__skip__'
  // Path-like strings (network.global.l2, KNA.US.WAN)
  if (vals.every(v => /^[\w.]+\.\w+$/.test(v) && v.includes('.'))) return '__skip__'
  // Category noise ("IT Hardware")
  if (vals.every(v => v.toLowerCase() === 'it hardware')) return '__skip__'
  // MAC addresses
  if (vals.every(v => /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(v))) return '__skip__'

  // ── Exact enum matches — use .every() so we don't misfire ─────────────────
  // Region (KNA, KEU, KAP, KLA, MENAT)
  if (vals.every(v => KNOWN_REGIONS.has(v.toLowerCase()))) {
    return fields.find(f => f.key === 'Region')?.key || null
  }
  // Region embedded in network path — skip it
  if (vals.every(v => KNOWN_REGIONS.has(v.split('.')[0].toLowerCase()))) return '__skip__'

  // Location Type
  if (vals.every(v => KNOWN_LOC_TYPES.has(v.toLowerCase()))) {
    return fields.find(f => f.key === 'Location Type' || f.key === 'Site Type')?.key || null
  }

  // OEM / Manufacturer
  if (vals.every(v => KNOWN_OEMS.has(v.toLowerCase()))) {
    return fields.find(f => f.key === 'OEM' || f.key === 'Manufacturer')?.key || null
  }

  // CI Sub type (Stacked, Layer 2, etc.)
  if (vals.every(v => KNOWN_CI_SUBTYPES.has(v.toLowerCase()))) {
    return fields.find(f => f.key.toLowerCase().includes('sub'))?.key || null
  }

  // CI Type (switch, router, etc.)
  if (vals.every(v => KNOWN_CI_TYPES.has(v.toLowerCase()))) {
    return fields.find(f => f.key === 'CI Type')?.key || null
  }

  // ── Pattern matches — use majority so mixed rows (remove vs add) still map ─
  // IP address: pure dotted-quad  e.g. 10.99.232.30
  if (majority(v => /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(\/\d+)?$/.test(v))) {
    return fields.find(f => f.key.toLowerCase().includes('ip'))?.key || null
  }

  // Hostname: hyphenated alphanumeric, starts with letter, no dots/spaces
  if (superMaj(v =>
    v.includes('-') && !v.includes(' ') && !v.includes('.') &&
    /^[a-z][a-z0-9-]*[a-z0-9]$/i.test(v) && v.length >= 5
  )) {
    return fields.find(f =>
      f.key === 'CIName (DeviceName/Hostname)' || f.key === 'Hostname' ||
      f.key === 'Host Name' || f.key === 'Host'
    )?.key || null
  }

  // Location: long address with commas and digits
  if (superMaj(v => v.length > 15 && v.includes(',') && /\d/.test(v))) {
    return fields.find(f => f.key === 'Location' || f.key === 'Site Name')?.key || null
  }

  // Serial number: 8-15 uppercase-alphanumeric chars, no hyphens
  if (superMaj(v => /^[A-Z]{2,3}\d[A-Z0-9]{5,12}$/.test(v))) {
    return fields.find(f => f.key.toLowerCase().includes('serial'))?.key || null
  }

  // Model name: starts with 1-4 uppercase letters, then digits/hyphens, no spaces
  if (superMaj(v => /^[A-Z]{1,4}[\dX-]/.test(v) && v.length >= 5 && !v.includes(' '))) {
    return fields.find(f =>
      f.key === 'Model name' || f.key === 'Model Name' || f.key === 'Appliance Model'
    )?.key || null
  }

  return null
}

function detectDelimiter(text) {
  // Normalise line endings first, then sample first 10 lines
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').slice(0, 10).filter(l => l.trim())
  const tabs   = lines.reduce((n, l) => n + (l.match(/\t/g)  || []).length, 0)
  const commas = lines.reduce((n, l) => n + (l.match(/,/g)   || []).length, 0)
  const semis  = lines.reduce((n, l) => n + (l.match(/;/g)   || []).length, 0)
  const pipes  = lines.reduce((n, l) => n + (l.match(/\|/g)  || []).length, 0)
  const max = Math.max(tabs, commas, semis, pipes)
  if (max === 0) return '\t'
  if (tabs === max) return '\t'
  if (commas === max) return ','
  if (semis === max) return ';'
  return '|'
}

function parseRawText(text, delim) {
  // Normalise all line endings
  const normalised = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

  if (delim !== '\t') {
    // For non-tab delimiters, simple newline split is fine
    return normalised
      .split('\n')
      .map(line => line.split(delim).map(c => c.trim().replace(/^"(.*)"$/, '$1')))
      .filter(cols => cols.some(c => c !== ''))
  }

  // ── Tab-separated (Excel / ITSM / ServiceNow copy-paste) ───────────────────
  //
  // Three scenarios handled:
  //
  // A) Excel embedded newlines — one cell contains Alt+Enter, so a single
  //    logical row is split into two raw lines.  The continuation line has
  //    very few tabs (e.g. "(DeviceName/Hostname)\tIP Address\t...").
  //
  // B) ServiceNow / ITSM action-keyword format — every device record starts
  //    with "add" / "remove" / "modify" on the first tab-cell.  Subsequent
  //    raw lines (continuation details) belong to that record until the next
  //    action-keyword line appears.  Empty lines separate records.
  //
  // C) Generic 2-line-per-record format — no action keywords, but each
  //    record spans exactly two raw lines (e.g. the continuation line has
  //    noticeably fewer tabs than the record-start line).

  const rawLines = normalised.split('\n')
  const nonEmpty = rawLines.filter(l => l.trim())

  if (nonEmpty.length === 0) return []

  const tabCounts = rawLines.map(l => (l.match(/\t/g) || []).length)
  const maxTabs   = Math.max(...tabCounts, 0)

  // ── No tabs at all: try multi-space splitting ──────────────────────────────
  if (maxTabs === 0) {
    return nonEmpty
      .map(l => l.trim().split(/\s{2,}/).map(c => c.trim()))
      .filter(cols => cols.some(c => c !== ''))
  }

  // ── Detect ServiceNow / ITSM action-keyword format ────────────────────────
  // If ANY line's first tab-cell is an action word, use action-boundary parsing.
  const ACTION_WORDS = new Set(['add', 'remove', 'modify', 'change', 'update', 'delete', 'retire'])
  const hasActionRows = nonEmpty.some(l => {
    const firstCell = l.split('\t')[0].toLowerCase().trim()
    return ACTION_WORDS.has(firstCell)
  })

  if (hasActionRows) {
    // Group: a new record begins each time a line starts with an action word.
    // All lines until the next action word (or empty separator) are merged
    // into the same record with a tab joiner so column indices stay consistent.
    const rows = []
    let pending = null   // string buffer for current record

    const emitAction = () => {
      if (pending === null) return
      const cells = pending.split('\t').map(c => c.trim().replace(/^"(.*)"$/, '$1'))
      if (cells.some(c => c !== '')) rows.push(cells)
      pending = null
    }

    for (const line of rawLines) {
      if (!line.trim()) {
        // Blank line → boundary between records
        emitAction()
        continue
      }
      const firstCell = line.split('\t')[0].toLowerCase().trim()
      if (ACTION_WORDS.has(firstCell)) {
        // New record starts here
        emitAction()
        pending = line
      } else if (pending !== null) {
        // Continuation line: append with tab so column indices extend naturally
        pending += '\t' + line
      }
      // Lines before the first action word (metadata/headers) are ignored
    }
    emitAction()
    return rows
  }

  // ── Generic tab-separated: threshold-based row reconstruction ─────────────
  // Works for Excel embedded-newline headers where the broken part has very
  // few tabs.  We accumulate raw lines until the combined tab count reaches
  // 60 % of the maximum seen in any single line.
  const threshold = Math.max(1, Math.round(maxTabs * 0.6))

  const rows = []
  let pending = ''
  let pendingTabs = 0

  const emitPending = () => {
    if (!pending.trim()) return
    const cells = pending.split('\t').map(c => c.trim().replace(/^"(.*)"$/, '$1'))
    if (cells.some(c => c !== '')) rows.push(cells)
    pending = ''
    pendingTabs = 0
  }

  for (const line of rawLines) {
    const lineTabs = (line.match(/\t/g) || []).length
    if (!line.trim()) continue

    if (lineTabs === 0) {
      // Zero-tab line: flush pending, discard the bare word (metadata noise)
      emitPending()
      continue
    }
    if (pending === '') {
      pending = line
      pendingTabs = lineTabs
    } else if (pendingTabs >= threshold) {
      // Buffer already full → new record
      emitPending()
      pending = line
      pendingTabs = lineTabs
    } else {
      // Continuation
      pending += ' ' + line
      pendingTabs += lineTabs
    }
  }
  emitPending()

  return rows
}

function looksLikeHeaderRow(cols, fields) {
  // Treat as a header row if ANY column value exactly matches a known field key/label,
  // OR if >20% of columns match. This catches partial headers too.
  const known = new Set([
    ...fields.map(f => f.key.toLowerCase()),
    ...fields.map(f => f.label.toLowerCase()),
    // common inventory column names not covered by current sheet's fields
    'region', 'location', 'location type', 'hostname', 'host name',
    'ciname (devicename/hostname)', 'primary ip address', 'ip address',
    'serial number', 'model name', 'model id', 'oem', 'vendor',
    'end of sale', 'end of support', 'ci type', 'device type', 'type', 'ci sub type', 's.no', 's.no.',
  ])
  const matched = cols.filter(c => known.has(c.toLowerCase().trim()))
  // At least 2 matched columns, or >20% of total
  return matched.length >= 2 || matched.length >= Math.max(1, Math.floor(cols.length * 0.2))
}

// ── Combobox ──────────────────────────────────────────────────────────────────
function Combobox({ options, value, onChange, placeholder }) {
  const OTHER = '__other__'
  const isOther = value !== '' && !options.includes(value)
  const [showText, setShowText] = useState(isOther)
  const handleSelect = (e) => {
    const v = e.target.value
    if (v === OTHER) { setShowText(true); onChange('') }
    else { setShowText(false); onChange(v) }
  }
  return (
    <div className="space-y-1">
      <div className="relative">
        <select className="input pr-8 appearance-none" value={showText ? OTHER : (value || '')} onChange={handleSelect}>
          <option value="">{placeholder || 'Select…'}</option>
          {options.map((o) => <option key={o} value={o}>{o}</option>)}
          <option value={OTHER}>✏️ Other (type manually)…</option>
        </select>
        <ChevronDown size={13} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
      </div>
      {showText && (
        <input className="input text-xs" placeholder="Type value manually…" value={value}
          onChange={(e) => onChange(e.target.value)} autoFocus />
      )}
    </div>
  )
}

// ── Single-device form ────────────────────────────────────────────────────────
function SingleDeviceForm({ rfcQueue, onDeviceAdded, prefill }) {
  const [sheet, setSheet]           = useState('Switches')
  const [changeType, setChangeType] = useState('Add')
  const [targetRfcId, setTargetRfcId] = useState('')
  const [values, setValues]         = useState({})
  const [loading, setLoading]       = useState(false)
  const [error, setError]           = useState(null)
  const [success, setSuccess]       = useState(null)

  useEffect(() => {
    if (prefill) {
      if (prefill.sheet) setSheet(prefill.sheet)
      if (prefill.changeType) setChangeType(prefill.changeType)
      if (prefill.device) setValues(prefill.device)
    }
  }, [prefill])

  useEffect(() => {
    if (rfcQueue.length > 0 && !targetRfcId) setTargetRfcId(rfcQueue[0].id)
  }, [rfcQueue])

  const fields = SHEET_FIELDS[sheet] || []
  const setVal = (key, val) => setValues((prev) => ({ ...prev, [key]: val }))
  const requiredFields  = fields.filter((f) => f.required)
  // We no longer block on all required fields, just Hostname or IP.
  const missingRequired = requiredFields.filter((f) => !values[f.key]?.trim())

  const handleSubmit = async () => {
    const hasHostname = !!values['CIName (DeviceName/Hostname)'] || !!values['Hostname'] || !!values['Host Name'] || !!values['CIName']
    const hasIp = !!values['Primary IP Address'] || !!values['IP Address'] || !!values['Primary ASA IP Address'] || !!values['IP Address/Mask'] || !!values['FXOS IP Address']
    
    if (!hasHostname && !hasIp) { 
      setError('Please provide at least a Hostname or an IP Address.')
      return 
    }
    if (!targetRfcId) { setError('Select an RFC to assign this device to'); return }
    setError(null); setLoading(true)
    try {
      const device = {}
      fields.forEach((f) => { if (values[f.key] !== undefined) device[f.key] = values[f.key] })
      const res = await addDeviceToRFC({ rfc_id: targetRfcId, device, sheet_name: sheet, change_type: changeType })
      setSuccess(`✅ ${values[fields.find(f => f.required)?.key] || 'Device'} added to RFC`)
      setValues({})
      onDeviceAdded?.(targetRfcId, res.data)
      setTimeout(() => setSuccess(null), 3500)
    } catch (e) {
      setError(e.response?.data?.detail || e.message)
    } finally { setLoading(false) }
  }

  return (
    <div className="space-y-5">
      {/* Top controls */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className="label">Device Sheet *</label>
          <select className="input" value={sheet} onChange={(e) => { setSheet(e.target.value); setValues({}) }}>
            {TARGET_SHEETS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Change Type *</label>
          <select className="input" value={changeType} onChange={(e) => setChangeType(e.target.value)}>
            {CHANGE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Assign to RFC *</label>
          {rfcQueue.length === 0 ? (
            <div className="input text-xs text-amber-600 bg-amber-50">Create an RFC first ↓</div>
          ) : (
            <select className="input" value={targetRfcId} onChange={(e) => setTargetRfcId(e.target.value)}>
              {rfcQueue.map((r) => <option key={r.id} value={r.id}>{r.rfc_number} — {r.title}</option>)}
            </select>
          )}
        </div>
      </div>

      {/* Dynamic fields */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-3">
        {fields.map((f) => (
          <div key={f.key}>
            <label className="label">{f.label}</label>
            {f.type === 'combobox' ? (
              <Combobox options={f.options} value={values[f.key] || ''} onChange={(v) => setVal(f.key, v)} placeholder={`Select ${f.label}…`} />
            ) : f.type === 'date' ? (
              <input className="input" type="date" value={values[f.key] || ''} onChange={(e) => setVal(f.key, e.target.value)} />
            ) : (
              <input className="input" type="text" placeholder={f.placeholder || f.label}
                value={values[f.key] || ''} onChange={(e) => setVal(f.key, e.target.value)} />
            )}
          </div>
        ))}
      </div>

      {error   && <div className="text-red-600 text-xs bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>}
      {success && <div className="text-green-700 text-xs bg-green-50 border border-green-200 rounded-lg px-3 py-2">{success}</div>}

      <div className="flex gap-3 pt-1">
        <button onClick={() => { setValues({}); setError(null); setSuccess(null) }} className="btn-secondary">Clear Form</button>
        <button onClick={handleSubmit} disabled={loading || rfcQueue.length === 0}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-white transition-colors disabled:opacity-50
            ${changeType === 'Remove' ? 'bg-red-600 hover:bg-red-700' : changeType === 'Modify' ? 'bg-amber-500 hover:bg-amber-600' : 'bg-[#1F4E79] hover:bg-[#163d61]'}`}>
          <PlusCircle size={15} />
          {loading ? 'Saving…' : `${changeType} Device to RFC`}
        </button>
      </div>
    </div>
  )
}

// ── Bulk paste import ─────────────────────────────────────────────────────────
function PromptDeviceBox({ uploadId, onFillForm }) {
  const [prompt, setPrompt] = useState('')
  const [sheetOverride, setSheetOverride] = useState('')
  const [changeOverride, setChangeOverride] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)



  const detected = prompt.trim() ? parsePromptDetails(prompt) : null
  const selectedSheet = sheetOverride || detected?.sheet || 'Switches'
  const selectedChange = changeOverride || detected?.action || 'Add'

  const findExistingDevice = async () => {
    if (!uploadId) return null
    const candidate =
      detected?.device['Primary IP Address'] ||
      detected?.device['IP Address'] ||
      detected?.device['Primary ASA IP Address'] ||
      detected?.device['IP Address/Mask'] ||
      detected?.device['CIName (DeviceName/Hostname)'] ||
      detected?.device['Hostname'] ||
      detected?.device['Host Name']
    if (!candidate) return null
    const res = await searchInventory(uploadId, { q: String(candidate).replace(/\/\d+$/, '') })
    return res.data?.results?.[0] || null
  }

  const handlePromptSubmit = async () => {
    if (!prompt.trim()) { setMessage({ type: 'error', text: 'Enter a prompt first.' }); return }
    setBusy(true)
    setMessage(null)

    try {
      let device = detected?.device || {}
      let sheetName = selectedSheet

      if (selectedChange === 'Remove' || selectedChange === 'Modify') {
        const existing = await findExistingDevice()
        if (existing) {
          sheetName = existing._sheet || selectedSheet
          device = Object.fromEntries(Object.entries(existing).filter(([key]) => !key.startsWith('_')))
        } else if (selectedChange === 'Remove') {
          setMessage({ type: 'error', text: 'Could not find that device in inventory to remove.' })
          setBusy(false)
          return
        }
      }

      if (Object.keys(device).length === 0) {
        setMessage({ type: 'error', text: 'I could not find a hostname, IP, serial, model, or other device detail in that prompt.' })
        return
      }

      onFillForm({ sheet: sheetName, changeType: selectedChange, device })
      setPrompt('')
      setSheetOverride('')
      setChangeOverride('')
    } catch (e) {
      setMessage({ type: 'error', text: e.response?.data?.detail || e.message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
      <div>
        <h3 className="font-semibold text-gray-700 text-sm">Prompt Add / Remove Device</h3>
        <p className="text-xs text-gray-500 mt-0.5">
          Type a command like "add switch hostname us-chi-sw01 ip 10.1.1.10 model C9300 serial FOC123" or "remove 10.1.1.10".
        </p>
      </div>
      <textarea
        className="w-full h-20 font-mono text-xs border border-gray-300 rounded-lg p-3 focus:outline-none focus:ring-2 focus:ring-blue-400 resize-y bg-white"
        placeholder="add router hostname us-mia-rtr01 ip 10.20.30.1 model ASR1001 serial FOC12345 region KNA location Miami"
        value={prompt}
        onChange={(e) => { setPrompt(e.target.value); setMessage(null) }}
      />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className="label">Action</label>
          <select className="input text-xs" value={selectedChange} onChange={(e) => setChangeOverride(e.target.value)}>
            {CHANGE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Device Category</label>
          <select className="input text-xs" value={selectedSheet} onChange={(e) => setSheetOverride(e.target.value)}>
            {TARGET_SHEETS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
      </div>
      {detected && (
        <div className="text-xs bg-white border border-gray-200 rounded-lg px-3 py-2">
          <span className="font-semibold text-gray-700">Detected:</span>{' '}
          {Object.entries(detected.device).length
            ? Object.entries(detected.device).map(([key, value]) => `${key}: ${value}`).join(' · ')
            : 'No device fields yet'}
        </div>
      )}
      {message && (
        <div className={`text-xs rounded-lg px-3 py-2 border ${message.type === 'success' ? 'bg-green-50 border-green-200 text-green-700' : 'bg-red-50 border-red-200 text-red-700'}`}>
          {message.text}
        </div>
      )}
      <button
        onClick={handlePromptSubmit}
        disabled={busy || !prompt.trim()}
        className="btn-primary text-sm"
      >
        {busy ? <Loader2 size={14} className="animate-spin" /> : <PlusCircle size={14} />}
        {busy ? 'Parsing...' : `Review & Fill Form`}
      </button>
    </div>
  )
}

function BulkPasteForm({ rfcQueue, onDevicesAdded }) {
  const [sheet, setSheet]           = useState('Switches')
  const [changeType, setChangeType] = useState('Add')
  const [targetRfcId, setTargetRfcId] = useState('')
  const [rawText, setRawText]       = useState('')
  const [parsed, setParsed]         = useState(null)
  // parsed = { pastedHeaders, dataRows, colMapping }
  // colMapping = array of { pastedLabel, schemaKey | null }
  const [skipped, setSkipped]       = useState(new Set())
  const [adding, setAdding]         = useState(false)
  const [progress, setProgress]     = useState(null)  // { done, total, errors }
  const [parseError, setParseError] = useState(null)
  const [fillValues, setFillValues] = useState({})    // manual fill for missing fields
  const [rowFillValues, setRowFillValues] = useState({}) // row-specific fill values
  const [rowSheets, setRowSheets] = useState({})
  const [expandedRows, setExpandedRows] = useState(new Set())

  useEffect(() => {
    if (rfcQueue.length > 0 && !targetRfcId) setTargetRfcId(rfcQueue[0].id)
  }, [rfcQueue])

  // Reset fill values when sheet changes
  useEffect(() => {
    setFillValues({})
    setRowFillValues({})
    setRowSheets({})
    setExpandedRows(new Set())
  }, [sheet])

  const fields = SHEET_FIELDS[sheet] || []
  const fieldKeys = fields.map(f => f.key)

  // "Skip number / S.No" columns that come from the Excel source
  const isIgnoredColumn = (header) => {
    const h = header.toLowerCase().trim()
    return h === 's.no' || h === 's.no.' || h === 'sno' || h === '#' || h === 'no' || h === 'no.' || h === 'sr no' || h === 'sr. no'
  }

  const handleParse = () => {
    setParseError(null)
    setParsed(null)
    setProgress(null)
    const text = rawText.trim()
    if (!text) { setParseError('Paste some data first.'); return }

    const delim = detectDelimiter(text)
    const allRows = parseRawText(text, delim)
    if (allRows.length === 0) { setParseError('Could not parse any rows.'); return }

    let pastedHeaders, dataRows
    if (looksLikeHeaderRow(allRows[0], fields)) {
      pastedHeaders = allRows[0]
      dataRows = allRows.slice(1)
    } else {
      // No headers detected — auto-name as Column 1, 2, ...
      pastedHeaders = allRows[0].map((_, i) => `Column ${i + 1}`)
      dataRows = allRows
    }

    if (dataRows.length === 0) { setParseError('Only a header row was found — no data rows.'); return }

    // Build column mapping — header-based first, then data-driven fallback
    const colMapping = pastedHeaders.map((h, colIdx) => {
      if (isIgnoredColumn(h)) return { pastedLabel: h, schemaKey: '__skip__' }
      const headerKey = fuzzyMapHeader(h, sheet, fields)
      if (headerKey !== null) return { pastedLabel: h, schemaKey: headerKey }
      // No header match (e.g. "Column 3" from headerless paste) — infer from values
      const dataKey = autoMapByData(colIdx, dataRows, fields)
      return { pastedLabel: h, schemaKey: dataKey }
    })

    const inferredRowSheets = {}
    dataRows.forEach((row, rowIdx) => {
      const rowText = row.join(' ')
      inferredRowSheets[rowIdx] = inferSheetFromText(rowText, sheet)
    })

    setParsed({ pastedHeaders, dataRows, colMapping })
    setSkipped(new Set())
    setRowFillValues({})
    setRowSheets(inferredRowSheets)
    setExpandedRows(new Set(dataRows.length <= 5 ? dataRows.map((_, i) => i) : []))
  }

  const updateMapping = (colIdx, newSchemaKey) => {
    setParsed((prev) => {
      const m = [...prev.colMapping]
      m[colIdx] = { ...m[colIdx], schemaKey: newSchemaKey || null }
      return { ...prev, colMapping: m }
    })
  }

  const toggleSkip = (rowIdx) => {
    setSkipped((prev) => {
      const s = new Set(prev)
      s.has(rowIdx) ? s.delete(rowIdx) : s.add(rowIdx)
      return s
    })
  }

  const toggleAllSkip = () => {
    if (!parsed) return
    const allIdx = parsed.dataRows.map((_, i) => i)
    if (skipped.size === allIdx.length) setSkipped(new Set())
    else setSkipped(new Set(allIdx))
  }

  const toggleExpandRow = (rowIdx) => {
    setExpandedRows((prev) => {
      const next = new Set(prev)
      next.has(rowIdx) ? next.delete(rowIdx) : next.add(rowIdx)
      return next
    })
  }

  const updateRowFill = (rowIdx, key, value) => {
    setRowFillValues((prev) => ({
      ...prev,
      [rowIdx]: {
        ...(prev[rowIdx] || {}),
        [key]: value,
      },
    }))
  }

  const updateRowSheet = (rowIdx, newSheet) => {
    setRowSheets((prev) => ({ ...prev, [rowIdx]: newSheet }))
    setRowFillValues((prev) => ({ ...prev, [rowIdx]: {} }))
  }

  // Build a device object from a parsed row using current colMapping + manual fill values
  const buildDevice = (row, rowSheet = sheet) => {
    // Start with manual fill values as the base (lowest priority)
    const device = {}
    Object.entries(fillValues).forEach(([key, val]) => {
      const targetKey = sheetKeyForMappedField(key, rowSheet)
      if (targetKey && val && val.trim()) device[targetKey] = val.trim()
    })
    // Column-mapped data overrides fill values (column data wins)
    parsed.colMapping.forEach((mapping, colIdx) => {
      const { schemaKey } = mapping
      if (!schemaKey || schemaKey === '__skip__') return
      const val = (row[colIdx] || '').trim()
      const targetKey = sheetKeyForMappedField(schemaKey, rowSheet)
      if (targetKey && val) device[targetKey] = val
    })
    return device
  }

  const buildDeviceForRow = (row, rowIdx) => {
    const rowSheet = rowSheets[rowIdx] || sheet
    const device = buildDevice(row, rowSheet)
    Object.entries(rowFillValues[rowIdx] || {}).forEach(([key, val]) => {
      if (val && val.trim()) device[key] = val.trim()
    })
    return device
  }

  const getRowMissingFields = (row, rowIdx) => {
    const rowSheet = rowSheets[rowIdx] || sheet
    const device = buildDeviceForRow(row, rowIdx)
    // Only show "missing" for strictly required fields (Region, Hostname, IP), 
    // to avoid nagging the user about End of Sale, Model ID, etc.
    return fieldsForSheet(rowSheet).filter((f) => f.required && !String(device[f.key] || '').trim())
  }

  const getDeviceLabel = (device, rowIdx) => {
    const possibleKeys = [
      'CIName (DeviceName/Hostname)', 'Hostname', 'Host Name',
      'Primary IP Address', 'IP Address', 'Primary ASA IP Address', 'IP Address/Mask',
      'Serial number', 'Serial Number',
    ]
    return possibleKeys.map((key) => device[key]).find(Boolean) || `Row ${rowIdx + 1}`
  }

  const activeRowEntries = parsed ? parsed.dataRows.map((row, i) => ({ row, rowIdx: i })).filter(({ rowIdx }) => !skipped.has(rowIdx)) : []
  const activeRows = activeRowEntries.map(({ row }) => row)
  const mappedCount = parsed ? parsed.colMapping.filter(m => m.schemaKey && m.schemaKey !== '__skip__').length : 0
  const unmappedCols = parsed ? parsed.colMapping.filter(m => !m.schemaKey).map(m => m.pastedLabel) : []

  // Fields from the schema that have NO column mapped to them yet (and are not filled manually)
  const mappedFieldKeys = parsed
    ? new Set(parsed.colMapping.map(m => m.schemaKey).filter(k => k && k !== '__skip__'))
    : new Set()
  const missingFields = fields.filter(f => !mappedFieldKeys.has(f.key))

  const renderValueInput = (rowIdx, field, value, onChange) => {
    const cls = 'input text-xs bg-white'
    if (field.options) {
      return (
        <select className={cls} value={value || ''} onChange={(e) => onChange(e.target.value)}>
          <option value="">— blank —</option>
          {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      )
    }
    return (
      <input
        className={cls}
        type={field.type === 'date' ? 'date' : 'text'}
        placeholder={`Enter ${field.label}...`}
        value={value || ''}
        onChange={(e) => onChange(e.target.value)}
      />
    )
  }

  const handleAddAll = async () => {
    if (!targetRfcId) { setParseError('Select an RFC first.'); return }
    if (activeRows.length === 0) { setParseError('No rows selected to add.'); return }
    
    // Check if any row lacks BOTH Hostname and IP Address.
    const invalidRows = activeRowEntries.map(({ row, rowIdx }) => {
      const device = buildDeviceForRow(row, rowIdx);
      const hasHostname = !!device['CIName (DeviceName/Hostname)'] || !!device['Hostname'] || !!device['Host Name'] || !!device['CIName'];
      const hasIp = !!device['Primary IP Address'] || !!device['IP Address'] || !!device['Primary ASA IP Address'] || !!device['IP Address/Mask'] || !!device['FXOS IP Address'];
      return { rowIdx, device, valid: hasHostname || hasIp };
    }).filter(item => !item.valid);

    if (invalidRows.length > 0) {
      setExpandedRows((prev) => new Set([...prev, ...invalidRows.slice(0, 5).map((item) => item.rowIdx)]))
      setParseError(`Found ${invalidRows.length} device(s) missing both Hostname and IP Address. Please provide at least one identifier for every device.`)
      return
    }
    setAdding(true)
    setProgress({ done: 0, total: activeRows.length, errors: [] })

    let done = 0
    const errors = []
    for (const { row, rowIdx } of activeRowEntries) {
      const device = buildDeviceForRow(row, rowIdx)
      const rowSheet = rowSheets[rowIdx] || sheet
      try {
        const res = await addDeviceToRFC({ rfc_id: targetRfcId, device, sheet_name: rowSheet, change_type: changeType })
        done++
        setProgress({ done, total: activeRows.length, errors })
        // Update parent RFC state for each successful add (same as single-device form)
        onDevicesAdded?.(targetRfcId, res.data)
      } catch (e) {
        const msg = e.response?.data?.detail || e.message || 'Unknown error'
        errors.push({ row: JSON.stringify(device).slice(0, 60), msg })
        done++
        setProgress({ done, total: activeRows.length, errors: [...errors] })
      }
    }

    setAdding(false)
  }

  const handleReset = () => {
    setRawText(''); setParsed(null); setProgress(null); setParseError(null); setSkipped(new Set()); setFillValues({}); setRowFillValues({}); setRowSheets({}); setExpandedRows(new Set())
  }

  return (
    <div className="space-y-5">
      {/* Controls row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className="label">Target Sheet *</label>
          <select className="input" value={sheet} onChange={(e) => { setSheet(e.target.value); setParsed(null); setProgress(null) }}>
            {TARGET_SHEETS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Change Type *</label>
          <select className="input" value={changeType} onChange={(e) => setChangeType(e.target.value)}>
            {CHANGE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Assign to RFC *</label>
          {rfcQueue.length === 0 ? (
            <div className="input text-xs text-amber-600 bg-amber-50">Create an RFC first</div>
          ) : (
            <select className="input" value={targetRfcId} onChange={(e) => setTargetRfcId(e.target.value)}>
              {rfcQueue.map((r) => <option key={r.id} value={r.id}>{r.rfc_number} — {r.title}</option>)}
            </select>
          )}
        </div>
      </div>

      {/* Paste area */}
      <div>
        <label className="label flex items-center gap-2">
          📋 Paste device data below
          <span className="text-gray-400 font-normal text-xs">— copy rows from Excel, Google Sheets, or any table (with or without header row)</span>
        </label>
        <textarea
          className="w-full h-36 font-mono text-xs border border-gray-300 rounded-lg p-3 focus:outline-none focus:ring-2 focus:ring-blue-400 resize-y"
          placeholder={`Paste tab-separated or CSV rows here.\nExample (from Excel):\nRegion\tLocation\tHostname\tPrimary IP Address\tModel name\tSerial number\nKNA\tChicago, IL\tus-chi-sw01\t10.1.1.1\tC9300-48P\tFJC2512A0BC\nKNA\tSeattle, WA\tus-sea-sw01\t10.1.2.1\tC9300-48P\tFJC2512A0XY`}
          value={rawText}
          onChange={(e) => { setRawText(e.target.value); setParsed(null); setProgress(null) }}
        />
        <div className="flex gap-2 mt-2">
          <button onClick={handleParse} disabled={!rawText.trim()}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm rounded-lg font-medium disabled:opacity-40 transition-colors">
            <Table2 size={15} /> Parse Data →
          </button>
          {(parsed || rawText) && (
            <button onClick={handleReset} className="btn-secondary text-sm">Clear</button>
          )}
        </div>
      </div>

      {parseError && (
        <div className="text-red-600 text-xs bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex items-center gap-2">
          <XCircle size={14} /> {parseError}
        </div>
      )}

      {/* ── Column mapping ───────────────────────────────────────────────── */}
      {parsed && (
        <div className="space-y-4">
          <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-blue-800 text-sm flex items-center gap-2">
                <Table2 size={15} />
                Column Mapping — {parsed.pastedHeaders.length} columns detected
              </h3>
              <div className="text-xs text-blue-600">
                {mappedCount} mapped · {unmappedCols.length} unmapped
              </div>
            </div>

            {unmappedCols.length > 0 && (
              <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 mb-3 flex items-center gap-2">
                <AlertTriangle size={13} />
                Could not auto-map: <strong>{unmappedCols.join(', ')}</strong> — please assign manually below.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {parsed.colMapping.map((m, i) => {
                const preview = parsed.dataRows
                  .slice(0, 3)
                  .map(r => r[i] || '')
                  .filter(Boolean)
                  .join(', ')
                const isMapped = m.schemaKey && m.schemaKey !== '__skip__'
                const isSkipped = m.schemaKey === '__skip__'
                return (
                  <div key={i} className={`rounded-lg border p-2.5 text-xs ${isMapped ? 'border-green-300 bg-green-50' : isSkipped ? 'border-gray-200 bg-gray-50' : 'border-amber-300 bg-amber-50'}`}>
                    <div className="font-semibold text-gray-700 mb-1 truncate" title={m.pastedLabel}>
                      {isMapped ? '✅' : isSkipped ? '⏭️' : '⚠️'} "{m.pastedLabel}"
                    </div>
                    <div className="text-gray-400 truncate mb-1.5" title={preview}>{preview || '—'}</div>
                    <select
                      className="w-full text-xs border border-gray-300 rounded px-1.5 py-1 bg-white"
                      value={m.schemaKey || ''}
                      onChange={(e) => updateMapping(i, e.target.value)}
                    >
                      <option value="">— Skip this column —</option>
                      <option value="__skip__">⏭️ Skip (ignore)</option>
                      {fields.map(f => (
                        <option key={f.key} value={f.key}>{f.label} ({f.key})</option>
                      ))}
                    </select>
                  </div>
                )
              })}
            </div>
          </div>

          {/* ── Fill Missing Fields ──────────────────────────────────────── */}
          {missingFields.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
              <h3 className="font-semibold text-amber-800 text-sm flex items-center gap-2 mb-1">
                ✏️ Fill Missing Fields
                <span className="text-amber-600 font-normal text-xs">(applied to all {activeRows.length} devices)</span>
              </h3>
              <p className="text-xs text-amber-700 mb-3">
                These fields weren't found in your pasted data. Enter a value here to apply it to every device, or leave blank to skip.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {missingFields.map(f => (
                  <div key={f.key}>
                    <label className="block text-xs font-medium text-amber-800 mb-1">
                      {f.label}
                      {f.required && <span className="text-red-500 ml-0.5">*</span>}
                    </label>
                    {f.options ? (
                      <select
                        className="input text-xs"
                        value={fillValues[f.key] || ''}
                        onChange={e => setFillValues(prev => ({ ...prev, [f.key]: e.target.value }))}
                      >
                        <option value="">— leave blank —</option>
                        {f.options.map(o => <option key={o} value={o}>{o}</option>)}
                      </select>
                    ) : (
                      <input
                        className="input text-xs"
                        placeholder={`Enter ${f.label}…`}
                        value={fillValues[f.key] || ''}
                        onChange={e => setFillValues(prev => ({ ...prev, [f.key]: e.target.value }))}
                      />
                    )}
                  </div>
                ))}
              </div>
              {/* Show filled keys summary */}
              {Object.values(fillValues).some(v => v?.trim()) && (
                <div className="mt-3 text-xs text-amber-700 bg-amber-100 rounded-lg px-3 py-2 flex flex-wrap gap-x-3 gap-y-1">
                  {Object.entries(fillValues).filter(([,v]) => v?.trim()).map(([k, v]) => (
                    <span key={k}><strong>{k}:</strong> {v}</span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── Preview table ──────────────────────────────────────────────── */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="font-semibold text-gray-700 text-sm">
                Preview — {parsed.dataRows.length} rows
                {skipped.size > 0 && <span className="text-gray-400 font-normal ml-2">({skipped.size} skipped)</span>}
              </h3>
              <button onClick={toggleAllSkip} className="text-xs text-blue-600 hover:underline">
                {skipped.size === parsed.dataRows.length ? 'Select All' : 'Deselect All'}
              </button>
            </div>
            <div className="overflow-x-auto rounded-xl border border-gray-200">
              <table className="text-xs w-full">
                <thead>
                  <tr className="bg-[#1F4E79] text-white">
                    <th className="px-3 py-2 text-left w-8">
                      <input type="checkbox"
                        checked={skipped.size === 0}
                        onChange={toggleAllSkip}
                        className="rounded"
                      />
                    </th>
                    {parsed.colMapping
                      .filter(m => m.schemaKey && m.schemaKey !== '__skip__')
                      .map((m, i) => <th key={`col-${i}`} className="px-3 py-2 text-left whitespace-nowrap">{m.schemaKey}</th>)
                    }
                    {/* Extra columns for manually filled fields */}
                    {Object.entries(fillValues).filter(([,v]) => v?.trim()).map(([k]) => (
                      <th key={`fill-${k}`} className="px-3 py-2 text-left whitespace-nowrap bg-amber-700 text-amber-100">✏️ {k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {parsed.dataRows.map((row, ri) => {
                    const isSkip = skipped.has(ri)
                    return (
                      <tr key={ri}
                        onClick={() => toggleSkip(ri)}
                        className={`border-t border-gray-100 cursor-pointer transition-colors
                          ${isSkip ? 'bg-gray-50 opacity-40 line-through' : ri % 2 === 0 ? 'bg-white hover:bg-blue-50' : 'bg-gray-50 hover:bg-blue-50'}`}
                      >
                        <td className="px-3 py-1.5">
                          <input type="checkbox" checked={!isSkip} onChange={() => toggleSkip(ri)} onClick={e => e.stopPropagation()} className="rounded" />
                        </td>
                        {parsed.colMapping
                          .map((m, ci) => m.schemaKey && m.schemaKey !== '__skip__' ? (
                            <td key={`c${ci}`} className="px-3 py-1.5 max-w-[160px] truncate" title={row[ci]}>
                              {row[ci] || <span className="text-gray-300">—</span>}
                            </td>
                          ) : null)
                        }
                        {/* Show filled values in amber */}
                        {Object.entries(fillValues).filter(([,v]) => v?.trim()).map(([k, v]) => (
                          <td key={`fill-${k}`} className="px-3 py-1.5 max-w-[140px] truncate text-amber-700 italic bg-amber-50" title={v}>{v}</td>
                        ))}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* ── Per-device completion ─────────────────────────────────────── */}
          <div className="bg-white border border-gray-200 rounded-xl p-4">
            <div className="flex items-start justify-between gap-3 mb-3">
              <div>
                <h3 className="font-semibold text-gray-700 text-sm">Per-Device Inventory Details</h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Confirm the device category and correct any field. Pasted/global values stay visible, so nothing disappears after you fill it.
                </p>
              </div>
              <span className="badge-blue">{activeRows.length} active device{activeRows.length !== 1 ? 's' : ''}</span>
            </div>

            <div className="space-y-2 max-h-[55vh] overflow-y-auto pr-1">
              {parsed.dataRows.map((row, ri) => {
                const isSkip = skipped.has(ri)
                const rowSheet = rowSheets[ri] || sheet
                const rowFields = fieldsForSheet(rowSheet).filter((f) => f.key !== 'S.No')
                const device = buildDeviceForRow(row, ri)
                const rowMissing = getRowMissingFields(row, ri)
                const isOpen = expandedRows.has(ri)
                const deviceLabel = getDeviceLabel(device, ri)

                return (
                  <div key={`detail-${ri}`} className={`rounded-lg border ${isSkip ? 'border-gray-200 bg-gray-50 opacity-60' : rowMissing.length ? 'border-amber-200 bg-amber-50' : 'border-green-200 bg-green-50'}`}>
                    <button
                      type="button"
                      onClick={() => toggleExpandRow(ri)}
                      className="w-full px-3 py-2 flex items-center gap-2 text-left"
                    >
                      {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      <span className="font-medium text-gray-800 flex-1 truncate">{deviceLabel}</span>
                      <span className="badge-blue">{rowSheet}</span>
                      {isSkip ? (
                        <span className="badge-gray">Skipped</span>
                      ) : rowMissing.length === 0 ? (
                        <span className="badge-green">Complete</span>
                      ) : (
                        <span className="badge-yellow">{rowMissing.length} missing</span>
                      )}
                    </button>

                    {isOpen && (
                      <div className="px-3 pb-3 border-t border-white/70">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-3">
                          <div>
                            <label className="block text-xs font-medium text-gray-700 mb-1">Device Category / Inventory Sheet</label>
                            <select
                              className="input text-xs bg-white"
                              value={rowSheet}
                              onChange={(e) => updateRowSheet(ri, e.target.value)}
                            >
                              {TARGET_SHEETS.map((s) => <option key={s} value={s}>{s}</option>)}
                            </select>
                          </div>
                          {rowFields.map((f) => {
                            const value = device[f.key] || ''
                            const isMissing = !String(value).trim()
                            return (
                              <div key={`${ri}-${rowSheet}-${f.key}`}>
                                <label className={`block text-xs font-medium mb-1 ${isMissing ? 'text-amber-800' : 'text-gray-700'}`}>
                                  {f.label}
                                  {f.required && <span className="text-red-500 ml-0.5">*</span>}
                                </label>
                                {renderValueInput(ri, f, value, (nextValue) => updateRowFill(ri, f.key, nextValue))}
                              </div>
                            )
                          })}
                        </div>
                        {rowMissing.length > 0 ? (
                          <div className="text-xs text-amber-700 mt-3">
                            Still missing: {rowMissing.map((f) => f.label).join(', ')}
                          </div>
                        ) : (
                          <div className="text-xs text-green-700 mt-3">All inventory fields for this device are filled.</div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          {/* ── Progress / result ────────────────────────────────────────────── */}
          {progress && (
            <div className={`rounded-xl border p-4 ${progress.done === progress.total && progress.errors.length === 0 ? 'bg-green-50 border-green-300' : progress.errors.length > 0 ? 'bg-amber-50 border-amber-300' : 'bg-blue-50 border-blue-200'}`}>
              <div className="flex items-center gap-3 mb-2">
                {adding
                  ? <Loader2 size={16} className="animate-spin text-blue-600" />
                  : progress.errors.length === 0
                    ? <CheckCircle2 size={16} className="text-green-600" />
                    : <AlertTriangle size={16} className="text-amber-600" />
                }
                <span className="font-semibold text-sm">
                  {adding
                    ? `Adding… ${progress.done} / ${progress.total}`
                    : `Done — ${progress.done - progress.errors.length} added${progress.errors.length > 0 ? `, ${progress.errors.length} failed` : ' ✅'}`
                  }
                </span>
              </div>
              {/* Progress bar */}
              <div className="w-full bg-gray-200 rounded-full h-1.5 mb-2">
                <div
                  className="bg-blue-600 h-1.5 rounded-full transition-all duration-300"
                  style={{ width: `${(progress.done / progress.total) * 100}%` }}
                />
              </div>
              {progress.errors.length > 0 && (
                <ul className="text-xs text-red-700 space-y-0.5">
                  {progress.errors.map((e, i) => <li key={i}>❌ {e.row} — {e.msg}</li>)}
                </ul>
              )}
            </div>
          )}

          {/* ── Add button ───────────────────────────────────────────────────── */}
          {(!progress || adding) && (
            <div className="flex items-center gap-3">
              <button
                onClick={handleAddAll}
                disabled={adding || activeRows.length === 0 || !targetRfcId}
                className="flex items-center gap-2 px-5 py-2.5 bg-[#1F4E79] hover:bg-[#163d61] text-white text-sm rounded-lg font-medium disabled:opacity-50 transition-colors"
              >
                {adding
                  ? <><Loader2 size={15} className="animate-spin" /> Adding…</>
                  : <><PlusCircle size={15} /> Add {activeRows.length} Device{activeRows.length !== 1 ? 's' : ''} to RFC</>
                }
              </button>
              <span className="text-xs text-gray-500">
                {skipped.size > 0 && `(${skipped.size} row${skipped.size !== 1 ? 's' : ''} skipped)`}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Main export ───────────────────────────────────────────────────────────────
export default function ManualDeviceForm({ uploadId, rfcQueue, onDeviceAdded }) {
  const [mode, setMode] = useState('bulk')  // default to bulk — more useful
  const [prefill, setPrefill] = useState(null)

  const handleFillForm = (data) => {
    setPrefill(data)
    setMode('single')
  }

  return (
    <div className="card p-5 space-y-5 border-l-4 border-blue-400">
      {/* Header + tab switcher */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2">
          <PlusCircle size={18} className="text-blue-500" />
          <h2 className="font-semibold text-gray-700">Add / Modify Devices</h2>
        </div>
        <div className="flex rounded-lg border border-gray-200 overflow-hidden text-sm">
          <button
            onClick={() => setMode('bulk')}
            className={`px-4 py-1.5 flex items-center gap-1.5 font-medium transition-colors ${mode === 'bulk' ? 'bg-[#1F4E79] text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
          >
            <ClipboardList size={14} /> Bulk Paste
          </button>
          <button
            onClick={() => setMode('single')}
            className={`px-4 py-1.5 flex items-center gap-1.5 font-medium transition-colors border-l border-gray-200 ${mode === 'single' ? 'bg-[#1F4E79] text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
          >
            <PlusCircle size={14} /> Single Device
          </button>
        </div>
      </div>

      <PromptDeviceBox uploadId={uploadId} onFillForm={handleFillForm} />

      {mode === 'bulk'
        ? <BulkPasteForm rfcQueue={rfcQueue} onDevicesAdded={onDeviceAdded} />
        : <SingleDeviceForm rfcQueue={rfcQueue} onDeviceAdded={onDeviceAdded} prefill={prefill} />
      }
    </div>
  )
}
