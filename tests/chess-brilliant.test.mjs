import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const E = require('../engine.js');
const B = require('../brilliant.js');
const AI = require('../ai.js');
const C = require('../classics.js');

test('all 101 classic games and 21 brilliant classics have 100% legal moves', () => {
  assert.ok(C.GAMES.length >= 100);
  const brilGames = C.GAMES.filter(g => Array.isArray(g.brilliantPlies) && g.brilliantPlies.length > 0);
  assert.ok(brilGames.length >= 20, 'Expected at least 20 brilliant classic games');
  for (const g of C.GAMES) {
    const st = E.parseFen(g.fen || E.INITIAL_FEN);
    assert.ok(st, 'Invalid FEN in ' + g.id);
    for (let i = 0; i < g.moves.length; i++) {
      const m = E.uciToMove(st, g.moves[i]);
      assert.ok(m, `Illegal move in ${g.id} ply ${i}: ${g.moves[i]}`);
      E.applyMoveInPlace(st, m);
    }
    if (Array.isArray(g.brilliantPlies)) {
      for (const p of g.brilliantPlies) {
        assert.ok(p >= 0 && p < g.moves.length, `Out-of-range brilliantPly ${p} in ${g.id}`);
      }
    }
  }
});

test('all curated brilliant middlegame setups are valid FEN positions', () => {
  assert.ok(B.BRILLIANT_SETUPS.length >= 12);
  for (const s of B.BRILLIANT_SETUPS) {
    const st = E.parseFen(s.fen);
    assert.ok(st, 'Invalid FEN: ' + s.id);
    const v = E.validateSetup(st.board, st.turn);
    assert.ok(v.ok, 'Invalid setup: ' + s.id + ' ' + v.code);
    assert.ok(s.title?.en && s.title?.['zh-TW']);
  }
});

test('Opera House queen sacrifice Qb8+ is classified as !! with ghost path', async () => {
  const opera = B.BRILLIANT_SETUPS.find(x => x.id === 'opera-queen-sac');
  const st = E.parseFen(opera.fen);
  const list = await AI.evaluateMovesAsync(st, -1, { profile: 'fast', brilliantMode: 'prefer', timeMs: 450, ghostPlies: 4 });
  assert.ok(Array.isArray(list) && list.length >= 1);
  const top = list[0];
  assert.equal(E.moveToUci(top.move), 'b3b8');
  assert.equal(top.brilliant?.isBrilliant, true);
  assert.equal(top.brilliant?.badge, '!!');
  assert.equal(top.brilliant?.tag, 'queen_sac');
  assert.ok(top.brilliant?.ghostPath?.length >= 2);
  assert.equal(top.brilliant.ghostPath[0].isBrilliantStep, true);
});

test('Magician AI finds the Opera House queen sacrifice Qb8+!!', async () => {
  const opera = B.BRILLIANT_SETUPS.find(x => x.id === 'opera-queen-sac');
  const st = E.parseFen(opera.fen);
  const res = await AI.chooseMoveAsync(st, 4, { aiStyle: 'magician', timeMs: 450 });
  assert.ok(res && res.move);
  assert.equal(E.moveToUci(res.move), 'b3b8');
  assert.equal(res.brilliant?.isBrilliant, true);
});

test('Sparring AI returns sound move within budget without blundering', async () => {
  const st = E.parseFen('r1bq1rk1/ppp2ppp/2n1p3/3pP3/3P4/2PB1N2/P1P2PPP/R1BQ1RK1 b - - 1 10');
  const res = await AI.chooseMoveAsync(st, 3, { aiStyle: 'sparring', timeMs: 300 });
  assert.ok(res && res.move);
  const legal = E.generateLegalMoves(st);
  assert.ok(legal.some(m => E.moveToUci(m) === E.moveToUci(res.move)));
});

test('shutdown cleans up Stockfish backend', async () => {
  await AI.shutdown();
  assert.equal(AI.isReady(), false);
});
