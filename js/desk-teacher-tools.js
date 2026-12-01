// ── Teacher Tools launcher ──────────────────────────────────────────────────
// One window that consolidates the teacher tools (replaced the old flat menu).
// Each tile opens a tool. Roster Console + Dashboard are teacher-secret-gated at
// runtime (the secret lives only in that page's own sessionStorage — never baked
// in), so linking them from this role-gated menu adds no attack surface. The
// in-Desk Class Gradebook tile was dropped — it duplicated the Dashboard's class
// grid. Verify keeps BOTH paths: scan (openVerifyQR → teacher-verify) and paste
// (cr verify.html). Ordered enroll-first (the most common teacher task).
// One-click teacher backup straight from the Desk: pull the signed grade snapshot
// using the teacher's OWN session token (requireTeacher accepts a teacher-role
// Bearer — no x-teacher-secret typing), save grade-backup-<date>.json, and verify it.
// Full download/verify/restore UI lives on the Gradebook Dashboard. See
// GRADE_LEDGER_DURABILITY_SPEC.md.
async function _downloadGradeBackup() {
    if (!window.rosterClient || typeof window.rosterClient.token !== 'function') { alert('Sign in as a teacher first.'); return; }
    var token = window.rosterClient.token();
    var base = window.ROSTER_SERVICE_URL;
    if (!token || !base) { alert('No roster connection — sign in as a teacher first.'); return; }
    var snap;
    try {
        var res = await fetch(base + '/admin/snapshot', { headers: { Authorization: 'Bearer ' + token } });
        if (res.status !== 200) { alert('Backup failed (HTTP ' + res.status + '). Make sure you are signed in as a teacher.'); return; }
        snap = await res.json();
    } catch (e) { alert('Backup failed: ' + ((e && e.message) || e)); return; }
    var date = (snap && snap.asOfDateNY) || new Date().toISOString().slice(0, 10);
    try {
        var blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = 'grade-backup-' + date + '.json';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    } catch (e) { alert('Could not save the file: ' + ((e && e.message) || e)); return; }
    var note = 'Saved grade-backup-' + date + '.json';
    try {
        var v = await fetch(base + '/admin/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(snap) });
        var vd = await v.json();
        if (vd && vd.ok && vd.report) {
            var t = vd.report.totals || {};
            note += '\n\n' + (vd.report.ok ? '✓ VERIFIED' : '✗ ' + (vd.report.breaks ? vd.report.breaks.length : '?') + ' break(s)') +
                ' — ' + (t.students || 0) + ' students, ' + (t.records || 0) + ' records, anchor ' + (vd.report.epochOk ? 'OK' : 'BROKEN');
        }
    } catch (_) { /* verify is best-effort */ }
    alert(note);
}

// The teacher workspace stays inside the Desk and shares its signed-in session.
var _teacherWorkspaceFocus = null;
function openTeacherTools(view) {
    if (typeof _deskIsTeacher !== 'function' || !_deskIsTeacher()) return;
    var overlay = document.getElementById('app-teachertools-overlay');
    if (!overlay) return;
    _teacherWorkspaceFocus = document.activeElement;
    var host = document.getElementById('teachertools-content');
    _paintTeacherTools(host, view);
    overlay.style.display = 'block';
    var win = overlay.querySelector('.app-window');
    win.style.cssText = 'width:calc(100vw - 32px);max-width:1480px;height:calc(100vh - 72px);left:50%;top:50%;transform:translate(-50%,-50%)';
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', 'Teacher workspace');
    win.setAttribute('aria-modal', 'true');
    host.querySelector('iframe').focus();
    try { if (typeof bumpUsage === 'function') bumpUsage('teachertools'); } catch (_) {}
}
function destroyTeacherTools() {
    var overlay = document.getElementById('app-teachertools-overlay');
    if (overlay) overlay.style.display = 'none';
    // Stop dashboard polls and remove rendered passwords when the workspace closes.
    var host = document.getElementById('teachertools-content');
    if (host) host.textContent = '';
    if (_teacherWorkspaceFocus && _teacherWorkspaceFocus.isConnected) _teacherWorkspaceFocus.focus();
}
function _paintTeacherTools(host, view) {
    host.textContent = '';
    host.style.cssText = 'padding:0;display:block;overflow:hidden;height:calc(100% - 24px)';
    var frame = document.createElement('iframe');
    frame.title = 'Teacher workspace';
    // teacher-workspace.js selectView() owns the tab list and falls back to 'class' itself.
    frame.src = 'teacher-dashboard.html?workspace=1&view=' + encodeURIComponent(String(view || 'class'));
    frame.style.cssText = 'display:block;border:0;width:100%;height:100%;background:#e5e3d2';
    host.appendChild(frame);
}
window.addEventListener('message', function (event) {
    var frame = document.querySelector('#teachertools-content iframe');
    if (event.origin !== location.origin || !frame || event.source !== frame.contentWindow) return;
    if (!event.data || event.data.type !== 'teacher-workspace') return;
    if (event.data.action === 'close') { destroyTeacherTools(); return; }
    if (!_deskIsTeacher()) return;
    if (event.data.action === 'scan') { destroyTeacherTools(); openVerifyQR(); }
    if (event.data.action === 'checkin') { destroyTeacherTools(); openGradeCheckin(); }
    if (event.data.action === 'admin-checkin') { destroyTeacherTools(); openAdminCheckin(); }
});

// ═══ School bulletin (data/bulletin.json) ═══════════════════════════════════════
// Weekly school notices. Updating them is a data edit only — no Desk code change.
// The JSON is a PUBLIC file; the teacher gate below is a display filter, not secrecy.
var BULLETIN_LOOKAHEAD_DAYS = 21;
var BULLETIN_SOON_DAYS = 3;
var _bulletinItems = null;

function _bulletinISO(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function _bulletinDaysBetween(fromISO, toISO) {
  return Math.round((Date.parse(toISO + 'T00:00:00Z') - Date.parse(fromISO + 'T00:00:00Z')) / 86400000);
}

// Pure: which items show today, in display order. Dated items first (soonest first),
// standing reminders last. Staff items only when isTeacher.
function _bulletinVisible(items, todayISO, isTeacher) {
  var visible = (items || []).filter(function (item) {
    if (!item || !item.id || !item.title) return false;
    if (item.audience === 'teacher' && !isTeacher) return false;
    var lastDay = item.until || item.date;
    if (!lastDay || todayISO > lastDay) return false;
    if (item.showFrom) return todayISO >= item.showFrom;
    if (!item.date) return true;
    return _bulletinDaysBetween(todayISO, item.date) <= BULLETIN_LOOKAHEAD_DAYS;
  });
  return visible.sort(function (a, b) {
    if (!a.date !== !b.date) return a.date ? -1 : 1;
    return String(a.date || '').localeCompare(String(b.date || '')) || a.id.localeCompare(b.id);
  });
}

function _bulletinWhenLabel(item, todayISO) {
  if (!item.date) return 'Reminder';
  var days = _bulletinDaysBetween(todayISO, item.date);
  if (days <= 0 && todayISO <= (item.until || item.date)) return 'Today';
  if (days === 1) return 'Tomorrow';
  var parts = item.date.split('-');
  var day = new Date(+parts[0], +parts[1] - 1, +parts[2]);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][day.getDay()] + ' ' + (+parts[1]) + '/' + (+parts[2]);
}

// Renders the window body (whenever it is open or not — cheap) and the icon badge.
// The badge counts notices within BULLETIN_SOON_DAYS; the window lists everything
// current. Nothing auto-opens: the bulletin is its own app now (teacher 2026-09-22).
function _renderBulletin() {
  var list = document.getElementById('school-bulletin-list');
  var summary = document.getElementById('school-bulletin-summary');
  if (!list || !summary) return;
  var isTeacher = (typeof _deskIsTeacher === 'function') ? _deskIsTeacher() : false;
  var todayISO = _bulletinISO(_gradeCheckinToday());
  var items = _bulletinVisible(_bulletinItems, todayISO, isTeacher);
  list.textContent = '';
  var soonCount = 0;
  items.forEach(function (item) {
    var soon = !!item.date && _bulletinDaysBetween(todayISO, item.date) <= BULLETIN_SOON_DAYS;
    if (soon) soonCount++;
    var li = document.createElement('li');
    if (soon) li.className = 'sb-soon';
    var when = document.createElement('span');
    when.className = 'sb-when';
    when.textContent = _bulletinWhenLabel(item, todayISO);
    li.appendChild(when);
    if (item.audience === 'teacher') {
      var tag = document.createElement('span');
      tag.className = 'sb-staff';
      tag.textContent = 'staff';
      li.appendChild(tag);
    }
    li.appendChild(document.createTextNode(item.title));
    if (item.detail) {
      var detail = document.createElement('span');
      detail.className = 'sb-detail';
      detail.textContent = item.detail;
      li.appendChild(detail);
    }
    list.appendChild(li);
  });
  if (!items.length) {
    summary.textContent = _bulletinItems === null ? 'Loading school notices\u2026' : 'No school notices right now.';
  } else {
    summary.textContent = '\ud83d\udccc ' + items.length + (items.length === 1 ? ' notice' : ' notices') +
      (soonCount ? ' \u2014 ' + soonCount + ' in the next ' + BULLETIN_SOON_DAYS + ' days' : '');
  }
  _updateBulletinBadge(soonCount);
}

function _updateBulletinBadge(soonCount) {
  try {
    var icon = document.querySelector('.app-icon[data-app="bulletin"]');
    if (!icon) return;
    var img = icon.querySelector('.icon-img');
    var badge = img ? img.querySelector('.bulletin-soon-badge') : null;
    if (!soonCount) {
      if (badge) badge.remove();
      icon.removeAttribute('title');
      return;
    }
    if (!badge) { badge = document.createElement('span'); badge.className = 'bulletin-soon-badge'; img.appendChild(badge); }
    badge.textContent = String(soonCount);
    badge.setAttribute('role', 'status');
    badge.setAttribute('aria-label', soonCount + (soonCount === 1 ? ' school notice' : ' school notices') + ' in the next ' + BULLETIN_SOON_DAYS + ' days');
    icon.title = badge.getAttribute('aria-label') + ' \u2014 open the Bulletin';
  } catch (_) {}
}

function openBulletin() {
  try { if (typeof bumpUsage === 'function') bumpUsage('bulletin'); } catch (_) {}
  try { if (typeof MacSFX !== 'undefined' && MacSFX.play) MacSFX.play('wildEep', 0.5); } catch (_) {}
  var overlay = document.getElementById('app-bulletin-overlay');
  if (!overlay) return;
  var win = overlay.querySelector('.app-window');
  if (win) {
    win.style.left = '50%'; win.style.top = '50%';
    win.style.transform = 'translate(-50%, -50%)';
    win.classList.remove('maximized');
  }
  overlay.style.display = 'block';
  _renderBulletin();
  if (_bulletinItems === null) _loadBulletin();
}

function destroyBulletin() {
  try { if (typeof MacSFX !== 'undefined' && MacSFX.play) MacSFX.play('click', 0.3); } catch (_) {}
  var overlay = document.getElementById('app-bulletin-overlay');
  if (overlay) overlay.style.display = 'none';
}

function _loadBulletin() {
  // A weekly edit must show up without a hard refresh: no-store here, and sw.js
  // passes this path straight to the network instead of its cache-first asset rule.
  fetch('data/bulletin.json', { cache: 'no-store' })
    .then(function (response) { return response.ok ? response.json() : null; })
    .then(function (data) {
      _bulletinItems = (data && Array.isArray(data.items)) ? data.items : [];
      _renderBulletin();
    })
    .catch(function () { _bulletinItems = []; _renderBulletin(); });
}

// ── Grade Check-in (DESK_GRADE_CHECKIN_SPEC.md) ──────────────────────────────
// A teacher-only, browser-local monthly reminder to run the private grade-
// trajectory monitor that lives in the sibling Lesson_planning workspace. NO
// server, migration, grade/ledger/roster, or student-progress touch. Every open/
// mutate entry point self-gates on _deskIsTeacher(), which already reports false
// for students, signed-out visitors, view-as, and Preview-as-student — so those
// states can never see or activate the feature. Stored state is limited to the
// versioned key below: period keys, completion timestamps, and snooze dates. No
// private policy value, report data, student field, or absolute path is stored.
var _GRADE_CHECKIN_KEY = 'apstats_teacher_grade_checkin_v1';
var _GRADE_CHECKIN_CMD = 'node grade-monitor\\run.mjs';
var _GC_MS_DAY = 86400000;
var _GC_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
                  'July', 'August', 'September', 'October', 'November', 'December'];

