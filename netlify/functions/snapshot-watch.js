// netlify/functions/snapshot-watch.js — snapshot-watch-2026-12-27a
//
// Phone alerts for the pre-deadline captures. Every 10 minutes it looks at the
// next deadline and, in the last hour, checks that both files are in the repo:
//   history/fpl/<season>/pre/gw-N.json and pred/gw-N.json
//
//   50-60m out   both there  -> one quiet "saved" message. If that message does
//                               not arrive one week, the alerts are broken.
//   5-60m out    missing     -> urgent message, repeated every 10 minutes until
//                               the files land or the deadline is 5m away
//   once a day   GitHub token rejected, or expiring within 14 days -> message
//
// It does not rely on the GitHub token: the repo is public, so if the token is
// rejected the files are read without it.
//
// SETUP (Netlify env var, never committed; the repo is public and anyone who
// knows the topic can read or send on it):
//   NTFY_TOPIC   topic name subscribed to in the ntfy phone app
// Also uses GH_DISPATCH_TOKEN, already set for odds-kick.

const BUILD = 'snapshot-watch-2026-12-27a';
const REPO = 'frendod/Fpl';
const RUN_URL = `https://github.com/${REPO}/actions/workflows/fpl-snapshot.yml`;
const WINDOW = 150;                 // --within in fpl-snapshot.yml
const TOKEN_CHECK_HOUR_UTC = 9;
const TOKEN_WARN_DAYS = 14;

const log = (...a) => console.log(`[${BUILD}]`, ...a);

function currentSeason(d = new Date()) {
  const y = d.getUTCFullYear();
  const start = d.getUTCMonth() >= 6 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

async function gh(path, token, accept = 'application/vnd.github+json') {
  const headers = { accept, 'x-github-api-version': '2022-11-28', 'user-agent': BUILD };
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(`https://api.github.com/repos/${REPO}${path}`, { headers });
}

async function notify(topic, title, message, priority, click) {
  const r = await fetch('https://ntfy.sh/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ topic, title, message, priority, ...(click ? { click } : {}) }),
  });
  log(r.ok ? `sent: ${title}` : `ntfy FAILED ${r.status}: ${title}`);
}

// 'ok' | 'missing' | 'unknown'. A file taken before the window (a manual test)
// is not the real capture.
async function fileState(path, token) {
  const raw = 'application/vnd.github.raw+json';
  let r = await gh(`/contents/${path}?ref=main`, token, raw);
  if (token && (r.status === 401 || r.status === 403)) r = await gh(`/contents/${path}?ref=main`, null, raw);
  if (r.status === 404) return 'missing';
  if (r.status !== 200) return 'unknown';
  try {
    const m = (await r.json()).minutesBeforeDeadline;
    return m >= 0 && m <= WINDOW ? 'ok' : 'missing';
  } catch { return 'unknown'; }
}

async function checkDeadline(topic, token) {
  const r = await fetch('https://fantasy.premierleague.com/api/bootstrap-static/', {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
                  + '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      accept: 'application/json',
    },
  });
  if (!r.ok) throw new Error(`FPL ${r.status}`);
  const events = (await r.json()).events || [];
  // By deadline, not is_next, which can arrive stale.
  const next = events.filter(e => e.deadline_time && new Date(e.deadline_time) > Date.now())
    .sort((a, b) => new Date(a.deadline_time) - new Date(b.deadline_time))[0];
  if (!next) { log('no upcoming deadline'); return; }
  const mins = (new Date(next.deadline_time) - Date.now()) / 60000;
  if (mins > 60 || mins < 5) { log(`GW${next.id}: ${Math.round(mins)}m to deadline, idle`); return; }

  const dir = `history/fpl/${currentSeason()}`;
  const bad = [];
  for (const [kind, label] of [['pre', 'FPL data'], ['pred', 'predictions']]) {
    let s;
    try { s = await fileState(`${dir}/${kind}/gw-${next.id}.json`, token); } catch { s = 'unknown'; }
    if (s !== 'ok') bad.push(`${label} ${s === 'missing' ? 'not saved' : 'could not be checked'}`);
  }
  const left = Math.round(mins);
  if (bad.length) {
    await notify(topic, `GW${next.id} snapshot problem`,
      `${bad.join(', ')}. ${left} min to the deadline. Tap to open GitHub, then Run workflow (leave the box unticked).`,
      5, RUN_URL);
  } else if (mins > 50) {
    await notify(topic, `GW${next.id} snapshot saved`, 'FPL data and predictions are both in. Nothing to do.', 2);
  } else log(`GW${next.id}: both files in`);
}

async function checkToken(topic, token) {
  const now = new Date();
  if (now.getUTCHours() !== TOKEN_CHECK_HOUR_UTC || now.getUTCMinutes() >= 10) return;
  if (!token) { await notify(topic, 'GitHub token missing', 'GH_DISPATCH_TOKEN is not set in Netlify. Automatic captures will not start.', 4); return; }
  const r = await gh('', token);
  if (r.status === 401) { await notify(topic, 'GitHub token rejected', 'It has expired or been revoked. Automatic captures will not start until GH_DISPATCH_TOKEN is replaced in Netlify.', 4); return; }
  const h = r.headers.get('github-authentication-token-expiration');   // "2027-01-20 10:00:00 UTC"
  if (!h) { log('token ok, no expiry given'); return; }
  const days = Math.floor((Date.parse(h.replace(' UTC', 'Z').replace(' ', 'T')) - now) / 86400000);
  log(`token expires in ${days} days`);
  if (days <= TOKEN_WARN_DAYS) await notify(topic, `GitHub token expires in ${days} days`, 'Replace GH_DISPATCH_TOKEN in Netlify or automatic captures will stop.', 4);
}

export default async () => {
  const topic = process.env.NTFY_TOPIC;
  const token = process.env.GH_DISPATCH_TOKEN;
  if (!topic) { log('NTFY_TOPIC not set, doing nothing'); return; }
  try { await checkDeadline(topic, token); } catch (e) { log('deadline check failed:', e.message); }
  try { await checkToken(topic, token); } catch (e) { log('token check failed:', e.message); }
};

export const config = { schedule: '*/10 * * * *' };
