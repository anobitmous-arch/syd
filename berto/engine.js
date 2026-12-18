// bertomodel: motor puro de la estrategia (sin red ni disco). Velas de 5m de sesión regular.
// Dos grupos independientes, una posición cada uno:
//   trend → cierre fuera de la caja de apertura o del rango CRT, con EMAs en orden y MACD a favor
//   retro → mecha fuera del extremo con el cuerpo dentro (Turtle Soup) y cruce del MACD hacia dentro
const BAR = 300;
const OPEN = 570;
const RULES = {
  version: 'v1', emas: [8, 21, 60, 140], macd: [12, 26, 9],
  warmup: 280, confirmBars: 3, costBps: 1, maxCostR: 0.5, tick: 0.01,
};

// Medias sesiones de la bolsa de Nueva York (cierre a las 13:00).
const HALF_DAYS = new Set(['2026-11-27', '2026-12-24', '2027-11-26', '2028-07-03', '2028-11-24']);
const sessionEnd = (date) => (HALF_DAYS.has(date) ? 780 : 960);

const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function nyParts(sec) {
  const p = Object.fromEntries(NY.formatToParts(new Date(sec * 1000)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute), dow: p.weekday };
}

const emaStep = (prev, x, n) => (prev === null ? x : prev + (x - prev) * (2 / (n + 1)));

