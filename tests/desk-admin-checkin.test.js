// desk-admin-checkin.test.js — the teacher-only Admin check-in (3 panes, auto-run).
// NOT the Monthly Grade Check-in (tests/desk-grade-checkin.test.js), which this must not touch.
//
// Layers:
//   1. Source guards on the new code block (GET only, no writes, no notification, no innerHTML,
//      no private grade numbers, nothing shared with the Monthly Grade Check-in).
//   2. The REAL js/desk-teacher-tools.js run in JSDOM next to the REAL _deskIsTeacher and the real
//      Desk markup, with fake timers, so role gating, the Play timer and pane 3 are exercised.
//   3. Pane 2's copy pinned to the live grade code (roster-server) and to the Desk's public help text.
// Every student in this file is a synthetic placeholder; no real name, id, answer or grade.
//
// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deskHtml, deskSource, fnBodyOf } from './helpers/desk-source.js';
import { PHASE3_CONFIG } from '../roster-server/grade-config.js';
import { computeLessonGrades, V3_WORK_WEIGHTS } from '../roster-server/lesson-grade.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(resolve(repo, file), 'utf8');
const TOOLS = read('js/desk-teacher-tools.js');
const WORKSPACE = read('teacher-workspace.js');
const SIGNIN = read('js/desk-signin.js');
const LESSON_GRADE = read('roster-server/lesson-grade.js');
const DESK_HTML = deskHtml();
const DESK_IS_TEACHER = fnBodyOf(deskSource(), '_deskIsTeacher');

const ADMIN_START = TOOLS.indexOf('// ── Admin check-in');
const ADMIN_BLOCK = TOOLS.slice(ADMIN_START);
const MONTHLY_BLOCK = TOOLS.slice(TOOLS.indexOf('// ── Grade Check-in'), TOOLS.indexOf('function _reviewCfg()'));

const MENU_ITEM = /<div class="menu-dd-item"[^>]*id="menu-admincheckin-item"[^>]*>[\s\S]*?<\/div>/.exec(DESK_HTML)[0];
const OVERLAY_HTML = DESK_HTML.slice(
  DESK_HTML.indexOf('<div class="app-overlay" id="app-admincheckin-overlay">'),
  DESK_HTML.indexOf('<!-- ═══ Tooltip'));

// ── Layer 1: source guards ──────────────────────────────────────────────────

describe('Admin check-in — markup and wiring', () => {
  const teacherMenu = DESK_HTML.slice(DESK_HTML.indexOf('id="menu-teacher"'), DESK_HTML.indexOf('data-menu="special"'));

  it('adds a Teacher menu item that ships hidden and has an onclick', () => {
    expect(teacherMenu).toContain('id="menu-admincheckin-item"');
    expect(MENU_ITEM).toMatch(/style="display:none"/);
    expect(MENU_ITEM).toMatch(/onclick="closeMenus\(\);if\(typeof openAdminCheckin==='function'\)openAdminCheckin\(\)"/);
    expect(MENU_ITEM).toContain('Admin check-in');
  });
  it('adds a System 7 overlay like the other teacher windows', () => {
    expect(DESK_HTML).toMatch(/class="app-overlay" id="app-admincheckin-overlay"/);
    expect(OVERLAY_HTML).toContain('id="admincheckin-content"');
    expect(OVERLAY_HTML).toMatch(/class="close-box" onclick="closeAdminCheckin\(\)"/);
    expect(OVERLAY_HTML).toContain('game-title-bar');
  });
  it('reaches the same window from the Teacher workspace and from role changes', () => {
    expect(WORKSPACE).toContain("button('Admin check-in…'");
    expect(WORKSPACE).toContain("action: 'admin-checkin'");
    expect(TOOLS).toContain("event.data.action === 'admin-checkin'");
    expect(fnBodyOf(SIGNIN, 'updateUserRoleUI')).toContain('_renderAdminCheckinUI');
  });
  it('keeps the new code after the Teacher Inbox block, outside the Monthly Grade Check-in slice', () => {
    expect(ADMIN_START).toBeGreaterThan(TOOLS.indexOf('function _teacherInboxTick'));
    expect(ADMIN_START).toBeGreaterThan(TOOLS.indexOf('function _reviewCfg()'));
  });
});

