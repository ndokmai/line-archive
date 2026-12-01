#!/usr/bin/env bash
set -euo pipefail
if [[ $(uname -s) != Linux ]]; then
  echo 'This installer targets Linux. On macOS use docker compose up -d --build.' >&2
  exit 1
fi
case $(uname -m) in
  x86_64|aarch64|arm64) ;;
  *) echo 'Supported architectures: x86_64 and ARM64.' >&2; exit 1 ;;
esac
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  echo 'Install Docker Engine and the Compose plugin first:' >&2
  echo 'https://docs.docker.com/engine/install/ubuntu/' >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo 'Docker is unavailable. Check daemon access and LXC nesting support.' >&2
  exit 1
fi
repo_dir="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_dir"
docker compose up -d --build --wait --wait-timeout 180
printf '%s\n' 'LINE Archive is running at http://localhost:8787.' 'For remote setup, forward port 8787 over SSH from your Mac (see docs/LINUX.md).'
