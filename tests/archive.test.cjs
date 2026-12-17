const test = require('node:test');
const assert = require('node:assert');
const { load, win, tab } = require('./harness.cjs');

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 17, 12);
const OLD = NOW - 13 * HOUR;   // idle longer than 12 hours

const plain = (value) => JSON.parse(JSON.stringify(value));
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const removed = (h) => plain(h.ran).filter(r => r[0] === 'tabs.remove').map(r => r[1]);
const logs = (h) => h.sent.filter(m => m.action === 'log').map(m => m.message);

async function archiving(opts = {}) {
  const h = load(Object.assign({ storage: { autoArchiveHours: 12 } }, opts));
  await settle();
  return h;
}

test('auto-archive is off by default: no alarm and no tab closes', async () => {
  const h = load({ windows: [win(1, [tab(1, { active: true, lastAccessed: NOW }), tab(2, { lastAccessed: OLD })], true)] });
  await settle();
  assert.deepStrictEqual(plain(h.alarms), {});
  await h.call(`archiveSweep(${NOW})`);
  assert.deepStrictEqual(removed(h), []);
  assert.strictEqual(h.local.archivedTabs, undefined);
});

test('a chosen time sets a 15-minute alarm, and Off clears it', async () => {
  const h = await archiving();
  assert.deepStrictEqual(plain(h.alarms), { 'arclike-auto-archive': { name: 'arclike-auto-archive', periodInMinutes: 15 } });
  h.chrome.storage.onChanged.emit({ autoArchiveHours: { oldValue: 12, newValue: 0 } }, 'local');
  await settle();
  assert.deepStrictEqual(plain(h.alarms), {});
  assert.ok(logs(h).includes('Archive: off'));
});

test('an alarm that exists is kept, so a worker restart does not restart its period', async () => {
  const h = load({ storage: { autoArchiveHours: 24 },
    alarms: { 'arclike-auto-archive': { name: 'arclike-auto-archive', periodInMinutes: 15, scheduledTime: 1 } } });
  await settle();
  assert.strictEqual(h.alarms['arclike-auto-archive'].scheduledTime, 1);
});

test('only idle tabs close: pinned, active, audible, grouped, split, recent and incognito tabs stay', async () => {
  const h = await archiving({ windows: [
    win(1, [
      tab(1, { active: true, lastAccessed: OLD }),
      tab(2, { lastAccessed: OLD }),
      tab(3, { lastAccessed: OLD, pinned: true }),
      tab(4, { lastAccessed: OLD, audible: true }),
      tab(5, { lastAccessed: OLD, groupId: 8 }),
      tab(6, { lastAccessed: OLD, splitViewId: 2 }),
      tab(7, { lastAccessed: NOW - HOUR }),
      tab(8, {}),
      tab(9, { lastAccessed: OLD, groupId: -1, splitViewId: -1 }),
    ], true),
    Object.assign(win(2, [tab(20, { active: true, lastAccessed: OLD }), tab(21, { lastAccessed: OLD })]), { incognito: true }),
  ] });
  await h.call(`archiveSweep(${NOW})`);
  assert.deepStrictEqual(removed(h), [[2, 9]]);
  assert.deepStrictEqual(h.local.archivedTabs.map(e => e.url), ['https://example.com/2', 'https://example.com/9']);
});

test('the alarm runs the sweep', async () => {
  const h = await archiving({ windows: [win(1, [tab(1, { active: true }), tab(2, { lastAccessed: 1 })], true)] });
  h.chrome.alarms.onAlarm.emit({ name: 'arclike-auto-archive' });
  await h.call('archiveQueue');
  assert.deepStrictEqual(removed(h), [[2]]);
});

test('a window always keeps one tab, even with no active tab reported', async () => {
  const h = await archiving({ windows: [win(1, [tab(1, { lastAccessed: OLD }), tab(2, { lastAccessed: OLD })], true)] });
  await h.call(`archiveSweep(${NOW})`);
  assert.deepStrictEqual(removed(h), [[2]]);
});

