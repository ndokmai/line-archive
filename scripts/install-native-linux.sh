#!/usr/bin/env bash
set -euo pipefail

if [[ $(uname -s) != Linux || $EUID == 0 ]]; then
  echo 'Run as a regular Linux user with sudo access.' >&2
  exit 1
fi
if ! command -v node >/dev/null || ! command -v npm >/dev/null || [[ $(node -p 'process.versions.node.split(".")[0]') != 24 ]]; then
  echo 'Install Node.js 24 and npm before running this installer.' >&2
  exit 1
fi
if [[ ! -d /run/systemd/system ]]; then
  echo 'The native installer needs a running systemd instance.' >&2
  exit 1
fi
app_dir="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$app_dir"

sudo apt-get update
sudo apt-get install -y xvfb xauth x11vnc openbox util-linux rsync fonts-noto-cjk fonts-thai-tlwg
npm ci --include=dev
npm run build
PLAYWRIGHT_BROWSERS_PATH=0 ./node_modules/.bin/playwright-core install --with-deps --no-shell chromium

if ! id line-archive >/dev/null 2>&1; then
  sudo useradd --system --user-group --home-dir /var/lib/line-archive --shell /usr/sbin/nologin line-archive
fi
node_binary="$(readlink -f -- "$(command -v node)")"
if ! sudo -u line-archive "$node_binary" -v >/dev/null; then
  echo 'The service user cannot execute Node. Install Node.js 24 in a system-wide location.' >&2
  exit 1
fi
node_dir="$(dirname -- "$node_binary")"
sudo install -d -m 0755 /opt/line-archive
if systemctl is-active --quiet line-archive.service; then
  sudo systemctl stop line-archive.service
fi
sudo rsync -a --chown=root:root --chmod=go+rX --delete \
  node_modules dist public package.json /opt/line-archive/
sudo install -D -m 0755 scripts/start.sh /opt/line-archive/scripts/start.sh
sudo install -m 0644 deploy/line-archive.service /etc/systemd/system/line-archive.service
# Use the same Node installation the build used, even if it is outside systemd's PATH.
sudo install -d -m 0755 /etc/systemd/system/line-archive.service.d
printf '[Service]\nEnvironment="PATH=%s:/usr/local/bin:/usr/bin:/bin"\n' "$node_dir" |
  sudo tee /etc/systemd/system/line-archive.service.d/node-path.conf >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now line-archive.service
echo 'LINE Archive service installed. Open http://localhost:8787 on the Linux host or use the SSH tunnel in docs/LINUX.md.'
