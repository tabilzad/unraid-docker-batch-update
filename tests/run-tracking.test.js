// run tracking survives transient errors
const test = require('node:test');
const {create, eq, ok} = require('./harness');

async function startRun(h, names) {
  names.forEach(n => h.tickRow(n));
  h.click('#dbu-update');
  h.confirm();
  await h.tick(600);
}

test('happy path: both containers updated, result banner', async () => {
  const h = await create();
  await startRun(h, ['alpha', 'beta']);
  ok(h.dbu.run, 'run started');
  eq(h.openDockerCalls.length, 1, 'openDocker calls');
  await h.tick(20000);
  ok(!h.dbu.run, 'run finished');
  eq(h.dbu.result.updated, ['alpha', 'beta'], 'updated');
  eq(h.dbu.result.failed, [], 'failed');
});

test('one failed busy check mid-run does not end the run', async () => {
  const h = await create();
  await startRun(h, ['alpha', 'beta']);
  await h.tick(2000);
  h.server.injectFailures('StartCommand.php', 1);
  await h.tick(4000);
  ok(h.dbu.run, 'still tracking after a failed busy check');
  await h.tick(20000);
  ok(!h.dbu.run, 'finished');
  eq(h.dbu.result.updated, ['alpha', 'beta'], 'updated');
  eq(h.dbu.result.failed, [], 'nothing reported as failed');
});

test('lost contact is shown, and the run resolves correctly once contact returns', async () => {
  const h = await create();
  await startRun(h, ['alpha', 'beta']);
  h.server.injectFailures('ContainerList.php', -1, 'login');   // session expired: login page instead of JSON
  h.server.injectFailures('StartCommand.php', -1);
  await h.tick(30000);
  ok(h.dbu.run, 'still tracking (no verdict without evidence)');
  ok(/lost|connection/i.test(h.card('updater').value + ' ' + h.card('updater').sub), 'updater card says contact was lost: ' + JSON.stringify(h.card('updater')));
  h.server.fail = {};
  await h.tick(30000);
  ok(!h.dbu.run, 'finished after contact returned');
  eq(h.dbu.result.updated, ['alpha', 'beta'], 'updated');
});

test('a stuck run can be stopped by the user', async () => {
  const h = await create();
  await startRun(h, ['alpha']);
  h.server.injectFailures('ContainerList.php', -1);
  h.server.injectFailures('StartCommand.php', -1);
  await h.tick(30000);
  ok(h.$('#dbu-stoptrack').length && h.visible('#dbu-stoptrack'), 'stop tracking link shown');
  h.click('#dbu-stoptrack');
  await h.tick(100);
  ok(!h.dbu.run, 'tracking stopped');
  ok(!h.dbu.result, 'no outcome claimed');
});

test('a failed final fetch is retried instead of guessing (swept over timings)', async () => {
  const bad = [];
  for (let pull = 2000; pull <= 8000; pull += 150) {
    const h = await create({server: {pullMs: pull, listLatency: 1200, failListAfterEnd: 1}});
    await startRun(h, ['alpha']);
    await h.tick(30000);
    if (h.dbu.run || !h.dbu.result || h.dbu.result.updated.join() !== 'alpha') bad.push(pull);
  }
  eq(bad, [], 'pull durations with a wrong verdict');
});

test('no run starts when the fresh snapshot cannot be loaded', async () => {
  const h = await create();
  h.tickRow('alpha');
  h.click('#dbu-update');
  h.server.injectFailures('ContainerList.php', 1);
  h.confirm();
  await h.tick(1000);
  eq(h.openDockerCalls.length, 0, 'openDocker not called');
  ok(!h.dbu.run, 'no run');
  ok(h.swals.length >= 2 && /could not|failed/i.test(h.swals[h.swals.length - 1].opts.text || ''), 'error shown: ' + JSON.stringify(h.swals.map(s => s.opts.text)));
});

test('confirming twice starts one run', async () => {
  const h = await create();
  h.tickRow('alpha');
  h.click('#dbu-update');
  h.confirm(); h.confirm();
  await h.tick(1000);
  eq(h.openDockerCalls.length, 1, 'openDocker calls');
});

test('busy check failure before start does not start blindly', async () => {
  const h = await create();
  h.tickRow('alpha');
  h.click('#dbu-update');
  h.server.injectFailures('StartCommand.php', 1);
  h.confirm();
  await h.tick(1000);
  eq(h.openDockerCalls.length, 0, 'openDocker not called');
});
