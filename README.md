# Kellanova Network Asset Inventory Management Tool

Automates the monthly network asset inventory process — SSH-based device discovery, RFC change tracking, Excel generation, and validation. Runs **100% locally** on a Windows laptop. No internet, no cloud, no database required.

---

## Prerequisites

| Tool | Version | Download |
|------|---------|----------|
| Python | 3.11+ | https://python.org |
| Node.js | 20+ | https://nodejs.org |
| npm | 10+ | (bundled with Node) |

---

## Installation

### Step 1 — Clone / extract the project

```
cd C:\Users\YourName\Documents
# (place the kellanova-asset-tool folder here)
```

### Step 2 — Backend setup

Open **Command Prompt** or **PowerShell**:

```cmd
cd kellanova-asset-tool\backend

python -m venv venv
venv\Scripts\activate

pip install -r requirements.txt
```

### Step 3 — Frontend setup

Open a **second** terminal window:

```cmd
cd kellanova-asset-tool\frontend

npm install
```

---

## Running the Tool

### Terminal 1 — Start the backend API

```cmd
cd kellanova-asset-tool\backend
venv\Scripts\activate
python main.py
```

Backend runs at: `http://localhost:8000`  
Interactive API docs: `http://localhost:8000/docs`

### Terminal 2 — Start the frontend

```cmd
cd kellanova-asset-tool\frontend
npm run dev
```

Frontend runs at: `http://localhost:5173`

Open `http://localhost:5173` in your browser.

---

## Workflow

### 1. Upload Inventory
- Go to **Upload Inventory** tab
- Drag and drop the previous month's master Excel file
- The tool parses all 9 sheets and shows device counts
- Structural issues are flagged immediately

### 2. SSH Discovery
- Go to **SSH Discovery** tab
- Fill in **Location Context** (Region, Location, Location Type) — applied to all devices in this batch
- Enter SSH credentials (username / password / enable secret)
- Add devices via:
  - **Single mode**: enter IP + device type + target sheet
  - **Bulk Paste**: paste IPs (one per line) in textarea
  - **Upload CSV**: use the template from `/templates/bulk_device_import_template.csv`
- Click **Start Discovery**
- The tool SSHs into each device in parallel and collects:
  - Hostname, model, model ID, serial number, IOS version
  - CDP/LLDP neighbors (switches and APs only — others are filtered)
- Click **expand** on any device row to see CDP/LLDP neighbors
- Click **Add** next to a neighbor to queue it for SSH discovery too
- Click **Add to RFC** to attach a discovered device to an RFC

### 3. RFC Changes
- Go to **RFC Changes** tab
- Create an RFC (RFC number, date, title, engineer name, change type)
- Devices added from SSH Discovery appear under the RFC
- You can also manually add devices or delete entries

### 4. Preview & Generate
- Go to **Preview & Generate** tab
- Click **Load Preview** to see all pending changes as a diff (adds in green, removes in red, modifies in yellow)
- Review count changes per sheet and RFC traceability
- Select target month and year
- Click **Generate Inventory** → downloads the new Excel file
- Click **Export Change Report** → downloads the diff report Excel

### 5. Search
- Go to **Search** tab
- Search across all sheets by hostname, IP, serial, location, model
- Filter by Region, Sheet, OEM, Location Type
- Export results to CSV

### 6. EOL Dashboard
- Go to **EOL Dashboard** tab
- See all devices color-coded by EOS status:
  - 🔴 Expired
  - 🟠 EOS within 6 months
  - 🟡 EOS within 12 months
  - 🟢 OK (> 12 months)
  - ⚪ Not Announced
- View breakdowns by Region or Device Type
- Export to Excel

### 7. RFC Audit Trail
- Go to **RFC Audit** tab
- Search historical RFC records by RFC number, hostname, or date range
- All changes from previous Generate sessions are logged here

---

## Output Files