// "Today" at LOCAL midnight, honoring the Desk's apstats_desk_today_override so
// tests are deterministic. A YYYY-MM-DD override is parsed as a LOCAL date (never
// UTC-sliced), per the spec's "use local calendar dates" rule.
function _gradeCheckinToday() {
  var override = null;
  try { override = localStorage.getItem('apstats_desk_today_override'); } catch (_) {}
  if (override) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(override).trim());
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    var p = new Date(override);
    if (!isNaN(p.getTime())) return new Date(p.getFullYear(), p.getMonth(), p.getDate());
  }
  var n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
}
function _gcMidnight(dt) { return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()); }
function _gcISO(dt) {
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}
// Whole LOCAL days from a to b (b - a); positive = b is in the future.
function _gcDaysBetween(a, b) {
  return Math.round((_gcMidnight(b).getTime() - _gcMidnight(a).getTime()) / _GC_MS_DAY);
}
// A generated schedule row [y, monthIndex, day, cellB, cellE] is instructional
// when at least one period cell is a real lesson/review object (from d()), not a
// string sentinel (NC/OFF/EX/PO). generateSchedule already caps instructional
// rows before the exam, so the final monthly period naturally stops before it.
function _gcIsInstructional(row) {
  if (!row || row.length < 5) return false;
  return (row[3] && typeof row[3] === 'object') || (row[4] && typeof row[4] === 'object');
}

// Ordered check-in periods for the active school year. Preseason = the final
// eligible weekday before def.range.start; one monthly period per calendar month
// that has instructional days, due on that month's final instructional day.
// Reads globals (cYear / SCHEDULE_DEFS / S) by default; tests inject via opts.
function _gradeCheckinPeriods(opts) {
  opts = opts || {};
  var yearKey = opts.yearKey || (typeof cYear !== 'undefined' ? cYear : null);
  var def = opts.def || ((typeof SCHEDULE_DEFS !== 'undefined' && yearKey) ? SCHEDULE_DEFS[yearKey] : null);
  var sched = opts.S || (typeof S !== 'undefined' ? S : null);
  if (!yearKey || !def || !def.range || !def.range.start || !Array.isArray(sched) || !sched.length) return [];
  var periods = [];
  // Preseason: step back from range.start to the previous weekday (Mon–Fri).
  try {
    var start = new Date(def.range.start[0], def.range.start[1], def.range.start[2]);
    var pre = new Date(start.getTime() - _GC_MS_DAY);
    var guard = 0;
    while ((pre.getDay() === 0 || pre.getDay() === 6) && guard++ < 14) {
      pre = new Date(pre.getTime() - _GC_MS_DAY);
    }
    periods.push({ key: yearKey + ':preseason', kind: 'preseason', label: 'Preseason', due: _gcMidnight(pre), dueISO: _gcISO(pre) });
  } catch (_) {}
  // Monthly: final instructional day per (year, monthIndex).
  var lastByMonth = {};
  for (var i = 0; i < sched.length; i++) {
    var row = sched[i];
    if (!_gcIsInstructional(row)) continue;
    var mk = row[0] + '-' + row[1];
    var prev = lastByMonth[mk];
    if (!prev || row[2] > prev[2]) lastByMonth[mk] = row;
  }
  Object.keys(lastByMonth).forEach(function (mk) {
    var r = lastByMonth[mk];
    var due = new Date(r[0], r[1], r[2]);
    var mm = String(r[1] + 1).padStart(2, '0');
    periods.push({
      key: yearKey + ':' + r[0] + '-' + mm,
      kind: 'monthly',
      label: _GC_MONTHS[r[1]] + ' ' + r[0],
      due: _gcMidnight(due),
      dueISO: _gcISO(due),
    });
  });
  periods.sort(function (a, b) { return a.due.getTime() - b.due.getTime(); });
  return periods;
}

// Keep only STRING-valued entries of a plain object (never an array). Rejects
// completed[key]=true, arrays, and nested objects that would otherwise read as
// truthy and silently fabricate a "reviewed" state (spec §5: err toward showing
// a reminder, never inventing completion).
function _gcCleanMap(m, validVal) {
  var out = {};
  if (!m || typeof m !== 'object' || Array.isArray(m)) return out;
  Object.keys(m).forEach(function (k) {
    var v = m[k];
    if (typeof v === 'string' && validVal(v)) out[k] = v;
  });
  return out;
}
// A completion timestamp must be a CANONICAL ISO datetime that round-trips
// exactly (rejects "banana", date-only strings, and trailing junk).
function _gcValidTimestamp(v) {
  try { return new Date(v).toISOString() === v; } catch (_) { return false; }
}
// A snooze date must be an EXACT YYYY-MM-DD that is also a real calendar date
// (rejects "2099-12-31junk" via the anchors and "2026-02-30" via round-trip).
function _gcValidDateOnly(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  var p = v.split('-');
  var dt = new Date(+p[0], +p[1] - 1, +p[2]);
  return dt.getFullYear() === +p[0] && dt.getMonth() === +p[1] - 1 && dt.getDate() === +p[2];
}
// Defensive load: malformed / unavailable storage returns the empty default,
// which errs toward SHOWING a due reminder rather than fabricating completion.
function _gradeCheckinLoad() {
  var base = { v: 1, completed: {}, snoozedUntil: {} };
  var raw = null;
  try { raw = localStorage.getItem(_GRADE_CHECKIN_KEY); } catch (_) { return base; }
  if (!raw) return base;
  try {
    var o = JSON.parse(raw);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return base;
    base.completed = _gcCleanMap(o.completed, _gcValidTimestamp);        // canonical ISO datetime
    base.snoozedUntil = _gcCleanMap(o.snoozedUntil, _gcValidDateOnly);   // exact, real YYYY-MM-DD
  } catch (_) { return base; }
  return base;
}
function _gradeCheckinSave(state) {
  try {
    localStorage.setItem(_GRADE_CHECKIN_KEY, JSON.stringify({
      v: 1,
      completed: (state && state.completed) || {},
      snoozedUntil: (state && state.snoozedUntil) || {},
    }));
    return true;
  } catch (_) { return false; }
}

// The reminder state machine. Surfaces the OLDEST incomplete, not-currently-
// snoozed period whose window has opened (due within 7 days or overdue), plus how
// many are outstanding. Snoozed periods hide until their snooze date but are never
// marked complete; overdue periods persist until reviewed or snoozed.
function _gradeCheckinStatus(opts) {
  opts = opts || {};
  var today = opts.today || _gradeCheckinToday();
  var periods = opts.periods || _gradeCheckinPeriods(opts);
  var state = opts.state || _gradeCheckinLoad();
  var completed = state.completed || {};
  var snoozed = state.snoozedUntil || {};
  var out = {
    period: null, kind: null, state: 'none', label: null, dueISO: null,
    daysUntil: null, outstandingCount: 0, outstandingKeys: [], pendingKeys: [],
    last: null, next: null, ready: periods.length > 0,
  };
  if (!periods.length) return out;

  function isSnoozed(p) {
    var s = snoozed[p.key];
    if (!s) return false;
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s));
    if (!m) return false;
    var until = new Date(+m[1], +m[2] - 1, +m[3]);   // suppressed THROUGH this date
    return _gcMidnight(today).getTime() <= until.getTime();
  }

  var done = periods.filter(function (p) { return !!completed[p.key]; });
  if (done.length) {
    var lastP = done[done.length - 1];   // periods are due-sorted → latest-due completed
    out.last = { key: lastP.key, label: lastP.label, dueISO: lastP.dueISO };
  }

  var actionable = periods.filter(function (p) {
    if (completed[p.key]) return false;
    if (isSnoozed(p)) return false;
    return _gcDaysBetween(today, p.due) <= 7;   // due within a week, or overdue
  });
  out.outstandingCount = actionable.length;
  out.outstandingKeys = actionable.map(function (p) { return p.key; });
  // Every incomplete period whose window is open (due within 7 days or overdue),
  // INCLUDING ones already snoozed. This is what "Snooze" must re-quiet so a
  // second snooze extends ALL of them, not just the surfaced (oldest) period.
  out.pendingKeys = periods.filter(function (p) {
    return !completed[p.key] && _gcDaysBetween(today, p.due) <= 7;
  }).map(function (p) { return p.key; });

  var current = actionable.length ? actionable[0] : null;
  if (!current) {
    // A snoozed-but-incomplete period whose window is open keeps a first-class
    // 'snoozed' state: the banner/badge stay hidden (only due-soon/due/overdue are
    // "live"), but the overlay still shows it accurately and keeps Mark Reviewed /
    // Snooze reachable — otherwise it would falsely read "All reviewed".
    var snoozedOpen = periods.filter(function (p) {
      return !completed[p.key] && isSnoozed(p) && _gcDaysBetween(today, p.due) <= 7;
    });
    if (snoozedOpen.length) {
      var sp = snoozedOpen[0];
      out.period = sp.key; out.kind = sp.kind; out.label = sp.label; out.dueISO = sp.dueISO;
      out.daysUntil = _gcDaysBetween(today, sp.due); out.state = 'snoozed';
      var sidx = periods.indexOf(sp);
      for (var q = sidx + 1; q < periods.length; q++) {
        if (!completed[periods[q].key]) { out.next = { key: periods[q].key, label: periods[q].label, dueISO: periods[q].dueISO }; break; }
      }
      return out;
    }
    var upcoming = periods.filter(function (p) { return !completed[p.key] && _gcDaysBetween(today, p.due) > 7; });
    if (upcoming.length) {
      var u = upcoming[0];
      out.period = u.key; out.kind = u.kind; out.label = u.label; out.dueISO = u.dueISO;
      out.daysUntil = _gcDaysBetween(today, u.due); out.state = 'upcoming';
      out.next = { key: u.key, label: u.label, dueISO: u.dueISO };
    } else {
      out.state = 'reviewed';   // every period is complete (or snoozed away)
    }
    return out;
  }
  var du = _gcDaysBetween(today, current.due);
  out.period = current.key; out.kind = current.kind; out.label = current.label; out.dueISO = current.dueISO;
  out.daysUntil = du;
  out.state = du < 0 ? 'overdue' : du === 0 ? 'due' : 'due-soon';
  var idx = periods.indexOf(current);
  for (var k = idx + 1; k < periods.length; k++) {
    if (!completed[periods[k].key]) { out.next = { key: periods[k].key, label: periods[k].label, dueISO: periods[k].dueISO }; break; }
  }
  return out;
}

