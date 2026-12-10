# 台灣公開報價｜查核與上線說明

2026-12-10 正式版更新資料依據與原始報價連結，不在公網重刊待確認授權的報價快照。私下審閱快照不寫入 Supabase，也不回填折舊、成交中位數、P10–P90 或歷史圖。

## 來源與範圍

- [Apple 台灣 Trade In](https://www.apple.com/tw/shop/trade-in)：原廠折抵上限，不是現金回收；iPhone 以型號配對，iPad、Mac、Watch 採原站標示的適用範圍，不把系列上限當成某台機器的估價。
- [品光數位](https://www.pk3c.com.tw/acquisitionitem/usedphone/)：台灣公司貨、原廠保固外的收購區間。沒有明確機型的原表資料不繼承至上一型號。
- [傑昇通信](https://www.jyes.com.tw/recycle.php?act=list&cid=1)：取可讀且型號可對應的單一機型頁容量價，不以列表的最高價代填各容量。
- [miko 米可 iPhone 16 系列](https://www.miko3c.com/recycle/High-Price-Purchase/apple/iPhone16/)：最高收購價，2026-12-01 來源更新；以該日期起算到期。

公開報價如無來源更新日期，保留查核日期，不宣稱是即時或當日發布價。14 天後收起金額，只留下原頁連結。未列的機型或規格顯示無公開報價。通路機況標準不同，不混算。現有 Supabase 的五筆獨立樣本門檻仍保留；未分類貼文與草稿不進入行情。

## 本機重建與上線門檻

1. 程式執行 `npm ci --legacy-peer-deps`。沒有 Supabase 設定會進入不寫入資料庫的預覽模式。前端只用既有的公開 anon key，勿放服務角色金鑰。
2. 商業使用權未核實前，把實際快照留在私下審閱，不提交公共儲存庫或成為付費資料。審閱用快照放 `src/data/publicPriceSnapshot.json`。未提供快照時仍可建置與使用查詢頁。
3. 保存經授權使用的來源快照，在相同時間基準下執行 `python scripts/import-public-price-snapshot.py --apple APPLE.html --pk3c PK3C.html --jyes-dir JYES_DIR --miko16 MIKO.html --observed-at ISO8601_WITH_ZONE --output src/data/publicPriceSnapshot.json`。JYES 檔名須對應原站網址尾段（例如 `Apple-iPhone-16.html`）；JYES 和米可為選填。
4. 執行 `node scripts/test-public-quotes.mjs src/data/publicPriceSnapshot.json`、`node scripts/test-market-evidence.mjs`、`npm run validate:pricing` 和 `npm run build`。查核跳出的無對應規格，不手動猜測。部署在正式金流與資料分離的測試環境先驗收。
5. 收費以前：確認通路資料得用於商業展示，並取得有權使用的實際成交資料（合作通路已完結訂單或有佐證且完成審查的回報）。盤點正式資料庫熱門機型近 90 天覆蓋率，測試既有審核、權限與丟棄個資的流程；先發布達標規格。若要收費，需另行確認方案、支付、伺服器端會員權限、發票/退費與維運。靜態前端或把資料包進 JS 不能做付費資料的權限隔離。
