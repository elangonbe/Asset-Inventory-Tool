"""Kellanova Network Asset Inventory Management Tool — FastAPI Backend."""

import io
import json
import os
import threading
import uuid
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any, Dict, List, Optional

import uvicorn
from fastapi import BackgroundTasks, FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from discovery import DeviceResult, DeviceTarget, DiscoveryEngine, DiscoverySession, SSHCredentials
from eol_analyzer import EOLAnalyzer
from exporter import ExportEngine
from inventory import SHEET_SCHEMAS, InventoryParser
from rfc_engine import RFCEngine
from rfc_log import RFCAuditLog
from validator import InventoryValidator

# ── Session persistence directory ────────────────────────────────────────────
SESSION_DIR = "session_data"
os.makedirs(SESSION_DIR, exist_ok=True)

_SESSION_META   = os.path.join(SESSION_DIR, "current_session.json")
_RFC_FILE       = os.path.join(SESSION_DIR, "rfc_queue.json")

# ── In-Memory Application State ───────────────────────────────────────────────
_lock = threading.Lock()
inventory_store: Dict[str, Any] = {}
discovery_sessions: Dict[str, DiscoverySession] = {}
rfc_queue: List[Dict] = []
audit_log = RFCAuditLog(os.path.join(SESSION_DIR, "rfc_audit.json"))


# ── Disk persistence helpers ──────────────────────────────────────────────────

def _save_inventory(upload_id: str, data: Dict):
    """Write parsed inventory + original xlsx to disk."""
    xlsx_path   = os.path.join(SESSION_DIR, f"inventory_{upload_id}.xlsx")
    sheets_path = os.path.join(SESSION_DIR, f"inventory_{upload_id}.json")

    with open(xlsx_path, "wb") as f:
        f.write(data["workbook_bytes"])

    serialisable = {k: v for k, v in data.items() if k != "workbook_bytes"}
    with open(sheets_path, "w", encoding="utf-8") as f:
        json.dump(serialisable, f, default=str, ensure_ascii=False)

    with open(_SESSION_META, "w") as f:
        json.dump({
            "upload_id": upload_id,
            "filename": data["filename"],
            "uploaded_at": data.get("uploaded_at", ""),
        }, f)


def _load_inventory():
    """Re-hydrate inventory from disk on startup, always re-parsing the xlsx
    so that parser improvements take effect without requiring a re-upload."""
    if not os.path.exists(_SESSION_META):
        return
    try:
        with open(_SESSION_META) as f:
            meta = json.load(f)
        upload_id = meta["upload_id"]
        xlsx_path = os.path.join(SESSION_DIR, f"inventory_{upload_id}.xlsx")

        if not os.path.exists(xlsx_path):
            return

        with open(xlsx_path, "rb") as f:
            xlsx_bytes = f.read()

        # Re-parse from the xlsx so any parser fixes are applied immediately
        result = InventoryParser().parse(xlsx_bytes)
        data = {
            "filename": meta["filename"],
            "sheets": result["sheets"],
            "summary": result["summary"],
            "validation_issues": result["validation_issues"],
            "workbook_bytes": xlsx_bytes,
            "uploaded_at": meta.get("uploaded_at", ""),
        }
        inventory_store[upload_id] = data

        # Re-save the updated JSON cache
        sheets_path = os.path.join(SESSION_DIR, f"inventory_{upload_id}.json")
        serialisable = {k: v for k, v in data.items() if k != "workbook_bytes"}
        with open(sheets_path, "w", encoding="utf-8") as f:
            json.dump(serialisable, f, default=str, ensure_ascii=False)

        counts = {k: len(v) for k, v in result["sheets"].items()}
        print(f"[startup] Re-parsed inventory: {upload_id} ({meta['filename']}) — {counts}")
    except Exception as e:
        print(f"[startup] Could not load saved inventory: {e}")


def _save_rfcs():
    """Persist RFC queue to disk."""
    try:
        with open(_RFC_FILE, "w", encoding="utf-8") as f:
            json.dump(rfc_queue, f, default=str, indent=2)
    except Exception as e:
        print(f"[rfc] Save failed: {e}")


def _load_rfcs():
    """Load saved RFC queue from disk."""
    global rfc_queue
    if not os.path.exists(_RFC_FILE):
        return
    try:
        with open(_RFC_FILE, encoding="utf-8") as f:
            rfc_queue = json.load(f)
        print(f"[startup] Loaded {len(rfc_queue)} RFCs from disk")
    except Exception as e:
        print(f"[startup] Could not load saved RFCs: {e}")


