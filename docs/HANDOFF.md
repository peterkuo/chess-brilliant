# Chess Brilliant（西洋棋妙手大師）專案交接

## 現況總覽
- **版本**：`v001`（獨立新專案 `C:\projects\webApp\chess-brilliant`，以 `chess-master` 為母版衍生）
- **授權**：GNU GPL-3.0-or-later（內建 Stockfish 19 Lite Single WASM + NNUE）
- **發布狀態**：**待 GH 發布員單線建倉、啟用 Pages 與上架 `webApps`**（已乾淨本機 `git commit`，未執行 `gh repo create`）
- **公開清單 1 行介紹草稿**：`西洋棋妙手大師 — Stockfish 19 離線對弈，支援魔術師／餵球陪練 AI、浪漫鋪路評估、虛影棋子妙手推演與經典 !! 名局`

## 驗收紀錄（v001）
- **測試矩陣**：[tools/test-profile.json](../tools/test-profile.json)（`R219 planned v001 general`）
- **自動化硬防線**：
  - `node --test tools/verify.mjs tests/chess-brilliant.test.mjs`：**22/22 pass**（含 18 語系、`offline.html` 單檔隔離、101 局名局合法步、16 組精選妙手中局、歌劇院 `Qb8+!!` 鑑定與虛影路徑、魔術師／餵球 AI 測試）
  - `node ../webapp-kit/tools/stability-lint.mjs . --strict`：**0 error / 0 warning**
  - `node ../webapp-kit/tools/stability-smoke.mjs .`：**PASS 8/8 gates**
- **雙端實測（Chrome CDP 隔離環境）**：
  - 桌機 `1280×800`：0px 溢位、棋盤 `780×780` 滿高、0 Console Error、虛影棋子推演層正常繪製
  - 手機 `390×844`：0px 溢位、頂列 `44px`、狀態列與棋盤間距 `4px`、0px 重疊、底部按鈕全 `50px`
- **獨立唯讀評審團 2.1**：首輪 `84/100` → 修繕 `.eval-slot` 雙列滿寬、虛影層角標避讓與 `.setup-preset-select` 滿寬後，第 2 輪複驗 **`94 / 100`（無 P0/P1，正式放行）**

## 核心功能
1. 完整沿用 `chess-master` 介面按鈕與棋類憲法（6 級棋力、互動棋譜、P2P 4 碼開房＋觀戰、護眼配色 R163、PGN/FEN、單檔離線 `offline.html`）。
2. **電腦妙手風格**：標準 / 魔術師（電腦積極打 `!!`）/ 餵球陪練（替玩家製造 `!!`，預設不洩題提醒，可開關分級提示；玩家走出 `!!` 後電腦立刻切回最強防守驗招）。
3. **我方評估妙手導向**：一般最佳 / 優先找妙手 / 積極鋪路 / 浪漫冒險（願先走差幾步佈局後續 `!!`，並並列客觀最佳著）。
4. **虛影棋子推演路徑**：棋盤獨立 `<g class="ghost-layer">` 以半透明虛影棋子、虛線箭頭與 `①②③④` 標出後面幾步如何走向 `!!`。
5. **擺殘局精選妙手中局 & 妙手名局打譜**：擺殘局內建 16 組驗證妙手中局與「我的妙手收藏」；名局打譜置頂 21 局經典 `!!` 名局並提供一鍵跳至妙手前一手。

## v002

v001 已發布並封存。v002 修正正式站統計路徑、標題與歷史下載檔名。22 項測試與 8 道穩定性檢查通過，嚴格檢查無警告。

## 2026-12-29 多語增量（v003）

補齊新局、模式、空棋譜與妙手評估文字。依 R234 r2 核對 18 語入口、德語與阿語切換及已存偏好，已重建 offline.html。verify、嚴格 lint、smoke 通過。由 v002 升至 v003。僅複驗此變動及直接影響，未重評整款。

## 2026-12-29　R236 單庫驗證

預覽及煙霧測試依頁面實際依賴允許 brilliant.js。固定 gzip 的 OS 欄位與既有離線檔一致，逐筆解壓核對原始位元組，保留整檔重建比對。僅調整開發工具與測試，交付內容與版號不變。
