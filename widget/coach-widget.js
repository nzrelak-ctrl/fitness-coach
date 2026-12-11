// Coach widget for Scriptable (iPhone home screen).
// Shows today's calories, protein, habits, workouts this week and the health questions,
// read from the coach-data.json the Coach app syncs to your PRIVATE GitHub repo.
// Your GitHub token is kept in Scriptable's Keychain on this phone only — never in this script.
// Small, medium and large sizes. (iOS can't open a home-screen web app from a widget, so a tap opens Scriptable.)

const REPO = 'nzrelak-ctrl/coach-data';          // private repo the Coach app syncs to
const TOKEN_KEY = 'coach_widget_github_token';
const DRINK_G = 14;                               // grams of alcohol in one US standard drink

const C = { bg: new Color('#0b0b0d'), card: new Color('#1c1c1e'), ink: new Color('#ffffff'), ink2: new Color('#9a9aa0'),
  blue: new Color('#3d8bff'), orange: new Color('#ff7a3d'), green: new Color('#34c84a'), yellow: new Color('#f3cf1a'), red: new Color('#ff453a'), track: new Color('#2c2c2e') };

/* ---------------- data ---------------- */
const dkey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const DAILY_Q = ['energy', 'mood', 'stress', 'sleepq', 'pain', 'sick'];

// Everything the widget shows, worked out from the synced file (no drawing here).
function compute(payload, now = new Date()) {
  const S = payload.data || {}, X = payload.derived || {}, days = X.days || [], today = dkey(now);
  const d = days.length && days[days.length - 1].date === today ? days[days.length - 1] : null;   // not synced yet today → zeros
  const N = S.nutrition || {}, defs = S.habitDefs || [], set = S.settings || {};
  const habits = defs.map(h => ({ name: h.name, icon: h.icon || '•', hit: !!(d && d.habits && d.habits[h.id] && d.habits[h.id].hit) }));
  const sun = new Date(now); sun.setHours(0, 0, 0, 0); sun.setDate(sun.getDate() - sun.getDay());
  const workouts = (S.workouts || []).filter(w => new Date(w.date) >= sun).length;
  const last7 = days.filter(x => x.date > dkey(new Date(now.getTime() - 7 * 864e5)) && x.date <= today);
  const drinks7 = last7.reduce((a, x) => a + ((x.n || {}).alc || 0) / DRINK_G, 0);
  const h = [...(S.health || [])].reverse().find(e => e.date === today), answered = h ? DAILY_Q.filter(k => h.a && h.a[k] != null && h.a[k] !== '').length : 0;
  const sl = d && d.habits && d.habits.sleep && d.habits.sleep.v;
  return {
    synced: payload.syncedAt || 0, today: !!d,
    cal: d ? d.cal : 0, calGoal: +N.cal || 0, p: d ? d.p : 0, pGoal: +N.p || 0,
    habitsDone: habits.filter(x => x.hit).length, habitsTotal: habits.length, habits,
    workouts, weekGoal: +set.weeklyTarget || 3, streak: X.streak || 0,
    drinks7: Math.round(drinks7 * 10) / 10, sleep: sl != null && sl !== '' && sl !== false ? +sl : null,
    checkin: answered, checkinTotal: DAILY_Q.length,
    week: days.slice(-7).map(x => ({ date: x.date, cal: x.cal })) };
}

async function token() {
  if (Keychain.contains(TOKEN_KEY)) return Keychain.get(TOKEN_KEY);
  if (!config.runsInApp) return null;
  return askToken();
}
async function askToken() {
  const a = new Alert();
  a.title = 'Connect Coach';
  a.message = 'Paste a GitHub fine-grained token that can read the coach-data repo (Contents: Read-only). It stays in this phone\'s Keychain.';
  a.addSecureTextField('github_pat_…', '');
  a.addAction('Save'); a.addCancelAction('Cancel');
  if (await a.presentAlert() === -1) return null;
  const t = a.textFieldValue(0).trim(); if (!t) return null;
  Keychain.set(TOKEN_KEY, t); return t;
}

