// "Last check" is the time of the last check, not of the last update
const test = require('node:test');
const {create, eq, ok} = require('./harness');

async function runUpdate(h, names) {
  names.forEach(n => h.tickRow(n));
  h.click('#dbu-update'); h.confirm();
  await h.tick(30000);
  ok(!h.dbu.run && h.dbu.result, 'run finished');
}

test('an update run does not move "Last check"', async () => {
  const h = await create();
  const t0 = h.dbu.checkedAt;
  ok(t0 > 0, 'checked before');
  await runUpdate(h, ['alpha']);
  eq(h.dbu.checkedAt, t0, 'last check unchanged after the run');
  ok(!/just now/.test(h.card('checked').value), 'card is not "just now": ' + h.card('checked').value);
  // and it sticks across a reload of the list
  h.dbu.load(); await h.tick(500);
  eq(h.dbu.checkedAt, t0, 'still unchanged after reload');
});

test('a real check after the run moves it', async () => {
  const h = await create();
  await runUpdate(h, ['alpha']);
  h.click('#dbu-check');
  await h.tick(6000);
  ok(h.nowSec() - h.dbu.checkedAt < 10, 'moved to the check: ' + (h.nowSec() - h.dbu.checkedAt) + ' s ago');
  ok(/just now/.test(h.card('checked').value), 'card says just now: ' + h.card('checked').value);
});

test('an offline check after the run leaves it at the last real check', async () => {
  const h = await create();
  const t0 = h.dbu.checkedAt;
  await runUpdate(h, ['alpha']);
  h.server.online = false;
  h.click('#dbu-check');
  await h.tick(6000);
  eq(h.dbu.checkedAt, t0, 'unchanged');
});

test('an update started from the Containers tab (seen starting) does not move it', async () => {
  const h = await create();
  const t0 = h.dbu.checkedAt;
  await h.tick(2000);
  h.$.post('/webGui/include/StartCommand.php', {cmd: 'update_container beta', start: 0});
  await h.tick(40000);
  ok(!h.dbu.busy, 'idle again');
  eq(h.dbu.checkedAt, t0, 'unchanged');
});

test('never checked stays never checked after an update', async () => {
  const h = await create({server: {checkedAt: 0}});
  h.dbu.view = 'all'; h.dbu.render();
  await runUpdate(h, ['alpha']);
  eq(h.dbu.checkedAt, 0, 'still never');
});
