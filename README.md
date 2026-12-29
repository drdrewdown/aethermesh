# AetherMesh

Interactive **LAN & Tailscale Command Deck** PWA powered by the **ABN** and **Cyberpunk** theme engine.

Built as a single lightweight **Bun** process (zero external runtime dependencies) serving a **Vite + React + TypeScript** PWA over Server-Sent Events (SSE). Polling pauses automatically when no browser clients are connected so idle resource usage stays minimal.

## Features
- **Network Horizon HUD**: Segmented role status spine, clickable role columns with corner targeting reticles, zero-jump X-Ray ribbon, and a retina `<canvas>` RTT horizon strip with smart idle-pause.
- **3-Layer ISP & Mesh Weather Strip**: Live Gateway → ISP (`1.1.1.1`) → Tailnet average latency trace with jitter, loss, 24-bucket stability bar, and automatic outage/spike/recovery alerts.
- **Mesh Scope Hero**: Host core vitals + NIC sysfs link info, live router WAN throughput dual-trace sparkline & AiMesh client balance, RF Signal Watch, interactive topology constellation, Peer Pulse, and full-height clickable event log.
- **Full-Viewport Interactive Tactical Atlas**: Pan/zoom canvas, drag-and-pin spatial layout saved in SQLite (`AUTO-ORBIT` reset), 3 visual lenses (`TOPOLOGY` / `RF HEAT` / `LATENCY`), full hop-path highlighting, spotlight isolation pills, and a cross-linked **RF Scatter (RSSI dBm vs. PHY Mbps)** HUD rail.
- **Optional ASUSWRT / AiMesh Link**: Local read-only multi-hook integration for exact Wired vs `2.4G`/`5G`/`5G-2`/`6G`, RSSI `dBm`, PHY link speed, Main vs satellite mesh placement, router CPU/RAM, and WAN byte counters. Credentials are stored locally at `data/router.json` (`0600`) and gitignored.
- **Adaptive Role Deck & Inspector**: Role / Mesh / Band / Signal grouping, RF Lens filter bar, inline Quick-Ping, Wake-on-LAN, port probe with 1-click monitor/bookmark pinning, Service Launchpad, live Ping Oscilloscope, Watchtower trust baseline, and smart Tailscale↔LAN duplicate deduplication + manual merge/unlink.
- **Service Health Monitor & Launchpad**: Add local web services (with generic homelab port presets and optional separate internal health URLs) stored exclusively in gitignored SQLite (`data/aethermesh.db`) with live HTTP/TCP status, latency sparklines, uptime %, and demand-driven checks that pause when idle.
- **On-Demand Cloudflare Speedtest**: Manual single-flight WAN benchmark (Download/Upload Mbps, idle & loaded RTT, jitter, bufferbloat grade `A+`–`F`, and SQLite history chart) triggered only on user click.
- **Multi-Vantage Trippy Traceroute**: Hop-by-hop visual latency ladder powered by `trip -m json` across ICMP/UDP/TCP with bottleneck highlighting, plus optional user-configured SSH / Tailscale SSH vantage hosts for side-by-side route comparisons.
- **Privacy / Demo Mode (`?demo=1`)**: Deterministically redacts hostnames, IPs, MACs, MagicDNS, endpoints, custom services, remote trace vantages, and router node aliases for safe sharing.

## Stack
- **Backend**: Bun (`Bun.serve()`, `bun:sqlite`, `Bun.spawn()`, `node:dgram`, `node:net`)
- **Frontend**: React 19, TypeScript, Vite 6, Fontsource (`Rajdhani`, `IBM Plex Mono`, `IBM Plex Sans`), installable PWA (`manifest.webmanifest` + `sw.js`)

## Development
```bash
# Install dependencies
bun install && (cd frontend && bun install)

# Run tests & typecheck
bun test && bunx tsc --noEmit

# Build frontend
bun run build

# Start server (default http://127.0.0.1:7742)
bun run start
```

## Deployment (systemd user unit + Tailscale Serve)
The included unit (`systemd/aethermesh.service`) applies low-priority guardrails (`Nice=19`, `IOSchedulingClass=idle`, `CPUQuota=15%`, `MemoryHigh=128M`, `MemoryMax=256M`), and active polling pauses automatically when no SSE clients are connected.

```bash
# Install & enable user systemd service (templates your clone directory automatically)
./scripts/install-service.sh

# Optional: expose on your tailnet over HTTPS on a dedicated port
tailscale serve --bg --https=8443 http://127.0.0.1:7742
```

## Configuration (Optional Environment Variables)
| Variable | Default | Description |
|---|---|---|
| `AETHERMESH_HOST` | `127.0.0.1` | Bind address |
| `AETHERMESH_PORT` | `7742` | Listen port |
| `AETHERMESH_DB_PATH` | `data/aethermesh.db` | SQLite database path |
| `AETHERMESH_ROUTER_HOST` | — | Optional ASUSWRT router IP/host |
| `AETHERMESH_ROUTER_USER` | — | Optional router username |
| `AETHERMESH_ROUTER_PASS` | — | Optional router password |
| `AETHERMESH_ROUTER_HTTPS` | `0` | Set to `1` for HTTPS router API |
| `AETHERMESH_ROUTER_PORT` | `80` / `8443` | Optional router API port |

## Security Notes
- Runtime state (`data/aethermesh.db`) and optional router credentials (`data/router.json`) are excluded by `.gitignore`.
- No credentials, personal hostnames, real LAN/Tailnet IPs, or device MAC addresses are tracked in this repository.

## License
Licensed under the [MIT License](./LICENSE).
