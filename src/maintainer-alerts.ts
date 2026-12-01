import type {EventCode} from './operational-events.js';
import nodemailer from 'nodemailer';

export type ArchiveIssue = keyof typeof issueMessages;
const issueMessages = {
  login_required: 'LINE needs authentication. Open the archive dashboard, go to Connection, and reconnect LINE.',
  account_changed: 'LINE is signed in to a different account. Reconnect the archive’s original LINE account.',
  unsupported: 'The LINE browser source is unsupported. Check the extension and collector status in the dashboard.',
  storage_error: 'The archive could not write to storage. Check the data volume, permissions, and free disk space.',
  collector_offline: 'The collector cannot reach LINE. Check the browser and connection in the dashboard.',
  collector_incomplete: 'The collector has missing chats or unreadable records. Review collection coverage in the dashboard.',
  catch_up_failed: 'Automatic catch-up failed. Open Event log in the dashboard to see the failed run.',
  catch_up_partial: 'Automatic catch-up stopped before completing. Open Event log in the dashboard to see the affected chats.',
  catch_up_error: 'Automatic catch-up could not start. Check service logs and archive storage.',
};

// Track one ongoing incident. Persist successful delivery across service restarts
// when storage is writable, and debounce short disconnects and repeated failures.
export class MaintainerAlerts {
  private current: ArchiveIssue | null = null;
  private since = 0;
  private delivered: ArchiveIssue | null = null;
  private retryAfter = 0;
  private sending = false;

  constructor(
    private readonly send: (issue: ArchiveIssue) => Promise<void>,
    private readonly save: (issue: ArchiveIssue | null) => void,
    delivered: ArchiveIssue | null,
    private readonly onFailure?: (error:unknown)=>void,
  ) { this.delivered = delivered; }

  async check(issue: ArchiveIssue | null, now = Date.now()) {
    if (issue !== this.current) {
      this.current = issue;
      this.since = now;
    }
    if (this.sending || now - this.since < 120_000) return;
    if (!issue) {
      if (this.delivered) this.markDelivered(null);
      return;
    }
    if (issue === this.delivered || now < this.retryAfter) return;
    this.sending = true;
    try {
      await this.send(issue);
      this.markDelivered(issue);
    } catch (error) {
      this.onFailure?.(error);
      this.retryAfter = now + 300_000;
      console.error('Maintainer email failed. Check SMTP settings and network access.');
    } finally {
      this.sending = false;
    }
  }

  private markDelivered(issue: ArchiveIssue | null) {
    this.delivered = issue;
    try { this.save(issue); } catch { /* Keep in-memory deduplication during storage failures. */ }
  }
}

export function configureMaintainerAlerts(
  load: () => string | undefined,
  save: (issue: ArchiveIssue | null) => void,
  env = process.env,
  report?: (code:EventCode,error?:unknown)=>void,
): MaintainerAlerts | undefined {
  const {LINE_ARCHIVE_SMTP_URL: smtp, LINE_ARCHIVE_ALERT_FROM: from, LINE_ARCHIVE_ALERT_TO: to} = env;
  if (!smtp && !from && !to) return;
  try {
    if (!smtp || !from || !to) throw new Error();
    const transport = smtpTransport(smtp);
    const saved = load();
    return new MaintainerAlerts(async issue => {
      await transport.sendMail({
        from,
        to,
        subject: '[LINE Archive] Maintainer alert',
        text: `${issueMessages[issue]}\n\nDetected at ${new Date().toISOString()}.`,
      });
    }, save, saved && Object.hasOwn(issueMessages, saved) ? saved as ArchiveIssue : null, error=>report?.('smtp_delivery_failed',error));
  } catch (error) {
    report?.('smtp_configuration_failed',error);
    console.error('Maintainer email is disabled. Check LINE_ARCHIVE_SMTP_URL, LINE_ARCHIVE_ALERT_FROM and LINE_ARCHIVE_ALERT_TO.');
  }
}

export function smtpTransport(smtp: string) {
    const url = new URL(smtp);
    // Only accept connection parameters. URL query options could override TLS.
    if (!['smtp:', 'smtps:'].includes(url.protocol) || !url.hostname || url.search || url.hash || !['', '/'].includes(url.pathname)) throw new Error();
    const secure = url.protocol === 'smtps:';
    if (!!url.username !== !!url.password) throw new Error();
    return nodemailer.createTransport({
      host: url.hostname,
      port: url.port ? Number(url.port) : secure ? 465 : 587,
      secure,
      requireTLS: !secure,
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      auth: url.username ? {user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password)} : undefined,
    });
}
