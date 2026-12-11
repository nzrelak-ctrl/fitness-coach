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
const c = { best: true, heat: true, storm: true, cold: true, rain: false, minScore: 80, quietFrom: 21, quietTo: 7, sports: ['Running'], sendHours: [7, 12], ...(conf.cfg || {}) };
// habit / nutrition reminders: on by default (same defaults as the app) unless the setup code turned them off
const rem = { habits: true, habitsHour: 20, food: true, foodHours: [13, 19], ...((conf.cfg && conf.cfg.rem) || {}) };
// GitHub often runs "hourly" jobs only every few hours, so anything due in the last CATCHUP hours that hasn't gone out yet is sent now.
const CATCHUP = 3;
const dueNow = h => h >= 0 && localHour >= h && localHour < h + CATCHUP;
const quiet = c.quietFrom > c.quietTo ? (localHour >= c.quietFrom || localHour < c.quietTo) : (localHour >= c.quietFrom && localHour < c.quietTo);
if (quiet && !TEST && !DRY) { console.log('Inside quiet hours — skipping.'); process.exit(0); }
const today = dkeyFn(Date.now());

// once per alert/reminder per day (state carried between runs by actions/cache)
const STATE = 'sportcast-state.json';
let state = {}; try { state = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch {}
if (state.date !== today) state = { date: today, sent: {} };

let alerts = [];
const wxSlot = c.sendHours.find(h => dueNow(h) && !state.sent['wx-' + h]);
if (wxSlot !== undefined || TEST || DRY) {
  if (wxSlot !== undefined) state.sent['wx-' + wxSlot] = Date.now();
  const UA = { 'User-Agent': 'CoachSportcast/1.0 (personal fitness app)', Accept: 'application/geo+json' };
  const get = async u => { const r = await fetch(u, { headers: UA }); if (!r.ok) throw new Error('NWS ' + r.status); return r.json(); };
  const pt = await get(`https://api.weather.gov/points/${(+conf.lat).toFixed(3)},${(+conf.lon).toFixed(3)}`);
  const fc = await get(pt.properties.forecastHourly);
  const hourly = (fc.properties.periods || []).filter(x => new Date(x.endTime) > new Date()).slice(0, 24).map(nwsHour);
  const sc = computeSportcast(hourly, conf.lat, conf.lon, conf.ps || { heat: 0, cold: 0 });
  alerts = alertsFrom(sc, c, today, dkeyFn, hrFn);
  if (DRY) {
    console.log(`Dry run (sample city): ${hourly.length} hours, best running ${hrFn(sc.sports[0].best.from)} score ${sc.sports[0].best.sc.sc}`);
    for (const a of alerts) console.log(' •', a.title, '|', a.body.replace(/\n/g, ' / '));
    process.exit(0);
  }
}
// reminders: the phone composes the text from what you've logged today
if (rem) {
  if (rem.habits && dueNow(rem.habitsHour)) alerts.push({ key: 'rem-habits', payload: { type: 'reminder', kind: 'habits' } });
  if (rem.food) { const fh = (rem.foodHours || []).filter(h => dueNow(h)).pop(); // only the latest nutrition reminder if two are due at once
    if (fh !== undefined && !state.sent['rem-food-' + fh]) alerts.push({ key: 'rem-food-' + fh, payload: { type: 'reminder', kind: 'food' } }); }
}
if (TEST) alerts = [...(alerts.filter(a => !a.payload).length ? alerts.filter(a => !a.payload) : [{ key: 'test', title: '🏅 Sportcast test', body: 'Background alerts are working — nothing to report for your picks right now.' }]),
  { key: 'test-habits', payload: { type: 'reminder', kind: 'habits' } }, { key: 'test-food', payload: { type: 'reminder', kind: 'food' } }]; // the phone fills in the reminder text
else alerts = alerts.filter(a => !state.sent[a.key]);

webpush.setVapidDetails('mailto:sportcast-alerts@users.noreply.github.com', pub, priv);
let sent = 0;
for (const a of alerts) {
  try {
    const body = a.payload || { title: a.title, body: a.body, tag: 'coach-' + a.key };
    const r = await webpush.sendNotification(conf.sub, JSON.stringify(body), { TTL: 3 * 3600, urgency: 'high' });
    console.log('Push service answered', r.statusCode, '(201 = accepted for delivery)');
    if (!TEST) state.sent[a.key] = Date.now(); sent++;
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) { console.log('Push subscription has expired — set up background alerts again in the app.'); break; }
    console.log('Push failed with status', e.statusCode || e.message);
  }
}
fs.writeFileSync(STATE, JSON.stringify(state));
console.log(`Local hour ${localHour}: ${alerts.length} item(s) due, ${sent} sent.`);
