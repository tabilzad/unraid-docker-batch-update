// honest update-check state and feedback
const test = require('node:test');
const {create, ct, eq, ok} = require('./harness');
const all = h => h.text('#dbu');

test('offline check: no false all-clear, explicit warning', async () => {
  const h = await create({server: {online: false, containers: [ct('alpha', {state: 'current'}), ct('beta', {state: 'current'})]}});
  h.click('#dbu-check');
  await h.tick(6000);
  ok(!/Everything is up to date/.test(all(h)), 'no "Everything is up to date"');
  ok(/could not reach the internet/i.test(h.text('#dbu-notice')), 'offline notice: ' + h.text('#dbu-notice'));
  ok(h.visible('#dbu-notice'), 'notice visible');
  ok(h.card('available').tone !== 'ok', 'available card not green: ' + h.card('available').tone);
  ok(/not checked/i.test(h.card('available').sub), 'card mentions not checked: ' + h.card('available').sub);
});

test('never checked: says so instead of up to date', async () => {
  const h = await create({server: {checkedAt: 0, containers: [ct('alpha', {state: 'unknown', local: '', remote: ''}), ct('beta', {state: 'unknown', local: '', remote: ''})]}});
  ok(!/Everything is up to date/.test(all(h)), 'no all-clear');
  ok(/No update check has run/i.test(h.text('#dbu-empty')), 'never-checked empty state: ' + h.text('#dbu-empty'));
  eq(h.card('available').tone, 'neutral', 'available card neutral');
});

test('some unknown, none available: status unknown empty state', async () => {
  const h = await create({server: {containers: [ct('alpha', {state: 'current'}), ct('local', {state: 'unknown'})]}});
  ok(/Update status unknown/i.test(h.text('#dbu-empty')), 'unknown empty state: ' + h.text('#dbu-empty'));
});

test('everything current: still says up to date', async () => {
  const h = await create({server: {containers: [ct('alpha', {state: 'current'}), ct('compose', {state: 'unknown', updatable: false, reason: 'compose', manager: 'composeman'})]}});
  ok(/Everything is up to date/.test(h.text('#dbu-empty')), 'all clear: ' + h.text('#dbu-empty'));
  eq(h.card('available').tone, 'ok', 'green');
});

test('successful check reports its outcome, with new updates', async () => {
  const h = await create({server: {newUpdates: {gamma: true}}});
  h.click('#dbu-check');
  await h.tick(1000);
  ok(/check/i.test(h.btn('dbu-check').label), 'button shows checking: ' + h.btn('dbu-check').label);
  ok(/Checking/.test(h.row('alpha').upd), 'rows show checking: ' + h.row('alpha').upd);
  await h.tick(6000);
  const n = h.text('#dbu-notice');
  ok(/Update check finished/.test(n), 'finished notice: ' + n);
  ok(/New since the last check: 1/.test(n), 'new count: ' + n);
  ok(/Updates available: 3/.test(n), 'available count: ' + n);
  eq(h.btn('dbu-check').label, 'Check for Updates', 'button label restored');
});

test('failed check request is reported', async () => {
  const h = await create();
  h.server.injectFailures('POST CheckUpdates.php', 1);
  h.click('#dbu-check');
  await h.tick(6000);
  ok(/check failed/i.test(h.text('#dbu-notice')), 'failure notice: ' + h.text('#dbu-notice'));
});

test('list refresh failure is visible even when the table is hidden', async () => {
  const h = await create({server: {containers: [ct('alpha', {state: 'current'})]}});
  ok(!h.visible('#dbu-tablewrap'), 'table hidden (nothing available)');
  h.server.injectFailures('ContainerList.php', 1);
  h.dbu.load();
  await h.tick(500);
  ok(h.visible('#dbu-notice') && /Could not/.test(h.text('#dbu-notice')), 'error notice visible: ' + h.text('#dbu-notice'));
  h.dbu.load();
  await h.tick(500);
  ok(!h.visible('#dbu-notice'), 'notice cleared after a good load');
});

test('initial load failure is visible', async () => {
  const h = await create({noWait: true, inject: s => s.injectFailures('ContainerList.php', 1)});
  await h.tick(500);
  ok(h.visible('#dbu-tablewrap') && /Could not load/.test(h.text('#dbu-list')), 'error row visible: ' + h.text('#dbu-list'));
  ok(!h.visible('#dbu-empty'), 'no empty state underneath');
  // a later render (busy check, click on a chip) must not wipe it
  h.click('#dbu .dbu-chip[data-view="all"]');
  await h.tick(16000);
  ok(/Could not load/.test(h.text('#dbu-list')), 'error row survives renders: ' + h.text('#dbu-list'));
  eq(h.card('available').value, '–', 'cards keep their placeholder');
});