async function load() {
  const fm = FileManager.local(), cache = fm.joinPath(fm.documentsDirectory(), 'coach-widget-cache.json');
  const t = await token(); if (!t) return { err: 'setup' };
  try {
    const r = new Request(`https://api.github.com/repos/${REPO}/contents/coach-data.json`);
    r.headers = { Authorization: 'Bearer ' + t, Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'CoachWidget' };
    r.timeoutInterval = 20;
    const txt = await r.loadString(), code = r.response && r.response.statusCode;
    if (code === 401 || code === 403 || code === 404) return { err: 'token', code };
    if (code !== 200) throw new Error('http ' + code);
    fm.writeString(cache, txt);
    return { payload: JSON.parse(txt) };
  } catch (e) {
    if (fm.fileExists(cache)) return { payload: JSON.parse(fm.readString(cache)), offline: true };
    return { err: 'offline' };
  }
}

/* ---------------- drawing ---------------- */
function ring(frac, color, size = 64, width = 7) {
  const ctx = new DrawContext(); ctx.size = new Size(size, size); ctx.opaque = false; ctx.respectScreenScale = true;
  const r = size / 2 - width / 2 - 1, c = size / 2;
  const arc = (from, to, col) => { const p = new Path(), n = Math.max(2, Math.ceil((to - from) * 90));
    for (let i = 0; i <= n; i++) { const a = -Math.PI / 2 + 2 * Math.PI * (from + (to - from) * i / n), pt = new Point(c + r * Math.cos(a), c + r * Math.sin(a)); i ? p.addLine(pt) : p.move(pt); }
    ctx.addPath(p); ctx.setStrokeColor(col); ctx.setLineWidth(width); ctx.strokePath(); };
  arc(0, 1, C.track);
  const f = Math.max(0, Math.min(1, frac)); if (f > 0.005) arc(0, f, color);
  return ctx.getImage();
}
function bar(frac, color, w = 120, h = 6) {
  const ctx = new DrawContext(); ctx.size = new Size(w, h); ctx.opaque = false; ctx.respectScreenScale = true;
  const rr = (x, wd, col) => { const p = new Path(); p.addRoundedRect(new Rect(x, 0, wd, h), h / 2, h / 2); ctx.addPath(p); ctx.setFillColor(col); ctx.fillPath(); };
  rr(0, w, C.track); const f = Math.max(0, Math.min(1, frac)); if (f > 0) rr(0, Math.max(h, w * f), color);
  return ctx.getImage();
}
function weekBars(week, goal, w = 280, h = 54) {
  const ctx = new DrawContext(); ctx.size = new Size(w, h + 14); ctx.opaque = false; ctx.respectScreenScale = true;
  const max = Math.max(goal * 1.15, ...week.map(x => x.cal), 1), bw = w / 7 - 8;
  week.forEach((x, i) => { const bh = Math.max(2, x.cal / max * h), px = i * (w / 7) + 4;
    const p = new Path(); p.addRoundedRect(new Rect(px, h - bh, bw, bh), 3, 3); ctx.addPath(p);
    ctx.setFillColor(x.cal >= goal * 0.9 && x.cal <= goal * 1.1 ? C.green : x.cal > 0 ? C.blue : C.track); ctx.fillPath();
    ctx.setTextColor(C.ink2); ctx.setFont(Font.systemFont(9)); ctx.setTextAlignedCenter();
    ctx.drawTextInRect('SMTWTFS'[new Date(x.date + 'T12:00').getDay()], new Rect(px, h + 2, bw, 12)); });
  if (goal) { const gy = h - goal / max * h, p = new Path(); p.move(new Point(0, gy)); p.addLine(new Point(w, gy)); ctx.addPath(p); ctx.setStrokeColor(new Color('#ffffff', 0.35)); ctx.setLineWidth(1); ctx.strokePath(); }
  return ctx.getImage();
}
const txt = (st, s, size, color = C.ink, bold = false) => { const t = st.addText(String(s)); t.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size); t.textColor = color; t.lineLimit = 1; t.minimumScaleFactor = 0.7; return t; };
const fmt = n => Math.round(n).toLocaleString();
function ago(ms) { if (!ms) return ''; const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? 'just now' : m < 60 ? m + 'm ago' : m < 1440 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + 'd ago'; }