describe('Admin check-in — read-only, private, and separate from the Monthly Grade Check-in', () => {
  it('only ever reads: one fetch, and it is a GET', () => {
    expect(ADMIN_BLOCK.match(/\bfetch\s*\(/g)).toHaveLength(1);
    expect(ADMIN_BLOCK).toContain("method: 'GET'");
    expect(/method:\s*'(POST|PUT|PATCH|DELETE)'/i.test(ADMIN_BLOCK)).toBe(false);
    expect(/ledger\/record|\/class\/quarter|official-grades|gradebookClient|railwayClient|submitAnswer/.test(ADMIN_BLOCK)).toBe(false);
  });
  it('never asks for notification permission or injects HTML', () => {
    expect(/Notification|requestPermission/.test(ADMIN_BLOCK)).toBe(false);
    expect(/innerHTML|insertAdjacentHTML|document\.write|outerHTML/.test(ADMIN_BLOCK)).toBe(false);
  });
  it('stores exactly one browser key, and only the choices (never names, answers or grades)', () => {
    expect(ADMIN_BLOCK.match(/localStorage\.setItem\(/g)).toHaveLength(1);
    expect(ADMIN_BLOCK).toContain('localStorage.setItem(_ADMIN_CHECKIN_KEY');
    expect(ADMIN_BLOCK).toContain("'apstats_teacher_admin_checkin_v1'");
    expect(/sessionStorage\.setItem/.test(ADMIN_BLOCK)).toBe(false);
  });
  it('contains no private grade number, no private config name, no Blooket pass mark', () => {
    for (const secret of ['107.5', '92.5', '81.25', '58.8', '79.5', '92.6', 'frqBand', 'frqProvisional', 'pcAnchor', 'PC_CURVE', 'config.private']) {
      expect(ADMIN_BLOCK.includes(secret), secret).toBe(false);
    }
    expect(/80\s*%/.test(ADMIN_BLOCK)).toBe(false);
    expect(/\b(done|credit|a pass)\b[^.\n]*Blooket|Blooket[^.\n]*\b(done|credit|a pass)\b/i.test(ADMIN_BLOCK)).toBe(false);
  });
  it('shares nothing with the Monthly Grade Check-in, and leaves that block alone', () => {
    expect(/_gradeCheckin|_GRADE_CHECKIN|_gcMidnight|_gcISO|gradecheckin|grade_checkin|openGradeCheckin/i.test(ADMIN_BLOCK)).toBe(false);
    expect(/admin/i.test(MONTHLY_BLOCK)).toBe(false);
    expect(MONTHLY_BLOCK).toContain("_GRADE_CHECKIN_KEY = 'apstats_teacher_grade_checkin_v1'");
    expect(MONTHLY_BLOCK).toContain('function openGradeCheckin()');
  });
  it('adds no worksheet-pipeline, roster-server or live-worksheet dependency', () => {
    const code = ADMIN_BLOCK.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    expect(/['"]u\d+_lesson/.test(code)).toBe(false);   // only the file-name pattern, never a named page
    expect(/roster-server|wire-worksheet|rewire/.test(code)).toBe(false);
  });
  it('every entry point self-gates on _deskIsTeacher()', () => {
    expect(fnBodyOf(TOOLS, '_adminCheckinTeacherOk')).toContain('_deskIsTeacher');
    for (const name of ['openAdminCheckin', '_adminCheckinPlay', '_adminCheckinPause', '_adminCheckinStep', '_adminCheckinGo',
      '_adminCheckinLoadResponses', '_adminCheckinFetchResponses', '_adminCheckinTogglePin', '_adminCheckinClearPins',
      '_adminCheckinSetPeriod', '_adminCheckinSetLesson', '_adminCheckinSetStudent', '_adminCheckinViewStudentLesson',
      '_adminCheckinSetSection', '_adminCheckinSetResponseLesson']) {
      expect(fnBodyOf(TOOLS, name), name).toContain('_adminCheckinTeacherOk()');
    }
    expect(fnBodyOf(TOOLS, '_renderAdminCheckinUI')).toContain('_adminCheckinTeacherOk()');
  });
});

// ── Layer 2: the real module in JSDOM ───────────────────────────────────────

const STUBS = `
var _LABELS = { '4.1': 'Alpha topic', '4.2': 'Beta topic', '4.3': 'Gamma topic' };
function cedLabel(key) { return { text: _LABELS[key] || 'Unmapped topic' }; }
function groupTopics(cell) { if (Array.isArray(cell.group)) return cell.group.flatMap(groupTopics); return cell.t ? [cell.t] : []; }
var cP = 'B';
var S = [];
var RESOURCES = { '4-1': { videos: [{ url: 'video' }] } };
var _REG = {};
function getRegistryEntry(key) { return _REG[key] || null; }
function tdy() { return new Date(2026, 10, 30); }
`;
const ws = (key) => 'https://pages.test/apstats/u4_lesson' + key + '_live.html';

function seedCalendar(w) {
  w._REG = {
    '4.1': { urls: { worksheet: ws('1-2'), quiz: 'quiz-url', blooket: 'blooket-url' } },
    '4.2': { urls: { worksheet: ws('1-2') } },
    '4.3': { urls: { worksheet: ws('3') } },
  };
  w.S = [
    [2026, 10, 23, { t: '4.1', group: [{ t: '4.1' }, { t: '4.2' }] }, 'off'],
    [2026, 10, 30, { t: '4.3' }, 'noclass'],
    [2026, 11, 2, { t: 'U4-PC1', kind: 'pc' }, null],
    [2026, 11, 3, { t: '4.4' }, null],   // no registry entry: skipped
  ];
}

// Synthetic class data (placeholders only).
function gradesPayload() {
  const lesson = (lessonKey, itemIds, grade) => ({
    lessonKey, lessonGradeNoQuiz: grade, lessonGrade: grade,
    items: { frq: itemIds.map(([itemId, ts]) => ({ itemId, score: null, ts })) },
  });
  const reflect12 = ['WS-U4L1-2-reflect1', '2026-11-20T15:00:00Z'];
  const reflect3 = ['WS-U4L3-reflect1', '2026-11-22T15:05:00Z'];
  const exit3 = ['WS-U4L3-exitTicket', '2026-11-22T15:00:00Z'];
  return {
    ok: true,
    students: [
      { studentId: 'sid-1', realName: 'Alpha Tester', username: 'alpha_user', section: 'PeriodB',
        lessons: [lesson('4.1', [reflect12], 91.2), lesson('4.2', [reflect12], 91.2)] },
      { studentId: 'sid-2', realName: 'Beta Tester', username: 'beta_user', section: 'PeriodE',
        lessons: [lesson('4.3', [reflect3, exit3], 80)] },
      { studentId: 'sid-3', realName: 'Gamma Tester', username: 'gamma_user', section: 'PeriodB',
        lessons: [lesson('4.3', [['WS-U4L3-reflect1', '2026-11-21T15:00:00Z']], 70)] },
    ],
  };
}
const LONG = ' with enough characters to count as a written response.';
const LEDGER = {
  'sid-1|WS-U4L1-2-': [
    { item_id: 'WS-U4L1-2-reflect1', source: 'frq', response: 'ALPHA reasoning' + LONG, score: 1, recorded_at: '2026-11-20T15:00:00Z', attempt: 1 },
    { item_id: 'WS-U4L1-2-Q1', source: 'worksheet', response: 'a blank answer that is not a written response', score: 1, recorded_at: '2026-11-20T14:00:00Z', attempt: 1 },
  ],
  'sid-2|WS-U4L3-': [
    { item_id: 'WS-U4L3-reflect1', source: 'frq', response: 'BETA reasoning' + LONG, score: 0.5, recorded_at: '2026-11-22T15:05:00Z', attempt: 1 },
    { item_id: 'WS-U4L3-exitTicket', source: 'frq', response: 'BETA exit ticket' + LONG, score: null, recorded_at: '2026-11-22T15:00:00Z', attempt: 1 },
  ],
  'sid-3|WS-U4L3-': [
    { item_id: 'WS-U4L3-reflect1', source: 'frq', response: '<img src=x onerror=alert(1)> GAMMA reasoning' + LONG, score: 0, recorded_at: '2026-11-21T15:00:00Z', attempt: 1 },
  ],
};
function routeFetch(url) {
  const path = String(url).replace('https://roster.test', '');
  const json = (data, status = 200) => ({ status, ok: status === 200, json: async () => data });
  if (path.startsWith('/class/grades')) return json(gradesPayload());
  const ledger = /^\/ledger\/student\/([^?]+)\?prefix=(.+)$/.exec(path);
  if (ledger) return json({ ok: true, rows: LEDGER[decodeURIComponent(ledger[1]) + '|' + decodeURIComponent(ledger[2])] || [] });
  return json({ ok: false }, 404);
}

const windows = [];
function makeDesk(options = {}) {
  const { role = 'teacher', preview = false, viewAs = false, token = 'teacher-token', calendar = true, fetchImpl = routeFetch } = options;
  const dom = new JSDOM('<!doctype html><body><div id="menu-teacher">' + MENU_ITEM + '</div>' + OVERLAY_HTML + '</body>',
    { url: 'https://desk.test/ap_stats_roadmap_square_mode.html', runScripts: 'outside-only' });
  const w = dom.window;
  windows.push(w);
  if (role) w.localStorage.setItem('apstats_user_role', role);
  if (preview) w.sessionStorage.setItem('apstats_preview_as_student', '1');
  if (viewAs) w.sessionStorage.setItem('apstats_view_as_context', JSON.stringify({ studentId: 'placeholder' }));
  w.setInterval = globalThis.setInterval; w.clearInterval = globalThis.clearInterval;
  w.setTimeout = globalThis.setTimeout; w.clearTimeout = globalThis.clearTimeout;
  w.fetch = vi.fn(async (url, init) => fetchImpl(url, init));
  w.rosterClient = { token: () => token };
  w.ROSTER_SERVICE_URL = 'https://roster.test';
  w.eval(DESK_IS_TEACHER);
  w.eval(STUBS);
  if (calendar) seedCalendar(w);
  w.eval(TOOLS);
  return w;
}
const settle = async () => { for (let i = 0; i < 30; i++) await vi.advanceTimersByTimeAsync(0); };
const plain = (value) => JSON.parse(JSON.stringify(value));
const overlayOf = (w) => w.document.getElementById('app-admincheckin-overlay');
const contentOf = (w) => w.document.getElementById('admincheckin-content');
const bodyText = (w) => (w.document.getElementById('admincheckin-body') || { textContent: '' }).textContent;
const statusText = (w) => w.document.getElementById('admincheckin-status').textContent;
const cards = (w) => [...w.document.querySelectorAll('[data-admincheckin-card]')];
const isOpen = (w) => overlayOf(w).style.display === 'block';
const pinButtons = (w) => [...w.document.querySelectorAll('[data-admincheckin-card] button')].filter((b) => b.textContent.includes('Pin'));
const storedPrefs = (w) => JSON.parse(w.localStorage.getItem('apstats_teacher_admin_checkin_v1') || 'null');

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  windows.splice(0).forEach((w) => w.close());
  vi.useRealTimers();
});

describe('Admin check-in — role gate (real _deskIsTeacher)', () => {
  it('a teacher sees the menu item and can open the window', async () => {
    const w = makeDesk();
    w._renderAdminCheckinUI();
    expect(w.document.getElementById('menu-admincheckin-item').style.display).toBe('');
    w.openAdminCheckin();
    expect(isOpen(w)).toBe(true);
    await settle();
  });
  for (const [name, options] of [
    ['a student', { role: 'student' }],
    ['a signed-out visitor', { role: null }],
    ['Preview as student', { preview: true }],
    ['a teacher view-as session', { viewAs: true }],
  ]) {
    it(`${name}: item stays hidden, window will not open, nothing is fetched`, async () => {
      const w = makeDesk(options);
      w._renderAdminCheckinUI();
      expect(w.document.getElementById('menu-admincheckin-item').style.display).toBe('none');
      w.openAdminCheckin();
      await settle();
      expect(isOpen(w)).toBe(false);
      expect(contentOf(w).textContent.trim()).toBe('');
      expect(w.fetch).not.toHaveBeenCalled();
      w._adminCheckinPlay(); w._adminCheckinStep(1); w._adminCheckinGo(2);
      expect(w._adminCheckinState.playing).toBe(false);
      expect(w._adminCheckinState.pane).toBe(0);
    });
  }
  it('never opens on its own, even after a minute of timers', async () => {
    const w = makeDesk();
    w._renderAdminCheckinUI();
    await vi.advanceTimersByTimeAsync(60000);
    expect(isOpen(w)).toBe(false);
    expect(w.fetch.mock.calls.filter(([url]) => String(url).includes('/class/grades'))).toHaveLength(0);
  });
  it('losing the teacher role mid-session closes the window, stops the clock and clears the page', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    w._adminCheckinPlay();
    expect(contentOf(w).textContent).not.toBe('');
    w.localStorage.removeItem('apstats_user_role');
    w.dispatchEvent(new w.StorageEvent('storage', { key: 'apstats_user_role' }));
    expect(isOpen(w)).toBe(false);
    expect(contentOf(w).textContent).toBe('');
    expect(w._adminCheckinState.open).toBe(false);
    expect(w._adminCheckinState.timerId).toBe(null);
    expect(w.document.getElementById('menu-admincheckin-item').style.display).toBe('none');
  });
  it('a tick after the role drops closes the window too', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    w._adminCheckinPlay();
    w.localStorage.removeItem('apstats_user_role');
    await vi.advanceTimersByTimeAsync(1000);
    expect(isOpen(w)).toBe(false);
    expect(w._adminCheckinState.timerId).toBe(null);
  });
});

