// a run's outcome distinguishes missing / not running / not updated
const test = require('node:test');
const {create, ct, eq, ok} = require('./harness');

async function run(h, names) {
  h.dbu.setView('all');
  names.forEach(n => h.tickRow(n));
  h.click('#dbu-update'); h.confirm();
  await h.tick(40000);
  ok(!h.dbu.run && h.dbu.result, 'run finished');
}

test('a container removed but not recreated is reported missing', async () => {
  const h = await create({server: {createFail: {beta: true}}});
  await run(h, ['alpha', 'beta']);
  eq(h.dbu.result.updated, ['alpha'], 'updated');
  eq(h.dbu.result.missing, ['beta'], 'missing');
  eq(h.dbu.result.failed, [], 'not "not updated"');
  eq(h.$('#dbu-result').attr('data-tone'), 'bad', 'banner tone');
  ok(/no longer exist/i.test(h.text('#dbu-result')), 'banner explains: ' + h.text('#dbu-result'));
  ok(/User templates/i.test(h.text('#dbu-result')), 'banner says how to recreate');
});

test('updated but not running afterwards is flagged', async () => {
  const h = await create({server: {startFail: {alpha: true}}});
  await run(h, ['alpha', 'beta']);
  eq(h.dbu.result.updated, ['beta'], 'updated cleanly');
  eq(h.dbu.result.stopped, ['alpha'], 'updated but not running');
  eq(h.$('#dbu-result').attr('data-tone'), 'warn', 'banner tone');
  ok(/not running/i.test(h.text('#dbu-result')), 'banner explains: ' + h.text('#dbu-result'));
  ok(/not running/i.test(h.row('alpha').upd), 'row says so: ' + h.row('alpha').upd);
});

test('a container that was stopped before is not flagged', async () => {
  const h = await create({server: {containers: [ct('alpha', {running: false}), ct('beta')]}});
  await run(h, ['alpha']);
  eq(h.dbu.result.updated, ['alpha'], 'updated');
  eq(h.dbu.result.stopped, [], 'not flagged');
  eq(h.$('#dbu-result').attr('data-tone'), 'ok', 'green');
});

test('a failed pull is "not updated", with the system log hint', async () => {
  const h = await create({server: {pullFail: {alpha: true}}});
  await run(h, ['alpha', 'beta']);
  eq(h.dbu.result.failed, ['alpha'], 'not updated');
  eq(h.dbu.result.missing, [], 'not missing');
  ok(/system log/i.test(h.text('#dbu-result')), 'hint: ' + h.text('#dbu-result'));
});
