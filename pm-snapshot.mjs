#!/usr/bin/env node
/* pm-snapshot.mjs — pm-2026-12-15c
 *
 * Captures Polymarket and Kalshi Premier League match prices into
 * history/odds/<season>/pm/, at exactly the same capture points as the
 * bookmaker odds in history/odds/<season>/pre/.
 *
 * WHY A SEPARATE SCRIPT
 *
 * odds-api.io carries both exchanges, but our key has two bookmaker slots and
 * Bet365 + Unibet need them for player props. Both exchanges publish a free,
 * keyless read API, so this goes to them directly and costs no slot and no
 * credit.
 *
 * WHAT THESE MARKETS ARE GOOD FOR
 *
 * Match-level only: home / draw / away, plus whatever spreads and totals are
 * listed. No anytime scorer, no clean sheet. They are a second, low-margin,
 * order-book read on the 1X2 — a cross-check on the devigged bookmaker price
 * and an independent signal of movement. Not a replacement for Bet365.
 *
 * WHEN IT CAPTURES: MIRROR, NOT ITS OWN CLOCK
 *
 * odds-snapshot.mjs already owns the schedule (preview / early / late /
 * deadline / evening / kickoff), and odds-kick.js dispatches the workflow
 * around it. Copying those bands here would mean two copies to keep in step.
 * Instead, `mirror` runs in the same job straight after odds-snapshot, asks
 * git which files that run just wrote under pre/, and writes a pm/ file with
 * the SAME NAME and the SAME FIXTURES for each. So a pm capture exists exactly
 * when a bookmaker capture does, and the two can be paired by filename.
 *
 * Cost of that choice: if odds-snapshot writes nothing (key broken, books not
 * open), pm writes nothing either. `now` exists for that case.
 *
 * WHAT IS STORED
 *
 * The matched events as the exchanges served them, minus bulky text fields
 * (rules, descriptions, images) that carry no price. Everything else is kept
 * — reparsing is free, refetching is impossible. A small `summary` block of
 * bid / ask / mid and normalised probabilities is added for convenience; it is
 * DERIVED, and the raw block stays authoritative.
 *
 * THE JOIN
 *
 * Same problem as odds-snapshot: no shared IDs, different club names.
 * Polymarket writes "Tottenham Hotspur FC", Kalshi writes its own short forms.
 * The join is on the UNORDERED club pair plus kickoff within 36h, and home /
 * away come from FPL, never from the exchange's title order. Each outcome
 * market is mapped to a club by its own label, so a title written "A at B"
 * cannot flip a price onto the wrong side. Unmatched fixtures and unmatched
 * club names are reported loudly and recorded in the file.
 *
 * POLYMARKET SIDE EVENTS (pm-2026-12-15b)
 *
 * Bigger matches also get separate events titled "A FC vs. B FC - Exact
 * Score", "- Halftime Result", "- First Team to Score", "- Total Corners",
 * "- More Markets". 15a read "B FC - Exact Score" as a club name and dropped
 * them. They are now attached to their match under polymarket.extras, keyed
 * by suffix, with each market trimmed to identity, price and volume fields so
 * the files stay small. The summary still comes from the main event only.
 *
 * COMPACT EXTRAS (pm-2026-12-15c)
 *
 * 15b kept ~1,100 side-event markets per capture as objects, ~500 bytes each,
 * mostly IDs: 747KB a file, ~300MB a season. Each extra market is now one row
 * in the order given by the file's top-level `extrasCols`. The IDs dropped
 * are recoverable later from each extra event's slug, which is kept. The
 * main match event and Kalshi are stored as before.
 *
 * Commands:
 *   node pm-snapshot.mjs probe              fetch both, show the join for the next GW, write _probe/
 *   node pm-snapshot.mjs mirror             pair every file odds-snapshot wrote this run
 *   node pm-snapshot.mjs now [--gw N] [--tag T]
 *                                           capture a whole gameweek now (default next GW, tag adhoc)
 *
 * Flags:
 *   --out <dir>      root output dir (default ./history/odds)
 *   --season <s>     season folder (default derived from date)
 *   --only <src>     polymarket | kalshi (default both)
 *   --force          overwrite existing pm files
 *   --dry            fetch and report, write nothing
 *
 * No API key. Both endpoints are public reads.
 */

