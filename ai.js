'use strict';

// Chess Master AI adapter: runs Stockfish 19 Lite Single-Threaded WASM (embedded NNUE, GPL-3.0)
// in a background Blob Web Worker in browsers (works on HTTP/HTTPS AND file:// offline single-file HTML),
// or directly in Node.js for unit tests. Exposes the exact same ChessAI interface as lightweight chess.

const ChessAI = (() => {
  const E = typeof ChessEngine !== 'undefined' ? ChessEngine : require('./engine.js');
  const Lite = typeof ChessAILite !== 'undefined' ? ChessAILite : (typeof require === 'function' ? require('./ai-lite.js') : null);
  const B = typeof ChessBrilliant !== 'undefined' ? ChessBrilliant : (typeof require === 'function' ? require('./brilliant.js') : null);

  const LEVELS = {
    1: { depth: 1, timeMs: 100, multiPv: 5, pickPool: 4 },
    2: { depth: 3, timeMs: 180, multiPv: 3, pickPool: 2 },
    3: { depth: 6, timeMs: 360, multiPv: 1, pickPool: 1 },
    4: { depth: 10, timeMs: 700, multiPv: 1, pickPool: 1 },
    5: { depth: 14, timeMs: 1300, multiPv: 1, pickPool: 1 },
    6: { depth: 0, timeMs: 2200, multiPv: 1, pickPool: 1 } // Full Grandmaster strength (3400+ ELO)
  };

  const EVAL_PROFILES = {
    fast: { timeMs: 650, maxDepth: 14 },
    deep: { timeMs: 2200, maxDepth: 18 },
    ultra: { timeMs: 6000, maxDepth: 24 }
  };

  function scoreToWinPct(cp, mate = null) {
    if (mate !== null) return mate > 0 ? 99 : 1;
    if (cp >= 9000) return 99;
    if (cp <= -9000) return 1;
    const pct = Math.round(100 / (1 + Math.exp(-cp / 290)));
    return Math.max(1, Math.min(99, pct));
  }

  function parseInfoLine(line) {
    if (!line.startsWith('info ') || !line.includes(' pv ')) return null;
    const depthMatch = /\bdepth (\d+)/.exec(line);
    const mpvMatch = /\bmultipv (\d+)/.exec(line);
    const cpMatch = /\bscore cp (-?\d+)/.exec(line);
    const mateMatch = /\bscore mate (-?\d+)/.exec(line);
    const wdlMatch = /\bwdl (\d+) (\d+) (\d+)/.exec(line);
    const pvMatch = /\bpv\s+([a-h][1-8][a-h][1-8][qrbn]?(?:\s+[a-h][1-8][a-h][1-8][qrbn]?)*)/.exec(line);
    if (!depthMatch || !pvMatch) return null;

    const depth = Number(depthMatch[1]);
    const multipv = mpvMatch ? Number(mpvMatch[1]) : 1;
    const mate = mateMatch ? Number(mateMatch[1]) : null;
    const cp = mate !== null
      ? (mate > 0 ? 20000 - Math.abs(mate) : -20000 + Math.abs(mate))
      : (cpMatch ? Number(cpMatch[1]) : 0);
    let winPct;
    if (wdlMatch && mate === null) {
      const w = Number(wdlMatch[1]), d = Number(wdlMatch[2]);
      winPct = Math.max(1, Math.min(99, Math.round((w + d / 2) / 10)));
    } else {
      winPct = scoreToWinPct(cp, mate);
    }
    const pvUci = pvMatch[1].trim().split(/\s+/).slice(0, 8);
    return { depth, multipv, cp, mate, winPct, uci: pvUci[0], pvUci };
  }

  function base64ToUint8(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function gunzipBytes(gzBytes) {
    if (typeof DecompressionStream !== 'undefined' && typeof Blob !== 'undefined') {
      const stream = new Blob([gzBytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    }
    throw Error('DecompressionStream unavailable');
  }

  // --- Browser Web Worker Backend ---
  const WORKER_SCRIPT = `
    let engine = null;
    const queue = [];
    function execCmd(cmd) {
      if (!engine) return;
      engine.ccall('command', null, ['string'], [cmd], { async: /^go\\b/.test(cmd) });
    }
    function drain() {
      while (queue.length && (!engine._isSearching || !engine._isSearching())) {
        execCmd(queue.shift());
      }
    }
    function sendCmd(cmd) {
      const c = String(cmd).trim();
      if (/^(?:go|setoption|ucinewgame)\\b/.test(c)) queue.push(c);
      else execCmd(c);
      drain();
    }
    self.onmessage = async (e) => {
      const msg = e.data;
      if (msg.type === 'init') {
        try {
          const mod = { exports: {} };
          (new Function('module', 'exports', 'global', 'onmessage', msg.jsText))(mod, mod.exports, undefined, undefined);
          const factory = mod.exports;
          const wasmBytes = new Uint8Array(msg.wasmBuf);
          engine = await factory({
            instantiateWasm(imports, receiveInstance) {
              WebAssembly.instantiate(wasmBytes, imports)
                .then(res => receiveInstance(res.instance, res.module))
                .catch(err => self.postMessage({ type: 'fatal', message: String(err && err.message || err) }));
              return {};
            },
            listener: line => self.postMessage({ type: 'line', line: String(line) }),
            print: () => {},
            printErr: () => {}
          });
          engine.onDoneSearching = () => setTimeout(drain, 1);
          sendCmd('uci');
          sendCmd('setoption name UCI_ShowWDL value true');
          sendCmd('setoption name Hash value 32');
          sendCmd('isready');
        } catch (err) {
          self.postMessage({ type: 'fatal', message: String(err && err.message || err) });
        }
      } else if (msg.type === 'cmd' && engine) {
        sendCmd(msg.cmd);
      }
    };
  `;

  let backendPromise = null;
  let backendReady = false;
  let activeJob = null;

  function createBrowserBackend() {
    return (async () => {
      let jsText, wasmBytes;
      const embed = typeof window !== 'undefined' ? window.__CHESS_MASTER_EMBED__ : null;
      if (embed && embed.js && embed.wasmGzB64) {
        jsText = embed.js;
        wasmBytes = await gunzipBytes(base64ToUint8(embed.wasmGzB64));
      } else {
        const [jsRes, wasmRes] = await Promise.all([
          fetch('./vendor/stockfish/stockfish-19-lite-single.js'),
          fetch('./vendor/stockfish/stockfish-19-lite-single.wasm')
        ]);
        if (!jsRes.ok || !wasmRes.ok) throw Error('Engine assets unavailable');
        jsText = await jsRes.text();
        wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
      }

      const blob = new Blob([WORKER_SCRIPT], { type: 'text/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      const worker = new Worker(blobUrl);
      URL.revokeObjectURL(blobUrl);

      const listeners = new Set();
      let readyResolve, readyReject;
      const readyPromise = new Promise((res, rej) => { readyResolve = res; readyReject = rej; });

      worker.onmessage = ev => {
        const data = ev.data;
        if (data.type === 'fatal') {
          readyReject(Error(data.message));
        } else if (data.type === 'line') {
          if (data.line === 'readyok') { backendReady = true; readyResolve(); }
          for (const fn of listeners) fn(data.line);
        }
      };
      worker.onerror = err => readyReject(err);

      worker.postMessage(
        { type: 'init', jsText, wasmBuf: wasmBytes.buffer },
        [wasmBytes.buffer]
      );
      await readyPromise;

      return {
        send: cmd => worker.postMessage({ type: 'cmd', cmd }),
        onLine: fn => { listeners.add(fn); return () => listeners.delete(fn); },
        close: () => { worker.terminate(); }
      };
    })();
  }

  function createNodeBackend() {
    return (async () => {
      const path = require('node:path');
      const Stockfish = require(path.join(__dirname, 'vendor', 'stockfish', 'stockfish-19-lite-single.js'));
      const eng = Stockfish();

      const listeners = new Set();
      let readyResolve;
      const readyPromise = new Promise(res => { readyResolve = res; });

      eng.listener = line => {
        const s = String(line);
        if (s === 'readyok') { backendReady = true; readyResolve(); }
        for (const fn of listeners) fn(s);
      };
      eng.processCommand('uci');
      eng.processCommand('setoption name UCI_ShowWDL value true');
      eng.processCommand('setoption name Hash value 32');
      eng.processCommand('isready');
      await readyPromise;

      return {
        send: cmd => eng.processCommand(cmd),
        onLine: fn => { listeners.add(fn); return () => listeners.delete(fn); },
        close: () => {
          listeners.clear();
          try { eng.processCommand('stop'); } catch {}
        }
      };
    })();
  }

  function getBackend() {
    if (!backendPromise) {
      const isNode = typeof process !== 'undefined' && process.versions && process.versions.node && typeof Worker === 'undefined';
      backendPromise = (isNode ? createNodeBackend() : createBrowserBackend()).catch(err => {
        backendPromise = null;
        throw err;
      });
    }
    return backendPromise;
  }

  // Serialized UCI search runner so overlapping UI requests cleanly `stop` the prior search first.
  function runUciSearch({ fen, multiPv, depth, timeMs, searchMoves, signal, onInfo }) {
    const prev = activeJob;
    if (prev && prev.cancel) prev.cancel();

    let settled = false;
    let cancelFn = null;
    const jobPromise = (async () => {
      if (prev) await prev.promise.catch(() => {});
      if (signal && signal.aborted) return null;

      const engine = await getBackend();
      if (signal && signal.aborted) return null;

      return new Promise(resolve => {
        let stopSent = false;
        let abortTimer = null;
        const finish = bestUci => {
          if (settled) return;
          settled = true;
          if (abortTimer) clearInterval(abortTimer);
          unsub();
          resolve(bestUci);
        };

        const sendStop = () => {
          if (!stopSent && !settled) {
            stopSent = true;
            engine.send('stop');
          }
        };
        cancelFn = sendStop;

        const unsub = engine.onLine(line => {
          if (line.startsWith('info ')) {
            const parsed = parseInfoLine(line);
            if (parsed && onInfo) onInfo(parsed);
          } else if (line.startsWith('bestmove ')) {
            const bm = line.split(/\s+/)[1] || null;
            finish(bm);
          }
        });

        abortTimer = setInterval(() => {
          if (signal && signal.aborted) sendStop();
        }, 25);

        engine.send(`setoption name MultiPV value ${multiPv}`);
        engine.send(`position fen ${fen}`);
        const goParts = ['go'];
        if (timeMs > 0 && depth <= 0) goParts.push('movetime', String(timeMs));
        else if (depth > 0 && timeMs <= 0) goParts.push('depth', String(depth));
        else if (timeMs > 0) goParts.push('movetime', String(timeMs));
        if (searchMoves && searchMoves.length > 0) {
          goParts.push('searchmoves', ...searchMoves);
        }
        engine.send(goParts.join(' '));
      });
    })();

    const wrapper = { promise: jobPromise, cancel: () => { if (cancelFn) cancelFn(); } };
    activeJob = wrapper;
    return jobPromise.finally(() => {
      if (activeJob === wrapper) activeJob = null;
    });
  }

  function annotateCandidates(st, list, mode = 'off', ghostPlies = 4) {
    if (!B || !list || list.length === 0) return list;
    const best = list[0];
    const second = list[1] || best;
    const ctx = {
      bestCp: best.score,
      bestWinPct: best.winPct,
      secondCp: second.score,
      secondWinPct: second.winPct,
      mode,
      ghostPlies
    };
    return list.map((item, idx) => ({
      ...item,
      isObjectiveBest: idx === 0,
      brilliant: B.classifyCandidate(st, item, ctx)
    }));
  }

  async function chooseMoveAsync(st, level = 4, options = {}) {
    const aiStyle = options.aiStyle || 'normal';
    const verifyBrilliant = Boolean(options.verifyBrilliant);
    const ghostPlies = options.ghostPlies || 4;

    // Normal mode L1-L5 inherit calibrated lightweight ChessAILite (instant, monotonic 65%-92% ladder).
    if (aiStyle === 'normal' && level >= 1 && level <= 5 && Lite) {
      const res = await Lite.chooseMoveAsync(st, level, options);
      if (!res) return null;
      return {
        ...res,
        winPct: res.winPct != null ? res.winPct : scoreToWinPct(res.score)
      };
    }

    const cfg = LEVELS[level] || LEVELS[6];
    const start = Date.now();
    const legal = E.generateLegalMoves(st);
    if (legal.length === 0) return null;
    if (legal.length === 1) {
      return { move: legal[0], score: 0, winPct: 50, depth: 1, elapsedMs: 0, pvUci: [E.moveToUci(legal[0])] };
    }

    const fen = E.stateToFen(st);
    const pvMap = new Map();
    let bestDepth = 1;

    // Magician & Sparring use Stockfish MultiPV to inspect tactical alternatives
    const wantMultiPv = aiStyle === 'magician'
      ? Math.min(6, legal.length)
      : (aiStyle === 'sparring' && !verifyBrilliant ? Math.min(5, legal.length) : cfg.multiPv);
    const searchTime = options.timeMs || (
      aiStyle === 'normal'
        ? cfg.timeMs
        : (level >= 6 ? 1600 : Math.min(650, Math.max(260, level * 120)))
    );
    const searchDepth = aiStyle === 'normal'
      ? cfg.depth
      : (verifyBrilliant ? Math.max(10, level * 2) : (level >= 6 ? 0 : Math.min(14, 4 + level * 2)));

    const bestUci = await runUciSearch({
      fen,
      multiPv: wantMultiPv,
      depth: searchDepth,
      timeMs: searchTime,
      signal: options.signal || null,
      onInfo: info => {
        bestDepth = Math.max(bestDepth, info.depth);
        pvMap.set(info.multipv, info);
      }
    });

    if (options.signal && options.signal.aborted) return null;

    const rawList = [...pvMap.values()]
      .map(info => {
        const m = E.uciToMove(st, info.uci);
        return m ? { move: m, score: info.cp, mate: info.mate ?? null, winPct: info.winPct, pvUci: info.pvUci || [info.uci] } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    // 1. Magician Style: pick verified Brilliant or highest-artistry move within tiny eval budget
    if (aiStyle === 'magician' && B && rawList.length > 0) {
      const annotated = annotateCandidates(st, rawList, 'active', ghostPlies);
      const styleCfg = B.AI_STYLES.magician;
      const eligible = annotated.filter(c =>
        (c.brilliant && (c.brilliant.isBrilliant || c.brilliant.isSetup)) &&
        c.brilliant.cpLoss <= styleCfg.maxCpLoss &&
        c.brilliant.winLoss <= styleCfg.maxWinLoss
      );
      let pick = annotated[0];
      if (eligible.length > 0) {
        eligible.sort((a, b) => (b.brilliant.score || 0) - (a.brilliant.score || 0));
        pick = eligible[0];
      }
      return {
        move: pick.move,
        score: pick.score,
        winPct: pick.winPct,
        depth: bestDepth,
        elapsedMs: Date.now() - start,
        pvUci: pick.pvUci,
        brilliant: pick.brilliant
      };
    }

    // 2. Sparring Style (Feed player brilliant chances without blatant blundering; verify ruthlessly after !!)
    if (aiStyle === 'sparring' && !verifyBrilliant && B && rawList.length > 1) {
      const best = rawList[0];
      const styleCfg = B.AI_STYLES.sparring;
      // Keep only sound moves within sparring budget (never turn equal/winning into dead lost)
      const sound = rawList.filter(c => {
        const cpLoss = best.score - c.score;
        const winLoss = best.winPct - c.winPct;
        const safe = c.winPct >= 30 || best.winPct < 36;
        return cpLoss <= styleCfg.maxCpLoss && winLoss <= styleCfg.maxWinLoss && safe;
      });
      if (sound.length > 1) {
        // Fast JS tactical tension pre-filter (< 5ms)
        const ranked = sound.map(c => {
          const ns = E.cloneState(st);
          E.applyMoveInPlace(ns, c.move);
          return { cand: c, nextSt: ns, tension: B.tacticalTension(ns) };
        }).sort((a, b) => b.tension - a.tension).slice(0, 2);

        let bestFeed = null;
        for (const item of ranked) {
          if (options.signal && options.signal.aborted) return null;
          const pLegal = E.generateLegalMoves(item.nextSt);
          if (pLegal.length < 2) continue;
          const pMap = new Map();
          await runUciSearch({
            fen: E.stateToFen(item.nextSt),
            multiPv: Math.min(3, pLegal.length),
            depth: 8,
            timeMs: 190,
            signal: options.signal || null,
            onInfo: info => { pMap.set(info.multipv, info); }
          });
          if (options.signal && options.signal.aborted) return null;
          const pList = [...pMap.values()]
            .map(info => {
              const m = E.uciToMove(item.nextSt, info.uci);
              return m ? { move: m, score: info.cp, mate: info.mate ?? null, winPct: info.winPct, pvUci: info.pvUci || [info.uci] } : null;
            })
            .filter(Boolean)
            .sort((a, b) => b.score - a.score);
          const pAnn = annotateCandidates(item.nextSt, pList, 'prefer', ghostPlies);
          const brilliantReply = pAnn.find(x => x.brilliant && x.brilliant.isBrilliant);
          if (brilliantReply) {
            bestFeed = {
              cand: item.cand,
              sparringHint: {
                hasBrilliant: true,
                bestPlayerUci: E.moveToUci(brilliantReply.move),
                bestPlayerSan: E.moveToSan(item.nextSt, brilliantReply.move),
                tag: brilliantReply.brilliant.tag,
                ghostPath: brilliantReply.brilliant.ghostPath
              }
            };
            break;
          }
        }

        const chosen = bestFeed ? bestFeed.cand : ranked[0].cand;
        return {
          move: chosen.move,
          score: chosen.score,
          winPct: chosen.winPct,
          depth: bestDepth,
          elapsedMs: Date.now() - start,
          pvUci: chosen.pvUci,
          sparringHint: bestFeed ? bestFeed.sparringHint : null
        };
      }
    }

    let chosenInfo = pvMap.get(1) || null;
    if (aiStyle === 'normal' && cfg.pickPool > 1 && pvMap.size > 1) {
      const candidates = [...pvMap.values()].sort((a, b) => b.cp - a.cp).slice(0, cfg.pickPool);
      chosenInfo = candidates[Math.floor(Math.random() * candidates.length)];
    }

    const uci = (chosenInfo && chosenInfo.uci) || bestUci;
    const move = (uci && E.uciToMove(st, uci)) || legal[0];
    return {
      move,
      score: chosenInfo ? chosenInfo.cp : 0,
      winPct: chosenInfo ? chosenInfo.winPct : 50,
      depth: bestDepth,
      elapsedMs: Date.now() - start,
      pvUci: chosenInfo ? chosenInfo.pvUci : [uci]
    };
  }

  const OPP_MODEL = {
    1: { depth: 1, k: 5, temp: 260, timeMs: 80 },
    2: { depth: 3, k: 4, temp: 165, timeMs: 100 },
    3: { depth: 6, k: 3, temp: 105, timeMs: 120 },
    4: { depth: 9, k: 2, temp: 60, timeMs: 140 },
    5: { depth: 13, k: 2, temp: 28, timeMs: 160 }
  };

  const SELF_DEPTH = { 1: 2, 2: 4, 3: 7, 4: 10, 5: 14, 6: 99 };

  async function evaluateMovesAsync(st, selectedSq = -1, options = {}) {
    const profile = EVAL_PROFILES[options.profile] || EVAL_PROFILES.deep;
    const selfLevel = Number.isInteger(options.selfLevel) ? Math.max(1, Math.min(6, options.selfLevel)) : 6;
    const opponentLevel = Number.isInteger(options.opponentLevel) ? Math.max(1, Math.min(6, options.opponentLevel)) : 6;
    const brilliantMode = options.brilliantMode || 'off';
    const ghostPlies = options.ghostPlies || 4;
    const targetDepth = Math.min(options.maxDepth || profile.maxDepth, SELF_DEPTH[selfLevel] || 99);
    const allLegal = E.generateLegalMoves(st);
    const targets = selectedSq >= 0 ? allLegal.filter(m => m.from === selectedSq) : allLegal;
    if (targets.length === 0) return [];

    const modeCfg = (B && B.EVAL_MODES[brilliantMode]) || { multiPv: 3 };
    const requestedLimit = options.limit || (selectedSq >= 0 ? 5 : Math.max(3, modeCfg.multiPv || 3));
    const limit = Math.min(requestedLimit, targets.length);
    const displayLimit = options.displayLimit || (selectedSq >= 0 ? 5 : (brilliantMode === 'off' ? 3 : 4));
    const fen = E.stateToFen(st);
    const searchMoves = selectedSq >= 0 ? targets.map(m => E.moveToUci(m)) : null;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

    const byDepth = new Map();
    let latestList = [];
    let latestDepth = 1;
    let lastEmit = 0;

    const buildList = map => {
      const out = [];
      for (const info of map.values()) {
        const m = E.uciToMove(st, info.uci);
        if (m) {
          out.push({
            move: m,
            score: info.cp,
            mate: info.mate ?? null,
            winPct: info.winPct,
            pvUci: info.pvUci || [info.uci]
          });
        }
      }
      out.sort((a, b) => b.score - a.score);
      return out.slice(0, limit);
    };

    const rankForDisplay = raw => {
      const annotated = annotateCandidates(st, raw, brilliantMode, ghostPlies);
      if (!B || brilliantMode === 'off' || annotated.length <= 1) {
        return annotated.slice(0, displayLimit);
      }
      // Keep objective best (★) visible alongside top brilliant / setup / venture lines
      const objBest = annotated[0];
      const specials = annotated.filter(c => c.brilliant && (c.brilliant.isBrilliant || c.brilliant.isSetup));
      specials.sort((a, b) => (b.brilliant.score || 0) - (a.brilliant.score || 0));
      const merged = [];
      const seen = new Set();
      for (const item of specials) {
        const key = E.moveToUci(item.move);
        if (!seen.has(key)) { seen.add(key); merged.push(item); }
      }
      const bestKey = E.moveToUci(objBest.move);
      if (!seen.has(bestKey)) {
        seen.add(bestKey);
        merged.splice(Math.min(1, merged.length), 0, objBest);
      }
      for (const item of annotated) {
        if (merged.length >= displayLimit) break;
        const key = E.moveToUci(item.move);
        if (!seen.has(key)) { seen.add(key); merged.push(item); }
      }
      return merged.slice(0, displayLimit);
    };

    await runUciSearch({
      fen,
      multiPv: limit,
      depth: targetDepth,
      timeMs: options.timeMs || profile.timeMs,
      searchMoves,
      signal: options.signal || null,
      onInfo: info => {
        if (!byDepth.has(info.depth)) byDepth.set(info.depth, new Map());
        const dMap = byDepth.get(info.depth);
        dMap.set(info.multipv, info);
        if (info.depth >= latestDepth && (dMap.size >= limit || Date.now() - lastEmit > 160)) {
          const list = buildList(dMap);
          if (list.length > 0) {
            latestList = list;
            latestDepth = info.depth;
            lastEmit = Date.now();
            if (onProgress) onProgress(rankForDisplay(latestList), latestDepth, false);
          }
        }
      }
    });

    if (options.signal && options.signal.aborted) return null;
    if (byDepth.size > 0) {
      const depthsDesc = [...byDepth.keys()].sort((a, b) => b - a);
      const bestD = depthsDesc.find(d => byDepth.get(d).size >= limit) ?? depthsDesc[0];
      const list = buildList(byDepth.get(bestD));
      if (list.length > 0) {
        latestList = list;
        latestDepth = bestD;
      }
    }
    if (opponentLevel < 6 && OPP_MODEL[opponentLevel] && latestList.length > 0) {
      const opp = OPP_MODEL[opponentLevel];
      const adjusted = [];
      for (const item of latestList.slice(0, displayLimit)) {
        if (options.signal && options.signal.aborted) return null;
        const nextSt = E.cloneState(st);
        E.applyMoveInPlace(nextSt, item.move);
        const oppLegal = E.generateLegalMoves(nextSt);
        if (oppLegal.length === 0) {
          const isMate = E.isInCheck(nextSt.board, nextSt.turn);
          adjusted.push({ ...item, score: isMate ? 20000 : 0, mate: isMate ? 1 : null, winPct: isMate ? 99 : 50 });
          continue;
        }
        const afterFen = E.stateToFen(nextSt);
        const oppPv = new Map();
        await runUciSearch({
          fen: afterFen,
          multiPv: Math.min(opp.k, oppLegal.length),
          depth: opp.depth,
          timeMs: opp.timeMs,
          signal: options.signal || null,
          onInfo: info => { oppPv.set(info.multipv, info); }
        });
        if (options.signal && options.signal.aborted) return null;
        const vals = [...oppPv.values()].sort((a, b) => b.cp - a.cp);
        if (vals.length === 0) {
          adjusted.push(item);
        } else {
          const bestOpp = vals[0].cp;
          if (Math.abs(bestOpp) >= 18000) {
            const sc = -bestOpp;
            const oppMate = vals[0].mate !== null ? -vals[0].mate : null;
            adjusted.push({ ...item, score: sc, mate: oppMate, winPct: scoreToWinPct(sc, oppMate) });
          } else {
            let wSum = 0, sSum = 0;
            for (const v of vals) {
              const w = Math.exp((v.cp - bestOpp) / opp.temp);
              wSum += w;
              sSum += w * (-v.cp);
            }
            const expCp = Math.round(sSum / wSum);
            adjusted.push({ ...item, score: expCp, mate: null, winPct: scoreToWinPct(expCp) });
          }
        }
      }
      adjusted.sort((a, b) => b.score - a.score);
      latestList = adjusted;
    }

    const finalRanked = rankForDisplay(latestList);
    if (onProgress && finalRanked.length > 0) onProgress(finalRanked, latestDepth, true);
    return finalRanked;
  }

  // Fast check whether a played move was a Brilliant Move (!!) or missed one.
  async function detectMoveBrilliantAsync(prevSt, move, options = {}) {
    if (!B) return null;
    const legal = E.generateLegalMoves(prevSt);
    if (legal.length < 2) return null;
    const playedUci = E.moveToUci(move);
    const pvMap = new Map();
    await runUciSearch({
      fen: E.stateToFen(prevSt),
      multiPv: Math.min(4, legal.length),
      depth: options.depth || 11,
      timeMs: options.timeMs || 260,
      signal: options.signal || null,
      onInfo: info => { pvMap.set(info.multipv, info); }
    });
    if (options.signal && options.signal.aborted) return null;
    const list = [...pvMap.values()]
      .map(info => {
        const m = E.uciToMove(prevSt, info.uci);
        return m ? { move: m, score: info.cp, mate: info.mate ?? null, winPct: info.winPct, pvUci: info.pvUci || [info.uci] } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    if (list.length === 0) return null;
    const annotated = annotateCandidates(prevSt, list, 'prefer', options.ghostPlies || 4);
    const played = annotated.find(x => E.moveToUci(x.move) === playedUci) || null;
    const missedBrilliant = (!played || !played.brilliant?.isBrilliant)
      ? (annotated.find(x => x.brilliant?.isBrilliant) || null)
      : null;
    return {
      isBrilliant: Boolean(played && played.brilliant?.isBrilliant),
      brilliant: played ? played.brilliant : null,
      missedBrilliant,
      bestWinPct: annotated[0].winPct
    };
  }

  async function shutdown() {
    backendReady = false;
    if (!backendPromise) return;
    const p = backendPromise;
    backendPromise = null;
    try {
      const b = await p;
      if (b && b.close) b.close();
    } catch {}
  }

  return {
    LEVELS,
    EVAL_PROFILES,
    isReady: () => backendReady,
    scoreToWinPct,
    chooseMoveAsync,
    evaluateMovesAsync,
    detectMoveBrilliantAsync,
    shutdown
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ChessAI;
}
