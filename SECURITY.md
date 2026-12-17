# Security Policy

## Supported Versions

Security fixes are actively maintained for the latest minor release of FyxOr NetMap:

| Version | Supported |
| ------- | --------- |
| 2.5.x   | Yes       |
| 2.4.x   | Security fixes on upgrade to 2.5.x |
| < 2.4   | No        |

## Reporting a Vulnerability

If you discover a security vulnerability in FyxOr NetMap, please report it privately rather than opening a public GitHub issue:

- **Contact:** cr4cked.p0t@gmail.com

Please include:
1. A clear description of the issue and affected component/endpoint.
2. Steps to reproduce or a minimal proof of concept.
3. Any suggested remediation or mitigation.

You can expect an acknowledgment within 48 hours and coordinated disclosure once a fix is ready.

## Self-Hosted Hardening Recommendations

When running FyxOr NetMap on a shared LAN (`HOST=0.0.0.0`):
1. **Enable HTTPS** (`./install-linux.sh --headless --https`) so credentials and session tokens are encrypted in transit.
2. **Set `FYXOR_ADMIN_PASSWORD`** in your environment or `systemd` unit to enforce passcode authentication across all API routes, SSE packet streams, and archive downloads.
3. **Use SNMPv3 (`authPriv` with SHA-256 + AES-128)** with a read-only USM user instead of SNMPv2c whenever your switches and servers support it.
4. **Avoid running Node as `root`**: for live packet capture, grant `cap_net_raw,cap_net_admin=eip` only to the `tcpdump` binary.
5. **Keep `FYXOR_DATA_DIR` private**: `workspace-store.json` and `metrics-history.json` are written with `0600` permissions inside a `0700` directory; avoid placing them inside web-served folders.
