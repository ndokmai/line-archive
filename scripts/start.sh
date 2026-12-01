#!/bin/bash
set -euo pipefail
umask 077
# Serialize ownership of this profile across container instances. Chromium's own
# locks embed a container hostname and can otherwise survive container recreation.
exec 9>/profile/.line-archive.lock
flock -n 9 || { echo "Browser profile is already owned by another instance." >&2; exit 1; }
for entry in SingletonLock SingletonCookie SingletonSocket; do
  if test -L "/profile/$entry"; then rm -- "/profile/$entry"; fi
done
# Container restarts retain /tmp, including Xvfb's stale socket/lock files.
# The profile ownership lock above ensures this is the sole browser instance.
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
launch_url=https://chromewebstore.google.com/detail/line/ophjlpahpchlmihnnnihgmmeilfjmjjc
if test -d /profile/Default/Extensions/ophjlpahpchlmihnnnihgmmeilfjmjjc; then
  launch_url=chrome-extension://ophjlpahpchlmihnnnihgmmeilfjmjjc/index.html
fi
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp &
xvfb_pid=$!
trap 'kill $(jobs -pr) 2>/dev/null || true' EXIT TERM INT
for attempt in {1..50}; do test -S /tmp/.X11-unix/X99 && break; sleep 0.1; done
openbox >/dev/null 2>&1 &
x11vnc -display :99 -localhost -rfbport 5900 -forever -shared -nopw -quiet >/dev/null 2>&1 &
# Chromium's namespace sandbox is unavailable in many local Docker VMs.
# Browser runs as an unprivileged user in this dedicated container; CDP stays internal.
chromium --no-sandbox --user-data-dir=/profile --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --no-first-run --no-default-browser-check --disable-session-crashed-bubble --password-store=basic "$launch_url" >/dev/null 2>&1 &
node dist/server.js &
wait -n
exit 1