test('each tab is in the archive before it closes, with its address, title, favicon and close time', async () => {
  const h = await archiving({ windows: [win(1, [
    tab(1, { active: true }),
    tab(2, { lastAccessed: OLD, title: 'Docs', favIconUrl: 'https://example.com/favicon.ico' }),
    tab(3, { lastAccessed: OLD, favIconUrl: 'data:image/png;base64,' + 'A'.repeat(5000) }),
  ], true)] });
  let savedFirst = null;
  h.chrome.tabs.remove = async (ids) => { savedFirst = (h.local.archivedTabs || []).length; h.ran.push(['tabs.remove', ids]); };
  await h.call(`archiveSweep(${NOW})`);
  assert.strictEqual(savedFirst, 2, 'the archive was written before the tabs closed');
  assert.deepStrictEqual(h.local.archivedTabs[0],
    { id: NOW + '-2', url: 'https://example.com/2', title: 'Docs', favIconUrl: 'https://example.com/favicon.ico', archivedAt: NOW });
  assert.strictEqual(h.local.archivedTabs[1].favIconUrl, '', 'a large inline favicon is not kept');
});

test('the archive keeps the newest 200 entries and one entry per address', async () => {
  const older = Array.from({ length: 200 }, (_, i) =>
    ({ id: 'o' + i, url: 'https://old.example/' + i, title: '', favIconUrl: '', archivedAt: i }));
  older[5].url = 'https://example.com/2';
  const h = await archiving({ storage: { autoArchiveHours: 12, archivedTabs: older },
    windows: [win(1, [tab(1, { active: true }), tab(2, { lastAccessed: OLD })], true)] });
  await h.call(`archiveSweep(${NOW})`);
  const list = h.local.archivedTabs;
  assert.strictEqual(list.length, 200);
  assert.strictEqual(list[0].url, 'https://example.com/2');
  assert.strictEqual(list.filter(e => e.url === 'https://example.com/2').length, 1);
  assert.strictEqual(list[199].id, 'o199', 'the duplicate made room, so no other entry was dropped');
});

test('a full archive drops its oldest entry first', async () => {
  const older = Array.from({ length: 200 }, (_, i) =>
    ({ id: 'o' + i, url: 'https://old.example/' + i, title: '', favIconUrl: '', archivedAt: 1000 - i }));
  const h = await archiving({ storage: { autoArchiveHours: 12, archivedTabs: older },
    windows: [win(1, [tab(1, { active: true }), tab(2, { lastAccessed: OLD })], true)] });
  await h.call(`archiveSweep(${NOW})`);
  const list = h.local.archivedTabs;
  assert.deepStrictEqual([list.length, list[0].url, list[199].id], [200, 'https://example.com/2', 'o198']);
});

test('the app log gets counts and reasons, never an address or a title', async () => {
  const h = await archiving({ windows: [win(1, [
    tab(1, { active: true, lastAccessed: OLD, title: 'Secret plans' }),
    tab(2, { lastAccessed: OLD, title: 'Secret plans', url: 'https://private.example/x' }),
    tab(3, { lastAccessed: OLD, pinned: true, title: 'Secret plans' }),
  ], true)] });
  await h.call(`archiveSweep(${NOW})`);
  const line = logs(h).find(m => m.startsWith('Archive: closed'));
  assert.strictEqual(line, 'Archive: closed 1 of 1 tabs idle over 12 h; kept 1 active, 1 pinned; archive holds 1');
  logs(h).forEach(m => assert.ok(!/Secret|private\.example|example\.com/.test(m), m));
});

test('a sweep that closes nothing writes nothing to the log', async () => {
  const h = await archiving({ windows: [win(1, [tab(1, { active: true, lastAccessed: NOW })], true)] });
  await h.call(`archiveSweep(${NOW})`);
  assert.deepStrictEqual(logs(h).filter(m => m.startsWith('Archive:')), []);
});