// Render (teacher) or clear (everyone else) the menu badge + roadmap banner. Safe
// to call before loadYear() populates S — then status.ready is false and both
// surfaces stay hidden until loadYear() re-invokes this.
function _renderGradeCheckinUI() {
  var banner = document.getElementById('grade-checkin-banner');
  var badge = document.getElementById('menu-gradecheckin-badge');
  var item = document.getElementById('menu-gradecheckin-item');
  var isT = (typeof _deskIsTeacher === 'function') ? _deskIsTeacher() : false;
  if (!isT) {
    // Invisible for students, signed-out, view-as, and Preview-as-student — even
    // though the Teacher menu container itself may stay open (preview keeps it so
    // the teacher can exit): hide the menu ITEM too, not just the banner/badge.
    if (banner) { banner.hidden = true; banner.removeAttribute('data-state'); }
    if (badge) badge.hidden = true;
    if (item) item.style.display = 'none';
    // Also close an already-open window if the role drops mid-session (cross-tab
    // sign-out / entering preview) — otherwise the teacher window stays on screen.
    var ov = document.getElementById('app-gradecheckin-overlay');
    if (ov) ov.style.display = 'none';
    return;
  }
  if (item) item.style.display = '';
  var st = null;
  try { st = _gradeCheckinStatus(); } catch (_) { st = null; }
  if (!st || !st.ready) {
    if (banner) { banner.hidden = true; banner.removeAttribute('data-state'); }
    if (badge) badge.hidden = true;
    return;
  }
  var live = (st.state === 'due-soon' || st.state === 'due' || st.state === 'overdue');
  if (badge) {
    if (live && st.outstandingCount > 0) { badge.textContent = String(st.outstandingCount); badge.hidden = false; }
    else badge.hidden = true;
  }
  if (banner) {
    if (!live) { banner.hidden = true; banner.removeAttribute('data-state'); }
    else {
      banner.setAttribute('data-state', st.state === 'overdue' ? 'overdue' : 'due');
      var lead = st.state === 'overdue' ? 'Grade check-in overdue'
               : st.state === 'due' ? 'Grade check-in due today'
               : 'Grade check-in due soon';
      var extra = st.outstandingCount > 1 ? ' (' + st.outstandingCount + ' outstanding)' : '';
      var lbl = document.getElementById('grade-checkin-banner-label');
      if (lbl) lbl.textContent = '📈 ' + lead + (st.label ? ' — ' + st.label : '') + extra;
      banner.hidden = false;
    }
  }
}

function openGradeCheckin() {
  if (typeof _deskIsTeacher === 'function' && !_deskIsTeacher()) return;
  var overlay = document.getElementById('app-gradecheckin-overlay');
  if (!overlay) return;
  var host = document.getElementById('gradecheckin-content');
  if (host) _paintGradeCheckin(host);
  var win = overlay.querySelector('.app-window');
  if (win) { win.style.left = '50%'; win.style.top = '50%'; win.style.transform = 'translate(-50%, -50%)'; win.classList.remove('maximized'); }
  overlay.style.display = 'block';
  // Deliberately no icon-usage tracking here: that writes ap-roadmap-icon-usage,
  // and this feature's storage boundary (spec §5) is the single
  // apstats_teacher_grade_checkin_v1 key.
  try { if (typeof MacSFX !== 'undefined' && MacSFX.play) MacSFX.play('wildEep', 0.5); } catch (_) {}
}
function closeGradeCheckin() {
  try { if (typeof MacSFX !== 'undefined' && MacSFX.play) MacSFX.play('click', 0.3); } catch (_) {}
  var overlay = document.getElementById('app-gradecheckin-overlay');
  if (overlay) overlay.style.display = 'none';
}
function _gcEsc(s) {
  return (typeof _deskEsc === 'function') ? _deskEsc(s)
    : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
}
function _paintGradeCheckin(host) {
  host.innerHTML = '';
  var st = null;
  try { st = _gradeCheckinStatus(); } catch (_) { st = null; }
  var stateLabels = { 'upcoming': 'Upcoming', 'due-soon': 'Due soon', 'due': 'Due today', 'overdue': 'Overdue', 'snoozed': 'Snoozed', 'reviewed': 'All reviewed', 'none': '—' };

  var wrap = document.createElement('div');
  wrap.className = 'geneva';
  wrap.style.cssText = 'font-size:12px;line-height:1.5;max-width:420px';

  var head = document.createElement('div');
  head.className = 'chicago';
  head.style.cssText = 'font-size:14px;margin-bottom:8px';
  head.textContent = 'Monthly grade-trajectory check-in';
  wrap.appendChild(head);

  var status = document.createElement('div');
  status.style.cssText = 'margin-bottom:10px;padding:6px 8px;border:1px solid #000;background:#f4f4f4';
  var sTxt = (st && st.state) ? (stateLabels[st.state] || st.state) : '—';
  if (st && st.label && st.state !== 'reviewed') sTxt += ' · ' + st.label;
  if (st && st.dueISO && st.state !== 'reviewed') sTxt += ' · due ' + st.dueISO;
  status.textContent = sTxt;
  wrap.appendChild(status);

  var meta = document.createElement('div');
  meta.style.cssText = 'font-size:11px;color:#555;margin-bottom:10px';
  meta.innerHTML = 'Last completed: ' + _gcEsc(st && st.last ? st.last.label : '—')
    + '<br>Next scheduled: ' + _gcEsc(st && st.next ? (st.next.label + ' (' + st.next.dueISO + ')') : '—');
  wrap.appendChild(meta);

  var listHead = document.createElement('div');
  listHead.style.cssText = 'font-weight:bold;margin-bottom:4px';
  listHead.textContent = 'Each check-in:';
  wrap.appendChild(listHead);
  var ol = document.createElement('ol');
  ol.style.cssText = 'margin:0 0 12px 18px;padding:0;font-size:11px;line-height:1.5';
  ['Confirm the latest backup verifies.',
   'Run the grade-trajectory monitor from the Lesson_planning workspace.',
   'Compare observed participation / feeders against the simulation assumptions.',
   'Record "no change", or make a separately reviewed private-config change.'
  ].forEach(function (t) { var li = document.createElement('li'); li.textContent = t; ol.appendChild(li); });
  wrap.appendChild(ol);

  var cmdRow = document.createElement('div');
  cmdRow.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap';
  var code = document.createElement('code');
  code.style.cssText = 'background:#eee;border:1px solid #ccc;padding:2px 5px;font-size:11px';
  code.textContent = _GRADE_CHECKIN_CMD;
  var cmdNote = document.createElement('span');
  cmdNote.style.cssText = 'font-size:10px;color:#666';
  cmdNote.textContent = 'run from the Lesson_planning workspace';
  cmdRow.appendChild(code); cmdRow.appendChild(cmdNote);
  wrap.appendChild(cmdRow);

  var btns = document.createElement('div');
  btns.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:4px';
  function mkBtn(label, fn) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 's7btn';
    b.style.cssText = 'font-size:11px;padding:3px 10px';
    b.textContent = label; b.onclick = fn; return b;
  }
  btns.appendChild(mkBtn('Copy Run Command', function () { _gradeCheckinCopyCommand(this); }));
  btns.appendChild(mkBtn('Download Backup', function () { try { if (typeof _downloadGradeBackup === 'function') _downloadGradeBackup(); } catch (_) {} }));
  if (st && (st.state === 'due-soon' || st.state === 'due' || st.state === 'overdue' || st.state === 'snoozed')) {
    btns.appendChild(mkBtn('Snooze 3 Days', function () { _gradeCheckinSnooze(); }));
    btns.appendChild(mkBtn('Mark Reviewed', function () { _gradeCheckinMarkReviewed(); }));
  }
  wrap.appendChild(btns);

  var note = document.createElement('div');
  note.style.cssText = 'font-size:10px;color:#888;margin-top:10px;border-top:1px solid #ccc;padding-top:6px';
  note.textContent = 'Reviewed status is saved in this browser only — another device may remind again. Download Backup makes a fresh manual backup; it does not update the nightly backup the monitor reads.';
  wrap.appendChild(note);

  host.appendChild(wrap);
}

function _gradeCheckinMarkReviewed() {
  if (typeof _deskIsTeacher === 'function' && !_deskIsTeacher()) return;
  var st = null;
  try { st = _gradeCheckinStatus(); } catch (_) { return; }
  if (!st || !st.period) return;
  var state = _gradeCheckinLoad();
  state.completed[st.period] = new Date().toISOString();
  if (state.snoozedUntil) delete state.snoozedUntil[st.period];   // completion clears any snooze
  _gradeCheckinSave(state);
  try { _renderGradeCheckinUI(); } catch (_) {}
  var host = document.getElementById('gradecheckin-content');
  if (host) _paintGradeCheckin(host);
}
function _gradeCheckinSnooze() {
  if (typeof _deskIsTeacher === 'function' && !_deskIsTeacher()) return;
  var st = null;
  try { st = _gradeCheckinStatus(); } catch (_) { return; }
  if (!st || !st.period) return;
  // Calendar-field arithmetic (not +72h of ms) so the +3 days is DST-safe: a
  // fixed-ms add lands one day short across the Nov fall-back (a 25-hour day).
  var t = _gradeCheckinToday();
  var until = _gcISO(new Date(t.getFullYear(), t.getMonth(), t.getDate() + 3));
  // "Snooze 3 Days" quiets the banner, so snooze EVERY open incomplete period —
  // including ones already snoozed — so a re-snooze extends them all, not just the
  // surfaced one. (pendingKeys is snooze-independent; outstandingKeys is not.)
  var keys = (st.pendingKeys && st.pendingKeys.length) ? st.pendingKeys : [st.period];
  var state = _gradeCheckinLoad();
  keys.forEach(function (k) { if (k) state.snoozedUntil[k] = until; });
  _gradeCheckinSave(state);
  try { _renderGradeCheckinUI(); } catch (_) {}
  var host = document.getElementById('gradecheckin-content');
  if (host) _paintGradeCheckin(host);
}
function _gradeCheckinCopyCommand(btn) {
  if (typeof _deskIsTeacher === 'function' && !_deskIsTeacher()) return;   // §6: gate every entry point
  var cmd = _GRADE_CHECKIN_CMD;
  // Feedback = flash the button to "✓ Copied" (the Desk copy-button idiom); no
  // dependency on a toast helper. Only fires on a REAL copy, never on failure.
  function flash() {
    if (!btn) return;
    var prev = btn.textContent;
    btn.textContent = '✓ Copied';
    setTimeout(function () { try { btn.textContent = prev; } catch (_) {} }, 1500);
  }
  function fallback() {
    try {
      var ta = document.createElement('textarea');
      ta.value = cmd; ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.top = '-1000px'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (_) {}
      document.body.removeChild(ta);
      if (ok) flash();
    } catch (_) {}
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      // Tie feedback + fallback to the promise: a rejection (e.g. document not
      // focused) must NOT flash success and must still reach the fallback.
      navigator.clipboard.writeText(cmd).then(flash, fallback);
      return;
    }
  } catch (_) {}
  fallback();
}

// ── Roster token helper (used by Class Snapshot and Teacher Inbox) ──
function _reviewCfg() {
    var token = (window.rosterClient && typeof window.rosterClient.token === 'function') ? window.rosterClient.token() : null;
    return { token: token, base: window.ROSTER_SERVICE_URL };
}

// ── TEACHER INBOX desktop icon (TEACHER_INBOX_ICON_SPEC.md, teacher 2026-09-25) ──
// Teacher-only. Polls the workspace's own inbox endpoint and counts messages newer
// than the workspace's unfiltered "Mark read" marker (localStorage
// tsc-inbox-seen-at:all, same origin) — the view the icon opens, so the badge and
// the workspace's "N new" agree. Read-only: the Desk never writes that marker and
// never marks anything read. Every function below is safe before sign-in and
// never throws.
var TEACHER_INBOX_POLL_MS = 60000;
var TEACHER_INBOX_SEEN_KEY = 'tsc-inbox-seen-at:all';
var _teacherInboxState = { newMessages: 0, unavailable: false, halted: null };
var _teacherInboxRequest = 0;

function _teacherInboxSeenAt() {
    try { return localStorage.getItem(TEACHER_INBOX_SEEN_KEY) || null; } catch (_) { return null; }
}