describe('Admin check-in — auto-run and navigation', () => {
  it('Play walks pane 1 → 2 → 3 at 18 seconds a pane, then stops', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    expect(w._adminCheckinState.pane).toBe(0);
    expect(statusText(w)).toContain('press Play');
    w._adminCheckinPlay();
    expect(statusText(w)).toContain('Pane 1 of 3 · 18s');
    await vi.advanceTimersByTimeAsync(17000);
    expect(w._adminCheckinState.pane).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(w._adminCheckinState.pane).toBe(1);
    expect(w.document.getElementById('admincheckin-title').textContent).toContain('How work becomes a grade');
    await vi.advanceTimersByTimeAsync(18000);
    expect(w._adminCheckinState.pane).toBe(2);
    await vi.advanceTimersByTimeAsync(18000);
    expect(w._adminCheckinState.playing).toBe(false);
    expect(w._adminCheckinState.finished).toBe(true);
    expect(statusText(w)).toBe('Walkthrough complete');
    expect(w.document.getElementById('admincheckin-play').textContent).toContain('Replay');
    await vi.advanceTimersByTimeAsync(120000);
    expect(w._adminCheckinState.pane).toBe(2);
  });
  it('Pause holds the clock and Play resumes from where it stopped', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    w._adminCheckinPlay();
    await vi.advanceTimersByTimeAsync(5000);
    w._adminCheckinPause();
    expect(statusText(w)).toContain('paused');
    await vi.advanceTimersByTimeAsync(60000);
    expect(w._adminCheckinState.pane).toBe(0);
    expect(w._adminCheckinState.remainingSec).toBe(13);
    w._adminCheckinPlay();
    await vi.advanceTimersByTimeAsync(13000);
    expect(w._adminCheckinState.pane).toBe(1);
  });
  it('Replay after the end starts again from pane 1', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    w._adminCheckinPlay();
    await vi.advanceTimersByTimeAsync(54000);
    expect(w._adminCheckinState.finished).toBe(true);
    w._adminCheckinPlay();
    expect(w._adminCheckinState.pane).toBe(0);
    expect(w._adminCheckinState.playing).toBe(true);
  });
  it('Back, Next and the progress dots navigate and stay inside 1–3', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    w._adminCheckinStep(-1);
    expect(w._adminCheckinState.pane).toBe(0);
    w._adminCheckinStep(1);
    expect(w._adminCheckinState.pane).toBe(1);
    w.document.getElementById('admincheckin-dot-2').click();
    expect(w._adminCheckinState.pane).toBe(2);
    expect(w.document.getElementById('admincheckin-dot-2').getAttribute('aria-current')).toBe('step');
    expect(w.document.getElementById('admincheckin-dot-0').hasAttribute('aria-current')).toBe(false);
    w._adminCheckinStep(1);
    expect(w._adminCheckinState.pane).toBe(2);
    w.document.getElementById('admincheckin-dot-0').click();
    expect(w._adminCheckinState.pane).toBe(0);
  });
  it('a clock tick repaints only the status, so the worksheet in pane 1 is not reloaded', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    const frame = w.document.getElementById('admincheckin-ws-frame');
    expect(frame).not.toBeNull();
    w._adminCheckinPlay();
    await vi.advanceTimersByTimeAsync(5000);
    expect(w.document.getElementById('admincheckin-ws-frame')).toBe(frame);
    expect(statusText(w)).toContain('13s');
  });
  it('closing cancels the clock, unloads the worksheet and clears the page; Escape and the backdrop close it', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    w._adminCheckinPlay();
    const frame = w.document.getElementById('admincheckin-ws-frame');
    w.closeAdminCheckin();
    expect(frame.src).toBe('about:blank');
    expect(contentOf(w).textContent).toBe('');
    expect(isOpen(w)).toBe(false);
    expect(w._adminCheckinState.timerId).toBe(null);
    await vi.advanceTimersByTimeAsync(60000);
    expect(w._adminCheckinState.pane).toBe(0);

    w.openAdminCheckin();
    await settle();
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
    expect(isOpen(w)).toBe(false);

    const generic = vi.fn();
    overlayOf(w).addEventListener('click', generic);
    w.openAdminCheckin();
    await settle();
    overlayOf(w).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    expect(isOpen(w)).toBe(false);
    expect(generic).not.toHaveBeenCalled();   // the generic backdrop handler must not run on top of ours
  });
});

