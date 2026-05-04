"""RFC audit trail — persistent JSON log."""

import json
import os
import threading
from datetime import datetime
from typing import Any, Dict, List, Optional


class RFCAuditLog:
    def __init__(self, filepath: str):
        self._filepath = filepath
        self._lock = threading.Lock()
        self._records: List[Dict] = []
        self._load()

    def _load(self):
        if os.path.exists(self._filepath):
            try:
                with open(self._filepath, "r", encoding="utf-8") as f:
                    self._records = json.load(f)
            except Exception:
                self._records = []

    def _save(self):
        with open(self._filepath, "w", encoding="utf-8") as f:
            json.dump(self._records, f, indent=2, default=str)

    def record_rfc(self, rfc: Dict):
        """Persist an RFC entry from the RFC queue."""
        with self._lock:
            existing_ids = {r.get("rfc_id") for r in self._records}
            if rfc.get("id") in existing_ids:
                return  # Already recorded

            record = {
                "rfc_id": rfc.get("id"),
                "rfc_number": rfc.get("rfc_number"),
                "rfc_date": rfc.get("rfc_date"),
                "title": rfc.get("title"),
                "description": rfc.get("description"),
                "engineer_name": rfc.get("engineer_name"),
                "change_type": rfc.get("change_type"),
                "recorded_at": datetime.utcnow().isoformat(),
                "device_changes": [],
            }

            for dc in rfc.get("devices", []):
                device = dc.get("device", {})
                hostname = (
                    device.get("CIName (DeviceName/Hostname)", "")
                    or device.get("Hostname", "")
                    or device.get("Host Name", "")
                )
                record["device_changes"].append({
                    "sheet": dc.get("sheet_name"),
                    "change_type": dc.get("change_type"),
                    "hostname": hostname,
                    "ip": device.get("Primary IP Address") or device.get("IP Address", ""),
                    "before": dc.get("original_device"),
                    "after": device,
                })

            self._records.append(record)
            try:
                self._save()
            except Exception:
                pass  # Don't crash if file write fails

    def search(
        self,
        rfc_number: Optional[str] = None,
        from_date: Optional[str] = None,
        to_date: Optional[str] = None,
        hostname: Optional[str] = None,
    ) -> List[Dict]:
        results = []
        for record in self._records:
            if rfc_number and rfc_number.upper() not in str(record.get("rfc_number", "")).upper():
                continue
            if hostname:
                match = any(
                    hostname.lower() in str(dc.get("hostname", "")).lower()
                    for dc in record.get("device_changes", [])
                )
                if not match:
                    continue
            if from_date:
                try:
                    rec_dt = datetime.fromisoformat(record.get("recorded_at", ""))
                    fd = datetime.fromisoformat(from_date)
                    if rec_dt < fd:
                        continue
                except Exception:
                    pass
            if to_date:
                try:
                    rec_dt = datetime.fromisoformat(record.get("recorded_at", ""))
                    td = datetime.fromisoformat(to_date)
                    if rec_dt > td:
                        continue
                except Exception:
                    pass
            results.append(record)
        return results

    def get_all(self) -> List[Dict]:
        return list(self._records)

    def clear(self):
        """Clear all audit log records and save to disk."""
        with self._lock:
            self._records = []
            try:
                self._save()
            except Exception:
                pass