function _teacherInboxCountNew(messages, seenAt) {
    if (!Array.isArray(messages)) return 0;
    var n = 0;
    for (var i = 0; i < messages.length; i++) {
        var m = messages[i];
        if (!m || !m.createdAt) continue;
        if (!seenAt || String(m.createdAt) > seenAt) n++;
    }
    return n;
}

function _teacherInboxRefreshVisibility() {
    try {
        var icon = document.querySelector('.app-icon[data-app="teacherinbox"]');
        if (!icon) return;
        var show = (typeof _deskIsTeacher === 'function') && _deskIsTeacher();
        var was = icon.style.display !== 'none';
        icon.style.display = show ? '' : 'none';
        if (was !== show && typeof window._arrangeDesktopIcons === 'function') window._arrangeDesktopIcons();
        if (!show) {
            // View-as / preview / signed out: no stale count in the Teacher menu either.
            var badge = document.getElementById('menu-teacher-inbox-badge');
            if (badge) badge.hidden = true;
            return;
        }
        _teacherInboxState.halted = null;   // a sign-in or role refresh earns a fresh try
        _teacherInboxPaint();
    } catch (_) {}
}

function _teacherInboxTitle() {
    var st = _teacherInboxState;
    if (st.halted === 'signin') return 'Teacher Inbox — sign in as a teacher to see messages';
    if (st.halted === '503') return 'Teacher Inbox — student messages are not turned on';
    if (st.unavailable) return 'Teacher Inbox — inbox unavailable, open to retry';
    if (!st.newMessages) return 'Teacher Inbox — no new student messages';
    return st.newMessages + ' new student message' + (st.newMessages === 1 ? '' : 's') + ' — open Teacher Inbox';
}

function _teacherInboxPaint() {
    try {
        var count = _teacherInboxState.newMessages;
        var title = _teacherInboxTitle();
        var label = count > 99 ? '99+' : String(count);
        var icon = document.querySelector('.app-icon[data-app="teacherinbox"]');
        if (icon) {
            icon.title = title;
            var img = icon.querySelector('.icon-img');
            var badge = img ? img.querySelector('.teacher-inbox-badge') : null;
            if (!count) {
                if (badge) badge.remove();
            } else if (img) {
                if (!badge) { badge = document.createElement('span'); badge.className = 'teacher-inbox-badge'; img.appendChild(badge); }
                badge.textContent = label;
                badge.setAttribute('role', 'status');
                badge.setAttribute('aria-label', title);
            }
        }
        var menuBadge = document.getElementById('menu-teacher-inbox-badge');
        if (menuBadge) { menuBadge.textContent = label; menuBadge.hidden = !count; }
    } catch (_) {}
}

async function _teacherInboxFetch() {
    var cfg = (typeof _reviewCfg === 'function') ? _reviewCfg() : { token: null, base: null };
    if (!cfg.token || !cfg.base) return { error: 'signin' };
    // since= lets the server return only what is newer than the marker, so the count is
    // exact (not capped by limit) and stale message bodies never travel.
    var seenAt = _teacherInboxSeenAt();
    var url = cfg.base + '/teacher/nudge-inbox?limit=200' + (seenAt ? '&since=' + encodeURIComponent(seenAt) : '');
    try {
        var res = await fetch(url, { headers: { Authorization: 'Bearer ' + cfg.token } });
        if (res.status === 401) return { error: 'signin' };
        if (res.status === 503) return { error: '503' };
        if (res.status !== 200) return { error: 'http' + res.status };
        return await res.json();
    } catch (_) { return { error: 'network' }; }
}

async function _teacherInboxTick() {
    try {
        if (typeof _deskIsTeacher !== 'function' || !_deskIsTeacher()) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (_teacherInboxState.halted) return;   // 401/503: wait for a sign-in or an explicit open
        var request = ++_teacherInboxRequest;
        var data = await _teacherInboxFetch();
        if (request !== _teacherInboxRequest) return;   // a newer poll already landed
        if (!data || data.error) {
            // Keep the last known count; say why the inbox couldn't be read.
            _teacherInboxState.unavailable = true;
            if (data && (data.error === 'signin' || data.error === '503')) _teacherInboxState.halted = data.error;
            _teacherInboxPaint();
            return;
        }
        _teacherInboxState.unavailable = false;
        _teacherInboxState.newMessages = _teacherInboxCountNew(data.messages, _teacherInboxSeenAt());
        _teacherInboxPaint();
    } catch (_) {}
}

// "Mark read" in the workspace (same origin, incl. the in-Desk iframe) fires a storage
// event here: re-poll at once so the badge follows the new marker.
function _teacherInboxOnStorage(event) {
    try {
        if (!event || event.key !== TEACHER_INBOX_SEEN_KEY) return;
        _teacherInboxTick();
    } catch (_) {}
}

function openTeacherInbox() {
    try {
        if (typeof _deskIsTeacher !== 'function' || !_deskIsTeacher()) return;
        if (typeof openTeacherTools !== 'function') return;
        openTeacherTools(_teacherInboxState.newMessages > 0 ? 'messages' : 'attention');
        _teacherInboxState.halted = null;   // an explicit open is the retry after 401/503
    } catch (_) {}
}

try {
    window.addEventListener('storage', _teacherInboxOnStorage);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) _teacherInboxTick(); });
    setInterval(_teacherInboxTick, TEACHER_INBOX_POLL_MS);
} catch (_) {}

// ── Admin check-in ──────────────────────────────────────────────────────────
// A teacher-only 3-pane walkthrough for a short admin meeting. It is NOT the Monthly
// Grade Check-in above: it shares none of that feature's functions, copy, DOM or storage.
//   Pane 1  What a student does: the current live follow-along, opened through the existing
//           read-only view-as path (the worksheet disables its inputs and neuters every write).
//   Pane 2  How work becomes a grade: a short plain-English chain. Every number in it is one
//           the Desk already shows students (grade-help-overlay, start-here.html).
//   Pane 3  What students wrote: real written responses, loaded at runtime with GET only
//           through the signed-in teacher's session. No student name, id, answer or grade
//           lives in this file or anywhere else in the repo.
// Every entry point self-gates on _deskIsTeacher(), which is false for students, signed-out
// visitors, view-as and Preview-as-student. It never auto-opens, never asks for notification
// permission, and never writes a grade, a ledger row, Schoology or a student answer.
var _ADMIN_CHECKIN_KEY = 'apstats_teacher_admin_checkin_v1';
var _ADMIN_CHECKIN_STEP_SEC = 18;            // seconds per pane while Play is running
var _ADMIN_CHECKIN_LAST_PANE = 2;
var _ADMIN_CHECKIN_MAX_PINS = 3;
var _ADMIN_CHECKIN_MAX_SHOWN = 3;
var _ADMIN_CHECKIN_MAX_FETCH_STUDENTS = 9;
var _ADMIN_CHECKIN_FETCH_BATCH = 4;
var _ADMIN_CHECKIN_MIN_RESPONSE_CHARS = 20;  // shorter is not "reasoning" (the server's own bar for a real answer)
var _ADMIN_CHECKIN_PREVIEW_ID = 'student-preview';   // not a real student: view-as then loads nobody's answers
var _ADMIN_CHECKIN_SECTIONS = ['', 'PeriodB', 'PeriodE'];
var _ADMIN_CHECKIN_PANE_TITLES = ['1 · What a student does', '2 · How work becomes a grade', '3 · What students wrote'];
var _ADMIN_CHECKIN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function _adminCheckinFreshState() {
    return {
        open: false, started: false, playing: false, finished: false,
        pane: 0, remainingSec: _ADMIN_CHECKIN_STEP_SEC, timerId: null, prevFocus: null,
        hideNames: true,                       // always ON when the window opens
        period: 'B', lessons: [], lessonIndex: 0, studentId: '',
        section: '', lessonKey: '', pins: [],
        loading: false, error: null, notice: '',
        students: [], candidates: [], responses: [], lessonChoices: [], requestId: 0,
    };
}
var _adminCheckinState = _adminCheckinFreshState();

function _adminCheckinTeacherOk() {
    return typeof _deskIsTeacher === 'function' && _deskIsTeacher();
}
function _adminCheckinById(id) {
    return document.getElementById(id);
}
function _adminCheckinEl(tag, text, css) {
    var node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (css) node.style.cssText = css;
    return node;
}
function _adminCheckinButton(label, onClick) {
    var button = _adminCheckinEl('button', label, 'font-size:11px;padding:3px 10px');
    button.type = 'button';
    button.className = 's7btn';
    button.addEventListener('click', onClick);
    return button;
}

// ── Pane 1 helpers: which lesson, and a read-only worksheet URL ─────────────

// "Today" at local midnight, from the Desk's own calendar clock when it exists.
function _adminCheckinToday() {
    if (typeof tdy === 'function') return tdy();
    var now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

// A topic key ("4.1" or "4.1+4.2") as the CED label students read. Never the old storage id.
function _adminCheckinTopicLabel(topicKey) {
    var key = String(topicKey == null ? '' : topicKey).trim();
    if (!key || typeof cedLabel !== 'function') return 'Lesson';
    return key.split('+').map(function (part) {
        var label = cedLabel(part.trim());
        return label && label.text ? label.text : 'Lesson';
    }).join(' + ');
}

// The live follow-along file name ("u4_lesson1-2_live.html") of a worksheet URL, else null.
// Only that file name is ever used, so the iframe stays on this origin.
function _adminCheckinWorksheetFile(url) {
    var text = String(url == null ? '' : url).trim();
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text) && !/^https?:/i.test(text)) return null;
    var file = text.split('#')[0].split('?')[0].split('/').pop();
    return /^u\d+_lesson[\w.-]*_live\.html$/i.test(file) ? file : null;
}
function _adminCheckinIsLiveWorksheetUrl(url) {
    return _adminCheckinWorksheetFile(url) !== null;
}
// Same-origin worksheet URL that opens the existing read-only view-as mode.
// Pass a studentId to view that student's saved answers; omit it for a blank preview.
function _adminCheckinPreviewWorksheetUrl(url, studentId) {
    var file = _adminCheckinWorksheetFile(url);
    if (!file) return null;
    var sid = (typeof studentId === 'string' && studentId.trim()) ? studentId.trim() : _ADMIN_CHECKIN_PREVIEW_ID;
    return file + '?viewAsUserId=' + encodeURIComponent(sid);
}

