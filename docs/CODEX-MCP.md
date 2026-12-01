# Connect Codex to LINE Archive

LINE Archive exposes a Streamable HTTP MCP server at
`http://localhost:8787/mcp`. Use a local Codex session on a machine that can
reach that address. If the archive runs on a different machine, use the
[SSH tunnel](LINUX.md#access-from-your-mac) or the configured HTTPS address,
for example `https://line.example.com/mcp`. See the
[HTTPS setup guide](LINUX.md#access-by-https-domain).

1. In the LINE Archive dashboard, go to **Settings → Read-only API access** and
   create a token. Copy it when shown.
2. In Codex **Settings → MCP servers**, add a Streamable HTTP server named
   `line_archive` with the local or remote MCP URL.
3. Configure `Authorization: Bearer <token>` for that server. If your Codex
   settings screen has no authorization-header field, add `http_headers` to
   the server's entry in your user-level `~/.codex/config.toml`:

   ```toml
   [mcp_servers.line_archive]
   url = "http://localhost:8787/mcp"
   http_headers = { Authorization = "Bearer REPLACE_WITH_ARCHIVE_TOKEN" }
   ```

   Edit the existing table if Codex already created it. Keep the token in user
   configuration outside the project. If you supply secrets through environment
   variables, Codex also supports `bearer_token_env_var` for this connection.
4. Restart MCP connections in Codex. Start a local chat and ask it to use
   `line_archive` to list chats or summarize a specific date range.

The server exposes `archive_status`, `list_chats`, `fetch_messages`, and
`sync_job`. A message query can start background catch-up. Check its job report
and rerun the query with `sync=false` to read updated data. A partial job can
include messages from completed chats. Check the per-chat reports for failures
and [diagnostic fields](API.md#diagnose-a-rejected-chat-history-request). Coverage
is best effort.

Revoke or rotate the token in the archive dashboard, then update Codex's saved
credential. On upgrades from the early Python bridge, disable the old
`line-archive@line-archive-local` plugin so only the direct connection is active.
