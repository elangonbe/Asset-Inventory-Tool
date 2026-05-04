"""Inventory validation engine — errors, warnings, and pass checks."""

import re
from datetime import datetime
from typing import Any, Dict, List, Optional


VALID_REGIONS = {"KNA", "KEU", "KAP", "KLA", "MENAT"}
TODAY = datetime.today()

_IPV4_RE = re.compile(r"^(\d{1,3}\.){3}\d{1,3}$")


def _is_valid_ipv4(ip: str) -> bool:
    if not _IPV4_RE.match(ip):
        return False
    parts = ip.split(".")
    return all(0 <= int(p) <= 255 for p in parts)


def _parse_date(value: Any) -> Optional[datetime]:
    if not value or str(value).strip().lower() in ("not announced", "n/a", "na", "-", ""):
        return None
    s = str(value).strip()
    for fmt in ("%d-%b-%Y", "%d/%m/%Y", "%m/%d/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    return None


class InventoryValidator:
    def validate(self, sheets: Dict[str, List[Dict]]) -> Dict:
        errors: List[Dict] = []
        warnings: List[Dict] = []
        passed: List[str] = []

        # Collect global sets for cross-sheet duplicate checks
        all_ips: Dict[str, str] = {}         # ip -> "sheet:hostname"
        all_hostnames: Dict[str, str] = {}   # hostname -> "sheet"
        all_serials: Dict[str, str] = {}     # serial -> "sheet:hostname"

        ip_check_clean = True
        hostname_check_clean = True
        serial_check_clean = True

        for sheet_name, rows in sheets.items():
            for row in rows:
                sno = row.get("S.No", "?")
                loc = f"{sheet_name} row {sno}"

                # ── IP field name varies per sheet ─────────────────────────────
                ip = str(row.get("Primary IP Address", "") or row.get("IP Address", "") or row.get("IP Address/Mask", "")).strip()
                hostname = str(
                    row.get("CIName (DeviceName/Hostname)", "")
                    or row.get("Hostname", "")
                    or row.get("Host Name", "")
                ).strip()
                serial = str(
                    row.get("Serial number", "")
                    or row.get("Serial Number", "")
                ).strip()
                region = str(row.get("Region", "")).strip().upper()

                # Missing mandatory fields
                if not hostname:
                    errors.append({"sheet": sheet_name, "row": sno, "level": "error",
                                   "message": "Missing mandatory field: Hostname/CIName"})
                if sheet_name != "Routers (F5)" and not ip:
                    errors.append({"sheet": sheet_name, "row": sno, "level": "error",
                                   "message": "Missing mandatory field: IP Address"})
                if sheet_name not in ("Routers (F5)", "External Switches") and not serial:
                    errors.append({"sheet": sheet_name, "row": sno, "level": "error",
                                   "message": "Missing mandatory field: Serial Number"})
                if sheet_name not in ("Routers (F5)", "SDWAN") and not region:
                    errors.append({"sheet": sheet_name, "row": sno, "level": "error",
                                   "message": "Missing mandatory field: Region"})

                # Invalid IPv4
                if ip and "/" not in ip:  # skip CIDR notation for SDWAN
                    if not _is_valid_ipv4(ip):
                        errors.append({"sheet": sheet_name, "row": sno, "level": "error",
                                       "message": f"Invalid IPv4 format: '{ip}'"})

                # Duplicate IP
                if ip and ip not in ("", "0.0.0.0"):
                    if ip in all_ips:
                        errors.append({"sheet": sheet_name, "row": sno, "level": "error",
                                       "message": f"Duplicate IP '{ip}' (also in {all_ips[ip]})"})
                        ip_check_clean = False
                    else:
                        all_ips[ip] = loc

                # Duplicate hostname
                if hostname:
                    key = hostname.upper()
                    if key in all_hostnames:
                        errors.append({"sheet": sheet_name, "row": sno, "level": "error",
                                       "message": f"Duplicate hostname '{hostname}' (also in {all_hostnames[key]})"})
                        hostname_check_clean = False
                    else:
                        all_hostnames[key] = loc

                # Duplicate serial
                if serial and serial.upper() not in ("", "N/A", "NA"):
                    if serial in all_serials:
                        errors.append({"sheet": sheet_name, "row": sno, "level": "error",
                                       "message": f"Duplicate serial '{serial}' (also in {all_serials[serial]})"})
                        serial_check_clean = False
                    else:
                        all_serials[serial] = loc

                # Region not in valid list
                if region and region not in VALID_REGIONS:
                    warnings.append({"sheet": sheet_name, "row": sno, "level": "warning",
                                     "message": f"Region '{region}' not in [KNA, KEU, KAP, KLA, MENAT]"})

                # EOS past today
                eos_raw = row.get("End of Support", "")
                eos_date = _parse_date(eos_raw)
                if eos_date and eos_date < TODAY:
                    warnings.append({"sheet": sheet_name, "row": sno, "level": "warning",
                                     "message": f"End of Support already past ({eos_raw}) for '{hostname}'"})

                # Model ID blank for sheets that require it
                if sheet_name in ("Switches", "Routers", "Wireless WLC", "Routers (Security)"):
                    model_id = str(row.get("Model ID", "")).strip()
                    if not model_id:
                        warnings.append({"sheet": sheet_name, "row": sno, "level": "warning",
                                         "message": f"Model ID is blank for '{hostname}'"})

                # AP Type blank for WAP sheet
                if sheet_name == "Wireless Access Points":
                    ap_type = str(row.get("AP Type (Indoor/Outdoor)", "")).strip()
                    if not ap_type:
                        warnings.append({"sheet": sheet_name, "row": sno, "level": "warning",
                                         "message": f"AP Type (Indoor/Outdoor) is blank for '{hostname}'"})

                # RFC traceability check (if _rfc field exists and is empty)
                if "_rfc" in row and not row["_rfc"]:
                    warnings.append({"sheet": sheet_name, "row": sno, "level": "warning",
                                     "message": f"Change has no RFC number for '{hostname}'"})

        # Passed checks
        if ip_check_clean:
            passed.append("No duplicate IP addresses found")
        if hostname_check_clean:
            passed.append("No duplicate hostnames found")
        if serial_check_clean:
            passed.append("No duplicate serial numbers found")
        if not errors:
            passed.append("All mandatory fields present")

        return {
            "errors": errors,
            "warnings": warnings,
            "passed": passed,
            "summary": {
                "errors": len(errors),
                "warnings": len(warnings),
                "passed": len(passed),
            },
        }
