#!/usr/bin/env bash
set -euo pipefail
umask 077

app_dir="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$app_dir"

# Allocate a private X display for unattended runs, with Xauthority managed by xvfb-run.
if [[ -z ${DISPLAY:-} ]]; then
  exec xvfb-run -a -s '-screen 0 1280x800x24 -nolisten tcp' bash "$app_dir/scripts/start.sh"
fi

export DATA_DIR="${DATA_DIR:-$app_dir/data}"
export LINE_ARCHIVE_PROFILE_DIR="${LINE_ARCHIVE_PROFILE_DIR:-$app_dir/profile}"
export LINE_ARCHIVE_VNC_PORT="${LINE_ARCHIVE_VNC_PORT:-5900}"
cdp_port="${LINE_ARCHIVE_CDP_PORT:-9222}"
export CDP_URL="http://127.0.0.1:$cdp_port"

browser="${LINE_ARCHIVE_BROWSER:-chromium}"
if [[ $browser == playwright ]]; then
  browser="$(node --input-type=module -e 'import {chromium} from "playwright-core"; console.log(chromium.executablePath())')"
fi
if ! command -v "$browser" >/dev/null; then
  echo 'Browser executable unavailable. Install Chromium or set LINE_ARCHIVE_BROWSER.' >&2
  exit 1
fi

mkdir -p -- "$DATA_DIR" "$LINE_ARCHIVE_PROFILE_DIR"
# This profile belongs exclusively to the archive browser.
exec 9>"$LINE_ARCHIVE_PROFILE_DIR/.line-archive.lock"
flock -n 9 || { echo 'Browser profile is already owned by another instance.' >&2; exit 1; }
for entry in SingletonLock SingletonCookie SingletonSocket; do
  if [[ -L "$LINE_ARCHIVE_PROFILE_DIR/$entry" ]]; then rm -- "$LINE_ARCHIVE_PROFILE_DIR/$entry"; fi
done

extension_id=ophjlpahpchlmihnnnihgmmeilfjmjjc
launch_url="https://chromewebstore.google.com/detail/line/$extension_id"
if [[ -d "$LINE_ARCHIVE_PROFILE_DIR/Default/Extensions/$extension_id" ]]; then
  launch_url="chrome-extension://$extension_id/index.html"
fi

children=()
cleanup() {
  if (( ${#children[@]} )); then
    kill "${children[@]}" 2>/dev/null || true
    wait "${children[@]}" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 0' TERM INT

openbox &
children+=("$!")
x11vnc -display "$DISPLAY" -localhost -rfbport "$LINE_ARCHIVE_VNC_PORT" -forever -shared -nopw -quiet &
children+=("$!")
browser_args=()
if [[ ${LINE_ARCHIVE_NO_BROWSER_SANDBOX:-0} == 1 ]]; then
  browser_args+=(--no-sandbox)
fi
"$browser" "${browser_args[@]}" --user-data-dir="$LINE_ARCHIVE_PROFILE_DIR" \
  --remote-debugging-address=127.0.0.1 --remote-debugging-port="$cdp_port" \
  --no-first-run --no-default-browser-check --disable-session-crashed-bubble \
  --password-store=basic "$launch_url" &
children+=("$!")
node dist/server.js &
children+=("$!")
wait -n "${children[@]}" || true
echo 'A LINE Archive process exited. Check the service logs.' >&2
exit 1