def _clear_session_files():
    """Delete all persisted session data from disk."""
    for f in os.listdir(SESSION_DIR):
        if f not in ("rfc_audit.json",):   # keep audit log
            try:
                os.remove(os.path.join(SESSION_DIR, f))
            except Exception:
                pass


# ── App lifespan (startup / shutdown) ────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    _load_inventory()
    _load_rfcs()
    yield

app = FastAPI(
    title="Kellanova Network Asset Inventory Tool",
    description="Automates monthly network asset inventory management",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://localhost:5173",
                   "http://localhost:5174", "http://localhost:5175"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Helpers ───────────────────────────────────────────────────────────────────

def _get_inv(upload_id: str) -> Dict:
    inv = inventory_store.get(upload_id)
    if not inv:
        raise HTTPException(404, f"Inventory '{upload_id}' not found — upload a file first.")
    return inv

def _get_session(session_id: str) -> DiscoverySession:
    s = discovery_sessions.get(session_id)
    if not s:
        raise HTTPException(404, f"Discovery session '{session_id}' not found.")
    return s

def _get_rfc(rfc_id: str) -> Dict:
    r = next((r for r in rfc_queue if r["id"] == rfc_id), None)
    if not r:
        raise HTTPException(404, f"RFC '{rfc_id}' not found.")
    return r

def _matches(row: Dict, q, region, oem, location_type, token_mode: bool = False) -> bool:
    if q:
        # Build searchable string from all values
        haystack = " ".join(str(v) for v in row.values() if v is not None).lower()
        q_lower = q.strip().lower()

        if token_mode:
            # Token-based AND match: every token must appear somewhere in the haystack
            import re as _re
            tokens = [t for t in _re.split(r'[-\s_]+', q_lower) if t]
            if not all(t in haystack for t in tokens):
                return False
        else:
            # Exact substring match
            if q_lower not in haystack:
                return False
    if region and str(row.get("Region", "")).strip().upper() != region.upper():
        return False
    if oem and str(row.get("OEM", "")).strip().lower() != oem.lower():
        return False
    if location_type and str(row.get("Location Type", "")).strip().lower() != location_type.lower():
        return False
    return True


# ── Health ────────────────────────────────────────────────────────────────────

@app.get("/api/health")
async def health():
    upload_id = next(iter(inventory_store), None)
    return {
        "status": "ok",
        "timestamp": datetime.utcnow().isoformat(),
        "inventory_loaded": upload_id,
    }


# ── Session management ────────────────────────────────────────────────────────

@app.get("/api/session")
async def get_session():
    """Return the current active session upload_id (if any)."""
    if not os.path.exists(_SESSION_META):
        return {"upload_id": None}
    try:
        with open(_SESSION_META) as f:
            return json.load(f)
    except Exception:
        return {"upload_id": None}


@app.delete("/api/session")
async def clear_session():
    """Wipe all in-memory and on-disk session state."""
    global rfc_queue
    with _lock:
        inventory_store.clear()
        rfc_queue = []
    _clear_session_files()
    return {"status": "cleared"}


# ── Module 1: Inventory Upload & Parse ────────────────────────────────────────

@app.post("/api/inventory/upload")
async def upload_inventory(file: UploadFile = File(...)):
    if not file.filename.lower().endswith((".xlsx", ".xls")):
        raise HTTPException(400, "File must be an Excel file (.xlsx or .xls)")

    content = await file.read()
    parser = InventoryParser()
    try:
        result = parser.parse(content)
    except Exception as e:
        raise HTTPException(422, f"Failed to parse inventory: {e}")

    upload_id = str(uuid.uuid4())
    data = {
        "filename": file.filename,
        "sheets": result["sheets"],
        "summary": result["summary"],
        "validation_issues": result["validation_issues"],
        "workbook_bytes": content,
        "uploaded_at": datetime.utcnow().isoformat(),
    }
    with _lock:
        inventory_store[upload_id] = data

    _save_inventory(upload_id, data)

    return {
        "upload_id": upload_id,
        "filename": file.filename,
        "summary": result["summary"],
        "validation_issues": result["validation_issues"],
        "sheet_names": list(result["sheets"].keys()),
        "uploaded_at": data["uploaded_at"],
    }


@app.get("/api/inventory/{upload_id}/summary")
async def get_summary(upload_id: str):
    return _get_inv(upload_id)["summary"]


@app.get("/api/inventory/{upload_id}/sheet/{sheet_name}")
async def get_sheet(upload_id: str, sheet_name: str):
    inv = _get_inv(upload_id)
    if sheet_name not in inv["sheets"]:
        raise HTTPException(404, f"Sheet '{sheet_name}' not found")
    return {
        "sheet": sheet_name,
        "columns": SHEET_SCHEMAS.get(sheet_name, []),
        "rows": inv["sheets"][sheet_name],
        "count": len(inv["sheets"][sheet_name]),
    }


@app.get("/api/inventory/{upload_id}/sheets")
async def list_sheets(upload_id: str):
    inv = _get_inv(upload_id)
    return {"sheets": [{"name": k, "count": len(v)} for k, v in inv["sheets"].items()]}


# ── Module 2: SSH Discovery ───────────────────────────────────────────────────

class DiscoveryRequest(BaseModel):
    devices: List[Dict[str, Any]]
    credentials: Dict[str, str]
    location_context: Dict[str, str]
    ssh_settings: Optional[Dict[str, Any]] = None


@app.post("/api/discovery/start")
async def start_discovery(req: DiscoveryRequest, background_tasks: BackgroundTasks):
    session_id = str(uuid.uuid4())
    engine = DiscoveryEngine()

    creds = SSHCredentials(
        username=req.credentials.get("username", ""),
        password=req.credentials.get("password", ""),
        secret=req.credentials.get("secret", ""),
    )
    targets = [
        DeviceTarget(ip=d["ip"].strip(), device_type=d.get("device_type", "cisco_ios"),
                     target_sheet=d.get("target_sheet", "Switches"))
        for d in req.devices if d.get("ip", "").strip()
    ]
    if not targets:
        raise HTTPException(400, "No valid device IPs provided")

    ssh = req.ssh_settings or {}
    session = engine.create_session(
        session_id=session_id, targets=targets, credentials=creds,
        location_context=req.location_context,
        ssh_port=ssh.get("port", 22), timeout=ssh.get("timeout", 30),
        max_threads=ssh.get("max_threads", 10), jump_host=ssh.get("jump_host"),
    )
    with _lock:
        discovery_sessions[session_id] = session

    background_tasks.add_task(engine.run_discovery, session, discovery_sessions)
    return {"session_id": session_id, "total_devices": len(targets)}


@app.get("/api/discovery/{session_id}")
async def get_discovery(session_id: str):
    return _get_session(session_id).to_dict()


@app.delete("/api/discovery/{session_id}")
async def cancel_discovery(session_id: str):
    _get_session(session_id).cancel()
    return {"status": "cancelled"}


@app.patch("/api/discovery/{session_id}/device/{device_ip}")
async def update_device(session_id: str, device_ip: str, updates: Dict[str, Any]):
    _get_session(session_id).update_device_fields(device_ip, updates)
    return {"status": "updated"}


@app.post("/api/discovery/{session_id}/add-neighbor")
async def add_neighbor_to_queue(session_id: str, body: Dict[str, Any]):
    session = _get_session(session_id)
    neighbor_ip = body.get("neighbor_ip", "")
    if not neighbor_ip:
        raise HTTPException(400, "neighbor_ip required")
    if neighbor_ip not in session.results:
        new_device = DeviceResult(
            ip=neighbor_ip,
            device_type=body.get("device_type", "cisco_ios"),
            target_sheet=body.get("target_sheet", "Switches"),
            hostname=body.get("hostname", ""),
            region=body.get("region", ""),
            location=body.get("location", ""),
            location_type=body.get("location_type", ""),
        )
        new_device.status = "pending"
        with session._lock:
            session.results[neighbor_ip] = new_device
            session.total += 1
    return {"status": "queued", "ip": neighbor_ip}


# ── Module 3: RFC Management ──────────────────────────────────────────────────

class NewRFC(BaseModel):
    rfc_number: str
    rfc_date: str
    title: str
    description: Optional[str] = ""
    engineer_name: str
    change_type: str


class AddDeviceToRFC(BaseModel):
    rfc_id: str
    device: Dict[str, Any]
    sheet_name: str
    change_type: str
    original_device: Optional[Dict[str, Any]] = None


@app.get("/api/rfc")
async def list_rfcs():
    return {"rfcs": rfc_queue}


@app.post("/api/rfc")
async def create_rfc(rfc: NewRFC):
    entry = {"id": str(uuid.uuid4()), **rfc.model_dump(),
             "devices": [], "created_at": datetime.utcnow().isoformat()}
    rfc_queue.append(entry)
    _save_rfcs()
    return entry


@app.put("/api/rfc/{rfc_id}")
async def update_rfc(rfc_id: str, updates: Dict[str, Any]):
    rfc = _get_rfc(rfc_id)
    for k, v in updates.items():
        if k not in ("id", "devices", "created_at"):
            rfc[k] = v
    _save_rfcs()
    return rfc


@app.delete("/api/rfc/{rfc_id}")
async def delete_rfc(rfc_id: str):
    global rfc_queue
    rfc_queue = [r for r in rfc_queue if r["id"] != rfc_id]
    _save_rfcs()
    return {"status": "deleted"}


@app.post("/api/rfc/add-device")
async def add_device_to_rfc(req: AddDeviceToRFC):
    rfc = _get_rfc(req.rfc_id)
    normalized_device = RFCEngine().normalize_device_for_sheet(req.device, req.sheet_name)
    normalized_original = (
        RFCEngine().normalize_device_for_sheet(req.original_device, req.sheet_name)
        if req.original_device else None
    )
    entry = {"id": str(uuid.uuid4()), "device": normalized_device,
             "sheet_name": req.sheet_name, "change_type": req.change_type,
             "original_device": normalized_original}
    rfc["devices"].append(entry)
    _save_rfcs()
    return entry


@app.delete("/api/rfc/{rfc_id}/devices/{device_id}")
async def remove_device_from_rfc(rfc_id: str, device_id: str):
    rfc = _get_rfc(rfc_id)
    rfc["devices"] = [d for d in rfc["devices"] if d["id"] != device_id]
    _save_rfcs()
    return {"status": "removed"}


# ── Module 4 & 5: Preview & Generate ─────────────────────────────────────────

@app.get("/api/preview")
async def preview_changes(upload_id: str):
    inv = _get_inv(upload_id)
    return RFCEngine().compute_diff(inv["sheets"], rfc_queue)


class GenerateRequest(BaseModel):
    upload_id: str
    target_month: str
    target_year: int


@app.post("/api/generate")
async def generate_inventory(req: GenerateRequest):
    inv = _get_inv(req.upload_id)
    engine = RFCEngine()
    new_sheets = engine.apply_changes(inv["sheets"], rfc_queue)
    output_bytes = ExportEngine().generate_inventory(
        original_workbook_bytes=inv["workbook_bytes"],
        new_sheets=new_sheets,
        month=req.target_month,
        year=req.target_year,
        rfcs=rfc_queue,
        old_summary=inv["summary"],
    )
    for rfc in rfc_queue:
        audit_log.record_rfc(rfc)

    fname = f"Kellanova_Network_Master_Asset_{req.target_month}_{req.target_year}.xlsx"
    return StreamingResponse(
        io.BytesIO(output_bytes),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


# ── Module 6: Validation ──────────────────────────────────────────────────────

@app.get("/api/validate")
async def validate(upload_id: str):
    return InventoryValidator().validate(_get_inv(upload_id)["sheets"])


@app.get("/api/validate/export")
async def export_validation(upload_id: str):
    results = InventoryValidator().validate(_get_inv(upload_id)["sheets"])
    now = datetime.now()
    output = ExportEngine().export_validation_report(results, now.strftime("%B"), now.year)
    fname = f"Kellanova_Inventory_Validation_{now.strftime('%B')}_{now.year}.xlsx"
    return StreamingResponse(io.BytesIO(output),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'})


# ── Module 7: Exports ─────────────────────────────────────────────────────────

@app.get("/api/export/diff-report")
async def export_diff(upload_id: str):
    inv = _get_inv(upload_id)
    diff = RFCEngine().compute_diff(inv["sheets"], rfc_queue)
    now = datetime.now()
    output = ExportEngine().export_diff_report(diff, now.strftime("%B"), now.year)
    fname = f"Kellanova_Change_Report_{now.strftime('%B')}_{now.year}.xlsx"
    return StreamingResponse(io.BytesIO(output),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'})


@app.get("/api/export/eol")
async def export_eol(upload_id: str):
    inv = _get_inv(upload_id)
    analysis = EOLAnalyzer().analyze(inv["sheets"])
    now = datetime.now()
    output = ExportEngine().export_eol_report(analysis, now.strftime("%B"), now.year)
    fname = f"Kellanova_EOL_Report_{now.strftime('%B')}_{now.year}.xlsx"
    return StreamingResponse(io.BytesIO(output),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'})

import zipfile

@app.get("/api/export/all")
async def export_all(upload_id: str):
    inv = _get_inv(upload_id)
    sheets = inv["sheets"]
    now = datetime.now()
    month = now.strftime("%B")
    year = now.year

    # Generate Diff
    diff = RFCEngine().compute_diff(sheets, rfc_queue)
    diff_bytes = ExportEngine().export_diff_report(diff, month, year)

    # Generate EOL
    eol_analysis = EOLAnalyzer().analyze(sheets)
    eol_bytes = ExportEngine().export_eol_report(eol_analysis, month, year)

    # Generate Validation
    validation_results = InventoryValidator().validate(sheets)
    validation_bytes = ExportEngine().export_validation_report(validation_results, month, year)

    # Create ZIP
    zip_buffer = io.BytesIO()
    with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zip_file:
        zip_file.writestr(f"Kellanova_Change_Report_{month}_{year}.xlsx", diff_bytes)
        zip_file.writestr(f"Kellanova_EOL_Report_{month}_{year}.xlsx", eol_bytes)
        zip_file.writestr(f"Kellanova_Inventory_Validation_{month}_{year}.xlsx", validation_bytes)
    
    zip_buffer.seek(0)
    fname = f"Kellanova_All_Reports_{month}_{year}.zip"
    return StreamingResponse(
        zip_buffer,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'}
    )


@app.get("/api/export/discovery/{session_id}")
async def export_discovery(session_id: str):
    session = _get_session(session_id)
    now = datetime.now()
    output = ExportEngine().export_discovery_report(session.to_dict(), now.strftime("%Y%m%d"))
    fname = f"Kellanova_Discovery_Report_{now.strftime('%Y%m%d')}.xlsx"
    return StreamingResponse(io.BytesIO(output),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'})


# ── Module 8: Search ──────────────────────────────────────────────────────────

@app.get("/api/search")
async def search(
    upload_id: str,
    q: Optional[str] = Query(None),
    region: Optional[str] = Query(None),
    sheet: Optional[str] = Query(None),
    oem: Optional[str] = Query(None),
    location_type: Optional[str] = Query(None),
):
    import re as _re
    inv = _get_inv(upload_id)
    q_clean = q.strip() if q else None

    def _run_search(token_mode: bool):
        out = []
        for sheet_name, rows in inv["sheets"].items():
            if sheet and sheet_name != sheet:
                continue
            for row in rows:
                if _matches(row, q_clean, region, oem, location_type, token_mode):
                    out.append({**row, "_sheet": sheet_name})
        return out

    # 1. Try exact substring match first
    results = _run_search(token_mode=False)
    match_type = "exact"

    # 2. If nothing found and query has hyphens/spaces, fall back to token AND-match
    if not results and q_clean and _re.search(r'[-\s_]', q_clean):
        results = _run_search(token_mode=True)
        match_type = "token" if results else "none"

    return {
        "results": results,
        "count": len(results),
        "match_type": match_type,
        "query": q_clean,
    }


# ── EOL Dashboard ─────────────────────────────────────────────────────────────

@app.get("/api/eol")
async def eol_dashboard(upload_id: str):
    return EOLAnalyzer().analyze(_get_inv(upload_id)["sheets"])


# ── Audit Trail ───────────────────────────────────────────────────────────────

@app.get("/api/audit")
async def get_audit(
    rfc_number: Optional[str] = Query(None),
    from_date: Optional[str] = Query(None),
    to_date: Optional[str] = Query(None),
    hostname: Optional[str] = Query(None),
):
    return {"records": audit_log.search(rfc_number, from_date, to_date, hostname)}


@app.delete("/api/audit")
async def clear_audit():
    audit_log.clear()
    return {"status": "cleared"}


# ── Entry Point ───────────────────────────────────────────────────────────────

if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
