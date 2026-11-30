# 維修派工 APP 後端 API

## COBie 設備與空間主檔

`asset_facilities`、`asset_floors`、`asset_spaces`、`asset_categories`、`asset_models`、`assets` 保存設備及位置主檔，來源批次於 `asset_imports`，保留原始列與欄位。摩天大樓為 `p7`，外部代碼 `L126`，空間顯示名稱只使用樓層代碼。設備以獨立 UUID 識別，不要求設備名稱或 TAG 全域唯一；以大樓、來源空間、類別、名稱及 TAG 的複合來源鍵重複匯入時維持 ID。

`maintenance_asset_rules` 只啟用已確認的任務對應，`work_order_assets` 支援一張工單多台設備。明確指定的 `explicit` 關聯優先於自動類別規則。工單 API 會回傳 `assetIds`、`equipment`、`floorNames`、樓層摘要 `unit`，並在工作說明附上 COBie 資料；重複同步不追加重複段落，重新排程後也會重新套用關聯。不確定的任務不自動配對。

初始化結構含 `sql/asset-master.sql`。`scripts/extract-cobie.py` 唯讀擷取 Excel 為暫存 JSON；`node scripts/import-cobie-master.mjs <json> --apply` 會在單一交易匯入、回填已確認任務及建立 `test-cobie-split-ac-115070` 測試任務。程式不把來源 Excel 寫回或上傳 Git。匯入器目前只開啟冷卻水泵、冷卻水塔清洗、發電機保養、發電機檢查四項規則。

Express API 使用 Supabase PostgreSQL 儲存帳號與共用工單。API 伺服器是唯一資料庫連線端；APK 不直接連 PostgreSQL，也不包含資料庫密碼。

## 啟動

需求：Node.js 20 以上，以及 Supabase PostgreSQL Session pooler 連線字串。

1. 複製 `.env.example` 為 `.env`。
2. 在 Supabase Dashboard 的 **Connect → Session pooler** 複製連線 URI，填入 `.env` 的 `DATABASE_URL`。
3. 執行：

```sh
npm ci
npm start
```

`DATABASE_URL` 是秘密，不要提交 Git、放進 APK 或寫入日誌。正式部署時，請在 Render 服務的環境變數中設定；不要建立 `.env` 檔上傳到 Render。

## 資料表

- `public.users`：帳號、顯示名稱、密碼、群組與主管旗標。
- `public.work_orders`：工單 ID、JSON payload 與更新時間。

目前 Supabase 專案已建立上述資料表並載入既有測試資料。`npm run db:init` 只會建立缺少的結構並啟用 RLS，不會刪除或重建資料。

## API

- `POST /api/register` — 註冊測試帳號
- `POST /api/login` — 登入並回傳使用者資訊
- `GET /api/users` — 取得人員名冊，不回傳密碼
- `GET /api/time` — 取得伺服器時間資訊
- `GET /api/health` — 確認 API 與 PostgreSQL 可連線
- `GET /api/tasks`、`GET /api/tasks/app` — 取得工單
- `PUT /api/tasks/:id` — 更新單筆工單
- `POST /api/tasks/initialize`、`POST /api/tasks/sync` — Web 工單同步

App 表單的 `formData` 不會由 API 保存或回傳。帳號密碼目前仍依測試版相容需求以明文保存，請使用測試專用密碼，不要與其他系統共用。

## 部署

Render Web Service 設定：

- Root Directory：`web/backend`
- Build Command：`npm ci`
- Start Command：`npm start`
- Environment：`NODE_ENV=production`、`DATABASE_URL`、`DB_POOL_SIZE=5`

服務會監聽 Render 注入的 `PORT` 並綁定 `0.0.0.0`。部署後以 `/api/health` 確認連線。

目前 API 尚未加入登入 Token 或逐使用者授權，因此仍屬測試用途；正式對外使用前應加入 API 身分驗證與存取控制，並將明文密碼改成安全雜湊。

## 任務處理時長

App 接取任務時將開始時間寫入本機，標記完成時保存結束時間；背景或重啟不會重設開始時間。時間紀錄及離線操作先持久化至裝置，再由前景自動同步程序每 15 秒、啟動與回到前景時補傳。使用既有登入帳號驗證；登入逾時時，紀錄仍留在本機，該帳號重新登入後自動補傳。沒有手動上傳時間按鈕。

`POST /api/work-times/sync` 以紀錄 ID 及修訂版去重，防止重試重複計次或舊資料覆蓋完成紀錄。資料存於 `task_work_times`，歷史工單缺少接取時間者不推算處理時間。`GET /api/reports/task-durations` 依例行／非例行、任務名稱及員工聚合；以完整毫秒值先計算平均，再向上取整為分鐘。未有有效完成紀錄者回傳空平均值。

資料庫初始化含 `sql/work-timing.sql`。`node --test scripts/work-timing-test.mjs` 可檢查平均值、離線重啟、自動補傳的帳號隔離與同步期間的修訂衝突。

## 週期任務輪派

年度保養工單依大樓及任務名稱各自輪派。後端每天 09:02 讀取 `supervisor=false` 的帳號；一輪名單建立後，所有仍合資格的成員各自自動分派一次，才進下一輪。新帳號於下一輪加入，已離職或改為主管的帳號不阻擋本輪完成。候選人先遵守輪派，再盡量避免當天重複，並兼顧分派工時。

後端每 30 秒檢查合資格帳號的指紋，變動時重算尚未派送的任務。各種任務各自凍結本輪名單，新人必須從每種任務的下一輪加入；包括已排定、尚未第一次派送的任務。重算不更動已發生的派送與人工轉移紀錄。系統在 `task_rotation_states` 的保留鍵 `__eligible_roster_signature__` 保存名冊指紋，避免未變動時重算。

出勤不影響輪派計次。自動分派給 D 後即計 D 一次；若派送時 D 未出勤，實際任務轉為主管可見的「未分派」，保留原自動分派紀錄，之後人工轉交對象不納入輪派計算。`dispatchAttendance.js` 讀取 `users.is_present`，預設為 true，手動設為 false 後持續未出勤直到改回 true。正式打卡系統尚未串接；未來只需替換該出勤查詢，不可先從輪派候選名單排除未出勤者。人員 API 的 `isPresent` 供 Web 顯示實際出勤狀態。

未出勤的任務實際指派到主管帳號：優先出勤者、再優先機電組長、最後依使用者 ID。自動轉交以 `assignmentSource=automatic_supervisor`、`mobileStatus=unassigned` 保存；人工轉移一律 `assignmentSource=manual`、`mobileStatus=todo`，並記錄 `assignedSupervisor`。App 對人工轉入主管、尚未接取的任務維持「待接取」，不因原期限已過而改列已逾期。原始 `autoAssignment` 及輪派紀錄不變。

`task_rotation_states` 保存本輪名單及已派人員，`task_auto_assignments` 依工單 ID 保存獨立的原始自動分派紀錄。人工轉移不改動這些紀錄。未來工單上的 `autoAssignment.preview=true` 僅供預覽，不消耗實際輪次；當天派送才記錄實際輪派。重新排程會重新讀取後端計算結果，不能由瀏覽器改寫已發生的自動分派。

首次啟用時依既有工單的原始自動排程歷程建立起始進度。無法確認原始人員的舊工單不把轉移後的人員當成自動分派對象。`npm run db:init` 包含輪派資料表結構。可執行 `node --test scripts/rotation-test.mjs` 檢查輪派與轉移隔離規則。
