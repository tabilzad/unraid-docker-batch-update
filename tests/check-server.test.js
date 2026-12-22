// the update check runs in the server; every page follows it, whoever started it
const test = require('node:test');
const {create, eq, ok} = require('./harness');

function idle(h, label) {
  eq(h.card('updater').value, 'Idle', label + ': card');
  eq(h.btn('dbu-check'), {disabled: false, label: 'Check for Updates'}, label + ': button');
  ok(!h.rows().some(r => r.upd === 'Checking'), label + ': no row says Checking');
}
function checking(h, label) {
  eq(h.card('updater').value, 'Checking', label + ': card');
  eq(h.btn('dbu-check').disabled, true, label + ': button locked');
  ok(h.dbu.locked(), label + ': updates locked');
}
const notice = h => h.dbu.notice ? h.dbu.notice.title + ': ' + h.dbu.notice.text : '';

test('a check longer than the web server waits is followed to its end', async () => {
  const h = await create({server: {checkMs: 90000, gatewayTimeout: 60000, newUpdates: {gamma: true}}});
  h.click('#dbu-check');
  await h.tick(1000);
  checking(h, 'started');
  await h.tick(70000);
  checking(h, 'past the gateway timeout');
  eq(h.dbu.notice, null, 'no failure reported');
  await h.tick(25000);
  idle(h, 'after the check');
  ok(/Update check finished: Updates available: 3 · New since the last check: 1/.test(notice(h)), notice(h));
  eq(h.server.checksRun, 1, 'one check');
});

test('a reload during a check shows it still running, and reports how it went', async () => {
  const h = await create({server: {checkMs: 20000}});
  h.click('#dbu-check');
  await h.tick(2000);
  const h2 = await create({reload: h});
  checking(h2, 'after the reload');
  ok(h2.rows().every(r => r.upd === 'Checking'), 'rows say Checking');
  await h2.tick(20000);
  idle(h2, 'after the check');
  ok(/^Update check finished: Updates available: 2$/.test(notice(h2)), notice(h2));
});

test('a check started on another page shows here and locks this page', async () => {
  const h = await create({server: {checkMs: 25000}});
  h.server.startCheck();
  await h.tick(16000);
  checking(h, 'seen by the busy watch');
  eq(h.card('updater').sub, '', 'no sub-text');
  await h.tick(12000);
  idle(h, 'after the check');
  ok(/Update check finished/.test(notice(h)), notice(h));
});

test('Check for Updates while another page\'s check runs joins it', async () => {
  const h = await create({server: {checkMs: 8000}});
  h.server.startCheck();
  h.click('#dbu-check');
  await h.tick(1000);
  checking(h, 'joined');
  await h.tick(10000);
  idle(h, 'after the check');
  eq(h.server.checksRun, 1, 'one check, not two');
  ok(/Update check finished/.test(notice(h)), notice(h));
});

test('a check that dies is reported as failed, not shown running', async () => {
  const h = await create({server: {checkMs: 30000}});
  h.click('#dbu-check');
  await h.tick(3000);
  h.server.killCheck();
  await h.tick(3000);
  idle(h, 'after it died');
  ok(/check failed: The check stopped before it finished/.test(notice(h)), notice(h));
});

test('no update run starts while a check runs on another page', async () => {
  const h = await create({server: {checkMs: 30000}});
  h.tickRow('alpha');
  h.server.startCheck();
  h.click('#dbu-update'); h.confirm();
  await h.tick(1000);
  ok(!h.dbu.run, 'no run');
  eq(h.openDockerCalls.length, 0, 'nothing handed to the updater');
  ok(/update check is running/.test(h.swals[h.swals.length - 1].opts.text), 'says why: ' + h.swals[h.swals.length - 1].opts.text);
  checking(h, 'the check shows');
});

test('the scheduled check shows as checking, and the list refreshes when it is done', async () => {
  const h = await create({server: {newUpdates: {gamma: true}}});
  eq(h.card('available').value, '2', 'two available before');
  h.server.startScheduled(20000);
  await h.tick(16000);
  checking(h, 'scheduled');
  eq(h.card('updater').sub, 'the scheduled check', 'says which');
  await h.tick(8000);
  idle(h, 'after it');
  eq(h.card('available').value, '3', 'gamma now has an update');
  eq(h.dbu.notice, null, 'no outcome claimed for a check this page did not run');
});

test('lost contact during a check is shown, and the outcome still arrives', async () => {
  const h = await create({server: {checkMs: 30000}});
  h.click('#dbu-check');
  await h.tick(1000);
  h.server.injectFailures('GET CheckUpdates.php', 4);
  await h.tick(12500);
  eq(h.card('updater'), {value: 'Connection lost', sub: 'retrying', tone: 'warn'}, 'lost');
  eq(h.btn('dbu-check').disabled, true, 'still locked');
  await h.tick(20000);
  idle(h, 'after the check');
  ok(/Update check finished/.test(notice(h)), notice(h));
});

test('without PHP-FPM the answer waits for the check, with the same outcome', async () => {
  const h = await create({server: {syncCheck: true, newUpdates: {gamma: true}}});
  h.click('#dbu-check');
  await h.tick(1000);
  checking(h, 'waiting');
  await h.tick(4000);
  idle(h, 'after the check');
  ok(/New since the last check: 1/.test(notice(h)), notice(h));
});

test('once the check has ended the page stops asking about it', async () => {
  const h = await create();
  h.click('#dbu-check');
  await h.tick(6000);
  idle(h, 'after the check');
  const gets = () => h.req('CheckUpdates.php').filter(r => r.type === 'GET').length;
  const n = gets();
  await h.tick(30000);
  ok(gets() - n <= 2, 'only the busy watch asks: ' + (gets() - n) + ' in 30 s');
});

test('following a check does not redraw the rows on every poll', async () => {
  const h = await create({server: {checkMs: 20000}});
  h.click('#dbu-check');
  await h.tick(1000);
  const row = h.$('#dbu-list tr[data-name="alpha"]')[0];
  await h.tick(10000);
  ok(row === h.$('#dbu-list tr[data-name="alpha"]')[0], 'same row element after 5 polls');
  checking(h, 'still');
});
