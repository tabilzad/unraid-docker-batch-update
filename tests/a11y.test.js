// keyboard and screen reader use
const test = require('node:test');
const {create, eq, ok} = require('./harness');

const key = (h, el, k) => el.dispatchEvent(new h.window.KeyboardEvent('keydown', {key: k, bubbles: true, cancelable: true}));
const cb = (h, name) => h.$('#dbu-list tr[data-name="' + name + '"] input.dbu-sel')[0];

test('the page links are buttons for the keyboard, and never follow "#"', async () => {
  const h = await create();
  h.tickRow('alpha');
  const links = h.$('#dbu a.dbu-link').get();
  ok(links.length >= 2, 'links found');
  links.forEach(a => {
    eq(a.getAttribute('href'), '#', a.id + ' has an href');
    eq(a.getAttribute('role'), 'button', a.id + ' is a button');
  });
  key(h, h.$('#dbu-clear')[0], ' ');
  eq(h.dbu.selectedNames(), [], 'Space on "Clear selection" cleared it');
  h.tickRow('alpha');
  const ev = new h.window.MouseEvent('click', {bubbles: true, cancelable: true});
  h.$('#dbu-clear')[0].dispatchEvent(ev);
  ok(ev.defaultPrevented, 'the "#" is not followed');
  eq(h.dbu.selectedNames(), [], 'click cleared it too');
});

test('a row checkbox keeps the focus when the list is redrawn', async () => {
  const h = await create();
  cb(h, 'alpha').focus();
  cb(h, 'alpha').click();
  ok(h.dbu.selected.alpha, 'picked');
  ok(h.document.activeElement === cb(h, 'alpha'), 'focus on the new alpha checkbox');
  h.dbu.load();
  await h.tick(500);
  ok(h.document.activeElement === cb(h, 'alpha'), 'and after a reload of the list');
});

test('select all shows a mixed state while only some shown rows are picked', async () => {
  const h = await create();
  const all = () => ({checked: h.$('#dbu-checkall').prop('checked'), mixed: h.$('#dbu-checkall').prop('indeterminate')});
  eq(all(), {checked: false, mixed: false}, 'none');
  h.tickRow('alpha');
  eq(all(), {checked: false, mixed: true}, 'some');
  h.tickRow('beta');
  eq(all(), {checked: true, mixed: false}, 'all');
});

test('one hour and one day read in the singular', async () => {
  let h = await create({server: {checkedAt: Math.floor(Date.UTC(2026, 11, 22, 11, 0, 0) / 1000)}});
  eq(h.card('checked').value, '1 hour ago', 'an hour');
  h = await create({server: {checkedAt: Math.floor(Date.UTC(2026, 11, 22, 9, 0, 0) / 1000)}});
  eq(h.card('checked').value, '3 hours ago', 'three hours');
  h = await create({server: {checkedAt: Math.floor(Date.UTC(2026, 11, 21, 6, 0, 0) / 1000)}});
  eq(h.card('checked').value, '1 day ago', 'a day');
});

test('the Updater card is announced, and only when its text changes', async () => {
  const h = await create();
  eq(h.$('#dbu-card-updater').attr('aria-live'), 'polite', 'live region');
  eq(h.$('#dbu-result').attr('role'), 'status', 'run outcome is a status');
  let changes = 0;
  new h.window.MutationObserver(m => { changes += m.length; })
    .observe(h.$('#dbu-card-updater')[0], {childList: true, subtree: true, characterData: true});
  h.dbu.render(); h.dbu.render(); h.dbu.renderCards();
  await h.tick(0);
  eq(changes, 0, 'no rewrite while idle');
  h.click('#dbu-check');
  await h.tick(0);
  ok(changes > 0, 'checking is announced');
});

test('controls have names', async () => {
  const h = await create();
  eq(cb(h, 'alpha').getAttribute('aria-label'), 'alpha', 'row checkbox');
  ok(h.$('#dbu-search').attr('aria-label'), 'search box');
  ok(h.$('#dbu .dbu-chips').attr('aria-label'), 'view group');
  h.tickRow('alpha'); h.tickRow('beta');
  h.click('#dbu-update');
  const up = h.$('.dbu-confirm li[data-name="beta"] .dbu-mv-up')[0];
  ok(/beta/.test(up.getAttribute('aria-label')), 'arrow names its row: ' + up.getAttribute('aria-label'));
  up.focus();
  h.$(up).trigger('click');
  eq(h.$('.dbu-confirm li').map(function() { return h.$(this).attr('data-name'); }).get(), ['beta', 'alpha'], 'moved up');
  ok(h.document.activeElement === up, 'arrow keeps the focus');
});
