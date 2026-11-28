# PLAN — The Desk Audit, Period E Date Shift (Wed 2026-11-25), and Schedule Workflow

> **Planning-only mode:** No existing repository files have been edited, committed, or deployed. Nothing will be changed until you approve this plan and resolve the `DECISION NEEDED` items below.
>
> **Guardrails respected:**
> - No changes to completed/in-progress student work (nothing before Wed 2026-11-25 changes; Period B is untouched).
> - Weekly worksheet pipeline is completely untouched (`scripts/weekly-dok.mjs`, `tools/weekly-dok-author-prompt.md`, `tools/weekly_dok.ps1`, `data/misconceptions*.json`, and misconception workflows).
> - No new paid services or backends.

---

## Data & Publish Trace (How "The Desk" Reads & Publishes Schedule Data)

1. **Runtime source of truth (browser):**
   - `ap_stats_roadmap_square_mode.html:3597` loads `js/desk-schedule.js?v=2026-11-26-8tgt`, which defines `SY2627_PACING_B` (`L218-289`), `SY2627_PACING_E` (`L291-362`), `SCHEDULE_DEFS["SY26-27"]` (`L364-427`, including `daysOff`, `earlyRelease`, and per-period `meetsDays`, `breakDays`, `posterDays`, and pairing rules), `VIDEO_MINUTES` (`L484`), and `generateSchedule(def)` (`L486-600`).
   - `ap_stats_roadmap_square_mode.html:3986` loads `js/desk-resources.js` (`RESOURCES`), which `generateSchedule()` reads at `js/desk-schedule.js:581` to enforce Period E's `maxVideosPerDay: 3` pairing cap from `2026-11-06` onward.
   - At boot (`ap_stats_roadmap_square_mode.html:6115-6129`), the page resolves `cP` (`B` or `E`) from the signed-in student's roster section (or `?period=B|E` when signed out / teacher, defaulting to `E`), then calls `loadYear("SY26-27")` (`js/desk-schedule.js:602-630`), which runs `generateSchedule(def)` into global `S` and renders via `js/desk-calendar.js` (`rCD`, `rCal`, `rProg`). Lesson titles/metadata are fetched separately from `roadmap-data.json` (`ap_stats_roadmap_square_mode.html:2891`).
2. **Server & tooling sync (derived JSON):**
   - `node scripts/build-lesson-schedule-sy2627.mjs` scrapes `ap_stats_roadmap_square_mode.html` + all `js/desk-*.js` files, executes `generateSchedule()` in Node, validates invariants against `2026-crosswalk.json`, `scripts/fixtures/topic-schedule-sy2627.fixture.json`, and `roster-server/grade-config.js` quarter windows, and dual-writes:
     - `data/lesson-schedule.json` (used by `apstat-park`, `dok/build_ladder.py`, `lib/effort-facts.js`, `scripts/build-ced-column-titles.mjs`).
     - `roster-server/data/lesson-schedule.json` (bundled with Railway to compute due dates, grades, and Schoology sync).
3. **Cache busting & GitHub Pages deploy:**
   - `node scripts/bump-build.mjs` updates `BUILD` in `sw.js:16`, `version.json:1`, and `?v=` stamps in `ap_stats_roadmap_square_mode.html` so returning browsers/PWAs fetch the new `js/desk-schedule.js`.
   - Pushing to `master` triggers `.github/workflows/pages.yml:37-42`, which uploads the entire repo root (`path: '.'`, no Jekyll via `.nojekyll`) directly to `https://robjohncolson.github.io/apstats-live-worksheet/`.

---

## Findings (A) — Inefficiencies Ranked by Impact

### 1. [HIGH] Heavy, Parser-Blocking Page Boot (~2.55 MB across 50+ requests)
- **Files & lines:** `ap_stats_roadmap_square_mode.html:11-1838` (1,828 lines of inline CSS), `L2683-5917` (49 external `<script>` tags: 48 blocking + 1 `type="module"` at `L2716`), `L2891` (`roadmap-data.json`, 74.5 KB).
- **Evidence:** The HTML alone is **336.0 KB (6,374 lines)** and loads **2,135.5 KB (~2.14 MB)** of unminified, parser-blocking JS before first interactive paint. Optional/modal apps and teacher-only bundles load eagerly for every student: `pico-home.js` (231.2 KB, `L2726`), `grade-engine.bundle.js` (224.9 KB, `L2696`), `classroom-board.js` (177.1 KB, `L2725`), `js/desk-study-break.js` (153.3 KB, `L5213`), `js/desk-flashcards.js` (146.1 KB, `L3988`), `js/desk-wallet.js` (135.5 KB, `L4809`), and teacher-only `js/desk-teacher-tools.js` (40.0 KB, `L4811`).
- **Duplicate QR libraries:** Both `vendor/qrcode-generator/qrcode-2.0.4.js` (55.4 KB, `L2717`, used only by `js/wallet-print-sheets.js:52`) and `lib/qrcode.min.js` (`L2722`, used by `ap_stats_roadmap_square_mode.html:4173,5776,5809,5822` and `js/desk-wallet.js:493`) are loaded synchronously on every boot.
- **Whole-repo Pages upload:** `.github/workflows/pages.yml:37-39` uploads `path: '.'` (~83 MB including PDFs, scratch `.codex-prompt-*.md`, `.session*.md`, `tests/`, and `roster-server/`) on every push to `master`.

