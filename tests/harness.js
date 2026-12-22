// Test harness for the Batch Update page.
//
// Loads the real DockerBatchUpdate.page markup and javascript/batch.js into
// jsdom with jQuery and fake timers, against a scripted fake Unraid server. The
// fake emulates what the page talks to: this plugin's endpoints, the stock
// StartCommand.php (busy check), DockerUpdate.php (update check),
// DockerContainers.php and loadlist() of the stock Containers tab (which
// enables every input[type=button] on the page), openDocker(), and the stock
// update_container script (pull, stop, remove, recreate, per container, with
// failures on request), and the stock scheduled update check. It models the
// stock behaviour as read from unraid/webgui 7.3, and on request
// (server.taskQueue) the 7.4 task queue that openDocker goes through there.
// When that behaviour changes, this file has to follow.
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const assert = require('node:assert/strict');
const FakeTimers = require('@sinonjs/fake-timers');

const BASE = path.join(__dirname, '..', 'src/usr/local/emhttp/plugins/docker.batch.update');

function pageHtml() {
  let page = fs.readFileSync(path.join(BASE, 'DockerBatchUpdate.page'), 'utf8');
  page = page.slice(page.indexOf('\n---\n') + 5);
  page = page.replace(/<link[^>]*batch\.css[^>]*>/, '');
  page = page.replace(/<script src="<\?autov\([^)]*\)\?>"><\/script>/g, '');
  page = page.replace(/<\?=htmlspecialchars\(\$dbuTheme\)\?>/g, 'black');
  page = page.replace(/<\?(PHP|php)?[\s\S]*?\?>/g, '');
  page = page.replace(/_\(([\s\S]*?)\)_/g, '$1');
  return page;
}

function ct(name, o) {
  return Object.assign({
    name, id: name + '-id0', image: 'repo/' + name + ':latest', icon: '', running: true, paused: false,
    autostart: true, state: 'available', local: 'aaaaaaaaaaaa', remote: 'bbbbbbbbbbbb', updatable: true, reason: '',
    manager: 'dockerman'
  }, o || {});
}

