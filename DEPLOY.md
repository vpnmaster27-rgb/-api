# Render 部署 API

## Render Web Service

若版本包含「大樓主檔」與「例行任務總覽」，請在已匯入 COBie 的目標資料庫執行一次 `npm run db:maintenance`（工作目錄是本 API 的 package.json 所在資料夾）。這個指令新增設備保養分鐘、例行任務與設備關聯，並補入既有的 45 個工項，可以重複執行。資料庫更新完成後再發佈 API 與 site。設備時間以分鐘填寫。

主檔 API 沿用現有 Web 的系統管理員模式。能連到此 API 的使用者即可讀寫主檔，包括 COBie 中原有的聯絡欄位。上線時須依管理網站的使用範圍配置存取權限。

- Root Directory：`web/backend`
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

連線 URI 只應放在 Render Environment Variables，不可提交至 Git、APK 或日誌。資料庫密碼如包含 URI 保留字，請使用 Supabase 顯示的完整 URI，不要自行拼接或修改。API 會強制使用 TLS 加密連線。

部署完成後開啟 `https://<Render 服務網址>/api/health`，期望看到 `status: ok` 和資料庫連線資訊。再把 Render 的 HTTPS 服務網址設為 App 的 API base URL，重新打包 APK 才能讓現場人員安裝連線。

## 注意事項

- API 使用 PostgreSQL 參數化查詢，Render 不需要 Access ODBC，也不需要 `.accdb` 檔案。
- Supabase 的 `users`、`work_orders` 不開放給 APK 直接存取；Render API 使用伺服器端 `DATABASE_URL` 連線。
- API 現階段沒有登入 Token 或逐使用者授權，僅適合受控測試。
- Render 免費 Web Service 閒置後可能休眠，喚醒時第一個請求會較慢。
