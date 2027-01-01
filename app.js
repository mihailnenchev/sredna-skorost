// Екранът: GPS, запазване, звук, отсечки от OpenStreetMap и рисуване.
const $ = id => document.getElementById(id);
const KEY = 'sredna-gps-v1';
// Пробват се по ред; вторият е резервен публичен сървър за същите данни
const OSM_URLS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const OSM_QUERY = '[out:json][timeout:60];area["ISO3166-1"="BG"][admin_level=2]->.a;relation["type"="enforcement"]["enforcement"="average_speed"](area.a);out geom;';
const OSM_MAX_AGE = 7 * 24 * 3600e3;
const APK_URL = 'https://github.com/mihailnenchev/sredna-skorost/releases/latest/download/sredna-skorost.apk';
const IDLE_STOP = 15 * 60e3;     // автоматично спиране след толкова престой
const TRIP_GAP = 30 * 60e3;      // след такава пауза започва ново пътуване

// В Android приложението GPS и звукът идват от телефона, не от браузъра
const NATIVE = !!window.AndroidBridge;
let S = Engine.fresh();
try { const j = JSON.parse(localStorage.getItem(KEY)); if (j && j.trip) S = Object.assign(S, j); } catch (e) {}
// Двуезичен текст: L('български', 'English')
const L = (bg, en) => S.lang === 'en' ? en : bg;
const LOC = () => S.lang === 'en' ? 'en-GB' : 'bg-BG';
const KMH = () => L('км/ч', 'km/h'), KM = () => L('км', 'km'), M = () => L('м', 'm');
const DATA_KEY = KEY + '-data';
const DATA_URL = NATIVE ? 'https://mihailnenchev.github.io/sredna-skorost/data.json' : 'data.json';
let BUILTIN = typeof BUILTIN_SECTIONS !== 'undefined' ? BUILTIN_SECTIONS : [];
let SEC_VER = typeof BUILTIN_VERSION !== 'undefined' ? BUILTIN_VERSION : '';
let CAMS = typeof CAMERAS !== 'undefined' ? CAMERAS : [];
let CAM_VER = typeof CAMERAS_VERSION !== 'undefined' ? CAMERAS_VERSION : '';
// Приема само данни с очакваната форма; всичко друго се отхвърля
function validData(d) {
  const pt = p => p && typeof p.lat === 'number' && typeof p.lon === 'number' && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d.sectionsVersion) && /^\d{4}-\d{2}-\d{2}$/.test(d.camerasVersion)
    && Array.isArray(d.sections) && d.sections.length >= 40 && d.sections.length <= 600
    && d.sections.every(s => typeof s.id === 'string' && typeof s.name === 'string' && s.name.length <= 200 && pt(s.from) && pt(s.to) && s.len > 0 && s.limit > 0 && s.limit <= 140)
    && Array.isArray(d.cameras) && d.cameras.length >= 50 && d.cameras.length <= 5000
    && d.cameras.every(c => Array.isArray(c) && c.length === 3 && c.every(n => typeof n === 'number'));
}
function useData(d) {   // по-новите от двете: вградените или изтеглените
  if (!validData(d)) return false;
  if (d.sectionsVersion >= SEC_VER) { BUILTIN = d.sections; SEC_VER = d.sectionsVersion; }
  if (d.camerasVersion >= CAM_VER) { CAMS = d.cameras; CAM_VER = d.camerasVersion; }
  return true;
}
try { useData(JSON.parse(localStorage.getItem(DATA_KEY))); } catch (e) {}
if (!S.lims) S.lims = {};
if (S.cams == null) S.cams = true;
if (!S.myCams) S.myCams = [];
if (!S.vehicle) S.vehicle = 'car';
if (!S.trips) S.trips = [];
if (!S.lang) S.lang = 'bg';
if (typeof S.corr !== 'number') S.corr = 0;
const E = Engine.create(S, BUILTIN, CAMS);
window.__E = E;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };

