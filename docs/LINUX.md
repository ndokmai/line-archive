# Ubuntu Linux / LXC deployment

Run LINE Archive directly on Ubuntu 24.04 with Node.js, a virtual X display, and
Chromium. Docker is optional. The native installer targets a systemd-enabled host
or Ubuntu LXC with a regular account that can run sudo.

## Native install

Install [Node.js 24 and npm](https://nodejs.org/en/download) in a system-wide
location accessible to the service user. On the Linux host, copy or clone this
project, then run this command as your regular user:

```bash
bash scripts/install-native-linux.sh
```

The installer adds the Ubuntu display packages and downloads Chromium through
[Playwright](https://playwright.dev/docs/browsers#install-system-dependencies).
It builds the app, installs it under `/opt/line-archive`, and enables the
`line-archive.service` systemd unit. The unit runs as a dedicated service user.
Re-run the installer from an updated checkout to deploy a new version.

The browser profile and archive live under `/var/lib/line-archive`. Back up this
directory with the service stopped. For service logs, run
`sudo journalctl -u line-archive -n 80`. For status, run
`systemctl status line-archive`. The dashboard uses port 8787, CDP uses 9222,
and the embedded browser bridge uses 5900. Each listens on loopback.

To change the browser executable, set `LINE_ARCHIVE_BROWSER` in the optional
`/etc/line-archive.env` file and restart the service. The default is Playwright's
bundled Chromium. An existing Chromium or Chrome executable can be specified by
absolute path. The browser starts with its sandbox enabled on native installs.
If Chromium logs report that the LXC cannot provide a browser sandbox, first
check the LXC configuration. For a dedicated LXC, you can explicitly opt in to
`LINE_ARCHIVE_NO_BROWSER_SANDBOX=1` if you accept relying on LXC isolation.
Keep the LINE profile exclusive to this service.

Native installation removes the need for nested Docker. Chromium compatibility,
Web Store installation and login still need to be verified on your target LXC.

## Docker alternative

On an Ubuntu host with [Docker Engine and Compose](https://docs.docker.com/engine/install/ubuntu/),
run `bash scripts/install-linux.sh`. Docker inside an LXC requires support for
nested containers. On Proxmox, check the host's
[nesting and keyctl settings](https://github.com/proxmox/pve-docs/blob/master/generated/pct.conf.5-opts.adoc).
Docker stores the database and browser profile in separate named volumes. Use
`docker compose up -d --build --wait` to update the Docker deployment.

## Access from your Mac

For access over SSH, keep the archive listening on loopback. From your Mac, open a persistent SSH tunnel (replace user and address):

```bash
ssh -N -L 8787:127.0.0.1:8787 ubuntu@YOUR_LXC_IP
```

Stop the local Mac copy first, or its port 8787 will conflict. Keep the tunnel
running while using the dashboard or MCP. Open http://localhost:8787, create the
administrator password, open the embedded browser, install the official LINE
extension if prompted, then log in using LINE's own interface. Select chats and
optionally import history. Daily operations use the dashboard.

To use Codex over the tunnel, set its MCP URL to `http://localhost:8787/mcp`
and use a token created in this deployment's dashboard Settings.

## Private access with Tailscale

Tailscale Serve can supply HTTPS for the dashboard and MCP. Run Tailscale in the
same Ubuntu LXC or host where `127.0.0.1:8787` serves LINE Archive. Create the
dashboard administrator through the SSH tunnel first.

```bash
sudo tailscale serve --bg http://127.0.0.1:8787
```

Use the full HTTPS URL that Serve prints, for example
`https://line-archive.example-tailnet.ts.net`. Set
`LINE_ARCHIVE_PUBLIC_ORIGIN` to that URL in `/etc/line-archive.env` for the
native service or in the Compose project's `.env` for Docker. Restart with
`sudo systemctl restart line-archive` or `docker compose up -d --wait`,
respectively. If Serve prompts you to enable HTTPS certificates or MagicDNS,
follow its setup link.

Open that URL from a device on your tailnet. Use the same URL plus `/mcp`
for Codex, with an archive API token. Tailscale Serve keeps access private to the
tailnet and uses the existing loopback listener. See
[Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve).

## Access by HTTPS domain

First connect through the SSH tunnel and create the dashboard admin password.
The remote address cannot be used for first-time admin setup.

1. Choose a domain such as `line.example.com` and point its DNS to the server
   that will run your reverse proxy.
2. Add `LINE_ARCHIVE_PUBLIC_ORIGIN=https://line.example.com` to
   `/etc/line-archive.env` for a native install, or to the Compose project's
   `.env` for Docker. Use exactly the address you will open in the browser.
   Restart with `sudo systemctl restart line-archive` for native installs or
   `docker compose up -d --build --wait` for Docker.
3. On the same Ubuntu host as the archive, configure an HTTPS reverse proxy.
   Here is a [Caddy example](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy):

   ```caddyfile
   line.example.com {
       reverse_proxy 127.0.0.1:8787
   }
   ```

4. Open `https://line.example.com` and sign in. The embedded LINE client uses
   a WebSocket on the same HTTPS host. Configure Codex with
   `https://line.example.com/mcp` and an archive bearer token.

Keep the archive listener on loopback. Reach the proxy over HTTPS using a
trusted certificate. The proxy should preserve the browser's Host and Origin,
forward WebSocket upgrades, and route only the configured public hostname.
If using an internet-facing proxy, serve HTTPS on 443 and allow any access
needed for certificate issuance. Chrome debugging and the browser display
ports stay local. Limit dashboard access to your private network or VPN if
you only need it on your own devices.

## LINE compatibility

Fresh profiles require a LINE login. A Chromium profile copied between hosts
may require reauthentication. The history adapter is pinned to a reviewed LINE
extension build. A newer Web Store build may require an adapter update before
history paging becomes available.

## Troubleshoot history fetching

Check **Connection** for the LINE login and collector state. Then open
**Event log**. It combines the latest 200 server events with the latest 50 history
jobs and recorded collection interruptions. Server events cover startup, LINE login
and connection changes, cache and storage failures, catch-up scheduling, directory
refresh, browser access and connections, API/MCP errors, and SMTP configuration
and delivery. Repeated identical events in a minute are grouped with a count.
Messages, request URLs, tokens and raw upstream error text are excluded from
server events. If the service cannot start, the proxy rejects traffic upstream
of the app, or SQLite is unwritable, check the service or proxy logs. **Show issues only** highlights failures, partial runs, and
unresolved interruptions. Each run lists which chats finished
and how each stopped. Rejected LINE requests show the failed stage and any
recognized code or HTTP status the extension exposes. Older reports created
before this feature may have only the original error text.

- **Conversation details** or **Recent messages** failed before older paging
  could start. Retry the affected chat alone after checking that LINE is
  connected and showing its chat list.
- **Older page** failed after paging began. Previously committed pages remain
  available. Retrying deduplicates by message ID.
- If LINE exposes no error code, the report still shows whether it rejected,
  timed out, or aborted the request. Use **Cache only** to import records
  already available in the extension when LINE paging keeps failing.

Other chats can finish after a chat-specific rejection. A shared connection,
account, or read-state guard can still stop the job. See the
[API diagnostic fields](API.md#diagnose-a-rejected-chat-history-request).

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
Docker build context. For Docker, run `docker compose up -d --wait` to apply the settings. For native
installation, place the same variables in a root-readable `/etc/line-archive.env`
and run `sudo systemctl restart line-archive`.

Alerts cover sustained issues such as expired LINE authentication, collector or
storage failures, and failed or partial automatic catch-up. The service waits
at least two minutes before sending an alert and sends one email per sustained
issue. A failed delivery is retried after five minutes. Emails include the issue
and UTC time. The process needs to be running and able to reach SMTP to send.
