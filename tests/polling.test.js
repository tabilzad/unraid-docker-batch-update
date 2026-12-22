// while a run is followed, polling never calls the full (getAllInfo) list
const test = require('node:test');
const {create, eq, ok} = require('./harness');

test('no full-list requests between the start snapshot and the end of the run', async () => {
  const h = await create();
  h.tickRow('alpha'); h.tickRow('beta');
  h.click('#dbu-update'); h.confirm();
  await h.tick(400);
  ok(h.dbu.run, 'run');
  const tStart = h.clock.now;
  let tEnd = null;
  for (let i = 0; i < 200 && h.dbu.run; i++) await h.tick(100);
  tEnd = h.clock.now;
  ok(!h.dbu.run, 'finished');
  const full = h.server.requests.filter(r => /ContainerList\.php/.test(r.url) && !/mode=ids/.test(r.url) && r.inRun);
  eq(full.length, 0, 'full list requests during the run');
  const ids = h.server.requests.filter(r => /ContainerList\.php\?mode=ids/.test(r.url));
  ok(ids.length >= 3, 'polled the ids mode: ' + ids.length);
  eq(h.dbu.result.updated, ['alpha', 'beta'], 'outcome');
});

test('the State column follows the container while it is updated', async () => {
  const h = await create({server: {pullMs: 1000, stopMs: 4000, createMs: 4000}});
  h.tickRow('alpha');
  h.click('#dbu-update'); h.confirm();
  const seen = new Set();
  for (let i = 0; i < 150 && (h.dbu.run || i < 5); i++) { await h.tick(200); const r = h.row('alpha'); if (r) seen.add(r.state); }
  ok(seen.has('Stopped'), 'saw it stopped: ' + [...seen]);
  ok(seen.has('Removed'), 'saw it removed: ' + [...seen]);
  await h.tick(500);   // the list reload that follows the run
  eq(h.row('alpha').state, 'Started', 'running again at the end');
});

test('a stock check finishing during a run does not load the full list', async () => {
  const h = await create({server: {pullMs: 20000}});
  h.tickRow('alpha');
  h.click('#dbu-update'); h.confirm();
  await h.tick(1000);
  const t = h.clock.now;
  h.stockCheckAll();
  await h.tick(8000);
  ok(h.dbu.run, 'still running');
  const full = h.server.requests.filter(r => /ContainerList\.php/.test(r.url) && !/mode=ids/.test(r.url) && r.t > t);
  eq(full.length, 0, 'full list requests');
  ok(!h.dbu.checkSource(), 'checking state cleared');
});