describe('Admin check-in — pane 1 (what a student does, read-only)', () => {
  it('resolves today’s lesson, else the latest past one, else the next one', () => {
    const w = makeDesk();
    const lessons = (today) => plain(w._adminCheckinResolveLessons({ period: 'B', today: new w.Date(...today) }));
    const todayResult = lessons([2026, 10, 30]);
    expect(todayResult.lessons.map((l) => l.label)).toEqual(['Alpha topic + Beta topic', 'Gamma topic']);
    expect(todayResult.currentIndex).toBe(1);
    expect(lessons([2026, 10, 29]).currentIndex).toBe(0);   // a weekend: the latest past lesson
    expect(lessons([2026, 9, 1]).currentIndex).toBe(0);     // before the unit: the next one
    expect(plain(w._adminCheckinResolveLessons({ period: 'E', today: new w.Date(2026, 10, 30) }))).toEqual({ lessons: [], currentIndex: -1 });
  });
  it('lists only live follow-along lessons, with their Video / Quiz / Blooket badges', () => {
    const w = makeDesk();
    const [first, second] = plain(w._adminCheckinResolveLessons({ period: 'B', today: new w.Date(2026, 10, 30) }).lessons);
    expect(first).toMatchObject({ hasVideo: true, hasQuiz: true, hasBlooket: true, dateStr: 'Nov 23' });
    expect(second).toMatchObject({ hasVideo: false, hasQuiz: false, hasBlooket: false, dateStr: 'Nov 30' });
  });
  it('opens the worksheet through the read-only view-as path, on this origin', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    const frame = w.document.getElementById('admincheckin-ws-frame');
    expect(frame.getAttribute('src')).toBe('u4_lesson3_live.html?viewAsUserId=student-preview');
    expect(bodyText(w)).toContain('read-only');
    expect(w.document.getElementById('admincheckin-body').querySelector('input, textarea')).toBeNull();
  });
  it('prints the CED label, never the old storage id', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    const text = overlayOf(w).textContent;
    expect(text).toContain('Gamma topic');
    expect(/\b\d\.\d{1,2}\b/.test(text)).toBe(false);
    expect(w._adminCheckinTopicLabel('4.1+4.2')).toBe('Alpha topic + Beta topic');
    w.cedLabel = undefined;
    expect(w._adminCheckinTopicLabel('4.1')).toBe('Lesson');
  });
  it('switching period or lesson only changes pane 1', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    w._adminCheckinSetLesson(0);
    expect(w.document.getElementById('admincheckin-ws-frame').getAttribute('src')).toBe('u4_lesson1-2_live.html?viewAsUserId=student-preview');
    w._adminCheckinSetPeriod('E');
    expect(w.document.getElementById('admincheckin-ws-frame')).toBeNull();
    expect(bodyText(w)).toContain('No follow-along worksheet is on the calendar');
  });
  it('accepts only live follow-along files and never leaves the origin', () => {
    const w = makeDesk();
    const preview = (url) => w._adminCheckinPreviewWorksheetUrl(url);
    expect(preview('u4_lesson1-2_live.html')).toBe('u4_lesson1-2_live.html?viewAsUserId=student-preview');
    expect(preview('../u1_lesson1_live.html?x=1#y')).toBe('u1_lesson1_live.html?viewAsUserId=student-preview');
    expect(preview('https://pages.test/apstats/u4_lesson3_live.html')).toBe('u4_lesson3_live.html?viewAsUserId=student-preview');
    for (const bad of ['javascript:alert(1)//u1_lesson1_live.html', 'data:text/html,u1_lesson1_live.html', 'https://x.test/edgar/u6_driller.html',
      'u1_lesson1.html', 'u1_lesson1_live.html.exe', '', null, undefined]) {
      expect(preview(bad), String(bad)).toBeNull();
      expect(w._adminCheckinIsLiveWorksheetUrl(bad), String(bad)).toBe(false);
    }
    expect(w._adminCheckinPreviewWorksheetUrl('u4_lesson3_live.html', 'sid-1')).toBe('u4_lesson3_live.html?viewAsUserId=sid-1');
    expect(w._adminCheckinPreviewWorksheetUrl('u4_lesson3_live.html', 'stu a&b')).toBe('u4_lesson3_live.html?viewAsUserId=stu%20a%26b');
    expect(w._adminCheckinPreviewWorksheetUrl('u4_lesson3_live.html', '   ')).toBe('u4_lesson3_live.html?viewAsUserId=student-preview');
  });
  it('populates the Student picker without reloading the iframe and lets the teacher view any student read-only', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    const frame = w.document.getElementById('admincheckin-ws-frame');
    const select = w.document.getElementById('admincheckin-student-select');
    expect(select.value).toBe('');
    await settle();
    expect(w.document.getElementById('admincheckin-ws-frame')).toBe(frame);
    const options = [...select.options].map((o) => ({ value: o.value, text: o.textContent }));
    expect(options).toEqual([
      { value: '', text: 'Blank student view' },
      { value: 'sid-1', text: 'Alpha Tester' },
      { value: 'sid-3', text: 'Gamma Tester' },
    ]);
    select.value = 'sid-1';
    select.dispatchEvent(new w.Event('change'));
    expect(frame.getAttribute('src')).toBe('u4_lesson3_live.html?viewAsUserId=sid-1');
    expect(w.document.getElementById('admincheckin-ws-note').textContent).toContain('Alpha Tester');
    expect(w.localStorage.getItem('apstats_teacher_admin_checkin_v1')).toBeNull();

    w.closeAdminCheckin();
    expect(w._adminCheckinState.students).toEqual([]);
    expect(w._adminCheckinState.studentId).toBe('');
    w.openAdminCheckin();
    await settle();
    expect(w.document.getElementById('admincheckin-student-select').value).toBe('');
    expect(w.document.getElementById('admincheckin-ws-frame').getAttribute('src')).toBe('u4_lesson3_live.html?viewAsUserId=student-preview');
  });
  it('jumps from a Pane 3 written response straight to that student’s read-only worksheet', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    w._adminCheckinGo(2);
    w._adminCheckinPlay();
    const viewBtn = [...cards(w)[2].querySelectorAll('button')].find((b) => b.textContent === 'View worksheet');
    expect(viewBtn).toBeTruthy();
    viewBtn.click();
    expect(w._adminCheckinState.playing).toBe(false);
    expect(w._adminCheckinState.pane).toBe(0);
    expect(w._adminCheckinState.studentId).toBe('sid-1');
    expect(w.document.getElementById('admincheckin-student-select').value).toBe('sid-1');
    expect(w.document.getElementById('admincheckin-ws-frame').getAttribute('src')).toBe('u4_lesson1-2_live.html?viewAsUserId=sid-1');
  });
});

