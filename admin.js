/* Shift Desk admin panel. Only users/{uid}.role === 'admin' can stay here; everyone else is sent back to index.html. */
(function () {
  'use strict';
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var GROUP = { prayer: 'sf', service: 'sf', inquiry: 'sf', complaint: 'sf', testimony: 'sf', other: 'sf', notsf: 'notsf', successful: 'notsf', disconnected: 'disc' };
  var S = { auth: null, db: null, uid: '', events: [], editId: '', evUnsub: null, evUnsub2: null, evDated: [], evReg: [], users: [], usUnsub: null, selUser: '', toastTimer: null, loaded: false };

  function $(id) { return document.getElementById(id); }
  function p2(n) { return String(n).padStart(2, '0'); }
  function keyOf(d) { return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
  function parseKey(k) { var a = k.split('-'); return new Date(+a[0], +a[1] - 1, +a[2]); }
  function ordinal(n) {
    var r = n % 100; if (r >= 11 && r <= 13) return n + 'th';
    var m = n % 10; return n + (m === 1 ? 'st' : m === 2 ? 'nd' : m === 3 ? 'rd' : 'th');
  }
  function ordDate(k) { var d = parseKey(k); return ordinal(d.getDate()) + ' of ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear(); }
  function evRange(ev) {
    var a = ev.date, b = ev.endDate;
    if (!b || b === a) return ordDate(a);
    var da = parseKey(a), db = parseKey(b);
    if (da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth())
      return ordinal(da.getDate()) + ' – ' + ordinal(db.getDate()) + ' of ' + MONTHS[da.getMonth()] + ' ' + da.getFullYear();
    return ordDate(a) + ' – ' + ordDate(b);
  }
  function fmt12(t) { var a = t.split(':'), h = +a[0]; return p2(h % 12 || 12) + ':' + a[1] + ' ' + (h >= 12 ? 'PM' : 'AM'); }
  function toast(msg) {
    $('toastMsg').textContent = msg; $('toast').hidden = false;
    clearTimeout(S.toastTimer); S.toastTimer = setTimeout(function () { $('toast').hidden = true; }, 2500);
  }
  function errMsg(e) { return e && e.code ? ' (' + e.code + ')' : ''; }
  function goHome() { window.location.replace('index.html'); }

  /* ---------- clock (same look as the agent dashboard) ---------- */
  function tick() {
    var n = new Date(), h = n.getHours(), h12 = h % 12 || 12;
    $('clkTime').textContent = p2(h12) + ':' + p2(n.getMinutes()) + ':' + p2(n.getSeconds());
    $('clkAmpm').textContent = h >= 12 ? 'PM' : 'AM';
    $('clkDate').textContent = WEEKDAYS[n.getDay()] + ', ' + ordinal(n.getDate()) + ' of ' + MONTHS[n.getMonth()] + ' ' + n.getFullYear();
  }

  /* ---------- events ---------- */
  /* Dated events and regular (weekly) events are loaded by two listeners, because regular events have no real date. */
  var REG_DATE = '2000-01-01';   /* placeholder date stored on regular events so they stay valid documents */
  function mergeEvents() { S.events = S.evReg.concat(S.evDated); S.loaded = true; $('evLoadErr').hidden = true; renderEvents(); }
  function evLoadFail(e) { $('evLoadErr').textContent = 'Could not load events' + errMsg(e) + '. Check Firestore rules.'; $('evLoadErr').hidden = false; }
  function watchEvents() {
    if (S.evUnsub) S.evUnsub();
    if (S.evUnsub2) S.evUnsub2();
    S.evUnsub = S.db.collection('events').orderBy('date', 'desc').limit(150).onSnapshot(function (snap) {
      S.evDated = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); })
        .filter(function (x) { return x.type !== 'regular'; });
      mergeEvents();
    }, evLoadFail);
    S.evUnsub2 = S.db.collection('events').where('type', '==', 'regular').onSnapshot(function (snap) {
      S.evReg = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
      mergeEvents();
    }, evLoadFail);
  }
  function weekdayOf(ev) {
    if (typeof ev.weekday === 'number' && ev.weekday >= 0 && ev.weekday <= 6) return ev.weekday;
    return typeof ev.date === 'string' && ev.date ? parseKey(ev.date).getDay() : 6;
  }
  function weekdayBadge(ev) {
    var box = document.createElement('div'); box.className = 'evdate';
    var p = document.createElement('div'); p.className = 'evpart';
    [['evmonth', 'Every'], ['evday', WEEKDAYS[weekdayOf(ev)].slice(0, 3)], ['evweek', 'Weekly']].forEach(function (x) {
      var e = document.createElement('div'); e.className = x[0]; e.textContent = x[1]; p.appendChild(e);
    });
    box.appendChild(p); return box;
  }
  /* Regular events pick a weekday; dated events pick start/end dates. */
  function syncTypeFields() {
    var reg = $('eType').value === 'regular';
    $('fDay').hidden = !reg; $('fDate').hidden = reg; $('fEnd').hidden = reg;
  }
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
  function renderEvents() {
    var grid = $('evGrid'), today = keyOf(new Date());
    grid.textContent = '';
    S.events.forEach(function (ev) {
      var reg = ev.type === 'regular';
      if (!reg && typeof ev.date !== 'string') return;
      var card = document.createElement('article'); card.className = 'evcard';
      var last = reg ? '' : (ev.endDate || ev.date), past = !reg && last < today, ongoing = !reg && ev.date <= today && last >= today; if (past) card.classList.add('past');
      var badge = reg ? weekdayBadge(ev) : dateBadges(ev);
      var b = document.createElement('div'); b.className = 'evbody';
      var chip = document.createElement('span'); chip.className = 'evchip'; chip.textContent = reg ? 'Weekly' : (past ? 'Past' : (ongoing ? 'Ongoing' : 'Upcoming')); b.appendChild(chip);
      var kind = document.createElement('span'); kind.className = 'evchip'; kind.textContent = ev.type === 'regular' ? 'Regular Event' : 'Upcoming Event'; b.appendChild(kind);
      var t = document.createElement('h2'); t.className = 'evtitle'; t.textContent = ev.title || 'Event'; b.appendChild(t);

      var info = document.createElement('div'); info.className = 'evinfo';
      info.appendChild(infoRow('📅', 'Date', reg ? 'Every ' + WEEKDAYS[weekdayOf(ev)] : evRange(ev)));
      if (ev.time) info.appendChild(infoRow('🕒', 'Time', fmt12(ev.time) + (ev.tz ? ' ' + ev.tz : '')));
      if (ev.location) info.appendChild(infoRow('📍', 'Location', ev.location));
      if (ev.conductedBy) info.appendChild(infoRow('🎤', 'Conducted by', ev.conductedBy));
      b.appendChild(info);

      var pts = pointsOf(ev.description);
      if (pts.length > 1) {
        var ul = document.createElement('ul'); ul.className = 'evpoints';
        pts.forEach(function (x) { var li = document.createElement('li'); li.textContent = x; ul.appendChild(li); });
        b.appendChild(ul);
      } else if (pts.length === 1) {
        var p = document.createElement('p'); p.className = 'evdesc'; p.textContent = pts[0]; b.appendChild(p);
      }

      var act = document.createElement('div'); act.className = 'evactions';
      var ed = document.createElement('button'); ed.type = 'button'; ed.className = 'ghost'; ed.textContent = 'Edit'; ed.dataset.edit = ev.id;
      var del = document.createElement('button'); del.type = 'button'; del.className = 'ghost'; del.textContent = 'Delete'; del.dataset.del = ev.id;
      act.appendChild(ed); act.appendChild(del); b.appendChild(act);
      card.appendChild(badge); card.appendChild(b); grid.appendChild(card);
    });
    $('evEmpty').hidden = !(S.loaded && S.events.length === 0);
    $('evCount').textContent = S.events.length ? S.events.length + (S.events.length === 1 ? ' event' : ' events') : '';
  }
  function evErr(msg) { var e = $('evErr'); e.textContent = msg || ''; e.hidden = !msg; }
  function resetEventForm() {
    S.editId = ''; ['eTitle', 'eDate', 'eEnd', 'eTime', 'eTz', 'eLoc', 'eDesc', 'eBy'].forEach(function (id) { $(id).value = ''; });
    $('eType').value = 'upcoming'; $('eDay').value = '6'; syncTypeFields();
    $('evFormTitle').textContent = 'Add an event'; $('btnSaveEvent').textContent = 'Add event'; $('btnCancelEdit').hidden = true; evErr('');
  }
  function saveEvent() {
    var reg = $('eType').value === 'regular', end = $('eEnd').value;
    var data = {
      title: $('eTitle').value.trim(), type: $('eType').value,
      time: $('eTime').value, tz: $('eTime').value ? $('eTz').value.trim() : '',
      conductedBy: $('eBy').value.trim(),
      location: $('eLoc').value.trim(), description: $('eDesc').value.trim()
    };
    if (!data.title) { evErr('Type a title.'); return; }
    if (reg) {
      data.weekday = +$('eDay').value; data.date = REG_DATE; data.endDate = '';
    } else {
      data.date = $('eDate').value; data.endDate = end && end !== data.date ? end : '';
      if (S.editId) data.weekday = firebase.firestore.FieldValue.delete();
      if (!data.date) { evErr('Pick a start date.'); return; }
      if (data.endDate && data.endDate < data.date) { evErr('The end date cannot be before the start date.'); return; }
      if (data.endDate && (parseKey(data.endDate) - parseKey(data.date)) / 86400000 > 60) { evErr('An event can last up to 60 days.'); return; }
    }
    evErr(''); var btn = $('btnSaveEvent'); btn.disabled = true;
    var now = new Date().toISOString(), col = S.db.collection('events');
    var op = S.editId ? col.doc(S.editId).update(Object.assign(data, { updatedAt: now }))
                      : col.add(Object.assign(data, { createdAt: now, createdBy: S.uid }));
    op.then(function () { toast(S.editId ? 'Event updated' : 'Event added'); resetEventForm(); })
      .catch(function (e) { evErr('Could not save' + errMsg(e) + '. Check your connection and Firestore rules.'); })
      .then(function () { btn.disabled = false; });
  }
  function editEvent(id) {
    var ev = S.events.filter(function (x) { return x.id === id; })[0]; if (!ev) return;
    var reg = ev.type === 'regular';
    S.editId = id; $('eTitle').value = ev.title || ''; $('eDate').value = reg ? '' : (ev.date || ''); $('eEnd').value = reg ? '' : (ev.endDate || ''); $('eTime').value = ev.time || '';
    $('eType').value = reg ? 'regular' : 'upcoming'; $('eDay').value = String(weekdayOf(ev)); syncTypeFields();
    $('eLoc').value = ev.location || ''; $('eDesc').value = ev.description || '';
    $('eBy').value = ev.conductedBy || ''; $('eTz').value = ev.tz || '';
    $('evFormTitle').textContent = 'Edit event'; $('btnSaveEvent').textContent = 'Save changes'; $('btnCancelEdit').hidden = false;
    window.scrollTo(0, 0);
  }
  function deleteEvent(id) {
    var ev = S.events.filter(function (x) { return x.id === id; })[0];
    if (!window.confirm('Delete "' + ((ev && ev.title) || 'this event') + '"?')) return;
    S.db.collection('events').doc(id).delete().then(function () { toast('Event deleted'); if (S.editId === id) resetEventForm(); })
      .catch(function (e) { toast('Could not delete' + errMsg(e) + '.'); });
  }

  /* ---------- users + their daily totals ---------- */
  function watchUsers() {
    if (S.usUnsub) S.usUnsub();
    $('usersMsg').textContent = 'Loading…';
    S.usUnsub = S.db.collection('users').onSnapshot(function (snap) {
      S.users = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); })
        .filter(function (u) { return u.role !== 'admin'; })
        .sort(function (a, b) { return String(a.name || a.email || '').localeCompare(String(b.name || b.email || '')); });
      $('usersMsg').textContent = S.users.length ? S.users.length + (S.users.length === 1 ? ' agent' : ' agents') : 'No agents yet. An agent shows up here after their next login.';
      renderUsers();
    }, function (e) { $('usersMsg').textContent = 'Could not load users' + errMsg(e) + '. Check Firestore rules.'; });
  }
  function renderUsers() {
    var list = $('userList'); list.textContent = '';
    S.users.forEach(function (u) {
      var li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.className = 'histrow'; b.dataset.uid = u.id; b.setAttribute('aria-current', u.id === S.selUser ? 'true' : 'false');
      var n = document.createElement('span'); n.className = 'histdate'; n.textContent = u.name || u.email || u.id;
      var m = document.createElement('span'); m.className = 'histshift'; m.textContent = (u.ext ? 'Ext ' + u.ext : '') + (u.ext && u.email ? ' · ' : '') + (u.email || '');
      b.appendChild(n); b.appendChild(m); li.appendChild(b); list.appendChild(li);
    });
  }
  function selectUser(uid) {
    S.selUser = uid; renderUsers();
    var u = S.users.filter(function (x) { return x.id === uid; })[0] || {};
    $('repTitle').textContent = 'Daily reports · ' + (u.name || u.email || '');
    $('repMsg').textContent = 'Loading…'; $('repTable').hidden = true;
    var col = S.db.collection('users').doc(uid).collection('shifts');
    Promise.all([col.doc('cards').get(), col.where('date', '>=', '2000-01-01').orderBy('date', 'desc').limit(60).get()]).then(function (r) {
      if (S.selUser !== uid) return;
      var groups = Object.assign({}, GROUP), cards = r[0].exists ? r[0].data() : {};
      (Array.isArray(cards.custom) ? cards.custom : []).forEach(function (c) { if (c && c.id && c.group) groups[c.id] = c.group; });
      var body = $('repBody'), sum = 0, days = 0; body.textContent = '';
      r[1].docs.forEach(function (d) {
        if (!/^\d{4}-\d\d-\d\d$/.test(d.id)) return;
        var c = { sf: 0, notsf: 0, disc: 0 };
        (d.data().calls || []).forEach(function (x) { var g = groups[x.type]; if (g) c[g]++; });
        var total = c.sf + c.notsf + c.disc; sum += total; days++;
        var tr = document.createElement('tr');
        [ordDate(d.id), p2(c.sf), p2(c.notsf), p2(c.disc), p2(total)].forEach(function (v, i) {
          var td = document.createElement('td'); if (i) td.className = 'num'; td.textContent = v; tr.appendChild(td);
        });
        body.appendChild(tr);
      });
      $('repTable').hidden = days === 0;
      $('repMsg').textContent = days ? days + (days === 1 ? ' day' : ' days') + ' · ' + sum + ' calls answered (last 60 days)' : 'No reports saved yet.';
    }).catch(function (e) { $('repMsg').textContent = 'Could not load reports' + errMsg(e) + '. Check Firestore rules.'; });
  }

  /* ---------- pages, theme, wiring ---------- */
  function showPage(which) {
    $('eventsPage').hidden = which !== 'events'; $('usersPage').hidden = which !== 'users';
    $('navEvents').setAttribute('aria-current', which === 'events' ? 'page' : 'false');
    $('navUsers').setAttribute('aria-current', which === 'users' ? 'page' : 'false');
    window.scrollTo(0, 0);
  }
  function toggleTheme() {
    var cur = document.documentElement.getAttribute('data-theme') || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    var next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('shiftdesk:theme', next); } catch (e) { /* ignore */ }
  }
  function bind() {
    $('btnTheme').onclick = toggleTheme;
    $('navEvents').onclick = function () { showPage('events'); };
    $('navUsers').onclick = function () { showPage('users'); };
    $('navLogout').onclick = function () { S.auth.signOut(); };
    $('eType').onchange = syncTypeFields;
    $('btnSaveEvent').onclick = saveEvent;
    $('btnCancelEdit').onclick = resetEventForm;
    $('evGrid').addEventListener('click', function (ev) {
      var e = ev.target.closest('[data-edit]'), d = ev.target.closest('[data-del]');
      if (e) editEvent(e.dataset.edit); else if (d) deleteEvent(d.dataset.del);
    });
    $('userList').addEventListener('click', function (ev) {
      var b = ev.target.closest('.histrow'); if (b) selectUser(b.dataset.uid);
    });
  }
  function init() {
    bind();
    tick(); setInterval(tick, 1000);
    var cfg = window.FIREBASE_CONFIG; try { if (!cfg && typeof firebaseConfig !== 'undefined') cfg = firebaseConfig; } catch (e) { /* ignore */ }
    if (!window.firebase || !cfg || !cfg.apiKey) { $('loadView').textContent = 'Firebase is not set up. Check firebase-config.js.'; return; }
    firebase.initializeApp(cfg);
    S.auth = firebase.auth(); S.db = firebase.firestore();
    S.auth.onAuthStateChanged(function (user) {
      if (!user) { goHome(); return; }
      S.uid = user.uid;
      S.db.collection('users').doc(user.uid).get().then(function (snap) {
        if (!(snap.exists && (snap.data() || {}).role === 'admin')) { goHome(); return; }
        $('loadView').hidden = true; $('adminView').hidden = false;
        watchEvents(); watchUsers();
      }).catch(goHome);
    });
  }
  init();
})();