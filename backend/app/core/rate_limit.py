from __future__ import annotations

import ipaddress
from collections import deque
from collections.abc import Callable
from threading import Lock
from time import monotonic

_DEFAULT_SWEEP_WINDOW_SECONDS = 3600
_SWEEP_THRESHOLD = 512

# Official Cloudflare edge IPv4/IPv6 ranges (https://www.cloudflare.com/ips/).
# CF-Connecting-IP is only trusted when the immediate upstream peer belongs to
# one of these networks, preventing direct-to-origin header spoofing.
_CLOUDFLARE_NETWORKS = tuple(
    ipaddress.ip_network(cidr)
    for cidr in (
        "173.245.48.0/20",
        "103.21.244.0/22",
        "103.22.200.0/22",
        "103.31.4.0/22",
        "141.101.64.0/18",
        "108.162.192.0/18",
        "190.93.240.0/20",
        "188.114.96.0/20",
        "197.234.240.0/22",
        "198.41.128.0/17",
        "162.158.0.0/15",
        "104.16.0.0/13",
        "104.24.0.0/14",
        "172.64.0.0/13",
        "131.0.72.0/22",
        "2400:cb00::/32",
        "2606:4700::/32",
        "2803:f800::/32",
        "2405:b500::/32",
        "2405:8100::/32",
        "2a06:98c0::/29",
        "2c0f:f248::/32",
    )
)


class SlidingWindowRateLimiter:
    def __init__(self) -> None:
        self._entries: dict[str, deque[float]] = {}
        self._windows: dict[str, int] = {}
        self._lock = Lock()

    def _prune(self, key: str, window_seconds: int, now: float) -> deque[float] | None:
        attempts = self._entries.get(key)
        if attempts is None:
            return None
        self._windows[key] = window_seconds
        cutoff = now - window_seconds
        while attempts and attempts[0] <= cutoff:
            attempts.popleft()
        if not attempts:
            self._entries.pop(key, None)
            self._windows.pop(key, None)
            return None
        return attempts

    def _sweep_expired(self, now: float) -> None:
        for key in list(self._entries):
            window_seconds = self._windows.get(key, _DEFAULT_SWEEP_WINDOW_SECONDS)
            self._prune(key, window_seconds, now)

    def retry_after(self, key: str, limit: int, window_seconds: int) -> int:
        now = monotonic()
        with self._lock:
            attempts = self._prune(key, window_seconds, now)
            if attempts is not None and len(attempts) >= limit:
                return max(1, int(window_seconds - (now - attempts[0])))
            return 0

    def add(self, key: str, window_seconds: int | None = None) -> None:
        now = monotonic()
        with self._lock:
            if len(self._entries) >= _SWEEP_THRESHOLD:
                self._sweep_expired(now)
            attempts = self._entries.get(key)
            if attempts is None:
                attempts = deque()
                self._entries[key] = attempts
            if window_seconds is not None:
                self._windows[key] = window_seconds
            attempts.append(now)

    def hit(self, key: str, limit: int, window_seconds: int) -> int:
        retry_after = self.retry_after(key, limit, window_seconds)
        if retry_after:
            return retry_after
        self.add(key, window_seconds=window_seconds)
        return 0

    def reset(self, key: str) -> None:
        with self._lock:
            self._entries.pop(key, None)
            self._windows.pop(key, None)


def build_rate_limit_key(scope: str, *parts: object) -> str:
    safe_parts = [str(part).strip().lower() for part in parts if str(part).strip()]
    return ":".join([scope, *safe_parts])


def _parse_valid_ip(raw: str | None) -> str | None:
    if not raw:
        return None
    candidate = raw.strip()
    if not candidate or len(candidate) > 45:
        return None
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return None


# Explicit local / RFC1918 / loopback proxy ranges (avoids Python ipaddress.is_private
# treating RFC 5737 documentation/TEST-NET blocks as local proxies).
_LOCAL_PROXY_NETWORKS = tuple(
    ipaddress.ip_network(cidr)
    for cidr in (
        "127.0.0.0/8",
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "169.254.0.0/16",
        "::1/128",
        "fc00::/7",
        "fe80::/10",
    )
)


def _is_trusted_local_proxy(raw_ip: str | None) -> bool:
    if not raw_ip:
        return False
    try:
        addr = ipaddress.ip_address(raw_ip)
    except ValueError:
        return False
    return any(addr in net for net in _LOCAL_PROXY_NETWORKS)


def _is_cloudflare_ip(raw_ip: str | None) -> bool:
    if not raw_ip:
        return False
    try:
        addr = ipaddress.ip_address(raw_ip)
    except ValueError:
        return False
    return any(addr in net for net in _CLOUDFLARE_NETWORKS)


def _rightmost_forwarded_ip(forwarded_for: str | None) -> str | None:
    if not forwarded_for:
        return None
    for part in reversed(forwarded_for.split(",")):
        parsed = _parse_valid_ip(part)
        if parsed is not None:
            return parsed
    return None


def unwrap_client_host(
    forwarded_for: str | None,
    fallback: Callable[[], str],
    *,
    real_ip: str | None = None,
    cf_connecting_ip: str | None = None,
) -> str:
    """Extract client IP for rate-limiting without trusting client-spoofed headers.

    When the immediate socket connection comes from a local reverse proxy (e.g.
    the Nginx container inside Docker), Nginx's own peer address (``X-Real-IP``
    or the rightmost proxy-appended ``X-Forwarded-For`` entry) is authoritative.
    ``CF-Connecting-IP`` is unwrapped only when that upstream peer belongs to
    Cloudflare's published edge ranges.
    """
    direct_ip = fallback() or "unknown"
    parsed_direct = _parse_valid_ip(direct_ip)

    if _is_trusted_local_proxy(parsed_direct):
        proxy_peer = _parse_valid_ip(real_ip) or _rightmost_forwarded_ip(forwarded_for)
        if proxy_peer is None:
            return direct_ip
        if _is_cloudflare_ip(proxy_peer):
            cf_ip = _parse_valid_ip(cf_connecting_ip)
            if cf_ip is not None:
                return f"{cf_ip}|{direct_ip}"
        return f"{proxy_peer}|{direct_ip}"

    if _is_cloudflare_ip(parsed_direct):
        cf_ip = _parse_valid_ip(cf_connecting_ip)
        if cf_ip is not None:
            return f"{cf_ip}|{direct_ip}"

    return direct_ip

