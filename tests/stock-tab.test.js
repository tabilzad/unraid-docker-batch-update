// the page's buttons and list stay in step with the stock Containers tab
const test = require('node:test');
const {create, eq, ok} = require('./harness');

test('stock list reload after page load does not enable Update Selected', async () => {
  const h = await create();
  h.window.loadlist();
  await h.tick(1000);
  eq(h.btn('dbu-update').disabled, true, 'update disabled with nothing selected');
});

test('stock list reload during a run leaves Check for Updates disabled', async () => {
  const h = await create();
  h.tickRow('alpha'); h.click('#dbu-update'); h.confirm();
  await h.tick(1500);
  ok(h.dbu.run, 'run');
  h.window.loadlist();
  await h.tick(500);
  eq(h.btn('dbu-check').disabled, true, 'check disabled during run');
  eq(h.btn('dbu-update').disabled, true, 'update disabled during run');
});

test('a check started from the Containers tab shows here and refreshes this list', async () => {
  const h = await create({server: {newUpdates: {gamma: true}}});
  eq(h.card('available').value, '2', 'two available before');
  h.stockCheckAll();
  await h.tick(1000);
  ok(/check/i.test(h.card('updater').value), 'updater card says checking: ' + JSON.stringify(h.card('updater')));
  eq(h.btn('dbu-check').disabled, true, 'check disabled while the stock check runs');
  await h.tick(6000);
  eq(h.card('available').value, '3', 'gamma now has an update');
  eq(h.btn('dbu-check').disabled, false, 'check enabled again');
});

test('guards refuse to start while another update runs', async () => {
  const h = await create({server: {pullMs: 60000}});
  h.$.post('/webGui/include/StartCommand.php', {cmd: 'update_container gamma', start: 0});
  await h.tick(200);
  h.tickRow('alpha');
  h.dbu.update();
  h.dbu.checkForUpdates();
  await h.tick(200);
  // the busy watch may not have seen it yet; the guards must still hold once it has
  await h.tick(16000);
  ok(h.dbu.busy, 'busy seen');
  // (the page asks CheckUpdates.php about running checks with GETs; a POST starts one)
  const starts = () => h.req('DockerUpdate.php').length + h.req('CheckUpdates.php').filter(r => r.type === 'POST').length;
  const swals = h.swals.length, checks = starts();
  h.dbu.update(); h.dbu.checkForUpdates();
  await h.tick(200);
  eq(h.swals.length, swals, 'no confirm dialog while busy');
  eq(starts(), checks, 'no check while busy');
});

test('an older list response does not overwrite a newer one', async () => {
  const h = await create();
  let n = 0;
  h.server.listLatencyFn = () => (++n === 1 ? 3000 : 50);
  h.dbu.load();                                   // slow, sees alpha running
  await h.tick(100);
  h.server.containers[0].running = false;         // alpha stopped
  h.dbu.load();                                   // fast, sees alpha stopped
  await h.tick(4000);
  eq(h.dbu.byName.alpha.running, false, 'newest data kept');
});

test('a stock list reload (container stopped on the Containers tab) refreshes this list', async () => {
  const h = await create();
  await h.tick(5000);
  h.server.containers[0].running = false;
  h.window.loadlist();
  await h.tick(1000);
  eq(h.row('alpha').state, 'Stopped', 'alpha shown stopped');
});

test('a stock update started on this page is noticed without waiting for the 15 s watch', async () => {
  const h = await create();
  await h.tick(1000);
  h.$.post('/webGui/include/StartCommand.php', {cmd: 'update_container ' + encodeURIComponent('gamma'), start: 0});
  await h.tick(1500);
  ok(h.dbu.busy, 'busy noticed quickly');
});
