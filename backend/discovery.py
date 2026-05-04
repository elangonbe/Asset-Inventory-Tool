"""SSH Auto-Discovery Engine using Netmiko."""

import re
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Dict, List, Optional

from cdp_lldp_parser import (
    NeighborDevice,
    detect_ap_type,
    parse_ap_summary,
    parse_cdp_neighbors_detail,
    parse_lldp_neighbors_detail,
)

# ── Data classes ──────────────────────────────────────────────────────────────

@dataclass
class SSHCredentials:
    username: str
    password: str
    secret: str = ""


@dataclass
class DeviceTarget:
    ip: str
    device_type: str   # cisco_ios | cisco_xe | cisco_nxos | aruba_aoscx | aruba_os
    target_sheet: str  # Routers | Switches | Wireless WLC | Wireless Access Points | SDWAN | Routers (Security)


@dataclass
class NeighborResult:
    hostname: str
    ip: Optional[str]
    device_category: str
    local_interface: str
    remote_interface: str
    platform: Optional[str]
    capabilities: Optional[str]
    source: str
    source_device_ip: str


@dataclass
class DeviceResult:
    ip: str
    status: str = "pending"         # pending | in_progress | success | warning | failed
    hostname: Optional[str] = None
    device_type: str = ""
    target_sheet: str = ""
    model_name: Optional[str] = None
    model_id: Optional[str] = None
    serial_number: Optional[str] = None
    oem: Optional[str] = None
    ios_version: Optional[str] = None
    error_message: Optional[str] = None
    neighbors: List[NeighborResult] = field(default_factory=list)
    # Location context (batch-level, overridable per device)
    region: str = ""
    location: str = ""
    location_type: str = ""
    site_name: str = ""
    # Discovered AP rows (from WLC show ap summary)
    ap_rows: List[Dict] = field(default_factory=list)

    def to_dict(self) -> Dict:
        return {
            "ip": self.ip,
            "status": self.status,
            "hostname": self.hostname,
            "device_type": self.device_type,
            "target_sheet": self.target_sheet,
            "model_name": self.model_name,
            "model_id": self.model_id,
            "serial_number": self.serial_number,
            "oem": self.oem,
            "ios_version": self.ios_version,
            "error_message": self.error_message,
            "neighbors": [
                {
                    "hostname": n.hostname,
                    "ip": n.ip,
                    "device_category": n.device_category,
                    "local_interface": n.local_interface,
                    "remote_interface": n.remote_interface,
                    "platform": n.platform,
                    "capabilities": n.capabilities,
                    "source": n.source,
                    "source_device_ip": n.source_device_ip,
                }
                for n in self.neighbors
            ],
            "region": self.region,
            "location": self.location,
            "location_type": self.location_type,
            "site_name": self.site_name,
            "ap_rows": self.ap_rows,
        }


class DiscoverySession:
    def __init__(self, session_id: str, targets: List[DeviceTarget]):
        self.session_id = session_id
        self.status = "running"   # running | completed | cancelled
        self.results: Dict[str, DeviceResult] = {t.ip: DeviceResult(ip=t.ip, device_type=t.device_type, target_sheet=t.target_sheet) for t in targets}
        self.total = len(targets)
        self.completed = 0
        self.started_at = datetime.utcnow().isoformat()
        self.completed_at: Optional[str] = None
        self._cancelled = False
        self._lock = threading.Lock()

    def cancel(self):
        self._cancelled = True
        self.status = "cancelled"

    def is_cancelled(self) -> bool:
        return self._cancelled

    def mark_device_started(self, ip: str):
        with self._lock:
            if ip in self.results:
                self.results[ip].status = "in_progress"

    def update_device(self, ip: str, result: DeviceResult):
        with self._lock:
            self.results[ip] = result
            self.completed += 1
            if self.completed >= self.total:
                self.status = "completed"
                self.completed_at = datetime.utcnow().isoformat()

    def update_device_fields(self, ip: str, updates: Dict):
        with self._lock:
            if ip in self.results:
                r = self.results[ip]
                for k, v in updates.items():
                    if hasattr(r, k):
                        setattr(r, k, v)

    def to_dict(self) -> Dict:
        results_list = [r.to_dict() for r in self.results.values()]
        success = sum(1 for r in results_list if r["status"] == "success")
        warning = sum(1 for r in results_list if r["status"] == "warning")
        failed = sum(1 for r in results_list if r["status"] == "failed")
        total_neighbors = sum(len(r["neighbors"]) for r in results_list)
        return {
            "session_id": self.session_id,
            "status": self.status,
            "total": self.total,
            "completed": self.completed,
            "success": success,
            "warning": warning,
            "failed": failed,
            "total_neighbors": total_neighbors,
            "started_at": self.started_at,
            "completed_at": self.completed_at,
            "results": results_list,
        }


