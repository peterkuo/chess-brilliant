# Chess Brilliant（西洋棋妙手大師）專案規則

本專案沿用上層共用規範 `../webapp-kit/AGENTS.md`（備援快照見 `docs/WEBAPP-RULES.md`）與 `../webapp-kit/docs/TWO-PLAYER-GAME-SPEC.md`。

- 每次施工先依共用開工流程檢查規範更新，再按固定順序讀本專案 `README.md`、`docs/HANDOFF.md`、`docs/KNOWLEDGE.md`（**必先完整讀完第一層「願景／憲法／真人原話」與第二層「給人看的技術真相」，絕不擅改真人原話與憲法**）、`docs/RIGHTS.md` 和 Git 工作區。
- 討論定案、出現隱性技術取捨、解坑或換題時自動記錄至 `docs/KNOWLEDGE.md`；使用者說「`收尾`」時依共用庫標準收尾 SOP 辦理。

## 專案定位與例外

- **產品名稱**：`chess-brilliant`（繁中「西洋棋妙手大師」、英文「Chess Brilliant」）。
- **授權專案例外**：因內建 **Stockfish 19 Lite Single WASM（含 NNUE，`stockfish@19.0.2`）**，本專案採 **GNU GPL-3.0-or-later** 授權（詳見 `LICENSE`、`docs/RIGHTS.md`）。
- **介面與衍生原則**：本專案以 `../chess-master` 為母版獨立衍生，維持相同按鈕佈局與棋類憲法全部能力，不執行 `sync-ui.mjs` 反向或盲目覆蓋。
- **核心特色**：
  - 廣義西洋棋藝術妙手鑑定（`brilliant.js`）：棄子、精妙靜著、神奇救和與多步鋪路。
  - 電腦風格可獨立切換（標準 / 魔術師積極打 `!!` / 餵球陪練替玩家製造 `!!`，且找到妙手後自動切最強防守驗招）。
  - 我方評估可獨立設定妙手導向（一般最佳 / 優先妙手 / 積極鋪路 / 浪漫冒險：願先走差幾步換取後續 `!!`）。
  - 棋盤獨立 `<g class="ghost-layer">` 虛影棋子推演路徑（2–4 半回合，半透明虛影＋虛線箭頭＋步數編號＋終點 `!!` 光環）。
  - 擺殘局內建 16 組精選妙手中局與本機「我的妙手收藏」；名局打譜聚焦 21 局歷史經典 `!!` 名局並附一鍵跳至妙手前一手。

## 常用指令

```powershell
node tools/icons.mjs
node tools/offline.mjs
node --test tools/verify.mjs tests/chess-brilliant.test.mjs
node tools/preview.mjs
```