function _adminCheckinCellTopics(cell) {
    if (typeof groupTopics === 'function') return groupTopics(cell);
    return cell && cell.t ? [cell.t] : [];
}
function _adminCheckinLessonFromCell(cell, row, registryEntry, resources) {
    if (!cell || typeof cell !== 'object' || cell.kind) return null;
    var topics = _adminCheckinCellTopics(cell);
    var worksheetUrl = null, hasQuiz = false, hasBlooket = false, hasVideo = false;
    topics.forEach(function (topic) {
        var entry = registryEntry(topic);
        var urls = entry && entry.urls ? entry.urls : {};
        if (!worksheetUrl && _adminCheckinIsLiveWorksheetUrl(urls.worksheet)) worksheetUrl = urls.worksheet;
        if (urls.quiz) hasQuiz = true;
        if (urls.blooket) hasBlooket = true;
        var resource = resources[String(topic).replace('.', '-')];
        if (resource && Array.isArray(resource.videos) && resource.videos.length) hasVideo = true;
    });
    if (!worksheetUrl) return null;
    return {
        topicKey: topics.join('+'),
        label: _adminCheckinTopicLabel(topics.join('+')),
        dateStr: _ADMIN_CHECKIN_MONTHS[row[1]] + ' ' + row[2],
        dateKey: row[0] * 10000 + row[1] * 100 + row[2],
        worksheetUrl: worksheetUrl,
        previewUrl: _adminCheckinPreviewWorksheetUrl(worksheetUrl),
        hasVideo: hasVideo, hasQuiz: hasQuiz, hasBlooket: hasBlooket,
    };
}
// Today's lesson, else the latest one before today, else the next one coming up.
function _adminCheckinPickCurrent(lessons, today) {
    if (!lessons.length) return -1;
    var todayKey = today.getFullYear() * 10000 + today.getMonth() * 100 + today.getDate();
    var latestPast = -1;
    for (var i = 0; i < lessons.length; i++) {
        if (lessons[i].dateKey === todayKey) return i;
        if (lessons[i].dateKey < todayKey) latestPast = i;
    }
    return latestPast >= 0 ? latestPast : 0;
}
// opts (all optional, default to the Desk's globals): { S, period, today, registryEntry, resources }
function _adminCheckinResolveLessons(opts) {
    opts = opts || {};
    var rows = opts.S || (typeof S !== 'undefined' ? S : null);
    var period = opts.period || (typeof cP !== 'undefined' ? cP : 'B');
    var registryEntry = opts.registryEntry || (typeof getRegistryEntry === 'function' ? getRegistryEntry : null);
    var resources = opts.resources || (typeof RESOURCES !== 'undefined' ? RESOURCES : {});
    var today = opts.today || _adminCheckinToday();
    if (!Array.isArray(rows) || !registryEntry) return { lessons: [], currentIndex: -1 };
    var lessons = [];
    rows.forEach(function (row) {
        var cell = period === 'E' ? row[4] : row[3];
        var lesson = _adminCheckinLessonFromCell(cell, row, registryEntry, resources);
        if (lesson) lessons.push(lesson);
    });
    return { lessons: lessons, currentIndex: _adminCheckinPickCurrent(lessons, today) };
}

// ── Pane 2: the grade chain, in the Desk's own public words ─────────────────

// Each row reads: student does → recorded as → counts toward. Numbers match what students
// are already told in the Desk's "How your grade works" window (and start-here.html), and
// the live grade config (tests/desk-admin-checkin.test.js pins them to roster-server/grade-config.js).
function _adminCheckinGradeChain() {
    return {
        feeders: [
            { does: 'Fills in the follow-along blanks', recorded: 'Each blank is checked against the key and saved', counts: 'Worksheet score, 30% of Work' },
            { does: 'Writes a reflection and an exit ticket', recorded: 'AI rates each one E, P or I; a re-grade can only raise it', counts: 'Worksheet score. An exit ticket adds +5 / +3 / +1, and a lesson tops out at 105%' },
            { does: 'Takes the lesson quiz', recorded: 'Scored against the answer key; a correct retry earns half credit', counts: 'Quizzes, 30% of Work' },
            { does: 'Plays the Blooket or the timed flashcard deck', recorded: 'The deck or game percentage is saved as the score, point for point', counts: 'Blookets, 10% of Work' },
            { does: 'Works on the unit poster', recorded: 'The teacher scores it 90 to 115', counts: 'Poster, 30% of Work' },
        ],
        steps: [
            { head: 'Work track', body: 'The four scores above, blended by those weights. A track with nothing recorded yet is left out, and Work tops out at 100%.' },
            { head: 'Missing work', body: 'A missing worksheet or Blooket becomes a 0 on the 13th day after its class day. Finishing it later removes the 0, and a late finish can only raise a grade.' },
            { head: 'Quarter grade', body: 'Starts as Work. Once Work is at least 40%, the Progress Check score replaces it if that is higher. Bonuses only add: +1 for each worksheet finished by its class day (up to +5 a quarter) and banked DOK sheets. Quarters top out at 100%.' },
            { head: 'Schoology', body: 'Every night the grade is written to Schoology as the official grade, and the Desk shows it marked official. "Today\'s estimate" moves as students work, so it runs a step ahead until the next sync. A score typed into Schoology by hand is never lowered.' },
        ],
        practice: 'Practice never counts: the Review deck, the TI-84 Trainer, Study Break, candy and keys.',
    };
}

// ── Pane 3 helpers: saved choices, then real responses ──────────────────────

function _adminCheckinCleanPins(raw) {
    var pins = [];
    if (!Array.isArray(raw)) return pins;
    raw.forEach(function (pin) {
        if (pins.length >= _ADMIN_CHECKIN_MAX_PINS) return;
        if (!pin || typeof pin !== 'object') return;
        if (typeof pin.studentId !== 'string' || !pin.studentId) return;
        if (typeof pin.itemId !== 'string' || !pin.itemId) return;
        pins.push({ studentId: pin.studentId, itemId: pin.itemId, lessonKey: typeof pin.lessonKey === 'string' ? pin.lessonKey : '' });
    });
    return pins;
}
// Only what the teacher chose: a section, a lesson, and up to three opaque pins.
// No name, answer or grade is ever stored. Anything else in storage is dropped.
function _adminCheckinCleanPrefs(raw) {
    var source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
        v: 1,
        section: _ADMIN_CHECKIN_SECTIONS.indexOf(source.section) >= 0 ? source.section : '',
        lessonKey: typeof source.lessonKey === 'string' ? source.lessonKey : '',
        pins: _adminCheckinCleanPins(source.pins),
    };
}
function _adminCheckinLoadPrefs() {
    var text = null;
    try { text = localStorage.getItem(_ADMIN_CHECKIN_KEY); } catch (_) { return _adminCheckinCleanPrefs(null); }
    if (!text) return _adminCheckinCleanPrefs(null);
    try { return _adminCheckinCleanPrefs(JSON.parse(text)); } catch (_) { return _adminCheckinCleanPrefs(null); }
}
function _adminCheckinSavePrefs(prefs) {
    try {
        localStorage.setItem(_ADMIN_CHECKIN_KEY, JSON.stringify(_adminCheckinCleanPrefs(prefs)));
        return true;
    } catch (_) { return false; }
}
function _adminCheckinCurrentPrefs() {
    var st = _adminCheckinState;
    return { v: 1, section: st.section, lessonKey: st.lessonKey, pins: st.pins };
}

// The stored E/P/I (1 / 0.5 / 0 in the ledger). A response with no stored score is not graded yet.
function _adminCheckinScoreToVerdict(score) {
    if (score === null || score === undefined || score === '') return null;
    var number = Number(score);
    if (!Number.isFinite(number)) return null;
    if (number >= 0.75) return 'E';
    if (number >= 0.25) return 'P';
    return 'I';
}
function _adminCheckinPromptLabel(itemId) {
    var text = String(itemId || '');
    var reflect = /-reflect(\d+)$/.exec(text);
    if (reflect) return 'Reflection ' + reflect[1];
    if (/-exitTicket$/.test(text)) return 'Exit ticket';
    var frq = /-frq(\d*)$/.exec(text);
    if (frq) return frq[1] ? 'FRQ ' + frq[1] : 'FRQ';
    return 'Written response';
}
// "WS-U4L1-2-reflect1" -> "WS-U4L1-2-": the ledger prefix that covers one worksheet's items.
function _adminCheckinItemPrefix(itemId) {
    return String(itemId || '').replace(/-[^-]+$/, '-');
}
function _adminCheckinSectionLabel(section) {
    return section ? String(section).replace(/^Period/, 'Period ') : 'No section';
}

function _adminCheckinStudentLabel(student) {
    return (student && (student.realName || student.username)) || 'Student';
}
function _adminCheckinCompareStudents(a, b) {
    return _adminCheckinStudentLabel(a).localeCompare(_adminCheckinStudentLabel(b));
}
function _adminCheckinStudentsFromGrades(payload) {
    var raw = payload && Array.isArray(payload.students) ? payload.students : [];
    var byId = {};
    var out = [];
    raw.forEach(function (student) {
        if (!student || typeof student.studentId !== 'string' || !student.studentId || byId[student.studentId]) return;
        byId[student.studentId] = true;
        out.push({
            studentId: student.studentId,
            realName: student.realName || '',
            username: student.username || '',
            section: student.section || '',
        });
    });
    return out.sort(_adminCheckinCompareStudents);
}
function _adminCheckinMergeStudents(existing, incoming) {
    var byId = {};
    var out = [];
    (existing || []).concat(incoming || []).forEach(function (student) {
        if (!student || typeof student.studentId !== 'string' || !student.studentId) return;
        if (byId[student.studentId]) return;
        byId[student.studentId] = true;
        out.push(student);
    });
    return out.sort(_adminCheckinCompareStudents);
}
function _adminCheckinStudentsForPeriod(students, period) {
    var want = period === 'E' ? 'PeriodE' : 'PeriodB';
    var matches = (students || []).filter(function (student) {
        return !student.section || student.section === want;
    });
    return matches.length ? matches : (students || []).slice();
}
function _adminCheckinFindStudent(studentId) {
    if (!studentId) return null;
    return (_adminCheckinState.students || []).filter(function (student) { return student.studentId === studentId; })[0] || null;
}

