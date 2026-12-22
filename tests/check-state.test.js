// the page never keeps showing an update check that has ended
const test = require('node:test');
const {create, eq, ok} = require('./harness');

// Everything that says "checking": the Updater card, the button, the rows.
function idle(h, label) {
  eq(h.card('updater').value, 'Idle', label + ': card');
  eq(h.btn('dbu-check'), {disabled: false, label: 'Check for Updates'}, label + ': button');
  ok(!h.rows().some(r => r.upd === 'Checking'), label + ': no row says Checking');
}

test('a check whose list reload fails ends as idle, and says the list may be stale', async () => {
  const h = await create();
  h.server.injectFailures('ContainerList.php', 1);
  h.click('#dbu-check');
  await h.tick(1000);
  eq(h.card('updater').value, 'Checking', 'checking at first');
  await h.tick(9000);
  idle(h, 'after the check');
  eq(h.dbu.notice.title, 'Could not refresh the container list', 'stale list reported');
});

test('a failed check stays reported when the list reload fails too', async () => {
  const h = await create();
  h.server.injectFailures('POST CheckUpdates.php', 1);
  h.server.injectFailures('ContainerList.php', 1);
  h.click('#dbu-check');
  await h.tick(10000);
  idle(h, 'after the failed check');
  ok(/check failed/i.test(h.dbu.notice.title), 'check failure kept: ' + h.dbu.notice.title);
});

test('a check from the Containers tab whose list reload fails ends as idle', async () => {
  const h = await create();
  h.server.injectFailures('ContainerList.php', 1);
  h.stockCheckAll();
  await h.tick(1000);
  eq(h.card('updater').value, 'Checking', 'checking at first');
  await h.tick(9000);
  idle(h, 'after the stock check');
});

test('a run that cannot start because the list does not load leaves Update Selected usable', async () => {
  const h = await create();
  h.tickRow('alpha');
  h.server.injectFailures('ContainerList.php', 1);
  h.click('#dbu-update');
  h.confirm();
  await h.tick(1000);
  ok(!h.dbu.run, 'no run');
  eq(h.btn('dbu-update').disabled, false, 'button usable again');
});
