/* xp-replay.mjs — xpreplay-2026-12-14a
 * Walk-forward replay of 2026-27 with the app's own assembly (XPD.ensure): for
 * each GW, the engine sees priors + post/gw-1..g-1 only, then is scored on
 * post/gw-g. --flags applies FPL injury flags where a pre/ capture exists.
 * Usage: node model/xp-replay.mjs . [--flags]     (writes ./replay*.json)
 *        OPT='{"minPrior":1}' node model/xp-replay.mjs . --flags   */
import fs from 'node:fs'; import vm from 'node:vm'; import path from 'node:path';
const REPO = process.argv[2];
const XPE = vm.runInThisContext(fs.readFileSync(path.join(REPO, 'model/xp-engine.js'), 'utf8') + ';XPE');
const S = '2026-27', H = path.join(REPO, 'history/fpl');
const rd = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const pri = rd(path.join(H, 'priors', S + '.json'));
const preFiles = fs.readdirSync(path.join(H, S, 'pre')).map(f => +f.match(/\d+/)[0]).sort((a, b) => a - b);
const boot = rd(path.join(H, S, 'pre', 'gw-' + preFiles.at(-1) + '.json'));
const POSN = { 1: 'GKP', 2: 'DEF', 3: 'MID', 4: 'FWD' };
const NAMECODE = { Arsenal: 3, 'Aston Villa': 7, Bournemouth: 91, Brentford: 94, Brighton: 36, Chelsea: 8, 'Crystal Palace': 31, Everton: 11, Fulham: 54, Leeds: 2, Liverpool: 14, 'Man City': 43, 'Man Utd': 1, Newcastle: 4, "Nott'm Forest": 17, Spurs: 6, Sunderland: 56, 'Coventry City': 9, 'Hull City': 88, 'Ipswich Town': 40 };
const teamCode = Object.fromEntries(boot.teams.map(t => [t.id, NAMECODE[t.name]]));
const posts = {}; for (const f of fs.readdirSync(path.join(H, S, 'post'))) posts[+f.match(/\d+/)[0]] = rd(path.join(H, S, 'post', f));
const pres = {}; for (const g of preFiles) pres[g] = rd(path.join(H, S, 'pre', 'gw-' + g + '.json'));
const last = Math.max(...Object.keys(posts).map(Number));
const R = XPE.rulesFor(S);
const OPT = JSON.parse(process.env.OPT || '{}');
const useFlags = process.argv.includes('--flags');
const out = [];
for (let g = 1; g <= last; g++) {
  const bootG = pres[g] || boot;           // prices/flags as at that deadline where captured
  const byId = bootG.players;
  const me = {}, fxXG = {}, matches = []; let aThis = 0, xaThis = 0;
  const blank = () => ({ mins: 0, xg: 0, xa: 0, bn: 0, yc: 0, sv: 0, dc: 0, dcMins: 0, dcSt: 0, dcHit: 0, win: [] });
  for (let h = 1; h < g; h++) {
    const j = posts[h]; if (!j) continue;
    const fxById = Object.fromEntries((j.fixtures || []).map(f => [f.id, f]));
    for (const id in j.players) {
      const p = j.players[id], legs = p.fixtures || [], n = legs.length; if (!n) continue;
      const el = boot.players[id], pos = el ? POSN[el.element_type] : null;
      const m = me[id] || (me[id] = blank());
      const mins = +p.minutes || 0, st = +p.starts || 0, xg = +p.expected_goals || 0, xa = +p.expected_assists || 0, dc = +p.defensive_contribution || 0;
      m.mins += mins; m.xg += xg; m.xa += xa; m.bn += +p.bonus || 0; m.yc += +p.yellow_cards || 0; m.sv += +p.saves || 0;
      m.dc += dc; m.dcMins += mins; m.dcSt += st;
      if (pos && dc / n >= (XPE.DCTHR[pos] ?? Infinity)) m.dcHit += n;
      for (let k = 0; k < n; k++) m.win.push({ minutes: mins / n, starts: st > k ? 1 : 0 });
      aThis += +p.assists || 0; xaThis += xa;
      for (const L of legs) { const f = fxById[L.fixture]; if (!f) continue; const team = L.venue === 'H' ? f.team_h : f.team_a; const key = f.id + ':' + team; fxXG[key] = (fxXG[key] || 0) + xg / n; }
    }
    for (const f of (j.fixtures || [])) { const a = fxXG[f.id + ':' + f.team_h], b = fxXG[f.id + ':' + f.team_a]; if (f.finished && a != null && b != null) matches.push({ home: teamCode[f.team_h], away: teamCode[f.team_a], hxg: a, axg: b }); }
  }
  const team = { ...pri.team, att: { ...pri.team.att }, def: { ...pri.team.def } };
  for (const t of Object.values(teamCode)) if (!(t in team.att)) { team.att[t] = pri.team.promoted.att; team.def[t] = pri.team.promoted.def; }
  const T = XPE.teamRatings(matches, team, {});
  const assistRatio = (aThis + 60 * pri.assistRatio) / (xaThis + 60);
  const post = posts[g];
  const fxG = post.fixtures;
  for (const id in post.players) {
    const el = byId[id] || boot.players[id]; if (!el) continue;
    const pos = POSN[el.element_type], price = el.now_cost / 10, tm = el.team;
    const fx = fxG.filter(f => f.team_h === tm || f.team_a === tm); if (!fx.length) continue;
    const inp = XPE.playerInputs(pos, price, me[id] || blank(), pri.pl[el.code] || null, pri, R, OPT, null);
    let mins = inp.mins, a = 1;
    if (useFlags && pres[g]) { a = XPE.availability(el.status, el.chance_of_playing_next_round, 0); mins = XPE.scaleMinutes(mins, a); }
    let xp = 0; const parts = {};
    for (const f of fx) {
      const isH = f.team_h === tm;
      const o = XPE.fixtureXP({ pos, rates: inp.rates, mins }, XPE.fixtureContext(T, R, teamCode[f.team_h], teamCode[f.team_a], isH, assistRatio));
      xp += o.total; for (const k in o.parts) parts[k] = (parts[k] || 0) + o.parts[k];
    }
    const p = post.players[id];
    const act = +p.total_points || 0;
    let ap = null;
    if (fx.length === 1) {
      const mn = +p.minutes || 0;
      ap = { app: mn >= 60 ? 2 : mn > 0 ? 1 : 0, goals: (+p.goals_scored || 0) * R.goal[pos], assists: (+p.assists || 0) * 3,
        cs: (+p.clean_sheets || 0) * R.cs[pos], gc: R.gcPer2[pos] ? -Math.floor((+p.goals_conceded || 0) / 2) : 0,
        saves: pos === 'GKP' ? Math.floor((+p.saves || 0) / 3) : 0,
        defcon: pos !== 'GKP' && (+p.defensive_contribution || 0) >= R.defcon.thr[pos] ? 2 : 0,
        bonus: +p.bonus || 0, cards: -(+p.yellow_cards || 0) - 3 * (+p.red_cards || 0),
        other: -2 * (+p.own_goals || 0) - 2 * (+p.penalties_missed || 0) + 5 * (+p.penalties_saved || 0) };
    }
    const m4 = (me[id] || blank()).win.slice(-4);
    const p1 = pri.pl[el.code];
    const active = g > 4 ? m4.some(w => w.minutes > 0) : ((me[id] && me[id].mins > 0) || (p1 && p1.mins >= 900));
    out.push({ g, id: +id, pos, price, xp, act, parts, ap, active, nfx: fx.length, xMins: mins.xMins, pStart: mins.pStart, p1x: mins.p1, p60x: mins.p60, win4: m4.reduce((t,w)=>t+w.minutes,0), winN: m4.length, hasPrior: !!p1, st: +p.starts||0, min: +p.minutes || 0, flagged: el.status !== 'a' });
  }
}
fs.writeFileSync(process.env.OUT || (process.argv.includes('--flags') ? './replay-flags.json' : './replay.json'), JSON.stringify(out));
console.log('rows', out.length, 'GWs 1..' + last);