const STAMP = 'pm-2026-12-15c';

const FPL_API = 'https://fantasy.premierleague.com/api';
const POLY_API = 'https://gamma-api.polymarket.com';
/* Kalshi lists two production hosts for the same API. Try in order. */
const KALSHI_APIS = [
  'https://external-api.kalshi.com/trade-api/v2',
  'https://api.elections.kalshi.com/trade-api/v2',
];

/* Polymarket tag for the Premier League. Futures (title race, top four,
 * relegation) share the tag; they are filtered out by the date window and by
 * having no two-club title. */
const POLY_PL_TAG = 82;

/* Kalshi series. KXEPLGAME is the match result (home / tie / away). If
 * probe lists other KXEPL* series worth keeping (spreads, totals), add them
 * here — they join the same way. */
const KALSHI_SERIES = ['KXEPLGAME'];

/* Kickoff disagreement beyond this means a different fixture. Same as
 * odds-snapshot. */
const MAX_KICKOFF_GAP_HOURS = 36;

/* Exchange club names on the left, FPL bootstrap `name` on the right. Same
 * rule as odds-snapshot: only names that normalisation cannot reconcile. The
 * Kalshi entries are best guesses until a probe confirms them — the unique
 * first-word fallback in resolveTeam catches most of what is missing, and
 * anything it cannot catch is printed by probe. */
const TEAM_ALIASES = {
  'manchester city': 'man city',
  'man city': 'man city',
  'manchester united': 'man utd',
  'manchester utd': 'man utd',
  'man united': 'man utd',
  'tottenham hotspur': 'spurs',
  'tottenham': 'spurs',
  'wolverhampton wanderers': 'wolves',
  'wolverhampton': 'wolves',
  'nottingham forest': "nott'm forest",
  'nottingham': "nott'm forest",
  'newcastle united': 'newcastle',
  'west ham united': 'west ham',
  'brighton and hove albion': 'brighton',
  'brighton hove albion': 'brighton',
  'leeds united': 'leeds',
};

/* Text fields that carry no price and make the files several times larger. */
const DROP_FIELDS = new Set([
  'description', 'resolutionSource', 'image', 'icon', 'featuredImage',
  'rules_primary', 'rules_secondary', 'clobRewards', 'imageOptimized',
  'iconOptimized', 'series', 'tags', 'categories', 'collections',
]);

/* ── PLUMBING ─────────────────────────────────────────────────────────── */

import { mkdir, writeFile, readFile, access } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name, fallback = null) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const has = name => args.includes('--' + name);

const OUT = flag('out', './history/odds');
const FORCE = has('force');
const DRY = has('dry');
const ONLY = flag('only');
const USE_POLY = !ONLY || ONLY === 'polymarket';
const USE_KALSHI = !ONLY || ONLY === 'kalshi';

const FPL_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
                '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'en-GB,en;q=0.9',
  'Referer': 'https://fantasy.premierleague.com/',
};

function currentSeason() {
  const explicit = flag('season');
  if (explicit) return explicit;
  const d = new Date();
  const y = d.getUTCFullYear();
  const start = d.getUTCMonth() >= 6 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

async function getJSON(url, headers = { Accept: 'application/json' }) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.json();
}
const fplGet = path => getJSON(`${FPL_API}/${path}`, FPL_HEADERS);

async function exists(p) {
  try { await access(p); return true; } catch { return false; }
}

async function writeJSON(path, obj) {
  if (DRY) { console.log(`  [dry] would write ${path}`); return; }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(obj) + '\n', 'utf8');
  console.log(`  wrote ${path}`);
}

function strip(obj) {
  if (Array.isArray(obj)) return obj.map(strip);
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (!DROP_FIELDS.has(k)) out[k] = strip(v);
  return out;
}

const num = v => (v == null || v === '' || isNaN(+v)) ? null : +v;

/* ── CLUB NAMES ───────────────────────────────────────────────────────── */

