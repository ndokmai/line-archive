import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MaintainerAlerts, type ArchiveIssue} from '../src/maintainer-alerts.js';

test('maintainer alerts debounce disconnects and rearm after a sustained recovery', async () => {
  const sends: ArchiveIssue[] = [];
  let saved: ArchiveIssue | null = null;
  const send = async (issue: ArchiveIssue) => { sends.push(issue); };
  const save = (issue: ArchiveIssue | null) => { saved = issue; };
  const alerts = new MaintainerAlerts(send, save, saved);
  await alerts.check('collector_offline', 0);
  await alerts.check(null, 30_000);
  await alerts.check('login_required', 60_000);
  await alerts.check('login_required', 179_999);
  assert.deepEqual(sends, []);
  await alerts.check('login_required', 180_000);
  assert.deepEqual(sends, ['login_required']);
  assert.equal(saved, 'login_required');

  const restarted = new MaintainerAlerts(send, save, saved);
  await restarted.check('login_required', 181_000);
  await restarted.check('login_required', 301_000);
  assert.equal(sends.length, 1);
  await restarted.check(null, 310_000);
  await restarted.check(null, 430_000);
  assert.equal(saved, null);
  await restarted.check('login_required', 450_000);
  await restarted.check('login_required', 570_000);
  assert.equal(sends.length, 2);
});
