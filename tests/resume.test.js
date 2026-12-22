// a reload, or coming back later, picks a run up again
const test = require('node:test');
const {create, eq, ok} = require('./harness');

async function startRun(h, names) {
  names.forEach(n => h.tickRow(n));
  h.click('#dbu-update');
  h.confirm();
  await h.tick(600);
  ok(h.dbu.run, 'run started');
}

const saved = h => h.window.localStorage.getItem('dbu-run');
const fullLists = (h, since) => h.req('ContainerList.php').filter(r => r.t >= since && !/mode=ids/.test(r.url));

test('a reload mid-run follows the run to its end', async () => {
  const h = await create();
  const t0 = h.dbu.checkedAt;
  await startRun(h, ['alpha', 'beta']);
  await h.tick(3000);
  ok(saved(h), 'run saved');
  const reloadedAt = h.clock.now;
  const h2 = await create({reload: h});
  ok(h2.dbu.run, 'run picked up after the reload');
  eq(h2.dbu.run.names, ['alpha', 'beta'], 'same containers');
  eq(h2.rows().map(r => r.name), ['alpha', 'beta'], 'rows from the saved list');
  ok(/Updating/i.test(h2.row('alpha').upd), 'alpha shows updating: ' + h2.row('alpha').upd);
  ok(/Queued/i.test(h2.row('beta').upd), 'beta shows queued: ' + h2.row('beta').upd);
  eq(h2.btn('dbu-update').disabled, true, 'update locked');
  await h2.tick(4000);
  ok(h2.dbu.run, 'still following');
  eq(fullLists(h2, reloadedAt).length, 0, 'no full list while the updater runs');
  await h2.tick(30000);
  ok(!h2.dbu.run, 'run finished');
  eq(h2.dbu.result.updated, ['alpha', 'beta'], 'outcome');
  eq(saved(h2), null, 'saved run cleared');
  eq(h2.dbu.checkedAt, t0, '"Last check" kept at the last check');
});

test('a run that ended while the page was closed shows its outcome', async () => {
  const h = await create();
  const notes = () => h.req('LastCheckNote.php').length;
  await startRun(h, ['alpha', 'beta']);
  await h.tick(1000);
  const h2 = await create({reload: h, beforeBoot: async p => { await p.clock.tickAsync(40000); }});
  ok(!h2.server.busy(), 'updater finished before the page came back');
  await h2.tick(2000);
  ok(!h2.dbu.run, 'nothing left to follow');
  ok(h2.dbu.result, 'outcome shown');
  eq(h2.dbu.result.updated, ['alpha', 'beta'], 'outcome');
  ok(h2.visible('#dbu-result'), 'result banner visible');
  eq(saved(h2), null, 'saved run cleared');
  eq(notes(), 0, 'no "Last check" note: a check may have run since');
});

test('a saved run older than six hours is dropped', async () => {
  const h = await create();
  await startRun(h, ['alpha']);
  await h.tick(30000);
  const stale = JSON.parse('{"started":0,"names":["alpha"],"before":{"alpha":"x"},"wasRunning":{"alpha":true},"checkedBefore":1,"list":{"containers":[]}}');
  stale.started = h.clock.now - 7 * 3600 * 1000;
  const h2 = await create({reload: h, localStorage: {'dbu-run': JSON.stringify(stale)}});
  ok(!h2.dbu.run, 'not picked up');
  eq(saved(h2), null, 'cleared');
  eq(h2.rows().map(r => r.name), ['beta'], 'fresh list: only beta still has an update');
});

test('an unreadable saved run is ignored', async () => {
  const h = await create({localStorage: {'dbu-run': '{not json'}});
  ok(!h.dbu.run, 'no run');
  ok(h.dbu.loaded && h.rows().length, 'list loaded');
  const h2 = await create({localStorage: {'dbu-run': JSON.stringify({started: Date.UTC(2026, 11, 22, 12, 0, 0), names: []})}});
  ok(!h2.dbu.run, 'no run from an empty one');
  eq(saved(h2), null, 'cleared');
});

test('stop tracking forgets the saved run', async () => {
  const h = await create();
  await startRun(h, ['alpha']);
  h.server.injectFailures('ContainerList.php', -1);
  h.server.injectFailures('StartCommand.php', -1);
  await h.tick(30000);
  h.click('#dbu-stoptrack');
  await h.tick(100);
  eq(saved(h), null, 'cleared');
});