### 2. [HIGH] Fragile Schedule Generation & Brittle Multi-File Update Chain
- **Files & lines:** `scripts/build-lesson-schedule-sy2627.mjs:63-134`, `L409-410`; `.github/workflows/ci.yml`; `tests/desk-b-work-days.test.js:102,106,113`; `tests/desk-e-pairing.test.js:90-91`; `tests/desk-grade-checkin.test.js:193`; `tests/test_schoology_components.py:244`; `tests/test_schoology_official.py:625`.
- **Evidence:**
  - `build-lesson-schedule-sy2627.mjs:63-134` concatenates `ap_stats_roadmap_square_mode.html` + all `js/desk-*.js` files into a giant string and uses **naive `{}`/`[]` brace-counting** (`fnBody`, `constArray`, `objBlock`, `litField`) + `new Function(...)` to run `generateSchedule`. Any brace inside a comment or string literal inside an extracted block can silently corrupt slicing or crash the build.
  - A single break-day change requires a 4-step manual chain: edit `js/desk-schedule.js` → run `build-lesson-schedule-sy2627.mjs` → manually update **5 test files** that pin exact derived Period E dates → run `bump-build.mjs`.
  - `.github/workflows/ci.yml` never runs `node scripts/build-lesson-schedule-sy2627.mjs --check`, allowing `js/desk-schedule.js` and the two JSON files to drift silently.
  - Two superseded footgun scripts remain in `scripts/`: `scripts/build-lesson-schedule.mjs:1-6` and `scripts/build-sy2627-schedule.mjs:1-6` (both warn that running them overwrites `lesson-schedule.json` with stale/estimated dates).

### 3. [MEDIUM-HIGH] Duplicated Schedule Data Per Period & Across Files
- **Files & lines:** `js/desk-schedule.js:218-289` (`SY2627_PACING_B`) vs `js/desk-schedule.js:291-362` (`SY2627_PACING_E`); `data/lesson-schedule.json` vs `roster-server/data/lesson-schedule.json` (1,166 lines each); `js/desk-schedule.js:484` (`VIDEO_MINUTES` generated copy of `data/video-minutes.json`).
- **Evidence:** `SY2627_PACING_B` and `SY2627_PACING_E` are **100% byte-for-byte identical** (70 lesson objects duplicated across 144 lines). Both `lesson-schedule.json` files are byte-identical committed copies kept in sync only by re-running the build script.

### 4. [MEDIUM] Hard-Coded 0-Based Month Dates & Split Calendar Ownership
- **Files & lines:** `js/desk-schedule.js:2` (`let EX_DT=new Date(2026,4,7)` — stale SY25-26 exam date), `js/desk-schedule.js:376-418` (`SCHEDULE_DEFS["SY26-27"]`), `roster-server/grade-config.js:142-148` (quarter boundaries).
- **Evidence:** Every date in `SCHEDULE_DEFS["SY26-27"]` uses 0-based JS month arrays (`[2026, 10, 25]` = Nov 25, `[2026, 8, 2]` = Sep 2), making manual edits prone to off-by-one month errors. Meanwhile, quarter windows (`Q1`-`Q4`) live separately as ISO strings in `roster-server/grade-config.js:142-148`.

