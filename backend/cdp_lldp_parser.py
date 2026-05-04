"""CDP and LLDP neighbor output parsing with Switch/AP filtering."""

import re
from dataclasses import dataclass, field
from typing import List, Optional


@dataclass
class NeighborDevice:
    hostname: str
    ip: Optional[str]
    device_category: str       # "Switch" | "AP" | "Unknown"
    local_interface: str
    remote_interface: str
    platform: Optional[str]
    capabilities: Optional[str]
    source: str                # "CDP" | "LLDP"
    source_device_ip: str


# ── Filtering helpers ─────────────────────────────────────────────────────────

_SWITCH_HOSTNAME_RE = re.compile(
    r"(swt|sw-|\bsw\b|switch|csw|dsw|asw)", re.IGNORECASE
)
_AP_HOSTNAME_RE = re.compile(
    r"(-ap-|ap-|\bap\b|wap|aap|rap)", re.IGNORECASE
)
_AP_PLATFORM_RE = re.compile(
    r"(AIR-|C9120|C9130|C9105|C9115|AP-5|AP-3|AP3|AP5)", re.IGNORECASE
)


def _classify_device(hostname: str, capabilities: str, platform: str) -> str:
    cap = capabilities.upper()
    host = hostname.upper()
    plat = platform.upper()

    # Explicit exclusions first
    exclude_caps = {"R", "ROUTER", "PHONE", "SERVER", "PRINTER"}
    for ec in exclude_caps:
        if ec in cap.split(",") or ec in cap.split():
            if "SWITCH" not in cap and "S" not in cap.split(","):
                return "Unknown"

    # Switch detection
    if "SWITCH" in cap or ",S," in f",{cap}," or cap.startswith("S,") or cap.endswith(",S"):
        return "Switch"
    if _SWITCH_HOSTNAME_RE.search(hostname):
        return "Switch"

    # AP detection
    if "TRANS-BRIDGE" in cap or "T" in cap.split(",") or "B" in cap.split(","):
        return "AP"
    if _AP_HOSTNAME_RE.search(hostname):
        return "AP"
    if _AP_PLATFORM_RE.search(platform):
        return "AP"

    return "Unknown"


# ── CDP Parsers ────────────────────────────────────────────────────────────────

def _extract_block_field(block: str, *patterns: str) -> str:
    for pat in patterns:
        m = re.search(pat, block, re.IGNORECASE)
        if m:
            return m.group(1).strip()
    return ""


def parse_cdp_neighbors_detail(output: str, source_ip: str) -> List[NeighborDevice]:
    """Parse 'show cdp neighbors detail' for IOS, IOS-XE, and NX-OS."""
    neighbors: List[NeighborDevice] = []

    # Split on separator lines (---) or "Device ID:"
    blocks = re.split(r"-{5,}", output)
    if len(blocks) < 2:
        blocks = re.split(r"(?=Device ID:)", output)

    for block in blocks:
        if "Device ID:" not in block and "device id:" not in block.lower():
            continue

        hostname = _extract_block_field(block,
            r"Device ID:\s*(.+)",
            r"device id:\s*(.+)",
        )
        if not hostname:
            continue
        hostname = hostname.split("(")[0].strip()  # strip domain suffix

        ip = _extract_block_field(block,
            r"IP address:\s*([\d.]+)",
            r"IPv4 Address:\s*([\d.]+)",
            r"Management address.*?IP address:\s*([\d.]+)",
        )

        capabilities = _extract_block_field(block,
            r"Capabilities:\s*(.+)",
            r"capabilities:\s*(.+)",
        )

        platform = _extract_block_field(block,
            r"Platform:\s*([^,\n]+)",
            r"platform:\s*([^,\n]+)",
        )

        local_iface = _extract_block_field(block,
            r"Interface:\s*(\S+)",
            r"Local Interface:\s*(\S+)",
        )
        remote_iface = _extract_block_field(block,
            r"Port ID \(outgoing port\):\s*(\S+)",
            r"Remote Interface:\s*(\S+)",
            r"outgoing port\):\s*(\S+)",
        )

        category = _classify_device(hostname, capabilities, platform)
        if category == "Unknown":
            continue

        neighbors.append(NeighborDevice(
            hostname=hostname,
            ip=ip if ip else None,
            device_category=category,
            local_interface=local_iface,
            remote_interface=remote_iface,
            platform=platform,
            capabilities=capabilities,
            source="CDP",
            source_device_ip=source_ip,
        ))

    return neighbors


