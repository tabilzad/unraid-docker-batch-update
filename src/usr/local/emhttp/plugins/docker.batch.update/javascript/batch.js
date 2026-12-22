/* Docker Batch Update
 *
 * Everything lives in the dbu namespace because this tab shares the document
 * with the stock Docker Containers tab (and its global docker.js functions).
 *
 * The page never updates anything itself. It hands the selection to Unraid's
 * update_container script exactly like the stock "Update All" button, then
 * polls the container list while that script runs. Docker gives a recreated
 * container a new ID, so a selected container counts as updated once its ID
 * differs from the one recorded when the run started. That works for normal
 * and forced updates alike and needs nothing from the stock progress log. The
 * run is also kept in the browser's storage, so a reload, or coming back to
 * the page later, picks it up again.
 */
var dbu = {
  base: '/plugins/docker.batch.update',
  containers: [],
  loaded: false,         // a container list has arrived
  loadFailed: false,     // ... and the first attempt failed
  byName: {},
  selected: {},
  view: 'available',     // 'available' | 'all' | 'running'
  query: '',
  rawQuery: '',
  checkedAt: 0,          // unix time of the last stock update check, 0 = never
  statusMtime: 0,        // unix time the stock update status file was last written
  serverNow: 0,          // server clock when the list was loaded
  loadedAt: 0,           // browser clock when the list was loaded
  loadSeq: 0,            // last list request issued
  appliedSeq: 0,         // last list response applied
  loadIssuedAt: 0,       // browser clock when the last list request went out
  busy: null,            // the stock updater is running (ours or someone else's); null = not known yet
  busyCheckedBefore: null, // "Last check" when an update from elsewhere was seen starting
  busyTimer: null,
  noTaskQueue: false,    // createTask exists but TaskCommand.php does not answer (see checkTasks)
  check: null,           // update check run by CheckUpdates.php, started here or anywhere else: {source, before, startedAt, fails, timer}
  stockCheck: 0,         // when the Containers tab sent its own update check from this document (browser clock), 0 = none
  elapsedTimer: null,
  checkSlowMs: 180000,   // a check running longer than this gets a line saying it is still going
  starting: false,       // run confirmed, pre-flight checks still in flight
  run: null,             // our run: {names, before, wasRunning, status, timer, inFlight, fails, lost, checkedBefore, resumed, seenBusy}
  result: null,          // last finished run: {status, updated, stopped, failed, missing}
  notice: null,          // {kind: 'check' | 'load', tone, title, text}
  lastClick: null,       // name of the row clicked last: one end of a shift-click range
  pollMs: 3000,
  checkPollMs: 2000,     // how often a running update check is asked about
  lostAfter: 3,          // failed polls in a row before the page says it lost contact
  runKey: 'dbu-run',     // localStorage key of the run being followed
  runMaxAge: 6 * 3600 * 1000, // a saved run older than this (ms) is not picked up again

  // Safe in both text and attribute context. (jQuery's .text().html() trick
  // leaves quotes alone, so it is not safe inside attributes.)
  esc: function(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(c) {
      return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
    });
  },

  // Uppercase pill for states; tag keeps the text as is (container names).
  badge: function(text, tone, icon) {
    return '<span class="dbu-badge" data-tone="' + tone + '">' + (icon ? '<i class="fa ' + icon + '"></i>' : '') + dbu.esc(text) + '</span>';
  },
  tag: function(text, tone, icon) {
    return '<span class="dbu-tag" data-tone="' + tone + '">' + (icon ? '<i class="fa ' + icon + '"></i>' : '') + dbu.esc(text) + '</span>';
  },

  /* ---------------------------------------------------------------- data */

  // Fetches the container list. Hands over the parsed list, or null when the
  // request failed or did not return one (an expired login answers with the
  // login page, which is not JSON). mode 'ids': names, IDs and running state
  // only, read straight from Docker without touching any stock file; that is
  // all a run needs, and the full list must not be built while one runs (see
  // include/ContainerList.php).
  fetchList: function(cb, mode) {
    $.getJSON(dbu.base + '/include/ContainerList.php' + (mode ? '?mode=' + mode : '')).done(function(data) {
      cb(data && $.isArray(data.containers) ? data : null);
    }).fail(function() { cb(null); });
  },

  load: function(cb) {
    var seq = ++dbu.loadSeq;
    dbu.loadIssuedAt = Date.now();
    dbu.fetchList(function(data) {
      if (!data) {
        // Only the latest request reports a failure: an older one failing says
        // nothing about the list a newer one may already have brought.
        var report = seq === dbu.loadSeq;
        if (report && dbu.loaded) {
          // Keep the list on screen and say that it may be out of date, unless
          // a failed update check is being reported: that matters more.
          var n = dbu.notice;
          if (!(n && n.kind == 'check' && n.tone == 'bad')) {
            dbu.notice = {kind: 'load', tone: 'bad', title: dbuText.refreshFailedTitle, text: dbuText.refreshFailed};
          }
        } else if (report) {
          dbu.loadFailed = true;
        }
        if (cb) cb(false);
        // Redraw everything, after the callback has settled its own state: a
        // check, a run or a start that ended is not shown as still going just
        // because the list that should follow it did not arrive.
        if (report) dbu.render();
        return;
      }
      // Several loads can be in flight (busy watch, check, stock tab) and
      // answers can arrive out of order: an older one never replaces newer data.
      if (seq > dbu.appliedSeq) {
        dbu.appliedSeq = seq;
        dbu.loaded = true;
        dbu.loadFailed = false;
        dbu.containers = data.containers;
        dbu.byName = {};
        dbu.containers.forEach(function(ct) { dbu.byName[ct.name] = ct; });
        dbu.checkedAt = data.checked_at || 0;
        dbu.statusMtime = data.status_mtime || 0;
        dbu.serverNow = data.now || Math.floor(Date.now() / 1000);
        dbu.loadedAt = Date.now();
        if (dbu.notice && dbu.notice.kind == 'load') dbu.notice = null;
        dbu.prune();
        dbu.render();
      }
      if (cb) cb(true);
    });
  },

  // Refresh after the stock Containers tab reloaded its list (a container was
  // started, stopped, removed ...). Skipped while a run is followed, and when
  // this page asked for its list a moment ago: after a check or a run it
  // reloads the stock list itself.
  loadSoon: function() {
    if (dbu.run || Date.now() - dbu.loadIssuedAt < 2000) return;
    dbu.load();
  },

  // Nothing new may start while an update runs (ours or the stock one), while
  // a run is being started, or while an update check runs.
  locked: function() {
    return !!(dbu.run || dbu.starting || dbu.busy || dbu.checkSource());
  },

  // Which update check runs, as far as this page knows: 'page' (through
  // CheckUpdates.php, started on any page), 'scheduled' (the stock scheduled
  // check), 'stock' (the Containers tab's own, in this document), or false.
  checkSource: function() {
    return dbu.check ? dbu.check.source : (dbu.stockCheck ? 'stock' : false);
  },

  availableNames: function() {
    return dbu.containers.filter(function(ct) { return ct.state == 'available'; })
      .map(function(ct) { return ct.name; });
  },

  // Containers the stock updater can handle whose update status is unknown:
  // never checked, the last check had no internet access, a private
  // registry, or a locally built image. None of them is "up to date".
  unknownCount: function() {
    return dbu.containers.filter(function(ct) { return ct.updatable && ct.state == 'unknown'; }).length;
  },

  // A container can be picked in this view when the stock updater can handle
  // it, and either it has an update available or the view allows force updates.
  selectable: function(ct) {
    return !!ct.updatable && (ct.state == 'available' || dbu.view != 'available');
  },

  // Rows that took part in the current or last run stay visible whatever the
  // filter says, so their progress and result badges do not vanish mid-run.
  matches: function(ct) {
    if ((dbu.run && dbu.run.status[ct.name]) || (dbu.result && dbu.result.status[ct.name])) return true;
    if (dbu.view == 'available' && ct.state != 'available') return false;
    if (dbu.view == 'running' && !ct.running) return false;
    if (dbu.query) {
      return ct.name.toLowerCase().indexOf(dbu.query) >= 0 ||
             String(ct.image || '').toLowerCase().indexOf(dbu.query) >= 0;
    }
    return true;
  },

  visible: function() {
    return dbu.containers.filter(dbu.matches);
  },

  // Page order, not click order, so updates follow the Docker page order.
  // Picks the view or the search hides still count (the Selected card says how
  // many are hidden), so switching views does not lose a forced pick.
  selectedNames: function() {
    return dbu.containers.filter(function(ct) {
      return dbu.selected[ct.name] && ct.updatable;
    }).map(function(ct) { return ct.name; });
  },

  // Drops picks of containers that are gone or that the stock updater can no
  // longer handle.
  prune: function() {
    var keep = {};
    dbu.containers.forEach(function(ct) {
      if (dbu.selected[ct.name] && ct.updatable) keep[ct.name] = true;
    });
    dbu.selected = keep;
  },

  setView: function(view) {
    if (view != 'all' && view != 'running') view = 'available';
    dbu.view = view;
    try { localStorage.setItem('dbu-view', view); } catch (e) {}
    dbu.lastClick = null;
    dbu.render();
  },

  // A shift-click sets every row between the one clicked last and this one.
  // The ends are names, not positions: the list can change in between.
  toggle: function(name, on, shift) {
    var names = dbu.visible().map(function(ct) { return ct.name; });
    var a = names.indexOf(dbu.lastClick), b = names.indexOf(name);
    if (shift && a >= 0 && b >= 0 && a != b) {
      for (var i = Math.min(a, b); i <= Math.max(a, b); i++) {
        var ct = dbu.byName[names[i]];
        if (dbu.selectable(ct)) {
          if (on) dbu.selected[ct.name] = true; else delete dbu.selected[ct.name];
        }
      }
    } else {
      if (on) dbu.selected[name] = true; else delete dbu.selected[name];
    }
    dbu.lastClick = name;
    dbu.render();
  },

  // 42 s -> "0:42", 3725 s -> "1:02:05"
  duration: function(ms) {
    var s = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60);
    var pad = function(n) { return (n < 10 ? '0' : '') + n; };
    return (h ? h + ':' + pad(m % 60) : m) + ':' + pad(s % 60);
  },

  relTime: function(s) {
    if (s < 60) return dbuText.justNow;
    if (s < 3600) return Math.floor(s / 60) + ' ' + dbuText.minAgo;
    var h = Math.floor(s / 3600), d = Math.floor(s / 86400);
    if (s < 86400) return h + ' ' + (h == 1 ? dbuText.hourAgo : dbuText.hoursAgo);
    return d + ' ' + (d == 1 ? dbuText.dayAgo : dbuText.daysAgo);
  },

  /* ------------------------------------------------------------ rendering */

  render: function() {
    // Until a list has arrived there is only the loading (or error) row, and
    // it has to survive the renders a busy check or a click can trigger.
    if (!dbu.loaded) {
      $('#dbu-list').html('<tr><td colspan="7" class="dbu-loading' + (dbu.loadFailed ?
        ' dbu-error"><i class="fa fa-exclamation-triangle"></i> ' + dbu.esc(dbuText.error) :
        '"><i class="fa fa-spinner fa-spin"></i> ' + dbu.esc(dbuText.loading) + '...') + '</td></tr>');
      $('#dbu-tablewrap').removeClass('dbu-hidden');
      $('#dbu-empty').addClass('dbu-hidden');
      dbu.renderNotice();
      dbu.renderCards();
      dbu.renderActions([]);
      return;
    }
    // The rows are rebuilt from scratch: a row checkbox that had the focus
    // gets it back, so keyboard users keep their place.
    var focused = $(document.activeElement).filter('#dbu-list input.dbu-sel').closest('tr').attr('data-name');
    var rows = dbu.visible(), html = [], n = 0;
    rows.forEach(function(ct) {
      var sel = dbu.selectable(ct);
      var on = sel && !!dbu.selected[ct.name];
      n++;
      html.push(
        '<tr class="dbu-row' + (sel ? '' : ' dbu-disabled') + (on ? ' dbu-on' : '') + '" data-name="' + dbu.esc(ct.name) + '">' +
        '<td class="dbu-check"><input type="checkbox" class="dbu-sel" aria-label="' + dbu.esc(ct.name) + '"' + (on ? ' checked' : '') + (sel && !dbu.run ? '' : ' disabled') + '></td>' +
        '<td class="dbu-order">' + n + '</td>' +
        '<td class="dbu-name">' + dbu.iconHtml(ct) + '<span class="dbu-name-text">' + dbu.esc(ct.name) + '</span>' +
          (ct.autostart ? '<i class="fa fa-play-circle-o dbu-auto" title="' + dbu.esc(dbuText.autostart) + '"></i>' : '') + '</td>' +
        '<td class="dbu-image">' + dbu.esc(ct.image) + '</td>' +
        '<td class="dbu-upd">' + dbu.updateCell(ct) + '</td>' +
        '<td class="dbu-state">' + dbu.stateCell(ct) + '</td>' +
        '<td class="dbu-digest">' + dbu.digestHtml(ct) + '</td>' +
        '</tr>'
      );
    });
    $('#dbu-list').html(html.join(''));
    if (focused !== undefined) {
      $('#dbu-list tr.dbu-row').filter(function() { return $(this).attr('data-name') === focused; }).find('input.dbu-sel').trigger('focus');
    }
    $('#dbu-tablewrap').toggleClass('dbu-hidden', !rows.length);
    dbu.renderEmpty(rows);
    dbu.renderNotice();
    dbu.renderCards();
    dbu.renderChips();
    dbu.renderActions(rows);
  },

  iconHtml: function(ct) {
    if (!ct.icon) return '<span class="dbu-icon dbu-icon-empty"></span>';
    return '<img class="dbu-icon" src="' + dbu.esc(ct.icon) + '" alt="" onerror="this.style.visibility=\'hidden\'">';
  },

  digestHtml: function(ct) {
    if (!ct.local) return '';
    return dbu.esc(ct.local) + (ct.remote && ct.remote != ct.local ? ' <span class="dbu-arrow">&rarr;</span> ' + dbu.esc(ct.remote) : '');
  },

  updateCell: function(ct) {
    var st = (dbu.run && dbu.run.status[ct.name]) || (dbu.result && dbu.result.status[ct.name]);
    if (st) {
      var runMap = {
        queued:   ['neutral', 'fa-clock-o',            dbuText.queued],
        updating: ['info',    'fa-refresh fa-spin',    dbuText.updating],
        done:     ['ok',      'fa-check',              dbuText.done],
        stopped:  ['warn',    'fa-exclamation-circle', dbuText.doneStopped],
        failed:   ['bad',     'fa-exclamation-circle', dbuText.notUpdated],
        missing:  ['bad',     'fa-trash-o',            dbuText.missing]
      }[st];
      return dbu.badge(runMap[2], runMap[0], runMap[1]);
    }
    if (!ct.updatable) {
      return '<span class="dbu-muted">' + dbu.esc((dbuText.reasons || {})[ct.reason] || ct.reason) + '</span>';
    }
    if (dbu.checkSource()) return dbu.badge(dbuText.checking, 'info', 'fa-refresh fa-spin');
    var tone = {available: 'warn', current: 'ok', rebuild: 'warn', unknown: 'neutral'}[ct.state] || 'neutral';
    var icon = {available: 'fa-flash', current: 'fa-check', rebuild: 'fa-wrench', unknown: 'fa-question'}[ct.state] || '';
    return dbu.badge(dbuText[ct.state] || ct.state, tone, icon);
  },

  stateCell: function(ct) {
    // Between being removed and recreated by the updater, a container does not exist.
    if (ct.absent) return '<span class="dbu-dot" data-tone="neutral"></span>' + dbu.esc(dbuText.removed);
    var tone = ct.paused ? 'warn' : (ct.running ? 'ok' : 'neutral');
    var text = ct.paused ? dbuText.paused : (ct.running ? dbuText.running : dbuText.stopped);
    return '<span class="dbu-dot" data-tone="' + tone + '"></span>' + dbu.esc(text);
  },

  renderEmpty: function(rows) {
    var box = $('#dbu-empty');
    if (rows.length) { box.addClass('dbu-hidden'); return; }
    var icon, title, msg = '', action = '';
    if (!dbu.containers.length) {
      icon = 'fa-cubes'; title = dbuText.noContainers;
    } else if (dbu.query) {
      icon = 'fa-search'; title = dbuText.noMatch + ' “' + dbu.rawQuery + '”';
      action = '<a href="#" role="button" class="dbu-link" id="dbu-clearfilter">' + dbu.esc(dbuText.clearFilter) + '</a>';
    } else if (dbu.view == 'running') {
      icon = 'fa-power-off'; title = dbuText.noRunning;
    } else if (!dbu.checkedAt) {
      icon = 'fa-question-circle'; title = dbuText.neverTitle; msg = dbuText.neverMsg;
    } else if (dbu.unknownCount()) {
      // Nothing has an update as far as is known, but not everything is known.
      icon = 'fa-question-circle'; title = dbuText.unknownTitle;
      msg = dbuText.unknown + ': ' + dbu.unknownCount() + '. ' + dbuText.unknownMsg;
    } else {
      icon = 'fa-check-circle'; title = dbuText.none; msg = dbuText.noneHint;
    }
    box.html(
      '<i class="fa ' + icon + '"></i>' +
      '<p class="dbu-empty-title">' + dbu.esc(title) + '</p>' +
      (msg ? '<p class="dbu-empty-msg">' + dbu.esc(msg) + '</p>' : '') +
      action
    ).removeClass('dbu-hidden');
  },

  // Text is only written when it changed: the Updater card is a live region,
  // and a screen reader would read every rewrite out again.
  card: function(id, value, tone, sub) {
    var el = $('#dbu-card-' + id).attr('data-tone', tone);
    [['.dbu-card-value', String(value)], ['.dbu-card-sub', sub || '']].forEach(function(p) {
      var t = el.find(p[0]);
      if (t.text() !== p[1]) t.text(p[1]);
    });
  },

  renderCards: function() {
    // The data cards keep their placeholders until a list has arrived.
    if (dbu.loaded) dbu.renderDataCards();

    if (dbu.run) {
      var done = dbu.run.names.filter(function(n) { return dbu.run.status[n] == 'done'; }).length;
      var progress = done + ' / ' + dbu.run.names.length + ' ' + dbuText.doneCount;
      if (dbu.run.lost) dbu.card('updater', dbuText.lost, 'warn', dbuText.retrying + ' · ' + progress);
      else dbu.card('updater', dbuText.runningState, 'info', progress);
    } else if (dbu.check && dbu.check.fails >= dbu.lostAfter) {
      // The check runs on in the server whether or not the page hears from it.
      dbu.card('updater', dbuText.lost, 'warn', dbuText.retrying);
    } else if (dbu.checkSource()) {
      dbu.card('updater', dbuText.checking, 'info', {stock: dbuText.checkStock, scheduled: dbuText.checkScheduled}[dbu.checkSource()] || '');
    } else if (dbu.busy) {
      dbu.card('updater', dbuText.runningState, 'info', dbuText.startedElsewhere);
    } else {
      dbu.card('updater', dbuText.idle, 'ok', '');
    }
  },

  renderDataCards: function() {
    var total = dbu.containers.length;
    var avail = dbu.containers.filter(function(ct) { return ct.state == 'available'; }).length;
    var names = dbu.selectedNames();
    var hidden = names.filter(function(n) { return !dbu.matches(dbu.byName[n]); }).length;

    var unknown = dbu.unknownCount();
    dbu.card('available', avail, avail ? 'warn' : (unknown || !dbu.checkedAt ? 'neutral' : 'ok'),
      total + ' ' + dbuText.inTotal + (unknown ? ' · ' + unknown + ' ' + dbuText.notCheckedLower : ''));
    dbu.card('selected', names.length, names.length ? 'info' : 'neutral',
      hidden ? hidden + ' ' + dbuText.hidden : (names.length ? dbuText.inOrder : dbuText.pickHint));

    if (dbu.checkedAt) {
      // Age from the server clock plus the time the page has been open.
      var age = (dbu.serverNow + Math.round((Date.now() - dbu.loadedAt) / 1000)) - dbu.checkedAt;
      var stale = age > 86400;
      dbu.card('checked', dbu.relTime(Math.max(0, age)), stale ? 'warn' : 'ok',
        (stale ? dbuText.stale + ' · ' : '') + new Date(dbu.checkedAt * 1000).toLocaleString());
    } else {
      dbu.card('checked', dbuText.never, 'warn', dbuText.runCheck);
    }
  },

  renderChips: function() {
    var counts = {available: 0, all: dbu.containers.length, running: 0};
    dbu.containers.forEach(function(ct) {
      if (ct.state == 'available') counts.available++;
      if (ct.running) counts.running++;
    });
    $('#dbu .dbu-chip').each(function() {
      var v = $(this).attr('data-view'), on = v == dbu.view;
      $(this).toggleClass('dbu-chip-on', on).attr('aria-pressed', on ? 'true' : 'false')
        .find('.dbu-chip-n').text(counts[v]);
    });
  },

  renderActions: function(rows) {
    var names = dbu.selectedNames();
    var pickable = rows.filter(dbu.selectable).length;
    var onShown = rows.filter(function(ct) { return dbu.selected[ct.name] && dbu.selectable(ct); }).length;
    var locked = dbu.locked();
    var lost = !!(dbu.run && dbu.run.lost);
    $('#dbu-summary').toggleClass('dbu-lost', lost)
      .text(lost ? dbuText.lostSummary : (names.length ? names.length + ' ' + dbuText.selected : dbuText.summaryNone));
    $('#dbu-stoptrack').toggleClass('dbu-hidden', !lost);
    $('#dbu-clear').toggleClass('dbu-hidden', !names.length || !!dbu.run);
    $('#dbu-update').text(dbuText.updateSelected + (names.length ? ' (' + names.length + ')' : '')).prop('disabled', !names.length || locked);
    $('#dbu-check').prop('disabled', locked).html(dbu.checkSource() ?
      '<i class="fa fa-refresh fa-spin"></i> ' + dbu.esc(dbuText.checking) + '&hellip;' : dbu.esc(dbuText.checkButton));
    $('#dbu-checkall').prop('checked', pickable > 0 && onShown == pickable)
      .prop('indeterminate', onShown > 0 && onShown < pickable).prop('disabled', !pickable || !!dbu.run);
    $('#dbu').toggleClass('dbu-locked', !!dbu.run);
  },

  // While an update check runs: that it runs, for how long, and what to
  // expect. Then in the same place its outcome, or a list refresh that failed.
  // The box is a live region, so it is only written when its text changes;
  // the elapsed time, rewritten every second, is hidden from screen readers.
  renderNotice: function() {
    var n = dbu.notice, box = $('#dbu-notice'), src = dbu.checkSource(), tone, html;
    if (src) {
      tone = 'info';
      html = dbu.progressHtml(src);
    } else if (n) {
      tone = n.tone;
      html = '<i class="fa ' + (n.tone == 'ok' ? 'fa-check-circle' : 'fa-exclamation-triangle') + ' dbu-result-icon"></i>' +
        '<div class="dbu-result-body">' +
          '<div class="dbu-result-title">' + dbu.esc(n.title) + '</div>' +
          (n.text ? '<div class="dbu-result-text">' + dbu.esc(n.text) + '</div>' : '') +
        '</div>' +
        '<a href="#" role="button" class="dbu-link dbu-dismiss">' + dbu.esc(dbuText.dismiss) + '</a>';
    }
    if (!src) { clearInterval(dbu.elapsedTimer); dbu.elapsedTimer = null; }
    if (!html) { box.addClass('dbu-hidden').removeData('html'); return; }
    if (box.data('html') !== tone + html) box.data('html', tone + html).attr('data-tone', tone).html(html);
    box.removeClass('dbu-hidden');
    if (!src) return;
    var t = dbu.checkStartedAt(), el = box.find('.dbu-elapsed'), text = t ? '· ' + dbu.duration(Date.now() - t) : '';
    if (el.text() !== text) el.text(text);
    if (!dbu.elapsedTimer) dbu.elapsedTimer = setInterval(dbu.renderNotice, 1000);
  },

  progressHtml: function(src) {
    var lines = [{page: dbuText.checkProgress, scheduled: dbuText.checkProgressScheduled, stock: dbuText.checkProgressStock}[src]];
    var t = dbu.checkStartedAt();
    if (dbu.check && dbu.check.fails >= dbu.lostAfter) lines.push(dbuText.lost + ' · ' + dbuText.retrying);
    else if (t && Date.now() - t >= dbu.checkSlowMs) lines.push(dbuText.checkSlow);
    return '<i class="fa fa-refresh fa-spin dbu-result-icon"></i>' +
      '<div class="dbu-result-body">' +
        '<div class="dbu-result-title">' + dbu.esc(dbuText.checkingTitle) + '&hellip; <span class="dbu-elapsed" aria-hidden="true"></span></div>' +
        lines.map(function(l) { return '<div class="dbu-result-text">' + dbu.esc(l) + '</div>'; }).join('') +
      '</div>';
  },

  // When the running check started (browser clock), or 0 when not known.
  checkStartedAt: function() {
    return dbu.check ? dbu.check.startedAt : dbu.stockCheck;
  },

  renderResult: function() {
    var res = dbu.result, box = $('#dbu-result');
    if (!res) { box.addClass('dbu-hidden'); return; }
    // A missing container needs action; a run where nothing went through is bad too.
    var tone = res.missing.length || (res.failed.length && !res.updated.length && !res.stopped.length) ? 'bad' :
      (res.failed.length || res.stopped.length ? 'warn' : 'ok');
    var counts = [res.updated.length + ' ' + dbuText.resultUpdated];
    if (res.stopped.length) counts.push(res.stopped.length + ' ' + dbuText.resultStopped);
    if (res.failed.length) counts.push(res.failed.length + ' ' + dbuText.resultNotUpdated);
    if (res.missing.length) counts.push(res.missing.length + ' ' + dbuText.resultMissing);
    var tags = [].concat(
      res.updated.map(function(n) { return dbu.tag(n, 'ok', 'fa-check'); }),
      res.stopped.map(function(n) { return dbu.tag(n, 'warn', 'fa-exclamation-circle'); }),
      res.failed.map(function(n) { return dbu.tag(n, 'bad', 'fa-times'); }),
      res.missing.map(function(n) { return dbu.tag(n, 'bad', 'fa-trash-o'); })
    ).join(' ');
    var hints = [];
    if (res.missing.length) hints.push(dbuText.hintMissing);
    if (res.stopped.length) hints.push(dbuText.hintStopped);
    if (res.failed.length) hints.push(dbuText.resultHint);
    box.attr('data-tone', tone).html(
      '<i class="fa ' + (tone == 'ok' ? 'fa-check-circle' : 'fa-exclamation-triangle') + ' dbu-result-icon"></i>' +
      '<div class="dbu-result-body">' +
        '<div class="dbu-result-title">' + dbu.esc(dbuText.resultTitle) + ': ' + dbu.esc(counts.join(', ')) + '</div>' +
        '<div class="dbu-result-list">' + tags + '</div>' +
        hints.map(function(h) { return '<div class="dbu-result-hint">' + dbu.esc(h) + '</div>'; }).join('') +
      '</div>' +
      '<a href="#" role="button" class="dbu-link dbu-dismiss">' + dbu.esc(dbuText.dismiss) + '</a>'
    ).removeClass('dbu-hidden');
  },

  /* ------------------------------------------------------- stock updater */

  // Asks whether the stock updater is busy: is update_container running, and
  // on Unraid 7.4, is a docker task waiting in the task queue. Answers true or
  // false, or null when the server did not give a usable answer: a failed
  // request is not evidence that nothing is running.
  checkBusy: function(cb) {
    var answers = [];
    var take = function(a) {
      answers.push(a);
      if (answers.length < 2) return;
      cb(answers.indexOf(true) >= 0 ? true : (answers.indexOf(null) >= 0 ? null : false));
    };
    // With 'pid' set the stock command runner only reports (pgrep), it never
    // starts anything.
    $.post('/webGui/include/StartCommand.php', {cmd: 'update_container', pid: 1}, function(pid) {
      var p = String(pid == null ? '' : pid).trim();
      take(p === '' || p === '0' ? false : (/^\d+$/.test(p) ? true : null));
    }).fail(function() { take(null); });
    dbu.checkTasks(take);
  },

  // Unraid 7.4 runs openDocker commands from a task queue (createTask), one
  // docker task at a time. An update waiting behind another docker task has
  // no process yet, so pgrep cannot see it; the queue's task list can. Answers
  // whether a docker task is queued, running or being aborted; false where
  // there is no queue; null when the list could not be read.
  checkTasks: function(cb) {
    if (typeof createTask !== 'function' || dbu.noTaskQueue) return cb(false);
    $.ajax({url: '/plugins/dynamix/include/TaskCommand.php', data: {action: 'list'}, dataType: 'json', cache: false}).done(function(list) {
      if (!$.isArray(list)) return cb(null);
      cb(list.some(function(t) { return t && t.type == 'docker' && /^(queued|running|aborting)$/.test(t.status); }));
    }).fail(function(xhr) {
      // A createTask from somewhere else, without the queue behind it: pgrep alone.
      if (xhr.status == 404) { dbu.noTaskQueue = true; return cb(false); }
      cb(null);
    });
  },

  // Keeps the Updater card honest when "Update All" or a single update was
  // started from the Containers tab: a cheap pgrep every 15 s while idle,
  // every 5 s while something is running, nothing while our own run polls.
  watchBusy: function() {
    clearTimeout(dbu.busyTimer);
    dbu.watchCheck();
    dbu.checkBusy(function(busy) {
      if (dbu.run) return;
      if (busy === null) {
        // No answer: keep what we last knew and ask again later.
        dbu.busyTimer = setTimeout(dbu.watchBusy, 15000);
        return;
      }
      var was = dbu.busy;
      dbu.busy = busy;
      // An update seen starting here (the watch said idle before) is noted
      // when it ends, like our own runs, so it does not move "Last check".
      if (was === false && busy) dbu.busyCheckedBefore = dbu.checkedAt;
      if (was && !busy) {
        var before = dbu.busyCheckedBefore;
        dbu.busyCheckedBefore = null;
        dbu.load(function(ok) { if (ok && before !== null) dbu.noteUpdate(before); });
      } else if (was !== busy) {
        dbu.render();
      }
      dbu.busyTimer = setTimeout(dbu.watchBusy, busy ? 5000 : 15000);
    });
  },

  // Asks the server about the update check (see include/CheckUpdates.php).
  // Answers its status, or null when there was no usable answer.
  checkStatus: function(cb) {
    $.ajax({url: dbu.base + '/include/CheckUpdates.php', dataType: 'json', cache: false}).done(function(s) {
      cb(s && typeof s.state == 'string' ? s : null);
    }).fail(function() { cb(null); });
  },

  // Starts the stock update check through CheckUpdates.php. The check runs on
  // in the server after the answer, which only says that it started (or that
  // one was running already, which is then followed instead), so the page
  // follows it to its end before it reports the outcome.
  checkForUpdates: function() {
    if (dbu.locked()) return;
    var c = dbu.check = {source: 'page', before: dbu.availableNames(), startedAt: Date.now(), fails: 0, timer: null};
    dbu.notice = null;
    dbu.render();
    $.post(dbu.base + '/include/CheckUpdates.php', {}, null, 'json').done(function(s) {
      if (dbu.check !== c) return;
      if (s && s.state == 'running') dbu.followCheck(s);
      // A server without PHP-FPM answers once the check is done.
      else if (s && s.state == 'done') dbu.endCheck(s);
      else dbu.endCheck({state: 'failed'}, dbuText.checkFailed);
    }).fail(function() {
      if (dbu.check === c) dbu.endCheck({state: 'failed'}, dbuText.checkFailed);
    });
  },

  // Follows the check the server says is running, until it has ended. One this
  // page did not start (from another page, from this one before a reload, or
  // the scheduled check) is followed too: it locks the page all the same.
  followCheck: function(s) {
    var c = dbu.check;
    if (!c) {
      // How long it has run, by the server's clock: the same on every page.
      var ran = s.started_at && s.now ? Math.max(0, s.now - s.started_at) * 1000 : null;
      c = dbu.check = {before: null, startedAt: ran === null ? 0 : Date.now() - ran, fails: 0, timer: null};
      // An earlier check's outcome is out of date once another one runs.
      if (dbu.notice && dbu.notice.kind == 'check') dbu.notice = null;
    }
    var source = s.source == 'scheduled' ? 'scheduled' : 'page';
    // The rows are only redrawn when what they show changes, not on every poll.
    if (c.source !== source) { c.source = source; dbu.render(); } else dbu.renderCards();
    clearTimeout(c.timer);
    c.timer = setTimeout(dbu.pollCheck, dbu.checkPollMs);
  },

  pollCheck: function() {
    var c = dbu.check;
    if (!c) return;
    dbu.checkStatus(function(s) {
      if (dbu.check !== c) return;
      if (!s) {
        // The check carries on regardless; ask again, less often. After a few
        // in a row the Updater card says that contact is lost.
        c.fails++;
        dbu.renderCards();
        c.timer = setTimeout(dbu.pollCheck, Math.min(dbu.checkPollMs * (c.fails + 1), 15000));
        return;
      }
      c.fails = 0;
      if (s.state == 'running') dbu.followCheck(s);
      else dbu.endCheck(s);
    });
  },

  // The check has ended: reload this list and the Containers tab's, and say
  // how it went. The scheduled check leaves no outcome to report, and a check
  // that left no record (the server restarted) did not finish.
  endCheck: function(s, failText) {
    var c = dbu.check;
    if (!c) return;
    clearTimeout(c.timer);
    dbu.check = null;
    if (c.source == 'page' && s.state != 'done') {
      dbu.notice = {kind: 'check', tone: 'bad', title: dbuText.checkFailedTitle, text: failText || dbuText.checkDied};
      dbu.load();
    } else if (c.source == 'page') {
      dbu.load(function(ok) { if (ok) dbu.checkOutcome(s, c.before); });
    } else {
      dbu.load();
    }
    if (typeof loadlist === 'function') loadlist();
  },

  // A check running without this page having started it shows here as well.
  // Asked along with the busy watch, so also as soon as the page opens.
  watchCheck: function() {
    if (dbu.check || dbu.run) return;
    dbu.checkStatus(function(s) {
      if (s && s.state == 'running' && !dbu.check && !dbu.run) dbu.followCheck(s);
    });
  },

  // before: the names that had an update before the check, or null when the
  // page did not see the check start.
  checkOutcome: function(res, before) {
    var updatable = dbu.containers.filter(function(ct) { return ct.updatable; }).length;
    if (res.online === false) {
      dbu.notice = {kind: 'check', tone: 'warn', title: dbuText.checkOfflineTitle, text: dbuText.checkOffline};
    } else if (!res.changed && updatable) {
      dbu.notice = {kind: 'check', tone: 'warn', title: dbuText.checkNoopTitle, text: dbuText.checkNoop};
    } else {
      var avail = dbu.availableNames(), unknown = dbu.unknownCount();
      var fresh = before ? avail.filter(function(n) { return before.indexOf(n) < 0; }).length : 0;
      var parts = [dbuText.updatesAvailable + ': ' + avail.length];
      if (fresh) parts.push(dbuText.newSinceCheck + ': ' + fresh);
      if (unknown) parts.push(dbuText.unknown + ': ' + unknown);
      dbu.notice = {kind: 'check', tone: unknown ? 'warn' : 'ok', title: dbuText.checkDoneTitle, text: parts.join(' · ')};
    }
    dbu.renderNotice();
  },

  update: function() {
    var names = dbu.selectedNames();
    if (!names.length || dbu.locked()) return;
    // A pick with no known update is a forced update: say so on its row.
    var forced = 0, running = 0;
    var items = names.map(function(n) {
      var ct = dbu.byName[n];
      var force = ct.state == 'current' || ct.state == 'unknown';
      if (force) forced++;
      if (ct.running) running++;
      return '<li data-name="' + dbu.esc(n) + '">' +
        '<i class="fa fa-bars dbu-grip"></i>' +
        '<span class="dbu-confirm-name">' + dbu.esc(n) + '</span>' +
        (force ? '<span class="dbu-confirm-flag">' + dbu.esc(dbuText[ct.state]) + '</span>' : '') +
        '<span class="dbu-confirm-mv">' +
          '<a href="#" role="button" class="dbu-mv dbu-mv-up" title="' + dbu.esc(dbuText.moveUp) + '" aria-label="' + dbu.esc(dbuText.moveUp + ': ' + n) + '"><i class="fa fa-chevron-up"></i></a>' +
          '<a href="#" role="button" class="dbu-mv dbu-mv-down" title="' + dbu.esc(dbuText.moveDown) + '" aria-label="' + dbu.esc(dbuText.moveDown + ': ' + n) + '"><i class="fa fa-chevron-down"></i></a>' +
        '</span></li>';
    }).join('');
    var notes = [];
    if (forced) notes.push(dbuText.confirmForced);
    if (running) notes.push(dbuText.confirmRunning + ': ' + running);
    swal({
      title: dbuText.confirmTitle,
      text: '<div class="dbu-confirm-text">' + dbu.esc(dbuText.confirmText) + '</div><ol class="dbu-confirm">' + items + '</ol>' +
        (notes.length ? '<div class="dbu-confirm-notes">' + notes.map(function(t) { return '<p>' + dbu.esc(t) + '</p>'; }).join('') + '</div>' : ''),
      type: 'warning', html: true, showCancelButton: true, closeOnConfirm: false,
      confirmButtonText: dbuText.confirmButton, cancelButtonText: dbuText.cancel
    }, function() {
      // The list in the dialog is the order the user settled on.
      var order = $('.dbu-confirm li').map(function() { return $(this).attr('data-name'); }).get();
      dbu.start(order.length ? order : names);
    });
    // Drag to reorder when jQuery UI is on the page (the Docker page loads it);
    // the arrows work regardless.
    if ($.fn.sortable) {
      setTimeout(function() {
        $('.dbu-confirm').sortable({axis: 'y', containment: 'parent', handle: '.dbu-grip', tolerance: 'pointer'});
      }, 0);
    }
  },

  start: function(order) {
    // A second click on the confirm button while the checks below run is ignored.
    if (dbu.starting || dbu.run) return;
    // The dialog's confirm button is shared by every SweetAlert on the page,
    // so it is enabled again before any other dialog takes over.
    var confirmBtn = $('.sweet-alert button.confirm').prop('disabled', true);
    var done = function() { dbu.starting = false; confirmBtn.prop('disabled', false); };
    dbu.starting = true;
    var abort = function() {
      done();
      swal({title: dbuText.progressTitle, text: dbuText.startFailed, type: 'error'});
    };
    // Refuse to start while an update check runs (from any page), while the
    // stock updater is already busy (Update All, single update, ...), and when
    // the server cannot say whether either is the case.
    dbu.checkStatus(function(s) {
      if (!s) return abort();
      if (s.state == 'running') {
        done();
        swal({title: dbuText.progressTitle, text: dbuText.checkRunning, type: 'error'});
        dbu.followCheck(s);
        return;
      }
      dbu.startIdle(order, done, abort);
    });
  },

  // start(), once no update check runs.
  startIdle: function(order, done, abort) {
    dbu.checkBusy(function(busy) {
      if (busy === null) return abort();
      if (busy) {
        done();
        swal({title: dbuText.progressTitle, text: dbuText.busy, type: 'error'});
        dbu.busy = true;
        dbu.render();
        dbu.watchBusy();
        return;
      }
      // Fresh snapshot of the container IDs right before starting, so a
      // container counts as updated only when Docker replaced it in this run.
      // Without one there is nothing to compare against, so nothing starts.
      dbu.load(function(ok) {
        if (!ok) return abort();
        done();
        var names = order.filter(function(n) { return dbu.byName[n] && dbu.byName[n].updatable; });
        if (!names.length) { if (swal.close) swal.close(); return; }
        var before = {}, wasRunning = {}, status = {};
        names.forEach(function(n, i) {
          before[n] = dbu.byName[n].id;
          wasRunning[n] = !!dbu.byName[n].running;
          status[n] = i ? 'queued' : 'updating';
        });
        dbu.result = null;
        dbu.renderResult();
        dbu.run = {names: names, before: before, wasRunning: wasRunning, status: status, timer: null, inFlight: false,
          fails: 0, lost: false, checkedBefore: dbu.checkedAt};
        dbu.saveRun();
        dbu.render();
        // Same call as the stock "Update All" button: update_container takes a
        // '*' separated, URI-encoded list and processes it sequentially.
        openDocker('update_container ' + names.map(encodeURIComponent).join('*'), dbuText.progressTitle, '', 'dbuAfterUpdate');
        dbu.run.timer = setTimeout(dbu.poll, dbu.pollMs);
      });
    });
  },

  // A container is done once its ID changed. The first one not done is the one
  // in progress: the stock script works through the list in order. If the
  // script skips a container that failed, the marker lags until the run ends,
  // when everything still unchanged is reported as not updated.
  applyIds: function(r, byName) {
    r.names.forEach(function(n) {
      var ct = byName[n];
      if (ct && ct.id && ct.id !== r.before[n]) r.status[n] = 'done';
    });
    var seen = false;
    r.names.forEach(function(n) {
      if (r.status[n] == 'done') return;
      r.status[n] = seen ? 'queued' : 'updating';
      seen = true;
    });
  },

  byNameOf: function(data) {
    var byName = {};
    data.containers.forEach(function(ct) { byName[ct.name] = ct; });
    return byName;
  },

  // Running state from a poll, onto the list on screen, so the State column
  // follows each container through stop, removal and recreation.
  applyLive: function(byName) {
    dbu.containers.forEach(function(ct) {
      var live = byName[ct.name];
      ct.absent = !live;
      if (live) { ct.running = live.running; ct.paused = live.paused; }
    });
  },

  // One poll: the container list, then whether the updater still runs. A run
  // only ends on a definite "not running"; failed requests are retried with a
  // growing delay, and after a few in a row the page says it lost contact.
  poll: function() {
    var r = dbu.run;
    if (!r || r.inFlight) return;
    clearTimeout(r.timer);
    r.inFlight = true;
    dbu.fetchList(function(data) {
      if (dbu.run !== r) return;
      if (!data) { r.inFlight = false; return dbu.noAnswer(r, dbu.poll); }
      var byName = dbu.byNameOf(data);
      dbu.applyIds(r, byName);
      dbu.applyLive(byName);
      dbu.checkBusy(function(busy) {
        if (dbu.run !== r) return;
        if (busy === null) { r.inFlight = false; return dbu.noAnswer(r, dbu.poll); }
        r.fails = 0;
        r.lost = false;
        if (busy) {
          r.seenBusy = true;
          r.inFlight = false;
          dbu.render();
          r.timer = setTimeout(dbu.poll, dbu.pollMs);
        } else {
          dbu.finish(r);
        }
      });
    }, 'ids');
  },

  // Counts a request that went unanswered while following a run. After a few
  // in a row the page says it lost contact; retries slow down to every 15 s.
  noAnswer: function(r, retry) {
    r.fails++;
    r.lost = r.fails >= dbu.lostAfter;
    dbu.render();
    r.timer = setTimeout(retry, Math.min(dbu.pollMs * r.fails, 15000));
  },

  finish: function(r) {
    clearTimeout(r.timer);
    // Keeps poll() (and dbuAfterUpdate) out while the run is being closed.
    r.inFlight = true;
    // One last look: the final recreate can land between the list fetch and
    // the busy check that ended the run. Without that list the verdict would
    // be a guess, so a failed fetch is retried like a failed poll.
    dbu.fetchList(function(data) {
      if (dbu.run !== r) return;
      if (!data) return dbu.noAnswer(r, function() { if (dbu.run === r) dbu.finish(r); });
      var byName = dbu.byNameOf(data);
      dbu.applyIds(r, byName);
      var res = {status: r.status, updated: [], stopped: [], failed: [], missing: []};
      r.names.forEach(function(n) {
        var ct = byName[n];
        if (r.status[n] == 'done') {
          // Recreated. The stock updater starts it again only if it ran before;
          // when that start failed the container is updated but down.
          if (r.wasRunning[n] && ct && !ct.running) { r.status[n] = 'stopped'; res.stopped.push(n); }
          else res.updated.push(n);
        } else if (!ct) {
          // The stock updater removes a container before it creates the new
          // one, so a container that is gone was removed and never recreated.
          r.status[n] = 'missing';
          res.missing.push(n);
        } else {
          r.status[n] = 'failed';
          res.failed.push(n);
        }
      });
      dbu.run = null;
      dbu.clearRun();
      dbu.busy = false;
      dbu.result = res;
      dbu.selected = {};
      dbu.renderResult();
      // A run picked up after a reload that had already ended is not noted: a
      // real check may have run since, and the note would hide it.
      var note = !r.resumed || r.seenBusy;
      dbu.load(function(ok) { if (ok && note) dbu.noteUpdate(r.checkedBefore); });
      dbu.watchBusy();
      if (typeof loadlist === 'function') loadlist();
    }, 'ids');
  },

  // The way out when the server stays unreachable: stop following the run
  // without claiming an outcome. The busy watch takes over from here.
  stopTracking: function() {
    var r = dbu.run;
    if (!r) return;
    clearTimeout(r.timer);
    dbu.run = null;
    dbu.clearRun();
    dbu.busy = null;
    dbu.render();
    dbu.load();
    dbu.watchBusy();
  },

  // Keeps the run in the browser: the stock updater carries on when the page is
  // reloaded or closed. The list as it was at the start goes with it, because
  // while the updater runs the full list is not fetched (see fetchList).
  saveRun: function() {
    var r = dbu.run;
    try {
      localStorage.setItem(dbu.runKey, JSON.stringify({
        started: Date.now(), names: r.names, before: r.before, wasRunning: r.wasRunning, checkedBefore: r.checkedBefore,
        list: {containers: dbu.containers, checked_at: dbu.checkedAt, status_mtime: dbu.statusMtime, now: dbu.serverNow, loadedAt: dbu.loadedAt}
      }));
    } catch (e) {}
  },

  clearRun: function() {
    try { localStorage.removeItem(dbu.runKey); } catch (e) {}
  },

  // Picks up a run saved by saveRun and polls it at once: if the updater has
  // finished meanwhile, the first poll reports the outcome. Answers whether
  // there was a run to pick up.
  resume: function() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(dbu.runKey)); } catch (e) {}
    if (!s) return false;
    var age = Date.now() - s.started;
    if (!(age >= 0 && age < dbu.runMaxAge) || !$.isArray(s.names) || !s.names.length || !s.before ||
        !s.wasRunning || typeof s.checkedBefore != 'number' || !s.list || !$.isArray(s.list.containers)) {
      dbu.clearRun();
      return false;
    }
    dbu.loaded = true;
    dbu.containers = s.list.containers;
    dbu.byName = dbu.byNameOf(s.list);
    dbu.checkedAt = s.list.checked_at || 0;
    dbu.statusMtime = s.list.status_mtime || 0;
    dbu.serverNow = s.list.now || 0;
    dbu.loadedAt = s.list.loadedAt || 0;
    var status = {};
    s.names.forEach(function(n, i) { status[n] = i ? 'queued' : 'updating'; });
    dbu.run = {names: s.names, before: s.before, wasRunning: s.wasRunning, status: status, timer: null, inFlight: false,
      fails: 0, lost: false, checkedBefore: s.checkedBefore, resumed: true, seenBusy: false};
    dbu.render();
    dbu.poll();
    return true;
  },

  // Every update rewrites the stock update status file, whose age is what
  // "Last check" shows. After an update run the server is told that this
  // rewrite was an update and when the last check before it ran, so "Last
  // check" keeps that time (see include/LastCheck.php).
  noteUpdate: function(checkedBefore) {
    if (!dbu.statusMtime || dbu.checkedAt === checkedBefore) return;
    $.post(dbu.base + '/include/LastCheckNote.php', {mtime: dbu.statusMtime, checked_at: checkedBefore}, null, 'json').done(function(res) {
      if (res && res.ok && dbu.checkedAt !== checkedBefore) {
        dbu.checkedAt = checkedBefore;
        dbu.render();
      }
    });
  }
};

