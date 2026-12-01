// Scheduled Sportcast alerts — run by GitHub Actions (.github/workflows/sportcast.yml).
// Reads the encrypted SPORTCAST_CONFIG secret (push subscription, rough location, time zone,
// personal heat/cold shifts, alert choices), pulls the NWS hourly forecast, runs the same
// Sportcast math as the app (sportcast-core.js) and sends Web Push notifications.
// Nothing personal is printed: logs only show counts.
import fs from 'node:fs';
import vm from 'node:vm';
import webpush from 'web-push';

const DRY = process.env.SPORTCAST_DRYRUN === 'true';   // pipeline check with a fixed sample city; sends nothing
const cfgRaw = process.env.SPORTCAST_CONFIG, priv = process.env.VAPID_PRIVATE_KEY;
if (!DRY && (!cfgRaw || !priv)) { console.log('Sportcast alerts not set up yet (missing secrets) — nothing to do.'); process.exit(0); }
const conf = DRY ? { lat: 39.10, lon: -94.58, tz: 'America/Chicago', ps: { heat: 0, cold: 0 }, cfg: { sports: ['Running', 'Cycling', 'Golf'], rain: true, minScore: 60, quietFrom: 0, quietTo: 0 } }
  : JSON.parse(Buffer.from(cfgRaw.trim(), 'base64').toString('utf8'));
const pub = fs.readFileSync(new URL('../vapid-public.txt', import.meta.url), 'utf8').trim();
const TEST = process.env.SPORTCAST_TEST === 'true';

// load the shared Sportcast functions
const ctx = vm.createContext({ Math, Date, JSON, console });
vm.runInContext(fs.readFileSync(new URL('../sportcast-core.js', import.meta.url), 'utf8') + '\n;this.SC={computeSportcast,alertsFrom,nwsHour};', ctx);
const { computeSportcast, alertsFrom, nwsHour } = ctx.SC;

const tz = conf.tz || 'America/New_York';
const dkeyFn = t => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
const hrFn = t => new Date(t).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric' }).replace(':00', '').replace(' ', '').toLowerCase();
const localHour = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
const c = { best: true, heat: true, storm: true, cold: true, rain: false, minScore: 80, quietFrom: 21, quietTo: 7, sports: ['Running'], ...(conf.cfg || {}) };
const quiet = c.quietFrom > c.quietTo ? (localHour >= c.quietFrom || localHour < c.quietTo) : (localHour >= c.quietFrom && localHour < c.quietTo);
if (quiet && !TEST) { console.log('Inside quiet hours — skipping.'); process.exit(0); }

const UA = { 'User-Agent': 'CoachSportcast/1.0 (personal fitness app)', Accept: 'application/geo+json' };
const get = async u => { const r = await fetch(u, { headers: UA }); if (!r.ok) throw new Error('NWS ' + r.status); return r.json(); };
const pt = await get(`https://api.weather.gov/points/${(+conf.lat).toFixed(3)},${(+conf.lon).toFixed(3)}`);
const fc = await get(pt.properties.forecastHourly);
const hourly = (fc.properties.periods || []).filter(x => new Date(x.endTime) > new Date()).slice(0, 24).map(nwsHour);
const sc = computeSportcast(hourly, conf.lat, conf.lon, conf.ps || { heat: 0, cold: 0 });
const today = dkeyFn(Date.now());
let alerts = alertsFrom(sc, c, today, dkeyFn, hrFn);

// once per alert type per day (state carried between runs by actions/cache)
const STATE = 'sportcast-state.json';
let state = {}; try { state = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch {}
if (state.date !== today) state = { date: today, sent: {} };
if (TEST) alerts = alerts.length ? alerts : [{ key: 'test', title: '🏅 Sportcast test', body: 'Background alerts are working — nothing to report for your picks right now.' }];
else alerts = alerts.filter(a => !state.sent[a.key]);

if (DRY) {
  console.log(`Dry run (sample city): ${hourly.length} hours, best running ${hrFn(sc.sports[0].best.from)} score ${sc.sports[0].best.sc.sc}`);
  for (const a of alertsFrom(sc, c, today, dkeyFn, hrFn)) console.log(' •', a.title, '|', a.body.replace(/\n/g, ' / '));
  process.exit(0);
}
webpush.setVapidDetails('mailto:sportcast-alerts@users.noreply.github.com', pub, priv);
let sent = 0;
for (const a of alerts) {
  try {
    const r = await webpush.sendNotification(conf.sub, JSON.stringify({ title: a.title, body: a.body, tag: 'coach-' + a.key }), { TTL: 4 * 3600, urgency: 'high' });
    console.log('Push service answered', r.statusCode, '(201 = accepted for delivery)');
    if (!TEST) state.sent[a.key] = Date.now(); sent++;
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) { console.log('Push subscription has expired — set up background alerts again in the app.'); break; }
    console.log('Push failed with status', e.statusCode || e.message);
  }
}
fs.writeFileSync(STATE, JSON.stringify(state));
console.log(`Checked ${hourly.length} forecast hours, ${alerts.length} alert(s) due, ${sent} sent.`);