function simulate(bars) {
  const ind = [], trades = [], skipped = [];
  const open = { trend: null, retro: null };
  const emas = RULES.emas.map(() => null);
  let fast = null, slow = null, signal = null;
  let day = null, box = null, crt = null, hour = null, hourIdx = -1, armed = null;

  const close = (group, b, px, reason) => {
    const p = open[group];
    const dir = p.side === 'L' ? 1 : -1;
    const cost = (2 * RULES.costBps / 1e4) * p.entry / p.risk;
    trades.push({ ...p, exitT: b.t, exit: px, reason, r: (dir * (px - p.entry)) / p.risk - cost });
    open[group] = null;
  };

  const enter = (group, b, { side, stop, target = null, why }) => {
    const risk = side === 'L' ? b.c - stop : stop - b.c;
    if (risk <= 0 || (2 * RULES.costBps / 1e4) * b.c / risk > RULES.maxCostR) return false;
    open[group] = { group, side, day: b.date, entryT: b.t, entry: b.c, stop, target, risk, why, live: !!b.live, rules: RULES.version };
    return true;
  };

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (b.date === undefined) Object.assign(b, nyParts(b.t));
    const end = sessionEnd(b.date);

    if (b.date !== day) {
      // Solo si faltaron las últimas velas de la sesión anterior.
      for (const g of ['trend', 'retro']) if (open[g]) close(g, bars[i - 1], bars[i - 1].c, 'fin de sesión');
      day = b.date; box = crt = hour = armed = null; hourIdx = -1;
    }

    const prev = ind[i - 1];
    RULES.emas.forEach((n, k) => { emas[k] = emaStep(emas[k], b.c, n); });
    fast = emaStep(fast, b.c, RULES.macd[0]);
    slow = emaStep(slow, b.c, RULES.macd[1]);
    const macd = fast - slow;
    signal = emaStep(signal, macd, RULES.macd[2]);

    // Rango CRT: la vela de 1 h anterior, contada desde las 9:30.
    const h = Math.floor((b.mins - OPEN) / 60);
    if (h !== hourIdx) {
      crt = hour && h === hourIdx + 1 ? { name: 'CRT', h: hour.h, l: hour.l } : null;
      hour = { h: b.h, l: b.l }; hourIdx = h;
    } else { hour.h = Math.max(hour.h, b.h); hour.l = Math.min(hour.l, b.l); }

    const cur = { e: [...emas], macd, signal, box, crt };
    ind.push(cur);
    const ranges = [box, crt].filter(Boolean);
    const flat = b.mins + 5 >= end - 5; // esta vela cierra a las 15:55 o después

    for (const g of ['trend', 'retro']) {
      const p = open[g];
      if (!p) continue;
      const L = p.side === 'L';
      if (L ? b.l <= p.stop : b.h >= p.stop) close(g, b, L ? Math.min(p.stop, b.o) : Math.max(p.stop, b.o), 'stop');
      else if (p.target !== null && (L ? b.h >= p.target : b.l <= p.target)) close(g, b, L ? Math.max(p.target, b.o) : Math.min(p.target, b.o), 'objetivo');
      else if (g === 'trend' && (L ? emas[0] < emas[1] : emas[0] > emas[1])) close(g, b, b.c, 'cruce EMA 8/21');
      else if (flat) close(g, b, b.c, 'fin de sesión');
    }

    if (i >= RULES.warmup && !flat && ranges.length) {
      // ── Tendencia
      const pb = bars[i - 1];
      for (const side of ['L', 'S']) {
        const L = side === 'L';
        const broke = ranges.filter((r) => (L ? b.c > r.h && pb.c <= r.h : b.c < r.l && pb.c >= r.l));
        if (!broke.length || open.trend) continue;
        const ordered = L ? emas[0] > emas[1] && emas[1] > emas[2] && emas[2] > emas[3] : emas[0] < emas[1] && emas[1] < emas[2] && emas[2] < emas[3];
        const macdOk = L ? macd > signal : macd < signal;
        const why = broke.map((r) => r.name).join(' + ');
        const missing = [!ordered && 'EMAs sin orden', !macdOk && 'MACD en contra'].filter(Boolean);
        if (!missing.length && !enter('trend', b, { side, stop: L ? b.l - RULES.tick : b.h + RULES.tick, why })) missing.push('stop demasiado corto');
        if (missing.length) skipped.push({ t: b.t, day: b.date, side, why, missing: missing.join(' y ') });
      }

      // ── Retroceso
      if (armed) {
        const L = armed.side === 'L';
        armed.ext = L ? Math.min(armed.ext, b.l) : Math.max(armed.ext, b.h);
        if (i - armed.i > RULES.confirmBars || (L ? b.c < armed.level : b.c > armed.level)) armed = null;
      }
      for (const r of ranges) { // el CRT va después y manda si barre los dos
        const top = Math.max(b.o, b.c), bot = Math.min(b.o, b.c);
        if (b.h > r.h && top <= r.h && bot > r.l) armed = { side: 'S', i, level: r.h, ext: b.h, target: r.l, why: r.name };
        else if (b.l < r.l && bot >= r.l && top < r.h) armed = { side: 'L', i, level: r.l, ext: b.l, target: r.h, why: r.name };
      }
      if (armed && !open.retro && prev) {
        const L = armed.side === 'L';
        const crossed = L ? macd > signal && prev.macd <= prev.signal : macd < signal && prev.macd >= prev.signal;
        const room = L ? b.c < armed.target : b.c > armed.target;
        if (crossed && room) {
          enter('retro', b, { side: armed.side, stop: armed.ext + (L ? -1 : 1) * RULES.tick, target: armed.target, why: armed.why });
          armed = null;
        }
      }
    } else if (flat) armed = null;

    if (b.mins === OPEN) box = { name: 'caja', h: b.h, l: b.l };
  }

  return { ind, trades, open, skipped, state: describe(bars, ind, box, armed) };
}

function describe(bars, ind, box, armed) {
  const b = bars[bars.length - 1], x = ind[ind.length - 1];
  if (!b) return null;
  const [a, c, d, e] = x.e;
  const ranges = [box, x.crt].filter(Boolean);
  return {
    t: b.t, close: b.c,
    order: a > c && c > d && d > e ? 'L' : a < c && c < d && d < e ? 'S' : null,
    macd: x.macd > x.signal ? 'L' : 'S',
    above: ranges.filter((r) => b.c > r.h).map((r) => r.name),
    below: ranges.filter((r) => b.c < r.l).map((r) => r.name),
    box, crt: x.crt,
    armed: armed && { side: armed.side, why: armed.why, level: armed.level, ext: armed.ext, left: RULES.confirmBars - (bars.length - 1 - armed.i) },
  };
}

module.exports = { simulate, nyParts, sessionEnd, RULES, BAR, OPEN };
