"""EOL / EOS analysis engine."""

from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

TODAY = datetime.today()
SIX_MONTHS = TODAY + timedelta(days=183)
TWELVE_MONTHS = TODAY + timedelta(days=365)


def _parse_date(value: Any):
    if not value or str(value).strip().lower() in ("not announced", "n/a", "na", "-", ""):
        return None
    s = str(value).strip()
    for fmt in ("%d-%b-%Y", "%d/%m/%Y", "%m/%d/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    return None


def _eos_status(eos_date) -> str:
    """Return 'expired' | 'warning_6m' | 'warning_12m' | 'ok' | 'not_announced'."""
    if eos_date is None:
        return "not_announced"
    if eos_date < TODAY:
        return "expired"
    if eos_date <= SIX_MONTHS:
        return "warning_6m"
    if eos_date <= TWELVE_MONTHS:
        return "warning_12m"
    return "ok"


class EOLAnalyzer:
    def analyze(self, sheets: Dict[str, List[Dict]]) -> Dict:
        all_devices: List[Dict] = []
        by_region: Dict[str, Dict] = {}
        by_device_type: Dict[str, Dict] = {}
        summary = {"expired": 0, "warning_6m": 0, "warning_12m": 0, "ok": 0, "not_announced": 0}

        for sheet_name, rows in sheets.items():
            for row in rows:
                hostname = (
                    str(row.get("CIName (DeviceName/Hostname)", "") or "")
                    or str(row.get("Hostname", "") or "")
                    or str(row.get("Host Name", "") or "")
                )
                region = str(row.get("Region", "") or "")
                model = str(row.get("Model name", "") or row.get("Model Name", "") or row.get("Appliance Model", "") or "")
                eos_raw = row.get("End of Support", "")
                eos_date = _parse_date(eos_raw)
                status = _eos_status(eos_date)

                device_entry = {
                    "hostname": hostname,
                    "region": region,
                    "sheet": sheet_name,
                    "model": model,
                    "eos_raw": eos_raw,
                    "eos_status": status,
                    "eos_date": eos_date.strftime("%d-%b-%Y") if eos_date else "Not Announced",
                }
                all_devices.append(device_entry)
                summary[status] = summary.get(status, 0) + 1

                # By region
                if region not in by_region:
                    by_region[region] = {"expired": [], "warning_6m": [], "warning_12m": [], "ok": [], "not_announced": []}
                by_region[region][status].append(device_entry)

                # By device type (sheet)
                if sheet_name not in by_device_type:
                    by_device_type[sheet_name] = {"expired": [], "warning_6m": [], "warning_12m": [], "ok": [], "not_announced": []}
                by_device_type[sheet_name][status].append(device_entry)

        return {
            "summary": summary,
            "all_devices": all_devices,
            "by_region": by_region,
            "by_device_type": by_device_type,
        }