/* Same normaliser as odds-snapshot: accents, case, &, club suffixes. */
function normName(s) {
  if (!s) return '';
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/\b(fc|afc|cf|sc)\b/g, '')
    .replace(/[^a-z' ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* Builds name -> FPL team id. Alias, then exact, then a first word that only
 * one FPL club shares ("crystal" -> Crystal Palace). Ambiguous first words
 * ("manchester", "west") never resolve by fallback; they need an alias. */
function teamResolver(boot) {
  const teams = (boot.teams || []).map(t => ({ id: t.id, n: normName(t.name) }));
  const byName = new Map(teams.map(t => [t.n, t.id]));
  const firstWord = new Map();
  for (const t of teams) {
    const w = t.n.split(' ')[0];
    firstWord.set(w, firstWord.has(w) ? null : t.id);
  }
  const misses = new Set();
  const resolve = raw => {
    const n = normName(raw);
    if (!n) return null;
    const a = TEAM_ALIASES[n] || n;
    if (byName.has(a)) return byName.get(a);
    const fw = firstWord.get(n.split(' ')[0]);
    if (fw) return fw;
    misses.add(raw);
    return null;
  };
  resolve.misses = misses;
  return resolve;
}

/* ── POLYMARKET ───────────────────────────────────────────────────────── */

/* Match events have a "Home FC vs. Away FC" title and three moneyline
 * markets: one per club ("Will Arsenal FC win on 2026-12-20?") and a draw
 * ("Draw (Arsenal FC vs. Manchester United FC)"). Prices are the YES side. */
async function fetchPolymarket() {
  const now = Date.now();
  const params = new URLSearchParams({
    tag_id: String(POLY_PL_TAG),
    closed: 'false',
    limit: '100',
    /* Match events end at kickoff; futures end in summer. If the API ignores
     * these, the title filter below still drops the futures. */
    end_date_min: new Date(now - 6 * 3600e3).toISOString(),
    end_date_max: new Date(now + 14 * 86400e3).toISOString(),
  });
  const events = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    params.set('offset', String(offset));
    const page = await getJSON(`${POLY_API}/events?${params}`);
    if (!Array.isArray(page) || !page.length) break;
    events.push(...page);
    if (page.length < 100) break;
  }
  return events.filter(e => / vs\.? /i.test(e.title || '') && (e.markets || []).length);
}

function polyEventKickoff(ev) {
  if (ev.startTime) return ev.startTime;
  const m = (ev.markets || []).find(x => x.gameStartTime);
  if (m) return new Date(m.gameStartTime.replace(' ', 'T').replace(/\+00$/, 'Z')).toISOString();
  return ev.endDate || null;
}

/* "A FC vs. B FC - Exact Score" -> { clubs: [A FC, B FC], suffix: 'Exact Score' }.
 * Only a " - " after the second club counts, so a club name with a hyphen
 * in it is safe. */
function polyTitle(ev) {
  const [a, rest = ''] = (ev.title || '').split(/ vs\.? /i).map(s => s.trim());
  const m = / - (.+)$/.exec(rest);
  return { clubs: [a, m ? rest.slice(0, m.index).trim() : rest], suffix: m ? m[1].trim() : null };
}
const polyEventClubs = ev => polyTitle(ev).clubs;
const isPolyMain = ev => !polyTitle(ev).suffix;

/* Side-event markets, one row each, columns in this order. */
const EXTRAS_COLS = ['label', 'bid', 'ask', 'price', 'line', 'type', 'volume', 'liquidity'];
function polyExtraRow(m) {
  const q = polyQuote(m);
  const r = x => x == null ? null : Math.round(x * 10000) / 10000;
  return [
    m.groupItemTitle || m.question || null,
    q.bid, q.ask, q.price,
    num(m.line),
    m.sportsMarketType || null,
    r(num(m.volumeNum ?? m.volume)),
    r(num(m.liquidityNum ?? m.liquidity)),
  ];
}
function polyExtras(events, main, kickoffOf) {
  const k = new Date(kickoffOf(main)).getTime();
  const out = {};
  for (const ev of events) {
    const { suffix } = polyTitle(ev);
    if (!suffix) continue;
    const t = kickoffOf(ev);
    if (t && Math.abs(new Date(t).getTime() - k) > MAX_KICKOFF_GAP_HOURS * 3600e3) continue;
    out[suffix] = { slug: ev.slug, rows: (ev.markets || []).map(polyExtraRow) };
  }
  return Object.keys(out).length ? out : null;
}

/* Outcome prices: bestBid/bestAsk are the YES book; outcomePrices[0] is the
 * displayed YES price (mid, or last trade on a wide book). */
function polyQuote(m) {
  let px = null;
  try { px = num(JSON.parse(m.outcomePrices || '[]')[0]); } catch { /* left null */ }
  return { bid: num(m.bestBid), ask: num(m.bestAsk), price: px };
}

function polySummary(ev, resolve, homeId, awayId) {
  const out = { home: null, draw: null, away: null };
  for (const m of ev.markets || []) {
    if (m.sportsMarketType && m.sportsMarketType !== 'moneyline') continue;
    const label = m.groupItemTitle || '';
    if (/^draw\b/i.test(label) || /end in a draw/i.test(m.question || '')) { out.draw = polyQuote(m); continue; }
    const id = resolve(label);
    if (id === homeId) out.home = polyQuote(m);
    else if (id === awayId) out.away = polyQuote(m);
  }
  return finishSummary(out);
}

/* ── KALSHI ───────────────────────────────────────────────────────────── */

async function kalshiGet(path) {
  let lastErr;
  for (const base of KALSHI_APIS) {
    try { return await getJSON(`${base}/${path}`); }
    catch (err) { lastErr = err; }
  }
  throw lastErr;
}

async function fetchKalshi() {
  const events = [];
  for (const series of KALSHI_SERIES) {
    let cursor = '';
    for (let i = 0; i < 20; i++) {
      const qs = new URLSearchParams({
        series_ticker: series, status: 'open', with_nested_markets: 'true', limit: '200',
      });
      if (cursor) qs.set('cursor', cursor);
      const body = await kalshiGet(`events?${qs}`);
      events.push(...(body.events || []));
      cursor = body.cursor || '';
      if (!cursor) break;
    }
  }
  return events;
}

/* Event tickers carry the match date: KXEPLGAME-26DEC20ARSMUN -> 2026-12-20.
 * Used as the kickoff proxy when the markets give nothing closer. */
const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
function kalshiEventKickoff(ev) {
  const m = /-(\d{2})([A-Z]{3})(\d{2})/.exec(ev.event_ticker || '');
  if (m && m[2] in MONTHS) return new Date(Date.UTC(2000 + +m[1], MONTHS[m[2]], +m[3], 15)).toISOString();
  const mk = (ev.markets || []).find(x => x.occurrence_datetime || x.expected_expiration_time);
  return mk ? (mk.occurrence_datetime || mk.expected_expiration_time) : null;
}

const isTie = m => /^(tie|draw)$/i.test((m.yes_sub_title || '').trim()) || /-TIE$/i.test(m.ticker || '');

function kalshiEventClubs(ev) {
  return (ev.markets || []).filter(m => !isTie(m)).map(m => m.yes_sub_title).slice(0, 2);
}

function kalshiQuote(m) {
  return {
    bid: num(m.yes_bid_dollars),
    ask: num(m.yes_ask_dollars),
    price: num(m.last_price_dollars),
  };
}

function kalshiSummary(ev, resolve, homeId, awayId) {
  const out = { home: null, draw: null, away: null };
  for (const m of ev.markets || []) {
    if (isTie(m)) { out.draw = kalshiQuote(m); continue; }
    const id = resolve(m.yes_sub_title);
    if (id === homeId) out.home = kalshiQuote(m);
    else if (id === awayId) out.away = kalshiQuote(m);
  }
  return finishSummary(out);
}

/* ── SHARED: SUMMARY AND JOIN ─────────────────────────────────────────── */

/* Mid of bid/ask where both sides exist, else the displayed price. `fair`
 * normalises the three mids to 1 — the exchange equivalent of devigging.
 * `sumAsk` over 1 is what it costs to back all three: the exchange's margin. */
function finishSummary(o) {
  const mid = q => {
    if (!q) return null;
    if (q.bid != null && q.ask != null && q.ask > 0) return (q.bid + q.ask) / 2;
    return q.price;
  };
  const mids = ['home', 'draw', 'away'].map(k => mid(o[k]));
  const complete = mids.every(v => v != null && v > 0);
  const sumMid = complete ? mids.reduce((a, b) => a + b, 0) : null;
  const asks = ['home', 'draw', 'away'].map(k => o[k] && o[k].ask);
  const sumAsk = asks.every(v => v != null) ? asks.reduce((a, b) => a + b, 0) : null;
  const r = x => x == null ? null : Math.round(x * 10000) / 10000;
  return {
    home: o.home, draw: o.draw, away: o.away,
    complete,
    sumMid: r(sumMid),
    sumAsk: r(sumAsk),
    fair: complete ? { home: r(mids[0] / sumMid), draw: r(mids[1] / sumMid), away: r(mids[2] / sumMid) } : null,
  };
}

/* Index events by unordered FPL club pair. A list per pair, nearest kickoff
 * wins — same reasoning as odds-snapshot's indexEvents. */
function indexByPair(events, clubsOf, resolve) {
  const idx = new Map();
  const unresolved = [];
  for (const ev of events) {
    const [a, b] = clubsOf(ev);
    const ia = resolve(a), ib = resolve(b);
    if (!ia || !ib || ia === ib) { unresolved.push({ a, b }); continue; }
    const key = [ia, ib].sort((x, y) => x - y).join('|');
    if (!idx.has(key)) idx.set(key, []);
    idx.get(key).push(ev);
  }
  return { idx, unresolved };
}

function nearest(cands, kickoff, kickoffOf) {
  if (!cands || !cands.length) return null;
  const k = kickoff ? new Date(kickoff).getTime() : null;
  let best = cands[0], gap = k == null ? null : Infinity;
  if (k != null) for (const ev of cands) {
    const t = kickoffOf(ev);
    const g = t ? Math.abs(new Date(t).getTime() - k) : Infinity;
    if (g < gap) { gap = g; best = ev; }
  }
  return { event: best, hoursApart: gap == null || gap === Infinity ? null : Math.round(gap / 360000) / 10 };
}

const SOURCES = {
  polymarket: {
    fetch: fetchPolymarket, clubsOf: polyEventClubs, kickoffOf: polyEventKickoff,
    summary: polySummary, idOf: ev => ev.slug || ev.id,
    isMain: isPolyMain, extras: polyExtras,
  },
  kalshi: {
    fetch: fetchKalshi, clubsOf: kalshiEventClubs, kickoffOf: kalshiEventKickoff,
    summary: kalshiSummary, idOf: ev => ev.event_ticker,
  },
};

/* Fetch both sources once and join them to a list of FPL fixtures. A source
 * that fails is recorded as failed; it never costs the other one its capture. */
async function joinFixtures(boot, fixtures) {
  const resolve = teamResolver(boot);
  const fplNames = Object.fromEntries((boot.teams || []).map(t => [t.id, t.name]));
  const result = { sources: {}, matches: [], unmatched: [] };

  const fetched = {};
  for (const [name, src] of Object.entries(SOURCES)) {
    if ((name === 'polymarket' && !USE_POLY) || (name === 'kalshi' && !USE_KALSHI)) continue;
    try {
      const events = await src.fetch();
      const { idx, unresolved } = indexByPair(events, src.clubsOf, resolve);
      fetched[name] = { idx };
      result.sources[name] = { ok: true, events: events.length, unresolvedEvents: unresolved };
      console.log(`  ${name}: ${events.length} match event(s), ${unresolved.length} with an unresolved club`);
    } catch (err) {
      result.sources[name] = { ok: false, error: err.message };
      console.error(`  ${name}: FAILED — ${err.message}`);
    }
  }

  for (const f of fixtures) {
    const key = [f.team_h, f.team_a].sort((x, y) => x - y).join('|');
    const row = {
      fplFixture: f.id, fplHome: f.team_h, fplAway: f.team_a,
      home: fplNames[f.team_h], away: fplNames[f.team_a], kickoff: f.kickoff_time,
    };
    let any = false;
    for (const [name, { idx }] of Object.entries(fetched)) {
      const src = SOURCES[name];
      const all = idx.get(key) || [];
      const m = nearest(src.isMain ? all.filter(src.isMain) : all, f.kickoff_time, src.kickoffOf);
      if (!m) { row[name] = { matched: false, reason: 'no event' }; continue; }
      if (m.hoursApart != null && m.hoursApart > MAX_KICKOFF_GAP_HOURS) {
        row[name] = { matched: false, reason: `kickoff ${m.hoursApart}h apart from ${src.idOf(m.event)}` };
        continue;
      }
      any = true;
      row[name] = {
        matched: true,
        id: src.idOf(m.event),
        hoursApart: m.hoursApart,
        summary: src.summary(m.event, resolve, f.team_h, f.team_a),
        raw: strip(m.event),
      };
      if (src.extras) {
        const ex = src.extras(all, m.event, src.kickoffOf);
        if (ex) row[name].extras = ex;
      }
    }
    (any ? result.matches : result.unmatched).push(row);
  }
  result.unresolvedNames = [...resolve.misses];
  return result;
}

function report(join) {
  for (const r of [...join.matches, ...join.unmatched]) {
    const parts = Object.keys(SOURCES).filter(s => r[s]).map(s => {
      const x = r[s];
      if (!x.matched) return `${s}: MISS (${x.reason})`;
      const fz = x.summary.fair;
      return `${s}: ${fz ? `${fz.home}/${fz.draw}/${fz.away}` : 'incomplete'}`;
    });
    console.log(`  ${r.home} v ${r.away}  —  ${parts.join('  |  ')}`);
  }
  if (join.unresolvedNames.length) {
    console.warn(`  ! club names that resolved to no FPL team: ${join.unresolvedNames.map(n => `"${n}"`).join(', ')}`);
    console.warn('  ! add them to TEAM_ALIASES if they are Premier League clubs');
  }
}

async function captureTo(path, { season, gw, fixtures, boot, meta }) {
  if (!FORCE && await exists(path)) { console.log(`  ${path} already on disk, skipping`); return; }
  console.log(`\npm: gameweek ${gw}, ${fixtures.length} fixture(s) -> ${basename(path)}`);
  const j = await joinFixtures(boot, fixtures);
  report(j);
  if (!j.matches.length) { console.log('  nothing matched on either exchange, writing nothing'); return; }
  await writeJSON(path, {
    schema: 'pm-pre/2',
    stamp: STAMP,
    season, gw,
    ...meta,
    capturedAt: new Date().toISOString(),
    counts: {
      fplFixtures: fixtures.length,
      matched: j.matches.length,
      unmatched: j.unmatched.length,
      polymarket: j.matches.filter(r => r.polymarket && r.polymarket.matched).length,
      kalshi: j.matches.filter(r => r.kalshi && r.kalshi.matched).length,
    },
    sources: j.sources,
    extrasCols: EXTRAS_COLS,
    unresolvedNames: j.unresolvedNames,
    unmatched: j.unmatched,
    matches: j.matches,
  });
}

/* ── MIRROR ───────────────────────────────────────────────────────────── */

/* Files under pre/ that this checkout has not committed yet: new captures
 * (untracked, "??") and --force rewrites (" M"). git status, not git diff —
 * git diff ignores untracked files, the bug odds-2026-09-10a fixed. */
function newPreFiles(season) {
  const dir = join(OUT, season, 'pre');
  let out = '';
  try {
    out = execFileSync('git', ['status', '--porcelain', '--untracked-files=all', '--', dir], { encoding: 'utf8' });
  } catch (err) {
    throw new Error(`git status failed: ${err.message}`);
  }
  return out.split('\n')
    .map(l => l.slice(3).trim())
    .filter(p => p.endsWith('.json') && basename(p).startsWith('gw-'));
}

async function mirror() {
  const season = currentSeason();
  const files = newPreFiles(season);
  if (!files.length) { console.log('mirror: odds-snapshot wrote nothing this run — nothing to pair'); return; }
  console.log(`mirror: ${files.length} new bookmaker capture(s): ${files.map(f => basename(f)).join(', ')}`);

  const boot = await fplGet('bootstrap-static/');
  const fixtureCache = {};
  let failed = null;
  for (const file of files) {
    try {
      const pre = JSON.parse(await readFile(file, 'utf8'));
      const gw = pre.gw;
      /* Same fixtures the bookmaker file covered, matched or not — a kickoff
       * file holds one slot, a deadline file the whole gameweek. */
      const ids = new Set([...(pre.mapping || []), ...(pre.unmatched || [])].map(m => m.fplFixture));
      fixtureCache[gw] = fixtureCache[gw] || await fplGet(`fixtures/?event=${gw}`);
      const fixtures = fixtureCache[gw].filter(f => ids.has(f.id));
      if (!fixtures.length) { console.log(`  ${basename(file)}: no fixtures to pair, skipping`); continue; }
      const path = join(OUT, season, 'pm', basename(file));
      await captureTo(path, {
        season, gw, fixtures, boot,
        meta: {
          capturePoint: pre.capturePoint || null,
          pairedWith: file.replace(/\\/g, '/'),
          deadline: pre.deadline || null,
          kickoff: pre.kickoff || null,
          minutesBeforeDeadline: pre.minutesBeforeDeadline ?? null,
          minutesBeforeKickoff: pre.minutesBeforeKickoff ?? null,
        },
      });
    } catch (err) {
      console.error(`  ${basename(file)}: FAILED — ${err.message}`);
      failed = failed || err;
    }
  }
  if (failed) throw failed;
}

/* ── NOW ──────────────────────────────────────────────────────────────── */

async function now() {
  const season = currentSeason();
  const boot = await fplGet('bootstrap-static/');
  const events = boot.events || [];
  const gw = +flag('gw', 0) || (events.find(e => e.is_next) || events.find(e => !e.finished) || {}).id;
  if (!gw) { console.log('no upcoming gameweek found'); return; }
  const ev = events.find(e => e.id === gw) || {};
  const tag = flag('tag', 'adhoc');
  const fixtures = (await fplGet(`fixtures/?event=${gw}`)).filter(f => !f.finished);
  await captureTo(join(OUT, season, 'pm', `gw-${gw}-${tag}.json`), {
    season, gw, fixtures, boot,
    meta: {
      capturePoint: tag,
      pairedWith: null,
      deadline: ev.deadline_time || null,
      minutesBeforeDeadline: ev.deadline_time ? Math.round((new Date(ev.deadline_time) - Date.now()) / 60000) : null,
    },
  });
}

/* ── PROBE ────────────────────────────────────────────────────────────── */

async function probe() {
  const dir = join(OUT, '_probe');
  console.log('probe: fetching both exchanges and joining to the next gameweek\n');

  if (USE_KALSHI) {
    /* Which EPL series exist beyond the match result? */
    try {
      const body = await kalshiGet('series?category=Sports');
      const epl = (body.series || []).filter(s => /^KXEPL/i.test(s.ticker || ''));
      console.log(`  kalshi EPL series: ${epl.map(s => `${s.ticker} (${s.title})`).join(', ') || 'none found'}`);
      console.log(`  capturing: ${KALSHI_SERIES.join(', ')}`);
    } catch (err) {
      console.log(`  kalshi series list failed: ${err.message}`);
    }
  }

  const boot = await fplGet('bootstrap-static/');
  const next = (boot.events || []).find(e => e.is_next) || (boot.events || []).find(e => !e.finished);
  const fixtures = next ? await fplGet(`fixtures/?event=${next.id}`) : [];
  console.log(`\n--- join, FPL gameweek ${next ? next.id : '?'} ---`);
  const j = await joinFixtures(boot, fixtures);
  report(j);
  console.log(`  matched ${j.matches.length}/${fixtures.length} on at least one exchange`);
  for (const [name, s] of Object.entries(j.sources)) {
    if (s.ok && s.unresolvedEvents.length) {
      console.log(`  ${name} events with an unresolved club (first 10):`);
      for (const u of s.unresolvedEvents.slice(0, 10)) console.log(`    "${u.a}"  v  "${u.b}"`);
    }
  }
  await writeJSON(join(dir, 'pm-join.json'), j);
}

/* ── MAIN ─────────────────────────────────────────────────────────────── */

const commands = { probe, mirror, now };
if (!commands[cmd]) {
  console.log('usage: node pm-snapshot.mjs <probe|mirror|now> [--gw N] [--tag T] [--only polymarket|kalshi] [--out dir] [--season s] [--force] [--dry]');
  process.exit(1);
}
commands[cmd]().then(
  () => console.log('\ndone'),
  err => { console.error('\nFAILED:', err.message); process.exit(1); }
);
