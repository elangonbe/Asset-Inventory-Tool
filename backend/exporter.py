"""Excel export engine — inventory, diff report, validation, EOL, and discovery."""

import io
from datetime import datetime
from typing import Any, Dict, List, Optional

import openpyxl
from openpyxl import load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from inventory import SHEET_SCHEMAS, MONTH_NAMES

# ── Style helpers ─────────────────────────────────────────────────────────────

def _header_fill(hex_color: str) -> PatternFill:
    return PatternFill("solid", fgColor=hex_color)

def _font(bold=False, color="000000", size=10):
    return Font(bold=bold, color=color, size=size)

def _thin_border():
    s = Side(style="thin")
    return Border(left=s, right=s, top=s, bottom=s)

def _set_header_row(ws, headers: List[str], fill_hex: str = "1F4E79", row: int = 1):
    fill = _header_fill(fill_hex)
    font = _font(bold=True, color="FFFFFF", size=10)
    for col, h in enumerate(headers, 1):
        cell = ws.cell(row=row, column=col, value=h)
        cell.fill = fill
        cell.font = font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = _thin_border()
    ws.row_dimensions[row].height = 30

def _write_data_row(ws, row_idx: int, values: List[Any], fill_hex: Optional[str] = None):
    fill = _header_fill(fill_hex) if fill_hex else None
    for col, v in enumerate(values, 1):
        cell = ws.cell(row=row_idx, column=col, value=v)
        if fill:
            cell.fill = fill
        cell.border = _thin_border()
        cell.alignment = Alignment(vertical="center", wrap_text=False)

def _auto_width(ws, min_w=8, max_w=40):
    for col in ws.columns:
        width = min_w
        for cell in col:
            if cell.value:
                width = max(width, min(max_w, len(str(cell.value)) + 2))
        ws.column_dimensions[get_column_letter(col[0].column)].width = width

def _freeze_header(ws):
    ws.freeze_panes = "A2"


# ── Inventory Export ──────────────────────────────────────────────────────────