### 5. [MEDIUM] Redundant 5-Pass Schedule Computation & Confusing UI/Period Behavior
- **Files & lines:** `js/desk-schedule.js:498-512,531`; `js/desk-calendar.js:16-18,584-588`; `ap_stats_roadmap_square_mode.html:1952-1957,3690-3691,6119-6126`.
- **Evidence:**
  - When both B and E have breaks (`js/desk-schedule.js:498-512`), `generateSchedule()` runs **5 passes** (`outer` → `runB` → `ref` + `runE` → `ref` again, duplicating the reference pass) with an `O(N²)` `ref.find(...)` inside the day loop (`L531`).
  - Switching periods via `setP(p)` (`js/desk-calendar.js:16-18`) unconditionally calls `loadSupabaseOverlay(p).then(() => { rCal(); rProg(); })` even when `schoologyCourse` is `null` (unlike `loadYear()` at `js/desk-schedule.js:626`), causing redundant network/re-render work.
  - `updateInfoBar()` (`ap_stats_roadmap_square_mode.html:3690-3691`) writes `"{cnt} Sessions"` to `#ft`, which `rCD()` (`js/desk-calendar.js:588`) immediately overwrites with `"{sd} School Days Remaining"`.
  - The View menu (`ap_stats_roadmap_square_mode.html:1952-1957`) mixes a permanently disabled `"Full Year 2026–27"` row, a joke `"by Icon"` dialog, and two nearly identical items (`"Pico Desk Preview…"` vs `"Pico Desk…"`).
  - If a user is signed in as a student, `?period=B` / `?period=E` in the URL is silently ignored (`ap_stats_roadmap_square_mode.html:6119-6126`) with no indicator.

### 6. [LOW-MEDIUM] Dead Code & Retired Scaffolding
- **Files & lines:**
  - `ap_stats_roadmap_square_mode.html:3682-3683` & `js/desk-schedule.js:608-609`: `loadScheduleEdits` / `applyEdits` read `localStorage['ap-roadmap-edits-*']`, which **zero files ever write to**.
  - `js/desk-schedule.js:5-6`: `SCHOOLOGY_COURSE_B = '7945275782'` and `SCHOOLOGY_COURSE_E = '7945275798'` (stale SY25-26 IDs immediately cleared by `loadYear()` at `L615-616`).
  - `js/desk-schedule.js:382,392`: `doubleDay: null` / `doubleDay: 3` is never read by `generateSchedule()` (which hardcodes `dow === 3` at `L574`).
  - `js/desk-schedule.js:425,606`: `_legacyS: null` leftover from retired calendars.
  - `js/desk-schedule.js:430-436,443`, `js/desk-calendar.js:54,79,105,621`, `ap_stats_roadmap_square_mode.html:3698,3700,5930`: `computeDefaultYear()` and `cYear === 'SY26-27'` checks are always true (only one year exists).
  - `ap_stats_roadmap_square_mode.html:5154`: `var _bootChime = null;` retired startup chime stub.

---

## Period E Date-Shift Table (B) — Wed 2026-11-25 Break Day

> **DECISION NEEDED #1:** Confirm that "Wednesday (this past week)" is **Wednesday, November 25, 2026** (currently an `earlyRelease` half day in `SCHEDULE_DEFS["SY26-27"]` holding Period E lesson `1.10 → 2.11 · The Normal Distribution`).
>
> **DECISION NEEDED #2 (Quarter-Boundary Flag):** Moving Period E back one class day shifts **`8.5` (CED 3.14)** from **Fri 2027-01-22** (last day of Q2 per `roster-server/grade-config.js:145`) to **Mon 2027-01-25** (first day of Q3). Because `v3LessonsByDate: true`, `8.5` will automatically count in Q3 for Period E unless you want a different rule. Please confirm this is OK.

- **Mechanism:** Adding `[2026, 10, 25]` to `SCHEDULE_DEFS["SY26-27"].periods.E.breakDays` (`js/desk-schedule.js:399`).
- **Period B impact:** **0 changes** (verified via `generateSchedule()` simulation; `without('E')` isolates Period B completely).
- **Period E items before 2026-11-25:** **0 changes** (`4.10+4.11` stays on Mon `2026-11-23`; Unit 2 Posters stay on `11/16, 11/18, 11/20`).
- **Period E auto-pairing impact:** **0 pairing changes** — all 4 upcoming pairs (`5.1+5.3`, `5.4+5.5`, `8.1+8.4`, `5.7+7.1`) stay intact and shift cleanly by **+1 Period E class day**.
- **AP Exam slack:** Period E finishes on **Fri 2027-04-02** (was Wed `2027-03-31`), leaving **+13 slack meetings** before the Tue `2027-05-11` AP Exam.
- **No-class days skipped automatically:** Weekends, Thanksgiving (`11/26–11/27`), Winter Recess (`12/24–01/01`), MLK Jr. Day (`01/18`), February Vacation (`02/15–02/19`), Good Friday (`03/26`).