// One candidate per (student, written item), read from a /class/grades payload.
function _adminCheckinCandidatesFromGrades(payload) {
    var students = payload && Array.isArray(payload.students) ? payload.students : [];
    var byKey = {};
    var candidates = [];
    students.forEach(function (student) {
        if (!student || typeof student.studentId !== 'string') return;
        var lessons = Array.isArray(student.lessons) ? student.lessons : [];
        lessons.forEach(function (lesson) {
            var items = lesson && lesson.items && Array.isArray(lesson.items.frq) ? lesson.items.frq : [];
            items.forEach(function (item) {
                if (!item || typeof item.itemId !== 'string') return;
                var key = student.studentId + '|' + item.itemId;
                if (byKey[key]) {
                    byKey[key].lessonKeys.push(lesson.lessonKey);   // a combined worksheet repeats under each topic
                    return;
                }
                var grade = typeof lesson.lessonGradeNoQuiz === 'number' ? lesson.lessonGradeNoQuiz : lesson.lessonGrade;
                byKey[key] = {
                    studentId: student.studentId, realName: student.realName || '', username: student.username || '',
                    section: student.section || '', itemId: item.itemId, prefix: _adminCheckinItemPrefix(item.itemId),
                    lessonKeys: [lesson.lessonKey], lessonGrade: typeof grade === 'number' ? grade : null, ts: item.ts || '',
                };
                candidates.push(byKey[key]);
            });
        });
    });
    return candidates;
}
function _adminCheckinNewestFirst(a, b) {
    var left = String(a.ts || a.recordedAt || '');
    var right = String(b.ts || b.recordedAt || '');
    if (left === right) return 0;
    return left < right ? 1 : -1;
}
function _adminCheckinMatchesFilter(item, prefs) {
    if (prefs.section && item.section !== prefs.section) return false;
    if (prefs.lessonKey && item.lessonKeys.indexOf(prefs.lessonKey) < 0) return false;
    return true;
}
// The lessons that have written work, newest first: one per worksheet.
function _adminCheckinLessonChoices(candidates) {
    var byPrefix = {};
    candidates.forEach(function (item) {
        var held = byPrefix[item.prefix];
        if (held && String(held.ts) >= String(item.ts)) return;
        byPrefix[item.prefix] = { lessonKey: item.lessonKeys[0], label: _adminCheckinTopicLabel(item.lessonKeys[0]), ts: item.ts };
    });
    return Object.keys(byPrefix).map(function (prefix) { return byPrefix[prefix]; }).sort(_adminCheckinNewestFirst);
}
// Whose ledger to read: every pinned student, then the most recent students matching the filter.
function _adminCheckinFetchTargets(candidates, prefs) {
    var targets = [];
    var seen = {};
    function add(studentId, prefix) {
        var key = studentId + '|' + prefix;
        if (seen[key]) return;
        seen[key] = true;
        targets.push({ studentId: studentId, prefix: prefix });
    }
    prefs.pins.forEach(function (pin) { add(pin.studentId, _adminCheckinItemPrefix(pin.itemId)); });
    var students = {};
    var studentCount = 0;
    candidates.filter(function (item) { return _adminCheckinMatchesFilter(item, prefs); })
        .sort(_adminCheckinNewestFirst)
        .forEach(function (item) {
            if (students[item.studentId] || studentCount >= _ADMIN_CHECKIN_MAX_FETCH_STUDENTS) return;
            students[item.studentId] = true;
            studentCount += 1;
            add(item.studentId, item.prefix);
        });
    return targets;
}
function _adminCheckinNewerRow(held, row) {
    if (!held) return true;
    var heldAttempt = Number(held.attempt) || 0;
    var rowAttempt = Number(row.attempt) || 0;
    if (rowAttempt !== heldAttempt) return rowAttempt > heldAttempt;
    return String(row.recorded_at || '') > String(held.recorded_at || '');
}
// Ledger rows (GET /ledger/student/:id) -> real written responses with their stored verdict.
function _adminCheckinResponsesFromRows(rows, studentId, candidateIndex) {
    var latest = {};
    (Array.isArray(rows) ? rows : []).forEach(function (row) {
        if (!row || row.source !== 'frq' || typeof row.item_id !== 'string') return;
        if (_adminCheckinNewerRow(latest[row.item_id], row)) latest[row.item_id] = row;
    });
    var responses = [];
    Object.keys(latest).forEach(function (itemId) {
        var row = latest[itemId];
        var meta = candidateIndex[studentId + '|' + itemId];
        var text = typeof row.response === 'string' ? row.response.trim() : '';
        if (!meta || text.length < _ADMIN_CHECKIN_MIN_RESPONSE_CHARS) return;
        responses.push({
            studentId: studentId, itemId: itemId, realName: meta.realName, username: meta.username, section: meta.section,
            lessonKeys: meta.lessonKeys, lessonKey: meta.lessonKeys[0], lessonLabel: _adminCheckinTopicLabel(meta.lessonKeys[0]),
            promptLabel: _adminCheckinPromptLabel(itemId), lessonGrade: meta.lessonGrade,
            recordedAt: row.recorded_at || meta.ts || '', verdict: _adminCheckinScoreToVerdict(row.score), responseText: text,
        });
    });
    return responses;
}
// Pinned responses win and are the ONLY ones shown (no random fill). With no pins: the newest
// responses matching the section / lesson choice, one per student first.
function _adminCheckinSelectResponses(responses, prefs) {
    if (prefs.pins.length) {
        return prefs.pins.map(function (pin) {
            return responses.filter(function (item) { return item.studentId === pin.studentId && item.itemId === pin.itemId; })[0];
        }).filter(Boolean);
    }
    var matching = responses.filter(function (item) { return _adminCheckinMatchesFilter(item, prefs); }).sort(_adminCheckinNewestFirst);
    var picked = [];
    var students = {};
    matching.forEach(function (item) {
        if (picked.length >= _ADMIN_CHECKIN_MAX_SHOWN || students[item.studentId]) return;
        students[item.studentId] = true;
        picked.push(item);
    });
    matching.forEach(function (item) {
        if (picked.length >= _ADMIN_CHECKIN_MAX_SHOWN || picked.indexOf(item) >= 0) return;
        picked.push(item);
    });
    return picked;
}
function _adminCheckinIsPinned(item) {
    return _adminCheckinState.pins.some(function (pin) { return pin.studentId === item.studentId && pin.itemId === item.itemId; });
}

// GET only, with the signed-in teacher's own token. Returns { data } or { error }.
async function _adminCheckinGet(path) {
    var cfg = (typeof _reviewCfg === 'function') ? _reviewCfg() : { token: null, base: null };
    if (!cfg.token || !cfg.base) return { error: 'signin' };
    try {
        var res = await fetch(cfg.base + path, { method: 'GET', headers: { Authorization: 'Bearer ' + cfg.token } });
        if (res.status === 401 || res.status === 403) return { error: 'signin' };
        if (res.status !== 200) return { error: 'http' + res.status };
        return { data: await res.json() };
    } catch (_) { return { error: 'network' }; }
}
// Existing teacher routes only: GET /class/grades (who has written work) and
// GET /ledger/student/:id?prefix= (their saved text and stored E/P/I).
async function _adminCheckinFetchResponses(prefs) {
    if (!_adminCheckinTeacherOk()) return { error: 'signin' };
    var query = (prefs.section && !prefs.pins.length) ? '?section=' + encodeURIComponent(prefs.section) : '';
    var grades = await _adminCheckinGet('/class/grades' + query);
    if (grades.error) return { error: grades.error };
    var students = _adminCheckinStudentsFromGrades(grades.data);
    var candidates = _adminCheckinCandidatesFromGrades(grades.data);
    var lessonChoices = _adminCheckinLessonChoices(candidates);
    var lessonKey = lessonChoices.some(function (choice) { return choice.lessonKey === prefs.lessonKey; }) ? prefs.lessonKey : '';
    var effective = { v: 1, section: prefs.section, lessonKey: lessonKey, pins: prefs.pins };
    var targets = _adminCheckinFetchTargets(candidates, effective);
    var candidateIndex = {};
    candidates.forEach(function (item) { candidateIndex[item.studentId + '|' + item.itemId] = item; });
    var responses = [];
    var failed = 0;
    for (var start = 0; start < targets.length; start += _ADMIN_CHECKIN_FETCH_BATCH) {
        var batch = targets.slice(start, start + _ADMIN_CHECKIN_FETCH_BATCH);
        var results = await Promise.all(batch.map(function (target) {
            return _adminCheckinGet('/ledger/student/' + encodeURIComponent(target.studentId) + '?prefix=' + encodeURIComponent(target.prefix));
        }));
        results.forEach(function (result, index) {
            if (result.error || !result.data) { failed += 1; return; }
            responses = responses.concat(_adminCheckinResponsesFromRows(result.data.rows, batch[index].studentId, candidateIndex));
        });
    }
    return { students: students, candidates: candidates, responses: responses, lessonChoices: lessonChoices, lessonKey: lessonKey, failed: failed };
}
async function _adminCheckinLoadResponses() {
    if (!_adminCheckinTeacherOk()) return;
    var st = _adminCheckinState;
    var request = ++st.requestId;
    st.loading = true;
    st.error = null;
    st.notice = '';
    _adminCheckinRepaintPane(2);
    var result = await _adminCheckinFetchResponses(_adminCheckinCurrentPrefs());
    // A newer load, a closed window, or a dropped role means these results are stale: discard them.
    if (request !== _adminCheckinState.requestId || !_adminCheckinState.open || !_adminCheckinTeacherOk()) return;
    st = _adminCheckinState;
    st.loading = false;
    if (result.error) {
        st.error = result.error;
        _adminCheckinRepaintPane(2);
        return;
    }
    st.students = _adminCheckinMergeStudents(st.students, result.students);
    st.candidates = result.candidates;
    st.responses = result.responses;
    st.lessonChoices = result.lessonChoices;
    if (st.lessonKey !== result.lessonKey) { st.lessonKey = result.lessonKey; _adminCheckinSavePrefs(_adminCheckinCurrentPrefs()); }
    if (result.failed) st.notice = result.failed + ' student(s) could not be read this time. Try Reload.';
    if (st.pane === 0) _adminCheckinSyncStudentSelect();
    _adminCheckinRepaintPane(2);
}
async function _adminCheckinLoadPeriodStudents(period) {
    if (!_adminCheckinTeacherOk()) return;
    var want = period === 'E' ? 'PeriodE' : 'PeriodB';
    if (_adminCheckinState.students.some(function (student) { return student.section === want; })) return;
    var request = _adminCheckinState.requestId;
    var grades = await _adminCheckinGet('/class/grades?section=' + encodeURIComponent(want));
    if (grades.error || !_adminCheckinState.open || !_adminCheckinTeacherOk() || request !== _adminCheckinState.requestId) return;
    _adminCheckinState.students = _adminCheckinMergeStudents(_adminCheckinState.students, _adminCheckinStudentsFromGrades(grades.data));
    if (_adminCheckinState.pane === 0) _adminCheckinSyncStudentSelect();
}
function _adminCheckinTogglePin(item) {
    if (!_adminCheckinTeacherOk()) return;
    var st = _adminCheckinState;
    st.notice = '';
    if (_adminCheckinIsPinned(item)) {
        st.pins = st.pins.filter(function (pin) { return !(pin.studentId === item.studentId && pin.itemId === item.itemId); });
    } else if (st.pins.length >= _ADMIN_CHECKIN_MAX_PINS) {
        st.notice = 'Three responses are pinned. Unpin one first.';
    } else {
        st.pins = st.pins.concat([{ studentId: item.studentId, itemId: item.itemId, lessonKey: item.lessonKey }]);
    }
    _adminCheckinSavePrefs(_adminCheckinCurrentPrefs());
    _adminCheckinRepaintPane(2);
}
function _adminCheckinClearPins() {
    if (!_adminCheckinTeacherOk()) return;
    _adminCheckinState.pins = [];
    _adminCheckinState.notice = '';
    _adminCheckinSavePrefs(_adminCheckinCurrentPrefs());
    _adminCheckinLoadResponses();
}

// ── Auto-run: Play walks pane 1 → 2 → 3 on a timer ──────────────────────────

function _adminCheckinClearTimer() {
    var st = _adminCheckinState;
    if (st.timerId == null) return;
    clearInterval(st.timerId);
    st.timerId = null;
}
function _adminCheckinShowPane(index) {
    var st = _adminCheckinState;
    st.pane = Math.max(0, Math.min(_ADMIN_CHECKIN_LAST_PANE, index));
    st.remainingSec = _ADMIN_CHECKIN_STEP_SEC;
    st.finished = false;
    _adminCheckinPaintPane();
    _adminCheckinPaintStatus();
}
function _adminCheckinGo(index) {
    if (!_adminCheckinTeacherOk()) return;
    _adminCheckinShowPane(index);
}
function _adminCheckinStep(delta) {
    if (!_adminCheckinTeacherOk()) return;
    _adminCheckinShowPane(_adminCheckinState.pane + delta);
}
function _adminCheckinPlay() {
    if (!_adminCheckinTeacherOk()) return;
    var st = _adminCheckinState;
    if (st.finished) _adminCheckinShowPane(0);
    if (st.remainingSec <= 0) st.remainingSec = _ADMIN_CHECKIN_STEP_SEC;
    st.started = true;
    st.playing = true;
    _adminCheckinClearTimer();
    st.timerId = setInterval(_adminCheckinTick, 1000);
    _adminCheckinPaintStatus();
}
function _adminCheckinPause() {
    if (!_adminCheckinTeacherOk()) return;
    _adminCheckinState.playing = false;
    _adminCheckinClearTimer();
    _adminCheckinPaintStatus();
}
function _adminCheckinTogglePlay() {
    if (_adminCheckinState.playing) _adminCheckinPause();
    else _adminCheckinPlay();
}
// One second. Only the clock text changes, so pane 1's worksheet is not reloaded each tick.
function _adminCheckinTick() {
    if (!_adminCheckinTeacherOk()) { closeAdminCheckin(); return; }
    var st = _adminCheckinState;
    if (!st.playing) return;
    st.remainingSec -= 1;
    if (st.remainingSec > 0) { _adminCheckinPaintStatus(); return; }
    if (st.pane < _ADMIN_CHECKIN_LAST_PANE) { _adminCheckinShowPane(st.pane + 1); return; }
    st.playing = false;
    st.finished = true;
    st.remainingSec = 0;
    _adminCheckinClearTimer();
    _adminCheckinPaintStatus();
}

// ── Window: open, close, role gate ──────────────────────────────────────────