class ExportEngine:
    def generate_inventory(
        self,
        original_workbook_bytes: bytes,
        new_sheets: Dict[str, List[Dict]],
        month: str,
        year: int,
        rfcs: List[Dict],
        old_summary: Optional[Dict] = None,
    ) -> bytes:
        """Generate updated Excel workbook preserving original formatting."""
        wb = load_workbook(io.BytesIO(original_workbook_bytes), data_only=True)

        # ── Build fuzzy sheet-name map (handles trailing spaces & typos) ──────
        # Maps our schema key → actual workbook sheet name
        def _find_wb_sheet(schema_name: str) -> Optional[str]:
            schema_norm = schema_name.strip().lower()
            # 1. Exact match
            if schema_name in wb.sheetnames:
                return schema_name
            # 2. Strip both sides
            for n in wb.sheetnames:
                if n.strip() == schema_name.strip():
                    return n
            # 3. Case-insensitive stripped match
            for n in wb.sheetnames:
                if n.strip().lower() == schema_norm:
                    return n
            # 4. Prefix match (handles "External Swithes" vs "External Switches")
            for n in wb.sheetnames:
                if n.strip().lower().startswith(schema_norm[:8]):
                    return n
            return None

        for sheet_name, rows in new_sheets.items():
            actual_name = _find_wb_sheet(sheet_name)
            if actual_name is None:
                wb.create_sheet(sheet_name)
                actual_name = sheet_name
            ws = wb[actual_name]

            expected_cols = SHEET_SCHEMAS.get(sheet_name, [])
            if not expected_cols:
                continue

            # Find header row and copy its style
            header_row_idx = 1
            header_styles = {}
            for r_idx, row in enumerate(ws.iter_rows(), 1):
                non_empty = [c for c in row if c.value]
                if len(non_empty) >= 2:
                    header_row_idx = r_idx
                    for c in row:
                        if c.value:
                            header_styles[" ".join(str(c.value).split())] = {
                                "font": c.font.copy() if c.font else None,
                                "fill": c.fill.copy() if c.fill else None,
                                "alignment": c.alignment.copy() if c.alignment else None,
                            }
                    break

            # Unmerge any merged regions that overlap the data area, then clear
            data_start = header_row_idx + 1
            merged_ranges = list(ws.merged_cells.ranges)
            for mr in merged_ranges:
                if mr.max_row >= data_start:
                    ws.unmerge_cells(str(mr))

            max_row = ws.max_row
            for r in range(data_start, max_row + 2):
                for c in range(1, ws.max_column + 2):
                    try:
                        ws.cell(row=r, column=c).value = None
                    except AttributeError:
                        pass  # skip any remaining merged-cell anchors

            # Find column positions from header row
            # Normalise header text the same way the parser does (collapse whitespace/newlines)
            col_positions: Dict[str, int] = {}
            for cell in ws[header_row_idx]:
                if cell.value:
                    normalised = " ".join(str(cell.value).split())
                    col_positions[normalised] = cell.column

            # Build a case-insensitive lookup from col_positions keys → row_data keys.
            # Use every row's keys, not only rows[0]. Newly added RFC rows can sort
            # to the top and may be sparse, which otherwise makes a whole sheet export blank.
            col_key_map: Dict[str, str] = {}  # col_position_key -> row_data key
            if rows:
                available_keys = []
                seen_keys = set()
                for row_data in rows:
                    for key in row_data.keys():
                        if key not in seen_keys:
                            seen_keys.add(key)
                            available_keys.append(key)
                for col_name in col_positions:
                    # 1. Exact match
                    if col_name in seen_keys:
                        col_key_map[col_name] = col_name
                    else:
                        # 2. Case-insensitive match
                        col_lower = col_name.lower()
                        match = next((k for k in available_keys if k.lower() == col_lower), None)
                        col_key_map[col_name] = match  # None if truly missing

            # Write new data rows
            sno_col_name = next(
                (c for c in col_positions if c.lower() in ("s.no", "s.no.")), None
            )
            for row_i, row_data in enumerate(rows, start=header_row_idx + 1):
                auto_sno = row_i - header_row_idx
                
                # Apply alternate row colors (light gray/blue) for readability
                is_even = auto_sno % 2 == 0
                row_fill = PatternFill("solid", fgColor="F5F7FA") if is_even else PatternFill("solid", fgColor="FFFFFF")

                for col_name, col_idx in col_positions.items():
                    # S.No: always use the pre-computed renumbered value
                    if col_name == sno_col_name:
                        value = row_data.get("S.No") or row_data.get("S.no") or auto_sno
                    else:
                        row_key = col_key_map.get(col_name, col_name)
                        value = row_data.get(row_key, "") if row_key else ""
                    
                    cell = ws.cell(row=row_i, column=col_idx, value=value if value != "" else None)
                    
                    # Apply styles to ensure format is identical and clean
                    cell.border = _thin_border()
                    cell.fill = row_fill
                    
                    # Determine alignment based on column name or content type
                    col_lower = str(col_name).lower()
                    if col_lower in ("s.no", "s.no.", "ip address", "ip", "vlan", "port"):
                        align = "center"
                    else:
                        align = "left"
                        
                    cell.alignment = Alignment(horizontal=align, vertical="center", wrap_text=False)

        # ── Update summary tab ────────────────────────────────────────────────
        summary_tab = None
        for name in wb.sheetnames:
            if name.strip().title() in MONTH_NAMES:
                summary_tab = name
                break

        old_summary_title = None  # captured before rename — used to fix chart refs later
        if summary_tab:
            ws_sum = wb[summary_tab]
            old_summary_title = ws_sum.title  # e.g. "April " — keep BEFORE rename

            # Actual row counts from new_sheets (schema keys)
            counts = {s: len(r) for s, r in new_sheets.items()}

            # Combined category counts matching the real summary row labels
            def _category_count(label: str) -> int:
                lbl = label.strip().lower()
                if "f5" in lbl or "vpn" in lbl or "nas" in lbl or "firewall" in lbl:
                    # "Routers (F5,VPN Firewall , NAS )" → F5 + Security + Routers
                    return (counts.get("Routers", 0)
                            + counts.get("Routers (F5)", 0)
                            + counts.get("Routers (Security)", 0))
                elif "wireless" in lbl:
                    # "Wireless ( WLCs and Access points)"
                    return (counts.get("Wireless WLC", 0)
                            + counts.get("Wireless Access Points", 0))
                elif "switch" in lbl:
                    # "Switches " → Switches + External Switches (+ typo variant)
                    return (counts.get("Switches", 0)
                            + counts.get("External Switches", 0)
                            + counts.get("External Swithes", 0))
                elif "sdwan" in lbl or "silver" in lbl:
                    return counts.get("SDWAN", 0)
                return 0

            # Find the header row (contains "Month" as a label)
            header_row_idx = None
            label_col = None   # column index of the category-label column (B)
            data_col_c = None  # oldest month column
            data_col_d = None  # middle month column
            data_col_e = None  # current month column

            for r_idx, row in enumerate(ws_sum.iter_rows(), 1):
                for cell in row:
                    if cell.value == "Month":
                        header_row_idx = r_idx
                        label_col = cell.column          # e.g. 2 (column B)
                        data_col_c = cell.column + 1     # e.g. 3 (column C)
                        data_col_d = cell.column + 2     # e.g. 4 (column D)
                        data_col_e = cell.column + 3     # e.g. 5 (column E)
                        break
                if header_row_idx:
                    break

            if header_row_idx and label_col:
                # ── Update title (find cell containing "Network Asset") ────────
                for row in ws_sum.iter_rows(max_row=header_row_idx - 1):
                    for cell in row:
                        if isinstance(cell.value, str) and "network asset" in cell.value.lower():
                            cell.value = f"Kellanova Network Asset -  {month} {year}"

                # ── Shift month-date header: C←D, D←E, E=new month ───────────
                d_date = ws_sum.cell(header_row_idx, data_col_d).value
                e_date = ws_sum.cell(header_row_idx, data_col_e).value
                ws_sum.cell(header_row_idx, data_col_c).value = d_date
                ws_sum.cell(header_row_idx, data_col_d).value = e_date
                month_num = MONTH_NAMES.index(month) + 1 if month in MONTH_NAMES else 1
                ws_sum.cell(header_row_idx, data_col_e).value = datetime(year, month_num, 1)

                # ── Update data rows: shift C←D, D←E, E=new count ────────────
                total_new = 0
                for r_idx in range(header_row_idx + 1, ws_sum.max_row + 1):
                    label_cell = ws_sum.cell(r_idx, label_col)
                    label = str(label_cell.value or "").strip()
                    if not label:
                        continue

                    d_val = ws_sum.cell(r_idx, data_col_d).value
                    e_val = ws_sum.cell(r_idx, data_col_e).value

                    # Shift columns left
                    ws_sum.cell(r_idx, data_col_c).value = d_val
                    ws_sum.cell(r_idx, data_col_d).value = e_val

                    if label.lower() == "total":
                        ws_sum.cell(r_idx, data_col_e).value = total_new
                    else:
                        new_count = _category_count(label)
                        ws_sum.cell(r_idx, data_col_e).value = new_count
                        total_new += new_count

                # ── Rename the sheet tab (after data is written) ──────────────
                ws_sum.title = month

        # ── Fix chart series refs + clear stale caches ────────────────────────
        # openpyxl does NOT update chart formula references when a sheet is
        # renamed.  If the summary tab was "April " and we renamed it to "May",
        # every chart series still points to 'April '!$C$...  With the stale
        # numCache cleared those refs resolve to nothing and the chart vanishes.
        # Fix: walk every chart series, replace the old sheet name in the ref
        # string, THEN clear the cache so Excel reads from the corrected live refs.
        for ws_any in wb.worksheets:
            for chart in ws_any._charts:
                try:
                    for series in chart.series:
                        for ref_holder in (
                            getattr(series, 'val', None),
                            getattr(series, 'cat', None),
                        ):
                            if not ref_holder:
                                continue
                            for ref_attr in ('numRef', 'strRef'):
                                ref_obj = getattr(ref_holder, ref_attr, None)
                                if not ref_obj:
                                    continue
                                # ── Fix formula reference ──────────────────
                                if hasattr(ref_obj, 'ref') and ref_obj.ref and old_summary_title:
                                    # Replace quoted form: 'April '!  →  'May'!
                                    ref_obj.ref = ref_obj.ref.replace(
                                        f"'{old_summary_title}'!", f"'{month}'!"
                                    )
                                    # Also unquoted form: April! → May!  (rare but possible)
                                    ref_obj.ref = ref_obj.ref.replace(
                                        f"{old_summary_title}!", f"{month}!"
                                    )
                                # ── Clear stale cache so Excel recalculates ─
                                for cache_attr in ('numCache', 'strCache'):
                                    if hasattr(ref_obj, cache_attr):
                                        setattr(ref_obj, cache_attr, None)
                except Exception:
                    pass  # never break the export over chart introspection

        out = io.BytesIO()
        wb.save(out)
        return out.getvalue()

    # ── Diff / Change Report ──────────────────────────────────────────────────

    def export_diff_report(self, diff: Dict, month: str, year: int) -> bytes:
        wb = openpyxl.Workbook()
        wb.remove(wb.active)

        GREEN = "C6EFCE"
        RED = "FFC7CE"
        YELLOW = "FFEB9C"

        summary_ws = wb.create_sheet("Summary")
        _set_header_row(summary_ws, ["Category", "Added", "Removed", "Modified", "Net Change"], "1F4E79")
        r = 2
        for sheet_name, data in diff.get("sheets", {}).items():
            summary_ws.cell(r, 1, sheet_name)
            summary_ws.cell(r, 2, len(data.get("adds", [])))
            summary_ws.cell(r, 3, len(data.get("removes", [])))
            summary_ws.cell(r, 4, len(data.get("modifies", [])))
            cc = diff.get("count_changes", {}).get(sheet_name, {})
            summary_ws.cell(r, 5, cc.get("delta", 0))
            r += 1
        _auto_width(summary_ws)

        for sheet_name, data in diff.get("sheets", {}).items():
            adds = data.get("adds", [])
            removes = data.get("removes", [])
            modifies = data.get("modifies", [])

            if not (adds or removes or modifies):
                continue

            # Truncate sheet name for Excel limit
            ws_name = sheet_name[:28] + " Δ" if len(sheet_name) > 28 else sheet_name + " Δ"
            ws = wb.create_sheet(ws_name)

            # Build column list from schema or from data
            cols = SHEET_SCHEMAS.get(sheet_name, [])
            if not cols and adds:
                cols = [k for k in adds[0].keys() if not k.startswith("_")]
            cols_with_rfc = cols + ["RFC Number", "Change Type"]
            _set_header_row(ws, cols_with_rfc, "1F4E79")
            _freeze_header(ws)

            row_i = 2
            for device in adds:
                vals = [device.get(c, "") for c in cols] + [device.get("_rfc", ""), "ADD"]
                _write_data_row(ws, row_i, vals, GREEN)
                row_i += 1
            for device in removes:
                vals = [device.get(c, "") for c in cols] + [device.get("_rfc", ""), "REMOVE"]
                _write_data_row(ws, row_i, vals, RED)
                row_i += 1
            for change in modifies:
                after = change.get("after", {})
                vals = [after.get(c, "") for c in cols] + [change.get("_rfc", ""), "MODIFY"]
                _write_data_row(ws, row_i, vals, YELLOW)
                row_i += 1

            _auto_width(ws)

        out = io.BytesIO()
        wb.save(out)
        return out.getvalue()

    # ── Validation Report ─────────────────────────────────────────────────────

    def export_validation_report(self, results: Dict, month: str, year: int) -> bytes:
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Validation Report"

        summary = results.get("summary", {})
        ws["A1"] = f"Kellanova Inventory Validation Report — {month} {year}"
        ws["A1"].font = _font(bold=True, size=14)
        ws["A2"] = f"Generated: {datetime.now().strftime('%d-%b-%Y %H:%M')}"
        ws["A3"] = f"✅ Passed: {summary.get('passed', 0)}   ⚠️ Warnings: {summary.get('warnings', 0)}   ❌ Errors: {summary.get('errors', 0)}"

        headers = ["Level", "Sheet", "Row", "Message"]
        _set_header_row(ws, headers, "1F4E79", row=5)
        _freeze_header(ws)

        r = 6
        for item in results.get("errors", []):
            _write_data_row(ws, r, ["ERROR", item["sheet"], item["row"], item["message"]], "FFC7CE")
            r += 1
        for item in results.get("warnings", []):
            _write_data_row(ws, r, ["WARNING", item["sheet"], item["row"], item["message"]], "FFEB9C")
            r += 1
        for msg in results.get("passed", []):
            _write_data_row(ws, r, ["PASS", "—", "—", msg], "C6EFCE")
            r += 1

        _auto_width(ws)
        out = io.BytesIO()
        wb.save(out)
        return out.getvalue()

    # ── EOL Report ────────────────────────────────────────────────────────────

    def export_eol_report(self, analysis: Dict, month: str, year: int) -> bytes:
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "EOL Summary"

        summary = analysis.get("summary", {})
        ws["A1"] = f"Kellanova EOL/EOS Report — {month} {year}"
        ws["A1"].font = _font(bold=True, size=14)
        ws["A2"] = f"Generated: {datetime.now().strftime('%d-%b-%Y %H:%M')}"

        cols = ["Hostname", "Region", "Device Type", "Model", "EOS Date", "EOS Status"]
        _set_header_row(ws, cols, "1F4E79", row=4)

        STATUS_FILL = {
            "expired": "FFC7CE",
            "warning_6m": "FFAB00",
            "warning_12m": "FFEB9C",
            "ok": "C6EFCE",
            "not_announced": "DDDDDD",
        }

        r = 5
        for device in sorted(analysis.get("all_devices", []), key=lambda x: (x.get("eos_status", ""), x.get("region", ""))):
            status = device.get("eos_status", "ok")
            fill = STATUS_FILL.get(status, "FFFFFF")
            label = {
                "expired": "Expired",
                "warning_6m": "EOS within 6 months",
                "warning_12m": "EOS within 12 months",
                "ok": "OK",
                "not_announced": "Not Announced",
            }.get(status, status)
            vals = [
                device.get("hostname", ""),
                device.get("region", ""),
                device.get("sheet", ""),
                device.get("model", ""),
                device.get("eos_date", ""),
                label,
            ]
            _write_data_row(ws, r, vals, fill)
            r += 1

        _auto_width(ws)
        out = io.BytesIO()
        wb.save(out)
        return out.getvalue()

    # ── Discovery Report ──────────────────────────────────────────────────────

    def export_discovery_report(self, session: Dict, date_str: str) -> bytes:
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Discovery Results"

        ws["A1"] = f"Kellanova Discovery Report — {date_str}"
        ws["A1"].font = _font(bold=True, size=14)

        cols = ["IP", "Hostname", "Device Type", "Target Sheet", "Model Name", "Model ID",
                "Serial Number", "OEM", "IOS Version", "Status", "Error", "Neighbors Found"]
        _set_header_row(ws, cols, "1F4E79", row=3)

        STATUS_FILL = {"success": "C6EFCE", "warning": "FFEB9C", "failed": "FFC7CE", "in_progress": "DDDDDD", "pending": "FFFFFF"}

        r = 4
        neighbor_rows = []
        for device in session.get("results", []):
            fill = STATUS_FILL.get(device.get("status", ""), "FFFFFF")
            vals = [
                device.get("ip", ""),
                device.get("hostname", ""),
                device.get("device_type", ""),
                device.get("target_sheet", ""),
                device.get("model_name", ""),
                device.get("model_id", ""),
                device.get("serial_number", ""),
                device.get("oem", ""),
                device.get("ios_version", ""),
                device.get("status", "").upper(),
                device.get("error_message", ""),
                len(device.get("neighbors", [])),
            ]
            _write_data_row(ws, r, vals, fill)
            r += 1
            for n in device.get("neighbors", []):
                neighbor_rows.append({**n, "source_device_ip": device.get("ip", "")})

        _auto_width(ws)

        # Neighbors sheet
        ws2 = wb.create_sheet("CDP-LLDP Neighbors")
        n_cols = ["Source Device IP", "Neighbor Hostname", "Neighbor IP", "Category", "Local Interface", "Remote Interface", "Platform", "Source"]
        _set_header_row(ws2, n_cols, "1F4E79")
        for nr_i, n in enumerate(neighbor_rows, 2):
            vals = [
                n.get("source_device_ip", ""),
                n.get("hostname", ""),
                n.get("ip", ""),
                n.get("device_category", ""),
                n.get("local_interface", ""),
                n.get("remote_interface", ""),
                n.get("platform", ""),
                n.get("source", ""),
            ]
            _write_data_row(ws2, nr_i, vals)
        _auto_width(ws2)

        out = io.BytesIO()
        wb.save(out)
        return out.getvalue()