function header(w, v, small) {
  const hs = w.addStack(); hs.centerAlignContent();
  txt(hs, 'COACH', small ? 11 : 12, C.blue, true); hs.addSpacer();
  txt(hs, v.today ? ago(v.synced) : 'not synced today', 10, C.ink2);
  w.addSpacer(small ? 6 : 8);
}
function ringBlock(st, frac, color, big, label, size) {
  const s = st.addStack(); s.layoutVertically(); s.centerAlignContent();
  const zs = s.addStack(); zs.size = new Size(size, size); zs.backgroundImage = ring(frac, color, size, size > 60 ? 7 : 6);
  zs.layoutVertically(); zs.addSpacer(); const row = zs.addStack(); row.addSpacer(); txt(row, big, size > 60 ? 15 : 13, C.ink, true); row.addSpacer(); zs.addSpacer();
  s.addSpacer(3); const lr = s.addStack(); lr.size = new Size(size + 10, 0); lr.addSpacer(); txt(lr, label, 10, C.ink2); lr.addSpacer();
}
function statRow(st, icon, label, value, color = C.ink) {
  const r = st.addStack(); r.centerAlignContent(); txt(r, icon, 12); r.addSpacer(5); txt(r, label, 12, C.ink2); r.addSpacer(); txt(r, value, 13, color, true);
  st.addSpacer(4);
}

