// while an update check runs, a banner says so, for how long, and what to expect
const test = require('node:test');
const {create, eq, ok} = require('./harness');

const banner = h => ({
  title: h.text('#dbu-notice .dbu-result-title'),
  text: h.text('#dbu-notice .dbu-result-text'),
  elapsed: h.text('#dbu-notice .dbu-elapsed'),
  tone: h.$('#dbu-notice').attr('data-tone'),
  dismiss: h.$('#dbu-notice .dbu-dismiss').length > 0
});

test('a running check shows a banner with what to expect and the time taken', async () => {
  const h = await create({server: {checkMs: 60000}});
  h.click('#dbu-check');
  await h.tick(1000);
  ok(h.visible('#dbu-notice'), 'banner shown');
  const b = banner(h);
  ok(/^Checking for updates… · 0:01$/.test(b.title), b.title);
  ok(/can take a few minutes\. Updates can start once it has finished\. It carries on if you leave or reload this page/.test(b.text), b.text);
  eq([b.tone, b.dismiss], ['info', false], 'info, nothing to dismiss');
  await h.tick(30000);
  eq(banner(h).elapsed, '· 0:31', 'counts up');
});

test('the outcome replaces the banner in the same place', async () => {
  const h = await create();
  h.click('#dbu-check');
  await h.tick(1000);
  ok(/Checking for updates/.test(banner(h).title), 'banner first');
  await h.tick(6000);
  const b = banner(h);
  ok(/^Update check finished/.test(b.title), b.title);
  eq([b.tone, b.dismiss, b.elapsed], ['ok', true, ''], 'an outcome, dismissable, no clock');
});

test('only the elapsed time is rewritten while the check runs, and screen readers skip it', async () => {
  const h = await create({server: {checkMs: 60000}});
  h.click('#dbu-check');
  await h.tick(1000);
  const box = h.$('#dbu-notice')[0], elapsed = h.$('#dbu-notice .dbu-elapsed')[0];
  eq(h.$('#dbu-notice').attr('role'), 'status', 'the box is a live region');
  eq(elapsed.getAttribute('aria-hidden'), 'true', 'the clock is hidden from it');
  let other = 0, clock = 0;
  new h.window.MutationObserver(ms => ms.forEach(m => { if (elapsed.contains(m.target)) clock++; else other++; }))
    .observe(box, {childList: true, subtree: true, characterData: true, attributes: true});
  await h.tick(10000);   // five status polls, a busy watch, ten clock ticks
  eq(other, 0, 'nothing else written');
  ok(clock >= 10, 'clock written each second: ' + clock);
});

test('a long check says once that it is still going', async () => {
  const h = await create({server: {checkMs: 400000}});
  h.click('#dbu-check');
  await h.tick(178000);
  ok(!/Still checking/.test(banner(h).text), 'not yet: ' + banner(h).text);
  await h.tick(3000);
  ok(/Still checking: a registry that is slow to answer holds up the whole check/.test(banner(h).text), banner(h).text);
  eq(banner(h).elapsed, '· 3:01', 'minutes');
});

test('after a reload the time counts from the start of the check, not the reload', async () => {
  const h = await create({server: {checkMs: 120000}});
  h.click('#dbu-check');
  await h.tick(40000);
  const h2 = await create({reload: h});
  ok(/^· 0:4\d$/.test(banner(h2).elapsed), banner(h2).elapsed);
  ok(/Checking for updates/.test(banner(h2).title), 'banner after the reload');
});

test('the scheduled check says what it is, and shows no made-up time', async () => {
  const h = await create();
  h.server.startScheduled(20000);
  await h.tick(16000);
  const b = banner(h);
  ok(/^The scheduled update check is running\. Updates can start once it has finished/.test(b.text), b.text);
  eq(b.elapsed, '', 'start not known');
});

test('a check from the Containers tab shows the banner too', async () => {
  const h = await create({server: {checkMs: 8000}});
  h.stockCheckAll();
  await h.tick(3000);
  const b = banner(h);
  ok(/^Started from the Containers tab/.test(b.text), b.text);
  eq(b.elapsed, '· 0:03', 'counts from the request');
  await h.tick(7000);
  ok(!h.visible('#dbu-notice'), 'gone when it ends: ' + h.text('#dbu-notice'));
});

test('an earlier outcome does not come back after a check that gives none', async () => {
  const h = await create();
  h.click('#dbu-check');
  await h.tick(6000);
  ok(/Update check finished/.test(banner(h).title), 'outcome of the first');
  h.server.startScheduled(10000);
  await h.tick(30000);
  ok(!h.visible('#dbu-notice'), 'nothing left over: ' + h.text('#dbu-notice'));
});

test('lost contact during a check shows in the banner', async () => {
  const h = await create({server: {checkMs: 30000}});
  h.click('#dbu-check');
  await h.tick(1000);
  h.server.injectFailures('GET CheckUpdates.php', 4);
  await h.tick(12500);
  ok(/Connection lost · retrying/.test(banner(h).text), banner(h).text);
  await h.tick(20000);
  ok(/Update check finished/.test(banner(h).title), banner(h).title);
});

test('the clock stops with the check', async () => {
  const h = await create();
  h.click('#dbu-check');
  await h.tick(6000);
  eq(h.dbu.elapsedTimer, null, 'no timer left');
});