const ui = { gps: 'wait', acc: null, lastFixAt: 0, done: null, doneAt: 0, flash: '', flashUntil: 0, data: '', camMsg: '', camMsgUntil: 0, osm: '', markMsg: '', markMsgUntil: 0, status: 'none', saidAt: 0, endSaid: '', hud: false, lastMoveAt: Date.now(), carGoneAt: 0 };
const fmt = (n, d = 0) => n.toLocaleString(LOC(), { maximumFractionDigits: d });
const km = m => fmt(m / 1000, m < 10000 ? 2 : 1);
const clock = sec => { sec = Math.max(0, Math.floor(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60, p = x => String(x).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pill = (el, cls, text) => { el.className = 'pill' + (cls ? ' ' + cls : ''); el.textContent = text; };
const markMsg = (text, sec) => { ui.markMsg = text; ui.markMsgUntil = Date.now() + sec * 1000; };
// Показаната скорост с корекцията на потребителя (за да съвпада с километража); сметките ползват истинската
const shown = v => v * (1 + (S.corr || 0) / 100);

/* ---------- Език ---------- */
function applyLang() {
  const en = S.lang === 'en';
  document.documentElement.lang = en ? 'en' : 'bg';
  document.title = L('Средна скорост GPS', 'Average speed GPS');
  $('title').innerHTML = L('Средна <span>скорост</span>', 'Average <span>speed</span>');
  document.querySelectorAll('[data-en]').forEach(el => { if (el.dataset.bg == null) el.dataset.bg = el.textContent; el.textContent = en ? el.dataset.en : el.dataset.bg; });
  document.querySelectorAll('[data-en-ph]').forEach(el => { if (el.dataset.bgPh == null) el.dataset.bgPh = el.placeholder; el.placeholder = en ? el.dataset.enPh : el.dataset.bgPh; });
  if (NATIVE) { try { AndroidBridge.setLang(S.lang); } catch (e) {} }
  findVoice();
}

/* ---------- Звук: сигнал винаги, глас само ако телефонът има глас за избрания език ---------- */
let actx = null, bgVoice = null;
function findVoice() { if (NATIVE) return; try { const re = S.lang === 'en' ? /^en/i : /^bg/i; bgVoice = speechSynthesis.getVoices().find(v => re.test(v.lang)) || null; } catch (e) {} }
if ('speechSynthesis' in window) { findVoice(); speechSynthesis.addEventListener?.('voiceschanged', () => { findVoice(); render(); }); }
function beep(n, freq) {
  if (!S.sound || !actx) return;
  try {
    for (let i = 0; i < n; i++) {
      const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime + i * 0.28;
      o.frequency.value = freq; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      o.start(t); o.stop(t + 0.22);
    }
  } catch (e) {}
}
function say(text, beeps = 1, freq = 880) {
  if (!S.sound) return;
  if (NATIVE) { try { AndroidBridge.say(text, beeps); } catch (e) {} return; }
  beep(beeps, freq);
  if (!bgVoice) return;
  try { const u = new SpeechSynthesisUtterance(text); u.voice = bgVoice; u.lang = bgVoice.lang; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) {}
}
function soundOn() {   // вика се от натискане, иначе браузърът не пуска звук
  if (NATIVE) { actx = actx || {}; return; }
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); } catch (e) {}
}

/* ---------- Дневник на пътуванията ---------- */
function archiveTrip() {
  const t = S.trip;
  if (t.startT && t.dist >= 500) {
    S.trips.unshift({ t: t.startT, dist: t.dist, time: (t.lastT - t.startT) / 1000, moving: t.moving });
    S.trips.length = Math.min(S.trips.length, 200);
  }
  E.resetTrip();
}

/* ---------- GPS ---------- */
let watchId = null, statusText = '', bubbleText = '', statusAt = 0;
function bubble(v) {   // двата реда и цветът за плаващото прозорче и за HUD
  const x = v.sec;
  return {
    big: v.speed == null ? '–' : fmt(shown(v.speed)),
    small: x ? `${L('ср.', 'avg')} ${x.avg == null ? '–' : fmt(x.avg)}${x.s.limit ? ' / ' + x.s.limit : ''}` : (v.cam ? `${L('камера', 'camera')} ${fmt(Math.round(v.cam.d / 10) * 10)} ${M()}` : (S.road && road.limit ? `${L('ограничение', 'limit')} ${road.limit}` : KMH())),
    state: x ? (x.status === 'bad' ? 'bad' : 'ok') : (v.cam ? 'warn' : 'idle')
  };
}
function handleFix(f) {
  const now = Date.now();
  ui.gps = 'ok'; ui.acc = f.acc; ui.lastFixAt = now;
  if (S.trip.lastT && f.t - S.trip.lastT > TRIP_GAP) { archiveTrip(); renderLists(); }
  const ev = E.onFix(f);
  if (E.rt.speed > 0.8) ui.lastMoveAt = now;
  for (const e of ev) onEvent(e);
  watchStatus(f.t);
  roadLimit(f); roadWatch(f);
  if (NATIVE && now - statusAt > 1000) {   // текстът в известието, докато екранът е заключен
    const v = E.view(f.t), x = v.sec, b = bubble(v);
    const text = x ? `${x.s.name}: ${L('средна', 'average')} ${x.avg == null ? '–' : fmt(x.avg)}${x.s.limit ? L(' при ограничение ', ' with limit ') + x.s.limit : ''}` : `${L('Скорост', 'Speed')} ${b.big} ${KMH()}`;
    if (text !== statusText || b.big + b.small !== bubbleText) {
      statusText = text; bubbleText = b.big + b.small; statusAt = now;
      try { AndroidBridge.update(text, b.big, b.small, b.state); } catch (e) {}
    }
  }
  save(); render();
}
function startGps() {
  if (NATIVE) { try { AndroidBridge.start(); } catch (e) {} return render(); }
  if (!navigator.geolocation) { ui.gps = 'none'; return render(); }
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = navigator.geolocation.watchPosition(p => {
    const c = p.coords, now = Date.now();
    const t = Math.abs(p.timestamp - now) < 60000 ? p.timestamp : now;   // някои браузъри дават странен часовник
    handleFix({ lat: c.latitude, lon: c.longitude, acc: c.accuracy, speed: c.speed, t });
  }, err => { ui.gps = err.code === 1 ? 'denied' : 'wait'; render(); },
  { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
// Вика се от Android при всяка GPS точка; скорост -1 значи, че приемникът не я дава
window.__nativeFix = (lat, lon, acc, speed, t) => handleFix({ lat, lon, acc, speed: speed < 0 ? null : speed, t });
window.__nativeGps = state => { ui.gps = state; render(); };
window.__nativeVoice = has => { bgVoice = has ? {} : null; render(); };
// Bluetooth на колата се е разкачил или свързал отново
window.__nativeCar = connected => { ui.carGoneAt = connected ? 0 : Date.now(); };
function onEvent(e) {
  const lim = e.s && e.s.limit ? L(` Ограничение ${e.s.limit}.`, ` Limit ${e.s.limit}.`) : '';
  if (e.type === 'cam') { const d = fmt(Math.max(50, Math.round(e.d / 50) * 50)); say(L(`Камера след ${d} метра.`, `Camera in ${d} metres.`) + (e.limit ? L(` Ограничение ${e.limit}.`, ` Limit ${e.limit}.`) : ''), 2, 990); }
  if (e.type === 'ahead') {
    ui.flashUntil = Date.now() + 60000;
    const d = fmt(Math.round(e.d / 50) * 50), d2 = fmt(Math.round(e.d / 100) * 100);
    ui.flash = L(`Наближаваш „${e.s.name}“: след около ${d} м.`, `Approaching “${e.s.name}”: in about ${d} m.`);
    say(L(`След ${d2} метра започва отсечка за средна скорост.`, `Average speed section starts in ${d2} metres.`) + lim, 1, 660);
  }
  if (e.type === 'enter') { ui.done = null; ui.flash = ''; ui.status = 'none'; ui.endSaid = ''; try { navigator.vibrate?.(200); } catch (x) {} say(L('Влизаш в отсечка.', 'Entering a section.') + lim, 1); }
  if (e.type === 'exit') {
    ui.done = e.e; ui.doneAt = Date.now(); try { navigator.vibrate?.([150, 100, 150]); } catch (x) {}
    const l = e.e.lim || e.e.limit, verdict = l ? (e.e.avg > l ? L(' Над ограничението.', ' Over the limit.') : L(' Под ограничението.', ' Under the limit.')) : '';
    say(L(`Край на отсечката. Средна скорост ${fmt(e.e.avg)}.`, `End of section. Average speed ${fmt(e.e.avg)}.`) + verdict, 2);
  }
  if (e.type === 'abandon') { ui.flashUntil = Date.now() + 60000; ui.flash = L(`Отсечката „${e.s.name}“ е прекъсната: не засякох изхода.`, `Section “${e.s.name}” was dropped: the exit was not detected.`); say(L('Отсечката е прекъсната.', 'Section dropped.'), 1, 440); }
}
// Казва на глас, когато средната мине над ограничението или се върне под него, и преди края на отсечката
function watchStatus(now) {
  const x = E.view(now).sec;
  if (!x) { ui.status = 'none'; return; }
  if (x.el < 15) return;   // първите секунди средната е твърде неточна за предупреждение
  const len = x.s.len, thr = !len ? 0 : len >= 5000 ? 2000 : len >= 2500 ? 1000 : 0, rem = len ? len - x.trav : null, key = S.active.id + ':' + S.active.tIn;
  if (thr && rem <= thr && rem > thr / 2 && ui.endSaid !== key && x.avg != null) {
    ui.endSaid = key; ui.saidAt = now;
    const go = x.status === 'bad' && x.target != null ? L(` Карай до ${fmt(Math.floor(x.target))}.`, ` Keep to ${fmt(Math.floor(x.target))}.`) : '';
    say(L(`${thr === 2000 ? 'Остават 2 километра' : 'Остава 1 километър'} до края на отсечката. Средна ${fmt(x.avg)}.`, `${thr / 1000} ${thr === 2000 ? 'kilometres' : 'kilometre'} to the end of the section. Average ${fmt(x.avg)}.`) + go, 1, 660);
    if (x.status !== 'none') ui.status = x.status;
    return;
  }
  if (x.status === 'bad' && ui.status !== 'bad' && now - ui.saidAt > 15000) {
    ui.saidAt = now;
    say(x.target != null ? L(`Над ограничението си. Карай до ${fmt(Math.floor(x.target))} до края.`, `Over the limit. Keep to ${fmt(Math.floor(x.target))} until the end.`) : L('Над ограничението си.', 'Over the limit.'), 3, 1200);
  } else if (x.status === 'ok' && ui.status === 'bad') say(L('Отново си под ограничението.', 'Back under the limit.'), 1, 660);
  if (x.status !== 'none') ui.status = x.status;
}

/* ---------- Екранът да не гасне ---------- */
async function keepAwake() {
  try { if ('wakeLock' in navigator && document.visibilityState === 'visible') await navigator.wakeLock.request('screen'); } catch (e) {}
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
  ui.osm = 'load'; render();
  let err = '';
  for (const url of OSM_URLS) {
    try {
      const res = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(OSM_QUERY), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      S.osm = { t: Date.now(), list: parseOsm(await res.json()) };
      ui.osm = ''; save(); return render();
    } catch (e) { err = e.message; }
  }
  ui.osm = 'err:' + err;
  render();
}

/* ---------- Обновяване на вградените списъци от сайта ---------- */
async function loadData(force) {
  if (!force && S.dataAt && Date.now() - S.dataAt < 24 * 3600e3) return;
  try {
    const res = await fetch(DATA_URL, { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const d = await res.json();
    if (!useData(d)) throw new Error('format');
    try { localStorage.setItem(DATA_KEY, JSON.stringify(d)); } catch (e) {}
    S.dataAt = Date.now(); ui.data = '';
    E.setData(BUILTIN, CAMS); save(); renderLists();
  } catch (e) { ui.data = 'err:' + e.message; }
  render();
}

/* ---------- Ограничение на пътя от OpenStreetMap (опитно) ---------- */
const road = { limit: null, at: 0, pos: null, busy: false, overSince: 0, saidAt: 0 };
async function roadLimit(f) {
  if (!S.road || road.busy || !(E.rt.speed > 3)) return;
  if (f.t - road.at < 15000 || (road.pos && Engine.hav(road.pos, f) < 150)) return;
  road.busy = true; road.at = f.t; road.pos = { lat: f.lat, lon: f.lon };
  const q = `[out:json][timeout:10];way(around:20,${f.lat.toFixed(5)},${f.lon.toFixed(5)})[highway][maxspeed];out tags;`;
  try {
    const res = await fetch(OSM_URLS[0], { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    road.limit = Engine.pickLimit((await res.json()).elements);
  } catch (e) { road.limit = null; }
  road.busy = false; render();
}
function roadWatch(f) {   // предупреждава след 5 секунди над ограничението на пътя, най-често веднъж на 2 минути
  const lim = S.road && road.limit ? Engine.eff(S, road.limit) : null, v = E.rt.speed == null ? 0 : E.rt.speed * 3.6;
  if (!lim || v <= lim || S.active) { road.overSince = 0; return; }
  if (!road.overSince) road.overSince = f.t;
  if (f.t - road.overSince >= 5000 && f.t - road.saidAt > 120000) { road.saidAt = f.t; say(L(`Караш над ограничението от ${road.limit}.`, `You are over the ${road.limit} limit.`), 2, 1200); }
}

/* ---------- Рисуване ---------- */
function render() {
  const now = Date.now(), v = E.view(now), stale = ui.gps === 'ok' && now - ui.lastFixAt > 10000;
  const g = $('gps');
  if (ui.gps === 'none') pill(g, 'bad', L('Този браузър няма GPS', 'This browser has no GPS'));
  else if (ui.gps === 'denied') pill(g, 'bad', NATIVE ? L('Няма достъп до местоположението. Разреши го от настройките на телефона.', 'No access to location. Allow it in the phone settings.') : L('Няма достъп до местоположението. Разреши го от настройките на браузъра.', 'No access to location. Allow it in the browser settings.'));
  else if (ui.gps === 'off') pill(g, 'bad', L('GPS на телефона е изключен', 'Phone GPS is off'));
  else if (ui.gps === 'wait') pill(g, '', L('Търся GPS…', 'Looking for GPS…'));
  else if (stale) pill(g, 'warn', L('Няма GPS сигнал', 'No GPS signal'));
  else if (E.rt.weak) pill(g, 'warn', L(`Слаб GPS: ±${fmt(ui.acc)} м`, `Weak GPS: ±${fmt(ui.acc)} m`));
  else pill(g, 'ok', `GPS ±${fmt(ui.acc)} ${M()}`);

  $('v-now').textContent = v.speed == null || stale ? '–' : fmt(shown(v.speed));

  const rl = $('road-limit');
  rl.hidden = !(S.road && road.limit) || stale;
  if (road.limit) { rl.textContent = road.limit; rl.classList.toggle('over', v.speed > Engine.eff(S, road.limit)); }

  const cam = $('cam');
  cam.hidden = !v.cam || stale;
  if (v.cam) pill(cam, v.cam.limit && v.speed > v.cam.limit ? 'bad' : 'warn', `${v.cam.mine ? L('Твоя камера', 'Your camera') : L('Камера', 'Camera')} ${L('след', 'in')} ${fmt(Math.round(v.cam.d / 10) * 10)} ${M()}${v.cam.limit ? L(' · ограничение ', ' · limit ') + v.cam.limit : ''}`);
  $('cam-add').disabled = !E.rt.fix;
  $('cam-add-help').textContent = now < ui.camMsgUntil ? ui.camMsg : L(`Отбелязани от теб: ${S.myCams.length}. Натисни, когато минаваш покрай камера, която липсва в списъка.`, `Marked by you: ${S.myCams.length}. Press when you pass a camera that is missing from the list.`);

  const sec = $('sec'), live = $('sec-live'), done = ui.done && now - ui.doneAt < 90000 ? ui.done : null;
  $('sec-avg-l').textContent = L('Средна в отсечката', 'Section average');
  if (v.sec) {
    const x = v.sec, s = x.s;
    sec.dataset.state = 'active';
    $('sec-sign').textContent = s.limit || '?';
    $('sec-kicker').textContent = L('В отсечка', 'In section');
    $('sec-name').textContent = s.name;
    $('sec-info').textContent = s.len ? L(`${km(x.trav)} от ${km(s.len)} км · остават ${km(Math.max(0, s.len - x.trav))}`, `${km(x.trav)} of ${km(s.len)} km · ${km(Math.max(0, s.len - x.trav))} left`) : L(`${km(x.trav)} км изминати`, `${km(x.trav)} km travelled`);
    live.hidden = false;
    $('sec-avg').textContent = x.avg == null ? '–' : fmt(x.avg, 1);
    $('sec-time').textContent = clock(x.el);
    $('sec-bar').style.width = x.frac == null ? '0' : x.frac * 100 + '%';
    const p = $('sec-pill');
    if (!s.limit) pill(p, '', L('Няма данни за ограничението', 'No limit data'));
    else if (x.status === 'ok') pill(p, 'ok', L('Под ограничението си', 'Under the limit'));
    else if (x.status === 'bad' && x.target != null) pill(p, 'bad', L(`Над ограничението. Карай до ${fmt(Math.floor(x.target))} км/ч до края.`, `Over the limit. Keep to ${fmt(Math.floor(x.target))} km/h until the end.`));
    else if (x.status === 'bad') pill(p, 'bad', L(`Над ограничението с ${fmt(x.avg - x.lim, 1)} км/ч`, `Over the limit by ${fmt(x.avg - x.lim, 1)} km/h`));
    else pill(p, '', L('Изчислявам…', 'Calculating…'));
  } else if (done) {
    sec.dataset.state = 'done';
    $('sec-sign').textContent = done.limit || '?';
    $('sec-kicker').textContent = L('Последна отсечка', 'Last section');
    $('sec-name').textContent = done.name;
    $('sec-info').textContent = `${km(done.dist)} ${KM()}${done.approx ? L(' (по GPS)', ' (by GPS)') : ''}`;
    live.hidden = false;
    $('sec-avg').textContent = fmt(done.avg, 1);
    $('sec-time').textContent = clock(done.time);
    $('sec-bar').style.width = '100%';
    const p = $('sec-pill'), l = done.lim || done.limit, over = l ? done.avg - l : null;
    if (over == null) pill(p, '', L('Няма данни за ограничението', 'No limit data'));
    else if (over > 0) pill(p, 'bad', L(`Над ограничението с ${fmt(over, 1)} км/ч`, `Over the limit by ${fmt(over, 1)} km/h`));
    else pill(p, 'ok', L(`Под ограничението с ${fmt(-over, 1)} км/ч`, `Under the limit by ${fmt(-over, 1)} km/h`));
  } else {
    sec.dataset.state = 'idle'; live.hidden = true;
    const n = v.near;
    $('sec-sign').textContent = n && n.s.limit ? n.s.limit : '–';
    $('sec-kicker').textContent = n ? L('Най-близка отсечка', 'Nearest section') : L('Отсечка', 'Section');
    $('sec-name').textContent = n ? n.s.name : L('Няма отсечка наблизо', 'No section nearby');
    $('sec-info').textContent = (now < ui.flashUntil ? ui.flash : '') || (n ? L(`на ${km(n.d)} км по права линия. Ще я засека сам.`, `${km(n.d)} km away in a straight line. It is detected automatically.`) : L('Входът и изходът се засичат автоматично.', 'Entry and exit are detected automatically.'));
  }

  const t = v.trip;
  $('t-avg-m').textContent = t.avgM == null ? '–' : fmt(t.avgM, 1) + ' ' + KMH();
  $('t-avg-a').textContent = t.avgA == null ? '–' : fmt(t.avgA, 1) + ' ' + KMH();
  $('t-dist').textContent = km(t.dist) + ' ' + KM();
  $('t-time').textContent = clock(t.time);

  const mark = $('mark');
  mark.disabled = !E.rt.fix;
  mark.textContent = S.mark ? L('Отбележи изход', 'Mark exit') : L('Отбележи вход', 'Mark entry');
  mark.className = 'btn' + (S.mark ? ' stop' : '');
  $('mark-cancel').hidden = !S.mark;
  $('mark-help').textContent = now < ui.markMsgUntil ? ui.markMsg
    : S.mark ? L(`Записвам: ${km(S.odo - S.mark.odo)} км от входа. Натисни „Отбележи изход“ при края на отсечката.`, `Recording: ${km(S.odo - S.mark.odo)} km from the entry. Press “Mark exit” at the end of the section.`)
    : L('Ако отсечката я няма в картата, отбележи входа и изхода ѝ веднъж. Следващия път ще се засича сама.', 'If a section is not in the list, mark its entry and exit once. Next time it is detected automatically.');
  document.querySelectorAll('#mark-lim button').forEach(b => b.setAttribute('aria-pressed', Number(b.dataset.lim) === S.markLim));

  const snd = $('sound');
  snd.setAttribute('aria-pressed', !!S.sound);
  snd.textContent = S.sound ? (actx ? L('Звук: вкл.', 'Sound: on') : L('Звук: натисни', 'Sound: tap')) : L('Звук: изкл.', 'Sound: off');
  $('sound-help').textContent = !S.sound ? L('Звукът е изключен. Включва се от бутона горе.', 'Sound is off. Turn it on with the button at the top.')
    : !actx ? L('Натисни бутона „Звук“ горе веднъж след отваряне: браузърът пуска звук само след докосване.', 'Tap the “Sound” button at the top once after opening: the browser plays sound only after a touch.')
    : bgVoice ? L('Звукът е включен с български глас.', 'Sound is on with an English voice.') : L('Звукът е включен. Телефонът няма български глас, затова ще чуваш само сигнали: един при вход, три бързи при превишена средна, два при изход.', 'Sound is on. The phone has no English voice, so you will hear beeps only: one on entry, three quick ones when the average is over, two on exit.');
  $('cams').setAttribute('aria-pressed', !!S.cams);
  $('cams').textContent = S.cams ? L('Камери: вкл.', 'Cameras: on') : L('Камери: изкл.', 'Cameras: off');
  $('cams-help').textContent = L(`Предупреждава за ${CAMS.length} стационарни камери от OpenStreetMap (данни от ${CAM_VER || '–'}) и за ${S.myCams.length} отбелязани от теб, когато са напред по посоката ти. Списъкът се попълва от доброволци и е непълен. Мобилни полицейски камери не се засичат.`, `Warns about ${CAMS.length} fixed cameras from OpenStreetMap (data from ${CAM_VER || '–'}) and ${S.myCams.length} marked by you, when they are ahead in your direction. The list is maintained by volunteers and is incomplete. Mobile police cameras are not detected.`);
  document.querySelectorAll('#vehicle button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === S.vehicle));
  document.querySelectorAll('#lang button').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === S.lang));
  $('road').setAttribute('aria-pressed', !!S.road);
  $('road').textContent = S.road ? L('Ограничение на пътя: вкл.', 'Road limit: on') : L('Ограничение на пътя: изкл.', 'Road limit: off');
  $('corr-help').textContent = S.corr ? L(`При истински 100 км/ч ще показвам ${fmt(shown(100), 1)}. Корекцията сменя само показаната моментна скорост; средните и предупрежденията се смятат с истинската скорост по GPS.`, `At a true 100 km/h the display shows ${fmt(shown(100), 1)}. The correction changes only the displayed current speed; averages and warnings use the true GPS speed.`)
    : L('Ако километражът на колата показва повече от приложението, въведи разликата в проценти (например 4), за да съвпадат. Средните се смятат винаги с истинската скорост.', 'If the car speedometer shows more than the app, enter the difference in percent (for example 4) to make them match. Averages always use the true speed.');
  $('data-status').textContent = ui.data === 'load' ? L('Проверявам…', 'Checking…') : ui.data.startsWith('err:') ? L(`Не успях да проверя за нови списъци (${ui.data.slice(4)}).`, `Could not check for new lists (${ui.data.slice(4)}).`)
    : L(`Списъците се проверяват за обновление веднъж на ден. Отсечки: версия ${SEC_VER || '–'}. Камери: версия ${CAM_VER || '–'}.`, `The lists are checked for updates once a day. Sections: version ${SEC_VER || '–'}. Cameras: version ${CAM_VER || '–'}.`);
  if (NATIVE) renderNative();
  document.querySelectorAll('#tol-unit button').forEach(b => b.setAttribute('aria-pressed', b.dataset.unit === S.tol.unit));
  $('tol-help').textContent = S.tol.v > 0 ? L(`При ограничение 90 ще предупреждавам над ${fmt(Engine.eff(S, 90), 1)} км/ч средна.`, `With a limit of 90 the warning comes above an average of ${fmt(Engine.eff(S, 90), 1)} km/h.`) : L('Без толеранс: предупреждавам точно над ограничението. Стойността я решаваш ти.', 'No tolerance: the warning comes right above the limit. The value is your decision.');

  $('secs-count').textContent = L(`${BUILTIN.length} вградени · ${S.own.length} мои`, `${BUILTIN.length} built-in · ${S.own.length} mine`);
  $('osm-status').textContent = ui.osm === 'load' ? L('Зареждам отсечките от OpenStreetMap…', 'Loading sections from OpenStreetMap…')
    : ui.osm.startsWith('err:') ? L(`Не успях да заредя отсечките от OpenStreetMap (${ui.osm.slice(4)}). Опитай пак, когато имаш интернет.`, `Could not load sections from OpenStreetMap (${ui.osm.slice(4)}). Try again when you are online.`)
    : S.osm.t ? (S.osm.list.length ? L(`От OpenStreetMap са заредени ${S.osm.list.length} отсечки за България, последно на ${new Date(S.osm.t).toLocaleDateString(LOC())}. Картата се попълва от доброволци и може да е непълна.`, `${S.osm.list.length} sections for Bulgaria loaded from OpenStreetMap, last on ${new Date(S.osm.t).toLocaleDateString(LOC())}. The map is maintained by volunteers and may be incomplete.`)
      : L('Заявката към OpenStreetMap мина, но там няма описани отсечки за средна скорост в България. Ползвай собствени отсечки.', 'The OpenStreetMap request worked, but no average speed sections are mapped there for Bulgaria. Use your own sections.'))
    : L('Отсечките от OpenStreetMap още не са заредени.', 'Sections from OpenStreetMap are not loaded yet.');
  $('log-count').textContent = S.log.length || S.trips.length ? L(`${S.log.length} преминавания · ${S.trips.length} пътувания`, `${S.log.length} passes · ${S.trips.length} trips`) : L('празна', 'empty');
  $('log-export').textContent = NATIVE ? L('Сподели историята', 'Share history') : L('Свали като файл (CSV)', 'Download as file (CSV)');
  $('note').textContent = NATIVE ? L('Приложението мери и при заключен екран или докато ползваш навигация; спира се от бутона „Спри“ в известието. Стойностите са ориентировъчни и зависят от точността на GPS. Официалното измерване може да се различава.', 'The app keeps measuring with the screen locked or while you use navigation; stop it with the “Спри” button in the notification. Values are indicative and depend on GPS accuracy. The official measurement may differ.')
    : L('Дръж страницата отворена и екрана включен: браузърът спира GPS, когато телефонът се заключи или минеш в друго приложение. Стойностите са ориентировъчни и зависят от точността на GPS. Официалното измерване може да се различава.', 'Keep the page open and the screen on: the browser stops GPS when the phone locks or you switch apps. Values are indicative and depend on GPS accuracy. The official measurement may differ.');

  const hud = $('hud');
  hud.hidden = !ui.hud;
  if (ui.hud) {
    const b = bubble(v);
    $('hud-v').textContent = stale ? '–' : b.big;
    $('hud-s').textContent = b.small;
    hud.dataset.state = b.state;
    $('hud-in').dataset.flip = S.hudFlip || 'v';
    $('hud-flip').textContent = L('Обърни', 'Flip');
    $('hud-close').textContent = L('Затвори', 'Close');
  }
}
function renderLists() {
  $('builtin-note').textContent = BUILTIN.length ? L(`Вградени са ${BUILTIN.length} отсечки по посоки: данни на проекта SrednaBG от ${SEC_VER}, не официална публикация. Ограниченията са тези от проекта за избраното превозно средство. Ако знакът на пътя е друг, поправи числото.`, `${BUILTIN.length} directional sections are built in: data of the SrednaBG project from ${SEC_VER}, not an official publication. Limits are the project's values for the selected vehicle. If the road sign says otherwise, correct the number.`) : '';
  $('builtin-list').innerHTML = BUILTIN.map(s => `<div class="item"><div><b>${esc(s.name)}</b><span class="muted">${km(s.len)} ${KM()}</span></div><input class="in lim" data-bid="${s.id}" value="${S.lims[s.id] || (s.limits && s.limits[S.vehicle]) || s.limit}" inputmode="numeric" aria-label="${esc(s.name)}"></div>`).join('');
  $('own-list').innerHTML = S.own.map((s, i) => `<div class="item"><div class="edit">
      <input class="in" data-i="${i}" data-k="name" value="${esc(s.name)}" aria-label="${L('Име на отсечка', 'Section name')} ${i + 1}">
      <input class="in lim" data-i="${i}" data-k="limit" value="${s.limit || ''}" inputmode="numeric" aria-label="${L('Ограничение в км/ч', 'Limit in km/h')}: ${esc(s.name)}">
    </div><button class="x" data-del="${i}" aria-label="${L('Изтрий', 'Delete')} ${esc(s.name)}">×</button></div>`).join('');
  const when = t => new Date(t).toLocaleString(LOC(), { dateStyle: 'short', timeStyle: 'short' });
  $('log').innerHTML = S.log.map(e => {
    const l = e.lim || e.limit, cls = l ? (e.avg > l ? 'bad' : 'ok') : '';
    return `<div class="item"><div><b>${esc(e.name)}</b><span class="muted">${when(e.t)} · ${km(e.dist)} ${L('км за', 'km in')} ${clock(e.time)}${e.limit ? L(' · лимит ', ' · limit ') + e.limit : ''}</span></div><span class="r ${cls}">${fmt(e.avg, 1)}</span></div>`;
  }).join('');
  $('mycam-list').innerHTML = S.myCams.map((c, i) => `<div class="item"><div><b>${L('Камера', 'Camera')} ${i + 1}</b><span class="muted">${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}</span></div>
    <input class="in lim" data-cam="${i}" value="${c.limit || ''}" placeholder="${KMH()}" inputmode="numeric" aria-label="${L('Ограничение при камера', 'Limit at camera')} ${i + 1}">
    <button class="x" data-camdel="${i}" aria-label="${L('Изтрий камера', 'Delete camera')} ${i + 1}">×</button></div>`).join('');
  const by = new Map();
  for (const e of S.log) { const s = by.get(e.name) || { n: 0, sum: 0, max: 0, over: 0 }; s.n++; s.sum += e.avg; s.max = Math.max(s.max, e.avg); if ((e.lim || e.limit) && e.avg > (e.lim || e.limit)) s.over++; by.set(e.name, s); }
  $('stats').innerHTML = [...by].sort((a, b) => b[1].n - a[1].n).map(([name, s]) => `<div class="item"><div><b>${esc(name)}</b><span class="muted">${L(`${s.n} ${s.n === 1 ? 'минаване' : 'минавания'} · най-висока ${fmt(s.max, 1)}${s.over ? ' · над ограничението ' + (s.over === 1 ? '1 път' : s.over + ' пъти') : ''}`, `${s.n} ${s.n === 1 ? 'pass' : 'passes'} · highest ${fmt(s.max, 1)}${s.over ? ' · over the limit ' + (s.over === 1 ? 'once' : s.over + ' times') : ''}`)}</span></div><span class="r">${fmt(s.sum / s.n, 1)}</span></div>`).join('');
  $('stats-wrap').hidden = !by.size;
  $('trips').innerHTML = S.trips.map(t => `<div class="item"><div><b>${when(t.t)}</b><span class="muted">${km(t.dist)} ${L('км за', 'km in')} ${clock(t.time)}${t.time > 0 ? L(' · с престоите ', ' · with stops ') + fmt(t.dist / t.time * 3.6, 1) : ''}</span></div><span class="r">${t.moving > 0 ? fmt(t.dist / t.moving * 3.6, 1) : '–'}</span></div>`).join('');
  $('trips-wrap').hidden = !S.trips.length;
  $('log-clear').hidden = !(S.log.length || S.trips.length);
  $('log-export').hidden = !S.log.length;
}
const redraw = () => { save(); render(); renderLists(); };

/* ---------- Бутони ---------- */
$('sound').addEventListener('click', () => {
  if (S.sound && actx) S.sound = false;
  else { S.sound = true; soundOn(); say(L('Звукът е включен.', 'Sound is on.'), 1); }
  save(); render();
});
$('mark').addEventListener('click', () => {
  if (!S.mark) { if (E.markIn()) { ui.flash = ''; ui.markMsgUntil = 0; } }
  else {
    const r = E.markOut();
    if (r.err) markMsg(L(`Още не мога да запиша изход: изминати са ${fmt(S.odo - S.mark.odo)} м от входа, а отсечката трябва да е поне 200 м. Продължи да караш или натисни „Откажи записа“.`, `Cannot save the exit yet: ${fmt(S.odo - S.mark.odo)} m travelled from the entry, and a section must be at least 200 m. Keep driving or press “Cancel recording”.`), 8);
    if (r.e) { ui.done = r.e; ui.doneAt = Date.now(); markMsg(L(`Записах „${r.s.name}“. Следващия път ще се засече сама.`, `Saved “${r.s.name}”. Next time it is detected automatically.`), 15); }
  }
  redraw();
});
$('mark-cancel').addEventListener('click', () => { S.mark = null; ui.markMsgUntil = 0; save(); render(); });
$('mark-lim').addEventListener('click', e => { const b = e.target.closest('[data-lim]'); if (b) { S.markLim = Number(b.dataset.lim); save(); render(); } });
$('trip-reset').addEventListener('click', () => { archiveTrip(); redraw(); });
$('osm-refresh').addEventListener('click', () => loadOsm(true));
$('own-list').addEventListener('click', e => { const b = e.target.closest('[data-del]'); if (b) { S.own.splice(+b.dataset.del, 1); redraw(); } });
$('own-list').addEventListener('change', e => {
  const el = e.target, s = S.own[+el.dataset.i];
  if (!s) return;
  if (el.dataset.k === 'name') s.name = el.value.trim() || s.name;
  else { const n = parseInt(el.value, 10); s.limit = n > 0 && n <= 200 ? n : null; }
  save(); render();   // списъкът не се преначертава, докато се пише в него
});
$('builtin-list').addEventListener('change', e => {
  const id = e.target.dataset.bid, base = BUILTIN.find(s => s.id === id), n = parseInt(e.target.value, 10);
  if (!base) return;
  const def = (base.limits && base.limits[S.vehicle]) || base.limit;
  if (n > 0 && n <= 200 && n !== def) S.lims[id] = n; else { delete S.lims[id]; e.target.value = def; }
  E.refresh(); save(); render();
});
$('log-clear').addEventListener('click', () => { S.log = []; S.trips = []; redraw(); });
$('log-export').addEventListener('click', () => {
  const q = x => '"' + String(x).replace(/"/g, '""') + '"', n = (x, d) => x.toFixed(d).replace('.', ',');
  const head = S.lang === 'en' ? ['Date and time', 'Section', 'Limit km/h', 'Distance km', 'Time s', 'Average km/h'] : ['Дата и час', 'Отсечка', 'Ограничение км/ч', 'Разстояние км', 'Време сек', 'Средна км/ч'];
  const rows = [head.map(q).join(';')]
    .concat(S.log.map(e => [q(new Date(e.t).toLocaleString(LOC())), q(e.name), e.limit || '', n(e.dist / 1000, 3), n(e.time, 1), n(e.avg, 1)].join(';')));
  if (NATIVE) { try { AndroidBridge.share(rows.join('\n')); } catch (x) {} return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = 'sredna-skorost-istoriya.csv';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$('cams').addEventListener('click', () => { S.cams = !S.cams; save(); render(); });
$('cam-add').addEventListener('click', () => {
  if (E.addCam(road.limit)) { ui.camMsg = L('Записах камера на това място за твоята посока. Ограничението се добавя от „Настройки“.', 'Camera saved at this spot for your direction. Add its limit in “Settings”.'); ui.camMsgUntil = Date.now() + 8000; say(L('Камерата е записана.', 'Camera saved.'), 1); }
  redraw();
});
$('mycam-list').addEventListener('click', e => { const b = e.target.closest('[data-camdel]'); if (b) { S.myCams.splice(+b.dataset.camdel, 1); E.rt.camWarned = {}; redraw(); } });
$('mycam-list').addEventListener('change', e => { const c = S.myCams[+e.target.dataset.cam]; if (!c) return; const n = parseInt(e.target.value, 10); c.limit = n > 0 && n <= 140 ? n : null; save(); render(); });
$('vehicle').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) { S.vehicle = b.dataset.v; E.refresh(); redraw(); } });
$('lang').addEventListener('click', e => { const b = e.target.closest('[data-lang]'); if (b) { S.lang = b.dataset.lang; applyLang(); statusText = ''; redraw(); } });
$('road').addEventListener('click', () => { S.road = !S.road; if (!S.road) road.limit = null; save(); render(); });
$('data-refresh').addEventListener('click', () => { ui.data = 'load'; render(); loadData(true); });
$('tol-v').value = S.tol.v || '';
$('tol-v').addEventListener('input', e => { const n = Number(e.target.value.trim().replace(',', '.')); S.tol.v = n > 0 && n <= 50 ? n : 0; save(); render(); });
$('tol-unit').addEventListener('click', e => { const b = e.target.closest('[data-unit]'); if (b) { S.tol.unit = b.dataset.unit; save(); render(); } });
$('corr').value = S.corr || '';
$('corr').addEventListener('input', e => { const n = Number(e.target.value.trim().replace(',', '.')); S.corr = n >= -15 && n <= 15 ? n : 0; save(); render(); });
$('hud-open').addEventListener('click', () => { ui.hud = true; render(); });
$('hud-close').addEventListener('click', () => { ui.hud = false; render(); });
$('hud-flip').addEventListener('click', () => { S.hudFlip = { v: 'h', h: 'none', none: 'v' }[S.hudFlip || 'v']; save(); render(); });

// "42.6977, 23.3219" → { lat, lon }
function parsePoint(text) {
  const m = String(text).trim().match(/^(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1].replace(',', '.')), lon = Number(m[2].replace(',', '.'));
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}
$('add').addEventListener('submit', e => {
  e.preventDefault();
  const from = parsePoint($('add-from').value), to = parsePoint($('add-to').value), lim = parseInt($('add-lim').value, 10), msg = $('add-msg');
  if (!from) return msg.textContent = L('Не разбирам координатите на входа. Пример: 42.6977, 23.3219', 'Cannot read the entry coordinates. Example: 42.6977, 23.3219');
  if (!to) return msg.textContent = L('Не разбирам координатите на изхода. Пример: 42.6977, 23.3219', 'Cannot read the exit coordinates. Example: 42.6977, 23.3219');
  if (!(lim > 0 && lim <= 200)) return msg.textContent = L('Въведи ограничение в км/ч, например 90.', 'Enter a limit in km/h, for example 90.');
  const d = Engine.hav(from, to);
  if (d < 200) return msg.textContent = L('Входът и изходът са на по-малко от 200 м един от друг.', 'The entry and the exit are less than 200 m apart.');
  const name = $('add-name').value.trim() || L('Моя отсечка ', 'My section ') + (S.own.length + 1);
  // Дължината по пътя не е известна, затова се мери по GPS при минаване
  S.own.push({ id: 'c' + Date.now(), name, limit: lim, from, to, len: null, brg: Engine.bearing(from, to), tol: 100, src: 'own' });
  e.target.reset();
  msg.textContent = L(`Добавих „${name}“: ${km(d)} км по права линия между двете точки.`, `Added “${name}”: ${km(d)} km in a straight line between the two points.`);
  redraw();
});

/* ---------- Само в Android приложението: плаващо прозорче, Bluetooth и автоматично спиране ---------- */
let btList = null;
window.__nativeBt = json => { try { btList = JSON.parse(json); } catch (e) { btList = []; } render(); };
function renderNative() {
  let ov = 'off', car = null, big = false;
  try { ov = AndroidBridge.overlayState(); car = JSON.parse(AndroidBridge.btGet() || 'null'); big = AndroidBridge.overlayBig(); } catch (e) {}
  $('ov').setAttribute('aria-pressed', ov === 'on');
  $('ov').textContent = ov === 'on' ? L('Прозорче: вкл.', 'Window: on') : ov === 'needs' ? L('Прозорче: чака разрешение', 'Window: waiting for permission') : L('Прозорче: изкл.', 'Window: off');
  document.querySelectorAll('#ov-size button').forEach(b => b.setAttribute('aria-pressed', (b.dataset.big === '1') === big));
  $('ov-help').textContent = ov === 'needs' ? L('Разреши „Показване върху други приложения“ за „Средна скорост“ и се върни тук.', 'Allow “Display over other apps” for this app and come back here.') : L('Малко прозорче със скоростта и средната в отсечката върху навигацията, докато приложението е на заден план. Влачи го, където не пречи; мястото се запомня. Докосни го, за да се върнеш тук.', 'A small window with the speed and the section average on top of your navigation while the app is in the background. Drag it out of the way; its place is remembered. Tap it to come back here.');
  $('bt-help').textContent = car ? L(`Приложението ще се отваря само, когато телефонът се свърже с „${car.n}“.${ov === 'on' ? '' : ' За да се отваря без докосване, включи и прозорчето по-горе; иначе ще получиш известие.'}`, `The app opens by itself when the phone connects to “${car.n}”.${ov === 'on' ? '' : ' To open without a tap, also turn on the window above; otherwise you get a notification.'}`) : L('Избери Bluetooth устройството на колата и приложението ще се пуска само при свързване.', 'Pick the car’s Bluetooth device and the app starts by itself when it connects.');
  $('bt-pick').textContent = car ? L('Смени устройството', 'Change device') : L('Избери Bluetooth на колата', 'Pick the car’s Bluetooth');
  $('bt-off').hidden = !car;
  $('autostop').setAttribute('aria-pressed', !!S.autoStop);
  $('autostop').textContent = S.autoStop ? L('Автоматично спиране: вкл.', 'Auto stop: on') : L('Автоматично спиране: изкл.', 'Auto stop: off');
  $('autostop-help').textContent = L('Затваря приложението и спира GPS след 15 минути без движение или една минута след като Bluetooth на колата се разкачи. Не спира, докато си в отсечка. После го пускаш пак ръчно или от Bluetooth на колата.', 'Closes the app and stops GPS after 15 minutes without movement, or one minute after the car’s Bluetooth disconnects. It never stops inside a section. Afterwards start it again by hand or through the car’s Bluetooth.');
  const html = btList ? (btList.length ? btList.map((d, i) => `<button class="btn ghost" data-bt="${i}">${esc(d.n || d.a)}</button>`).join('') : `<span class="muted">${L('Няма сдвоени устройства или липсва разрешение за Bluetooth.', 'No paired devices, or the Bluetooth permission is missing.')}</span>`) : '';
  if ($('bt-list').innerHTML !== html) $('bt-list').innerHTML = html;
}
// Спира приложението, когато колата стои дълго или Bluetooth се е разкачил
function autoStop() {
  if (!NATIVE || !S.autoStop || S.active || S.mark) return;
  const now = Date.now(), still = !(E.rt.speed > 2) || now - ui.lastFixAt > 10000;
  if (now - ui.lastMoveAt > IDLE_STOP || (ui.carGoneAt && now - ui.carGoneAt > 60000 && still)) {
    archiveTrip(); save();
    try { AndroidBridge.stop(); } catch (e) {}
    ui.lastMoveAt = now; ui.carGoneAt = 0;
  }
}
if (NATIVE) {
  $('native-set').hidden = false;
  $('ov').addEventListener('click', () => { try { AndroidBridge.overlaySet(AndroidBridge.overlayState() === 'off'); } catch (e) {} render(); });
  $('ov-size').addEventListener('click', e => { const b = e.target.closest('[data-big]'); if (b) { try { AndroidBridge.overlayBigSet(b.dataset.big === '1'); } catch (x) {} render(); } });
  $('bt-pick').addEventListener('click', () => { try { const j = AndroidBridge.btList(); if (j) window.__nativeBt(j); } catch (e) {} });
  $('bt-off').addEventListener('click', () => { try { AndroidBridge.btSet('', ''); } catch (e) {} btList = null; render(); });
  $('bt-list').addEventListener('click', e => { const b = e.target.closest('[data-bt]'); if (!b || !btList) return; const d = btList[+b.dataset.bt]; try { AndroidBridge.btSet(d.a, d.n || d.a); } catch (x) {} btList = null; render(); });
  $('autostop').addEventListener('click', () => { S.autoStop = !S.autoStop; ui.lastMoveAt = Date.now(); save(); render(); });
  try { if (AndroidBridge.hasVoice()) bgVoice = {}; } catch (e) {}
  if (S.sound) soundOn();
} else {
  $('apk').hidden = false;
  $('apk-link').href = APK_URL;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

let logLen = -1;
setInterval(() => { autoStop(); render(); if (S.log.length !== logLen) { logLen = S.log.length; renderLists(); } }, 1000);
applyLang(); render(); renderLists(); startGps(); keepAwake(); loadOsm(false); loadData(false);