# ── SSH command runners ────────────────────────────────────────────────────────

def _safe_send(conn, command: str, timeout: int = 30) -> str:
    try:
        return conn.send_command(command, read_timeout=timeout)
    except Exception:
        return ""


def _parse_show_version_ios(output: str) -> Dict:
    data = {}
    m = re.search(r"^(\S+)\s+uptime", output, re.MULTILINE)
    if m:
        data["hostname"] = m.group(1)

    m = re.search(r"Cisco IOS(?:-XE)? Software.*?Version\s+([\S]+)", output, re.DOTALL)
    if m:
        data["ios_version"] = m.group(1).rstrip(",")

    # Model from "Cisco ..... (revision ...) with"
    m = re.search(r"cisco\s+([\w-]+)\s+(?:chassis|processor|)\s*\(", output, re.IGNORECASE)
    if m:
        data["model_name"] = m.group(1)

    m = re.search(r"Processor board ID\s+(\S+)", output, re.IGNORECASE)
    if m:
        data["serial_number"] = m.group(1).strip()

    return data


def _parse_show_inventory(output: str) -> Dict:
    """Extract chassis PID and serial from show inventory."""
    data = {}
    # Find the first CHASSIS or first PID/SN block
    # Pattern: NAME: "...", DESCR: "..."
    #          PID: ..., VID: ..., SN: ...
    blocks = re.split(r'NAME:', output)
    for block in blocks[1:]:
        descr_match = re.search(r'DESCR:\s*"([^"]+)"', block)
        pid_match = re.search(r'PID:\s*(\S+)', block)
        sn_match = re.search(r'SN:\s*(\S+)', block)
        if descr_match and ("chassis" in descr_match.group(1).lower() or blocks.index(block) == 1):
            if pid_match and pid_match.group(1) not in ("", "N/A"):
                data["model_id"] = pid_match.group(1)
            if sn_match and sn_match.group(1) not in ("", "N/A"):
                data["serial_number"] = sn_match.group(1)
            break
        elif pid_match and not data.get("model_id"):
            data["model_id"] = pid_match.group(1)
            if sn_match:
                data["serial_number"] = sn_match.group(1)

    return data


def _parse_show_version_nxos(output: str) -> Dict:
    data = {}
    m = re.search(r"Device name:\s*(\S+)", output, re.IGNORECASE)
    if m:
        data["hostname"] = m.group(1)
    m = re.search(r"NXOS:\s*version\s+(\S+)", output, re.IGNORECASE)
    if not m:
        m = re.search(r"system:\s+version\s+(\S+)", output, re.IGNORECASE)
    if m:
        data["ios_version"] = m.group(1)
    m = re.search(r"cisco\s+(Nexus[\s\w-]+)\s+Chassis", output, re.IGNORECASE)
    if m:
        data["model_name"] = m.group(1).strip()
    m = re.search(r"Processor Board ID\s+(\S+)", output, re.IGNORECASE)
    if m:
        data["serial_number"] = m.group(1)
    return data


def _parse_show_system_aoscx(output: str) -> Dict:
    data = {}
    m = re.search(r"Hostname\s*:\s*(\S+)", output, re.IGNORECASE)
    if m:
        data["hostname"] = m.group(1)
    m = re.search(r"Platform\s*:\s*(.+)", output, re.IGNORECASE)
    if m:
        data["model_name"] = m.group(1).strip()
    m = re.search(r"Serial Number\s*:\s*(\S+)", output, re.IGNORECASE)
    if m:
        data["serial_number"] = m.group(1)
    return data


def _normalize_oem(device_type: str) -> str:
    if "aruba" in device_type.lower():
        return "Aruba"
    return "Cisco"


# ── Main discovery engine ─────────────────────────────────────────────────────

