// Diario en papel: lógica pura (sin DOM) para probarla en Node.
// La salida se resuelve con velas de 1m desde el minuto SIGUIENTE a la entrada (la vela de la
// entrada tiene precios de antes de entrar). Si una vela toca stop y objetivo, cuenta el stop.

const firstMinOf = (t) => Math.floor(t.entryT / 60) * 60 + 60;

// Marcos para resolver, del más fino al más grueso: Hyperliquid solo guarda 5000 velas por marco
// (1m ≈ 3,5 días, 5m ≈ 17, 15m ≈ 52, 1h ≈ 208).
export const SYNC_TFS = [['1m', 60], ['5m', 300], ['15m', 900], ['1h', 3600]];

// ¿Llegan las velas hasta la entrada? Si no, la primera es muy posterior y daría una salida falsa.
export const covers = (t, bars) => bars.length > 0 && bars[0].t <= firstMinOf(t);

export function resolveExit(t, bars, step = 60) {
  const long = t.side === 'L';
  const firstMin = firstMinOf(t);
  for (const b of bars) {
    if (b.t + step <= firstMin) continue;
    if (b.t < firstMin) {
      // Vela gruesa que incluye la entrada: su máximo y mínimo pueden ser de antes; solo vale el cierre.
      const exitT = b.t + step;
      if (long ? b.c <= t.stop : b.c >= t.stop) return { exitT, exitPx: t.stop, exitReason: 'SL' };
      if (long ? b.c >= t.tp : b.c <= t.tp) return { exitT, exitPx: t.tp, exitReason: 'TP' };
      continue;
    }
    if (long) {
      if (b.o <= t.stop) return { exitT: b.t, exitPx: b.o, exitReason: 'SL' };
      if (b.l <= t.stop) return { exitT: b.t, exitPx: t.stop, exitReason: 'SL' };
      if (b.o >= t.tp) return { exitT: b.t, exitPx: b.o, exitReason: 'TP' };
      if (b.h >= t.tp) return { exitT: b.t, exitPx: t.tp, exitReason: 'TP' };
    } else {
      if (b.o >= t.stop) return { exitT: b.t, exitPx: b.o, exitReason: 'SL' };
      if (b.h >= t.stop) return { exitT: b.t, exitPx: t.stop, exitReason: 'SL' };
      if (b.o <= t.tp) return { exitT: b.t, exitPx: b.o, exitReason: 'TP' };
      if (b.l <= t.tp) return { exitT: b.t, exitPx: t.tp, exitReason: 'TP' };
    }
  }
  return null;
}

// Con la página abierta: cada trade de Hyperliquid se mira contra stop y objetivo.
export function liveExit(t, px, at) {
  const long = t.side === 'L';
  if (long ? px <= t.stop : px >= t.stop) return { exitT: at, exitPx: t.stop, exitReason: 'SL' };
  if (long ? px >= t.tp : px <= t.tp) return { exitT: at, exitPx: t.tp, exitReason: 'TP' };
  return null;
}

// Mismo cálculo que el servidor (comisión por lado incluida).
export function rAt(t, px) {
  const dir = t.side === 'L' ? 1 : -1;
  const risk = Math.abs(t.entry - t.stop);
  return dir * (px - t.entry) / risk - (2 * t.costBps / 1e4) * t.entry / risk;
}

export function summary(trades) {
  const closed = trades.filter((t) => t.exitT);
  const total = closed.reduce((s, t) => s + t.r, 0);
  const wins = closed.filter((t) => t.r > 0).length;
  const reviewed = closed.filter((t) => t.followed !== null);
  return {
    n: closed.length, open: trades.length - closed.length, total,
    win: closed.length ? wins / closed.length : null,
    avg: closed.length ? total / closed.length : null,
    followed: reviewed.length ? reviewed.filter((t) => t.followed).length / reviewed.length : null,
    reviewed: reviewed.length,
  };
}