class FakeServer {
  constructor(h, opts) {
    this.h = h;
    opts = opts || {};
    this.containers = opts.containers || [ct('alpha'), ct('beta'), ct('gamma', {state: 'current', local: 'cccccccccccc', remote: 'cccccccccccc'})];
    this.checkedAt = opts.checkedAt === undefined ? h.nowSec() - 3600 : opts.checkedAt;
    this.statusMtime = this.checkedAt;     // mtime of unraid-update-status.json
    this.online = opts.online !== false;
    this.checkMs = opts.checkMs || 4000;
    this.syncCheck = !!opts.syncCheck;       // CheckUpdates.php without PHP-FPM: answers once the check is done
    this.gatewayTimeout = opts.gatewayTimeout || 0;  // nginx: a request not answered by then gets a 504
    this.check = null;                       // check run by CheckUpdates.php: {started_at, before, endsAt, timer}
    this.checkRecord = null;                 // CheckUpdates.php's record of the last check
    this.scheduled = null;                   // the stock scheduled check, while it runs: {endsAt}
    this.checksRun = 0;
    this.latency = opts.latency || 40;
    this.pullMs = opts.pullMs || 4000;
    this.stopMs = opts.stopMs || 500;
    this.createMs = opts.createMs || 800;
    this.pullFail = opts.pullFail || {};    // name -> true
    this.createFail = opts.createFail || {};
    this.startFail = opts.startFail || {};
    this.newUpdates = opts.newUpdates || {}; // name -> true: a check finds an update
    this.taskQueue = !!opts.taskQueue;       // emulate the 7.4 task queue (TaskCommand.php, createTask)
    this.tasks = [];
    this.proc = null;
    this.fail = {};                          // url substring -> remaining failures
    this.failMode = {};                      // url substring -> 'http' | 'login'
    this.requests = [];
    this.idSeq = 1;
    this.lastCheckNote = null;
    this.listLatency = opts.listLatency || 0;
    this.failListAfterEnd = opts.failListAfterEnd || 0;
    this.procEnded = false;
    this.pluginCheck = null;
  }
  // urlPart may start with a method: 'POST CheckUpdates.php' fails POSTs only.
  injectFailures(urlPart, n, mode) { this.fail[urlPart] = n; this.failMode[urlPart] = mode || 'http'; }
  shouldFail(url, type) {
    for (const k of Object.keys(this.fail)) {
      const m = /^(GET|POST) (.*)$/.exec(k);
      if (m && m[1] !== type) continue;
      if (url.indexOf(m ? m[2] : k) >= 0 && this.fail[k] !== 0) { if (this.fail[k] > 0) this.fail[k]--; return this.failMode[k]; }
    }
    return null;
  }
  busy() {
    if (this.proc) return true;
    return this.tasks.some(t => t.type === 'docker' && /^(queued|running|aborting)$/.test(t.status));
  }
  // 7.4 task queue: at most one running task per type, the rest wait in order.
  // An update_container task runs the emulated script; any other docker task
  // just takes t.ms and has no update_container process for pgrep to see.
  createTask(t) {
    t = Object.assign({id: 't' + (this.idSeq++), type: 'docker', status: 'queued'}, t);
    this.tasks.push(t);
    this.advance();
    return t;
  }
  advance() {
    if (this.tasks.some(t => t.status === 'running' || t.status === 'aborting')) return;
    const t = this.tasks.find(t => t.status === 'queued');
    if (!t) return;
    t.status = 'running';
    const end = () => { t.status = 'done'; if (t.onDone) t.onDone(); this.advance(); };
    if (/^update_container /.test(t.cmd)) this.startUpdate(decodeURIComponent(t.cmd.replace(/^update_container /, '')).split('*'), end);
    else this.h.window.setTimeout(end, t.ms || 5000);
  }
  listJson(params) {
    const st = this.statusMtime;
    const own = this.lastCheckNote && this.lastCheckNote.mtime === st ? this.lastCheckNote.checked_at : null;
    if (params.get('mode') === 'ids') {
      return JSON.stringify({containers: this.containers.filter(c => !c.absent).map(c => ({name: c.name, id: c.id, running: c.running, paused: c.paused}))});
    }
    return JSON.stringify({
      containers: this.containers.filter(c => !c.absent).map(c => {
        const o = Object.assign({}, c); delete o.absent; delete o.manager; delete o.wasRunning; return o;
      }),
      checked_at: own != null ? own : this.checkedAtForList(),
      status_mtime: st,
      now: this.h.nowSec()
    });
  }
  checkedAtForList() { return this.statusMtime; }
  runCheck() {
    this.checksRun++;
    // What the stock DockerUpdate.php does to the data.
    if (this.online) {
      this.containers.forEach(c => {
        if (c.manager !== 'dockerman') return;
        if (this.newUpdates[c.name]) { c.state = 'available'; c.remote = 'dddddddddddd'; }
        else if (c.state === 'unknown') c.state = c.local === c.remote ? 'current' : 'available';
      });
      this.checkedAt = this.h.nowSec();
      this.statusMtime = this.checkedAt;
    } else {
      this.containers.forEach(c => { if (c.manager === 'dockerman') c.state = 'unknown'; });
    }
  }
  // CheckUpdates.php: the check runs on after the answer, holding the lock,
  // and leaves a record of how it went.
  startCheck() {
    const c = this.check = {started_at: this.h.nowSec(), before: this.statusMtime, endsAt: this.h.clock.now + this.checkMs};
    this.checkRecord = {state: 'running', source: 'page', started_at: c.started_at};
    this.armCheck();
    return c;
  }
  armCheck() {
    const c = this.check;
    c.timer = this.h.window.setTimeout(() => {
      if (this.check !== c) return;
      this.runCheck();
      this.check = null;
      this.checkRecord = {state: 'done', source: 'page', started_at: c.started_at, finished_at: this.h.nowSec(),
        online: this.online, changed: this.statusMtime !== c.before, checked_at: this.statusMtime};
      if (c.onEnd) c.onEnd();
    }, Math.max(0, c.endsAt - this.h.clock.now));
  }
  // The process running the check is killed: the lock goes with it, the
  // record still says running.
  killCheck() { this.check = null; }
  // The stock scheduled check (cron): changes the data like any check.
  startScheduled(ms) {
    this.scheduled = {endsAt: this.h.clock.now + ms};
    this.armScheduled();
  }
  armScheduled() {
    const s = this.scheduled;
    this.h.window.setTimeout(() => {
      if (this.scheduled !== s) return;
      this.runCheck();
      this.scheduled = null;
    }, Math.max(0, s.endsAt - this.h.clock.now));
  }
  checkStatus() {
    let s;
    if (this.check) s = Object.assign({}, this.checkRecord, {state: 'running', source: 'page'});
    else if (this.scheduled) s = {state: 'running', source: 'scheduled'};
    else if (this.checkRecord && this.checkRecord.state === 'running') s = {state: 'failed', source: 'page', started_at: this.checkRecord.started_at};
    else s = Object.assign({}, this.checkRecord || {state: 'none'});
    s.now = this.h.nowSec();
    return s;
  }
  startUpdate(names, onEnd) {
    const self = this;
    const queue = names.slice();
    const proc = this.proc = {names: names.slice(), queue, current: undefined, onEnd, pid: String(4000 + this.idSeq++)};
    const T = this.h.window;
    function next() {
      const n = proc.current = queue.shift();
      if (n === undefined) {
        self.proc = null; self.procEnded = true;
        if (proc.onEnd) proc.onEnd();
        if (self.onProcEnd) self.onProcEnd();
        return;
      }
      const c = self.containers.find(x => x.name === n);
      if (!c) return T.setTimeout(next, 10);
      T.setTimeout(function() {
        if (self.pullFail[n]) return next();
        // setUpdateStatus on a successful pull rewrites the status file
        self.statusMtime = self.h.nowSec();
        // (kept on the container in case a page reload restarts this step)
        const wasRunning = c.wasRunning = c.wasRunning !== undefined ? c.wasRunning : c.running;
        c.running = false;
        T.setTimeout(function() {
          c.absent = true;     // removed
          T.setTimeout(function() {
            if (self.createFail[n]) { self.containers = self.containers.filter(x => x !== c); return next(); }
            c.absent = false;
            delete c.wasRunning;
            c.id = n + '-id' + (self.idSeq++);
            c.state = 'current'; c.local = c.remote;
            c.running = wasRunning && !self.startFail[n];
            next();
          }, self.createMs);
        }, self.stopMs);
      }, self.pullMs);
    }
    T.setTimeout(next, 300);
    return this.proc.pid;
  }
  // A page reload: the server carries on under the new page's clock. Timers on
  // the old page's clock never fire again, so the update in progress restarts
  // at the container it was working on.
  rebind(h) {
    this.h = h;
    this.onProcEnd = null;   // the progress window went with the old page
    if (this.check) { this.check.onEnd = null; this.armCheck(); }
    if (this.scheduled) this.armScheduled();
    const p = this.proc;
    if (!p) return;
    this.proc = null;
    this.startUpdate([p.current].concat(p.queue).filter(n => n !== undefined), p.onEnd);
    this.proc.pid = p.pid;
  }
  handle(req, respond) {
    const url = req.url, h = this.h;
    this.requests.push({url, type: req.type, data: req.data, t: h.clock.now, inRun: !!(h.window.dbu && h.window.dbu.run)});
    const mode = this.shouldFail(url, req.type);
    const delay = (ms, fn) => h.window.setTimeout(fn, ms);
    if (this.gatewayTimeout) {
      // nginx gives up on the request; whatever PHP does next goes nowhere.
      const send = respond;
      let sent = false;
      respond = (status, body) => { if (!sent) { sent = true; send(status, body); } };
      delay(this.gatewayTimeout, () => respond(504, 'Gateway Time-out'));
    }
    if (mode === 'http') return delay(this.latency, () => respond(500, 'Internal Server Error'));
    if (mode === 'login') return delay(this.latency, () => respond(200, '<html><body>Login</body></html>'));
    const u = new URL(url, 'http://tower');
    const form = new URLSearchParams(req.data || '');
    const p = u.pathname;
    if (p.endsWith('/docker.batch.update/include/ContainerList.php')) {
      if (this.procEnded && this.failListAfterEnd > 0) { this.failListAfterEnd--; return delay(this.latency, () => respond(500, 'error')); }
      const body = this.listJson(u.searchParams);     // snapshot when the request arrives
      const lat = this.listLatencyFn ? this.listLatencyFn(req) : (this.listLatency || this.latency);
      return delay(lat, () => respond(200, body));
    }
    if (p.endsWith('/webGui/include/StartCommand.php')) {
      if (form.get('pid')) return delay(this.latency, () => respond(200, this.proc ? this.proc.pid : ''));
      // start=0: only when not already running
      const cmd = form.get('cmd') || '';
      if (this.proc) return delay(this.latency, () => respond(200, '0'));
      const names = decodeURIComponent(cmd.replace(/^update_container /, '')).split('*');
      const pid = this.startUpdate(names);
      return delay(this.latency, () => respond(200, pid));
    }
    if (p.endsWith('/dynamix.docker.manager/include/DockerUpdate.php')) {
      return delay(this.checkMs, () => { this.runCheck(); respond(200, ''); });
    }
    if (p.endsWith('/docker.batch.update/include/CheckUpdates.php')) {
      // GET, and a POST while a check runs: the status. Otherwise a POST
      // starts a check and answers at once, or without PHP-FPM once it is done.
      if (req.type === 'POST' && !this.check && !this.scheduled) {
        const c = this.startCheck();
        if (this.syncCheck) { c.onEnd = () => respond(200, JSON.stringify(this.checkStatus())); return; }
      }
      const body = JSON.stringify(this.checkStatus());
      return delay(this.latency, () => respond(200, body));
    }
    if (p.endsWith('/docker.batch.update/include/LastCheckNote.php')) {
      // note: a status-file change caused by an update run, not a check
      const mtime = parseInt(form.get('mtime'), 10), checked = parseInt(form.get('checked_at'), 10);
      if (mtime === this.statusMtime) this.lastCheckNote = {mtime, checked_at: checked};
      return delay(this.latency, () => respond(200, JSON.stringify({ok: mtime === this.statusMtime})));
    }
    if (p.endsWith('/dynamix.docker.manager/include/DockerContainers.php')) {
      return delay(this.latency * 3, () => respond(200, ''));
    }
    if (p.endsWith('/plugins/dynamix/include/TaskCommand.php')) {
      if (!this.taskQueue) return delay(this.latency, () => respond(404, 'Not Found'));
      const action = form.get('action') || u.searchParams.get('action');
      if (action === 'list') return delay(this.latency, () => respond(200, JSON.stringify(this.tasks)));
      if (action === 'create' && req.type === 'POST') {
        if (this.onCreateTask) this.onCreateTask();
        // the tray calls func in the tab that created the task, once it is done
        const t = this.createTask({type: form.get('type'), cmd: decodeURIComponent(form.get('cmd')), func: form.get('func'), onDone: () => {
          if (h.windowClosed && t.func && h.window[t.func]) h.window.setTimeout(() => h.window[t.func](''), 250);
        }});
        return delay(this.latency, () => respond(200, JSON.stringify({id: t.id, status: t.status})));
      }
      return delay(this.latency, () => respond(404, 'Not Found'));
    }
    return delay(this.latency, () => respond(404, 'Not Found'));
  }
}

