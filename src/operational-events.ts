export const eventDescriptions = {
  service_started: ['Service', 'Archive service started.'],
  collector_ready: ['LINE collector', 'The collector connected to LINE.'],
  collector_login_required: ['LINE collector', 'LINE needs authentication. Reconnect in Connection.'],
  collector_disconnected: ['Browser', 'The collector could not connect to the browser or read the LINE extension.'],
  collector_offline: ['LINE collector', 'The LINE extension reported a lost connection.'],
  collector_unsupported: ['LINE collector', 'The LINE extension format is unsupported.'],
  collector_account_changed: ['LINE collector', 'LINE is signed in to a different account.'],
  collector_incomplete: ['LINE collector', 'The cache has unavailable chats or unreadable records. Check Connection and coverage.'],
  collector_storage_error: ['Storage', 'The collector could not save archive data. Check disk space and volume permissions.'],
  catch_up_start_failed: ['Catch-up', 'Automatic catch-up could not start. Check storage and service logs.'],
  history_worker_failed: ['History', 'The history worker stopped unexpectedly. Check job reports and storage.'],
  history_cleanup_failed: ['History', 'The history worker could not release its browser connection.'],
  directory_refresh_failed: ['LINE collector', 'LINE directory refresh failed. Check the connection and extension version.'],
  browser_bridge_failed: ['Browser', 'The embedded browser could not connect to the display service.'],
  browser_access_rejected: ['Browser', 'The embedded browser connection was rejected. Check the dashboard session and configured HTTPS origin.'],
  browser_socket_failed: ['Browser', 'The embedded browser WebSocket failed. Check your connection or reverse proxy.'],
  smtp_configuration_failed: ['Email', 'Maintainer email configuration could not be loaded.'],
  smtp_delivery_failed: ['Email', 'The maintainer alert could not be delivered. Check SMTP settings and connectivity.'],
  smtp_test_failed: ['Email', 'The test email could not be delivered. Check SMTP settings and connectivity.'],
  smtp_test_sent: ['Email', 'The SMTP server accepted a test email.'],
  dashboard_access_rejected: ['Dashboard', 'Dashboard sign-in or origin check was rejected. Check the password and configured address.'],
  api_request_failed: ['Web API', 'An internal request failed. Check the service logs.'],
  mcp_request_failed: ['MCP', 'The MCP transport or an archive tool failed. Check connectivity and storage.'],
  mcp_access_rejected: ['MCP', 'MCP access was rejected. Check the server address, origin and bearer token.'],
} as const;

export type EventCode = keyof typeof eventDescriptions;
const safeCodes = new Set([
  'LINE_PAGE_MISSING','CDP_UNAVAILABLE','EXTENSION_OBSERVER_FAILED',
  'ECONNREFUSED','ECONNRESET','ETIMEDOUT','ENOTFOUND','EAI_AGAIN','ENOSPC',
  'EACCES','EPERM','EPIPE','ERR_SQLITE_ERROR','SQLITE_FULL','SQLITE_BUSY',
  'SQLITE_READONLY','EAUTH','ESOCKET','ECONNECTION','EENVELOPE','EMESSAGE','EPROTOCOL',
  'CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

export function safeFailureCode(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const value=error as {code?:unknown;responseCode?:unknown;errcode?:unknown};
  const code=typeof value.code==='string'&&safeCodes.has(value.code)?value.code:'';
  const response=typeof value.responseCode==='number'&&Number.isInteger(value.responseCode)&&value.responseCode>=400&&value.responseCode<=599
    ? `SMTP ${value.responseCode}` : '';
  const sqlite=code==='ERR_SQLITE_ERROR'&&typeof value.errcode==='number'&&Number.isInteger(value.errcode)&&value.errcode>=0&&value.errcode<=65535
    ? `SQLite ${value.errcode}` : '';
  return [code,response,sqlite].filter(Boolean).join(' · ');
}

export function infoEvent(code: EventCode): boolean {
  return code==='service_started'||code==='collector_ready'||code==='smtp_test_sent';
}
