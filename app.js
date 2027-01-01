// Екранът: GPS, запазване, отсечки от OpenStreetMap и рисуване.
const $ = id => document.getElementById(id);
const KEY = 'sredna-gps-v1';
const OSM_URL = 'https://overpass-api.de/api/interpreter';
const OSM_QUERY = '[out:json][timeout:60];area["ISO3166-1"="BG"][admin_level=2]->.a;relation["type"="enforcement"]["enforcement"="average_speed"](area.a);out geom;';
const OSM_MAX_AGE = 7 * 24 * 3600e3;

let S = Engine.fresh();
try { const j = JSON.parse(localStorage.getItem(KEY)); if (j && j.trip) S = Object.assign(S, j); } catch (e) {}
const E = Engine.create(S);
window.__E = E;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };

const ui = { gps: 'wait', acc: null, lastFixAt: 0, done: null, doneAt: 0, flash: '', osm: '', markMsg: '', markMsgUntil: 0 };
const MARK_HELP = 'Ако отсечката я няма в картата, отбележи входа и изхода ѝ веднъж. Следващия път ще се засича сама.';
const markMsg = (text, sec) => { ui.markMsg = text; ui.markMsgUntil = Date.now() + sec * 1000; };
const fmt = (n, d = 0) => n.toLocaleString('bg-BG', { maximumFractionDigits: d });
const km = m => fmt(m / 1000, m < 10000 ? 2 : 1);
const clock = sec => { sec = Math.max(0, Math.floor(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60, p = x => String(x).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pill = (el, cls, text) => { el.className = 'pill' + (cls ? ' ' + cls : ''); el.textContent = text; };

/* ---------- GPS ---------- */
let watchId = null;
function startGps() {
  if (!navigator.geolocation) { ui.gps = 'none'; return render(); }
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = navigator.geolocation.watchPosition(p => {
    const c = p.coords, now = Date.now();
    const t = Math.abs(p.timestamp - now) < 60000 ? p.timestamp : now;   // някои браузъри дават странен часовник
    ui.gps = 'ok'; ui.acc = c.accuracy; ui.lastFixAt = now;
    const ev = E.onFix({ lat: c.latitude, lon: c.longitude, acc: c.accuracy, speed: c.speed, t });
    for (const e of ev) onEvent(e);
    save(); render();
  }, err => { ui.gps = err.code === 1 ? 'denied' : 'wait'; render(); },
  { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
function onEvent(e) {
  if (e.type === 'enter') { ui.done = null; try { navigator.vibrate?.(200); } catch (x) {} }
  if (e.type === 'exit') { ui.done = e.e; ui.doneAt = Date.now(); try { navigator.vibrate?.([150, 100, 150]); } catch (x) {} }
  if (e.type === 'abandon') { ui.flash = `Отсечката „${e.s.name}“ е прекъсната: не засякох изхода.`; }
}

/* ---------- Екранът да не гасне ---------- */
let lock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch (e) {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { keepAwake(); startGps(); } });

/* ---------- Отсечки от OpenStreetMap ---------- */
function parseOsm(json) {
  const out = [];
  for (const r of json.elements || []) {
    if (r.type !== 'relation' || !r.members) continue;
    const nodes = role => r.members.filter(m => m.type === 'node' && m.role === role && m.lat != null).map(m => ({ lat: m.lat, lon: m.lon }));
    const dev = nodes('device');
    const from = nodes('from')[0] || dev[0], to = nodes('to')[0] || (dev.length > 1 ? dev[dev.length - 1] : null);
    if (!from || !to || Engine.hav(from, to) < 200) continue;
    const t = r.tags || {}, lim = parseInt(t.maxspeed, 10);
    out.push({ id: 'o' + r.id, name: t.name || t.ref || 'Отсечка ' + r.id, limit: lim > 0 ? lim : null, from, to, len: null, brg: Engine.bearing(from, to), tol: 100, src: 'osm' });
  }
  return out;
}
async function loadOsm(force) {
  if (!force && S.osm.t && Date.now() - S.osm.t < OSM_MAX_AGE) return;
  ui.osm = 'Зареждам отсечките от OpenStreetMap…'; render();
  try {
    const res = await fetch(OSM_URL, { method: 'POST', body: 'data=' + encodeURIComponent(OSM_QUERY), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    S.osm = { t: Date.now(), list: parseOsm(await res.json()) };
    ui.osm = ''; save();
  } catch (e) { ui.osm = 'Не успях да заредя отсечките от OpenStreetMap (' + e.message + '). Опитай пак, когато имаш интернет.'; }
  render();
}

/* ---------- Рисуване ---------- */
function render() {
  const now = Date.now(), v = E.view(now), stale = ui.gps === 'ok' && now - ui.lastFixAt > 10000;
  const g = $('gps');
  if (ui.gps === 'none') pill(g, 'bad', 'Този браузър няма GPS');
  else if (ui.gps === 'denied') pill(g, 'bad', 'Няма достъп до местоположението. Разреши го от настройките на браузъра.');
  else if (ui.gps === 'wait') pill(g, '', 'Търся GPS…');
  else if (stale) pill(g, 'warn', 'Няма GPS сигнал');
  else if (E.rt.weak) pill(g, 'warn', `Слаб GPS: ±${fmt(ui.acc)} м`);
  else pill(g, 'ok', `GPS ±${fmt(ui.acc)} м`);

  $('v-now').textContent = v.speed == null || stale ? '–' : fmt(v.speed);

  const sec = $('sec'), live = $('sec-live'), done = ui.done && now - ui.doneAt < 90000 ? ui.done : null;
  if (v.sec) {
    const x = v.sec, s = x.s;
    sec.dataset.state = 'active';
    $('sec-sign').textContent = s.limit || '?';
    $('sec-kicker').textContent = 'В отсечка';
    $('sec-name').textContent = s.name;
    $('sec-info').textContent = s.len ? `${km(x.trav)} от ${km(s.len)} км` : `${km(x.trav)} км изминати`;
    live.hidden = false;
    $('sec-avg').textContent = x.avg == null ? '–' : fmt(x.avg, 1);
    $('sec-time').textContent = clock(x.el);
    $('sec-bar').style.width = x.frac == null ? '0' : x.frac * 100 + '%';
    const p = $('sec-pill');
    if (!s.limit) pill(p, '', 'Няма данни за ограничението');
    else if (x.status === 'ok') pill(p, 'ok', 'Под ограничението си');
    else if (x.status === 'bad' && x.target != null) pill(p, 'bad', `Над ограничението. Карай до ${fmt(Math.floor(x.target))} км/ч до края.`);
    else if (x.status === 'bad') pill(p, 'bad', `Над ограничението с ${fmt(x.avg - s.limit, 1)} км/ч`);
    else pill(p, '', 'Изчислявам…');
  } else if (done) {
    sec.dataset.state = 'done';
    $('sec-sign').textContent = done.limit || '?';
    $('sec-kicker').textContent = 'Последна отсечка';
    $('sec-name').textContent = done.name;
    $('sec-info').textContent = `${km(done.dist)} км${done.approx ? ' (по GPS)' : ''}`;
    live.hidden = false;
    $('sec-avg').textContent = fmt(done.avg, 1);
    $('sec-time').textContent = clock(done.time);
    $('sec-bar').style.width = '100%';
    const p = $('sec-pill'), over = done.limit ? done.avg - done.limit : null;
    if (over == null) pill(p, '', 'Няма данни за ограничението');
    else if (over > 0) pill(p, 'bad', `Над ограничението с ${fmt(over, 1)} км/ч`);
    else pill(p, 'ok', `Под ограничението с ${fmt(-over, 1)} км/ч`);
  } else {
    sec.dataset.state = 'idle'; live.hidden = true;
    const n = v.near;
    $('sec-sign').textContent = n && n.s.limit ? n.s.limit : '–';
    $('sec-kicker').textContent = n ? 'Най-близка отсечка' : 'Отсечка';
    $('sec-name').textContent = n ? n.s.name : 'Няма отсечка наблизо';
    $('sec-info').textContent = ui.flash || (n ? `на ${km(n.d)} км по права линия. Ще я засека сам.` : 'Входът и изходът се засичат автоматично.');
  }

  const t = v.trip;
  $('t-avg-m').textContent = t.avgM == null ? '–' : fmt(t.avgM, 1) + ' км/ч';
  $('t-avg-a').textContent = t.avgA == null ? '–' : fmt(t.avgA, 1) + ' км/ч';
  $('t-dist').textContent = km(t.dist) + ' км';
  $('t-time').textContent = clock(t.time);

  const mark = $('mark');
  mark.disabled = !E.rt.fix;
  mark.textContent = S.mark ? 'Отбележи изход' : 'Отбележи вход';
  mark.className = 'btn' + (S.mark ? ' stop' : '');
  $('mark-cancel').hidden = !S.mark;
  $('mark-help').textContent = now < ui.markMsgUntil ? ui.markMsg
    : S.mark ? `Записвам: ${km(S.odo - S.mark.odo)} км от входа. Натисни „Отбележи изход“ при края на отсечката.` : MARK_HELP;
  document.querySelectorAll('#mark-lim button').forEach(b => b.setAttribute('aria-pressed', Number(b.dataset.lim) === S.markLim));

  $('secs-count').textContent = `${S.own.length} мои · ${S.osm.list.length} от картата`;
  $('osm-status').textContent = ui.osm || (S.osm.t
    ? (S.osm.list.length ? `От OpenStreetMap са заредени ${S.osm.list.length} отсечки за България, последно на ${new Date(S.osm.t).toLocaleDateString('bg-BG')}. Картата се попълва от доброволци и може да е непълна.` : 'В OpenStreetMap няма описани отсечки за средна скорост в България. Ползвай собствени отсечки.')
    : 'Отсечките от OpenStreetMap още не са заредени.');
  $('log-count').textContent = S.log.length ? S.log.length + ' преминавания' : 'празна';
}
function renderLists() {
  $('own-list').innerHTML = S.own.map((s, i) => `<div class="item"><div><b>${esc(s.name)}</b><span class="muted">${km(s.len)} км · ${s.limit} км/ч</span></div><button class="x" data-del="${i}" aria-label="Изтрий ${esc(s.name)}">×</button></div>`).join('');
  $('log').innerHTML = S.log.map(e => {
    const cls = e.limit ? (e.avg > e.limit ? 'bad' : 'ok') : '';
    return `<div class="item"><div><b>${esc(e.name)}</b><span class="muted">${new Date(e.t).toLocaleString('bg-BG', { dateStyle: 'short', timeStyle: 'short' })} · ${km(e.dist)} км за ${clock(e.time)}${e.limit ? ' · лимит ' + e.limit : ''}</span></div><span class="r ${cls}">${fmt(e.avg, 1)}</span></div>`;
  }).join('');
  $('log-clear').hidden = !S.log.length;
}

/* ---------- Бутони ---------- */
$('mark').addEventListener('click', () => {
  if (!S.mark) { if (E.markIn()) { ui.flash = ''; ui.markMsgUntil = 0; } }
  else {
    const r = E.markOut();
    if (r.err) markMsg(`Още не мога да запиша изход: изминати са ${fmt(S.odo - S.mark.odo)} м от входа, а отсечката трябва да е поне 200 м. Продължи да караш или натисни „Откажи записа“.`, 8);
    if (r.e) { ui.done = r.e; ui.doneAt = Date.now(); markMsg(`Записах „${r.s.name}“. Следващия път ще се засече сама.`, 15); }
  }
  save(); render(); renderLists();
});
$('mark-cancel').addEventListener('click', () => { S.mark = null; ui.markMsgUntil = 0; save(); render(); });
$('mark-lim').addEventListener('click', e => { const b = e.target.closest('[data-lim]'); if (b) { S.markLim = Number(b.dataset.lim); save(); render(); } });
$('trip-reset').addEventListener('click', () => { E.resetTrip(); save(); render(); });
$('osm-refresh').addEventListener('click', () => loadOsm(true));
$('own-list').addEventListener('click', e => { const b = e.target.closest('[data-del]'); if (b) { S.own.splice(+b.dataset.del, 1); save(); render(); renderLists(); } });
$('log-clear').addEventListener('click', () => { S.log = []; save(); render(); renderLists(); });

let logLen = -1;
setInterval(() => { render(); if (S.log.length !== logLen) { logLen = S.log.length; renderLists(); } }, 1000);
render(); renderLists(); startGps(); keepAwake(); loadOsm(false);