test('a popup click restores an archived tab and takes it out of the archive', async () => {
  const entries = [
    { id: 'a', url: 'https://a.example/', title: 'A', favIconUrl: '', archivedAt: 2 },
    { id: 'b', url: 'https://b.example/', title: 'B', favIconUrl: '', archivedAt: 1 },
  ];
  const h = await archiving({ storage: { archivedTabs: entries } });
  let reply;
  h.chrome.runtime.onMessage.emit({ action: 'archive_restore', id: 'b' }, {}, (r) => { reply = r; });
  await h.call('archiveQueue');
  await settle();
  assert.deepStrictEqual(plain(h.created), [{ url: 'https://b.example/', active: true }]);
  assert.deepStrictEqual(h.local.archivedTabs.map(e => e.id), ['a']);
  assert.deepStrictEqual(plain(reply), { ok: true });
  assert.ok(logs(h).includes('Archive: restored 1 tab; archive holds 1'));
});

test('the command bar lists an archived tab once, as archived, and opening it takes it out', async () => {
  const closedAt = Date.now();
  const entry = { id: 'z', url: 'https://zed.dev/docs', title: 'Zed docs', favIconUrl: '', archivedAt: closedAt };
  const h = await archiving({
    storage: { autoArchiveHours: 12, archivedTabs: [entry] },
    windows: [win(1, [tab(10, { active: true })], true)],
    closed: [{ lastModified: closedAt / 1000, tab: { sessionId: 's1', url: 'https://zed.dev/docs', title: 'Zed docs' } }],
    history: [{ url: 'https://zed.dev/docs', title: 'Zed docs', visitCount: 2, lastVisitTime: Date.now() }],
  });
  await h.call(`commandBarOpen("new_tab")`);
  await h.call(`commandBarQuery({ query: "zed docs", seq: 7 })`);
  const rows = h.lastSent('command_bar_results').results.filter(r => r.url === 'https://zed.dev/docs');
  assert.deepStrictEqual(rows.map(r => [r.kind, r.hint]), [['archived', 'Archived']]);
  await h.call(`commandBarChoose({ item: ${JSON.stringify(rows[0])}, text: "zed docs" })`);
  assert.deepStrictEqual(plain(h.created).map(c => c.url), ['https://zed.dev/docs']);
  assert.deepStrictEqual(h.local.archivedTabs, []);
});

test('a tab the user closed is still a closed tab, even when an old archive entry has its address', async () => {
  const entry = { id: 'z', url: 'https://zed.dev/docs', title: 'Zed docs', favIconUrl: '', archivedAt: Date.now() - 48 * HOUR };
  const h = await archiving({
    storage: { autoArchiveHours: 12, archivedTabs: [entry] },
    windows: [win(1, [tab(10, { active: true })], true)],
    closed: [{ lastModified: Date.now() / 1000 - 30, tab: { sessionId: 's1', url: 'https://zed.dev/docs', title: 'Zed docs' } }],
  });
  await h.call(`commandBarOpen("new_tab")`);
  await h.call(`commandBarQuery({ query: "zed docs", seq: 7 })`);
  const rows = h.lastSent('command_bar_results').results.filter(r => r.url === 'https://zed.dev/docs');
  assert.deepStrictEqual(rows.map(r => r.kind), ['closed']);
});

test('an incognito command bar shows no archived tabs', async () => {
  const entry = { id: 'z', url: 'https://zed.dev/docs', title: 'Zed docs', favIconUrl: '', archivedAt: 1 };
  const h = await archiving({
    storage: { autoArchiveHours: 12, archivedTabs: [entry] },
    windows: [Object.assign(win(1, [tab(10, { active: true, incognito: true })], true), { incognito: true })],
  });
  await h.call(`commandBarOpen("new_tab")`);
  await h.call(`commandBarQuery({ query: "zed docs", seq: 7 })`);
  assert.ok(!h.lastSent('command_bar_results').results.some(r => r.kind === 'archived'));
});
