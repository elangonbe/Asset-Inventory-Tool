"""RFC change application, diff computation, and row renumbering."""

import copy
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from inventory import SHEET_SCHEMAS, normalize_date

VALID_REGIONS = ["KNA", "KEU", "KAP", "KLA", "MENAT"]


class RFCEngine:
    """Apply RFC-driven changes to inventory sheets and compute diffs."""

    FIELD_ALIASES = [
        ("CIName (DeviceName/Hostname)", "Hostname", "Host Name"),
        ("Primary IP Address", "IP Address", "Primary ASA IP Address", "IP Address/Mask"),
        ("Serial number", "Serial Number"),
        ("Model name", "Model Name", "Appliance Model"),
        ("OEM", "Manufacturer"),
        ("Location Type", "Site Type"),
        ("Location", "Site Name"),
    ]

    def normalize_device_for_sheet(self, device: Dict[str, Any], sheet_name: str) -> Dict[str, Any]:
        """Map common add-form field names to the selected sheet's real schema."""
        schema = SHEET_SCHEMAS.get(sheet_name, [])
        if not schema:
            return dict(device)

        normalized = dict(device)
        schema_lower = {c.lower(): c for c in schema}

        for group in self.FIELD_ALIASES:
            present_value = next(
                (device.get(key) for key in group if device.get(key) not in (None, "")),
                None,
            )
            if present_value in (None, ""):
                continue
            target_key = next((schema_lower[key.lower()] for key in group if key.lower() in schema_lower), None)
            if target_key and normalized.get(target_key) in (None, ""):
                normalized[target_key] = present_value

        if sheet_name == "Routers (Security)":
            if normalized.get("CI Type") in (None, "", "Switch"):
                normalized["CI Type"] = "Network Appliance"
            if normalized.get("Manufacturer") in (None, "") and normalized.get("OEM"):
                normalized["Manufacturer"] = normalized["OEM"]

        return normalized

    # ── Diff ───────────────────────────────────────────────────────────────────

    def compute_diff(self, sheets: Dict[str, List[Dict]], rfc_queue: List[Dict]) -> Dict:
        """Return a dict describing all pending adds/removes/modifies per sheet."""
        diff: Dict[str, Any] = {
            "sheets": {},
            "count_changes": {},
            "rfc_summary": [],
        }

        sheet_adds: Dict[str, List] = {s: [] for s in sheets}
        sheet_removes: Dict[str, List] = {s: [] for s in sheets}
        sheet_modifies: Dict[str, List] = {s: [] for s in sheets}

        for rfc in rfc_queue:
            rfc_number = rfc.get("rfc_number", "")
            for device_change in rfc.get("devices", []):
                sheet = device_change.get("sheet_name", "")
                change_type = device_change.get("change_type", "Add")
                device = self.normalize_device_for_sheet(device_change.get("device", {}), sheet)
                original = device_change.get("original_device")

                if sheet not in sheet_adds:
                    sheet_adds[sheet] = []
                    sheet_removes[sheet] = []
                    sheet_modifies[sheet] = []

                if change_type == "Add":
                    sheet_adds[sheet].append({**device, "_rfc": rfc_number})
                elif change_type == "Remove":
                    sheet_removes[sheet].append({**device, "_rfc": rfc_number})
                elif change_type == "Modify":
                    sheet_modifies[sheet].append({
                        "before": original or {},
                        "after": {**device, "_rfc": rfc_number},
                        "_rfc": rfc_number,
                    })

        for sheet_name, rows in sheets.items():
            current_count = len(rows)
            adds = sheet_adds.get(sheet_name, [])
            removes = sheet_removes.get(sheet_name, [])
            modifies = sheet_modifies.get(sheet_name, [])
            new_count = current_count + len(adds) - len(removes)

            diff["sheets"][sheet_name] = {
                "adds": adds,
                "removes": removes,
                "modifies": modifies,
                "current_count": current_count,
                "new_count": new_count,
            }
            diff["count_changes"][sheet_name] = {
                "before": current_count,
                "after": new_count,
                "delta": new_count - current_count,
            }

        diff["rfc_summary"] = [
            {
                "rfc_number": r.get("rfc_number"),
                "title": r.get("title"),
                "device_count": len(r.get("devices", [])),
            }
            for r in rfc_queue
        ]

        return diff

    # ── Apply ──────────────────────────────────────────────────────────────────

    def apply_changes(self, sheets: Dict[str, List[Dict]], rfc_queue: List[Dict]) -> Dict[str, List[Dict]]:
        """Apply all RFC changes and return new sheet data."""
        new_sheets = {k: copy.deepcopy(v) for k, v in sheets.items()}

        for rfc in rfc_queue:
            for device_change in rfc.get("devices", []):
                sheet = device_change.get("sheet_name", "")
                change_type = device_change.get("change_type", "Add")
                device = self.normalize_device_for_sheet(device_change.get("device", {}), sheet)
                original = self.normalize_device_for_sheet(device_change.get("original_device") or {}, sheet) if device_change.get("original_device") else None

                if sheet not in new_sheets:
                    new_sheets[sheet] = []

                rows = new_sheets[sheet]

                if change_type == "Add":
                    rows.append({**device, "_rfc": rfc.get("rfc_number", "")})

                elif change_type == "Remove":
                    hostname = device.get("CIName (DeviceName/Hostname)") or device.get("Hostname") or device.get("Host Name")
                    ip = device.get("Primary IP Address") or device.get("IP Address") or device.get("IP Address/Mask")
                    new_sheets[sheet] = [
                        r for r in rows
                        if not self._row_matches(r, hostname, ip)
                    ]

                elif change_type == "Modify" and original:
                    orig_hostname = original.get("CIName (DeviceName/Hostname)") or original.get("Hostname")
                    orig_ip = original.get("Primary IP Address") or original.get("IP Address")
                    for i, row in enumerate(rows):
                        if self._row_matches(row, orig_hostname, orig_ip):
                            new_sheets[sheet][i] = {**row, **device, "_rfc": rfc.get("rfc_number", "")}
                            break

        # Sort and renumber all sheets
        for sheet_name in new_sheets:
            new_sheets[sheet_name] = self._sort_and_renumber(new_sheets[sheet_name])

        return new_sheets

    def _row_matches(self, row: Dict, hostname: Optional[str], ip: Optional[str]) -> bool:
        row_hostname = str(row.get("CIName (DeviceName/Hostname)", "") or row.get("Hostname", "") or row.get("Host Name", "")).lower()
        row_ip = str(row.get("Primary IP Address", "") or row.get("IP Address", "") or row.get("IP Address/Mask", "")).lower()
        if hostname and row_hostname and hostname.lower() == row_hostname:
            return True
        if ip and row_ip and ip.lower() == row_ip:
            return True
        return False

    def _sort_and_renumber(self, rows: List[Dict]) -> List[Dict]:
        """Sort rows by Region → Location → Hostname, then renumber S.No."""
        def sort_key(row):
            region = str(row.get("Region", "") or "").upper()
            location = str(row.get("Location", "") or "").lower()
            hostname = (
                str(row.get("CIName (DeviceName/Hostname)", "") or "")
                or str(row.get("Hostname", "") or "")
                or str(row.get("Host Name", "") or "")
            ).lower()
            return (region, location, hostname)

        sorted_rows = sorted(rows, key=sort_key)
        for i, row in enumerate(sorted_rows, start=1):
            # Set both variants so the exporter finds whichever key the sheet uses
            row["S.No"] = i
            row["S.no"] = i
        return sorted_rows

    # ── Summary dashboard calculation ─────────────────────────────────────────

    def compute_new_summary(self, new_sheets: Dict[str, List[Dict]], month: str, year: int, old_summary: Dict) -> List[Dict]:
        """Build rows for the Summary tab."""
        categories = [
            ("Routers (F5)", "Routers (F5)"),
            ("VPN Firewall", "Routers (Security)"),
            ("NAS", None),
            ("Wireless WLC", "Wireless WLC"),
            ("Wireless Access Points", "Wireless Access Points"),
            ("Switches", "Switches"),
            ("External Switches", "External Switches"),
            ("SDWAN Silver Peak", "SDWAN"),
            ("Routers", "Routers"),
        ]
        rows = []
        for label, sheet_key in categories:
            current = len(new_sheets.get(sheet_key, [])) if sheet_key else 0
            prev_data = old_summary.get("previous_summary", {}).get(label, {})
            prev = prev_data.get("current", "") if prev_data else ""
            rows.append({
                "Category": label,
                "Previous Month": prev,
                "Current Month": current,
                "Next Month": "",
            })

        total = sum(r["Current Month"] for r in rows if isinstance(r["Current Month"], int))
        rows.append({
            "Category": "Total",
            "Previous Month": "",
            "Current Month": total,
            "Next Month": "",
        })
        return rows
