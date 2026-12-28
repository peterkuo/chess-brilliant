# Chess Brilliant 專案知識庫

## 🎯 願景、憲法與真人原話（神聖不可動）

- **2026-12-28 真人拍板與核心需求原話**：
  > 「D. 全部整合，獨立新 App（chess-brilliant）」
  > 「B（推薦）廣義西洋棋藝術」
  > 「（推薦）預設不提示（保留實戰驚喜），但提供開關可打開提醒與分級提示」
  > 「（推薦）餵球陪練（精選中局起手，幾步內就能在實戰中打出 !!，同時保留標準開局切換）==>在擺殘局裡提供」
  > 「界面(按鈕)應該跟現在的西洋棋大師一致。只是跟電腦打的時候，多一個選項是，電腦要不要積極打 brilliant。然後，我方的評估也多個選項，要不要積極打 brilliant，甚至為了 brilliant 故意走差好幾步。有brilliant 可能時，用虛的棋子走法，標出後面幾步怎麼走就會是 brilliant。然後名局，針對有 brlliant 的名局」

- **不可動憲法**：
  1. 承繼 `TWO-PLAYER-GAME-SPEC.md` 棋類憲法全部 10 項基礎功能，零省略。
  2. 沿用 `chess-master` 按鈕結構與雙端佈局（桌機 `1280×800` 左滿版棋盤＋右控制欄；手機 `390×844` 5 層 Flex 直列）。
  3. 猜招模式與「餵球提醒關閉」狀態下，嚴禁自動顯示虛影路徑或 `!!` 破梗。

## 💡 給人看的技術真相與決策依據

- **單執行緒 Stockfish 19 Lite WASM 的效能取捨**：為了讓 GitHub Pages 與單檔 `offline.html` 不需 `SharedArrayBuffer` / COOP / COEP 也能離線跑，本專案使用單執行緒 WASM。因此「餵球陪練」採兩段式設計：先用 JS 層 `tacticalTension`（< 5ms）從 MultiPV 篩出前 2 個最有張力的候選，再跑短時 Stockfish（~190ms）確認玩家是否真有 `!!`，避免手機單步卡頓。
- **「為了 brilliant 故意走差幾步」的安全防線**：浪漫冒險模式允許最多 1.85 兵 / 22% 勝率損耗來鋪墊後續 `!!`，但仍禁止把局面直接送成必輸（`winPct < 28` 淘汰），且評估列永遠保留客觀最佳著供對照。
- **授權**：因內含 Stockfish 19 Lite Single WASM（GPL-3.0），全專案採 GNU GPL-3.0-or-later。

## ⭐ 核心決策與踩坑解法

- **共用 `brilliant.js` 鑑定核心**：魔術師 AI、餵球 AI、我方評估、虛影路徑、擺殘局精選中局與賽後復盤全部共用 `ChessBrilliant`，避免各模式評價互相矛盾。
- **虛影圖層隔離**：`<g class="ghost-layer" pointer-events="none" data-share-omit="1">` 疊在棋盤 SVG 上方，既不攔截點擊／拖曳，也不會污染乾淨的殘局分享圖。

## 📥 近期收件區

- `2026-12-28`：v001 完成建置、全硬防線（verify 22/22、lint 0/0、smoke 8/8）與獨立評審團 2.1 複驗 **94 / 100** 放行，已本機 commit 並釋鎖，待 GH 發布員單線建倉上架。

- 正式站統計限定 /chess-brilliant/ 與其 index.html。歷史下載檔名使用 chess-brilliant-vNNN.html，測試須排除母版網址。