function _adminCheckinOnKey(event) {
    if (!_adminCheckinState.open) return;
    if (event.key === 'Escape') { event.preventDefault(); closeAdminCheckin(); return; }
    var tag = event.target && event.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (event.key === 'ArrowRight') _adminCheckinStep(1);
    if (event.key === 'ArrowLeft') _adminCheckinStep(-1);
}
function openAdminCheckin() {
    if (!_adminCheckinTeacherOk()) return;
    var overlay = _adminCheckinById('app-admincheckin-overlay');
    var host = _adminCheckinById('admincheckin-content');
    if (!overlay || !host) return;
    if (_adminCheckinState.open) closeAdminCheckin();
    var prefs = _adminCheckinLoadPrefs();
    var previous = _adminCheckinState;
    var st = _adminCheckinFreshState();
    st.requestId = previous.requestId + 1;
    st.open = true;
    st.prevFocus = document.activeElement;
    st.section = prefs.section;
    st.lessonKey = prefs.lessonKey;
    st.pins = prefs.pins;
    st.period = (typeof cP !== 'undefined' && cP === 'E') ? 'E' : 'B';
    var resolved = _adminCheckinResolveLessons({ period: st.period });
    st.lessons = resolved.lessons;
    st.lessonIndex = Math.max(0, resolved.currentIndex);
    _adminCheckinState = st;
    document.addEventListener('keydown', _adminCheckinOnKey);
    _adminCheckinPaintFrame(host);
    _adminCheckinPaintPane();
    _adminCheckinPaintStatus();
    var win = overlay.querySelector('.app-window');
    if (win) { win.style.left = '50%'; win.style.top = '50%'; win.style.transform = 'translate(-50%, -50%)'; win.classList.remove('maximized'); }
    overlay.style.display = 'block';
    var play = _adminCheckinById('admincheckin-play');
    if (play) play.focus();
    _adminCheckinLoadResponses();   // warm pane 3 so it is ready when Play reaches it
}
// Closing stops the clock, unloads the worksheet, and drops every response held in memory.
function closeAdminCheckin() {
    var st = _adminCheckinState;
    _adminCheckinClearTimer();
    document.removeEventListener('keydown', _adminCheckinOnKey);
    var host = _adminCheckinById('admincheckin-content');
    if (host) {
        Array.prototype.forEach.call(host.querySelectorAll('iframe'), function (frame) { frame.src = 'about:blank'; });
        host.textContent = '';
    }
    var overlay = _adminCheckinById('app-admincheckin-overlay');
    if (overlay) overlay.style.display = 'none';
    var focusBack = st.prevFocus;
    _adminCheckinState = _adminCheckinFreshState();
    _adminCheckinState.requestId = st.requestId + 1;   // any load still in flight is now stale
    if (focusBack && focusBack.isConnected && typeof focusBack.focus === 'function') focusBack.focus();
}
// Show the menu item for a teacher; hide it (and close the window) for everyone else.
function _renderAdminCheckinUI() {
    var item = _adminCheckinById('menu-admincheckin-item');
    if (_adminCheckinTeacherOk()) {
        if (item) item.style.display = '';
        return;
    }
    if (item) item.style.display = 'none';
    if (_adminCheckinState.open) closeAdminCheckin();
}

// ── Painting (every student-derived string goes through textContent) ────────

