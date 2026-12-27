// netlify/functions/odds-kick.js — odds-kick-2026-12-27b
//
// Netlify scheduled function. Every 10 minutes it checks whether an odds
// capture is due and, if so, starts the GitHub "Odds snapshot" workflow
// directly (workflow_dispatch).
//
// Why this exists: GitHub's own scheduler is best-effort and on this repo it
// fires the hourly odds cron only every 3–6 hours. On GW8 (deadline 23 Oct
// 17:30 UTC) not one run landed in the 55–175 min late band, so there was no
// late capture. A manual dispatch is not throttled the way scheduled runs are.
//
// It only dispatches when it matters — one of these windows is open and its
// file is not in the repo yet:
//   early      22–26h before the deadline      gw-N-early.json
//   late       55–175m before the deadline     gw-N-late.json
//   deadline   3–25m before the deadline       gw-N-deadline.json
//   evening    21:00–21:25 Nassau, night before a morning deadline
//                                               gw-N-evening.json
//   kickoff    45–70m before each kickoff      gw-N-ko-YYYYMMDDTHHMMZ.json
// Since 2026-12-27a it also starts the "FPL snapshot" workflow, for the same
// reason: its pre-deadline window is 150 minutes and GitHub's cron often misses
// it. Dispatched 5-148m before the deadline while either file is missing:
//   history/fpl/<season>/pre/gw-N.json and pred/gw-N.json
// 27b: a file taken before the 150m window (a manual test) counts as missing.
// Everything else is a no-op, so the Actions tab only gets a run when a capture
// is actually due, and it stops as soon as the file lands. One dispatch covers
// everything due on that tick: the script captures every open window itself.
//
// Preview is left to GitHub's hourly cron on purpose. Its band is ten days
// wide and it often writes nothing (odds not listed yet), so kicking it every
// 10 minutes would mean hundreds of runs and wasted Odds API credits.
//
// The dispatched run re-checks the clock and the files itself
// (odds-snapshot.mjs pre), so a stale decision here can never cause a bad
// write. Worst case is one wasted run.
//
// SETUP (Netlify env var, never committed):
//   GH_DISPATCH_TOKEN  fine-grained GitHub token, repository frendod/Fpl only,
//                      permissions: Actions = Read and write, Contents = Read.

const BUILD = 'odds-kick-2026-12-27b';

const OWNER = 'frendod';
const REPO = 'Fpl';
const WORKFLOW = 'odds-snapshot.yml';
const BRANCH = 'main';

// Must stay inside the bands in odds-snapshot.mjs. Trimmed 2 minutes each
// side so a run that takes a little while to start still lands inside the
// script's band.
const DEADLINE_BANDS = [
  { point: 'early',    minMins: 22 * 60 + 2, maxMins: 26 * 60 - 2 },
  { point: 'late',     minMins: 57,          maxMins: 173 },
  { point: 'deadline', minMins: 5,           maxMins: 23 },
];
// Inside fpl-snapshot.yml's --within 150.
const FPL_WORKFLOW = 'fpl-snapshot.yml';
const FPL_BAND = { minMins: 5, maxMins: 148 };
const KICKOFF_BAND = { minMins: 47, maxMins: 68 };

// Same rule as odds-snapshot.mjs EVENING: 9pm Nassau the night before any
// deadline that falls before noon Nassau. Window trimmed to 25 minutes so the
// dispatched run still lands inside the script's 30.
const EVENING = { tz: 'America/Nassau', hour: 21, windowMins: 25, onlyIfDeadlineBeforeHour: 12 };
function tzParts(date, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(date).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute };
}
function zonedToUtc(y, m, d, h, mi, tz) {
  const want = Date.UTC(y, m - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 2; i++) {
    const p = tzParts(new Date(t), tz);
    t += want - Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
  }
  return new Date(t);
}
function inEveningWindow(deadlineIso, now = new Date()) {
  const p = tzParts(new Date(deadlineIso), EVENING.tz);
  if (p.h >= EVENING.onlyIfDeadlineBeforeHour) return false;
  const start = zonedToUtc(p.y, p.m, p.d - 1, EVENING.hour, 0, EVENING.tz);
  return now >= start && now < new Date(start.getTime() + EVENING.windowMins * 60000);
}

const FPL = 'https://fantasy.premierleague.com/api/';
const FPL_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
              + '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  accept: 'application/json',
};

function currentSeason(d = new Date()) {
  const y = d.getUTCFullYear();
  const start = d.getUTCMonth() >= 6 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

// Same naming as odds-snapshot.mjs koTag().
function koTag(iso) {
  return new Date(iso).toISOString().replace(/[-:]/g, '').slice(0, 13) + 'Z';
}

const minsUntil = iso => Math.round((new Date(iso) - Date.now()) / 60000);

async function fpl(path) {
  const r = await fetch(FPL + path, { headers: FPL_HEADERS });
  if (!r.ok) throw new Error(`FPL ${r.status} for ${path}`);
  return r.json();
}

function gh(path, token, init = {}) {
  return fetch(`https://api.github.com/repos/${OWNER}/${REPO}/${path}`, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': BUILD,
      ...(init.headers || {}),
    },
  });
}

