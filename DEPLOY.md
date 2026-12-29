# Render 部署 API

## Render Web Service

若版本包含「大樓主檔」與「例行任務總覽」，請在已匯入 COBie 的目標資料庫執行一次 `npm run db:maintenance`（工作目錄是本 API 的 package.json 所在資料夾）。這個指令初始化題庫與填答表、新增設備保養分鐘、例行任務與設備關聯，並補入既有的 45 個工項，可以重複執行。資料庫更新完成後再發佈 API 與 site。設備時間以分鐘填寫。

主檔 API 沿用現有 Web 的系統管理員模式。能連到此 API 的使用者即可讀寫主檔，包括 COBie 中原有的聯絡欄位。上線時須依管理網站的使用範圍配置存取權限。

- Root Directory 留空，發布儲存庫根目錄即是桌面的 web/backend。
- Runtime：Node
- Build Command：`npm ci`
- Start Command：`npm start`
- Health Check Path：`/api/health`

設定環境變數：

| Key | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Supabase Dashboard > Connect > Session pooler 顯示的完整 URI |
| `DB_POOL_SIZE` | `5` |
| `APP_COMPLETED_TASK_RETENTION_HOURS` | `0`（維持預設行為） |

連線 URI 只應放在 Render Environment Variables，不可提交至 Git、APK 或日誌。資料庫密碼如包含 URI 保留字，請使用 Supabase 顯示的完整 URI，不要自行拼接或修改。API 以 TLS 驗證憑證鏈和主機名。Supabase 連線使用 src/supabase-root.crt。更換信任鏈時，先核對服務方提供的 CA，再更新此檔或指定 DB_CA_PEM。請勿關閉驗證。

部署完成後開啟 `https://<Render 服務網址>/api/health`，期望看到 `status: ok` 和資料庫連線資訊。再把 Render 的 HTTPS 服務網址設為 App 的 API base URL，重新打包 APK 才能讓現場人員安裝連線。

## 注意事項

- API 使用 PostgreSQL 參數化查詢，Render 不需要 Access ODBC，也不需要 `.accdb` 檔案。
- Supabase 的 `users`、`work_orders` 不開放給 APK 直接存取；Render API 使用伺服器端 `DATABASE_URL` 連線。
- App 使用登入憑證，Web 管理操作仍以系統管理員執行。請限制管理網站與相關端點的對外存取。
- Render 免費 Web Service 閒置後可能休眠，喚醒時第一個請求會較慢。
## 網站與 API 同版發布

從桌面的 web 編輯，backend/site 是產生的發布檔。請在 web/backend 執行 `npm run site:sync`。GitHub Desktop 應一併勾選更新的 site 檔案、site/release.json、後端程式、scripts/check-release.mjs 和 src/supabase-root.crt。勿提交 .env。執行 `npm run site:check` 可比對發布檔案與本機來源。

本機提交前檢查使用 scripts/site-pre-commit。重新複製儲存庫時，若尚無 pre-commit，將此檔複製為 .git/hooks/pre-commit。檢查只讀取檔案及暫存內容，不會替你提交或上傳。

Render 靜態網站以儲存庫根目錄執行 `npm run build`，發布目錄為 site。建置產生 /version.json。API 啟動時比對發布清單，在紀錄中列出 Render 提交版本。發布後比對網站 /version.json 與 API /api/health 的 commit 是否相同，並以測試帳號驗證名冊、叫修與接取。兩個服務若使用不同分支或未執行建置，不能只依部署成功判斷同版。

切換本次 API 之前，讓舊手機連線同步完畢。App 工單與名冊改為帶登入憑證，異動須帶伺服器版本，Web、API 和手機應安排在同一更新時段。舊版手機及尚未重新整理的 Web 可能收到 401 或 409。


## 主管今日派出

GET /api/today-dispatch/:kind 使用 App Bearer 憑證，kind 可選 maintenance、repair、emergency。依台灣日期、派駐和職類回傳工單摘要與出勤人員。保養依排程日（台灣時間）列出，前一晚提前發送、改派、接取均不改變歸屬日期。沒有排程日的舊單才用實際派出日。未到發送時段的排程僅供查看，叫修與一般異常用送達後台時間，烽火台用本輪第一次異常時間。已完成和待覆核僅可檢視。改派沿用原模組的 POST transfer，加上 todayDispatch=true、清單 date、目標 account 及工單 baseVersion（保養）或 revision（叫修、異常）。收到 409 時先重整。
