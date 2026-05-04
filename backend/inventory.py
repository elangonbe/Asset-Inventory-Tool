"""Excel inventory parsing and sheet handling."""

import io
import re
from datetime import datetime, date
from typing import Any, Dict, List, Optional, Tuple

import openpyxl
import pandas as pd

# ── Sheet schema definitions ──────────────────────────────────────────────────

SHEET_SCHEMAS: Dict[str, List[str]] = {
    "Routers": [
        "S.No", "Region", "Location", "Location Type",
        "CIName (DeviceName/Hostname)", "Primary IP Address",
        "CI Type", "Model name", "Model ID", "Serial number",
        "OEM", "End of Sale", "End of Support",
    ],
    "Routers (F5)": [
        "S.No", "Location", "Hostname", "IP Address",
        "Comments", "VIP subnet", "Self IPs",
    ],
    "Routers (Security)": [
        "S.No", "Region", "Site Name", "Site Type", "CI Type",
        "CI Sub type", "Manufacturer", "Model Name", "Model ID",
        "Serial number", "Host Name", "Primary ASA IP Address",
        "FXOS IP Address", "End of Sale", "End of Support",
    ],
    "Switches": [
        "S.No", "Region", "Location", "Location Type",
        "CIName (DeviceName/Hostname)", "Primary IP Address",
        "CI Type", "CI Sub type", "Model name", "Model ID",
        "Serial number", "OEM", "End of Sale", "End of Support",
    ],
    "External Switches": [
        "S.No", "Region", "Location", "Location Type",
        "CIName (DeviceName/Hostname)", "Primary IP Address",
        "Model ID", "Serial number", "OEM", "End of Sale", "End of Support",
    ],
    "Wireless Access Points": [
        "S.No", "Region", "Location", "Location Type",
        "CIName (DeviceName/Hostname)", "Primary IP Address",
        "CI Type", "CI Sub type", "Model name", "OEM",
        "End of Sale", "End of Support", "AP Type (Indoor/Outdoor)",
    ],
    "Wireless WLC": [
        "S.No", "Region", "Location", "Location Type",
        "CIName (DeviceName/Hostname)", "Primary IP Address",
        "CI Type", "CI Sub type", "Model name", "Model ID",
        "Serial number", "OEM", "End of Sale", "End of Support",
    ],
    "SDWAN": [
        "S.No", "Host Name", "License", "IP Address/Mask",
        "Appliance Model", "Serial Number", "Site Name", "Location",
    ],
}

MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]

VALID_REGIONS = {"KNA", "KEU", "KAP", "KLA", "MENAT"}


def normalize_date(value: Any) -> str:
    """Convert Excel serial, datetime, date, or string to DD-MMM-YYYY."""
    if value is None or (isinstance(value, str) and value.strip() == ""):
        return "Not Announced"
    if isinstance(value, str):
        s = value.strip()
        if s.lower() in ("not announced", "n/a", "na", "-", ""):
            return "Not Announced"
        # Try common date string formats
        for fmt in ("%d-%b-%Y", "%d/%m/%Y", "%m/%d/%Y", "%Y-%m-%d", "%b-%Y", "%d-%b-%y"):
            try:
                return datetime.strptime(s, fmt).strftime("%d-%b-%Y")
            except ValueError:
                continue
        return s
    if isinstance(value, (datetime, date)):
        if isinstance(value, datetime):
            return value.strftime("%d-%b-%Y")
        return datetime(value.year, value.month, value.day).strftime("%d-%b-%Y")
    if isinstance(value, (int, float)):
        # Excel serial number (days since 1900-01-00)
        try:
            base = datetime(1899, 12, 30)
            delta = pd.Timedelta(days=int(value))
            return (base + delta).strftime("%d-%b-%Y")
        except Exception:
            return str(value)
    return str(value)


def _cell_value(cell) -> Any:
    """Return a clean Python value from an openpyxl cell."""
    v = cell.value
    if isinstance(v, str):
        return v.strip()
    return v