async function dispatch(workflow, what, token, log) {
  const res = await gh(`actions/workflows/${workflow}/dispatches`, token, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ref: BRANCH }),
  });
  if (res.status === 204) log(`dispatched ${workflow} for: ${what}`);
  else log(`dispatch FAILED ${res.status} (${workflow}) for: ${what} — ${await res.text()}`);
}

// Pre-deadline FPL state and predictions. Neither can be backfilled.
async function kickFplSnapshot(next, season, token, log) {
  if (!next || !next.deadline_time) return;
  const m = minsUntil(next.deadline_time);
  if (m < FPL_BAND.minMins || m > FPL_BAND.maxMins) return;
  const missing = [];
  for (const kind of ['pre', 'pred']) {
    const r = await gh(`contents/history/fpl/${season}/${kind}/gw-${next.id}.json?ref=${BRANCH}`, token,
      { method: 'GET', headers: { accept: 'application/vnd.github.raw+json' } });
    let ok = false;
    if (r.status === 200) {
      try { const b = (await r.json()).minutesBeforeDeadline; ok = b >= 0 && b <= 150; } catch { /* unreadable = missing */ }
    }
    if (!ok) missing.push(kind);
  }
  if (!missing.length) { log(`GW${next.id} FPL snapshot: already captured`); return; }
  await dispatch(FPL_WORKFLOW, `GW${next.id} ${missing.join(' + ')} (${m}m to deadline)`, token, log);
}

export default async () => {
  const log = (...a) => console.log(`[${BUILD}]`, ...a);
  const token = process.env.GH_DISPATCH_TOKEN;
  if (!token) { log('GH_DISPATCH_TOKEN not set, doing nothing'); return; }

  let events;
  try { events = (await fpl('bootstrap-static/')).events || []; }
  catch (err) { log('FPL fetch failed:', err.message); return; }

  const season = currentSeason();
  const due = [];   // { label, file }

  // 1. Deadline-relative windows, against the next gameweek.
  const next = events.find(e => e.is_next) || events.find(e => !e.finished);
  try { await kickFplSnapshot(next, season, token, log); }
  catch (err) { log('FPL snapshot kick failed:', err.message); }   // never block odds
  if (next && next.deadline_time) {
    const m = minsUntil(next.deadline_time);
    if (inEveningWindow(next.deadline_time)) {
      due.push({ label: `GW${next.id} evening (${m}m to deadline)`, file: `gw-${next.id}-evening.json` });
    }
    const band = DEADLINE_BANDS.find(b => m >= b.minMins && m <= b.maxMins);
    if (band) due.push({ label: `GW${next.id} ${band.point} (${m}m to deadline)`, file: `gw-${next.id}-${band.point}.json` });
  }

  // 2. Kickoff windows, against the gameweek being played (and next, for the
  //    minutes either side of a deadline when the flags may lag).
  const gws = [events.find(e => e.is_current), next]
    .filter((e, i, a) => e && a.findIndex(x => x && x.id === e.id) === i);
  for (const ev of gws) {
    let fixtures;
    try { fixtures = await fpl(`fixtures/?event=${ev.id}`); }
    catch (err) { log(`GW${ev.id} fixtures fetch failed:`, err.message); continue; }
    const slots = new Set();
    for (const f of fixtures) {
      if (!f.kickoff_time || f.started || f.finished) continue;
      const m = minsUntil(f.kickoff_time);
      if (m >= KICKOFF_BAND.minMins && m <= KICKOFF_BAND.maxMins) slots.add(f.kickoff_time);
    }
    for (const ko of slots) {
      due.push({ label: `GW${ev.id} kickoff ${ko} (${minsUntil(ko)}m to KO)`, file: `gw-${ev.id}-ko-${koTag(ko)}.json` });
    }
  }

  if (!due.length) {
    const m = next && next.deadline_time ? minsUntil(next.deadline_time) : '?';
    log(`GW${next ? next.id : '?'}: ${m}m to deadline, no window open — idle`);
    return;
  }

  // 3. Drop anything already captured. Contents API, not raw.githubusercontent
  //    (that is CDN-cached for minutes).
  const missing = [];
  for (const d of due) {
    const r = await gh(`contents/history/odds/${season}/pre/${d.file}?ref=${BRANCH}`, token, { method: 'GET' });
    if (r.status === 200) { log(`${d.label}: already captured`); continue; }
    if (r.status !== 404) log(`${d.label}: file check returned ${r.status}, treating as missing`);
    missing.push(d);
  }
  if (!missing.length) { log('everything due is captured — idle'); return; }

  // 4. One dispatch covers all of them. No inputs: the script reads the clock
  //    and claims every open window itself.
  await dispatch(WORKFLOW, missing.map(d => d.label).join('; '), token, log);
};

export const config = { schedule: '*/10 * * * *' };