describe('Admin check-in — pane 2 (how work becomes a grade) matches the live code', () => {
  async function paneTwo() {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    w._adminCheckinGo(1);
    return { w, text: bodyText(w) };
  }
  const chainText = () => {
    const w = makeDesk();
    const chain = plain(w._adminCheckinGradeChain());
    return [...chain.feeders.flatMap((r) => [r.does, r.recorded, r.counts]), ...chain.steps.map((s) => s.head + ': ' + s.body), chain.practice].join('\n');
  };

  it('reads as a short chain: student does → recorded as → counts toward', async () => {
    const { w, text } = await paneTwo();
    for (const heading of ['Student does', 'Recorded as', 'Counts toward']) expect(text).toContain(heading);
    expect(plain(w._adminCheckinGradeChain()).feeders.length).toBeLessThanOrEqual(6);
    expect(text.length).toBeLessThan(1700);   // skimmable in under 20 seconds
  });
  it('uses the live Work weights', () => {
    const weights = PHASE3_CONFIG.v3WorkWeights;
    expect(V3_WORK_WEIGHTS).toEqual(weights);
    const text = chainText();
    const pct = (x) => Math.round(x * 100) + '%';
    expect(text).toContain('Worksheet score, ' + pct(weights.lessons) + ' of Work');
    expect(text).toContain('Quizzes, ' + pct(weights.quizzes) + ' of Work');
    expect(text).toContain('Poster, ' + pct(weights.posters) + ' of Work');
    expect(text).toContain('Blookets, ' + pct(weights.blooket) + ' of Work');
  });
  it('uses the live zero lag, 40% line, early bonus and cap', () => {
    const text = chainText();
    expect(text).toMatch(new RegExp('\\b' + PHASE3_CONFIG.dueLagDays + '(th|st|nd|rd) day'));
    expect(text).toContain('at least ' + Math.round(PHASE3_CONFIG.v3Gates.floor * 100) + '%');
    expect(text).toContain('+' + PHASE3_CONFIG.v3EarlyBonus.perLesson + ' for each worksheet finished by its class day (up to +' + PHASE3_CONFIG.v3EarlyBonus.cap + ' a quarter)');
    expect(PHASE3_CONFIG.zeroFreezeAtQuarterEnd).toBe(true);
    expect(text).toContain('a late finish can only raise a grade');
  });
  it('uses the live exit-ticket bonus (E / P / I) and the 105% lesson ceiling', () => {
    const schedule = { '4.1': { unit: 4, worksheetKey: '1', periods: { B: '2026-09-01', E: '2026-09-01' } } };
    const bonusFor = (score) => {
      const rows = [{ source: 'frq', item_id: 'WS-U4L1-exitTicket', score, recorded_at: '2026-09-01T12:00:00Z' }];
      return computeLessonGrades(rows, PHASE3_CONFIG.frqBand, {}, schedule, {}).get('4.1').exitBonus;
    };
    expect([bonusFor(1), bonusFor(0.5), bonusFor(0)]).toEqual([5, 3, 1]);
    expect(chainText()).toContain('+5 / +3 / +1');
    expect(LESSON_GRADE).toMatch(/const LESSON_MAX = 105;/);
    expect(chainText()).toContain('tops out at 105%');
  });
  it('says the same things the Desk already tells students', () => {
    const help = DESK_HTML.slice(DESK_HTML.indexOf('id="grade-help-overlay"'), DESK_HTML.indexOf('closeGradeHelp()">OK'));
    for (const fact of ['<b>30%</b>', '<b>40%</b>', '13 days', '+5 / +3 / +1', '<b>90 to 115</b>', 'never lowered', 'Practice never counts', 'official']) {
      expect(help, fact).toContain(fact);
    }
    expect(chainText()).toContain('90 to 115');
    expect(chainText()).toContain('never lowered');
    expect(chainText()).toContain('Practice never counts');
  });
  it('shows no private policy value and no Blooket pass mark', async () => {
    const { text } = await paneTwo();
    for (const secret of ['107.5', '92.5', '81.25', '58.8', '79.5', '92.6', '70%', '85']) expect(text.includes(secret), secret).toBe(false);
    expect(/80\s*%/.test(text)).toBe(false);
    expect(/\bpass(ed)?\b/i.test(text)).toBe(false);
    expect(/\b\d\.\d{1,2}\b/.test(text)).toBe(false);
  });
});