| # | Topic / Tile ID | Lesson / Event | Old Date (Period E) | New Date (Period E) | Notes |
|---:|---|---|---|---|---|
| 1 | `1.10` | 1.10 → 2.11 · The Normal Distribution | 2026-11-25 (Wed) | 2026-11-30 (Mon) | Skips Thanksgiving `11/26–27`; `11/25` becomes `E-Break` |
| 2 | `5.2` | 5.2 → 2.11 · The Normal Distribution | 2026-11-30 (Mon) | 2026-12-02 (Wed) | |
| 3 | `5.1` | 5.1 → 2.12 · Sampling Distributions & the CLT | 2026-12-02 (Wed) | 2026-12-04 (Fri) | Paired `5.1+5.3` |
| 4 | `5.3` | 5.3 → 2.12 · Sampling Distributions & the CLT | 2026-12-02 (Wed) | 2026-12-04 (Fri) | Paired `5.1+5.3` |
| 5 | `U2-PC1` | Unit 2 Progress Check (Day 1) | 2026-12-04 (Fri) | 2026-12-07 (Mon) | |
| 6 | `U2-PC2` | Unit 2 Progress Check (Day 2) | 2026-12-07 (Mon) | 2026-12-09 (Wed) | |
| 7 | `5.4` | 5.4 → 3.1 · Estimators | 2026-12-09 (Wed) | 2026-12-11 (Fri) | Paired `5.4+5.5` |
| 8 | `5.5` | 5.5 → 3.2 · Sampling Distributions for Sample Proportions | 2026-12-09 (Wed) | 2026-12-11 (Fri) | Paired `5.4+5.5` |
| 9 | `6.1` | 6.1 → 3.3 · Constructing a CI for a Proportion | 2026-12-11 (Fri) | 2026-12-14 (Mon) | |
| 10 | `6.2` | 6.2 → 3.3 · Constructing a CI for a Proportion | 2026-12-14 (Mon) | 2026-12-16 (Wed) | |
| 11 | `6.3` | 6.3 → 3.4 · Justifying a Claim (CI, proportion) | 2026-12-16 (Wed) | 2026-12-18 (Fri) | |
| 12 | `6.4` | 6.4 → 3.5 · Setting Up a Test for a Proportion | 2026-12-18 (Fri) | 2026-12-21 (Mon) | |
| 13 | `6.5` | 6.5 → 3.6 · p-Values | 2026-12-21 (Mon) | 2026-12-23 (Wed) | |
| 14 | `6.6` | 6.6 → 3.7 · Carrying Out a Test for a Proportion | 2026-12-23 (Wed) | 2027-01-04 (Mon) | Skips Winter Recess `12/24–01/01` |
| 15 | `6.7` | 6.7 → 3.8 · Potential Errors When Performing Tests | 2027-01-04 (Mon) | 2027-01-06 (Wed) | |
| 16 | `5.6` | 5.6 → 3.9 · Sampling Distributions (difference of proportions) | 2027-01-06 (Wed) | 2027-01-08 (Fri) | |
| 17 | `6.8` | 6.8 → 3.10 · CI (difference of two proportions) | 2027-01-08 (Fri) | 2027-01-11 (Mon) | |
| 18 | `6.9` | 6.9 → 3.11 · Justifying a Claim (CI, 2 proportions) | 2027-01-11 (Mon) | 2027-01-13 (Wed) | |
| 19 | `6.10` | 6.10 → 3.12 · Setting Up a Test (difference of two proportions) | 2027-01-13 (Wed) | 2027-01-15 (Fri) | |
| 20 | `6.11` | 6.11 → 3.13 · Carrying Out a Test (difference of two proportions) | 2027-01-15 (Fri) | 2027-01-20 (Wed) | Skips MLK Jr. Day `01/18` |
| 21 | `8.1` | 8.1 → 3.14 · Setting Up a Chi-Square Test (homogeneity/independence) | 2027-01-20 (Wed) | 2027-01-22 (Fri) | Paired `8.1+8.4` |
| 22 | `8.4` | 8.4 → 3.14 · Setting Up a Chi-Square Test (homogeneity/independence) | 2027-01-20 (Wed) | 2027-01-22 (Fri) | Paired `8.1+8.4` |
| 23 | `8.5` | 8.5 → 3.14 · Setting Up a Chi-Square Test (homogeneity/independence) | 2027-01-22 (Fri) | 2027-01-25 (Mon) | **Crosses Q2 → Q3** (`DECISION NEEDED #2`) |
| 24 | `8.6` | 8.6 → 3.15 · Carrying Out a Chi-Square Test (homogeneity/independence) | 2027-01-25 (Mon) | 2027-01-27 (Wed) | |
| 25 | `U3-PC1` | Unit 3 Progress Check (Day 1) | 2027-01-27 (Wed) | 2027-01-29 (Fri) | |
| 26 | `U3-PC2` | Unit 3 Progress Check (Day 2) | 2027-01-29 (Fri) | 2027-02-01 (Mon) | |
| 27 | `5.7` | 5.7 → 4.1 · Sampling Distributions for Sample Means | 2027-02-01 (Mon) | 2027-02-03 (Wed) | Paired `5.7+7.1` |
| 28 | `7.1` | 7.1 → 4.2 · Constructing a CI for a Mean or Mean Difference | 2027-02-01 (Mon) | 2027-02-03 (Wed) | Paired `5.7+7.1` |
| 29 | `7.2` | 7.2 → 4.2 · Constructing a CI for a Mean or Mean Difference | 2027-02-03 (Wed) | 2027-02-05 (Fri) | |
| 30 | `7.3` | 7.3 → 4.3 · Justifying a Claim (CI, mean/mean difference) | 2027-02-05 (Fri) | 2027-02-08 (Mon) | |
| 31 | `7.4` | 7.4 → 4.4 · Setting Up a Test for a Mean or Mean Difference | 2027-02-08 (Mon) | 2027-02-10 (Wed) | |
| 32 | `7.5` | 7.5 → 4.5 · Carrying Out a Test for a Mean or Mean Difference | 2027-02-10 (Wed) | 2027-02-12 (Fri) | |
| 33 | `5.8` | 5.8 → 4.6 · Sampling Distributions (difference of two means) | 2027-02-12 (Fri) | 2027-02-22 (Mon) | Skips Feb Vacation `02/15–19` |
| 34 | `7.6` | 7.6 → 4.7 · CI (difference of two means) | 2027-02-22 (Mon) | 2027-02-24 (Wed) | |
| 35 | `7.7` | 7.7 → 4.8 · Justifying a Claim (CI, 2 means) | 2027-02-24 (Wed) | 2027-02-26 (Fri) | |
| 36 | `7.8` | 7.8 → 4.9 · Setting Up a Test (difference of two means) | 2027-02-26 (Fri) | 2027-03-01 (Mon) | |
| 37 | `7.9` | 7.9 → 4.10 · Carrying Out a Test (difference of two means) | 2027-03-01 (Mon) | 2027-03-03 (Wed) | |
| 38 | `U4-PC1` | Unit 4 Progress Check (Day 1) | 2027-03-03 (Wed) | 2027-03-05 (Fri) | |
| 39 | `U4-PC2` | Unit 4 Progress Check (Day 2) | 2027-03-05 (Fri) | 2027-03-08 (Mon) | |
| 40 | `2.4` | 2.4 → 5.1 · Graphical Representations (two quantitative variables) | 2027-03-08 (Mon) | 2027-03-10 (Wed) | |
| 41 | `2.5` | 2.5 → 5.2 · Correlation | 2027-03-10 (Wed) | 2027-03-12 (Fri) | |
| 42 | `2.6` | 2.6 → 5.3 · Linear Regression Models | 2027-03-12 (Fri) | 2027-03-15 (Mon) | |
| 43 | `2.7` | 2.7 → 5.4 · Residuals | 2027-03-15 (Mon) | 2027-03-17 (Wed) | |
| 44 | `2.8` | 2.8 → 5.5 · Least-Squares Regression | 2027-03-17 (Wed) | 2027-03-19 (Fri) | |
| 45 | `U5-PC1` | Unit 5 Progress Check (Day 1) | 2027-03-19 (Fri) | 2027-03-22 (Mon) | |
| 46 | `U5-PC2` | Unit 5 Progress Check (Day 2) | 2027-03-22 (Mon) | 2027-03-24 (Wed) | |
| 47 | `review` | Review: Units 1-2 | 2027-03-24 (Wed) | 2027-03-29 (Mon) | Skips Good Friday `03/26` |
| 48 | `review` | Review: Units 3-4 | 2027-03-29 (Mon) | 2027-03-31 (Wed) | |
| 49 | `review` | Review: Unit 5 + FRQ Practice | 2027-03-31 (Wed) | 2027-04-02 (Fri) | |