// Called by the Unraid progress window (or, on 7.4+, the task tray) once the
// update run has finished. Must stay a global function: it is looked up by name.
function dbuAfterUpdate() {
  if (dbu.run) { dbu.poll(); return; }
  dbu.load();
  dbu.watchBusy();
  if (typeof loadlist === 'function') loadlist();
}

$(function() {
  var list = $('#dbu-list');

  list.on('click', 'input.dbu-sel', function(e) {
    dbu.toggle($(this).closest('tr').attr('data-name'), this.checked, e.shiftKey);
  });
  list.on('click', 'tr.dbu-row:not(.dbu-disabled) td:not(.dbu-check)', function(e) {
    if (dbu.run) return;
    var name = $(this).closest('tr').attr('data-name');
    dbu.toggle(name, !dbu.selected[name], e.shiftKey);
  });
  // No text selection on shift-click ranges.
  list.on('mousedown', 'tr', function(e) { if (e.shiftKey) e.preventDefault(); });

  $('#dbu-checkall').on('change', function() {
    var on = this.checked;
    dbu.visible().forEach(function(ct) {
      if (!dbu.selectable(ct)) return;
      if (on) dbu.selected[ct.name] = true; else delete dbu.selected[ct.name];
    });
    dbu.render();
  });
  $('#dbu-clear').on('click', function() { dbu.selected = {}; dbu.render(); });
  $('#dbu .dbu-chips').on('click', '.dbu-chip', function() { dbu.setView($(this).attr('data-view')); });
  $('#dbu-search').on('input search', function() {
    dbu.rawQuery = this.value;
    dbu.query = $.trim(this.value).toLowerCase();
    dbu.lastClick = null;
    dbu.render();
  });
  $('#dbu-empty').on('click', '#dbu-clearfilter', function() { $('#dbu-search').val('').trigger('input'); });
  $('#dbu-result').on('click', '.dbu-dismiss', function() { dbu.result = null; dbu.renderResult(); dbu.render(); });
  $('#dbu-notice').on('click', '.dbu-dismiss', function() { dbu.notice = null; dbu.renderNotice(); });
  $('#dbu-check').on('click', dbu.checkForUpdates);
  $('#dbu-update').on('click', dbu.update);
  $('#dbu-stoptrack').on('click', dbu.stopTracking);

  // The stock Containers tab shares this document. These hooks follow what it
  // does: its update check locks this page and refreshes it when done, its
  // list reloads refresh this list, and an update it starts is picked up at
  // once instead of at the next busy poll.
  var stockCheck = /\/dynamix\.docker\.manager\/include\/DockerUpdate\.php/;
  var stockList  = /\/dynamix\.docker\.manager\/include\/DockerContainers\.php/;
  var stockStart = /\/include\/(StartCommand|TaskCommand)\.php/;
  $(document).ajaxSend(function(e, xhr, o) {
    if (stockCheck.test(o.url) && !dbu.stockCheck) {
      dbu.stockCheck = Date.now();
      if (dbu.notice && dbu.notice.kind == 'check') dbu.notice = null;
      dbu.render();
    }
  }).ajaxComplete(function(e, xhr, o) {
    if (stockCheck.test(o.url) && dbu.stockCheck) {
      dbu.stockCheck = 0;
      // During a run the full list waits for the run's end (see ContainerList.php).
      if (dbu.run) dbu.render(); else dbu.load();
    } else if (stockList.test(o.url)) {
      dbu.loadSoon();
    } else if (stockStart.test(o.url) && !dbu.run && /(^|&)cmd=update_container/.test(o.data || '') && !/(^|&)pid=/.test(o.data || '')) {
      setTimeout(dbu.watchBusy, 1000);
    }
  });

  // Arrows inside the confirmation dialog (it lives outside #dbu). The arrow
  // keeps the focus, so it can be pressed again to move the row further.
  $(document).on('click', '.dbu-confirm .dbu-mv', function(e) {
    e.preventDefault();
    var li = $(this).closest('li');
    if ($(this).hasClass('dbu-mv-up')) { if (li.prev().length) li.insertBefore(li.prev()); }
    else { if (li.next().length) li.insertAfter(li.next()); }
    $(this).trigger('focus');
  });

  // The page's links act as buttons: href="#" makes them reachable with the
  // keyboard (Enter clicks them), Space clicks them as it does a button, and
  // the browser never follows the "#".
  var links = '#dbu a[role=button], .dbu-confirm a[role=button]';
  $(document).on('click', links, function(e) { e.preventDefault(); })
    .on('keydown', links, function(e) {
      if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); $(this).trigger('click'); }
    });

  try { dbu.view = localStorage.getItem('dbu-view') || 'available'; } catch (e) {}
  if (dbu.view != 'all' && dbu.view != 'running') dbu.view = 'available';

  if (!dbu.resume()) {
    dbu.load();
    dbu.watchBusy();
  }
  // Keep "Last check" ticking while the page stays open.
  setInterval(function() { if (!dbu.run) dbu.renderCards(); }, 60000);
});
