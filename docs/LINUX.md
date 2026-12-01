# Ubuntu Linux / LXC deployment

The application can run using Docker Engine on Ubuntu Linux, on x86_64 or ARM64.
The same Dockerfile supplies Debian Chromium, the display, collector, dashboard,
SQLite and HTTP MCP. No Mac application or Python bridge is needed. This is a
supported deployment configuration; a real Ubuntu LXC has not yet been tested.

## Prepare the LXC

Use Ubuntu 24.04 LTS, with a practical starting allocation of 2 CPUs, 4 GB RAM,
and 20 GB disk (archive growth needs extra space). Keep its clock synchronized.
Docker runs *inside* the LXC, not on your Mac.

If this is Proxmox, enable **Nesting** and **keyctl** in the container's host-side
Options → Features before installing Docker. Host permissions, AppArmor, cgroups,
and the storage driver can still prevent nested Docker. Prefer an unprivileged
LXC; if Docker cannot run there, use an Ubuntu VM. Do not disable host security
profiles or switch to privileged mode merely to make the installer pass.
Other LXC hosts need their equivalent nested-container configuration. The app
installer does not alter your LXC host.

Install Docker Engine and the Compose plugin using Docker's Ubuntu instructions:
https://docs.docker.com/engine/install/ubuntu/

## Install the archive

Copy this project to the LXC, excluding `node_modules`, `dist`, `data`, and Mac
`.app` launchers. On the LXC, run from its project directory:

```bash
bash scripts/install-linux.sh
```

Use `sudo bash scripts/install-linux.sh` if your Docker installation requires root.
The script checks Linux architecture, Compose and daemon access, builds the image,
and waits for application health. Linux dependencies are installed in the image.
It does not install packages on the LXC or change its security configuration.
The health check proves the web service is running, not that LINE is logged in.

## Access from your Mac

The service deliberately keeps its existing loopback-only port and origin checks.
From your Mac, open a persistent SSH tunnel (replace user and address):

```bash
ssh -N -L 8787:127.0.0.1:8787 ubuntu@YOUR_LXC_IP
```

Stop the local Mac copy first, or its port 8787 will conflict. Keep the tunnel
running while using the dashboard or MCP. Open http://localhost:8787, create the
administrator password, open the embedded browser, install the official LINE
extension if prompted, then log in using LINE's own interface. Select chats and
optionally import history. Daily operations use the dashboard.

In Codex's existing direct MCP connection use `http://localhost:8787/mcp` and a
new token from **this deployment's** dashboard Settings. The tunnel encrypts the
connection, and the token still authenticates every request. Do not use the LXC
IP directly: the current application rejects arbitrary Host/Origin values.
CDP, VNC and SQLite remain internal; expose only SSH to your trusted network.
For always-on access without a tunnel, a separately configured HTTPS reverse
proxy and explicit application origin support would be a further feature.

## Persistence, updates and troubleshooting

Named volumes retain `/data` (archive) and `/profile` (LINE session). Recreating
containers preserves these; `docker compose down -v` deletes them. Back up both
volumes with the service stopped. Keep the same project directory/name so Compose
continues using the same volumes. Reauthentication on a new Linux profile is
expected; copying a Mac or old Chromium profile is not a guaranteed session migration.

```bash
docker compose ps
docker compose logs --tail 80 line-archive
docker compose up -d --build --wait
```

Use the update command after copying new project files. Archive coverage and
unread-preserving history safeguards remain the same on Linux. The collector's
history adapter is pinned to a reviewed LINE extension build; a newer Web Store
build may require review before history fetching works. Installation success does
not establish complete offline recovery or Linux-specific unread behavior.

Host references: [Docker on Ubuntu](https://docs.docker.com/engine/install/ubuntu/),
[Proxmox nesting and keyctl features](https://github.com/proxmox/pve-docs/blob/master/generated/pct.conf.5-opts.adoc).

## Maintainer email alerts

Open **Settings → Maintainer email**. Enter your SMTP provider details and recipient,
check **Enable email alerts**, then save. Use **Send test to saved address** to
verify delivery. Dashboard settings take effect immediately and are stored in the
archive volume. Protect backups because they contain the SMTP credential.

For deployment through environment variables, copy `.env.example` to `.env` next
to `compose.yaml` and fill in all three values. Saved dashboard settings take precedence.
Use an SMTP sender permitted by your provider and your maintainer's email address.
For SMTP URLs, use `smtp://` with STARTTLS (typically port 587) or `smtps://` with
implicit TLS (typically port 465). Percent-encode special characters in the
username and password. Keep `.env` private. It is excluded from Git and the
Docker build context. Run `docker compose up -d --wait` to apply the settings.

Alerts cover sustained issues such as expired LINE authentication, collector or
storage failures, and failed or partial automatic catch-up. The service waits
at least two minutes before sending an alert and sends one email per sustained
issue. A failed delivery is retried after five minutes. Emails include the issue
and UTC time. The process needs to be running and able to reach SMTP to send.
