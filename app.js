/* Shift Desk. Accounts: Firebase Auth. Reports: Firestore (users/{uid}/shifts/{date}). Events: Firestore (events/{id}), added by admins. Local cache per user in localStorage. */
(function () {
  'use strict';

  /* Built-in cards. Names can be changed, and more cards added, in Settings. */
  var DEF_SF = [
    { id: 'prayer', btn: 'Prayer request', rep: 'PRAYER REQUESTS' },
    { id: 'service', btn: 'Service information', rep: 'SERVICE INFORMATION' },
    { id: 'inquiry', btn: 'Inquiry', rep: 'INQUIRIES' },
    { id: 'complaint', btn: 'Complaint', rep: 'COMPLAINTS' },
    { id: 'testimony', btn: 'Testimony', rep: 'TESTIMONIES' },
    { id: 'other', btn: 'Other', rep: 'OTHER' }
  ];
  var DEF_NOT = [
    /* hidden: no longer shown as a card, but old days that logged it keep their count */
    { id: 'notsf', btn: 'Calls not entered in SF', rep: 'CALLS NOT ENTERED IN SF ', hidden: true },
    { id: 'successful', btn: 'Successful (non priority)', rep: 'SUCCESSFUL (NON PRIORITY CALLS)' }
  ];
  var DEF_DISC = [
    { id: 'disconnected', btn: 'Disconnected', rep: 'DISCONNECTED CALLS' }
  ];
  var LEGACY_SF = {};
  DEF_SF.forEach(function (x) { LEGACY_SF[x.id] = true; });
  /* Live lists, rebuilt from the saved card settings by applyCards() */
  var SF_CATS = [], NOT_SF = [], DISC = [];
  var LABEL = {}, KNOWN = {}, GROUP = {};

  var DEFAULT_PROFILE = { name: '', ext: '', start: '07:00', end: '15:30' };
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  var S = {
    profile: Object.assign({}, DEFAULT_PROFILE),
    uid: '', email: '', auth: null, db: null, pendingProfile: null,
    today: '', dayKey: '', calls: [], shift: null,
    col: null, unsub: null,
    timer: null, chain: Promise.resolve(), pending: 0,
    lastRemoved: null, toastTimer: null,
    cards: { names: {}, custom: [] },
    events: [], evUnsub: null, evLoaded: false, evError: false, evErrCode: '',
    hist: [], histSel: ''
  };

  function $(id) { return document.getElementById(id); }
  function p2(n) { return String(n).padStart(2, '0'); }

  /* ---------- date helpers ---------- */
  function keyOf(d) { return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
  function parseKey(k) { var a = k.split('-'); return new Date(+a[0], +a[1] - 1, +a[2]); }
  function ordinal(n) {
    var r = n % 100;
    if (r >= 11 && r <= 13) return n + 'th';
    var m = n % 10;
    return n + (m === 1 ? 'st' : m === 2 ? 'nd' : m === 3 ? 'rd' : 'th');
  }
  function ordDate(key) { var d = parseKey(key); return ordinal(d.getDate()) + ' of ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear(); }
  function evRange(ev) {
    var a = ev.date, b = ev.endDate;
    if (!b || b === a) return ordDate(a);
    var da = parseKey(a), db = parseKey(b);
    if (da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth())
      return ordinal(da.getDate()) + ' – ' + ordinal(db.getDate()) + ' of ' + MONTHS[da.getMonth()] + ' ' + da.getFullYear();
    return ordDate(a) + ' – ' + ordDate(b);
  }
  function shiftKey(key, delta) { var d = parseKey(key); d.setDate(d.getDate() + delta); return keyOf(d); }
  function fmt12(hhmm) {
    var a = hhmm.split(':'), h = +a[0], m = a[1];
    var ap = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12; if (h12 === 0) h12 = 12;
    return p2(h12) + ':' + m + ' ' + ap;
  }
  function fmtClock(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '--';
    var h = d.getHours(), ap = h >= 12 ? 'PM' : 'AM', h12 = h % 12; if (h12 === 0) h12 = 12;
    return p2(h12) + ':' + p2(d.getMinutes()) + ' ' + ap;
  }
  function mins(hhmm) { var a = hhmm.split(':'); return (+a[0]) * 60 + (+a[1]); }
  function dur(totalMin) {
    var m = Math.max(0, Math.round(totalMin));
    var h = Math.floor(m / 60);
    return h > 0 ? h + 'h ' + p2(m % 60) + 'm' : (m % 60) + 'm';
  }

  /* ---------- local cache (separate per account) ---------- */
  function lsKey(k) { return 'shiftdesk:' + (S.uid || 'guest') + ':' + k; }
  function lsGet(k) { try { return JSON.parse(localStorage.getItem(lsKey(k)) || 'null'); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(lsKey(k), JSON.stringify(v)); } catch (e) { /* ignore */ } }

  function normalize(list) {
    if (!Array.isArray(list)) return [];
    return list.map(function (x) {
      if (LEGACY_SF[x.type] && x.sf === false) return { id: x.id, t: x.t, type: 'notsf' };
      return { id: x.id, t: x.t, type: x.type };
    });
  }

  /* ---------- derived numbers + report ---------- */
  function tally(list) {
    list = list || S.calls;
    var c = { sf: 0, notsfGroup: 0, discGroup: 0, total: 0 };
    Object.keys(KNOWN).forEach(function (id) { c[id] = 0; });
    list.forEach(function (x) {
      if (!KNOWN[x.type]) return;
      var g = GROUP[x.type];
      c[x.type]++;
      /* disconnected calls are counted on their own in the report AND are part of the total answered */
      c.total++;
      if (g === 'sf') c.sf++; else if (g === 'notsf') c.notsfGroup++; else c.discGroup++;
    });
    return c;
  }
  function reportText(key, calls, shift) {
    key = key || S.dayKey; calls = calls || S.calls;
    var c = tally(calls), p = S.profile, sh = shift || dayShift();
    var lines = [
      'End of Shift Summary', '',
      'Name: ' + p.name, '',
      'Extension: ' + p.ext,
      'Date: ' + ordDate(key),
      'Shift : ' + fmt12(sh.start) + ' - ' + fmt12(sh.end), '',
      'CALL METRICS', ''
    ];
    /* Successful + Disconnected (and their custom cards) now sit under one "Calls not entered in SF" heading */
    lines.push('CALLS NOT ENTERED IN SF: ' + p2(c.notsfGroup + c.discGroup), '');
    NOT_SF.forEach(function (x) {
      if (x.hidden) {
        /* old hidden card: only shown on days that have a count for it */
        if (c[x.id]) lines.push(x.rep.trim() + ': ' + p2(c[x.id]));
        return;
      }
      lines.push(x.rep + ': ' + p2(c[x.id]));
    });
    DISC.forEach(function (x) { lines.push(x.rep + ': ' + p2(c[x.id])); });
    lines.push('', 'CALLS ENTERED IN SF: ' + p2(c.sf), '');
    SF_CATS.forEach(function (x) { lines.push(x.rep + ': ' + p2(c[x.id])); });
    lines.push('', 'TOTAL CALLS ANSWERED: ' + p2(c.total), '');
    lines.push('Thank you!');
    return lines.join('\n');
  }

  /* ---------- login message (shift start minus 5 minutes) ---------- */
  function loginTime(shift) {
    var m = ((mins(shift.start) - 5) % 1440 + 1440) % 1440;
    var h = Math.floor(m / 60), ap = h >= 12 ? 'PM' : 'AM', h12 = h % 12; if (h12 === 0) h12 = 12;
    return p2(h12) + '.' + p2(m % 60) + ' ' + ap;
  }
  function loginDate(key) {
    var d = parseKey(key);
    return p2(d.getDate()) + ordinal(d.getDate()).replace(/^\d+/, '') + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }

  function loginText(key, shift) {
    key = key || S.dayKey;
    var p = S.profile, sh = shift || dayShift();
    return [
      'LOGIN MESSAGE',
      '',
      'Name- ' + p.name,
      'Log In Time – ' + loginTime(sh),
      'Extension – ' + p.ext,
      'Date – ' + loginDate(key),
      '',
      'Thank you!'
    ].join('\n');
  }

  /* ---------- rendering ---------- */
  function setStatus(text) {
    if (text) { $('saveState').textContent = text; return; }
    $('saveState').textContent = S.col ? 'Saved to your account' : 'Saved on this device only';
  }
  function renderHeader() {
    $('agName').textContent = S.profile.name || 'Your name';
    $('agMeta').textContent = 'Ext ' + (S.profile.ext || '—');
    $('agMail').textContent = S.email;
  }
  function renderDayNav() {
    var isToday = S.dayKey === S.today;
    $('dayLabel').textContent = (isToday ? 'Today · ' : '') + ordDate(S.dayKey);
    $('btnNext').disabled = S.dayKey >= S.today;
    $('btnToday').hidden = isToday;
  }
  function render() {
    var c = tally();
    SF_CATS.concat(NOT_SF, DISC).forEach(function (x) {
      var el = document.querySelector('[data-count="' + x.id + '"]');
      if (el) el.textContent = p2(c[x.id]);
      var mn = document.querySelector('[data-minus="' + x.id + '"]');
      if (mn) mn.disabled = c[x.id] === 0;
    });
    $('totalNum').textContent = p2(c.total);
    $('headTotal').textContent = p2(c.total);
    $('sfNum').textContent = p2(c.sf);
    $('notSfGroupNum').textContent = p2(c.notsfGroup);
    $('report').textContent = reportText();
    $('loginReport').textContent = loginText();
    updateShiftInfo();

    var list = $('logList');
    list.textContent = '';
    for (var i = S.calls.length - 1; i >= 0; i--) {
      var x = S.calls[i];
      var li = document.createElement('li'); li.className = 'logrow';
      var t = document.createElement('span'); t.className = 'logtime'; t.textContent = fmtClock(x.t);
      var n = document.createElement('span'); n.className = 'logtype'; n.textContent = LABEL[x.type] || x.type;
      li.appendChild(t); li.appendChild(n);
      var rm = document.createElement('button');
      rm.type = 'button'; rm.className = 'ghost'; rm.dataset.act = 'rm'; rm.dataset.id = x.id; rm.textContent = 'Remove';
      li.appendChild(rm);
      list.appendChild(li);
    }
    $('logEmpty').hidden = S.calls.length > 0;
    list.hidden = S.calls.length === 0;
  }

  /* ---------- per-day shift (shown on dashboard, edited in Settings) ---------- */
  function updateShiftInfo() {
    var s = dayShift(), txt = 'Shift: ' + fmt12(s.start) + ' – ' + fmt12(s.end);
    if (!validShift(S.shift) && S.dayKey !== S.today) txt += ' (not saved for this day, showing the default shift. Set it in Settings)';
    $('dayShiftInfo').textContent = txt;
  }
  /* The shift used for the progress bar: always today's shift */
  function todayShift() {
    if (S.dayKey === S.today) return dayShift();
    var c = lsGet(S.today);
    return c && validShift(c.shift) ? c.shift : { start: S.profile.start, end: S.profile.end };
  }
  function showShiftFor(key) {
    var s;
    if (key === S.dayKey) s = dayShift();
    else {
      var c = lsGet(key);
      s = c && validShift(c.shift) ? c.shift : { start: S.profile.start, end: S.profile.end };
    }
    $('dsStart').value = s.start; $('dsEnd').value = s.end;
    if (key !== S.dayKey && S.col) {
      S.col.doc(key).get().then(function (snap) {
        if ($('dsDate').value !== key || !snap.exists) return;
        var d = snap.data() || {};
        if (validShift(d.shift)) { $('dsStart').value = d.shift.start; $('dsEnd').value = d.shift.end; }
      }).catch(function () {});
    }
  }
  function fillShiftForm() {
    $('dsDate').max = S.today;
    $('dsDate').value = S.dayKey;
    $('dsErr').hidden = true;
    showShiftFor(S.dayKey);
  }
  function saveDayShift() {
    var key = $('dsDate').value, st = $('dsStart').value, en = $('dsEnd').value, err = $('dsErr');
    if (!key || key > S.today) { err.textContent = 'Pick today or an earlier day.'; err.hidden = false; return; }
    if (!st || !en) { err.textContent = 'Set both shift times.'; err.hidden = false; return; }
    err.hidden = true;
    var shift = { start: st, end: en };
    if (key === S.dayKey) {
      S.shift = shift;
      touch(); tick();
      toast('Shift saved');
      return;
    }
    var cached = lsGet(key) || { date: key, calls: [] };
    lsSet(key, { date: key, calls: cached.calls || [], shift: shift });
    tick();
    if (!S.col) { toast('Shift saved on this device only'); return; }
    flushNow();
    var col = S.col, ref = col.doc(key);
    S.chain = S.chain
      .then(function () { return ref.get({ source: 'server' }); })
      .then(function (snap) {
        var now = new Date().toISOString();
        return snap.exists
          ? ref.update({ shift: shift, updatedAt: now })
          : ref.set({ date: key, calls: normalize(cached.calls), shift: shift, updatedAt: now });
      })
      .then(function () { toast('Shift saved'); })
      .catch(function () { toast('Could not save. Check your connection.'); });
  }

  /* ---------- toast ---------- */
  function toast(msg, undoFn) {
    $('toastMsg').textContent = msg;
    var u = $('toastUndo');
    u.hidden = !undoFn;
    u.onclick = undoFn ? function () { undoFn(); hideToast(); } : null;
    $('toast').hidden = false;
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(hideToast, undoFn ? 6000 : 2500);
  }
  function hideToast() { $('toast').hidden = true; S.lastRemoved = null; }

  /* ---------- saving ---------- */
  /* Each day freezes the shift times it was first logged with (or that you set in Settings), so changing a shift later never alters other days' reports. A day with no saved shift falls back to your default profile shift. */
  function validShift(x) { return !!(x && /^\d\d:\d\d$/.test(x.start || '') && /^\d\d:\d\d$/.test(x.end || '')); }
  function dayShift() {
    return validShift(S.shift) ? S.shift : { start: S.profile.start, end: S.profile.end };
  }
  function body() { return { date: S.dayKey, calls: S.calls, shift: dayShift(), updatedAt: new Date().toISOString() }; }
  function enqueue(key, data) {
    if (!S.col) { setStatus(); return; }
    var col = S.col;
    S.pending++;
    setStatus('Saving…');
    S.chain = S.chain.then(function () { return col.doc(key).set(data); })
      .then(function () { S.pending--; if (S.pending === 0) setStatus(); })
      .catch(function () { S.pending--; setStatus('Could not reach your account. Kept on this device.'); });
  }
  function scheduleSave() {
    clearTimeout(S.timer);
    var key = S.dayKey;
    S.timer = setTimeout(function () { S.timer = null; enqueue(key, body()); }, 400);
  }
  function flushNow() {
    if (S.timer) { clearTimeout(S.timer); S.timer = null; enqueue(S.dayKey, body()); }
  }
  function touch() {
    if (!validShift(S.shift)) S.shift = dayShift();   /* freeze this day's shift on its first save */
    lsSet(S.dayKey, body());
    render();
    if (S.col) { setStatus('Saving…'); scheduleSave(); } else { setStatus(); }
  }

  /* ---------- live sync from other devices ---------- */
  function watch(key) {
    if (S.unsub) { S.unsub(); S.unsub = null; }
    if (!S.col) return;
    S.unsub = S.col.doc(key).onSnapshot(function (snap) {
      if (S.dayKey !== key) return;
      if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
      if (S.timer || S.pending > 0) return;
      if (snap.exists) {
        var d = snap.data() || {};
        var incoming = normalize(d.calls), incShift = validShift(d.shift) ? d.shift : null;
        if (JSON.stringify(incoming) !== JSON.stringify(S.calls) || JSON.stringify(incShift) !== JSON.stringify(S.shift)) {
          S.calls = incoming; S.shift = incShift;
          lsSet(key, { date: key, calls: incoming, shift: incShift });
          render();
        }
      } else if (S.calls.length) {
        enqueue(key, body());
      }
    }, function () { setStatus('Live sync stopped. Reload to reconnect.'); });
  }

  /* ---------- events (added by admins, read-only here) ---------- */
  function stopEvents() {
    if (S.evUnsub) { S.evUnsub(); S.evUnsub = null; }
    S.events = []; S.evLoaded = false; S.evError = false; S.evErrCode = '';
  }
  /* Loads every event (no date filter), because regular (weekly) events carry a placeholder date. Dated events are filtered on the client. */
  function watchEvents() {
    stopEvents();
    if (!S.db) return;
    var myUid = S.uid;
    S.evUnsub = S.db.collection('events').onSnapshot(function (snap) {
      if (S.uid !== myUid) return;
      S.events = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
      S.evLoaded = true; S.evError = false;
      renderEvents();
    }, function (e) {
      S.evError = true; S.evLoaded = true; S.evErrCode = (e && e.code) || '';
      renderEvents();
    });
  }
  function isRegular(e) { return e.type === 'regular'; }
  function upcomingEvents() {
    return S.events.filter(function (e) {
      return !isRegular(e) && typeof e.date === 'string' && (e.endDate || e.date) >= S.today;
    }).sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      var at = a.time || '', bt = b.time || '';
      return at < bt ? -1 : at > bt ? 1 : 0;
    });
  }
  function regWeekday(e) {
    return (typeof e.weekday === 'number' && e.weekday >= 0 && e.weekday <= 6) ? e.weekday : 6;
  }
  function regularEvents() {
    return S.events.filter(isRegular).sort(function (a, b) {
      var da = (regWeekday(a) + 6) % 7, db = (regWeekday(b) + 6) % 7;   /* Monday first */
      if (da !== db) return da - db;
      var at = a.time || '', bt = b.time || '';
      if (at !== bt) return at < bt ? -1 : 1;
      return String(a.title || '').localeCompare(String(b.title || ''));
    });
  }
  function daysUntil(key) { return Math.round((parseKey(key) - parseKey(S.today)) / 86400000); }
  function dateParts(key) {
    var d = parseKey(key), p = document.createElement('div'); p.className = 'evpart';
    [['evmonth', MONTHS[d.getMonth()].slice(0, 3)], ['evday', p2(d.getDate())], ['evweek', WEEKDAYS[d.getDay()].slice(0, 3)]].forEach(function (x) {
      var e = document.createElement('div'); e.className = x[0]; e.textContent = x[1]; p.appendChild(e);
    });
    return p;
  }
  /* one date block; a multi-day event shows the start date, an arrow and the end date inside the same block */
  function dateBadges(ev) {
    var range = ev.endDate && ev.endDate !== ev.date;
    var box = document.createElement('div'); box.className = 'evdate' + (range ? ' evrange' : '');
    box.appendChild(dateParts(ev.date));
    if (range) {
      var to = document.createElement('div'); to.className = 'evto'; to.textContent = '↓';
      box.appendChild(to); box.appendChild(dateParts(ev.endDate));
    }
    return box;
  }
  /* one labelled row inside the card: icon + label + value */
  function infoRow(icon, label, value) {
    var r = document.createElement('div'); r.className = 'evrow';
    var i = document.createElement('span'); i.className = 'evicon'; i.textContent = icon; i.setAttribute('aria-hidden', 'true');
    var l = document.createElement('span'); l.className = 'evlabel'; l.textContent = label;
    var v = document.createElement('span'); v.className = 'evval'; v.textContent = value;
    r.appendChild(i); r.appendChild(l); r.appendChild(v); return r;
  }
  /* one line = one point; leading "- ", "• ", "1. " etc. are stripped */
  function pointsOf(text) {
    return String(text || '').split(/\r?\n/).map(function (s) {
      return s.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, '').trim();
    }).filter(Boolean);
  }
  /* weekly badge: "Every / Sat / Weekly" */
  function weekdayBadge(ev) {
    var box = document.createElement('div'); box.className = 'evdate';
    var part = document.createElement('div'); part.className = 'evpart';
    [['evmonth', 'Every'], ['evday', WEEKDAYS[regWeekday(ev)].slice(0, 3)], ['evweek', 'Weekly']].forEach(function (x) {
      var e = document.createElement('div'); e.className = x[0]; e.textContent = x[1]; part.appendChild(e);
    });
    box.appendChild(part); return box;
  }
  /* one card builder for both dated and weekly events (same layout as the admin panel, without Edit/Delete) */
  function buildEventCard(ev, reg) {
    var card = document.createElement('article'); card.className = 'evcard' + (reg ? ' regular' : '');
    var chip = document.createElement('span'); chip.className = 'evchip';
    if (reg) {
      chip.textContent = 'Weekly';
    } else {
      var n = daysUntil(ev.date), ongoing = ev.date <= S.today && (ev.endDate || ev.date) >= S.today;
      if (n <= 7) card.classList.add('soon');
      if (ongoing) { chip.textContent = 'Ongoing'; chip.classList.add('today'); }
      else if (n === 0) { chip.textContent = 'Today'; chip.classList.add('today'); }
      else if (n === 1) chip.textContent = 'Tomorrow';
      else chip.textContent = 'In ' + n + ' days';
    }
    var kind = document.createElement('span'); kind.className = 'evchip'; kind.textContent = reg ? 'Regular Event' : 'Upcoming Event';

    var bodyEl = document.createElement('div'); bodyEl.className = 'evbody';
    bodyEl.appendChild(chip); bodyEl.appendChild(kind);
    var title = document.createElement('h2'); title.className = 'evtitle'; title.textContent = ev.title || 'Event';
    bodyEl.appendChild(title);

    var info = document.createElement('div'); info.className = 'evinfo';
    info.appendChild(infoRow('📅', 'Date', reg ? 'Every ' + WEEKDAYS[regWeekday(ev)] : evRange(ev)));
    if (ev.time) info.appendChild(infoRow('🕒', 'Time', fmt12(ev.time) + (ev.tz ? ' ' + ev.tz : '')));
    if (ev.location) info.appendChild(infoRow('📍', 'Location', ev.location));
    if (ev.conductedBy) info.appendChild(infoRow('🎤', 'Conducted by', ev.conductedBy));
    bodyEl.appendChild(info);

    var pts = pointsOf(ev.description);
    if (pts.length > 1) {
      var ul = document.createElement('ul'); ul.className = 'evpoints';
      pts.forEach(function (x) { var li = document.createElement('li'); li.textContent = x; ul.appendChild(li); });
      bodyEl.appendChild(ul);
    } else if (pts.length === 1) {
      var ds = document.createElement('p'); ds.className = 'evdesc'; ds.textContent = pts[0];
      bodyEl.appendChild(ds);
    }

    card.appendChild(reg ? weekdayBadge(ev) : dateBadges(ev));
    card.appendChild(bodyEl);
    return card;
  }
  function eventCard(ev) { return buildEventCard(ev, false); }
  function regularCard(ev) { return buildEventCard(ev, true); }
  function renderEvents() {
    var list = upcomingEvents(), reg = regularEvents();
    var grid = $('evGrid'), rgrid = $('regGrid');
    grid.textContent = ''; rgrid.textContent = '';
    list.forEach(function (ev) { grid.appendChild(eventCard(ev)); });
    reg.forEach(function (ev) { rgrid.appendChild(regularCard(ev)); });

    $('evLoadErr').textContent = 'Could not load events' + (S.evErrCode ? ' (' + S.evErrCode + ')' : '') + '. Check your connection and try again.';
    $('evLoadErr').hidden = !S.evError;
    var ok = S.evLoaded && !S.evError;
    $('evEmpty').hidden = !(ok && list.length === 0);
    $('regEmpty').hidden = !(ok && reg.length === 0);
    $('evSub').textContent = ok && list.length
      ? list.length + (list.length === 1 ? ' event' : ' events') + ' coming up.' : '';

    var b = $('evBadge');
    b.textContent = list.length > 99 ? '99+' : String(list.length);
    b.hidden = list.length === 0;
  }

  /* ---------- navigation ---------- */
  function go(key) {
    flushNow();
    S.dayKey = key;
    $('headSync').textContent = '';
    var cached = lsGet(key);
    S.calls = normalize(cached && cached.calls);
    S.shift = cached && validShift(cached.shift) ? cached.shift : null;
    hideToast();
    renderDayNav();
    render();
    watch(key);
  }

  /* ---------- actions ---------- */
  function uid() { return Math.random().toString(36).slice(2, 9) + Date.now().toString(36); }
  function addCall(type) {
    S.calls.push({ id: uid(), t: new Date().toISOString(), type: type });
    touch();
  }
  function findIdx(id) { for (var i = 0; i < S.calls.length; i++) if (S.calls[i].id === id) return i; return -1; }
  function removeCall(id) {
    var i = findIdx(id); if (i < 0) return;
    var removed = S.calls.splice(i, 1)[0];
    touch();
    S.lastRemoved = { call: removed, idx: i };
    toast((LABEL[removed.type] || 'Call') + ' removed', function () {
      var r = S.lastRemoved; if (!r) return;
      S.calls.splice(Math.min(r.idx, S.calls.length), 0, r.call);
      touch();
    });
  }
  function removeLast(type) {
    for (var i = S.calls.length - 1; i >= 0; i--) {
      if (S.calls[i].type === type) { removeCall(S.calls[i].id); return; }
    }
  }
  function refresh() {
    var b = $('btnRefresh');
    if (!S.col) { toast('Not connected to your account.'); return; }
    if (b.disabled) return;
    b.disabled = true; b.classList.add('spin');
    flushNow();
    loadCardsRemote();
    var key = S.dayKey, col = S.col;
    S.chain.then(function () { return col.doc(key).get({ source: 'server' }); })
      .then(function (snap) {
        if (S.dayKey !== key) return;
        if (snap.exists) {
          var sd = snap.data() || {}, inc = normalize(sd.calls);
          S.calls = inc;
          S.shift = validShift(sd.shift) ? sd.shift : null;
          lsSet(key, { date: key, calls: inc, shift: S.shift });
        }
        render();
        $('headSync').textContent = 'Updated ' + fmtClock(new Date().toISOString());
        toast('Refreshed');
      })
      .catch(function () { toast('Could not refresh. Check your connection.'); })
      .then(function () { b.disabled = false; b.classList.remove('spin'); });
  }
  function copyReport() {
    var text = reportText();
    var fallback = function () {
      var r = document.createRange(); r.selectNodeContents($('report'));
      var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      toast('Report selected. Copy it with Ctrl+C or long-press.');
    };
    try {
      navigator.clipboard.writeText(text).then(function () { toast('Report copied'); }, fallback);
    } catch (e) { fallback(); }
  }

  function copyLogin() {
    var text = loginText();
    var fallback = function () {
      var r = document.createRange(); r.selectNodeContents($('loginReport'));
      var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      toast('Message selected. Copy it with Ctrl+C or long-press.');
    };
    try {
      navigator.clipboard.writeText(text).then(function () { toast('Login message copied'); }, fallback);
    } catch (e) { fallback(); }
  }

  /* ---------- profile (edited in Settings) ---------- */
  function fillProfileForm() {
    $('fName').value = S.profile.name; $('fExt').value = S.profile.ext;
    $('formErr').hidden = true;
  }
  function saveProfile() {
    var name = $('fName').value.trim(), ext = $('fExt').value.trim();
    var err = $('formErr');
    if (!name || !ext) { err.textContent = 'Fill in your name and extension.'; err.hidden = false; return; }
    err.hidden = true;
    S.profile = Object.assign({}, S.profile, { name: name, ext: ext });
    lsSet('profile', S.profile);
    if (S.col) { S.col.doc('profile').set(S.profile).catch(function () { toast('Details saved on this device only'); }); }
    renderHeader(); render(); syncUserDoc();
    toast('Details saved');
  }

  /* ---------- clock + shift progress ---------- */
  function tick() {
    var n = new Date();
    var h = n.getHours(), ap = h >= 12 ? 'PM' : 'AM', h12 = h % 12; if (h12 === 0) h12 = 12;
    $('clkTime').textContent = p2(h12) + ':' + p2(n.getMinutes()) + ':' + p2(n.getSeconds());
    $('clkAmpm').textContent = ap;
    $('clkDate').textContent = WEEKDAYS[n.getDay()] + ', ' + ordinal(n.getDate()) + ' of ' + MONTHS[n.getMonth()] + ' ' + n.getFullYear();

    var ts = todayShift();
    var s = mins(ts.start), e = mins(ts.end);
    var m = n.getHours() * 60 + n.getMinutes() + n.getSeconds() / 60;
    if (e <= s) { e += 1440; if (m < s) m += 1440; }
    var pct = Math.max(0, Math.min(100, (m - s) / (e - s) * 100));
    $('shiftFill').style.width = pct + '%';
    var txt = $('shiftText'), st = $('shiftState');
    txt.textContent = fmt12(ts.start) + ' – ' + fmt12(ts.end);
    st.classList.remove('over');
    if (m < s) { st.textContent = 'Shift starts in ' + dur(s - m); }
    else if (m >= e) { st.textContent = 'Shift ended. Copy your report.'; st.classList.add('over'); }
    else { st.textContent = dur(e - m) + ' left in your shift'; }

    var tk = keyOf(n);
    if (tk !== S.today) {
      var wasToday = S.dayKey === S.today;
      S.today = tk;
      if (S.uid) { if (wasToday) go(tk); else renderDayNav(); renderEvents(); }
    }
  }

  /* ---------- auth ---------- */
  var AUTH_ERRORS = {
    'auth/invalid-email': 'That email address is not valid.',
    'auth/invalid-credential': 'Email or password is incorrect.',
    'auth/wrong-password': 'Email or password is incorrect.',
    'auth/user-not-found': 'No account found with that email.',
    'auth/email-already-in-use': 'An account with this email already exists. Try logging in.',
    'auth/weak-password': 'Password must be at least 6 characters.',
    'auth/too-many-requests': 'Too many attempts. Wait a bit and try again.',
    'auth/network-request-failed': 'Network problem. Check your connection.',
    'auth/operation-not-allowed': 'Email/password sign-in is not turned on in Firebase yet.'
  };
  function authMsg(id, text, ok) {
    var el = $(id);
    el.textContent = text || '';
    el.hidden = !text;
    el.className = 'authmsg ' + (ok ? 'ok' : 'err');
  }
  function errText(e) { return AUTH_ERRORS[e && e.code] || ('Something went wrong' + (e && e.code ? ' (' + e.code + ')' : '') + '.'); }

  function showView(which) {
    $('loadView').hidden = which !== 'load';
    $('authView').hidden = which !== 'auth';
    $('appView').hidden = which !== 'app';
  }
  function setTab(login) {
    $('tabLogin').setAttribute('aria-selected', login ? 'true' : 'false');
    $('tabRegister').setAttribute('aria-selected', login ? 'false' : 'true');
    $('loginForm').hidden = !login;
    $('regForm').hidden = login;
    authMsg('loginMsg', ''); authMsg('regMsg', '');
  }
  function busy(btnId, on, label) {
    var b = $(btnId); b.disabled = on; b.textContent = on ? 'Please wait…' : label;
  }

  function doLogin(ev) {
    ev.preventDefault();
    if (!S.auth) { authMsg('loginMsg', notReady()); return; }
    var email = $('lEmail').value.trim(), pass = $('lPass').value;
    if (!email || !pass) { authMsg('loginMsg', 'Enter your email and password.'); return; }
    authMsg('loginMsg', ''); busy('btnLogin', true, 'Log in');
    S.auth.signInWithEmailAndPassword(email, pass)
      .catch(function (e) { authMsg('loginMsg', errText(e)); })
      .then(function () { busy('btnLogin', false, 'Log in'); });
  }
  function doRegister(ev) {
    ev.preventDefault();
    if (!S.auth) { authMsg('regMsg', notReady()); return; }
    var name = $('rName').value.trim(), ext = $('rExt').value.trim(), email = $('rEmail').value.trim();
    var p1 = $('rPass').value, p2v = $('rPass2').value;
    if (!name || !ext || !email || !p1) { authMsg('regMsg', 'Fill in all the fields.'); return; }
    if (p1.length < 6) { authMsg('regMsg', 'Password must be at least 6 characters.'); return; }
    if (p1 !== p2v) { authMsg('regMsg', 'Passwords do not match.'); return; }
    authMsg('regMsg', ''); busy('btnRegister', true, 'Create account');
    S.pendingProfile = Object.assign({}, DEFAULT_PROFILE, { name: name, ext: ext });
    S.auth.createUserWithEmailAndPassword(email, p1)
      .then(function (cred) { return cred.user.updateProfile({ displayName: name }).catch(function () {}); })
      .catch(function (e) { S.pendingProfile = null; authMsg('regMsg', errText(e)); })
      .then(function () { busy('btnRegister', false, 'Create account'); });
  }
  function doForgot() {
    if (!S.auth) { authMsg('loginMsg', notReady()); return; }
    var email = $('lEmail').value.trim();
    if (!email) { authMsg('loginMsg', 'Type your email above first, then tap Forgot password.'); return; }
    S.auth.sendPasswordResetEmail(email)
      .then(function () { authMsg('loginMsg', 'Password reset email sent. Check your inbox.', true); })
      .catch(function (e) { authMsg('loginMsg', errText(e)); });
  }
  function doLogout() {
    flushNow();
    S.chain.then(function () { return S.auth.signOut(); });
  }

  function onUser(user) {
    if (S.unsub) { S.unsub(); S.unsub = null; }
    stopEvents();
    if (!user) {
      S.uid = ''; S.email = ''; S.col = null; S.calls = [];
      S.hist = []; S.histSel = '';
      S.profile = Object.assign({}, DEFAULT_PROFILE);
      S.cards = { names: {}, custom: [] }; applyCards(); buildButtons(); showPage('dash');
      renderEvents();
      $('loginForm').reset(); $('regForm').reset();
      setTab(true);
      showView('auth');
      return;
    }
    S.uid = user.uid; S.email = user.email || '';
    /* Role check: users/{uid}.role === 'admin' goes to the admin panel, everyone else to the dashboard. */
    showView('load');
    S.db.collection('users').doc(user.uid).get().then(function (snap) {
      if (S.uid !== user.uid) return;
      if (snap.exists && (snap.data() || {}).role === 'admin') { window.location.replace('admin.html'); return; }
      startApp(user);
    }).catch(function () { if (S.uid === user.uid) startApp(user); });
  }

  function startApp(user) {
    S.col = S.db.collection('users').doc(user.uid).collection('shifts');

    var cached = lsGet('profile'), isNew = false;
    if (S.pendingProfile) {
      S.profile = S.pendingProfile; S.pendingProfile = null; isNew = true;
    } else if (cached && cached.name) {
      S.profile = Object.assign({}, DEFAULT_PROFILE, cached);
    } else {
      S.profile = Object.assign({}, DEFAULT_PROFILE, { name: user.displayName || '' });
    }
    lsSet('profile', S.profile);
    S.cards = cleanCards(lsGet('cards')); applyCards(); buildButtons();

    showView('app');
    renderHeader();
    S.today = keyOf(new Date());
    go(S.today);
    tick();
    setStatus();
    watchEvents();

    var col = S.col, myUid = user.uid;
    syncUserDoc();
    loadCardsRemote();
    if (isNew) {
      col.doc('profile').set(S.profile).catch(function () {});
    } else {
      col.doc('profile').get().then(function (snap) {
        if (S.uid !== myUid) return;
        if (snap.exists) {
          S.profile = Object.assign({}, DEFAULT_PROFILE, snap.data());
          lsSet('profile', S.profile);
          renderHeader(); render(); tick(); syncUserDoc();
        } else {
          col.doc('profile').set(S.profile).catch(function () {});
        }
      }).catch(function () {});
    }
  }

  /* Keeps users/{uid} (name, ext, email) up to date so admins can list agents. Never touches 'role'. */
  function syncUserDoc() {
    if (!S.uid || !S.db) return;
    S.db.collection('users').doc(S.uid).set({ name: S.profile.name, ext: S.profile.ext, email: S.email }, { merge: true }).catch(function () {});
  }

  /* ---------- cards (Settings) ---------- */
  function cleanCards(d) {
    var out = { names: {}, custom: [] }, defIds = {};
    DEF_SF.concat(DEF_NOT, DEF_DISC).forEach(function (x) { defIds[x.id] = true; });
    if (!d || typeof d !== 'object') return out;
    if (d.names && typeof d.names === 'object') {
      Object.keys(d.names).forEach(function (k) {
        var v = d.names[k];
        if (defIds[k] && typeof v === 'string' && v.trim()) out.names[k] = v.trim().slice(0, 40);
      });
    }
    if (Array.isArray(d.custom)) {
      d.custom.forEach(function (x) {
        if (x && typeof x.id === 'string' && /^c_[a-z0-9]+$/.test(x.id) && typeof x.name === 'string' && x.name.trim() &&
            (x.group === 'sf' || x.group === 'notsf' || x.group === 'disc')) {
          out.custom.push({ id: x.id, name: x.name.trim().slice(0, 40), group: x.group });
        }
      });
    }
    return out;
  }
  function applyCards() {
    var cfg = S.cards;
    function mk(def) {
      var nm = cfg.names[def.id];
      return { id: def.id, btn: nm || def.btn, rep: nm ? nm.toUpperCase() : def.rep, custom: false, hidden: !!def.hidden };
    }
    SF_CATS = DEF_SF.map(mk); NOT_SF = DEF_NOT.map(mk); DISC = DEF_DISC.map(mk);
    cfg.custom.forEach(function (x) {
      var item = { id: x.id, btn: x.name, rep: x.name.toUpperCase(), custom: true };
      (x.group === 'sf' ? SF_CATS : x.group === 'disc' ? DISC : NOT_SF).push(item);
    });
    LABEL = {}; KNOWN = {}; GROUP = {};
    [['sf', SF_CATS], ['notsf', NOT_SF], ['disc', DISC]].forEach(function (g) {
      g[1].forEach(function (x) { LABEL[x.id] = x.btn; KNOWN[x.id] = true; GROUP[x.id] = g[0]; });
    });
  }
  function saveCards(skipSettings) {
    lsSet('cards', S.cards);
    applyCards(); buildButtons(); render();
    if (!skipSettings) renderSettings();
    if (S.col) { S.col.doc('cards').set(S.cards).catch(function () { toast('Card changes saved on this device only'); }); }
  }
  function loadCardsRemote() {
    var col = S.col, my = S.uid;
    if (!col) return;
    col.doc('cards').get().then(function (snap) {
      if (S.uid !== my || !snap.exists) return;
      S.cards = cleanCards(snap.data());
      lsSet('cards', S.cards);
      applyCards(); buildButtons(); render(); renderSettings();
    }).catch(function () {});
  }
  function nameTaken(name, exceptId) {
    var low = name.toLowerCase();
    return SF_CATS.concat(NOT_SF, DISC).some(function (x) { return !x.hidden && x.id !== exceptId && x.btn.toLowerCase() === low; });
  }
  function cardErr(msg) { var e = $('cardErr'); e.textContent = msg || ''; e.hidden = !msg; }
  function defOf(id) {
    var all = DEF_SF.concat(DEF_NOT, DEF_DISC);
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }
  function renderSettings() {
    var box = $('cardLists');
    box.textContent = '';
    [['Calls entered in SF', SF_CATS], ['Calls not entered in SF', NOT_SF.filter(function (x) { return !x.hidden; })], ['Disconnected calls (counted in total)', DISC]].forEach(function (g) {
      var wrap = document.createElement('div'); wrap.className = 'setgroup';
      var h = document.createElement('h3'); h.textContent = g[0]; wrap.appendChild(h);
      g[1].forEach(function (x) {
        var row = document.createElement('div'); row.className = 'cardrow';
        var inp = document.createElement('input');
        inp.type = 'text'; inp.maxLength = 40; inp.value = x.btn; inp.autocomplete = 'off';
        inp.dataset.card = x.id; inp.setAttribute('aria-label', 'Name of card ' + x.btn);
        row.appendChild(inp);
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'ghost'; b.dataset.cardAct = x.custom ? 'delete' : 'reset'; b.dataset.id = x.id;
        if (x.custom) { b.textContent = 'Delete'; }
        else { b.textContent = 'Reset'; b.hidden = !S.cards.names[x.id]; }
        row.appendChild(b);
        wrap.appendChild(row);
      });
      box.appendChild(wrap);
    });
  }
  function renameCard(inp) {
    var id = inp.dataset.card, val = inp.value.trim().replace(/\s+/g, ' ');
    var cur = LABEL[id] || '';
    cardErr('');
    if (!val) { inp.value = cur; return; }
    if (val === cur) { inp.value = cur; return; }
    if (nameTaken(val, id)) { inp.value = cur; cardErr('A card named "' + val + '" already exists.'); return; }
    var custom = null;
    S.cards.custom.forEach(function (x) { if (x.id === id) custom = x; });
    if (custom) { custom.name = val; }
    else {
      var def = defOf(id);
      if (def && val === def.btn) delete S.cards.names[id]; else S.cards.names[id] = val;
    }
    inp.value = val;
    saveCards(true);
    var rb = inp.parentNode.querySelector('button[data-card-act="reset"]');
    if (rb) rb.hidden = !S.cards.names[id];
    toast('Card renamed');
  }
  function resetCard(id) {
    if (!S.cards.names[id]) return;
    var def = defOf(id);
    if (def && nameTaken(def.btn, id)) { cardErr('The original name "' + def.btn + '" is used by another card. Rename that one first.'); return; }
    delete S.cards.names[id];
    cardErr('');
    saveCards();
    toast('Name reset');
  }
  function deleteCard(id) {
    var name = LABEL[id] || 'this card';
    if (!window.confirm('Delete "' + name + '"? Calls already logged under it will no longer be counted.')) return;
    S.cards.custom = S.cards.custom.filter(function (x) { return x.id !== id; });
    cardErr('');
    saveCards();
    toast('Card deleted');
  }
  function addCard() {
    var inp = $('newCardName'), name = inp.value.trim().replace(/\s+/g, ' '), group = $('newCardGroup').value;
    if (!name) { cardErr('Type a name for the new card.'); inp.focus(); return; }
    if (nameTaken(name)) { cardErr('A card named "' + name + '" already exists.'); return; }
    S.cards.custom.push({ id: 'c_' + uid(), name: name, group: group });
    inp.value = ''; cardErr('');
    saveCards();
    toast('Card added');
  }

  /* ---------- past reports ---------- */
  function histShift(h) { return h.shift || { start: S.profile.start, end: S.profile.end }; }
  function loadHistory() {
    var msg = $('histMsg');
    if (!S.col) { msg.textContent = 'Past reports need a connection to your account.'; return; }
    flushNow();
    var col = S.col, my = S.uid;
    msg.textContent = 'Loading…';
    S.chain.then(function () { return col.where('date', '>=', '2000-01-01').orderBy('date', 'desc').limit(120).get(); })
      .then(function (snap) {
        if (S.uid !== my) return;
        S.hist = snap.docs.map(function (d) {
          var x = d.data() || {};
          return { key: d.id, calls: normalize(x.calls), shift: validShift(x.shift) ? x.shift : null };
        }).filter(function (h) { return /^\d{4}-\d\d-\d\d$/.test(h.key); });
        msg.textContent = S.hist.length ? '' : 'No saved reports yet.';
        renderHistory();
      })
      .catch(function () { msg.textContent = 'Could not load reports. Check your connection.'; });
  }
  function renderHistory() {
    var list = $('histList');
    list.textContent = '';
    S.hist.forEach(function (h) {
      var li = document.createElement('li');
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'histrow'; b.dataset.key = h.key;
      b.setAttribute('aria-current', h.key === S.histSel ? 'true' : 'false');
      var d = document.createElement('span'); d.className = 'histdate'; d.textContent = ordDate(h.key);
      var t = document.createElement('span'); t.className = 'histtotal'; t.textContent = p2(tally(h.calls).total);
      var s = document.createElement('span'); s.className = 'histshift';
      var sh = histShift(h);
      s.textContent = fmt12(sh.start) + ' – ' + fmt12(sh.end) + (h.shift ? '' : ' (not saved)');
      b.appendChild(d); b.appendChild(t); b.appendChild(s);
      li.appendChild(b); list.appendChild(li);
    });
    var sel = null;
    S.hist.forEach(function (h) { if (h.key === S.histSel) sel = h; });
    $('btnHistCopy').disabled = $('btnHistOpen').disabled = !sel;
    $('histNote').hidden = !(sel && !sel.shift);
    $('histNote').textContent = 'Shift time was not saved for this day, so the default shift is shown. Set it in Settings under "Shift for a day".';
    $('histReport').textContent = sel ? reportText(sel.key, sel.calls, histShift(sel)) : 'Select a day to see its report.';
  }
  function histCopy() {
    var txt = $('histReport').textContent;
    try { navigator.clipboard.writeText(txt).then(function () { toast('Report copied'); }, function () { toast('Could not copy'); }); }
    catch (e) { toast('Could not copy'); }
  }

  /* ---------- pages ---------- */
  function showPage(which) {
    $('dashPage').hidden = which !== 'dash';
    $('eventsPage').hidden = which !== 'events';
    $('reportsPage').hidden = which !== 'reports';
    $('settingsPage').hidden = which !== 'settings';
    $('navDash').setAttribute('aria-current', which === 'dash' ? 'page' : 'false');
    $('navEvents').setAttribute('aria-current', which === 'events' ? 'page' : 'false');
    $('navReports').setAttribute('aria-current', which === 'reports' ? 'page' : 'false');
    $('navSettings').setAttribute('aria-current', which === 'settings' ? 'page' : 'false');
    if (which === 'settings') { cardErr(''); renderSettings(); fillProfileForm(); fillShiftForm(); }
    if (which === 'events') { if (S.evError) watchEvents(); else renderEvents(); }
    if (which === 'reports') loadHistory();
    window.scrollTo(0, 0);
  }

  /* ---------- light / dark theme ---------- */
  var SUN = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  function currentTheme() {
    var t = document.documentElement.getAttribute('data-theme');
    if (t === 'light' || t === 'dark') return t;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function paintThemeBtn() {
    var dark = currentTheme() === 'dark', b = $('btnTheme');
    b.innerHTML = dark ? SUN : MOON;
    var label = dark ? 'Switch to light mode' : 'Switch to dark mode';
    b.setAttribute('aria-label', label); b.title = label;
  }
  function toggleTheme() {
    var next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('shiftdesk:theme', next); } catch (e) { /* ignore */ }
    paintThemeBtn();
  }

  /* ---------- wire up ---------- */
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function buildButtons() {
    function html(list, plain) {
      return list.map(function (c) {
        return '<div class="tile' + (plain ? ' plain' : '') + '"><span class="taplabel">' + esc(c.btn) + '</span><div class="stepper">' +
          '<button type="button" class="step" data-type="' + c.id + '" data-dir="down" data-minus="' + c.id + '" aria-label="Remove one ' + esc(c.btn) + '">−</button>' +
          '<span class="tapcount" data-count="' + c.id + '">00</span>' +
          '<button type="button" class="step plus" data-type="' + c.id + '" data-dir="up" aria-label="Add one ' + esc(c.btn) + '">+</button></div></div>';
      }).join('');
    }
    $('sfGrid').innerHTML = html(SF_CATS, false);
    /* Disconnected cards sit in the same group; they are counted in the total */
    $('notSfGrid').innerHTML = html(NOT_SF.filter(function (x) { return !x.hidden; }).concat(DISC), true);
  }

  function bind() {
    document.addEventListener('click', function (ev) {
      var step = ev.target.closest('.step[data-type]');
      if (step) {
        if (step.dataset.dir === 'up') addCall(step.dataset.type); else removeLast(step.dataset.type);
        return;
      }
      var act = ev.target.closest('[data-act="rm"]');
      if (act) removeCall(act.dataset.id);
    });
    $('navDash').onclick = function () { showPage('dash'); };
    $('navEvents').onclick = function () { showPage('events'); };
    $('navSettings').onclick = function () { showPage('settings'); };
    $('navReports').onclick = function () { showPage('reports'); };
    $('histList').addEventListener('click', function (ev) {
      var b = ev.target.closest('.histrow'); if (!b) return;
      S.histSel = b.dataset.key; renderHistory();
    });
    $('btnHistCopy').onclick = histCopy;
    $('btnHistOpen').onclick = function () { if (S.histSel) { go(S.histSel); showPage('dash'); } };
    $('btnSaveDayShift').onclick = saveDayShift;
    $('dsDate').onchange = function () { if (this.value) showShiftFor(this.value); };
    $('btnAddCard').onclick = addCard;
    $('newCardName').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') addCard(); });
    $('cardLists').addEventListener('change', function (ev) {
      var inp = ev.target.closest('input[data-card]');
      if (inp) renameCard(inp);
    });
    $('cardLists').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-card-act]');
      if (!b) return;
      if (b.dataset.cardAct === 'reset') resetCard(b.dataset.id); else deleteCard(b.dataset.id);
    });
    $('btnTheme').onclick = toggleTheme;
    paintThemeBtn();
    $('btnCopy').onclick = copyReport;
    $('btnLoginCopy').onclick = copyLogin;
    /* Refresh button: saves any pending change, then reloads the whole page */
    $('btnRefresh').onclick = function () {
      var b = this;
      if (b.disabled) return;
      b.disabled = true; b.classList.add('spin');
      flushNow();
      var reload = function () { window.location.reload(); };
      S.chain.then(reload, reload);
    };
    $('btnPrev').onclick = function () { go(shiftKey(S.dayKey, -1)); };
    $('btnNext').onclick = function () { if (S.dayKey < S.today) go(shiftKey(S.dayKey, 1)); };
    $('btnToday').onclick = function () { go(S.today); };
    $('btnSaveProfile').onclick = saveProfile;
    $('btnLogout').onclick = doLogout;
    $('tabLogin').onclick = function () { setTab(true); };
    $('tabRegister').onclick = function () { setTab(false); };
    $('loginForm').addEventListener('submit', doLogin);
    $('regForm').addEventListener('submit', doRegister);
    $('btnForgot').onclick = doForgot;
    window.addEventListener('pagehide', flushNow);
  }

  /* Accepts either window.FIREBASE_CONFIG or a plain "const firebaseConfig = {...}" pasted from the Firebase console. */
  function getConfig() {
    if (window.FIREBASE_CONFIG) return window.FIREBASE_CONFIG;
    try { if (typeof firebaseConfig !== 'undefined') return firebaseConfig; } catch (e) { /* ignore */ }
    return null;
  }
  function firebaseConfigured() {
    var c = getConfig();
    return !!(window.firebase && c && c.apiKey && c.apiKey.indexOf('YOUR_') !== 0);
  }
  function notReady() {
    return !window.firebase ? 'Firebase could not load. Check your internet connection and reload.' : 'Firebase config is missing. Check firebase-config.js.';
  }

  function init() {
    S.today = S.dayKey = keyOf(new Date());
    applyCards(); buildButtons(); bind();
    setInterval(tick, 1000);
    if (!firebaseConfigured()) {
      $('authSetup').textContent = notReady();
      $('authSetup').hidden = false;
      showView('auth');
      return;
    }
    firebase.initializeApp(getConfig());
    S.auth = firebase.auth();
    S.db = firebase.firestore();
    S.auth.onAuthStateChanged(onUser);
  }
  init();
})();