---

## Recommendation (C) — Simpler Future Schedule Workflow

**Pick: One canonical ISO-date calendar config file (`data/schedule-config.json`) + a dry-run-by-default CLI wrapper (`scripts/schedule-skip.mjs`) backed by a shared generator module (`lib/schedule-engine.js`).**

**Why this beats a standalone "re-flow static dates" script:**
1. **Fits how The Desk already works — without the scraping hack:** The Desk already calculates every date from `daysOff` + per-period `breakDays`/`posterDays` + pacing. Extracting that config into `data/schedule-config.json` with readable ISO dates (`"2026-11-25"` instead of `[2026, 10, 25]`) and one shared `pacing` array eliminates the 144-line `SY2627_PACING_B/E` duplication, eliminates 0-based month typos, and eliminates the fragile brace-counting `new Function()` scraper in `scripts/build-lesson-schedule-sy2627.mjs`.
2. **Idempotent & self-documenting:** Adding a cancellation is a single declarative entry (`{ "date": "2026-11-25", "reason": "Half day — assembly & pep rally" }`). Running the command twice can never accidentally double-shift dates, and reverting a change is deleting one line.
3. **One command with diff preview + full sync:** Running `node scripts/schedule-skip.mjs E 2026-11-25 --reason "Half day assembly"` previews the exact before/after table (highlighting any pairing changes or quarter-boundary crossings) without writing; adding `--apply` updates `data/schedule-config.json`, regenerates both `lesson-schedule.json` copies, and runs `bump-build.mjs` in one shot.
4. **Stop breaking 5 tests per snow day:** Converting the 5 date-pinned tests to invariant tests (no closures, Period B isolation, exam slack, monotonicity) + adding `build-lesson-schedule-sy2627.mjs --check` to `.github/workflows/ci.yml` keeps CI green and drift-free automatically.

