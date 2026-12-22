// Unraid 7.4 task queue: an update waiting behind another docker task counts as busy
const test = require('node:test');
const {create, eq, ok} = require('./harness');

const QUEUE = {server: {taskQueue: true}};

async function startRun(h, names) {
  names.forEach(n => h.tickRow(n));
  h.click('#dbu-update');
  h.confirm();
  await h.tick(600);
}

test('a run queued behind another docker task is followed until it has run', async () => {
  const h = await create(QUEUE);
  // another docker task (no update_container process) gets in just before ours
  h.server.onCreateTask = () => { h.server.onCreateTask = null; h.server.createTask({cmd: 'other_task', ms: 8000}); };
  await startRun(h, ['alpha', 'beta']);
  ok(h.dbu.run, 'run started');
  eq(h.server.tasks.map(t => t.status), ['running', 'queued'], 'ours waits in the queue');
  await h.tick(6000);
  ok(h.dbu.run, 'still followed while queued');
  eq(h.dbu.result, null, 'no outcome yet');
  await h.tick(30000);
  ok(!h.dbu.run, 'run finished');
  eq(h.dbu.result.updated, ['alpha', 'beta'], 'both updated');
  eq(h.dbu.result.failed, [], 'nothing reported as not updated');
});

test('no run starts while a docker task is queued or running', async () => {
  const h = await create(QUEUE);
  h.server.createTask({cmd: 'other_task', ms: 20000});
  await startRun(h, ['alpha']);
  ok(!h.dbu.run, 'no run');
  eq(h.openDockerCalls.length, 0, 'nothing handed to the updater');
  ok(/already running/.test(h.swals[h.swals.length - 1].opts.text), 'busy message shown');
});

test('the Updater card shows a docker task from elsewhere, and idle once it is done', async () => {
  const h = await create(QUEUE);
  h.server.createTask({cmd: 'other_task', ms: 20000});
  await h.tick(16000);
  eq(h.card('updater').value, 'Running', 'busy');
  ok(/another tab/.test(h.card('updater').sub), 'started elsewhere: ' + h.card('updater').sub);
  eq(h.btn('dbu-check').disabled, true, 'check locked');
  await h.tick(12000);
  eq(h.card('updater').value, 'Idle', 'idle again');
});

test('without the task queue (7.3) the task list is never asked for', async () => {
  const h = await create();
  await startRun(h, ['alpha']);
  await h.tick(30000);
  ok(!h.dbu.run && h.dbu.result, 'run finished');
  eq(h.req('TaskCommand.php').length, 0, 'no task list requests');
});

test('a createTask without the queue endpoint is asked once, then pgrep alone', async () => {
  const h = await create({beforeBoot: p => { p.window.createTask = function() {}; }});
  await h.tick(40000);
  eq(h.req('TaskCommand.php').length, 1, 'one request, answered 404');
  await startRun(h, ['alpha']);
  await h.tick(30000);
  eq(h.dbu.result && h.dbu.result.updated, ['alpha'], 'runs work on pgrep alone');
});
