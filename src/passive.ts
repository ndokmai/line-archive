import { chromium } from 'playwright-core';

/** Diagnostics only: no dispatch, subscription, client methods, navigation, or writes. */
export async function inspectPassiveState(cdpUrl: string) {
  const browser = await chromium.connectOverCDP(cdpUrl, { timeout: 5000 });
  try {
    const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith('chrome-extension://ophjlpahpchlmihnnnihgmmeilfjmjjc/'));
    if (!page) throw new Error('LINE extension page not found.');
    return await page.evaluate(async () => {
      type RecordValue = Record<string, unknown>;
      type Fiber = { memoizedProps?: { store?: { getState: () => Record<string, RecordValue> } }; child?: Fiber; sibling?: Fiber; alternate?: Fiber };
      const root = document.getElementById('root') as (HTMLElement & Record<string, unknown>) | null;
      const key = Object.keys(root ?? {}).find(k => k.startsWith('__reactContainer$'));
      const pending = key ? [root![key] as Fiber] : [], seen = new Set<Fiber>();
      let state: Record<string, RecordValue> | undefined;
      while (pending.length && seen.size < 10000) {
        const fiber = pending.pop();
        if (!fiber || seen.has(fiber)) continue;
        seen.add(fiber);
        const store = fiber.memoizedProps?.store;
        if (typeof store?.getState === 'function') { state = store.getState(); break; }
        for (const next of [fiber.child, fiber.sibling, fiber.alternate]) if (next) pending.push(next);
      }
      if (!state) return { available: false, captureEnabled: false, verdict: 'unverified', reason: 'Expected runtime store not found.' };
      function records(value: unknown, predicate: (v: RecordValue) => boolean, depth = 0): RecordValue[] {
        if (!value || typeof value !== 'object' || depth > 4) return [];
        if (predicate(value as RecordValue)) return [value as RecordValue];
        return Object.values(value).flatMap(v => records(v, predicate, depth + 1));
      }
      const messages = records(state.message?.entities, v => typeof v.id === 'string' && 'createdTime' in v);
      const boxes = records(state.messageBox?.entities, v => typeof v.id === 'string' && 'unreadCount' in v);
      async function hash(value: unknown) {
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
        return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
      }
      const fixtures = messages.filter(m => typeof m.text === 'string' && /^LINE_ARCHIVE_TEST_\d+$/.test(m.text));
      const timestamps = messages.map(m => Number(m.createdTime)).filter(t => Number.isFinite(t) && t > 0);
      return {
        available: true, inspectedAt: new Date().toISOString(), route: location.hash,
        captureEnabled: false, verdict: 'unverified', source: 'React runtime store (read-only getState)',
        messageCount: messages.length, chatCount: boxes.length,
        textRecordCount: messages.filter(m => typeof m.text === 'string').length,
        encryptedOrMissingTextCount: messages.filter(m => m.contentType === 0 && typeof m.text !== 'string').length,
        messageFieldNames: [...new Set(messages.flatMap(m => Object.keys(m)))].sort(),
        contentTypes: [...new Set(messages.map(m => m.contentType))],
        earliestMessageAt: timestamps.length ? new Date(Math.min(...timestamps)).toISOString() : null,
        latestMessageAt: timestamps.length ? new Date(Math.max(...timestamps)).toISOString() : null,
        unread: await Promise.all(boxes.map(async box => ({ chatHash: await hash(box.id), count: box.unreadCount, lastSeenHash: await hash(box.lastSeenMessageId ?? '') }))),
        fixtures: await Promise.all(fixtures.map(async m => ({ label: m.text, messageHash: await hash(m.id), senderPresent: typeof m.from === 'string', recipientPresent: typeof m.to === 'string', timestampPresent: Number.isFinite(Number(m.createdTime)), contentType: m.contentType }))),
        limitations: ['Runtime cache is not a complete archive.', 'Read receipt behavior requires sender-side confirmation.', 'Historical and restart coverage are unverified.']
      };
    });
  } finally { await browser.close(); }
}