> **DECISION NEEDED #3:** Do you want to execute **Phase 1 only** (Steps 1–3: the immediate Period E date shift + build/cache bump) first, or approve **Phase 1 + Phase 2** (Steps 4–7: `data/schedule-config.json` + `schedule-skip.mjs` + Desk cleanup) together?
>
> **DECISION NEEDED #4:** For the 5 date-pinned tests (`tests/desk-b-work-days.test.js`, `tests/desk-e-pairing.test.js`, `tests/desk-grade-checkin.test.js`, `tests/test_schoology_components.py`, `tests/test_schoology_official.py`), should we update the pinned Period E dates in Step 2 and convert them to invariant checks in Step 5, or keep exact date assertions?
>
> **DECISION NEEDED #5:** Because `roster-server/data/lesson-schedule.json` updates Period E due dates (e.g. `PC:U2` moves `2026-12-07` → `2026-12-09`), confirm whether you will trigger Railway redeploy / Schoology sync after approving the commit.

---

## Numbered Implementation Steps

### Phase 1 — Immediate Period E Date Shift (Wed 2026-11-25)

#### Step 1: Add Wed 2026-11-25 to Period E `breakDays` and regenerate schedule JSONs
- **Files:**
  - `js/desk-schedule.js` (line 399)
  - `data/lesson-schedule.json` (regenerated)
  - `roster-server/data/lesson-schedule.json` (regenerated)
- **Changes:**
  - Add `[2026,10,25]` to `SCHEDULE_DEFS["SY26-27"].periods.E.breakDays` with a brief comment (`// Wed 2026-11-25: half day assembly & pep rally, no Period E lesson`).
  - Run `node scripts/build-lesson-schedule-sy2627.mjs` to regenerate both `data/lesson-schedule.json` and `roster-server/data/lesson-schedule.json`.
- **How to verify:**
  - Run `node scripts/build-lesson-schedule-sy2627.mjs --check` (must exit 0 and print `slack before exam B +26 / E +13 meetings`, `E last: 2027-04-02 review`, `U2 PC E 2026-12-07/2026-12-09`).
  - Run `git diff data/lesson-schedule.json` and confirm **0 Period B dates changed**, **0 Period E dates before `2026-11-25` changed**, and all 49 Period E items match Section B above.
  - Serve repo locally (e.g., `python3 -m http.server 8000`) and open:
    - `http://localhost:8000/ap_stats_roadmap_square_mode.html?year=SY26-27&period=B` — verify Wed `11/25` is unchanged (non-meeting day for B) and `11/24` / `11/30` / `U2-PC1` (`12/03`) / `U2-PC2` (`12/04`) match before.
    - `http://localhost:8000/ap_stats_roadmap_square_mode.html?year=SY26-27&period=E` — verify Wed `11/25` renders as `Break Day`, Mon `11/30` is `1.10 → 2.11`, `U2-PC1`/`U2-PC2` are `12/07` & `12/09`, and final review is `2027-04-02`.
- **Rollback:** `git checkout -- js/desk-schedule.js data/lesson-schedule.json roster-server/data/lesson-schedule.json`.

