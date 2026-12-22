// picks survive view switches and list changes; the confirm dialog says what a run will do
const test = require('node:test');
const {create, ct, eq, ok} = require('./harness');

const names = h => h.$('.dbu-confirm li').map(function() { return h.$(this).attr('data-name'); }).get();
const flag = (h, n) => h.$('.dbu-confirm li[data-name="' + n + '"] .dbu-confirm-flag').text();

test('a forced pick survives a switch to the Available view and back', async () => {
  const h = await create();
  h.dbu.setView('all');
  h.tickRow('alpha');
  h.tickRow('gamma');   // up to date: a forced update
  eq(h.dbu.selectedNames(), ['alpha', 'gamma'], 'both picked');
  h.dbu.setView('available');
  eq(h.dbu.selectedNames(), ['alpha', 'gamma'], 'still both picked');
  eq(h.card('selected').value, '2', 'Selected card counts both');
  ok(/^1 hidden/.test(h.card('selected').sub), 'one hidden by the view: ' + h.card('selected').sub);
  eq(h.btn('dbu-update').label, 'Update Selected (2)', 'button counts both');
  h.dbu.setView('all');
  ok(h.row('gamma').checked, 'gamma ticked again in All');
});

test('picks of containers that are gone or can no longer be updated are dropped', async () => {
  const h = await create();
  h.dbu.setView('all');
  ['alpha', 'beta', 'gamma'].forEach(n => h.tickRow(n));
  h.server.containers = h.server.containers.filter(c => c.name !== 'beta');
  Object.assign(h.server.containers.find(c => c.name === 'gamma'), {updatable: false, reason: 'local'});
  h.dbu.load();
  await h.tick(500);
  eq(h.dbu.selectedNames(), ['alpha'], 'beta (gone) and gamma (not updatable) dropped');
  eq(Object.keys(h.dbu.selected), ['alpha'], 'and forgotten');
});

test('the confirm dialog marks forced updates and counts running containers', async () => {
  const h = await create({server: {containers: [
    ct('alpha'), ct('beta', {running: false}),
    ct('gamma', {state: 'current', local: 'cccccccccccc', remote: 'cccccccccccc'}),
    ct('delta', {state: 'unknown', running: false})
  ]}});
  h.dbu.setView('all');
  ['alpha', 'beta', 'gamma', 'delta'].forEach(n => h.tickRow(n));
  h.click('#dbu-update');
  eq(names(h), ['alpha', 'beta', 'gamma', 'delta'], 'all listed');
  eq(flag(h, 'alpha'), '', 'alpha has an update');
  eq(flag(h, 'beta'), '', 'beta has an update');
  eq(flag(h, 'gamma'), 'Up-to-date', 'gamma is forced');
  eq(flag(h, 'delta'), 'Not checked', 'delta is forced');
  const notes = h.text('.dbu-confirm-notes');
  ok(/pulled and recreated anyway/.test(notes), 'forced explained: ' + notes);
  ok(/stopped and started again by the update: 2/.test(notes), 'two running: ' + notes);
});

test('the confirm dialog has no notes for a plain update of stopped containers', async () => {
  const h = await create({server: {containers: [ct('alpha', {running: false})]}});
  h.tickRow('alpha');
  h.click('#dbu-update');
  eq(h.$('.dbu-confirm-notes').length, 0, 'no notes');
});

test('a shift-click range ends at the rows clicked, even after the list changed', async () => {
  const h = await create({server: {containers: ['a', 'b', 'c', 'd'].map(n => ct(n))}});
  h.tickRow('b');
  // a container appears above: every row moves down one place
  h.server.containers.unshift(ct('new'));
  h.dbu.load();
  await h.tick(500);
  h.shiftTickRow('d');
  eq(h.dbu.selectedNames(), ['b', 'c', 'd'], 'b to d');
});