| File | Description |
|------|-------------|
| `Kellanova_Network_Master_Asset_{Month}_{Year}.xlsx` | New monthly inventory |
| `Kellanova_Change_Report_{Month}_{Year}.xlsx` | Diff report with RFC traceability |
| `Kellanova_Inventory_Validation_{Month}_{Year}.xlsx` | Validation results |
| `Kellanova_EOL_Report_{Month}_{Year}.xlsx` | EOL/EOS analysis |
| `Kellanova_Discovery_Report_{Date}.xlsx` | SSH discovery session export |

---

## Supported Device Types

| Label | Netmiko type | Commands collected |
|-------|--------------|--------------------|
| Cisco IOS | `cisco_ios` | show version, show inventory, show cdp/lldp neighbors detail |
| Cisco IOS-XE / WLC 9800 | `cisco_xe` | same + show ap summary (WLC) |
| Cisco NX-OS | `cisco_nxos` | show version, show inventory, show cdp/lldp neighbors detail |
| Aruba AOS-CX | `aruba_aoscx` | show system, show version, show lldp neighbors detail |
| Aruba AOS Legacy | `aruba_os` | show version, show ap database |

---

## Kellanova Regions

`KNA` · `KEU` · `KAP` · `KLA` · `MENAT`

---

## Security Notes

- SSH credentials are **never written to disk or logged**
- Credentials are stored only in browser memory (React state) and cleared on page refresh
- A persistent yellow banner on the UI confirms this
- The RFC audit log (`rfc_audit.json`) stores only change metadata — no credentials

---

## Bulk Device Import CSV Format

See `/templates/bulk_device_import_template.csv`:

```csv
IP Address,Device Type,Target Sheet
10.0.0.1,cisco_ios,Switches
10.0.0.2,cisco_xe,Routers
10.0.0.4,cisco_xe,Wireless WLC
10.0.0.5,aruba_aoscx,Switches
```

Valid **Device Type** values: `cisco_ios`, `cisco_xe`, `cisco_nxos`, `aruba_aoscx`, `aruba_os`

Valid **Target Sheet** values: `Routers`, `Switches`, `External Switches`, `Wireless WLC`, `Wireless Access Points`, `SDWAN`, `Routers (Security)`, `Routers (F5)`

---

## Troubleshooting

**Backend won't start — `ModuleNotFoundError`**  
Run `pip install -r requirements.txt` inside the activated virtual environment.

**Netmiko SSH timeout**  
- Increase timeout in Advanced SSH Settings (default 30s)
- Confirm the device IP is reachable from your laptop (`ping`)
- Verify SSH is enabled on the device and credentials are correct

**Excel parse error on upload**  
- Ensure the file uses the standard Kellanova sheet names
- Remove any merged header cells that span multiple rows above the column headers

**`npm install` fails**  
- Ensure Node.js 20+ is installed: `node --version`
- Try `npm install --legacy-peer-deps` if there are peer dependency conflicts

**CORS error in browser**  
- Ensure the backend is running on port 8000
- The Vite dev server proxies `/api` requests automatically — do not access the backend directly

---

## Project Structure

```
kellanova-asset-tool/
├── backend/
│   ├── main.py             # FastAPI app, all API routes
│   ├── inventory.py        # Excel parsing and sheet handling
│   ├── discovery.py        # SSH engine (Netmiko), parallel collection
│   ├── cdp_lldp_parser.py  # CDP/LLDP output parsing + neighbor filter
│   ├── rfc_engine.py       # Apply changes, diff logic, row renumbering
│   ├── validator.py        # All validation checks
│   ├── exporter.py         # All Excel/CSV export generation
│   ├── eol_analyzer.py     # EOL/EOS status analysis
│   ├── rfc_log.py          # RFC audit trail (JSON)
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── App.jsx
│   │   ├── api.js          # All API calls
│   │   └── components/     # One file per module
│   ├── package.json
│   └── vite.config.js      # Proxies /api → localhost:8000
├── templates/
│   └── bulk_device_import_template.csv
└── README.md
```