#### Step 2: Update date-pinned tests affected by the Period E shift
- **Files:**
  - `tests/desk-b-work-days.test.js` (`L102, L106, L113`)
  - `tests/desk-e-pairing.test.js` (`L90-91`)
  - `tests/desk-grade-checkin.test.js` (`L193`)
  - `tests/test_schoology_components.py` (`L244`)
  - `tests/test_schoology_official.py` (`L625`)
- **Changes:**
  - Update Period E `breakDays` expectation to `['2026-10-21','2026-11-13','2026-11-25']`, Period E PC Day 2 dates to `['2026-10-19','2026-12-09','2027-02-01','2027-03-08','2027-03-24']`, and Period E final review date to `'2027-04-02'`.
- **How to verify:**
  - Run `npx vitest run tests/desk-b-work-days.test.js tests/desk-e-pairing.test.js tests/desk-grade-checkin.test.js` and `python3 -m unittest tests/test_schoology_components.py tests/test_schoology_official.py`.
  - Re-verify `ap_stats_roadmap_square_mode.html?year=SY26-27&period=B` and `?year=SY26-27&period=E` in a browser (no console errors).
- **Rollback:** `git checkout -- tests/desk-b-work-days.test.js tests/desk-e-pairing.test.js tests/desk-grade-checkin.test.js tests/test_schoology_components.py tests/test_schoology_official.py`.

#### Step 3: Bump PWA/cache build stamp so live students get the new schedule
- **Files:**
  - `sw.js` (`L16`)
  - `version.json` (`L1`)
  - `ap_stats_roadmap_square_mode.html` (`?v=` query stamps and `APP_BUILD` at `L6210`)
- **Changes:**
  - Run `node scripts/bump-build.mjs`.
- **How to verify:**
  - Confirm `git diff sw.js version.json ap_stats_roadmap_square_mode.html` updates only the build stamp.
  - Hard-reload `ap_stats_roadmap_square_mode.html?year=SY26-27&period=B` and `?period=E` and verify Network tab loads `js/desk-schedule.js?v=<new-stamp>` with HTTP 200.
- **Rollback:** `git checkout -- sw.js version.json ap_stats_roadmap_square_mode.html`.

---

### Phase 2 — Schedule Workflow & Desk Efficiency Cleanup (Pending `DECISION NEEDED #3`)

#### Step 4: Extract canonical `data/schedule-config.json` + shared `lib/schedule-engine.js` and deduplicate `SY2627_PACING`
- **Files:**
  - New: `data/schedule-config.json` (ISO dates, single shared `pacing` array, per-period rules/breaks/posterDays)
  - New: `lib/schedule-engine.js` (pure UMD/global+ESM `generateSchedule` with single-pass cached `ref` instead of 5-pass recursion + `O(N²)` `.find()`)
  - Modified: `js/desk-schedule.js`, `scripts/build-lesson-schedule-sy2627.mjs`, `ap_stats_roadmap_square_mode.html`
- **Changes:**
  - Move `SCHEDULE_DEFS["SY26-27"]` + one shared `SY2627_PACING` list into `data/schedule-config.json` using `"YYYY-MM-DD"` dates.
  - Replace the brace-counting scraper + `new Function()` in `scripts/build-lesson-schedule-sy2627.mjs` with direct imports of `data/schedule-config.json` and `lib/schedule-engine.js`.
  - Keep `data/lesson-schedule.json` and `roster-server/data/lesson-schedule.json` output byte-identical to Step 1.
- **How to verify:**
  - Run `node scripts/build-lesson-schedule-sy2627.mjs --check` (0 diff against Step 1 JSON output).
  - Run `npm run test:quick` and check both `?year=SY26-27&period=B` and `?year=SY26-27&period=E` visually in browser.
- **Rollback:** `git checkout -- js/desk-schedule.js scripts/build-lesson-schedule-sy2627.mjs ap_stats_roadmap_square_mode.html && rm -f data/schedule-config.json lib/schedule-engine.js`.

#### Step 5: Add `scripts/schedule-skip.mjs` (dry-run diff + `--apply`) and add `--check` to CI
- **Files:**
  - New: `scripts/schedule-skip.mjs`
  - Modified: `package.json` (add `"schedule:skip"` and `"schedule:check"` scripts), `.github/workflows/ci.yml` (add `npm run schedule:check` step), and archive superseded `scripts/build-lesson-schedule.mjs` + `scripts/build-sy2627-schedule.mjs` into `scripts/schedule-archive/`.
  - Optional (per `DECISION NEEDED #4`): Convert the 5 date-pinned tests to invariant assertions.