def parse_lldp_neighbors_detail(output: str, source_ip: str) -> List[NeighborDevice]:
    """Parse 'show lldp neighbors detail' for IOS, IOS-XE, NX-OS, and Aruba AOS-CX."""
    neighbors: List[NeighborDevice] = []

    # Split by "Local Intf" or "Interface" header patterns
    blocks = re.split(r"-{5,}", output)
    if len(blocks) < 2:
        blocks = re.split(r"(?=System Name:|Chassis id:)", output)

    for block in blocks:
        hostname = _extract_block_field(block,
            r"System Name:\s*(.+)",
            r"system name:\s*(.+)",
            r"Port Description.*?:\s*(.+)",  # fallback
        )
        if not hostname:
            hostname = _extract_block_field(block,
                r"Chassis id:\s*(.+)",
            )
        if not hostname:
            continue
        hostname = hostname.strip()

        ip = _extract_block_field(block,
            r"Management Addresses.*?IP:\s*([\d.]+)",
            r"Management address.*?IPv4:\s*([\d.]+)",
            r"IP:\s*([\d.]+)",
        )

        capabilities = _extract_block_field(block,
            r"System Capabilities:\s*(.+)",
            r"Enabled Capabilities:\s*(.+)",
            r"Capabilities:\s*(.+)",
        )

        platform = _extract_block_field(block,
            r"System Description:\s*(.+)",
            r"Port Description:\s*(.+)",
        )

        local_iface = _extract_block_field(block,
            r"Local Intf:\s*(\S+)",
            r"Interface:\s*(\S+)",
        )
        remote_iface = _extract_block_field(block,
            r"Port id:\s*(\S+)",
            r"Port ID:\s*(\S+)",
            r"Remote Port:\s*(\S+)",
        )

        category = _classify_device(hostname, capabilities, platform)
        if category == "Unknown":
            continue

        neighbors.append(NeighborDevice(
            hostname=hostname,
            ip=ip if ip else None,
            device_category=category,
            local_interface=local_iface,
            remote_interface=remote_iface,
            platform=platform[:80] if platform else None,
            capabilities=capabilities,
            source="LLDP",
            source_device_ip=source_ip,
        ))

    return neighbors


def parse_ap_summary(output: str) -> List[dict]:
    """Parse 'show ap summary' from Cisco WLC 9800.

    Returns list of dicts with ap_name, ip, state, model.
    """
    aps = []
    # Skip header lines (look for the data rows after the dashed separator)
    in_data = False
    for line in output.splitlines():
        line = line.strip()
        if re.match(r"-{5,}", line):
            in_data = True
            continue
        if not in_data:
            continue
        parts = line.split()
        if len(parts) < 4:
            continue
        # Typical format: AP Name  Slots  Model  State  IP  Mac  ...
        ap_name = parts[0]
        # Try to extract IP (first field matching x.x.x.x pattern)
        ip = None
        for p in parts:
            if re.match(r"^\d{1,3}(\.\d{1,3}){3}$", p):
                ip = p
                break
        # Model is usually 3rd field
        model = parts[2] if len(parts) > 2 else ""
        state = parts[3] if len(parts) > 3 else ""
        aps.append({"ap_name": ap_name, "ip": ip, "model": model, "state": state})
    return aps


def detect_ap_type(model: str) -> str:
    """Return 'Outdoor AP' or 'Indoor AP' based on model string."""
    outdoor_patterns = ["outdoor", "rugged", "1562", "1572", "1532", "outdoor"]
    m = model.lower()
    if any(p in m for p in outdoor_patterns):
        return "Outdoor AP"
    return "Indoor AP"