function build(v, family) {
  const w = new ListWidget(); w.backgroundColor = C.bg; w.setPadding(12, 14, 12, 14);
  w.refreshAfterDate = new Date(Date.now() + 15 * 60000);
  const calLeft = v.calGoal - v.cal, calFrac = v.calGoal ? v.cal / v.calGoal : 0, pFrac = v.pGoal ? v.p / v.pGoal : 0;
  const calBig = calLeft >= 0 ? fmt(calLeft) : '+' + fmt(-calLeft);
  const checkTxt = v.checkin >= v.checkinTotal ? '✓ done' : v.checkin ? `${v.checkin}/${v.checkinTotal}` : 'not yet';
  const checkCol = v.checkin >= v.checkinTotal ? C.green : C.yellow;

  if (family === 'small') {
    header(w, v, true);
    const top = w.addStack(); top.centerAlignContent();
    ringBlock(top, calFrac, C.blue, calBig, calLeft >= 0 ? 'cal left' : 'cal over', 58); top.addSpacer(8);
    const r = top.addStack(); r.layoutVertically();
    txt(r, `${fmt(v.p)}g`, 15, C.ink, true); txt(r, `of ${v.pGoal}g protein`, 9, C.ink2); r.addSpacer(3); r.addImage(bar(pFrac, C.orange, 52, 5));
    w.addSpacer();
    const b = w.addStack(); b.centerAlignContent(); txt(b, `✅ ${v.habitsDone}/${v.habitsTotal}`, 12, C.ink, true); b.addSpacer(); txt(b, `🩺 ${v.checkin >= v.checkinTotal ? '✓' : v.checkin + '/' + v.checkinTotal}`, 12, checkCol, true);
    return w;
  }

  header(w, v, false);
  const main = w.addStack(); main.centerAlignContent();
  ringBlock(main, calFrac, C.blue, calBig, calLeft >= 0 ? 'cal left' : 'cal over', 64); main.addSpacer(10);
  ringBlock(main, pFrac, C.orange, `${fmt(v.p)}g`, `of ${v.pGoal}g`, 64); main.addSpacer(14);
  const right = main.addStack(); right.layoutVertically();
  statRow(right, '✅', 'Habits', `${v.habitsDone}/${v.habitsTotal}`, v.habitsDone >= v.habitsTotal && v.habitsTotal ? C.green : C.ink);
  statRow(right, '🏋️', 'Workouts', `${v.workouts}/${v.weekGoal}`, v.workouts >= v.weekGoal ? C.green : C.ink);
  statRow(right, '🩺', 'Check-in', checkTxt, checkCol);
  if (family !== 'large') statRow(right, '🍺', 'Drinks 7d', v.drinks7 ? String(v.drinks7) : '0', v.drinks7 > 14 ? C.red : C.ink);

  if (family === 'large') {
    statRow(right, '🍺', 'Drinks 7d', v.drinks7 ? String(v.drinks7) : '0', v.drinks7 > 14 ? C.red : C.ink);
    w.addSpacer(12);
    txt(w, 'CALORIES · LAST 7 DAYS', 10, C.ink2, true); w.addSpacer(4);
    w.addImage(weekBars(v.week, v.calGoal));
    w.addSpacer(10);
    txt(w, 'TODAY', 10, C.ink2, true); w.addSpacer(4);
    const grid = w.addStack(); grid.layoutHorizontally();
    const cols = [grid.addStack(), null, grid.addStack()]; grid.addSpacer(); cols[0].layoutVertically(); cols[2].layoutVertically();
    v.habits.slice(0, 8).forEach((h, i) => { const col = cols[i % 2 ? 2 : 0], r = col.addStack(); r.size = new Size(140, 0);
      txt(r, h.hit ? '✓' : '○', 12, h.hit ? C.green : C.ink2, true); r.addSpacer(5); txt(r, `${h.icon} ${h.name}`, 12, h.hit ? C.ink : C.ink2); r.addSpacer(); col.addSpacer(3); });
    w.addSpacer();
    const f = w.addStack(); txt(f, v.sleep != null ? `😴 ${v.sleep} h sleep` : '😴 sleep not logged', 11, C.ink2); f.addSpacer(); txt(f, v.streak ? `🔥 ${v.streak}-day streak` : '', 11, C.orange);
  }
  return w;
}
function message(title, body) {
  const w = new ListWidget(); w.backgroundColor = C.bg;
  txt(w, 'COACH', 12, C.blue, true); w.addSpacer(6); txt(w, title, 14, C.ink, true); w.addSpacer(4);
  const t = w.addText(body); t.font = Font.systemFont(11); t.textColor = C.ink2; return w;
}

/* ---------------- run ---------------- */
async function main() {
  if (config.runsInApp && Keychain.contains(TOKEN_KEY)) {
    const a = new Alert(); a.title = 'Coach widget';
    ['Preview small', 'Preview medium', 'Preview large', 'Replace GitHub token'].forEach(x => a.addAction(x)); a.addCancelAction('Close');
    const i = await a.presentSheet();
    if (i === 3) { await askToken(); return; }
    if (i < 0) return;
    const fam = ['small', 'medium', 'large'][i], res = await load();
    const w = res.payload ? build(compute(res.payload), fam) : message('Can\'t load', res.err === 'token' ? 'GitHub refused the token. Run this script again and choose Replace GitHub token.' : 'No connection and nothing cached yet.');
    await w[{ small: 'presentSmall', medium: 'presentMedium', large: 'presentLarge' }[fam]]();
    return;
  }
  const fam = config.widgetFamily || 'medium', res = await load();
  let w;
  if (res.payload) w = build(compute(res.payload), fam);
  else if (res.err === 'setup') w = message('Set up needed', 'Open Scriptable and run “Coach” once to connect your data.');
  else if (res.err === 'token') w = message('Token problem', 'GitHub refused the token. Open Scriptable, run “Coach”, choose Replace GitHub token.');
  else w = message('Offline', 'Couldn\'t reach GitHub. It will try again soon.');
  if (config.runsInWidget) Script.setWidget(w); else await w.presentMedium();
}
await main();
Script.complete();