class DiscoveryEngine:
    def create_session(
        self,
        session_id: str,
        targets: List[DeviceTarget],
        credentials: SSHCredentials,
        location_context: Dict,
        ssh_port: int = 22,
        timeout: int = 30,
        max_threads: int = 10,
        jump_host: Optional[str] = None,
    ) -> DiscoverySession:
        session = DiscoverySession(session_id=session_id, targets=targets)
        # Store config on session for background task access
        session._credentials = credentials
        session._location_context = location_context
        session._ssh_port = ssh_port
        session._timeout = timeout
        session._max_threads = max_threads
        session._jump_host = jump_host

        # Pre-fill location context for all devices
        for ip, result in session.results.items():
            result.region = location_context.get("region", "")
            result.location = location_context.get("location", "")
            result.location_type = location_context.get("location_type", "")
            result.site_name = location_context.get("site_name", "")

        return session

    def run_discovery(self, session: DiscoverySession, sessions_store: Dict):
        """Background task: run SSH discovery in parallel."""
        targets = list(session.results.values())
        creds = session._credentials
        max_threads = session._max_threads

        with ThreadPoolExecutor(max_workers=max_threads) as executor:
            futures = {
                executor.submit(self._discover_device, session, t, creds): t.ip
                for t in targets
            }
            for future in as_completed(futures):
                ip = futures[future]
                if session.is_cancelled():
                    break
                try:
                    result = future.result()
                except Exception as e:
                    result = session.results.get(ip, DeviceResult(ip=ip))
                    result.status = "failed"
                    result.error_message = str(e)
                session.update_device(ip, result)

        if not session.is_cancelled():
            session.status = "completed"
            session.completed_at = datetime.utcnow().isoformat()

    def _discover_device(self, session: DiscoverySession, device: DeviceResult, creds: SSHCredentials) -> DeviceResult:
        session.mark_device_started(device.ip)

        try:
            from netmiko import ConnectHandler, NetmikoAuthenticationException, NetmikoTimeoutException
        except ImportError:
            device.status = "failed"
            device.error_message = "Netmiko not installed. Run: pip install netmiko"
            return device

        conn_params = {
            "device_type": device.device_type,
            "host": device.ip,
            "username": creds.username,
            "password": creds.password,
            "secret": creds.secret or creds.password,
            "port": session._ssh_port,
            "conn_timeout": session._timeout,
            "auth_timeout": session._timeout,
            "banner_timeout": session._timeout,
            "fast_cli": False,
        }

        try:
            with ConnectHandler(**conn_params) as conn:
                if creds.secret:
                    try:
                        conn.enable()
                    except Exception:
                        pass

                device.oem = _normalize_oem(device.device_type)

                if device.device_type in ("cisco_ios", "cisco_xe"):
                    self._collect_ios(conn, device, session._timeout)
                elif device.device_type == "cisco_nxos":
                    self._collect_nxos(conn, device, session._timeout)
                elif device.device_type == "aruba_aoscx":
                    self._collect_aoscx(conn, device, session._timeout)
                elif device.device_type == "aruba_os":
                    self._collect_arubaos(conn, device, session._timeout)

                # Determine status
                required = [device.hostname, device.serial_number, device.model_name]
                if all(required):
                    device.status = "success"
                elif any(required):
                    device.status = "warning"
                else:
                    device.status = "warning"
                    device.error_message = "Connected but could not parse device details"

        except Exception as e:
            err = str(e)
            device.status = "failed"
            if "Authentication" in err or "auth" in err.lower():
                device.error_message = "Authentication failed — check username/password"
            elif "timed out" in err.lower() or "timeout" in err.lower():
                device.error_message = "Connection timed out — host unreachable or slow"
            elif "No route" in err or "refused" in err.lower():
                device.error_message = "Host unreachable — check IP and network path"
            else:
                device.error_message = err[:200]

        return device

    def _collect_ios(self, conn, device: DeviceResult, timeout: int):
        ver_out = _safe_send(conn, "show version", timeout)
        inv_out = _safe_send(conn, "show inventory", timeout)

        ver_data = _parse_show_version_ios(ver_out)
        inv_data = _parse_show_inventory(inv_out)

        device.hostname = ver_data.get("hostname") or device.hostname
        device.ios_version = ver_data.get("ios_version")
        device.model_name = ver_data.get("model_name")
        device.serial_number = inv_data.get("serial_number") or ver_data.get("serial_number")
        device.model_id = inv_data.get("model_id")

        # CDP neighbors
        cdp_out = _safe_send(conn, "show cdp neighbors detail", timeout)
        cdp_neighbors = parse_cdp_neighbors_detail(cdp_out, device.ip)
        device.neighbors.extend([NeighborResult(**{k: v for k, v in n.__dict__.items()}) for n in cdp_neighbors])

        # LLDP neighbors
        lldp_out = _safe_send(conn, "show lldp neighbors detail", timeout)
        if lldp_out:
            lldp_neighbors = parse_lldp_neighbors_detail(lldp_out, device.ip)
            # Deduplicate by hostname
            existing_hostnames = {n.hostname for n in device.neighbors}
            for n in lldp_neighbors:
                if n.hostname not in existing_hostnames:
                    device.neighbors.append(NeighborResult(**{k: v for k, v in n.__dict__.items()}))

        # WLC-specific: get AP list
        if device.target_sheet == "Wireless WLC":
            ap_sum = _safe_send(conn, "show ap summary", timeout)
            aps = parse_ap_summary(ap_sum)
            for ap in aps:
                device.ap_rows.append({
                    "CIName (DeviceName/Hostname)": ap["ap_name"],
                    "Primary IP Address": ap["ip"] or "",
                    "CI Type": "Wireless",
                    "CI Sub type": "WAP",
                    "Model name": ap["model"],
                    "AP Type (Indoor/Outdoor)": detect_ap_type(ap["model"]),
                    "OEM": "Cisco",
                    "Region": device.region,
                    "Location": device.location,
                    "Location Type": device.location_type,
                })

    def _collect_nxos(self, conn, device: DeviceResult, timeout: int):
        ver_out = _safe_send(conn, "show version", timeout)
        inv_out = _safe_send(conn, "show inventory", timeout)

        ver_data = _parse_show_version_nxos(ver_out)
        inv_data = _parse_show_inventory(inv_out)

        device.hostname = ver_data.get("hostname") or device.hostname
        device.ios_version = ver_data.get("ios_version")
        device.model_name = ver_data.get("model_name")
        device.serial_number = inv_data.get("serial_number") or ver_data.get("serial_number")
        device.model_id = inv_data.get("model_id")

        cdp_out = _safe_send(conn, "show cdp neighbors detail", timeout)
        cdp_neighbors = parse_cdp_neighbors_detail(cdp_out, device.ip)
        device.neighbors.extend([NeighborResult(**{k: v for k, v in n.__dict__.items()}) for n in cdp_neighbors])

        lldp_out = _safe_send(conn, "show lldp neighbors detail", timeout)
        if lldp_out:
            lldp_neighbors = parse_lldp_neighbors_detail(lldp_out, device.ip)
            existing = {n.hostname for n in device.neighbors}
            for n in lldp_neighbors:
                if n.hostname not in existing:
                    device.neighbors.append(NeighborResult(**{k: v for k, v in n.__dict__.items()}))

    def _collect_aoscx(self, conn, device: DeviceResult, timeout: int):
        sys_out = _safe_send(conn, "show system", timeout)
        sys_data = _parse_show_system_aoscx(sys_out)

        device.hostname = sys_data.get("hostname") or device.hostname
        device.model_name = sys_data.get("model_name")
        device.serial_number = sys_data.get("serial_number")
        device.oem = "Aruba"

        lldp_out = _safe_send(conn, "show lldp neighbors detail", timeout)
        if lldp_out:
            lldp_neighbors = parse_lldp_neighbors_detail(lldp_out, device.ip)
            device.neighbors.extend([NeighborResult(**{k: v for k, v in n.__dict__.items()}) for n in lldp_neighbors])

    def _collect_arubaos(self, conn, device: DeviceResult, timeout: int):
        ver_out = _safe_send(conn, "show version", timeout)
        m = re.search(r"ArubaOS.*?Version\s+(\S+)", ver_out, re.IGNORECASE)
        if m:
            device.ios_version = m.group(1)
        m = re.search(r"hostname\s+(\S+)", ver_out, re.IGNORECASE)
        if m:
            device.hostname = m.group(1)
        device.oem = "Aruba"

        ap_db = _safe_send(conn, "show ap database", timeout)
        if ap_db:
            for line in ap_db.splitlines():
                parts = line.split()
                if len(parts) >= 2 and re.match(r"\d{1,3}(\.\d{1,3}){3}", parts[0]):
                    device.ap_rows.append({
                        "CIName (DeviceName/Hostname)": parts[1] if len(parts) > 1 else "",
                        "Primary IP Address": parts[0],
                        "CI Type": "Wireless",
                        "CI Sub type": "WAP",
                        "OEM": "Aruba",
                        "AP Type (Indoor/Outdoor)": "Indoor AP",
                        "Region": device.region,
                        "Location": device.location,
                        "Location Type": device.location_type,
                    })
