import { chromium } from 'playwright-core';
export async function inspectStorage(cdpUrl: string) {
  const browser = await chromium.connectOverCDP(cdpUrl, { timeout: 5000 });
  try {
    const result = [];
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        if (!page.url().startsWith('chrome-extension://')) continue;
        const origin = new URL(page.url()).origin;
        // URL.origin for nonstandard schemes can be "null".
        const extensionOrigin = origin === 'null' ? page.url().split('/').slice(0,3).join('/') : origin;
        const session = await context.newCDPSession(page);
        try {
          await session.send('IndexedDB.enable');
          const { databaseNames } = await session.send('IndexedDB.requestDatabaseNames', { securityOrigin: extensionOrigin });
          const databases = [];
          for (const databaseName of databaseNames) {
            const { databaseWithObjectStores } = await session.send('IndexedDB.requestDatabase', { securityOrigin: extensionOrigin, databaseName });
            const stores = [];
            for (const store of databaseWithObjectStores.objectStores) {
              const metadata = await session.send('IndexedDB.getMetadata', { securityOrigin: extensionOrigin, databaseName, objectStoreName: store.name });
              stores.push({ name: store.name, keyPath: store.keyPath, indexes: store.indexes.map(i => ({name:i.name,keyPath:i.keyPath})), entries: metadata.entriesCount });
            }
            databases.push({ name: databaseName, version: databaseWithObjectStores.version, stores });
          }
          result.push({ extensionOrigin, databases });
        } finally { await session.detach(); }
      }
    }
    return { inspectedAt: new Date().toISOString(), extensions: result, captureEnabled: false, verdict: 'unverified', explanation: 'Schema inspection alone does not prove passive message capture or unread preservation.' };
  } finally { await browser.close(); }
}