- **Changes:**
  - `node scripts/schedule-skip.mjs <B|E> <YYYY-MM-DD> [--reason "..."] [--apply]` validates the date is a meeting day, prints the before/after moved-items table + quarter-boundary warnings + exam slack, and only writes (`data/schedule-config.json`, both `lesson-schedule.json` copies, and `bump-build.mjs`) when `--apply` is passed.
- **How to verify:**
  - Run `node scripts/schedule-skip.mjs E 2026-12-09 --reason "dry-run test"` (without `--apply`) and verify it prints the diff table and leaves `git status` clean.
  - Run `npm run schedule:check` and check `?year=SY26-27&period=B` and `?year=SY26-27&period=E`.
- **Rollback:** `git checkout -- package.json .github/workflows/ci.yml && git mv scripts/schedule-archive/build-lesson-schedule.mjs scripts/ && git mv scripts/schedule-archive/build-sy2627-schedule.mjs scripts/ && rm -f scripts/schedule-skip.mjs`.

#### Step 6: Remove dead schedule code and fix `setP` / `#ft` UI quirks
- **Files:**
  - `js/desk-schedule.js` (`L2, L5-6, L382, L392, L425, L606-609`)
  - `js/desk-calendar.js` (`L16-18`)
  - `ap_stats_roadmap_square_mode.html` (`L1952-1957, L3682-3683, L3690-3691, L5154`)
- **Changes:**
  - Remove dead `loadScheduleEdits`/`applyEdits`, `_legacyS`, stale SY25-26 `EX_DT`/`SCHOOLOGY_COURSE_*` defaults, unused `doubleDay`, and `_bootChime`.
  - Guard `loadSupabaseOverlay(p)` in `setP(p)` (`js/desk-calendar.js:18`) with `if (def.periods[p]?.schoologyCourse)` to match `loadYear()`.
  - Remove the immediately-overwritten `#ft` write in `updateInfoBar()`, and tidy the View menu labels.
- **How to verify:**
  - Run `npm run test:quick`.
  - Open `?year=SY26-27&period=B` and `?year=SY26-27&period=E`, toggle between Period B and E as teacher, verify 0 console errors and 0 redundant Supabase overlay calls.
- **Rollback:** `git checkout -- js/desk-schedule.js js/desk-calendar.js ap_stats_roadmap_square_mode.html`.

#### Step 7: Reduce initial load weight (lazy-load optional modals & consolidate QR library)
- **Files:**
  - `ap_stats_roadmap_square_mode.html` (`L2717, L2722, L3988, L4809, L4811, L5213`)
  - `js/wallet-print-sheets.js` (if consolidating QR libs)
- **Changes:**
  - Lazy-load heavy on-demand modules (`js/desk-study-break.js` 153 KB, `js/desk-flashcards.js` 146 KB, `js/desk-wallet.js` 136 KB, `js/desk-teacher-tools.js` 40 KB) on first open / teacher role rather than parser-blocking at boot, and remove one of the two duplicate QR libraries.
- **How to verify:**
  - Check DevTools Network tab on `?year=SY26-27&period=B` and `?year=SY26-27&period=E` (verify initial JS bytes drop by >500 KB, calendar renders cleanly, and opening Flashcards, Wallet, Study Break, and Teacher Tools still works).
  - Run `npm test` and `npm run typecheck`.
- **Rollback:** `git checkout -- ap_stats_roadmap_square_mode.html js/wallet-print-sheets.js`.

## Executor Guardrails (added by Dev before implementation)

- Decisions: #1 confirmed by Robert (Wed 2026-11-25). #2 accepted (8.5 crosses Q2 to Q3; flagged in report). #3 Phase 1 + Phase 2, EXCEPT Step 7 (lazy-loading), which is deferred as too risky to ship unattended on the live student site. #4 update pinned dates in Step 2; leave exact-date assertions (no invariant conversion). #5 Railway redeploy / Schoology sync is NOT triggered by this work.
- Do NOT edit anything under .github/workflows/ (so the `ci.yml` part of Step 5 is skipped). Do not touch scripts/weekly-dok.mjs, tools/weekly-dok-*, tools/weekly_dok.ps1, data/misconceptions*.json.
- Period B rendered/derived schedule must stay byte-identical. No Period E item before 2026-11-25 may move.
- One step at a time; stop after each step.

- Execution note: Phase 1 (Steps 1-3) implemented and verified. Phase 2 (Steps 4-7) deferred pending DECISION NEEDED #3; a Step 4 attempt touched 12 files incl. sw.js and the browser boot path and was reverted (patch kept outside the repo).