describe('Admin check-in — pane 3 (real written responses, loaded at runtime)', () => {
  async function paneThree(options) {
    const w = makeDesk(options);
    w.openAdminCheckin();
    await settle();
    w._adminCheckinGo(2);
    return w;
  }

  it('is warmed on open with GET-only calls to the existing teacher routes, using the teacher’s own token', async () => {
    const w = makeDesk();
    w.openAdminCheckin();
    await settle();
    const calls = w.fetch.mock.calls;
    expect(calls.length).toBeGreaterThan(1);
    for (const [url, init] of calls) {
      expect(init.method).toBe('GET');
      expect(init.headers.Authorization).toBe('Bearer teacher-token');
      expect(String(url)).toMatch(/^https:\/\/roster\.test\/(class\/grades|ledger\/student\/sid-\d\?prefix=WS-U4L(1-2|3)-)/);
    }
  });
  it('shows up to three real responses with their lesson, prompt and stored rating, names hidden by default', async () => {
    const w = await paneThree();
    expect(cards(w)).toHaveLength(3);
    const text = bodyText(w);
    for (const hidden of ['Alpha Tester', 'Beta Tester', 'Gamma Tester', 'alpha_user']) expect(text.includes(hidden), hidden).toBe(false);
    expect(text).toMatch(/Student 1 · Period [BE]/);
    expect(text).toContain('Gamma topic · Reflection 1');
    expect(text).toContain('Alpha topic');
    expect(text).toContain('Rated P');
    expect(text).toContain('Rated I');
    expect(text).toContain('Rated E');
    expect(text).toContain('Lesson grade 80%');
    expect(text).not.toContain('a blank answer');   // worksheet blanks are never shown
  });
  it('marks a response with no stored score as awaiting grading (and prefers one response per student)', async () => {
    const w = await paneThree();
    const shownText = cards(w).map((c) => c.textContent).join('\n');
    expect(shownText).not.toContain('BETA exit ticket');   // beta already has a card; the ungraded exit ticket is a spare
    expect(shownText).toContain('BETA reasoning');
    w._adminCheckinSetSection('PeriodE');
    await settle();
    const periodEText = cards(w).map((c) => c.textContent).join('\n');
    expect(periodEText).toContain('BETA exit ticket');
    expect(periodEText).toContain('Awaiting grading');
  });
  it('the Hide names toggle starts ON every time and reveals names when turned off', async () => {
    const w = await paneThree();
    const box = w.document.querySelector('#admincheckin-body input[type=checkbox]');
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new w.Event('change'));
    expect(bodyText(w)).toContain('Alpha Tester');
    expect(bodyText(w)).toContain('Beta Tester');
    w.closeAdminCheckin();
    w.openAdminCheckin();
    await settle();
    w._adminCheckinGo(2);
    expect(w.document.querySelector('#admincheckin-body input[type=checkbox]').checked).toBe(true);
    expect(bodyText(w)).not.toContain('Alpha Tester');
  });
  it('renders response text as text only', async () => {
    const w = await paneThree();
    expect(bodyText(w)).toContain('<img src=x onerror=alert(1)> GAMMA reasoning');
    expect(w.document.getElementById('admincheckin-body').querySelector('img, script')).toBeNull();
  });
  it('filters by section and by lesson (the section goes to the server, the lesson to the choice)', async () => {
    const w = await paneThree();
    w._adminCheckinSetSection('PeriodB');
    await settle();
    expect(w.fetch.mock.calls.some(([url]) => String(url).endsWith('/class/grades?section=PeriodB'))).toBe(true);
    const sections = cards(w).map((card) => card.textContent);
    expect(sections.every((text) => text.includes('Period B'))).toBe(true);
    w._adminCheckinSetResponseLesson('4.1');
    await settle();
    expect(cards(w)).toHaveLength(1);
    expect(cards(w)[0].textContent).toContain('ALPHA reasoning');
    expect(storedPrefs(w)).toMatchObject({ section: 'PeriodB', lessonKey: '4.1' });
  });
  it('lists the lessons that have written work as choices', async () => {
    const w = await paneThree();
    expect(plain(w._adminCheckinState.lessonChoices).map((c) => c.lessonKey).sort()).toEqual(['4.1', '4.3']);
  });
  it('pins up to three responses, shows only those, and stores no name, answer or grade', async () => {
    const w = await paneThree();
    const [firstPin] = pinButtons(w);
    firstPin.click();
    expect(cards(w)).toHaveLength(1);                       // pins win: no random fill
    expect(storedPrefs(w).pins).toHaveLength(1);
    const raw = w.localStorage.getItem('apstats_teacher_admin_checkin_v1');
    for (const leak of ['Tester', '_user', 'reasoning', 'Lesson grade', 'Rated']) expect(raw.includes(leak), leak).toBe(false);
    expect(Object.keys(storedPrefs(w)).sort()).toEqual(['lessonKey', 'pins', 'section', 'v']);
    expect(Object.keys(storedPrefs(w).pins[0]).sort()).toEqual(['itemId', 'lessonKey', 'studentId']);
  });
  it('refuses a fourth pin and can clear them all', async () => {
    const w = await paneThree();
    w.document.querySelector('#admincheckin-body details summary').click();
    const chooserPins = () => [...w.document.querySelectorAll('#admincheckin-body details button')];
    for (let i = 0; i < 3; i++) chooserPins().filter((b) => b.textContent === '📌 Pin')[0].click();
    expect(storedPrefs(w).pins).toHaveLength(3);
    const fourth = chooserPins().filter((b) => b.textContent === '📌 Pin')[0];
    if (fourth) { fourth.click(); expect(bodyText(w)).toContain('Unpin one first'); expect(storedPrefs(w).pins).toHaveLength(3); }
    const clear = [...w.document.querySelectorAll('#admincheckin-body button')].find((b) => b.textContent.startsWith('Clear pins'));
    clear.click();
    await settle();
    expect(storedPrefs(w).pins).toEqual([]);
  });
  it('a pin survives closing and reopening, and is loaded without a section filter', async () => {
    const w = await paneThree();
    pinButtons(w)[1].click();
    const pinned = cards(w)[0].textContent;
    w.closeAdminCheckin();
    w.fetch.mockClear();
    w.openAdminCheckin();
    await settle();
    w._adminCheckinGo(2);
    expect(cards(w)).toHaveLength(1);
    expect(cards(w)[0].textContent).toBe(pinned);
    expect(w.fetch.mock.calls.some(([url]) => String(url).endsWith('/class/grades'))).toBe(true);
  });
  it('shows an honest empty state when nobody has written work, and invents nothing', async () => {
    const w = await paneThree({ fetchImpl: (url) => (String(url).includes('/class/grades')
      ? { status: 200, ok: true, json: async () => ({ ok: true, students: [] }) } : routeFetch(url)) });
    expect(cards(w)).toHaveLength(0);
    expect(bodyText(w)).toContain('No saved written responses match this choice yet');
    expect(bodyText(w)).not.toMatch(/Student \d/);
  });
  it('says so when signed out of the roster, and does not fetch', async () => {
    const w = await paneThree({ token: null });
    expect(w.fetch).not.toHaveBeenCalled();
    expect(bodyText(w)).toContain('Sign in as a teacher');
    expect(cards(w)).toHaveLength(0);
  });
  it('says so when the server fails', async () => {
    const w = await paneThree({ fetchImpl: () => ({ status: 500, ok: false, json: async () => ({}) }) });
    expect(bodyText(w)).toContain('could not be loaded');
    expect(cards(w)).toHaveLength(0);
  });
  it('drops a load that finishes after the window closed, leaving no student text behind', async () => {
    let release;
    const gate = new Promise((resolveGate) => { release = resolveGate; });
    const w = makeDesk({ fetchImpl: async (url) => { await gate; return routeFetch(url); } });
    w.openAdminCheckin();
    await settle();
    w.closeAdminCheckin();
    release();
    await settle();
    expect(contentOf(w).textContent).toBe('');
    expect(w._adminCheckinState.responses).toEqual([]);
    expect(isOpen(w)).toBe(false);
  });
  it('closing clears every loaded response from memory', async () => {
    const w = await paneThree();
    expect(w._adminCheckinState.responses.length).toBeGreaterThan(0);
    w.closeAdminCheckin();
    expect(w._adminCheckinState.responses).toEqual([]);
    expect(w._adminCheckinState.candidates).toEqual([]);
  });
});

