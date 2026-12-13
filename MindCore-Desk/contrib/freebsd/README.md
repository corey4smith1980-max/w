# FreeBSD (experimental / community)

MindCore-Desk has **no official FreeBSD installer** (`mindcore-desk.sh` is Linux + systemd). This directory provides **example `rc.d` scripts** and a manual build path for community / Tier 3 deployments.

Related: [GitHub #310](https://github.com/UNITRONIX/MindCore-Desk/issues/310).

## Status

| Component | Status |
|-----------|--------|
| Go server (`mindcore-desk-server`) | Build from source (`CGO_ENABLED=0`) |
| Node.js panel (`web-nodejs`) | Build/run from source via `pkg` Node |
| `rc.d` examples | In this tree — adapt paths as needed |
| Release CI FreeBSD binaries | Not provided |
| Panel Settings → Updates | Expects Linux/Windows assets — use git pull / rebuild |
| Agent on FreeBSD | Not supported |

## Dependencies

```sh
pkg install -y git go node npm python3 ca_root_nss
```

Go version must satisfy `mindcore-desk-server/go.mod` (see toolchain line). Node.js 18+.

## Suggested layout

| Path | Role |
|------|------|
| `/usr/local/mindcore-desk` | Go binary, keys, SQLite DB |
| `/usr/local/MindCore-DeskConsole` | Node.js panel (copy of `web-nodejs`) |
| `/usr/local/etc/rc.d/mindcore-desk_server` | Server rc script |
| `/usr/local/etc/rc.d/mindcore-desk_console` | Console rc script |

## Build Go server

```sh
git clone https://github.com/UNITRONIX/MindCore-Desk.git
cd MindCore-Desk/mindcore-desk-server
CGO_ENABLED=0 go build -o mindcore-desk-server .
install -d /usr/local/mindcore-desk
install -m 755 mindcore-desk-server /usr/local/mindcore-desk/
# Generate or copy id_ed25519 / id_ed25519.pub into /usr/local/mindcore-desk
```

Example run (adjust IP, DB, ports):

```sh
cd /usr/local/mindcore-desk
./mindcore-desk-server -mode all \
  -relay-servers YOUR.PUBLIC.IP \
  -key-file /usr/local/mindcore-desk/id_ed25519 \
  -api-port 21114
```

## Install Node panel

```sh
install -d /usr/local/MindCore-DeskConsole
# Copy or rsync the web-nodejs tree to /usr/local/MindCore-DeskConsole
cd /usr/local/MindCore-DeskConsole
npm ci --omit=dev
# Create .env (see docs/wiki/Configuration.md); set RUSTDESK_DIR=/usr/local/mindcore-desk
```

## Install rc.d scripts

```sh
install -m 755 contrib/freebsd/rc.d/mindcore-desk_server /usr/local/etc/rc.d/mindcore-desk_server
install -m 755 contrib/freebsd/rc.d/mindcore-desk_console /usr/local/etc/rc.d/mindcore-desk_console
```

Enable in `/etc/rc.conf` (or `/etc/rc.conf.d/`):

```sh
mindcore-desk_server_enable="YES"
mindcore-desk_console_enable="YES"
# Optional overrides — see script headers
# mindcore-desk_server_relay="YOUR.PUBLIC.IP"
# mindcore-desk_console_node="/usr/local/bin/node"
```

Start:

```sh
service mindcore-desk_server start
service mindcore-desk_console start
```

## Firewall (`pf`)

Open at least: TCP `21114`–`21119`, `21121`, `5000` (panel); UDP `21116`. Adjust if you changed ports in `.env` / flags.

## Limits

- No maintainer CI on FreeBSD — breakages are best-effort.
- Do not rely on the in-panel updater for FreeBSD binaries.
- Pull requests improving these scripts are welcome.
