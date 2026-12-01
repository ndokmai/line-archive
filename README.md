# LINE Archive

LINE Archive collects messages from selected personal LINE chats into a local
SQLite database. Use the web dashboard to search messages and import available
history, or connect Codex directly over Streamable HTTP MCP. The service runs
Chromium with the official LINE extension. Run it directly on Linux or use Docker.

## Quick start

For **Ubuntu or Ubuntu LXC**, use the [native Linux installer](docs/LINUX.md#native-install).
It runs the archive as a systemd service without Docker.

For a **Docker deployment**, install Docker with the Compose plugin, then run
from this directory:

```sh
docker compose up -d --build --wait
```

On **Ubuntu or an Ubuntu LXC**, see the [Linux deployment guide](docs/LINUX.md).
It covers native and Docker options and the SSH tunnel for remote setup.
Ubuntu LXC deployment still needs a live check on the target host.

1. Open [the dashboard](http://localhost:8787/) and create a local administrator
   password.
2. In **Connection**, open the embedded Chromium browser. Install the official
   LINE extension from the Chrome Web Store if prompted and use LINE's own login
   screen. After signing in, leave LINE on the chat list or friends screen.
3. In **Chats**, select the conversations to collect and save. Collection starts
   at selection time and continues while the service and LINE connection are up.
4. In **Archive**, filter by chat, Bangkok date and time, or Thai or English text.
   For earlier messages, use **Fetch history** to import what LINE still provides.

## Connect Codex

Create a revocable token in dashboard **Settings**, then follow the
[Codex MCP setup guide](docs/CODEX-MCP.md). The endpoint is
`http://localhost:8787/mcp` and uses `Authorization: Bearer <token>`.
The server can list chats, query messages with time and text filters, and report
collector health and catch-up progress.

Try **“Use the `line_archive` MCP server to summarize yesterday's LINE messages.”**
See the [REST and MCP reference](docs/API.md) for filters, pagination, and coverage.

## Coverage and compatibility

- The archive covers selected chats. LINE OpenChat communities are unavailable
  through the Chrome extension.
- Live collection reads data already available to the extension. History imports
  and catch-up use reviewed LINE client actions without opening conversations.
  History paging is pinned to the reviewed extension 3.7.2 bundle. If the Web
  Store installs a different build, paging may require an adapter update. Cache
  imports remain available when the runtime data can be read.
- Catch-up runs periodically and can also start when messages are fetched.
  Stable message IDs deduplicate repeated imports. The dashboard and API show
  which recorded interruptions have a completed catch-up attempt. Full recovery
  remains unverified, even when paging completes.
- The archive stores text, sender and time information, and available media
  metadata. The service does not download media files or send LINE messages.

See [the validation record](docs/feasibility.md) for observed behavior and limits.

## Downtime recovery and alerts

When LINE is available again, automatic catch-up uses saved checkpoints and the
last healthy collection window to backfill messages into SQLite. A partial run
advances checkpoints for chats whose paging finished and retries the others.
Under **Fetch history → Import reports**, a chat-specific request failure shows
the stage, outcome, and any error code LINE exposed. See
[history troubleshooting](docs/LINUX.md#troubleshoot-history-fetching).

Set the SMTP connection, sender and recipient under **Settings → Maintainer email** to email the maintainer
when LINE needs authentication or a collector, storage, or catch-up issue persists.
See [maintainer email setup](docs/LINUX.md#maintainer-email-alerts).

## Storage and access

Docker Compose publishes the dashboard and MCP on host loopback port 8787.
Chromium debugging and the browser display stay inside the container. Use the
SSH tunnel, [Tailscale Serve](docs/LINUX.md#private-access-with-tailscale), or
[HTTPS reverse proxy](docs/LINUX.md#access-by-https-domain) for remote access.

The `archive` and `browser-profile` volumes hold the database and LINE session.
Back them up with the service stopped. Container recreation preserves the volumes.
`docker compose down -v` deletes them. The contents include private messages and
an authenticated browser profile. Protect them like the original LINE account.
On Docker, Chromium runs as an unprivileged service user and relies on the
container for isolation. Native installs enable Chromium’s sandbox by default.

## Development

Use Node.js 24 and run:

```sh
npm ci
npm run check
```

`npm run build` creates the server and browser bundles. After building,
`npm run dev` starts the host server. Full LINE login and collection require
Chromium and a display, supplied by either deployment method. The dashboard's
**Connection** tab links to the authenticated diagnostics page.
