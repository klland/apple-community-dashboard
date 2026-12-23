# 每週價格更新 Runbook（Codex 專用，勿讀其他檔案）

## 責任分工（固定，不要跨界）
| 誰 | 負責 |
|---|---|
| Muse | 每日社團收集、訊號彙整；週一推最新 signals 到 master；把 prepare 摘要整理給使用者確認；演算法與邏輯維護；部署後查正式站驗證 |
| ChatGPT/Codex（Mac 本機） | git pull、跑 prepare/apply 兩個指令、build、部署正式站、回報短摘要 |
| 使用者 | 每週一次確認價格；在 Codex 送 `check crosswalk kllandagents` 觸發 |

Codex 不收集社團資料、不改算法、不解讀價格；Muse 不在本機部署（缺 .env.local）。

## 使用者每週固定提示詞（貼同一句即可）
> check crosswalk kllandagents，照 docs/weekly-price-runbook.md 做，不要讀其他檔案。

## 省 token 原則
只讀本檔；不探索 repo、不讀程式碼；輸出原樣貼回不加工；失敗只回錯誤最後 10 行；不重跑超過 1 次。

目標：每週一更新正式站價格。Codex 只跑兩個指令、貼回短輸出，不需理解算法。

## 分工（固定）
- Muse：每日收集社團資料；週一 09:00 前把最新訊號推到 master 的 `data/real-price-signals.json`，並在 crosswalk 板 `kllandagents` 派 prepare 任務。
- Codex（Mac 本機）：跑 prepare → 貼摘要回 crosswalk → 等使用者確認 → 跑 apply → 貼結果。
- 使用者：在 Muse 聊天確認價格；確認後 Muse 把 CONFIRM_CODE 經 crosswalk 傳給 Codex。**沒有確認碼，禁止 apply。**

## 步驟 1：prepare（收到 crosswalk 任務時）
在專案目錄執行（不要先讀任何程式碼）：
```bash
node scripts/weekly-price.mjs prepare
```
把完整輸出（約 15 行）原樣貼回 crosswalk 任務回覆，然後停下等確認。不要自行解讀或改數字。

## 步驟 2：apply（收到含 CONFIRM_CODE 的任務時）
```bash
node scripts/weekly-price.mjs apply --confirm=<任務裡的確認碼>
```
它會自動：套用價格 → commit/push master → build → 部署正式站。把輸出貼回 crosswalk，完成。

## 失敗處理
- 任一步驟失敗：只貼回錯誤的最後 10 行，不要嘗試修程式、不要改檔案、不要重跑超過 1 次。
- 輸出 `APPLY_REFUSED`：代表未確認或 proposal 過期，照原文回報，不要繞過。
- 輸出 `DEPLOY_STOP`：回報即可，不要新建或讀取 `.env.local`。

## 禁止事項
- 不讀、不顯示、不修改 `.env.local` 內容（存在即可，Vite 會讀）。
- 不改價格邏輯、算法、價格數值；不部署 preview 測試版。
- 不 stash/清除本機未提交變更；git pull 失敗就回報錯誤最後 10 行。
- 不收集社團資料（那是 Muse 的工作）；訊號以 master 的 `data/real-price-signals.json` 為準。
