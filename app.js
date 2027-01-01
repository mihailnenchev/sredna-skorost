// Екранът: GPS, запазване, звук, отсечки от OpenStreetMap и рисуване.
const $ = id => document.getElementById(id);
const KEY = 'sredna-gps-v1';
// Пробват се по ред; вторият е резервен публичен сървър за същите данни
const OSM_URLS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const OSM_QUERY = '[out:json][timeout:60];area["ISO3166-1"="BG"][admin_level=2]->.a;relation["type"="enforcement"]["enforcement"="average_speed"](area.a);out geom;';
const OSM_MAX_AGE = 7 * 24 * 3600e3;
const MARK_HELP = 'Ако отсечката я няма в картата, отбележи входа и изхода ѝ веднъж. Следващия път ще се засича сама.';

// В Android приложението GPS и звукът идват от телефона, не от браузъра
const NATIVE = !!window.AndroidBridge;
let S = Engine.fresh();
try { const j = JSON.parse(localStorage.getItem(KEY)); if (j && j.trip) S = Object.assign(S, j); } catch (e) {}
const BUILTIN = typeof BUILTIN_SECTIONS !== 'undefined' ? BUILTIN_SECTIONS : [];
if (!S.lims) S.lims = {};
const CAMS = typeof CAMERAS !== 'undefined' ? CAMERAS : [];
if (S.cams == null) S.cams = true;
const E = Engine.create(S, BUILTIN, CAMS);
window.__E = E;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };

const ui = { gps: 'wait', acc: null, lastFixAt: 0, done: null, doneAt: 0, flash: '', flashUntil: 0, osm: '', markMsg: '', markMsgUntil: 0, status: 'none', saidAt: 0 };
const fmt = (n, d = 0) => n.toLocaleString('bg-BG', { maximumFractionDigits: d });
const km = m => fmt(m / 1000, m < 10000 ? 2 : 1);
const clock = sec => { sec = Math.max(0, Math.floor(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60, p = x => String(x).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pill = (el, cls, text) => { el.className = 'pill' + (cls ? ' ' + cls : ''); el.textContent = text; };
const markMsg = (text, sec) => { ui.markMsg = text; ui.markMsgUntil = Date.now() + sec * 1000; };
const limText = s => { const l = Engine.eff(S, s.limit); return l && l !== s.limit ? `${s.limit} (+толеранс: ${fmt(l, 1)})` : String(s.limit); };

/* ---------- Звук: сигнал винаги, глас само ако телефонът има български ---------- */
let actx = null, bgVoice = null;
function findVoice() { try { bgVoice = speechSynthesis.getVoices().find(v => /^bg/i.test(v.lang)) || null; } catch (e) {} }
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

/* ---------- GPS ---------- */
let watchId = null, statusText = '', statusAt = 0;
function handleFix(f) {
  const now = Date.now();
  ui.gps = 'ok'; ui.acc = f.acc; ui.lastFixAt = now;
  const ev = E.onFix(f);
  for (const e of ev) onEvent(e);
  watchStatus(f.t);
  if (NATIVE && now - statusAt > 2000) {   // текстът в известието, докато екранът е заключен
    const v = E.view(f.t), x = v.sec;
    const text = x ? `${x.s.name}: средна ${x.avg == null ? '–' : fmt(x.avg)}${x.s.limit ? ' при ограничение ' + x.s.limit : ''}` : `Скорост ${v.speed == null ? '–' : fmt(v.speed)} км/ч`;
    if (text !== statusText) { statusText = text; statusAt = now; try { AndroidBridge.status(text); } catch (e) {} }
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
function onEvent(e) {
  const lim = e.s && e.s.limit ? ` Ограничение ${e.s.limit}.` : '';
  if (e.type === 'cam') say(`Камера след ${fmt(Math.max(50, Math.round(e.d / 50) * 50))} метра.${e.limit ? ' Ограничение ' + e.limit + '.' : ''}`, 2, 990);
  if (e.type === 'ahead') {
    ui.flashUntil = Date.now() + 60000;
    ui.flash = `Наближаваш „${e.s.name}“: след около ${fmt(Math.round(e.d / 50) * 50)} м.`;
    say(`След ${fmt(Math.round(e.d / 100) * 100)} метра започва отсечка за средна скорост.${lim}`, 1, 660);
  }
  if (e.type === 'enter') { ui.done = null; ui.flash = ''; ui.status = 'none'; try { navigator.vibrate?.(200); } catch (x) {} say(`Влизаш в отсечка.${lim}`, 1); }
  if (e.type === 'exit') {
    ui.done = e.e; ui.doneAt = Date.now(); try { navigator.vibrate?.([150, 100, 150]); } catch (x) {}
    const l = e.e.lim || e.e.limit, verdict = l ? (e.e.avg > l ? ' Над ограничението.' : ' Под ограничението.') : '';
    say(`Край на отсечката. Средна скорост ${fmt(e.e.avg)}.${verdict}`, 2);
  }
  if (e.type === 'abandon') { ui.flashUntil = Date.now() + 60000; ui.flash = `Отсечката „${e.s.name}“ е прекъсната: не засякох изхода.`; say('Отсечката е прекъсната.', 1, 440); }
}
// Казва на глас, когато средната мине над ограничението или се върне под него
function watchStatus(now) {
  const x = E.view(now).sec;
  if (!x) { ui.status = 'none'; return; }
  if (x.el < 15) return;   // първите секунди средната е твърде неточна за предупреждение
  if (x.status === 'bad' && ui.status !== 'bad' && now - ui.saidAt > 15000) {
    ui.saidAt = now;
    say(x.target != null ? `Над ограничението си. Карай до ${fmt(Math.floor(x.target))} до края.` : 'Над ограничението си.', 3, 1200);
  } else if (x.status === 'ok' && ui.status === 'bad') say('Отново си под ограничението.', 1, 660);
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
  ui.osm = 'Зареждам отсечките от OpenStreetMap…'; render();
  let err = '';
  for (const url of OSM_URLS) {
    try {
      const res = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(OSM_QUERY), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      S.osm = { t: Date.now(), list: parseOsm(await res.json()) };
      ui.osm = ''; save(); return render();
    } catch (e) { err = e.message; }
  }
  ui.osm = 'Не успях да заредя отсечките от OpenStreetMap (' + err + '). Опитай пак, когато имаш интернет.';
  render();
}

/* ---------- Рисуване ---------- */
function render() {
  const now = Date.now(), v = E.view(now), stale = ui.gps === 'ok' && now - ui.lastFixAt > 10000;
  const g = $('gps');
  if (ui.gps === 'none') pill(g, 'bad', 'Този браузър няма GPS');
  else if (ui.gps === 'denied') pill(g, 'bad', NATIVE ? 'Няма достъп до местоположението. Разреши го от настройките на телефона.' : 'Няма достъп до местоположението. Разреши го от настройките на браузъра.');
  else if (ui.gps === 'off') pill(g, 'bad', 'GPS на телефона е изключен');
  else if (ui.gps === 'wait') pill(g, '', 'Търся GPS…');
  else if (stale) pill(g, 'warn', 'Няма GPS сигнал');
  else if (E.rt.weak) pill(g, 'warn', `Слаб GPS: ±${fmt(ui.acc)} м`);
  else pill(g, 'ok', `GPS ±${fmt(ui.acc)} м`);

  $('v-now').textContent = v.speed == null || stale ? '–' : fmt(v.speed);

  const cam = $('cam');
  cam.hidden = !v.cam || stale;
  if (v.cam) pill(cam, v.cam.limit && v.speed > v.cam.limit ? 'bad' : 'warn', `Камера след ${fmt(Math.round(v.cam.d / 10) * 10)} м${v.cam.limit ? ' · ограничение ' + v.cam.limit : ''}`);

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
    else if (x.status === 'bad') pill(p, 'bad', `Над ограничението с ${fmt(x.avg - x.lim, 1)} км/ч`);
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
    const p = $('sec-pill'), l = done.lim || done.limit, over = l ? done.avg - l : null;
    if (over == null) pill(p, '', 'Няма данни за ограничението');
    else if (over > 0) pill(p, 'bad', `Над ограничението с ${fmt(over, 1)} км/ч`);
    else pill(p, 'ok', `Под ограничението с ${fmt(-over, 1)} км/ч`);
  } else {
    sec.dataset.state = 'idle'; live.hidden = true;
    const n = v.near;
    $('sec-sign').textContent = n && n.s.limit ? n.s.limit : '–';
    $('sec-kicker').textContent = n ? 'Най-близка отсечка' : 'Отсечка';
    $('sec-name').textContent = n ? n.s.name : 'Няма отсечка наблизо';
    $('sec-info').textContent = (now < ui.flashUntil ? ui.flash : '') || (n ? `на ${km(n.d)} км по права линия. Ще я засека сам.` : 'Входът и изходът се засичат автоматично.');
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

  const snd = $('sound');
  snd.setAttribute('aria-pressed', !!S.sound);
  snd.textContent = S.sound ? (actx ? 'Звук: вкл.' : 'Звук: натисни') : 'Звук: изкл.';
  $('sound-help').textContent = !S.sound ? 'Звукът е изключен. Включва се от бутона горе.'
    : !actx ? 'Натисни бутона „Звук“ горе веднъж след отваряне: браузърът пуска звук само след докосване.'
    : bgVoice ? 'Звукът е включен с български глас.' : 'Звукът е включен. Телефонът няма български глас, затова ще чуваш само сигнали: един при вход, три бързи при превишена средна, два при изход.';
  $('cams').setAttribute('aria-pressed', !!S.cams);
  $('cams').textContent = S.cams ? 'Камери: вкл.' : 'Камери: изкл.';
  $('cams-help').textContent = `Предупреждава за ${CAMS.length} стационарни камери от OpenStreetMap (данни от ${typeof CAMERAS_VERSION !== 'undefined' ? CAMERAS_VERSION : '–'}), когато са напред по посоката ти. Списъкът се попълва от доброволци и е непълен. Мобилни полицейски камери не се засичат.`;
  document.querySelectorAll('#tol-unit button').forEach(b => b.setAttribute('aria-pressed', b.dataset.unit === S.tol.unit));
  $('tol-help').textContent = S.tol.v > 0 ? `При ограничение 90 ще предупреждавам над ${fmt(Engine.eff(S, 90), 1)} км/ч средна.` : 'Без толеранс: предупреждавам точно над ограничението. Стойността я решаваш ти.';

  $('secs-count').textContent = `${BUILTIN.length} вградени · ${S.own.length} мои`;
  $('osm-status').textContent = ui.osm || (S.osm.t
    ? (S.osm.list.length ? `От OpenStreetMap са заредени ${S.osm.list.length} отсечки за България, последно на ${new Date(S.osm.t).toLocaleDateString('bg-BG')}. Картата се попълва от доброволци и може да е непълна.` : 'Заявката към OpenStreetMap мина, но там няма описани отсечки за средна скорост в България. Ползвай собствени отсечки.')
    : 'Отсечките от OpenStreetMap още не са заредени.');
  $('log-count').textContent = S.log.length ? S.log.length + ' преминавания' : 'празна';
}
function renderLists() {
  $('builtin-note').textContent = BUILTIN.length ? `Вградени са ${BUILTIN.length} отсечки по посоки: данни на проекта SrednaBG от ${BUILTIN_VERSION}, не официална публикация. Ограниченията са тези от проекта (за лек автомобил). Ако знакът на пътя е друг, поправи числото.` : '';
  $('builtin-list').innerHTML = BUILTIN.map(s => `<div class="item"><div><b>${esc(s.name)}</b><span class="muted">${km(s.len)} км</span></div><input class="in lim" data-bid="${s.id}" value="${S.lims[s.id] || s.limit}" inputmode="numeric" aria-label="Ограничение за ${esc(s.name)}"></div>`).join('');
  $('own-list').innerHTML = S.own.map((s, i) => `<div class="item"><div class="edit">
      <input class="in" data-i="${i}" data-k="name" value="${esc(s.name)}" aria-label="Име на отсечка ${i + 1}">
      <input class="in lim" data-i="${i}" data-k="limit" value="${s.limit || ''}" inputmode="numeric" aria-label="Ограничение на ${esc(s.name)} в км/ч">
    </div><button class="x" data-del="${i}" aria-label="Изтрий ${esc(s.name)}">×</button></div>`).join('');
  $('log').innerHTML = S.log.map(e => {
    const l = e.lim || e.limit, cls = l ? (e.avg > l ? 'bad' : 'ok') : '';
    return `<div class="item"><div><b>${esc(e.name)}</b><span class="muted">${new Date(e.t).toLocaleString('bg-BG', { dateStyle: 'short', timeStyle: 'short' })} · ${km(e.dist)} км за ${clock(e.time)}${e.limit ? ' · лимит ' + e.limit : ''}</span></div><span class="r ${cls}">${fmt(e.avg, 1)}</span></div>`;
  }).join('');
  $('log-clear').hidden = $('log-export').hidden = !S.log.length;
}
const redraw = () => { save(); render(); renderLists(); };

/* ---------- Бутони ---------- */
$('sound').addEventListener('click', () => {
  if (S.sound && actx) S.sound = false;
  else { S.sound = true; soundOn(); say('Звукът е включен.', 1); }
  save(); render();
});
$('mark').addEventListener('click', () => {
  if (!S.mark) { if (E.markIn()) { ui.flash = ''; ui.markMsgUntil = 0; } }
  else {
    const r = E.markOut();
    if (r.err) markMsg(`Още не мога да запиша изход: изминати са ${fmt(S.odo - S.mark.odo)} м от входа, а отсечката трябва да е поне 200 м. Продължи да караш или натисни „Откажи записа“.`, 8);
    if (r.e) { ui.done = r.e; ui.doneAt = Date.now(); markMsg(`Записах „${r.s.name}“. Следващия път ще се засече сама.`, 15); }
  }
  redraw();
});
$('mark-cancel').addEventListener('click', () => { S.mark = null; ui.markMsgUntil = 0; save(); render(); });
$('mark-lim').addEventListener('click', e => { const b = e.target.closest('[data-lim]'); if (b) { S.markLim = Number(b.dataset.lim); save(); render(); } });
$('trip-reset').addEventListener('click', () => { E.resetTrip(); save(); render(); });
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
  if (n > 0 && n <= 200 && n !== base.limit) S.lims[id] = n; else { delete S.lims[id]; e.target.value = base.limit; }
  E.refresh(); save(); render();
});
$('log-clear').addEventListener('click', () => { S.log = []; redraw(); });
$('log-export').addEventListener('click', () => {
  const q = x => '"' + String(x).replace(/"/g, '""') + '"', n = (x, d) => x.toFixed(d).replace('.', ',');
  const rows = [['Дата и час', 'Отсечка', 'Ограничение км/ч', 'Разстояние км', 'Време сек', 'Средна км/ч'].map(q).join(';')]
    .concat(S.log.map(e => [q(new Date(e.t).toLocaleString('bg-BG')), q(e.name), e.limit || '', n(e.dist / 1000, 3), n(e.time, 1), n(e.avg, 1)].join(';')));
  if (NATIVE) { try { AndroidBridge.share(rows.join('\n')); } catch (x) {} return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = 'sredna-skorost-istoriya.csv';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$('cams').addEventListener('click', () => { S.cams = !S.cams; save(); render(); });
$('tol-v').value = S.tol.v || '';
$('tol-v').addEventListener('input', e => { const n = Number(e.target.value.trim().replace(',', '.')); S.tol.v = n > 0 && n <= 50 ? n : 0; save(); render(); });
$('tol-unit').addEventListener('click', e => { const b = e.target.closest('[data-unit]'); if (b) { S.tol.unit = b.dataset.unit; save(); render(); } });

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
  if (!from) return msg.textContent = 'Не разбирам координатите на входа. Пример: 42.6977, 23.3219';
  if (!to) return msg.textContent = 'Не разбирам координатите на изхода. Пример: 42.6977, 23.3219';
  if (!(lim > 0 && lim <= 200)) return msg.textContent = 'Въведи ограничение в км/ч, например 90.';
  const d = Engine.hav(from, to);
  if (d < 200) return msg.textContent = 'Входът и изходът са на по-малко от 200 м един от друг.';
  const name = $('add-name').value.trim() || 'Моя отсечка ' + (S.own.length + 1);
  // Дължината по пътя не е известна, затова се мери по GPS при минаване
  S.own.push({ id: 'c' + Date.now(), name, limit: lim, from, to, len: null, brg: Engine.bearing(from, to), tol: 100, src: 'own' });
  e.target.reset();
  msg.textContent = `Добавих „${name}“: ${km(d)} км по права линия между двете точки.`;
  redraw();
});

if (!NATIVE && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (NATIVE) {
  try { if (AndroidBridge.hasVoice()) bgVoice = {}; } catch (e) {}
  if (S.sound) soundOn();
  $('note').textContent = 'Приложението мери и при заключен екран или докато ползваш навигация; спира се от бутона „Спри“ в известието. Стойностите са ориентировъчни и зависят от точността на GPS. Официалното измерване може да се различава.';
  $('log-export').textContent = 'Сподели историята';
}

let logLen = -1;
setInterval(() => { render(); if (S.log.length !== logLen) { logLen = S.log.length; renderLists(); } }, 1000);
render(); renderLists(); startGps(); keepAwake(); loadOsm(false);