class InventoryParser:
    """Parse a Kellanova master inventory Excel workbook."""

    def parse(self, content: bytes) -> Dict:
        wb = openpyxl.load_workbook(io.BytesIO(content), data_only=True)
        sheets: Dict[str, List[Dict]] = {}
        validation_issues: List[Dict] = []
        summary_data: Dict = {}

        # Detect summary sheet (month name tab)
        summary_sheet_name = None
        for name in wb.sheetnames:
            if name.strip().title() in MONTH_NAMES:
                summary_sheet_name = name

        for sheet_name in wb.sheetnames:
            ws = wb[sheet_name]
            name_clean = sheet_name.strip()

            if name_clean.title() in MONTH_NAMES:
                summary_data = self._parse_summary(ws, name_clean)
                continue

            # Fuzzy-match to schema key (handles trailing spaces & typos like "External Swithes")
            schema_key = self._find_schema_key(name_clean)
            if schema_key is None:
                continue  # Skip truly unknown sheets

            expected_cols = SHEET_SCHEMAS[schema_key]
            rows, issues = self._parse_sheet(ws, schema_key, expected_cols)
            sheets[schema_key] = rows
            validation_issues.extend(issues)

        computed_summary = self._compute_summary(sheets, summary_data)

        return {
            "sheets": sheets,
            "summary": computed_summary,
            "validation_issues": validation_issues,
            "summary_sheet_name": summary_sheet_name,
        }

    @staticmethod
    def _find_schema_key(name: str) -> Optional[str]:
        """Match a workbook sheet name to its SHEET_SCHEMAS key (handles typos/spaces)."""
        # 1. Exact match
        if name in SHEET_SCHEMAS:
            return name
        # 2. Case-insensitive stripped match
        name_l = name.lower()
        for k in SHEET_SCHEMAS:
            if k.lower() == name_l:
                return k
        # 3. First-8-chars prefix match (catches "External Swithes" → "External Switches")
        prefix = name_l[:8]
        for k in SHEET_SCHEMAS:
            if k.lower()[:8] == prefix:
                return k
        return None

    def _parse_sheet(self, ws, sheet_name: str, expected_cols: List[str]) -> Tuple[List[Dict], List[Dict]]:
        issues = []
        rows_out: List[Dict] = []

        # Find header row (first row with content)
        header_row_idx = None
        col_map: Dict[str, int] = {}  # col_name -> 0-based index

        for row_idx, row in enumerate(ws.iter_rows()):
            values = [_cell_value(c) for c in row]
            non_empty = [v for v in values if v]
            if len(non_empty) >= 2:
                header_row_idx = row_idx
                for col_idx, v in enumerate(values):
                    if v and str(v).strip():
                        # Normalise headers: collapse newlines/extra whitespace
                        normalised = " ".join(str(v).split())
                        col_map[normalised] = col_idx
                break

        if header_row_idx is None:
            issues.append({"sheet": sheet_name, "level": "error", "message": "No header row found"})
            return [], issues

        # Check for missing expected columns — use case-insensitive comparison
        # so "S.no" in the real sheet doesn't flag "S.No" as missing, etc.
        col_map_lower = {k.lower(): k for k in col_map}
        missing = [
            c for c in expected_cols
            if c not in col_map and c.lower() not in col_map_lower
        ]
        for m in missing:
            issues.append({
                "sheet": sheet_name,
                "level": "warning",
                "message": f"Expected column not found: '{m}'",
            })

        date_cols = {"End of Sale", "End of Support"}

        # Determine the "hostname" column name for this sheet (used as anchor)
        _hostname_cols = {
            "CIName (DeviceName/Hostname)", "Hostname", "Host Name", "Host",
        }

        # Parse data rows
        rows_iter = list(ws.iter_rows())
        for row in rows_iter[header_row_idx + 1:]:
            values = [_cell_value(c) for c in row]
            # Skip fully empty rows
            if not any(v for v in values if v is not None and str(v).strip()):
                continue

            record: Dict[str, Any] = {}
            for col_name, col_idx in col_map.items():
                if col_idx < len(values):
                    raw = values[col_idx]
                    if col_name in date_cols:
                        record[col_name] = normalize_date(raw)
                    else:
                        record[col_name] = raw if raw is not None else ""
                else:
                    record[col_name] = ""

            # Normalize S.No when present — but don't require it
            sno = record.get("S.No", "")
            if sno is not None and str(sno).strip():
                try:
                    record["S.No"] = int(float(str(sno)))
                except (ValueError, TypeError):
                    pass  # keep as-is

            # Skip rows where every mapped field is blank (header repeat / spacer)
            non_empty_vals = [
                v for k, v in record.items()
                if v is not None and str(v).strip() and k != "S.No"
            ]
            if not non_empty_vals:
                continue

            # Skip rows that look like a repeated header (all values match column names)
            mapped_col_names = {str(c).strip().lower() for c in col_map}
            row_vals_lower = {str(v).strip().lower() for v in record.values() if v}
            if row_vals_lower and row_vals_lower.issubset(mapped_col_names | {""}):
                continue

            rows_out.append(record)

        return rows_out, issues

    def _parse_summary(self, ws, sheet_name: str) -> Dict:
        data = {}
        for row in ws.iter_rows():
            vals = [_cell_value(c) for c in row]
            non_empty = [v for v in vals if v]
            if len(non_empty) >= 2:
                category = str(vals[0]).strip() if vals[0] else ""
                if category:
                    data[category] = {
                        "previous": vals[1] if len(vals) > 1 else None,
                        "current": vals[2] if len(vals) > 2 else None,
                        "next": vals[3] if len(vals) > 3 else None,
                    }
        return data

    def _compute_summary(self, sheets: Dict[str, List[Dict]], prev_summary: Dict) -> Dict:
        counts = {
            "Routers": len(sheets.get("Routers", [])),
            "Routers (F5)": len(sheets.get("Routers (F5)", [])),
            "Routers (Security)": len(sheets.get("Routers (Security)", [])),
            "Switches": len(sheets.get("Switches", [])),
            "External Switches": len(sheets.get("External Switches", [])),
            "Wireless WLC": len(sheets.get("Wireless WLC", [])),
            "Wireless Access Points": len(sheets.get("Wireless Access Points", [])),
            "SDWAN": len(sheets.get("SDWAN", [])),
        }
        total = sum(counts.values())
        counts["Total"] = total
        return {
            "per_sheet": counts,
            "previous_summary": prev_summary,
        }
