// Логиката без екран: приема GPS точки и смята скорост, пътуване и отсечки.
// Работи и в браузър, и в Node (за тестове).
const Engine = (() => {
  const rad = Math.PI / 180;
  const hav = (a, b) => {
    const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(h));
  };
  const bearing = (a, b) => {
    const y = Math.sin((b.lon - a.lon) * rad) * Math.cos(b.lat * rad);
    const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lon - a.lon) * rad);
    return (Math.atan2(y, x) / rad + 360) % 360;
  };
  const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  // Най-близката точка от отсечката a→b до p: разстояние в метри и дял u по отсечката (0..1)
  const segClosest = (a, b, p) => {
    const k = Math.cos(p.lat * rad) * 111320, m = 111320;
    const ax = (a.lon - p.lon) * k, ay = (a.lat - p.lat) * m, bx = (b.lon - p.lon) * k, by = (b.lat - p.lat) * m;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const u = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    return { d: Math.hypot(ax + u * dx, ay + u * dy), u };
  };

  // От пътищата около точката избира ограничението на най-главния; при равен клас и различни стойности връща null
  const ROAD_RANK = ['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'service'];
  function pickLimit(elements) {
    let best = null;
    for (const e of elements || []) {
      const t = e.tags || {}, m = /^(\d{2,3})$/.exec(String(t.maxspeed || '').trim()), rank = ROAD_RANK.indexOf(t.highway);
      if (!m || rank < 0) continue;
      const v = Number(m[1]);
      if (v < 10 || v > 140) continue;
      if (!best || rank < best.rank) best = { rank, v, clash: false };
      else if (rank === best.rank && v !== best.v) best.clash = true;
    }
    return best && !best.clash ? best.v : null;
  }

  const fresh = () => ({
    trip: { startT: null, lastT: null, dist: 0, moving: 0 },
    odo: 0,            // метри, само расте
    active: null,      // { id, tIn, odoIn } докато сме в отсечка
    mark: null,        // ръчно отбелязан вход
    markLim: 140,
    own: [],           // собствени отсечки
    osm: { t: 0, list: [] },
    log: [],
    lims: {},          // поправени от потребителя ограничения на вградени отсечки: id → км/ч
    cams: true,        // предупреждения за стационарни камери
    myCams: [],        // камери, отбелязани от потребителя: { lat, lon, limit, brg }
    vehicle: 'car',    // car | truck | bus | motorcycle
    tol: { v: 0, unit: 'kmh' },   // толеранс над ограничението, зададен от потребителя
    sound: false
  });
  // Ограничението заедно с толеранса
  const eff = (S, limit) => !limit ? null : (S.tol && S.tol.v > 0 ? (S.tol.unit === 'pct' ? limit * (1 + S.tol.v / 100) : limit + S.tol.v) : limit);

  const MAX_ACC = 60;        // по-неточни точки се пропускат
  const MOVING = 0.8;        // м/с, под това се брои за престой
  const TRIP_START = 2.2;    // м/с, пътуването тръгва само над ~8 км/ч
  const TRIP_GAP = 30 * 60e3;

  function create(S, builtin = [], cams = []) {
    const rt = { fix: null, speed: null, brg: null, cand: {}, warned: {}, cam: null, camWarned: {}, weak: false };
    let built = [];
    // Ограничението е: поправеното от потребителя, иначе това за избраното превозно средство
    const limitOf = s => (S.lims && S.lims[s.id]) || (s.limits && s.limits[S.vehicle]) || s.limit;
    const refresh = () => { built = builtin.map(s => ({ ...s, limit: limitOf(s) })); };
    const setData = (b, c) => { if (b) builtin = b; if (c) cams = c; refresh(); };
    refresh();
    const sections = () => S.own.concat(built, S.osm.list);   // при съвпадение печели по-предната
    const byId = id => sections().find(s => s.id === id);

    // Следи най-близкото доближаване до точка P; връща момента на преминаване, щом започнем да се отдалечаваме
    function approach(key, P, seg) {
      const here = hav(seg.f, P);
      const { d, u } = seg.prev ? segClosest(seg.prev, seg.f, P) : { d: here, u: 1 };
      const R = 45 + Math.min(seg.f.acc || 0, 30);
      let c = rt.cand[key];
      if (d < R && (!c || d < c.min)) {
        c = rt.cand[key] = {
          min: d,
          t: seg.prev ? seg.prev.t + u * (seg.f.t - seg.prev.t) : seg.f.t,
          odo: seg.prevOdo + u * (S.odo - seg.prevOdo)
        };
      }
      if (c && here > c.min + 20) { delete rt.cand[key]; return c; }
      return null;
    }

    function finish(s, a, c, ev) {
      const time = (c.t - a.tIn) / 1000, dist = s.len || (c.odo - a.odoIn);
      const e = { t: c.t, name: s.name, limit: s.limit || null, lim: eff(S, s.limit), dist, time, avg: dist / time * 3.6, approx: !s.len || s.src === 'own' };
      S.log.unshift(e); S.log.length = Math.min(S.log.length, 500);
      S.active = null; rt.cand = {};
      ev.push({ type: 'exit', s, e });
    }

    function detect(seg, ev) {
      const f = seg.f;
      if (S.active) {
        const a = S.active, s = byId(a.id);
        if (!s) { S.active = null; return; }
        const c = approach('out', s.to, seg);
        if (c && c.t > a.tIn + 5000) return finish(s, a, c, ev);
        const trav = S.odo - a.odoIn, cap = s.len ? s.len * 1.3 + 500 : hav(s.from, s.to) * 3 + 2000;
        if (trav > cap || f.t - a.tIn > 2 * 3600e3) { S.active = null; rt.cand = {}; ev.push({ type: 'abandon', s }); }
        return;
      }
      for (const s of sections()) {
        const key = 'in' + s.id;
        if (Math.abs(f.lat - s.from.lat) > 0.05) { delete rt.warned[s.id]; continue; }
        const dF = hav(f, s.from);
        if (dF > 2500) delete rt.warned[s.id];
        else if (dF < 1200 && dF > 150 && !rt.warned[s.id] && rt.brg != null && rt.speed > 5
          && angDiff(rt.brg, bearing(f, s.from)) < 40 && (s.brg == null || angDiff(rt.brg, s.brg) <= (s.tol || 80))) {
          rt.warned[s.id] = 1; ev.push({ type: 'ahead', s, d: dF });   // приближаваме входа в правилната посока
        }
        if (Math.abs(f.lat - s.from.lat) > 0.01 || Math.abs(f.lon - s.from.lon) > 0.02) { delete rt.cand[key]; continue; }
        const c = approach(key, s.from, seg);
        if (!c) continue;
        const brg = seg.prev && hav(seg.prev, f) >= 3 ? bearing(seg.prev, f) : rt.brg;
        if (brg != null && s.brg != null && angDiff(brg, s.brg) > (s.tol || 80)) continue;   // насрещна посока или пресичане
        S.active = { id: s.id, tIn: c.t, odoIn: c.odo }; rt.cand = {};
        ev.push({ type: 'enter', s });
        return;
      }
    }

    // Най-близката стационарна камера напред по посоката на движение
    function camCheck(f, ev) {
      rt.cam = null;
      if (S.cams === false || rt.brg == null || !(rt.speed > 3)) return;
      const R = Math.min(1000, Math.max(400, rt.speed * 15));   // около 15 секунди предварително
      let best = null;
      for (let i = 0; i < cams.length; i++) {
        const c = cams[i];
        if (Math.abs(c[0] - f.lat) > 0.02) { if (rt.camWarned[i]) delete rt.camWarned[i]; continue; }
        const P = { lat: c[0], lon: c[1] }, d = hav(f, P);
        if (d > 1500) { delete rt.camWarned[i]; continue; }
        if (d < R && angDiff(rt.brg, bearing(f, P)) < 25 && (!best || d < best.d)) best = { i, d, limit: c[2] || null };
      }
      const mine = S.myCams || [];
      for (let j = 0; j < mine.length; j++) {
        const c = mine[j], key = 'm' + j, d = hav(f, c);
        if (d > 1500) { delete rt.camWarned[key]; continue; }
        if (c.brg != null && angDiff(rt.brg, c.brg) > 60) continue;   // отбелязана е за другата посока
        if (d < R && angDiff(rt.brg, bearing(f, c)) < 25 && (!best || d < best.d)) best = { i: key, d, limit: c.limit || null, mine: true };
      }
      if (!best) return;
      rt.cam = best;
      if (!rt.camWarned[best.i]) { rt.camWarned[best.i] = 1; ev.push({ type: 'cam', d: best.d, limit: best.limit }); }
    }

    function onFix(f) {
      const ev = [];
      if (!((f.acc ?? 0) <= MAX_ACC)) { rt.weak = true; return ev; }
      rt.weak = false;
      if (S.trip.lastT && f.t - S.trip.lastT > TRIP_GAP) S.trip = fresh().trip;
      const prev = rt.fix, seg = { f, prev: null, prevOdo: S.odo };
      if (prev) {
        const dt = (f.t - prev.t) / 1000;
        if (dt <= 0) return ev;
        const d = hav(prev, f), vCalc = d / dt;
        if (vCalc > 70) { rt.fix = f; return ev; }                 // скок на GPS (над 250 км/ч)
        const own = f.speed != null && f.speed >= 0 && dt < 5;      // скорост от самия приемник
        const v = own ? f.speed : vCalc;
        rt.speed = v;
        const moving = v > MOVING && (own || d > Math.min(f.acc || 0, 15) * 0.5);
        if (moving) { S.odo += d; if (d >= 3) rt.brg = bearing(prev, f); }
        rt.fast = moving && v > TRIP_START ? (rt.fast || 0) + 1 : 0;      // три поредни точки, за да не тръгва от трептене на GPS
        if (!S.trip.startT && rt.fast >= 3) S.trip.startT = prev.t;
        if (S.trip.startT) { if (moving) { S.trip.dist += d; S.trip.moving += dt; } S.trip.lastT = f.t; }
        if (dt <= 20) seg.prev = prev;
      }
      rt.fix = f;
      detect(seg, ev);
      camCheck(f, ev);
      return ev;
    }

    function view(now) {
      const t = S.trip, total = t.startT ? (t.lastT - t.startT) / 1000 : 0;
      const out = {
        speed: rt.speed == null ? null : (rt.speed > MOVING ? rt.speed * 3.6 : 0),
        trip: { dist: t.dist, time: total, avgM: t.moving > 0 ? t.dist / t.moving * 3.6 : null, avgA: total > 0 ? t.dist / total * 3.6 : null },
        sec: null, near: null, last: S.log[0] || null, cam: rt.cam
      };
      const a = S.active, s = a && byId(a.id);
      if (s) {
        const trav = S.odo - a.odoIn, el = Math.max(0, (now - a.tIn) / 1000), avg = el > 2 ? trav / el * 3.6 : null;
        const lim = eff(S, s.limit);
        const v = { s, el, trav, avg, lim, frac: s.len ? Math.min(1, trav / s.len) : null, status: 'none', target: null, left: null };
        if (lim && avg != null) {
          if (s.len) {
            const minT = s.len / (lim / 3.6), rem = Math.max(0, s.len - trav);
            v.left = rem;
            if (el >= minT || avg <= lim) v.status = 'ok';
            else { v.status = 'bad'; v.target = rem / (minT - el) * 3.6; }   // с каква скорост до края, за да излезем точно на ограничението
          } else v.status = avg > lim ? 'bad' : 'ok';
        }
        out.sec = v;
      } else if (rt.fix) {
        // Докато караме: най-близкият вход напред по посоката ни, на отсечка в същата посока. На място: най-близкият изобщо.
        const going = rt.brg != null && rt.speed > 3;
        let best = null, any = null;
        for (const s of sections()) {
          const d = hav(rt.fix, s.from);
          if (d >= 30000) continue;
          if (!any || d < any.d) any = { s, d, ahead: false };
          if (going && d > 100 && angDiff(rt.brg, bearing(rt.fix, s.from)) < 50 && (s.brg == null || angDiff(rt.brg, s.brg) <= 90) && (!best || d < best.d)) best = { s, d, ahead: true };
        }
        if (!going) best = any;
        out.near = best;
      }
      return out;
    }

    function markIn() {
      if (!rt.fix) return false;
      S.mark = { from: { lat: rt.fix.lat, lon: rt.fix.lon }, t: rt.fix.t, odo: S.odo, brg: rt.brg };
      return true;
    }
    function markOut() {
      const m = S.mark, f = rt.fix;
      if (!m || !f) return { err: 'nofix' };
      const len = S.odo - m.odo, time = (f.t - m.t) / 1000;
      if (len < 200 || time <= 0) return { err: 'short' };
      const to = { lat: f.lat, lon: f.lon };
      const s = { id: 'm' + f.t, name: 'Моя отсечка ' + (S.own.length + 1), limit: S.markLim, from: m.from, to, len, brg: m.brg ?? bearing(m.from, to), tol: 80, src: 'own' };
      S.own.push(s); S.mark = null;
      const e = { t: f.t, name: s.name, limit: s.limit, lim: eff(S, s.limit), dist: len, time, avg: len / time * 3.6, approx: true };
      S.log.unshift(e); S.log.length = Math.min(S.log.length, 50);
      return { s, e };
    }
    const resetTrip = () => { S.trip = fresh().trip; };
    function addCam(limit) {
      if (!rt.fix) return false;
      S.myCams.push({ lat: rt.fix.lat, lon: rt.fix.lon, limit: limit || null, brg: rt.brg });
      rt.camWarned['m' + (S.myCams.length - 1)] = 1;   // не предупреждава веднага за току-що отбелязаната
      return true;
    }

    return { S, rt, onFix, view, markIn, markOut, resetTrip, addCam, sections, refresh, setData };
  }
  return { create, fresh, eff, hav, bearing, angDiff, pickLimit };
})();
if (typeof module !== 'undefined') module.exports = Engine;