// opts.reload: an earlier page. The new one is that page reloaded: same server,
// same localStorage, same time. opts.beforeBoot(h) runs before the page's
// scripts, e.g. to let time pass while no page is open.
async function create(opts) {
  opts = opts || {};
  const prev = opts.reload;
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' + pageHtml() + '</body></html>', {
    url: 'http://tower/Docker', runScripts: 'outside-only', pretendToBeVisual: true
  });
  const window = dom.window;
  const clock = FakeTimers.withGlobal(window).install({now: prev ? prev.clock.now : Date.UTC(2026, 11, 22, 12, 0, 0), toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']});
  const h = {dom, window, document: window.document, clock, windowClosed: opts.windowClosed !== false};
  h.nowSec = () => Math.floor(clock.now / 1000);
  const stored = Object.assign({}, opts.localStorage);
  if (prev) {
    const ls = prev.window.localStorage;
    for (let i = 0; i < ls.length; i++) stored[ls.key(i)] = ls.getItem(ls.key(i));
  }
  Object.keys(stored).forEach(k => window.localStorage.setItem(k, stored[k]));
  window.eval(fs.readFileSync(require.resolve('jquery/dist/jquery.js'), 'utf8'));
  const $ = window.jQuery;
  h.$ = $;
  const server = prev ? prev.server : new FakeServer(h, opts.server);
  if (prev) server.rebind(h);
  h.server = server;
  if (opts.inject) opts.inject(server);
  // CSRF prefilter like the webGUI
  window.csrf_token = 'TOKEN';
  $.ajaxPrefilter(function(s) {
    if (s.type.toLowerCase() === 'post' && !s.crossDomain) {
      s.data = s.data || ''; s.data += s.data ? '&' : ''; s.data += 'csrf_token=' + window.csrf_token;
    }
  });
  $.ajaxTransport('+*', function(options) {
    return {
      send: function(headers, complete) {
        server.handle({url: options.url, type: options.type, data: options.data}, function(status, body) {
          complete(status, status === 200 ? 'success' : 'error', {text: body});
        });
      },
      abort: function() {}
    };
  });
  // SweetAlert 1 stub
  h.swals = [];
  window.swal = function(opts, cb) {
    h.swals.push({opts, cb});
    window.document.querySelectorAll('.sweet-alert').forEach(e => e.remove());
    const box = window.document.createElement('div');
    box.className = 'sweet-alert';
    box.innerHTML = '<h2>' + opts.title + '</h2><div class="sa-text">' + (opts.html ? opts.text : $('<div>').text(opts.text || '').html()) + '</div><button class="confirm">' + (opts.confirmButtonText || 'OK') + '</button>';
    window.document.body.appendChild(box);
  };
  window.swal.close = function() { window.document.querySelectorAll('.sweet-alert').forEach(e => e.remove()); h.swalClosed = (h.swalClosed || 0) + 1; };
  h.confirm = function() { const s = h.swals[h.swals.length - 1]; if (s && s.cb) s.cb(true); };
  // Stock webGUI pieces
  h.loadlistCalls = 0;
  window.loadlist = function() {
    h.loadlistCalls++;
    $.get('/plugins/dynamix.docker.manager/include/DockerContainers.php', function() {
      $('input[type=button]').prop('disabled', false).show('slow');
    });
  };
  h.stockCheckAll = function() {
    $('input[type=button]').prop('disabled', true);
    $.post('/plugins/dynamix.docker.manager/include/DockerUpdate.php', {}, function() { window.loadlist(); });
  };
  h.openDockerCalls = [];
  if (server.taskQueue) {
    // 7.4 (HeadInlineJS.php): openDocker creates a task in the queue
    window.createTask = function(type, cmd, title, plg, func) {
      $.post('/plugins/dynamix/include/TaskCommand.php', {action: 'create', type, cmd: encodeURIComponent(cmd),
        title: encodeURIComponent(title), plg: plg || '', func: func || ''}, null, 'json');
    };
  }
  window.openDocker = function(cmd, title, plg, func) {
    h.openDockerCalls.push({cmd, title, plg, func});
    if (server.taskQueue) return window.createTask('docker', cmd, title, plg, func);
    $.post('/webGui/include/StartCommand.php', {cmd: cmd, start: 0}, function(pid) {
      if (pid == 0) { h.upgradeNotice = true; return; }
      window.swal({title: title, text: '<pre id="swaltext"></pre>', html: true});
      server.onProcEnd = function() {
        // 7.3: func runs once the window is closed and the process is gone
        if (opts.windowClosed !== false && window[func]) window.setTimeout(() => window[func](''), 1250);
      };
    });
  };
  if (opts.beforeBoot) await opts.beforeBoot(h);
  // page inline scripts (dbuText), then batch.js
  window.document.querySelectorAll('script').forEach(s => { if (s.textContent.trim()) window.eval(s.textContent); });
  window.eval(fs.readFileSync(path.join(BASE, 'javascript/batch.js'), 'utf8'));
  if (opts.pollMs) window.dbu.pollMs = opts.pollMs;
  await clock.tickAsync(1);       // document ready
  for (let i = 0; i < 60 && !(window.dbu.containers.length || opts.noWait); i++) await clock.tickAsync(100);  // initial load
  await clock.tickAsync(200);
  // snapshot helpers
  h.tick = ms => clock.tickAsync(ms);
  h.dbu = window.dbu;
  h.text = sel => $(sel).text().replace(/\s+/g, ' ').trim();
  h.card = id => ({value: h.text('#dbu-card-' + id + ' .dbu-card-value'), sub: h.text('#dbu-card-' + id + ' .dbu-card-sub'), tone: $('#dbu-card-' + id).attr('data-tone')});
  h.rows = () => $('#dbu-list tr.dbu-row').map(function() {
    return {name: $(this).attr('data-name'), upd: $(this).find('.dbu-upd').text().trim(), state: $(this).find('.dbu-state').text().trim(), checked: $(this).find('input.dbu-sel').prop('checked'), disabled: $(this).find('input.dbu-sel').prop('disabled')};
  }).get();
  h.row = name => h.rows().find(r => r.name === name);
  h.btn = id => ({disabled: $('#' + id).prop('disabled'), label: ($('#' + id).is('input') ? $('#' + id).val() : $('#' + id).text()).replace(/\s+/g, ' ').trim()});
  h.visible = sel => $(sel).length > 0 && !$(sel).hasClass('dbu-hidden') && !$(sel).closest('.dbu-hidden').length;
  h.click = sel => { $(sel).first().trigger('click'); };
  h.tickRow = name => { const cb = $('#dbu-list tr[data-name="' + name + '"] input.dbu-sel')[0]; cb.click(); };
  h.shiftTickRow = name => {
    const cb = $('#dbu-list tr[data-name="' + name + '"] input.dbu-sel')[0];
    cb.dispatchEvent(new window.MouseEvent('click', {bubbles: true, cancelable: true, shiftKey: true}));
  };
  h.req = part => server.requests.filter(r => r.url.indexOf(part) >= 0);
  return h;
}

// Values read from the page belong to the jsdom window's realm, whose Array and
// Object are not Node's: compare their JSON forms. (DOM nodes all come out as
// {}: compare those with ok(a === b).)
const plain = v => v === undefined ? v : JSON.parse(JSON.stringify(v));
const eq = (a, b, msg) => assert.deepStrictEqual(plain(a), plain(b), msg);
const ok = (v, msg) => assert.ok(v, msg);

module.exports = {create, ct, eq, ok};