describe('Admin check-in — saved choices and selection helpers', () => {
  it('cleans stored choices down to a section, a lesson and at most three pins', () => {
    const w = makeDesk();
    const dirty = {
      v: 9, section: 'PeriodZ', lessonKey: 5, realName: 'Nope', extra: true,
      pins: [{ studentId: 'a', itemId: 'x', lessonKey: '4.1', response: 'secret' }, { studentId: '', itemId: 'y' }, null, 'z',
        { studentId: 'b', itemId: 'y' }, { studentId: 'c', itemId: 'z' }, { studentId: 'd', itemId: 'w' }],
    };
    const clean = plain(w._adminCheckinCleanPrefs(dirty));
    expect(clean).toEqual({ v: 1, section: '', lessonKey: '', pins: [
      { studentId: 'a', itemId: 'x', lessonKey: '4.1' }, { studentId: 'b', itemId: 'y', lessonKey: '' }, { studentId: 'c', itemId: 'z', lessonKey: '' }] });
    w.localStorage.setItem('apstats_teacher_admin_checkin_v1', '{ not json');
    expect(plain(w._adminCheckinLoadPrefs())).toEqual({ v: 1, section: '', lessonKey: '', pins: [] });
    w.localStorage.setItem('apstats_teacher_admin_checkin_v1', '[1,2]');
    expect(plain(w._adminCheckinLoadPrefs())).toEqual({ v: 1, section: '', lessonKey: '', pins: [] });
  });
  it('maps a stored score to E / P / I and leaves an ungraded one null', () => {
    const w = makeDesk();
    expect([1, 0.75, 0.5, 0.25, 0, '0.5'].map(w._adminCheckinScoreToVerdict)).toEqual(['E', 'E', 'P', 'P', 'I', 'P']);
    expect([null, undefined, '', 'x', NaN].map(w._adminCheckinScoreToVerdict)).toEqual([null, null, null, null, null]);
  });
  it('labels prompts without exposing item ids', () => {
    const w = makeDesk();
    expect(w._adminCheckinPromptLabel('WS-U4L1-2-reflect2')).toBe('Reflection 2');
    expect(w._adminCheckinPromptLabel('WS-U4L1-exitTicket')).toBe('Exit ticket');
    expect(w._adminCheckinPromptLabel('WS-U4L1-frq3')).toBe('FRQ 3');
    expect(w._adminCheckinPromptLabel('WS-U4L1-other')).toBe('Written response');
    expect(w._adminCheckinItemPrefix('WS-U4L1-2-reflect1')).toBe('WS-U4L1-2-');
  });
  it('keeps the most recent attempt per item and drops short or non-written rows', () => {
    const w = makeDesk();
    const index = { 's|WS-U4L3-reflect1': { realName: '', username: '', section: 'PeriodB', lessonKeys: ['4.3'], lessonGrade: null, ts: '' } };
    const rows = [
      { item_id: 'WS-U4L3-reflect1', source: 'frq', response: 'first attempt' + LONG, score: 0, recorded_at: '2026-11-01T10:00:00Z', attempt: 1 },
      { item_id: 'WS-U4L3-reflect1', source: 'frq', response: 'second attempt' + LONG, score: 1, recorded_at: '2026-11-02T10:00:00Z', attempt: 2 },
      { item_id: 'WS-U4L3-reflect2', source: 'frq', response: 'too short', score: 1, recorded_at: '2026-11-02T10:00:00Z', attempt: 1 },
      { item_id: 'WS-U4L3-Q1', source: 'worksheet', response: 'a worksheet blank that is long enough to count', score: 1 },
    ];
    const out = plain(w._adminCheckinResponsesFromRows(rows, 's', index));
    expect(out).toHaveLength(1);
    expect(out[0].responseText).toContain('second attempt');
    expect(out[0].verdict).toBe('E');
  });
  it('pins win outright; otherwise newest first, one per student before a second from anyone', () => {
    const w = makeDesk();
    const r = (studentId, itemId, recordedAt) => ({ studentId, itemId, recordedAt, section: 'PeriodB', lessonKeys: ['4.1'] });
    const responses = [r('a', 'i1', '2026-11-01'), r('a', 'i2', '2026-11-05'), r('b', 'i1', '2026-11-03'), r('c', 'i1', '2026-11-02')];
    const picked = plain(w._adminCheckinSelectResponses(responses, { section: '', lessonKey: '', pins: [] }));
    expect(picked.map((x) => x.studentId + x.itemId)).toEqual(['ai2', 'bi1', 'ci1']);
    const pinned = plain(w._adminCheckinSelectResponses(responses, { section: '', lessonKey: '', pins: [{ studentId: 'c', itemId: 'i1' }, { studentId: 'zz', itemId: 'gone' }] }));
    expect(pinned.map((x) => x.studentId + x.itemId)).toEqual(['ci1']);
    expect(plain(w._adminCheckinSelectResponses(responses, { section: 'PeriodE', lessonKey: '', pins: [] }))).toEqual([]);
  });
});
