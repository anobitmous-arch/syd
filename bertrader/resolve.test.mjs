import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../public/fabioModel/journal.js', import.meta.url), 'utf8');
const { resolveExit, covers } = await import(`data:text/javascript,${encodeURIComponent(src)}`);
const T = { side: 'L', entry: 30803, stop: 30757, tp: 30862.5, entryT: 1791812364 };
const bar = (t, o, h, l, c) => ({ t, o, h, l, c });

test('velas que empiezan días después no cubren la entrada', () => {
  assert.equal(covers(T, [bar(1792515120, 29565, 29570, 29560, 29566)]), false);
  assert.equal(covers(T, []), false);
  assert.equal(covers(T, [bar(1791812340, 1, 1, 1, 1)]), true);
});
test('el caso real: la vela gruesa de la entrada cierra bajo el stop → sale al stop', () => {
  const x = resolveExit(T, [bar(1791811800, 30828, 30830, 30723, 30748)], 1800);
  assert.deepEqual(x, { exitT: 1791813600, exitPx: 30757, exitReason: 'SL' });
});
test('el mínimo de la vela gruesa puede ser anterior a la entrada: no cuenta', () => {
  assert.equal(resolveExit(T, [bar(1791811800, 30828, 30830, 30723, 30800)], 1800), null);
});
test('en 1m sigue igual: ignora el minuto de la entrada y manda el stop', () => {
  const m = 1791812340;
  const x = resolveExit(T, [bar(m, 30800, 30900, 30700, 30700), bar(m + 60, 30800, 30900, 30700, 30800)]);
  assert.deepEqual(x, { exitT: m + 60, exitPx: 30757, exitReason: 'SL' });
});
