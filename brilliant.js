'use strict';

// Chess Brilliant core: generalized brilliant-move classifier (sacrifices, quiet brilliancies,
// miracle saves, and multi-ply setup ventures), ghost-path builder, curated brilliant middlegame
// setups for Endgame Setup, and local collection storage.

const ChessBrilliant = (() => {
  const E = typeof ChessEngine !== 'undefined' ? ChessEngine : require('./engine.js');

  const PIECE_VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

  const AI_STYLES = {
    normal: { id: 'normal' },
    magician: { id: 'magician', maxCpLoss: 45, maxWinLoss: 4, multiPv: 6 },
    sparring: { id: 'sparring', maxCpLoss: 65, maxWinLoss: 7, multiPv: 5 }
  };

  const EVAL_MODES = {
    off: { id: 'off', maxCpLoss: 0, maxWinLoss: 0, multiPv: 3 },
    prefer: { id: 'prefer', maxCpLoss: 25, maxWinLoss: 4, multiPv: 6 },
    active: { id: 'active', maxCpLoss: 75, maxWinLoss: 10, multiPv: 7 },
    romantic: { id: 'romantic', maxCpLoss: 185, maxWinLoss: 22, multiPv: 8 }
  };

  function pieceVal(p) {
    if (!p) return 0;
    return PIECE_VALUE[p.toLowerCase()] || 0;
  }

  function materialOfSide(board, side) {
    let sum = 0;
    for (let i = 0; i < 64; i++) {
      const p = board[i];
      if (p && E.sideOf(p) === side) sum += pieceVal(p);
    }
    return sum;
  }

  // Estimate immediate static material loss if opponent takes our hanging/sacrificed piece
  // and we recapture optimally (1-ply capture + 1-ply recapture).
  function detectSacrifice(st, move, pvUci = []) {
    const moverSide = st.turn;
    const oppSide = E.opposite(moverSide);
    const movingPiece = st.board[move.from];
    const movingVal = pieceVal(movingPiece);
    const capturedPiece = move.ep ? (moverSide === 'w' ? 'p' : 'P') : st.board[move.to];
    const capturedVal = pieceVal(capturedPiece);

    const next = E.cloneState(st);
    E.applyMoveInPlace(next, move);
    const oppMoves = E.generateLegalMoves(next);
    if (oppMoves.length === 0) {
      return { isSacrifice: false, sacPiece: null, sacValue: 0, kind: 'none' };
    }

    // Check if the moved piece itself can be captured at a net material loss to mover
    let bestDirectLoss = 0;
    let bestCounterLoss = 0;
    let counterPiece = null;

    for (const om of oppMoves) {
      const targetPiece = om.ep ? (moverSide === 'w' ? 'P' : 'p') : next.board[om.to];
      if (!targetPiece) continue;
      const tVal = pieceVal(targetPiece);
      if (tVal < 200) continue; // ignore plain pawn trades

      // Simulate opponent capture and check our best immediate recapture on that square
      const afterOpp = E.cloneState(next);
      E.applyMoveInPlace(afterOpp, om);
      const myReplies = E.generateLegalMoves(afterOpp);
      let bestRecap = 0;
      for (const rm of myReplies) {
        if (rm.to === om.to) {
          const cap = afterOpp.board[rm.to];
          if (cap) bestRecap = Math.max(bestRecap, pieceVal(cap));
        }
      }
      // Net loss from mover's viewpoint for this exchange sequence
      const netLoss = (tVal - capturedVal) - bestRecap;
      if (om.to === move.to) {
        if (netLoss > bestDirectLoss) bestDirectLoss = netLoss;
      } else if (tVal >= 300) {
        // Leaving another valuable piece en prise while counterattacking
        const counterLoss = tVal - bestRecap - capturedVal;
        if (counterLoss > bestCounterLoss) {
          bestCounterLoss = counterLoss;
          counterPiece = targetPiece.toUpperCase();
        }
      }
    }

    // Also check if PV shows immediate material drop after 2 plies (e.g. sacrifice accepted)
    let pvDrop = 0;
    if (pvUci && pvUci.length >= 2) {
      const sim = E.cloneState(st);
      const baseDiff = materialOfSide(sim.board, moverSide) - materialOfSide(sim.board, oppSide);
      let ok = true;
      for (let i = 0; i < Math.min(2, pvUci.length); i++) {
        const m = E.uciToMove(sim, pvUci[i]);
        if (!m) { ok = false; break; }
        E.applyMoveInPlace(sim, m);
      }
      if (ok) {
        const afterDiff = materialOfSide(sim.board, moverSide) - materialOfSide(sim.board, oppSide);
        pvDrop = baseDiff - afterDiff;
      }
    }

    if (bestDirectLoss >= 150 || (movingVal >= 300 && pvDrop >= 180)) {
      return {
        isSacrifice: true,
        sacPiece: movingPiece ? movingPiece.toUpperCase() : null,
        sacValue: Math.max(bestDirectLoss, pvDrop),
        kind: 'direct'
      };
    }
    if (bestCounterLoss >= 250) {
      return {
        isSacrifice: true,
        sacPiece: counterPiece,
        sacValue: bestCounterLoss,
        kind: 'counter'
      };
    }
    return { isSacrifice: false, sacPiece: null, sacValue: 0, kind: 'none' };
  }

  // Fast JS heuristic measuring tactical tension for the side to move (used by Sparring AI to
  // shortlist candidate branches in < 5ms before running a short Stockfish check).
  function tacticalTension(st) {
    const legal = E.generateLegalMoves(st);
    if (legal.length === 0) return 0;
    const side = st.turn;
    const opp = E.opposite(side);
    const oppKing = E.findKing(st.board, opp);
    const kr = oppKing >= 0 ? E.rowOf(oppKing) : 4;
    const kc = oppKing >= 0 ? E.colOf(oppKing) : 4;

    let score = 0;
    let checks = 0;
    let sacCandidates = 0;
    let kingZoneAttacks = 0;

    for (const m of legal) {
      const pVal = pieceVal(st.board[m.from]);
      const cVal = pieceVal(st.board[m.to]);
      const tr = E.rowOf(m.to), tc = E.colOf(m.to);
      if (Math.abs(tr - kr) <= 2 && Math.abs(tc - kc) <= 2) {
        kingZoneAttacks++;
      }
      if (cVal > 0 && pVal > cVal + 140) {
        sacCandidates++;
      }
      const next = E.cloneState(st);
      E.applyMoveInPlace(next, m);
      if (E.isInCheck(next.board, opp)) {
        checks++;
        if (pVal >= 300 && E.isSquareAttacked(next.board, m.to, opp)) {
          sacCandidates += 2;
        }
      }
    }
    score = checks * 14 + sacCandidates * 22 + Math.min(kingZoneAttacks, 10) * 5;
    return score;
  }

  // Build up to `maxPlies` ghost-path steps from a UCI PV array.
  function buildGhostPath(st, pvUci, maxPlies = 4, brilliantPlyIdx = -1) {
    if (!pvUci || pvUci.length === 0) return [];
    const sim = E.cloneState(st);
    const steps = [];
    const limit = Math.min(Math.max(1, maxPlies), pvUci.length);
    for (let i = 0; i < limit; i++) {
      const m = E.uciToMove(sim, pvUci[i]);
      if (!m) break;
      const piece = sim.board[m.from];
      const captured = m.ep ? (sim.turn === 'w' ? 'p' : 'P') : sim.board[m.to];
      const san = E.moveToSan(sim, m);
      const side = sim.turn;
      E.applyMoveInPlace(sim, m);
      steps.push({
        ply: i + 1,
        side,
        from: m.from,
        to: m.to,
        piece,
        captured: captured || null,
        promo: m.promo || null,
        isCastle: Boolean(m.castle),
        san,
        uci: pvUci[i],
        isBrilliantStep: i === brilliantPlyIdx
      });
    }
    return steps;
  }

  // Check if a PV contains a sacrifice by `targetSide` within the first 4 plies (0 or 2).
  function findFutureSacrificePly(st, pvUci, targetSide) {
    if (!pvUci || pvUci.length === 0) return { plyIdx: -1, sac: null };
    const sim = E.cloneState(st);
    for (let i = 0; i < Math.min(4, pvUci.length); i++) {
      const m = E.uciToMove(sim, pvUci[i]);
      if (!m) break;
      if (sim.turn === targetSide) {
        const sac = detectSacrifice(sim, m, pvUci.slice(i));
        if (sac.isSacrifice) return { plyIdx: i, sac };
      }
      E.applyMoveInPlace(sim, m);
    }
    return { plyIdx: -1, sac: null };
  }

  function tagForSacrifice(sac, mate) {
    if (sac.sacPiece === 'Q') return 'queen_sac';
    if (sac.sacPiece === 'R') return 'rook_sac';
    if (sac.sacPiece === 'B' || sac.sacPiece === 'N') return 'minor_sac';
    if (mate !== null && mate > 0) return 'tactical_combo';
    return 'tactical_combo';
  }

  // Generalized Chess Art classifier (sacrifices + quiet brilliancies + miracle saves + setup ventures).
  function classifyCandidate(st, cand, ctx = {}) {
    const pvUci = Array.isArray(cand.pvUci) && cand.pvUci.length
      ? cand.pvUci
      : [E.moveToUci(cand.move)];
    const bestCp = ctx.bestCp != null ? ctx.bestCp : cand.score;
    const bestWin = ctx.bestWinPct != null ? ctx.bestWinPct : cand.winPct;
    const secondWin = ctx.secondWinPct != null ? ctx.secondWinPct : bestWin;
    const mode = ctx.mode || 'off';
    const maxGhostPlies = ctx.ghostPlies || 4;

    const cpLoss = Math.max(0, bestCp - cand.score);
    const winLoss = Math.max(0, bestWin - cand.winPct);
    const gapWin = Math.max(0, cand.winPct - secondWin);
    const isMateWin = cand.mate !== null && cand.mate > 0;
    const isGarbageTime = (bestWin >= 96 && !isMateWin) || (bestWin <= 5 && cand.winPct <= 15);

    const sac = detectSacrifice(st, cand.move, pvUci);
    const capturedPiece = cand.move.ep ? 'p' : st.board[cand.move.to];
    const nextSt = E.cloneState(st);
    E.applyMoveInPlace(nextSt, cand.move);
    const givesCheck = E.isInCheck(nextSt.board, nextSt.turn);
    const isQuiet = !capturedPiece && !givesCheck && !cand.move.promo;

    // 1. Direct Verified Brilliant (!!)
    if (sac.isSacrifice && !isGarbageTime && (winLoss <= 5 || (isMateWin && cpLoss <= 200))) {
      const tag = tagForSacrifice(sac, cand.mate);
      const score = Math.min(99, 72 + Math.round(Math.min(20, sac.sacValue / 35)) + (gapWin >= 10 ? 7 : 0));
      return {
        isBrilliant: true,
        isSetup: false,
        isTrap: false,
        badge: '!!',
        tag,
        score,
        cpLoss,
        winLoss,
        sacrifice: sac,
        ghostPath: buildGhostPath(st, pvUci, maxGhostPlies, 0)
      };
    }

    // 2. Miracle Save (!!): only move that rescues a lost position into a draw/hold
    if (secondWin <= 26 && cand.winPct >= 44 && winLoss <= 4) {
      return {
        isBrilliant: true,
        isSetup: false,
        isTrap: false,
        badge: '!!',
        tag: 'miracle_save',
        score: 86,
        cpLoss,
        winLoss,
        sacrifice: sac,
        ghostPath: buildGhostPath(st, pvUci, maxGhostPlies, 0)
      };
    }

    // 3. Quiet Brilliant (!!): non-capture, non-check, uniquely strong move (wide gap)
    if (isQuiet && !isGarbageTime && winLoss <= 3 && gapWin >= 15 && (cand.winPct >= 58 || isMateWin)) {
      return {
        isBrilliant: true,
        isSetup: false,
        isTrap: false,
        badge: '!!',
        tag: 'quiet_brilliant',
        score: 84,
        cpLoss,
        winLoss,
        sacrifice: sac,
        ghostPath: buildGhostPath(st, pvUci, maxGhostPlies, 0)
      };
    }

    // 4. Multi-ply Setup / Venture (◇ or ⚠) when player opts into active/romantic brilliant hunting
    const modeCfg = EVAL_MODES[mode] || EVAL_MODES.off;
    if ((mode === 'active' || mode === 'romantic') && cpLoss <= modeCfg.maxCpLoss && winLoss <= modeCfg.maxWinLoss) {
      // Never recommend a blunder into a forced loss
      const safeEnough = cand.winPct >= 28 || (bestWin < 35 && winLoss <= 12);
      if (safeEnough) {
        const future = findFutureSacrificePly(st, pvUci, st.turn);
        if (future.plyIdx > 0 || (isMateWin && pvUci.length >= 3)) {
          const isTrap = cpLoss > 70 || winLoss > 9;
          return {
            isBrilliant: false,
            isSetup: true,
            isTrap,
            badge: isTrap ? '⚠' : '◇',
            tag: isTrap ? 'trap_brilliant' : 'setup_brilliant',
            score: isTrap ? 66 : 76,
            cpLoss,
            winLoss,
            sacrifice: future.sac || sac,
            ghostPath: buildGhostPath(st, pvUci, maxGhostPlies, future.plyIdx >= 0 ? future.plyIdx : Math.min(2, pvUci.length - 1))
          };
        }
      }
    }

    return {
      isBrilliant: false,
      isSetup: false,
      isTrap: false,
      badge: '',
      tag: 'standard',
      score: Math.max(0, 50 - winLoss * 2),
      cpLoss,
      winLoss,
      sacrifice: sac,
      ghostPath: buildGhostPath(st, pvUci, Math.min(maxGhostPlies, 3), -1)
    };
  }

  // Curated Brilliant Middlegame / Setup positions (exposed inside Endgame Setup).
  // Verified legal FENs spanning immediate !!, 1-2 ply setup, and 3-4 ply sparring setups.
  const BRILLIANT_SETUPS = [
    {
      id: 'opera-queen-sac',
      fen: '4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 1 16',
      horizon: 'immediate',
      tag: 'queen_sac',
      level: 2,
      title: { en: 'Opera House Queen Sac (Qb8+!!)', 'zh-TW': '歌劇院棄后絕殺（Qb8+!!）', 'zh-CN': '歌剧院弃后绝杀（Qb8+!!）' },
      hint: { en: 'Deflect the defender of d8 with a stunning queen sacrifice.', 'zh-TW': '以驚豔棄后引離 d8 的防守者，緊接車將殺。', 'zh-CN': '以惊艳弃后引离 d8 的防守者，紧接车将杀。' }
    },
    {
      id: 'marshall-gold-coins',
      fen: 'r4rk1/pbpnqp1p/1p2p1p1/8/2PP4/P1Q1P3/1B3PPP/R3K2R b KQ - 0 18',
      horizon: 'setup12',
      tag: 'queen_sac',
      level: 4,
      title: { en: 'Queen Invasion Tension', 'zh-TW': '黑后潛伏攻王中局', 'zh-CN': '黑后潜伏攻王中局' },
      hint: { en: 'Open lines toward the uncastled king and look for tactical sacrifices.', 'zh-TW': '針對尚未易位的白王打開線路，尋找棄子奇襲。', 'zh-CN': '针对尚未易位的白王打开线路，寻找弃子奇袭。' }
    },
    {
      id: 'greek-gift-classic',
      fen: 'r1bq1rk1/pppn1ppp/4pn2/3p4/1b1P4/2NBPN2/PPP2PPP/R1BQK2R w KQ - 4 7',
      horizon: 'setup12',
      tag: 'minor_sac',
      level: 2,
      title: { en: 'Greek Gift Setup (Bxh7+!)', 'zh-TW': '希臘禮物棄象前夕', 'zh-CN': '希腊礼物弃象前夕' },
      hint: { en: 'Drive away the f6 knight or castle first, then watch the h7 sacrifice!', 'zh-TW': '先驅離 f6 騎士或完成易位，隨時準備 Bxh7+!! 破王城。', 'zh-CN': '先驱离 f6 骑士或完成易位，随时准备 Bxh7+!! 破王城。' }
    },
    {
      id: 'greek-gift-now',
      fen: 'r1bq1rk1/ppp2ppp/2n1p3/3pP3/3P4/2PB1N2/P1P2PPP/R1BQ1RK1 w - - 1 10',
      horizon: 'immediate',
      tag: 'minor_sac',
      level: 1,
      title: { en: 'Classic Bxh7+!! Sacrifice', 'zh-TW': '經典 Bxh7+!! 破城棄象', 'zh-CN': '经典 Bxh7+!! 破城弃象' },
      hint: { en: 'Sacrifice the light-squared bishop on h7 to drag the black king out.', 'zh-TW': '白格象直劈 h7 棄象，緊接跳馬與出后形成殺網。', 'zh-CN': '白格象直劈 h7 弃象，紧接跳马与出后形成杀网。' }
    },
    {
      id: 'smothered-mate-sac',
      fen: 'r5rk/pp3ppp/8/3N4/8/1Q6/PPP2PPP/R3K2R w KQ - 0 18',
      horizon: 'immediate',
      tag: 'queen_sac',
      level: 2,
      title: { en: 'Philidor Smothered Mate Setup', 'zh-TW': '悶殺棄后經典陣型', 'zh-CN': '闷杀弃后经典阵型' },
      hint: { en: 'Combine knight double-check and a queen sacrifice on g8.', 'zh-TW': '利用騎士閃雙將與棄后封鎖，完成窒息悶殺。', 'zh-CN': '利用骑士闪双将与弃后封锁，完成窒息闷杀。' }
    },
    {
      id: 'anastasia-rook-sac',
      fen: '5rk1/1p3ppp/p7/3pN3/8/8/PPP2PPP/4R1K1 w - - 0 24',
      horizon: 'setup12',
      tag: 'rook_sac',
      level: 3,
      title: { en: 'Knight & Rook King Hunt', 'zh-TW': '馬車協同獵王殘中局', 'zh-CN': '马车协同猎王残中局' },
      hint: { en: 'Coordinate the centralized knight with the open e-file rook.', 'zh-TW': '善用中心強馬與開放線城堡，尋找棄車或殺網。', 'zh-CN': '善用中心强马与开放线城堡，寻找弃车或杀网。' }
    },
    {
      id: 'kasparov-immortal-prelude',
      fen: 'r2q1rk1/pb1nbppp/1p2pn2/2pp4/3P4/2NBPN2/PPQ2PPP/R1B2RK1 w - - 2 11',
      horizon: 'setup34',
      tag: 'rook_sac',
      level: 4,
      title: { en: 'Central Tension for King Attack', 'zh-TW': '中心張力與王翼總攻', 'zh-CN': '中心张力与王翼总攻' },
      hint: { en: 'Build piece activity toward the kingside; look for exchange or rook sacrifices.', 'zh-TW': '累積子力指向王翼，3–4 步內伺機發動棄半子或棄車突襲。', 'zh-CN': '累积子力指向王翼，3–4 步内伺机发动弃半子或弃车突袭。' }
    },
    {
      id: 'tal-sicilian-storm',
      fen: 'r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 9',
      horizon: 'setup34',
      tag: 'tactical_combo',
      level: 3,
      title: { en: 'Tal-Style Kingside Storm', 'zh-TW': '塔爾式王翼風暴中局', 'zh-CN': '塔尔式王翼风暴中局' },
      hint: { en: 'Aim all minor pieces at h7 and g7; keep sacrifices on the radar.', 'zh-TW': '將雙象與雙馬對準王翼，幾步內即可釀出棄子風暴。', 'zh-CN': '将双象与双马对准王翼，几步内即可酿出弃子风暴。' }
    },
    {
      id: 'back-rank-deflection',
      fen: '3r2k1/5ppp/8/8/8/1Q6/5PPP/3R2K1 w - - 0 30',
      horizon: 'immediate',
      tag: 'queen_sac',
      level: 1,
      title: { en: 'Back-Rank Deflection', 'zh-TW': '底線弱點引離妙手', 'zh-CN': '底线弱点引离妙手' },
      hint: { en: 'Overload the defender on the 8th rank.', 'zh-TW': '針對黑方底線無氣，設法引離 d8 防守車。', 'zh-CN': '针对黑方底线无气，设法引离 d8 防守车。' }
    },
    {
      id: 'stalemate-miracle-save',
      fen: '7k/5Q2/6K1/8/8/8/7r/8 b - - 0 55',
      horizon: 'immediate',
      tag: 'miracle_save',
      level: 3,
      title: { en: 'Desperado Rook Miracle Save', 'zh-TW': '瘋車犧牲神奇救和', 'zh-CN': '疯车牺牲神奇救和' },
      hint: { en: 'Black is down a queen for a rook—can you force stalemate?', 'zh-TW': '黑方以車對后瀕臨絕境，如何棄車逼出無子可動和棋？', 'zh-CN': '黑方以车对后濒临绝境，如何弃车逼出无子可动和棋？' }
    },
    {
      id: 'double-bishop-sac-lasker',
      fen: 'r2q1rk1/ppp2ppp/2n1b3/3pP3/3P4/2PB1N2/PP3PPP/R1BQR1K1 w - - 0 12',
      horizon: 'setup12',
      tag: 'minor_sac',
      level: 4,
      title: { en: 'Lasker Double-Bishop Tension', 'zh-TW': '拉斯克雙象獻祭前奏', 'zh-CN': '拉斯克双象献祭前奏' },
      hint: { en: 'Both bishops eye the castled king—prepare Bxh7+ and Bxg7!', 'zh-TW': '雙象鎖定王城，準備連續棄象撕開防線。', 'zh-CN': '双象锁定王城，准备连续弃象撕开防线。' }
    },
    {
      id: 'quiet-zugzwang-gem',
      fen: '8/8/1p1k4/1P6/3K4/8/8/8 w - - 0 48',
      horizon: 'immediate',
      tag: 'quiet_brilliant',
      level: 2,
      title: { en: 'Quiet Opposition Endgame', 'zh-TW': '無聲對王妙手殘局', 'zh-CN': '无声对王妙手残局' },
      hint: { en: 'Find the single quiet king move that wins the opposition.', 'zh-TW': '不吃子也不將軍，找出唯一能奪得對王優勢的安靜步。', 'zh-CN': '不吃子也不将军，找出唯一能夺得对王优势的安静步。' }
    },
    {
      id: 'sicilian-dragon-attack',
      fen: 'r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/2KR1B1R w - - 1 9',
      horizon: 'setup34',
      tag: 'rook_sac',
      level: 3,
      title: { en: 'Sicilian Dragon Opposite Castling', 'zh-TW': '西西里龍式異側易位互攻', 'zh-CN': '西西里龙式异侧易位互攻' },
      hint: { en: 'Opposite-side castling guarantees fireworks—push h4-h5 and watch for Rxc3/Bh6!', 'zh-TW': '異側易位最容易誕生棄車與棄象攻殺，推進王翼兵搶攻！', 'zh-CN': '异侧易位最容易诞生弃车与弃象攻杀，推进王翼兵抢攻！' }
    },
    {
      id: 'fried-liver-fireworks',
      fen: 'r1bqkb1r/ppp2ppp/2n5/3np1N1/2B5/8/PPPP1PPP/RNBQK2R w KQkq - 0 6',
      horizon: 'immediate',
      tag: 'minor_sac',
      level: 1,
      title: { en: 'Fried Liver Nxf7!!', 'zh-TW': '煎肝攻殺 Nxf7!! 棄馬', 'zh-CN': '煎肝攻杀 Nxf7!! 弃马' },
      hint: { en: 'Sacrifice the knight on f7 to expose the black king in the center!', 'zh-TW': '果斷棄馬吃 f7，將黑王拖入棋盤中央展開雙重攻擊！', 'zh-CN': '果断弃马吃 f7，将黑王拖入棋盘中央展开双重攻击！' }
    },
    {
      id: 'evans-gambit-fire',
      fen: 'r1bqk1nr/pppp1ppp/2n5/2b1p3/1PB1P3/5N2/P1PP1PPP/RNBQK2R b KQkq - 0 4',
      horizon: 'setup34',
      tag: 'tactical_combo',
      level: 3,
      title: { en: 'Evans Gambit Romantic Battle', 'zh-TW': '伊文斯棄兵浪漫互攻', 'zh-CN': '伊文斯弃兵浪漫互攻' },
      hint: { en: 'High-tempo romantic opening packed with tactical sacrifices.', 'zh-TW': '高節奏浪漫派棄兵，開局幾步內就充滿棄子攻殺機會。', 'zh-CN': '高节奏浪漫派弃兵，开局几步内就充满弃子攻杀机会。' }
    },
    {
      id: 'kings-gambit-storm',
      fen: 'rnbqkbnr/pppp1ppp/8/4p3/4PP2/8/PPPP2PP/RNBQKBNR b KQkq - 0 2',
      horizon: 'setup34',
      tag: 'tactical_combo',
      level: 2,
      title: { en: 'King’s Gambit Sharp Opening', 'zh-TW': '王翼棄兵銳利開局', 'zh-CN': '王翼弃兵锐利开局' },
      hint: { en: 'Open f-file and rapid development create constant brilliant chances.', 'zh-TW': '開放 f 線與極速出子，雙方隨時都有機會打出精彩妙手。', 'zh-CN': '开放 f 线与极速出子，双方随时都有机会打出精彩妙手。' }
    }
  ];

  function storageKey() {
    const prefix = (typeof ChessConfig !== 'undefined' && ChessConfig.storagePrefix) ? ChessConfig.storagePrefix : 'chess-brilliant';
    return prefix + ':saved-brilliants';
  }

  function loadSavedBrilliants() {
    try {
      const raw = localStorage.getItem(storageKey());
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function saveBrilliantEntry(entry) {
    if (!entry || !entry.fen) return [];
    const list = loadSavedBrilliants();
    const id = entry.id || ('saved-' + Date.now());
    const cleaned = {
      id,
      fen: entry.fen,
      san: entry.san || '',
      tag: entry.tag || 'tactical_combo',
      title: entry.title || entry.san || 'Brilliant',
      pvUci: Array.isArray(entry.pvUci) ? entry.pvUci.slice(0, 6) : [],
      savedAt: entry.savedAt || Date.now()
    };
    const next = [cleaned, ...list.filter(x => x.fen !== cleaned.fen)].slice(0, 40);
    try { localStorage.setItem(storageKey(), JSON.stringify(next)); } catch {}
    return next;
  }

  function removeBrilliantEntry(id) {
    const next = loadSavedBrilliants().filter(x => x.id !== id);
    try { localStorage.setItem(storageKey(), JSON.stringify(next)); } catch {}
    return next;
  }

  return {
    PIECE_VALUE,
    AI_STYLES,
    EVAL_MODES,
    BRILLIANT_SETUPS,
    detectSacrifice,
    tacticalTension,
    buildGhostPath,
    findFutureSacrificePly,
    classifyCandidate,
    loadSavedBrilliants,
    saveBrilliantEntry,
    removeBrilliantEntry
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ChessBrilliant;
}