function _adminCheckinPaintFrame(host) {
    host.textContent = '';
    var wrap = _adminCheckinEl('div', null, 'display:flex;flex-direction:column;height:100%;font-size:12px;line-height:1.5');
    wrap.className = 'geneva';
    var bar = _adminCheckinEl('div', null, 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding-bottom:8px;border-bottom:1px solid #000');
    var play = _adminCheckinButton('▶ Play', _adminCheckinTogglePlay);
    play.id = 'admincheckin-play';
    bar.appendChild(_adminCheckinButton('◀ Back', function () { _adminCheckinStep(-1); }));
    bar.appendChild(play);
    bar.appendChild(_adminCheckinButton('Next ▶', function () { _adminCheckinStep(1); }));
    for (var index = 0; index <= _ADMIN_CHECKIN_LAST_PANE; index++) bar.appendChild(_adminCheckinDot(index));
    var status = _adminCheckinEl('span', '', 'font-size:11px;color:#444');
    status.id = 'admincheckin-status';
    status.setAttribute('role', 'status');
    bar.appendChild(status);
    wrap.appendChild(bar);
    var title = _adminCheckinEl('div', '', 'font-size:14px;margin:8px 0 6px');
    title.className = 'chicago';
    title.id = 'admincheckin-title';
    wrap.appendChild(title);
    var body = _adminCheckinEl('div', null, 'flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:8px');
    body.id = 'admincheckin-body';
    wrap.appendChild(body);
    wrap.appendChild(_adminCheckinEl('div', 'Read-only: this window only reads. It never changes a grade, a ledger row, Schoology, or a student answer.',
        'font-size:10px;color:#777;border-top:1px solid #ccc;padding-top:6px;margin-top:6px'));
    host.appendChild(wrap);
}
function _adminCheckinDot(index) {
    var dot = _adminCheckinEl('button', String(index + 1), 'width:22px;height:22px;border-radius:50%;border:1px solid #000;font-size:10px;padding:0;cursor:pointer');
    dot.type = 'button';
    dot.id = 'admincheckin-dot-' + index;
    dot.setAttribute('aria-label', 'Pane ' + _ADMIN_CHECKIN_PANE_TITLES[index]);
    dot.addEventListener('click', function () { _adminCheckinGo(index); });
    return dot;
}
function _adminCheckinStatusText(st) {
    if (st.finished) return 'Walkthrough complete';
    if (st.playing) return 'Pane ' + (st.pane + 1) + ' of 3 · ' + st.remainingSec + 's';
    if (st.started) return 'Pane ' + (st.pane + 1) + ' of 3 · paused';
    return 'Pane ' + (st.pane + 1) + ' of 3 · press Play to auto-run';
}
// Cheap: touches only the play button, the dots, the title and the clock text.
function _adminCheckinPaintStatus() {
    var st = _adminCheckinState;
    if (!st.open) return;
    var play = _adminCheckinById('admincheckin-play');
    if (play) play.textContent = st.playing ? '⏸ Pause' : (st.finished ? '↻ Replay' : '▶ Play');
    var status = _adminCheckinById('admincheckin-status');
    if (status) status.textContent = _adminCheckinStatusText(st);
    var title = _adminCheckinById('admincheckin-title');
    if (title) title.textContent = _ADMIN_CHECKIN_PANE_TITLES[st.pane];
    for (var index = 0; index <= _ADMIN_CHECKIN_LAST_PANE; index++) {
        var dot = _adminCheckinById('admincheckin-dot-' + index);
        if (!dot) continue;
        var current = index === st.pane;
        dot.style.background = current ? '#000' : '#fff';
        dot.style.color = current ? '#fff' : '#000';
        if (current) dot.setAttribute('aria-current', 'step');
        else dot.removeAttribute('aria-current');
    }
}
function _adminCheckinPaintPane() {
    var st = _adminCheckinState;
    var body = _adminCheckinById('admincheckin-body');
    if (!st.open || !body) return;
    body.textContent = '';
    if (st.pane === 0) _adminCheckinPaintLesson(body);
    else if (st.pane === 1) _adminCheckinPaintGrade(body);
    else _adminCheckinPaintResponses(body);
}
function _adminCheckinRepaintPane(index) {
    if (_adminCheckinState.open && _adminCheckinState.pane === index) _adminCheckinPaintPane();
}

function _adminCheckinSelect(options, value, onChange) {
    var select = _adminCheckinEl('select', null, 'font-size:11px;max-width:320px');
    options.forEach(function (option) {
        var node = _adminCheckinEl('option', option.label);
        node.value = option.value;
        select.appendChild(node);
    });
    select.value = value;
    select.addEventListener('change', function () { onChange(select.value); });
    return select;
}
function _adminCheckinLabeled(text, control) {
    var label = _adminCheckinEl('label', text + ' ', 'font-size:11px;display:inline-flex;align-items:center;gap:4px');
    label.appendChild(control);
    return label;
}

// Pane 1
function _adminCheckinLessonNoteText(student) {
    if (!student) return 'This is the live follow-along as a student sees it: blanks, then reflections. It opens read-only, so nothing here can be typed, checked or saved.';
    return 'Viewing ' + _adminCheckinStudentLabel(student) + ' (' + _adminCheckinSectionLabel(student.section) + ') — read-only saved work. Nothing here can be typed, checked or saved.';
}
function _adminCheckinFillStudentSelect(select) {
    if (!select) return;
    var st = _adminCheckinState;
    var list = _adminCheckinStudentsForPeriod(st.students, st.period);
    select.textContent = '';
    var blank = _adminCheckinEl('option', 'Blank student view');
    blank.value = '';
    select.appendChild(blank);
    list.forEach(function (student) {
        var suffix = (student.section && student.section !== (st.period === 'E' ? 'PeriodE' : 'PeriodB'))
            ? ' (' + _adminCheckinSectionLabel(student.section) + ')'
            : '';
        var opt = _adminCheckinEl('option', _adminCheckinStudentLabel(student) + suffix);
        opt.value = student.studentId;
        select.appendChild(opt);
    });
    var hasSelected = st.studentId && list.some(function (student) { return student.studentId === st.studentId; });
    select.value = hasSelected ? st.studentId : '';
}
function _adminCheckinSyncStudentSelect() {
    var select = _adminCheckinById('admincheckin-student-select');
    if (select) _adminCheckinFillStudentSelect(select);
    var note = _adminCheckinById('admincheckin-ws-note');
    if (note) note.textContent = _adminCheckinLessonNoteText(_adminCheckinFindStudent(_adminCheckinState.studentId));
}
function _adminCheckinSetStudent(studentId) {
    if (!_adminCheckinTeacherOk()) return;
    var st = _adminCheckinState;
    st.studentId = typeof studentId === 'string' ? studentId.trim() : '';
    var lesson = st.lessons[st.lessonIndex];
    var frame = _adminCheckinById('admincheckin-ws-frame');
    if (lesson && frame) {
        var url = _adminCheckinPreviewWorksheetUrl(lesson.worksheetUrl, st.studentId);
        if (url) frame.src = url;
    }
    var note = _adminCheckinById('admincheckin-ws-note');
    if (note) note.textContent = _adminCheckinLessonNoteText(_adminCheckinFindStudent(st.studentId));
}
function _adminCheckinSetPeriod(period) {
    if (!_adminCheckinTeacherOk()) return;
    var st = _adminCheckinState;
    var resolved = _adminCheckinResolveLessons({ period: period });
    st.period = period;
    st.lessons = resolved.lessons;
    st.lessonIndex = Math.max(0, resolved.currentIndex);
    var selected = _adminCheckinFindStudent(st.studentId);
    if (selected && selected.section && selected.section !== (period === 'E' ? 'PeriodE' : 'PeriodB')) {
        st.studentId = '';
    }
    _adminCheckinPaintPane();
    _adminCheckinLoadPeriodStudents(period);
}
function _adminCheckinSetLesson(index) {
    if (!_adminCheckinTeacherOk()) return;
    _adminCheckinState.lessonIndex = Number(index) || 0;
    _adminCheckinPaintPane();
}
function _adminCheckinViewStudentLesson(item) {
    if (!_adminCheckinTeacherOk() || !item) return;
    _adminCheckinPause();
    var st = _adminCheckinState;
    var period = item.section === 'PeriodE' ? 'E' : 'B';
    var resolved = _adminCheckinResolveLessons({ period: period });
    st.period = period;
    st.lessons = resolved.lessons;
    st.studentId = item.studentId || '';
    var keys = Array.isArray(item.lessonKeys) && item.lessonKeys.length ? item.lessonKeys : [item.lessonKey];
    var matchIndex = -1;
    for (var i = 0; i < st.lessons.length; i++) {
        var parts = st.lessons[i].topicKey.split('+');
        if (keys.some(function (k) { return parts.indexOf(k) >= 0; })) { matchIndex = i; break; }
    }
    st.lessonIndex = matchIndex >= 0 ? matchIndex : Math.max(0, resolved.currentIndex);
    _adminCheckinShowPane(0);
}
function _adminCheckinBadge(text) {
    return _adminCheckinEl('span', text, 'font-size:10px;border:1px solid #000;padding:0 5px;margin-right:4px;background:#f4f4f4');
}
function _adminCheckinPaintLesson(body) {
    var st = _adminCheckinState;
    var controls = _adminCheckinEl('div', null, 'display:flex;flex-wrap:wrap;gap:10px;align-items:center');
    controls.appendChild(_adminCheckinLabeled('Period', _adminCheckinSelect(
        [{ value: 'B', label: 'Period B' }, { value: 'E', label: 'Period E' }], st.period, _adminCheckinSetPeriod)));
    if (st.lessons.length) {
        controls.appendChild(_adminCheckinLabeled('Lesson', _adminCheckinSelect(st.lessons.map(function (lesson, index) {
            return { value: String(index), label: lesson.dateStr + ' · ' + lesson.label };
        }), String(st.lessonIndex), _adminCheckinSetLesson)));
    }
    var studentSelect = _adminCheckinEl('select', null, 'font-size:11px;max-width:220px');
    studentSelect.id = 'admincheckin-student-select';
    _adminCheckinFillStudentSelect(studentSelect);
    studentSelect.addEventListener('change', function () { _adminCheckinSetStudent(studentSelect.value); });
    controls.appendChild(_adminCheckinLabeled('Student', studentSelect));
    body.appendChild(controls);
    var lesson = st.lessons[st.lessonIndex];
    if (!lesson) {
        body.appendChild(_adminCheckinEl('p', 'No follow-along worksheet is on the calendar for this period yet.', 'color:#555;font-style:italic'));
        return;
    }
    var heading = _adminCheckinEl('div', null, 'display:flex;flex-wrap:wrap;align-items:center;gap:6px');
    heading.appendChild(_adminCheckinEl('strong', lesson.label));
    heading.appendChild(_adminCheckinEl('span', lesson.dateStr, 'color:#555;margin-right:6px'));
    if (lesson.hasVideo) heading.appendChild(_adminCheckinBadge('Video'));
    heading.appendChild(_adminCheckinBadge('Worksheet'));
    if (lesson.hasQuiz) heading.appendChild(_adminCheckinBadge('Quiz'));
    if (lesson.hasBlooket) heading.appendChild(_adminCheckinBadge('Blooket'));
    body.appendChild(heading);
    var note = _adminCheckinEl('div', _adminCheckinLessonNoteText(_adminCheckinFindStudent(st.studentId)), 'font-size:11px;color:#444');
    note.id = 'admincheckin-ws-note';
    body.appendChild(note);
    var frame = _adminCheckinEl('iframe', null, 'flex:1;min-height:360px;width:100%;border:1px solid #000;background:#fff');
    frame.id = 'admincheckin-ws-frame';
    frame.title = 'Follow-along worksheet, read-only preview';
    frame.src = _adminCheckinPreviewWorksheetUrl(lesson.worksheetUrl, st.studentId);
    body.appendChild(frame);
}

// Pane 2
function _adminCheckinPaintGrade(body) {
    var chain = _adminCheckinGradeChain();
    var table = _adminCheckinEl('div', null, 'display:grid;grid-template-columns:1fr auto 1fr auto 1fr;gap:4px 8px;align-items:center');
    ['Student does', '', 'Recorded as', '', 'Counts toward'].forEach(function (text) {
        table.appendChild(_adminCheckinEl('div', text, 'font-weight:bold;font-size:11px;color:#555'));
    });
    chain.feeders.forEach(function (row) {
        [row.does, '→', row.recorded, '→', row.counts].forEach(function (text, index) {
            var arrow = index % 2 === 1;
            table.appendChild(_adminCheckinEl('div', text, arrow ? 'text-align:center;color:#888' : 'border:1px solid #bbb;background:#fafafa;padding:4px 6px'));
        });
    });
    body.appendChild(table);
    chain.steps.forEach(function (step) {
        var card = _adminCheckinEl('div', null, 'border:1px solid #000;padding:6px 8px;background:#fff');
        card.appendChild(_adminCheckinEl('strong', step.head + ': '));
        card.appendChild(document.createTextNode(step.body));
        body.appendChild(card);
    });
    body.appendChild(_adminCheckinEl('div', chain.practice, 'font-size:11px;color:#555'));
}

// Pane 3
function _adminCheckinSetSection(section) {
    if (!_adminCheckinTeacherOk()) return;
    _adminCheckinState.section = section;
    _adminCheckinSavePrefs(_adminCheckinCurrentPrefs());
    _adminCheckinLoadResponses();
}
function _adminCheckinSetResponseLesson(lessonKey) {
    if (!_adminCheckinTeacherOk()) return;
    _adminCheckinState.lessonKey = lessonKey;
    _adminCheckinSavePrefs(_adminCheckinCurrentPrefs());
    _adminCheckinLoadResponses();
}
function _adminCheckinPaintResponseToolbar(body) {
    var st = _adminCheckinState;
    var bar = _adminCheckinEl('div', null, 'display:flex;flex-wrap:wrap;gap:10px;align-items:center');
    var hide = _adminCheckinEl('input');
    hide.type = 'checkbox';
    hide.checked = st.hideNames;
    hide.addEventListener('change', function () { _adminCheckinState.hideNames = hide.checked; _adminCheckinPaintPane(); });
    bar.appendChild(_adminCheckinLabeled('Hide names', hide));
    bar.appendChild(_adminCheckinLabeled('Section', _adminCheckinSelect([
        { value: '', label: 'All sections' }, { value: 'PeriodB', label: 'Period B' }, { value: 'PeriodE', label: 'Period E' }],
        st.section, _adminCheckinSetSection)));
    var lessonOptions = [{ value: '', label: 'Most recent' }].concat(st.lessonChoices.map(function (choice) {
        return { value: choice.lessonKey, label: choice.label };
    }));
    bar.appendChild(_adminCheckinLabeled('Lesson', _adminCheckinSelect(lessonOptions, st.lessonKey, _adminCheckinSetResponseLesson)));
    bar.appendChild(_adminCheckinButton('↻ Reload', _adminCheckinLoadResponses));
    if (st.pins.length) bar.appendChild(_adminCheckinButton('Clear pins (' + st.pins.length + ')', _adminCheckinClearPins));
    body.appendChild(bar);
}
// "Student 1" style aliases, in the order students first appear, shared by cards and the list.
function _adminCheckinAliases(responses) {
    var aliases = {};
    var count = 0;
    responses.slice().sort(_adminCheckinNewestFirst).forEach(function (item) {
        if (!aliases[item.studentId]) { count += 1; aliases[item.studentId] = 'Student ' + count; }
    });
    return aliases;
}
function _adminCheckinWho(item, aliases) {
    var st = _adminCheckinState;
    var name = st.hideNames ? aliases[item.studentId] : (item.realName || item.username || aliases[item.studentId]);
    return name + ' · ' + _adminCheckinSectionLabel(item.section);
}
function _adminCheckinTimeText(value) {
    var date = new Date(value);
    if (!value || isNaN(date.getTime())) return '';
    return date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function _adminCheckinPinButton(item) {
    var pinned = _adminCheckinIsPinned(item);
    var button = _adminCheckinButton(pinned ? '📌 Pinned' : '📌 Pin', function () { _adminCheckinTogglePin(item); });
    button.setAttribute('aria-pressed', String(pinned));
    return button;
}
function _adminCheckinResponseCard(item, aliases) {
    var card = _adminCheckinEl('div', null, 'border:1px solid #000;background:#fff;padding:8px 10px');
    card.setAttribute('data-admincheckin-card', '');
    var head = _adminCheckinEl('div', null, 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:4px');
    head.appendChild(_adminCheckinEl('strong', _adminCheckinWho(item, aliases)));
    head.appendChild(_adminCheckinEl('span', item.lessonLabel + ' · ' + item.promptLabel, 'color:#444'));
    var when = _adminCheckinTimeText(item.recordedAt);
    if (when) head.appendChild(_adminCheckinEl('span', when, 'color:#777;font-size:10px'));
    head.appendChild(_adminCheckinBadge(item.verdict ? 'Rated ' + item.verdict : 'Awaiting grading'));
    if (typeof item.lessonGrade === 'number') head.appendChild(_adminCheckinBadge('Lesson grade ' + (Math.round(item.lessonGrade * 10) / 10) + '%'));
    head.appendChild(_adminCheckinPinButton(item));
    head.appendChild(_adminCheckinButton('View worksheet', function () { _adminCheckinViewStudentLesson(item); }));
    card.appendChild(head);
    card.appendChild(_adminCheckinEl('div', item.responseText, 'white-space:pre-wrap;max-height:170px;overflow:auto;border-left:3px solid #999;padding-left:8px;font-size:12px'));
    return card;
}
function _adminCheckinPaintChooser(body, aliases) {
    var details = _adminCheckinEl('details');
    details.appendChild(_adminCheckinEl('summary', 'Choose from the ' + _adminCheckinState.responses.length + ' loaded responses to pin', 'cursor:pointer;font-size:11px'));
    _adminCheckinState.responses.slice().sort(_adminCheckinNewestFirst).forEach(function (item) {
        var row = _adminCheckinEl('div', null, 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:3px 0;border-top:1px dotted #aaa;font-size:11px');
        row.appendChild(_adminCheckinEl('span', _adminCheckinWho(item, aliases) + ' · ' + item.lessonLabel + ' · ' + item.promptLabel));
        row.appendChild(_adminCheckinEl('span', item.responseText.slice(0, 70) + (item.responseText.length > 70 ? '…' : ''), 'color:#666;flex:1;min-width:140px'));
        row.appendChild(_adminCheckinPinButton(item));
        details.appendChild(row);
    });
    body.appendChild(details);
}
function _adminCheckinResponseMessage(st) {
    if (st.loading) return 'Loading saved responses…';
    if (st.error === 'signin') return 'Sign in as a teacher to load saved responses.';
    if (st.error) return 'Saved responses could not be loaded right now. Press Reload to try again.';
    if (st.pins.length) return 'None of the pinned responses could be loaded. Press Reload, or clear the pins.';
    return 'No saved written responses match this choice yet. Nothing is shown rather than made up.';
}
function _adminCheckinPaintResponses(body) {
    var st = _adminCheckinState;
    _adminCheckinPaintResponseToolbar(body);
    if (st.notice) body.appendChild(_adminCheckinEl('div', st.notice, 'font-size:11px;color:#7a3e00'));
    var shown = (st.loading || st.error) ? [] : _adminCheckinSelectResponses(st.responses, _adminCheckinCurrentPrefs());
    if (!shown.length) {
        body.appendChild(_adminCheckinEl('p', _adminCheckinResponseMessage(st), 'color:#555;font-style:italic'));
        return;
    }
    var aliases = _adminCheckinAliases(st.responses);
    shown.forEach(function (item) { body.appendChild(_adminCheckinResponseCard(item, aliases)); });
    _adminCheckinPaintChooser(body, aliases);
}

try {
    window.addEventListener('storage', function (event) {
        if (event && (event.key === 'apstats_roster.v1' || event.key === 'apstats_user_role' || event.key === null)) _renderAdminCheckinUI();
    });
    // The generic overlay backdrop handler would hide the window without stopping the clock.
    var _adminCheckinOverlay = document.getElementById('app-admincheckin-overlay');
    if (_adminCheckinOverlay) {
        _adminCheckinOverlay.addEventListener('click', function (event) {
            if (event.target !== _adminCheckinOverlay) return;
            event.stopImmediatePropagation();
            closeAdminCheckin();
        });
    }
} catch (_) {}
