# LINE source validation

LINE Archive uses the official Chrome extension as its upstream client. The
[Line Chrome MCP project](https://github.com/ThanabordeeN/Line-Chrome-MCP)
informed the initial investigation. Its DOM reader opens a conversation. LINE
Archive instead reads the extension's in-memory store from the chat list.

## Observed behavior

- The service built and ran under Docker Desktop on Apple Silicon. The embedded
  browser supported LINE login, and the authenticated profile survived container
  recreation.
- Passive reads produced stable message IDs, sender/recipient fields, text,
  timestamps, and media types. Controlled text and sticker samples were observed
  from unopened chats, with unread state preserved in the successful samples.
- Five numbered burst messages were found in the runtime cache after arrival.
  The live observer was watching a different chat during that burst, so the
  retrospective result does not validate live burst capture.
- A 14-day history job exercised older paging on the reviewed LINE extension
  3.7.2 bundle. It imported available messages while leaving the sampled unread
  count and last-seen marker unchanged.
- Directory refresh found contacts and joined groups beyond the recent-chat list
  while preserving observed read markers. A separate check exercised recent
  message loading without opening the conversation.
- Live MCP checks exercised authentication, tool discovery, filtered message
  queries, and catch-up across selected chats on the Apple Silicon deployment.

## Limits

A controlled test with messages sent while the collector was offline was not
completed. The archive reports outages and distinguishes completed history
paging from unresolved intervals. Those records neither count missing messages
nor guarantee full recovery. Cache and server availability also limit backfill.

The history adapter checks the extension build and keeps the actual LINE client
on its chat-list or friends view. It stops on observed send or read
acknowledgement activity, a decreasing unread count, or a changed last-seen
marker. These checks were tested on samples and do not establish behavior across
all extension builds. History paging, unread behavior, and login on an Ubuntu
LXC still need validation on a target installation.
