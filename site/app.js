/* ==========================================================================
   維管中樞｜物業維修派工平台 應用程式
   登入成功後載入使用者可存取的資料
   ========================================================================== */
if (!window.DispatchAccess) {
  const root=document.getElementById('app');
  root.className='web-signin';
  root.innerHTML='<section class="access-card"><h1>登入元件載入失敗</h1><p>請重新整理頁面。</p></section>';
  if (location.origin==='http://127.0.0.1:3001') {
    root.querySelector('p').textContent='請關閉舊版 API 視窗，重新執行「啟動log的API.bat」後重新整理。';
    fetch('http://127.0.0.1:3002/api/health',{signal:AbortSignal.timeout(5000)})
      .then(res=>res.ok&&root.querySelector('section').insertAdjacentHTML('beforeend','<a class="btn btn-primary" href="http://127.0.0.1:3002/">開啟新版登入頁</a>')).catch(()=>{});
  }
} else window.DispatchAccess.start(function (viewer) {
  "use strict";
  const fetch=window.DispatchAccess.request;

  /* ---------- 常數與列舉 ---------- */
  const STORAGE_KEY = "dispatch-app-data-v3-"+viewer.account;
  const ACTIVE_VIEW_KEY = "dispatch-active-view-v1";
  // 115 年 11、12 月機電保養成功單（由 52 週保養進度表 sheet2 匯入）
  const IMPORTED_ORDERS = window.WEEKLY_MAINTENANCE_ORDERS || [];
  const IMPORTED_VERSION = window.WEEKLY_MAINTENANCE_VERSION || "";

  const CATEGORIES = {
    plumbing: { label: "水電", slaHours: 4, ico: "🔧" },
    hvac: { label: "空調", slaHours: 8, ico: "❄️" },
    carpentry: { label: "木工", slaHours: 24, ico: "🪚" },
    elevator: { label: "電梯", slaHours: 2, ico: "🛗" },
    fire: { label: "消防", slaHours: 6, ico: "🧯" },
    access: { label: "門禁保全", slaHours: 8, ico: "🔐" },
    other: { label: "其他", slaHours: 24, ico: "🛠️" },
    空調類: { label: "空調類", slaHours: 8, ico: "❄️" },
    機電類: { label: "機電類", slaHours: 8, ico: "⚙️" },
    消防類: { label: "消防類", slaHours: 6, ico: "🧯" },
    衛生設備類: { label: "衛生設備類", slaHours: 4, ico: "🚰" },
    土木類: { label: "土木類", slaHours: 24, ico: "🏗️" },
    公共事務類: { label: "公共事務類", slaHours: 24, ico: "🏢" },
    其他類: { label: "其他類", slaHours: 24, ico: "🛠️" },
  };

  const REPAIR_ITEMS = {
    空調類: ["其他", "冰水主機", "分離式冷氣", "箱型冷氣", "泵浦", "散熱水塔", "F/C", "濾網"],
    機電類: ["其他", "發電機", "高壓設備", "低壓設備", "進/排氣機", "電梯設備", "插座", "照明"],
    消防類: ["其他", "受信總機", "滅火器", "消防栓箱", "進氣/排煙機", "泵浦", "探測器", "插座", "照明", "指示燈", "防火鐵捲門", "防火門", "防煙垂壁"],
    衛生設備類: ["其他", "馬桶", "小便斗", "水龍頭", "給排水", "飲水機", "上下水池", "鏡子", "烘手機", "架子"],
    土木類: ["其他", "門", "窗戶", "地板", "天花板", "牆壁", "櫃子", "椅子", "連續壁", "沙包", "防水閘門", "鐵捲門", "帷幕", "落水頭"],
    公共事務類: ["其他", "電腦", "印表機", "電話", "網路", "申報", "監視錄影", "保全門禁"],
    其他類: ["其他", "管道間", "避雷針", "航空警示燈"],
  };

  const STATUS = {
    pending: { label: "待派工", color: "#f59e0b", next: ["progress", "vendor", "parts", "done"] },
    progress: { label: "處理中", color: "#3b82f6", next: ["vendor", "parts", "done"] },
    vendor: { label: "轉派廠商處理中", color: "#00848c", next: ["progress", "parts", "done"] },
    parts: { label: "待上傳", color: "#8b5cf6", next: ["progress", "vendor", "done"] },
    done: { label: "已完成", color: "#10b981", next: [] },
  };


  const isActiveStatus = status => ["progress","vendor","parts"].includes(status);
  const TECH_STATUS = {
    available: { label: "可派", cls: "badge-soft-green" },
    off: { label: "休假", cls: "badge-soft-gray" },
    onduty: { label: "值勤中", cls: "badge-soft-blue" },
  };

  // 行事曆使用的國定假日日期（未列入的年份仍可正常顯示週末）。
  const HOLIDAYS_BY_YEAR = {
    2027: new Set(["2027-01-01", "2027-02-04", "2027-02-05", "2027-02-08", "2027-02-09", "2027-02-10", "2027-03-01", "2027-04-05", "2027-04-06", "2027-04-30", "2027-06-09", "2027-09-15", "2027-09-28", "2027-10-11", "2027-10-25", "2027-12-24", "2027-12-31"]),
  };
  async function loadOfficialCalendars() {
    const calendars = await window.DispatchCalendar.load();
    for (const calendar of calendars) HOLIDAYS_BY_YEAR[calendar.year] = new Set(calendar.holidays);
    return calendars;
  }

  /* ---------- 後端 API（技師名冊資料來源） ---------- */
  // 直接用瀏覽器開啟 index.html 時，API 預設在 http://localhost:3000。
  // 若 API 換了埠號或主機，可在 index.html 載入 app.js 前先設定 window.DISPATCH_API_BASE。
  const API_BASE = String(window.DISPATCH_API_BASE || "https://dispatch-api-nrv9.onrender.com").replace(/\/+$/, "");
  // 人員名冊依伺服器台北時間及班表時段更新，至多30秒同步一次。
  const TECH_SYNC_HOUR = 9;
  // 上次同步結果快取在瀏覽器，讓非同步時段仍能看到名冊
  const ROSTER_CACHE_KEY = "dispatch-roster-cache-v2-"+viewer.account;
  const rosterStatus = user => ({label:user.attendanceLabel||'待同步班表',
    cls:user.attendanceStatus==='working'?'badge-soft-blue':user.attendanceStatus==='off'?'badge-soft-red':'badge-ghost'});
  // 工單同步到後端後，Web 與 App 使用同一份 WorkOrders 資料。
  const TASK_API = `${API_BASE}/api/tasks`;
  const TASK_MIGRATION_KEY = "dispatch-workorders-migrated-v1";
  let remoteTasks = new Map();
  let taskLastSyncedAt = 0;
  let kanbanRefreshing = false;
  let kanbanSyncError = "";
  let kanbanSyncSequence = 0;
  let taskSyncQueue = Promise.resolve();
  let backgroundTaskRefresh = false;
  let initialTasksLoading = true;

  /* ---------- 時間輔助 ---------- */
  const now = Date.now();
  const H = 3600 * 1000;
  const D = 24 * H;
  function ago(h) { return now - h * H; }
  function fromNow(h) { return now + h * H; }
  function daysAgo(d) { return now - d * D; }

  function fmtDateTime(ts) {
    if (!ts) return "—";
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fmtHM(ts) {
    if (!ts) return "—";
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fmtDate(ts) {
    if (!ts) return "—";
    const d = new Date(ts);
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  }

  /** 工單「開始」時間：匯入工單用施作日 startAt，其餘用建立時間 */
  function workOrderStartAt(wo) {
    return wo.startAt || wo.createdAt || wo.dueAt || 0;
  }

  /** 時間戳所屬月份，格式 YYYY-MM */
  function monthKeyOf(ts) {
    const d = new Date(ts == null ? Date.now() : ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }

  function monthLabelOf(key) {
    const [year, month] = String(key).split("-");
    return `${year}年${Number(month)}月`;
  }
  function uid(prefix) {
    return prefix + "-" + Math.random().toString(36).slice(2, 8).toUpperCase();
  }

  /* ---------- 種子資料 ---------- */
  // 技師名冊頁面是即時讀取 app.accdb 的 Users.username；
  // 這裡同步保留兩位技師，讓工單指派、工作量與報表能對應到真實人員。
  const seedTechnicians = [
    { id: "t1", name: "顧元翔", skills: ["plumbing", "hvac", "carpentry", "elevator", "fire", "access", "other"], status: "onduty", rating: 4.8, phone: "0912-000-001", region: "台北" },
    { id: "t2", name: "林冠伸", skills: ["plumbing", "hvac", "carpentry", "elevator", "fire", "access", "other"], status: "onduty", rating: 4.6, phone: "0912-000-002", region: "新北" },
  ];

  const seedProperties = [
    { id: "p7", name: "摩天大樓", address: "台北市中正區忠孝西路一段66號18樓", units: 0, type: "大樓" },
  ];

  /* ---------- 預設自動化規則 ---------- */
  const seedRules = [
    { id: "r1", category: "elevator", priority: "urgent", autoDispatch: true },
    { id: "r2", category: "fire", priority: "urgent", autoDispatch: true },
    { id: "r3", category: "plumbing", priority: "high", autoDispatch: true },
    { id: "r4", category: "hvac", priority: "high", autoDispatch: true },
    { id: "r5", category: "access", priority: "medium", autoDispatch: true },
    { id: "r6", category: "carpentry", priority: "medium", autoDispatch: false },
    { id: "r7", category: "other", priority: "low", autoDispatch: false },
  ];

  /* ---------- 示範工單 ---------- */
  // 115 年 11、12 月機電保養成功單由 data/weekly-orders-115-1112.js 匯入，
  // 其餘工單由使用者建立；兩者都會即時出現在行事曆上。
  // The historical 115-year weekly import is report data, not a live work-order seed.
  // Automation-generated work orders are created from the selected annual plan.
  const seedWorkOrders = [];

  /* ---------- 狀態 ---------- */
  let db = load();
  const state = {
    view: "dashboard",
    selectedPropertyId: '',
    filter: {
      q: "",
      category: "all",
      status: "all",
      month: monthKeyOf(now), // 工單管理預設只顯示「當月開始」的工單
      lateOnly: false,
      hideLate: false,
    },
    sort: { key: "createdAt", dir: "desc" },
    selectedWO: null,
    reportQuery: "",
    calMonth: null, // 行事曆目前顯示的月份（Date）
  };

  // 技師名冊：直接反映 app.accdb 的 Users.username（同步結果另存快取，不寫入示範資料）
  const roster = {
    users: [],
    error: null,
    loading: false,
    fetchedAt: null, // 同步時間，存的是「伺服器時間」的時間戳
    seq: 0,
    timer: null,
    cacheLoaded: false,
  };

  // 以伺服器（本機）系統時間為準的校時資訊
  const clock = {
    skew: 0, // 伺服器時間 - 瀏覽器時間（毫秒）
    timeZone: null, // 伺服器時區（IANA）
    todayNineAt: null, // 伺服器當地「今天 09:00」的時間戳
    nextNineAt: null, // 伺服器當地「下一次 09:00」的時間戳
    calibrated: false,
  };

  /** 重新產生一份乾淨的種子資料（工單需複製，避免新增／修改時動到種子） */
  function freshData() {
    return {
      workOrders: JSON.parse(JSON.stringify(seedWorkOrders)),
      technicians: seedTechnicians,
      properties: seedProperties,
      rules: seedRules,
    };
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.workOrders && parsed.technicians) {
          mergeImportedOrders(parsed);
          return normalizeWorkspaceData(parsed);
        }
      }
    } catch (e) { /* 忽略解析錯誤，回退種子資料 */ }
    return freshData();
  }

  // D+7 is an inclusive calendar day in Asia/Taipei, ending at 23:59:59.999.
  function taskDeadlineAt(task) {
    const start = task.startAt || task.startDate || task.createdAt;
    const value = start || task.dueAt;
    if (!value) return null;
    const literal = typeof value === 'string' && value.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
    const date = literal
      ? new Date(Date.UTC(Number(literal[1]), Number(literal[2]) - 1, Number(literal[3])))
      : new Date(new Date(value).getTime() + 8 * 3600000);
    if (!Number.isFinite(date.getTime())) return null;
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + (start ? 8 : 1)) - 8 * 3600000 - 1;
  }

  function normalizeWorkOrder(order) {
    const normalized = { ...order, dispatchTime:order.dispatchTime||"08:00", propertyId: order.routineFacilityId || order.propertyId || order.facilityId || (!order.building || order.building==="摩天大樓"?"p7":""), propertyName: order.routineFacilityName || order.propertyName || order.building || order.property || "" };
    normalized.dueAt = taskDeadlineAt(order);
    delete normalized.vendorId;
    delete normalized.vendorName;
    if (normalized.property) normalized.property = normalized.propertyName;
    return normalized;
  }

  function normalizeWorkspaceData(data) {
    data.properties = JSON.parse(JSON.stringify(seedProperties));
    delete data.vendors;
    data.workOrders = (data.workOrders || []).filter(order => {
      const completedAt=Number(order.completedAt);
      return (order.status!=='done'&&order.mobileStatus!=='done')||!completedAt||Date.now()<completedAt+14*86400000;
    }).map(normalizeWorkOrder);
    return data;
  }

  function sharedTask(task) {
    const technician = getTech(task.technicianId);
    const property = getProperty(task.propertyId);
    return {
      ...task,
      propertyName: task.propertyName || property?.name || task.property || "",
      technicianName: task.technicianName || technician?.name || "",
    };
  }

  async function bootstrapSharedTasks() {
    try {
      let response = await fetch(TASK_API, { cache: "no-store", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      let payload = await response.json();
      if (!Array.isArray(payload.tasks)) throw new Error("任務 API 回應格式不正確");

      let migrated = false;
      try { migrated = localStorage.getItem(TASK_MIGRATION_KEY) === "1"; } catch { /* 無 localStorage 時仍可讀取工單 */ }
      // Public hosting reads the shared database; new visitors must not re-import legacy seeds.
      const hosted = window.location.protocol !== "file:" && !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
      if (!migrated && !hosted && !['http://127.0.0.1:3001','http://127.0.0.1:3002'].includes(window.location.origin)) {
        response = await fetch(`${TASK_API}/initialize`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(20000),
          body: JSON.stringify({ tasks: db.workOrders.map(sharedTask) }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        try { localStorage.setItem(TASK_MIGRATION_KEY, "1"); } catch { /* 無 localStorage 時仍可讀取工單 */ }
        response = await fetch(TASK_API, { cache: "no-store", signal: AbortSignal.timeout(20000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        payload = await response.json();
      }

      if (!Array.isArray(payload.tasks)) throw new Error("任務 API 回應格式不正確");
      remoteTasks = new Map(payload.tasks.map((task) => [String(task.id), JSON.stringify(task)]));
      remoteTasks.version = response.headers?.get?.("etag")?.match(/^(?:W\/)?"tasks-([\w-]{43})"$/)?.[1];
      db.workOrders = payload.tasks;
      normalizeWorkspaceData(db);
      persistLocal();
      taskLastSyncedAt = Date.now();
    } catch (error) {
      kanbanSyncError = "載入失敗，目前顯示本機資料。";
      console.warn("[tasks] 無法同步後端任務，暫時保留本機資料", error?.message);
    }
  }

  function persistLocal() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(db)); } catch (e) { /* 儲存失敗不影響操作 */ }
  }

  function taskRefreshBlocked() {
    return document.visibilityState === "hidden" || !$("#main") || ["rules","operations","buildingMaster","routineOverview","permissions"].includes(state.view)
      || Boolean(document.querySelector(".modal-backdrop, .sheet-backdrop"))
      || Boolean(document.activeElement?.matches("input, textarea, select, [contenteditable='true']"));
  }

  async function refreshSharedTasksInBackground() {
    if (backgroundTaskRefresh || kanbanRefreshing || taskRefreshBlocked()) return;
    backgroundTaskRefresh = true;
    const pendingWrites = taskSyncQueue;
    const view = state.view, sequence = kanbanSyncSequence;
    try {
      await pendingWrites;
      if (pendingWrites !== taskSyncQueue || taskRefreshBlocked()) return;
      // Only a complete server snapshot has a version. Local edits invalidate it.
      const known = remoteTasks.version;
      const response = await fetch(known ? `${TASK_API}?known=${known}` : TASK_API, { cache: "no-store", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = known && response.status === 204 ? null : await response.json();
      if (pendingWrites !== taskSyncQueue || view !== state.view || sequence !== kanbanSyncSequence
        || kanbanRefreshing || taskRefreshBlocked() || known !== remoteTasks.version) return;
      if (known && response.status === 204) { taskLastSyncedAt = Date.now(); return; }
      if (!Array.isArray(payload.tasks)) throw new Error("工單資料格式不正確");
      const latest = new Map(payload.tasks.map(task => [String(task.id), JSON.stringify(task)]));
      latest.version = response.headers?.get?.("etag")?.match(/^(?:W\/)?"tasks-([\w-]{43})"$/)?.[1];
      const changed = latest.size !== remoteTasks.size || [...latest].some(([id,task]) => remoteTasks.get(id) !== task);
      taskLastSyncedAt = Date.now();
      if (!changed) { remoteTasks.version = latest.version; return; }
      remoteTasks = latest;
      // Replace the snapshot by ID; never append a second copy after a transfer.
      db.workOrders = latest.size === payload.tasks.length ? payload.tasks
        : [...new Map(payload.tasks.map(task => [String(task.id), task])).values()];
      normalizeWorkspaceData(db);
      persistLocal();
      render();
    } catch (error) {
      console.warn("[tasks] 背景同步失敗，保留目前工單", error?.message);
    } finally { backgroundTaskRefresh = false; }
  }

  function taskBases(tasks,deletedIds) {
    const bases=Object.create(null);
    for(const t of tasks)if(remoteTasks.has(String(t.id)))bases[t.id]=Number(t.lastModifiedAt||0);
    for(const id of deletedIds)if(remoteTasks.has(id))bases[id]=Number(JSON.parse(remoteTasks.get(id)).lastModifiedAt||0);
    return bases;
  }

  function queueTaskSync() {
    const expectedExistingIds = [...remoteTasks.keys()];
    const snapshot = db.workOrders.map(sharedTask);
    taskSyncQueue = taskSyncQueue.then(async () => {
      const next = new Map();
      const changed = snapshot.filter(task => {
        const id = String(task.id), json = JSON.stringify(task);
        next.set(id, json);
        return remoteTasks.get(id) !== json;
      });
      const deletedIds = Array.from(remoteTasks.keys()).filter((id) => !next.has(id));
      if (!changed.length && !deletedIds.length) return;
      const response = await fetch(`${TASK_API}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tasks: changed, deletedIds, expectedExistingIds, baseVersions:taskBases(changed,deletedIds) }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      if (result.conflicts?.length) {
        toast(`${result.conflicts.length} 筆工單保留先送達後台的修改`);
        // Read canonical state after pending writes finish.
        setTimeout(() => void refreshSharedTasksInBackground(), 0);
      } else {
        for(const [id,version] of Object.entries(result.versions||{})) {
          const task=getWO(id);
          if(task)task.lastModifiedAt=version;
          next.set(id,JSON.stringify({...JSON.parse(next.get(id)),lastModifiedAt:version}));
        }
        remoteTasks = next;
        persistLocal();
      }
    }).catch((error) => console.warn("[tasks] 工單同步失敗，下次操作時會重試", error?.message));
  }

  /**
   * 既有瀏覽器資料（localStorage）若還是舊版匯入資料，換成最新版一次。
   * 只替換匯入來源的工單（id 以 imp- 開頭），使用者自行建立的工單不受影響。
   */
  function mergeImportedOrders(data) {
    const version = IMPORTED_VERSION || (IMPORTED_ORDERS.length + ":" + (IMPORTED_ORDERS[0] && IMPORTED_ORDERS[0].no));
    // Do not revive 115-year seed orders from stale browser localStorage.
    data.workOrders = (data.workOrders || []).filter((w) => !String(w.id || "").startsWith("imp-"));
    data.importedVersion = version;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (e) { /* 忽略 */ }
  }
  function save() {
    persistLocal();
    queueTaskSync();
  }
  function resetData() {
    if (initialTasksLoading) return toast("工單正在同步，請稍後再試", "warn");
    db = freshData();
    save();
  }

  /* ---------- 查詢輔助 ---------- */
  const rosterUser = (id) => roster.users.find((u) => String(u.id) === String(id) || u.username === id);
  const getTech = (id) => {
    const user = rosterUser(id);
    if (user) return { id: user.id, name: user.username };
    return db.technicians.find((t) => t.id === id || t.name === id)
    || (roster.users.find((user) => user.username === id) && { id, name: id })
    || (() => {
      const name = db.workOrders.find((task) => String(task.technicianId) === String(id))?.technicianName;
      return name ? { id, name } : undefined;
    })();
  };
  function assignedToUser(order, user) {
    const id = order.technicianId;
    return String(id) === String(user.id) || id === user.username ||
      db.technicians.some((t) => t.id === id && t.name === user.username);
  }
  const getProperty = (id) => db.properties.find((p) => p.id === id);
  const siteOrders = () => db.workOrders.filter(w => !state.selectedPropertyId || w.propertyId===state.selectedPropertyId);
  const getWO = (id) => db.workOrders.find((w) => w.id === id);
  const catLabel = (c) => (CATEGORIES[c] ? CATEGORIES[c].label : c);
  const statusLabel = (s) => (STATUS[s] ? STATUS[s].label : s);

  function activeCount(techId) {
    return db.workOrders.filter(
      (w) => w.technicianId === techId && w.status !== "done"
    ).length;
  }

  function slaState(wo) {
    const dueAt = taskDeadlineAt(wo);
    const current = Date.now();
    if (!dueAt || wo.status === "done") return "ok";
    if (current > dueAt) return "late";
    if (dueAt - current < D) return "warn";
    return "ok";
  }

  /* ---------- 自動派工引擎 ---------- */
  function scoreTechnicians(wo) {
    return db.technicians
      .map((t) => {
        let score = 0;
        const hasSkill = t.skills.includes(wo.category);
        if (!hasSkill) score -= 1000;
        if (t.status === "off") score -= 1000;
        else if (t.status === "available") score += 60;
        else if (t.status === "onduty") score += 30;
        if (hasSkill) score += 120;
        score -= activeCount(t.id) * 18;
        score += (t.rating || 0) * 12;
        return { tech: t, score: Math.round(score) };
      })
      .filter((r) => r.tech.skills.includes(wo.category) && r.tech.status !== "off")
      .sort((a, b) => b.score - a.score);
  }

  function autoAssign(wo) {
    const rule = db.rules.find((r) => r.category === wo.category);
    if (!rule || !rule.autoDispatch) return null;
    const ranked = scoreTechnicians(wo);
    if (ranked.length === 0) return null;
    const best = ranked[0].tech;
    wo.technicianId = best.id;
    wo.status = "progress";
    wo.timeline = wo.timeline || [];
    wo.timeline.push({ time: Date.now(), text: `自動派工：${best.name}` });
    return best;
  }

  /* ---------- 工單操作 ---------- */
  function addTimeline(wo, text) {
    wo.timeline = wo.timeline || [];
    wo.timeline.push({ time: Date.now(), text });
  }

  function createWorkOrder(data) {
    const category = data.category || "other";
    const rule = db.rules.find((r) => r.category === category);
    const seq = db.workOrders.length + 1;
    const wo = {
      id: uid("wo"),
      no: "WO-" + new Date().getFullYear() + "-" + String(1000 + seq).slice(1),
      title: data.title,
      category: category,
      priority: data.caseType === "emergency" ? "urgent" : rule ? rule.priority : (data.priority || "medium"),
      caseType: data.caseType || "repair",
      manualEntry: true,
      status: "pending",
      propertyId: data.propertyId,
      unit: data.unit || "",
      technicianId: null,
      reportedBy: data.reportedBy || "物業櫃台",
      createdAt: Date.now(),
      dueAt: taskDeadlineAt({ startAt: data.startAt, createdAt: Date.now() }),
      description: data.description || "",
      date: data.date,
      item: data.item,
      notes: data.notes || "",
      photo: data.photo || "",
      building: getProperty(data.propertyId)?.name || "",
      startAt: data.startAt,
      timeline: [{ time: Date.now(), text: data.caseType === "emergency" ? "受理緊急通報，建立工單" : "受理報修，建立工單" }],
    };
    db.workOrders.unshift(wo);

    let autoTech = null;
    if (data.autoDispatch !== false) {
      autoTech = autoAssign(wo);
    }
    if (!autoTech && data.assignTechId) {
      const assignee = rosterUser(data.assignTechId);
      wo.technicianId = assignee?.id ?? data.assignTechId;
      wo.technicianName = assignee?.username || getTech(data.assignTechId)?.name;
      wo.assignedTo = wo.technicianName;
      wo.assignedToId = assignee?.account;
      wo.status = "progress";
      addTimeline(wo, `手動派工：${getTech(data.assignTechId).name}`);
    }
    save();
    return wo;
  }

  function changeStatus(woId, newStatus) {
    const time = Date.now();
    const operation = taskSyncQueue.then(async () => {
      const wo = getWO(woId);
      if (!wo || !STATUS[newStatus]) throw new Error("找不到工單或狀態不正確");
      const mobileStatus = newStatus === "done" ? "done"
        : isActiveStatus(newStatus) ? "waiting_upload"
        : wo.technicianId ? "todo" : "unassigned";
      const payload = { ...wo, status: newStatus, mobileStatus,
        completedAt: newStatus === "done" ? time : null,
        timeline: [...(wo.timeline || []), { time, text: `${viewer.username}：狀態更新為「${STATUS[newStatus].label}」` }],
      };
      const response = await fetch(`${API_BASE}/api/web/tasks/${encodeURIComponent(woId)}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...sharedTask(payload), baseVersion:wo.lastModifiedAt||0 }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "工單狀態同步失敗，請稍後重試");
      if (!result.task) throw new Error("後端沒有回傳更新後的工單");
      const saved = normalizeWorkOrder(result.task);
      db.workOrders = db.workOrders.map(order => order.id === woId ? saved : order);
      remoteTasks.version = undefined;
      remoteTasks.set(String(woId), JSON.stringify(result.task));
      persistLocal();
      return saved;
    });
    taskSyncQueue = operation.catch(() => {});
    return operation;
  }

  async function assignTech(woId, techId) {
    const baseVersion = getWO(woId)?.lastModifiedAt||0;
    const person = rosterUser(techId);
    if (!person) throw new Error('找不到指定處理人，請重新整理名冊');
    await taskSyncQueue;
    const response = await fetch(`${API_BASE}/api/web/tasks/${encodeURIComponent(woId)}/transfer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: person.account, baseVersion }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || '任務轉移失敗');
    const task = normalizeWorkOrder(result.task);
    db.workOrders = db.workOrders.map((item) => item.id === woId ? task : item);
    remoteTasks.version = undefined;
    remoteTasks.set(String(woId), JSON.stringify(result.task));
    persistLocal();
    return task;
  }

  /* ---------- DOM / 工具 ---------- */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function isMobile() {
    return window.matchMedia("(max-width: 760px)").matches;
  }

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") || "light";
  }
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem("dispatch-theme", theme); } catch (e) { /* 忽略 */ }
  }
  function toggleTheme() {
    applyTheme(currentTheme() === "dark" ? "light" : "dark");
  }
  function initTheme() {
    let t = "light";
    try { t = localStorage.getItem("dispatch-theme") || "light"; } catch (e) { /* 忽略 */ }
    document.documentElement.setAttribute("data-theme", t);
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function toast(msg, type) {
    const region = $("#toast-region");
    const el = document.createElement("div");
    el.className = "toast " + (type || "");
    const ico = type === "success" ? "✅" : type === "warn" ? "⚠️" : type === "error" ? "❌" : "ℹ️";
    el.innerHTML = `<span>${ico}</span><span>${escapeHtml(msg)}</span>`;
    region.appendChild(el);
    setTimeout(() => {
      el.style.transition = "opacity 0.3s";
      el.style.opacity = "0";
      setTimeout(() => el.remove(), 300);
    }, 2800);
  }

  const statusBadge = (s) => `<span class="badge badge-status-${s}">${statusLabel(s)}</span>`;

  function slaBadge(wo) {
    if (!wo.dueAt) return `<span class="sla-ok">無期限</span>`;
    const st = slaState(wo);
    const cls = st === "late" ? "sla-late" : st === "warn" ? "sla-warn" : "sla-ok";
    const hint = st === "late" ? "已逾期" : st === "warn" ? "最後處理日" : "";
    return `<span class="${cls}"${hint ? ` title="${hint}"` : ""}>${fmtMD(wo.dueAt)}${st === "warn" ? "（最後處理日）" : ""}</span>`;
  }

  /* ---------- 導覽 ---------- */
  const NAV = [
    { id: "emergencies", label: "緊急異常", ico: "🚨" },
    { id: "dashboard", label: "總覽", ico: "📊" },
    { id: "workorders", label: "工單管理", ico: "📋" },
    { id: "kanban", label: "派工看板", ico: "🗂️" },
    { id: "schedule", label: "行事曆", ico: "📅" },
    { id: "technicians", label: "人員名冊", ico: "👷" },
    { id: "operations", label: "營運管理", ico: "📊" },
    { id: "buildingMaster", label: "大樓主檔", ico: "🏢" },
    { id: "routineOverview", label: "例行任務總覽", ico: "🛠️" },
    { id: "reports", label: "報表", ico: "📈" },
    { id: "rules", label: "自動化規則", ico: "⚙️" },
    ...(viewer.permissions.settings?[{ id: "permissions", label: "權限設定", ico: "🔐" }]:[]),
  ];
  const VIEW_TITLES = {
    emergencies: "緊急異常任務",
    dashboard: "營運總覽", workorders: "工單管理", kanban: "派工看板",
    schedule: "維修行事曆", technicians: "人員名冊",
    reports: "報表分析", rules: "自動化規則",
    permissions:"權限設定", operations: "營運管理", buildingMaster: "大樓主檔", routineOverview: "例行任務總覽",
  };

  function navigate(view, selectedWO = null) {
    if (!NAV.some((item) => item.id === view)) return;
    state.view = view;
    state.selectedWO = selectedWO;
    try { sessionStorage.setItem(ACTIVE_VIEW_KEY, view); } catch { /* 儲存被停用時仍可切換頁籤 */ }
    render();
    if (view === "kanban") void refreshKanbanTasks();
  }

  function restoreActiveView() {
    try {
      const view = sessionStorage.getItem(ACTIVE_VIEW_KEY);
      if (NAV.some((item) => item.id === view)) state.view = view;
    } catch { /* 無法讀取時使用預設頁籤 */ }
  }

  function render() {
    // 離開畫面就停止名冊的自動同步，避免背景持續發出請求
    stopRosterTimer();
    renderShell();
    const view = state.view;
    const renderers = {
      emergencies: () => window.EmergencyPanel.mount($("#main"),{apiBase:API_BASE,renderBeaconReports}),
      dashboard: renderDashboard,
      workorders: renderWorkOrders,
      kanban: renderKanban,
      schedule: renderSchedule,
      technicians: renderTechnicians,
      reports: renderReports,
      permissions: () => viewer.permissions.settings&&window.DispatchAccess.matrix($("#main")),
      operations: () => window.Operations.mount($("#main"),API_BASE),
      buildingMaster: () => window.MaintenanceMaster.mount($("#main"), API_BASE, "catalog"),
      routineOverview: () => window.MaintenanceMaster.mount($("#main"), API_BASE, "routines", (facility, forms) => {
        const byName=new Map(forms.map(({name,version,questions})=>[name,{version,questions}]));
        const byId=new Map(forms.map(({id,version,questions})=>[id,{version,questions}]));
        for(const task of db.workOrders){
          if(task.propertyId!==facility||task.status==='done')continue;
          const form=task.routineTemplateId?byId.get(task.routineTemplateId):byName.get(task.title);
          if(form)task.routineForm=form;
        }
        remoteTasks.version=undefined;
      }),
      rules: renderRules,
    };
    (renderers[view] || renderDashboard)();
  }

  function renderShell() {
    const app = $("#app");
    const pendingCount = siteOrders().filter((w) => w.status === "pending").length;
    const lateCount = siteOrders().filter((w) => slaState(w) === "late").length;
    const buildingOptions = '<option value="">全部案場</option>'+seedProperties.map((property) =>
      `<option value="${escapeHtml(property.id)}"${state.selectedPropertyId === property.id ? " selected" : ""}>${escapeHtml(property.name)}</option>`
    ).join("");

    const navHtml = NAV.map((n) => {
      let badge = "";
      if (n.id === "workorders" && pendingCount) badge = `<span class="nav-badge">${pendingCount}</span>`;
      if (n.id === "dashboard" && lateCount) badge = `<span class="nav-badge">${lateCount}</span>`;
      return `<li class="nav-item ${state.view === n.id ? "active" : ""}" data-view="${n.id}"><span class="ico">${n.ico}</span>${n.label}${badge}</li>`;
    }).join("");

    app.innerHTML = `
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-mark">維</div>
          <div>
            <div class="brand-name">維管中樞</div>
            <div class="brand-sub">物業自動派工平台</div>
          </div>
        </div>
        <div class="nav-section">營運管理</div>
        <ul class="nav-list">${navHtml}</ul>
      </aside>
      <header class="header">
        <div>
          <div class="header-title">${VIEW_TITLES[state.view] || ""}</div>
          <div class="header-crumb">物業維修自動派工系統</div>
        </div>
        <div class="header-building">
          <label class="sr-only" for="building-select">選擇大樓</label>
          <select id="building-select" aria-label="選擇大樓">${buildingOptions}</select>
        </div>
        <div class="header-actions">
          <div class="user-chip">
            <div class="user-avatar" title="${escapeHtml(viewer.username)}">${escapeHtml(viewer.username.slice(0,1))}</div>
            <div class="user-meta">
              <div class="name">${escapeHtml(viewer.username)}</div>
              <div class="role">${escapeHtml(viewer.group)}</div>
            </div>
          </div>
          <button type="button" id="site-logout" class="btn btn-sm">登出</button>
        </div>
      </header>
      <main class="main" id="main"></main>
      <nav class="mobile-nav">
        <button class="mn-item ${state.view === "dashboard" ? "active" : ""}" data-view="dashboard"><span class="mn-ico">📊</span>總覽</button>
        <button class="mn-item ${state.view === "workorders" ? "active" : ""}" data-view="workorders"><span class="mn-ico">📋</span>工單</button>
        <button class="mn-item ${state.view === "kanban" ? "active" : ""}" data-view="kanban"><span class="mn-ico">🗂️</span>看板</button>
        <button class="mn-item ${state.view === "schedule" ? "active" : ""}" data-view="schedule"><span class="mn-ico">📅</span>行事曆</button>
        <button class="mn-item" id="mn-more"><span class="mn-ico">☰</span>更多</button>
      </nav>
      <button class="fab" id="fab-new" aria-label="新增叫修案件"><span>＋</span><span class="fab-label">叫修</span></button>
    `;

    $("#site-logout").onclick=window.DispatchAccess.logout;
    $$(".nav-item", app).forEach((item) => {
      item.addEventListener("click", () => navigate(item.dataset.view));
    });
    $("#building-select", app).addEventListener("change", (event) => {
      state.selectedPropertyId = event.target.value;
      render();
    });
    $$(".mobile-nav .mn-item", app).forEach((item) => {
      item.addEventListener("click", () => navigate(item.dataset.view));
    });
    $("#mn-more", app).addEventListener("click", () => openMoreSheet());
    $("#fab-new", app).addEventListener("click", () => openNewWorkOrderModal());
  }

  /* ---------- 總覽 ---------- */
  // 統計卡點擊後套用的工單篩選（總工單／處理中預設不含已逾期）
  const DASHBOARD_FILTERS = {
    total: { status: "all", hideLate: true, lateOnly: false },
    pending: { status: "pending", hideLate: false, lateOnly: false },
    progress: { status: "active", hideLate: true, lateOnly: false },
    done: { status: "done", hideLate: false, lateOnly: false },
    late: { status: "all", hideLate: false, lateOnly: true },
  };

  function applyDashboardFilter(metric) {
    const preset = DASHBOARD_FILTERS[metric];
    if (!preset) return;
    Object.assign(state.filter, {
      q: "",
      category: "all",
      month: "all",
      ...preset,
    });
    navigate("workorders");
  }

  function renderDashboard() {
    const main = $("#main");
    const wos = siteOrders();
    const totalAll = wos.length;
    const categoryCounts = new Map(), overdue = [];
    let pending = 0, active = 0, parts = 0, vendor = 0, done = 0, warn = 0;
    for (const w of wos) {
      const sla = slaState(w);
      categoryCounts.set(w.category, (categoryCounts.get(w.category) || 0) + 1);
      if (w.status === "pending") pending++;
      if (w.status === "done") done++;
      // 逾期仍列入待派工與類別統計，從總工單及處理中扣除。
      if (sla === "late") { overdue.push(w); continue; }
      if (sla === "warn") warn++;
      if (isActiveStatus(w.status)) active++;
      if (w.status === "vendor") vendor++;
      if (w.status === "parts") parts++;
    }
    const late = overdue.length, total = totalAll - late;

    const catDist = Object.keys(CATEGORIES).map((c) => ({
      c,
      count: categoryCounts.get(c) || 0,
    })).filter((x) => x.count > 0).sort((a, b) => b.count - a.count);
    const maxCat = Math.max(1, ...catDist.map((x) => x.count));

    const overdueOrders = overdue
      .sort((a, b) => a.dueAt - b.dueAt)
      .slice(0, 6);

    const todayKey = automationDateKey(Date.now());
    const todayOrders = wos.filter((order) => {
      const dispatchedAt = workOrderStartAt(order);
      return dispatchedAt && Number.isFinite(new Date(dispatchedAt).getTime())
        && automationDateKey(dispatchedAt) === todayKey;
    });
    const techLoad = roster.users
      .map((user) => ({
        name: user.username,
        account: user.account == null ? Infinity : Number(user.account),
        supervisor: user.supervisor === true,
        title: user.group || "長官",
        n: todayOrders.filter((w) => assignedToUser(w, user)).length,
      }))
      .filter((user) => user.n > 0)
      .sort((a, b) => Number(b.supervisor) - Number(a.supervisor)
        || a.account - b.account
        || a.name.localeCompare(b.name, "zh-Hant", { numeric: true }));

    main.innerHTML = `
      <div class="view active">
        <div class="view-head">
          <div>
            <h2>營運總覽</h2>
            <div class="sub">即時掌握派工狀態與服務水準（SLA）</div>
          </div>
          <button class="btn btn-primary" id="dash-new">＋ 新增叫修案件</button>
          <button class="btn btn-danger dashboard-emergency-btn" id="dash-emergency">＋ 新增緊急通報案件</button>
        </div>

        <div class="stat-grid">
          <button class="stat-card tone-blue" type="button" data-metric="total" title="查看未逾期的工單">
            <span class="stat-ico">📋</span>
            <span class="stat-label">總工單</span>
            <span class="stat-value">${total}</span>
            <span class="stat-delta">全部維修請求（不含逾期）</span>
          </button>
          <button class="stat-card tone-amber" type="button" data-metric="pending" title="查看待派工工單">
            <span class="stat-ico">⏳</span>
            <span class="stat-label">待派工</span>
            <span class="stat-value">${pending}</span>
            <span class="stat-delta">尚未指派技師</span>
          </button>
          <button class="stat-card tone-purple" type="button" data-metric="progress" title="查看處理中、轉派廠商處理中與待上傳工單">
            <span class="stat-ico">🔧</span>
            <span class="stat-label">處理中</span>
            <span class="stat-value">${active}</span>
            <span class="stat-delta">含廠商處理 ${vendor} 件、待上傳 ${parts} 件（不含逾期）</span>
          </button>
          <button class="stat-card tone-green" type="button" data-metric="done" title="查看已完成工單">
            <span class="stat-ico">✅</span>
            <span class="stat-label">已完成</span>
            <span class="stat-value">${done}</span>
            <span class="stat-delta">完成率 ${totalAll ? Math.round(done / totalAll * 100) : 0}%</span>
          </button>
          <button class="stat-card tone-red" type="button" data-metric="late" title="查看已逾期工單">
            <span class="stat-ico">🚨</span>
            <span class="stat-label">已逾期</span>
            <span class="stat-value">${late}</span>
            <span class="stat-delta">另有 ${warn} 件今天為最後處理日</span>
          </button>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-head"><h3>🚨 逾期工單列表</h3><span class="spacer"></span><button class="btn btn-ghost btn-sm" id="dash-to-wo">查看全部逾期工單</button></div>
            <div class="card-body">
              ${overdueOrders.length ? `<table class="data"><thead><tr><th>工單</th><th>標題</th><th>類別</th><th>狀態</th><th>期限</th></tr></thead><tbody>
                ${overdueOrders.map((w) => `<tr data-wo="${w.id}">
                  <td class="mono">${escapeHtml(w.no)}</td>
                  <td class="cell-title">${escapeHtml(w.title)}</td>
                  <td>${catLabel(w.category)}</td>
                  <td>${statusBadge(w.status)}</td>
                  <td>${slaBadge(w)}</td>
                </tr>`).join("")}
              </tbody></table>` : `<div class="detail-empty"><div class="big">🎉</div>目前沒有逾期工單</div>`}
            </div>
          </div>

          <div>
            <div class="card" style="margin-bottom:18px">
              <div class="card-head"><h3>工單類別分佈</h3></div>
              <div class="card-body">
                ${catDist.map((x) => `<div class="chart-row">
                  <div class="chart-label">${CATEGORIES[x.c].ico} ${CATEGORIES[x.c].label}</div>
                  <div class="chart-bar"><span style="width:${Math.round(x.count / maxCat * 100)}%"></span></div>
                  <div class="chart-val">${x.count}</div>
                </div>`).join("")}
              </div>
            </div>
            <div class="card">
              <div class="card-head"><h3>今日工單量</h3></div>
              <div class="card-body tech-load-chart">
                ${techLoad.map((x) => `<div class="chart-row">
                  <div class="chart-label">${escapeHtml(x.name)}${x.supervisor ? `<span class="chart-role">${escapeHtml(x.title)}</span>` : ""}</div>
                  <div class="chart-bar"><span style="width:${Math.min(100, x.n * 20)}%"></span></div>
                  <div class="chart-val">${x.n} 張</div>
                </div>`).join("") || '<div class="detail-empty">今天尚無已指派的工單</div>'}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    $("#dash-new", main).addEventListener("click", () => openNewWorkOrderModal());
    $("#dash-emergency", main).addEventListener("click", () => openNewWorkOrderModal({ caseType: "emergency" }));
    $("#dash-to-wo", main).addEventListener("click", () => applyDashboardFilter("late"));
    $$(".stat-card[data-metric]", main).forEach((card) => {
      card.addEventListener("click", () => applyDashboardFilter(card.dataset.metric));
    });
    $$("tr[data-wo]", main).forEach((tr) => {
      tr.addEventListener("click", () => openCalendarWorkOrder(tr.dataset.wo));
    });
  }

  /* ---------- 工單管理 ---------- */
  function filteredWOs() {
    const f = state.filter;
    let list = siteOrders();
    if (f.q) {
      const q = f.q.toLowerCase();
      list = list.filter((w) =>
        (w.title + "").toLowerCase().includes(q) ||
        (w.no + "").toLowerCase().includes(q) ||
        (getProperty(w.propertyId) ? getProperty(w.propertyId).name : "").toLowerCase().includes(q)
      );
    }
    if (f.category !== "all") list = list.filter((w) => w.category === f.category);
    if (f.month && f.month !== "all") {
      list = list.filter((w) => monthKeyOf(workOrderStartAt(w)) === f.month);
    }
    if (f.status === "active") {
      list = list.filter((w) => isActiveStatus(w.status));
    } else if (f.status !== "all") {
      list = list.filter((w) => w.status === f.status);
    }
    if (f.lateOnly) list = list.filter((w) => slaState(w) === "late");
    if (f.hideLate) list = list.filter((w) => slaState(w) !== "late");
    const key = state.sort.key;
    const dir = state.sort.dir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      let va = a[key], vb = b[key];
      if (key === "dispatchAt") {
        va = workOrderStartAt(a) || null;
        vb = workOrderStartAt(b) || null;
      }
      if (key === "createdAt" || key === "dueAt" || key === "dispatchAt") {
        // 無期限（null）一律排在最後
        if (va == null) return vb == null ? 0 : 1;
        if (vb == null) return -1;
        return (va - vb) * dir;
      }
      return String(va).localeCompare(String(vb)) * dir;
    });
    return list;
  }


  function showWebRepairs(main){
    const panel=document.createElement('section');
    panel.className='panel';
    panel.innerHTML='<div class="panel-head"><h3>Web 叫修進度</h3><button type="button" class="btn">更新進度</button></div><div class="panel-body"></div>';
    const rows=panel.lastElementChild,refresh=panel.querySelector('button');
    const head=main.querySelector('.view-head');
    if(head)head.after(panel);else main.append(panel);
    refresh.onclick=async()=>{
      refresh.disabled=true;
      try{
        const response=await fetch(API_BASE+'/api/web/repairs',{cache:'no-store'});
        if(!response.ok)throw Error();
        const {tasks}=await response.json();
        const labels={todo:'待接取',waiting_upload:'處理中',parts:'待料',done:'已完成',uploaded:'已上傳'};
        const list=tasks.filter(t=>(!state.selectedPropertyId||state.selectedPropertyId==='all'||t.facilityId===state.selectedPropertyId)
          &&(state.filter.month==='all'||t.date.replaceAll('/','-').startsWith(state.filter.month)));
        rows.replaceChildren();
        for(const t of list){
          const line=document.createElement('p');
          line.textContent=[t.date,t.building,t.title,t.assignedTo,labels[t.status]||t.status].join(' · ');
          line.title=t.id;
          rows.append(line);
        }
        if(!list.length)rows.textContent='所選月份與建物沒有 Web 叫修案件。';
      }catch{rows.textContent='無法讀取叫修進度，請稍後再試。';}
      finally{refresh.disabled=false;}
    };
    void refresh.onclick();
  }
  function renderWorkOrders() {
    if (isMobile()) return renderWorkOrdersMobile();
    const main = $("#main");
    const list = filteredWOs();
    const catOptions = Object.keys(CATEGORIES).map((c) => `<option value="${c}" ${state.filter.category === c ? "selected" : ""}>${CATEGORIES[c].label}</option>`).join("");
    const statusOptions = `<option value="active" ${state.filter.status === "active" ? "selected" : ""}>處理中（含廠商、待上傳）</option>` +
      Object.keys(STATUS).map((s) => `<option value="${s}" ${state.filter.status === s ? "selected" : ""}>${STATUS[s].label}</option>`).join("");
    const monthKeys = new Set(db.workOrders.map((w) => monthKeyOf(workOrderStartAt(w))).filter(Boolean));
    monthKeys.add(monthKeyOf(now));
    const monthOptions = Array.from(monthKeys).sort().reverse()
      .map((k) => `<option value="${k}" ${state.filter.month === k ? "selected" : ""}>${monthLabelOf(k)}</option>`).join("");
    const lateChips = [
      state.filter.lateOnly ? `<span class="filter-chip">僅顯示已逾期 <button type="button" id="wo-clear-late" aria-label="清除僅顯示已逾期">✕</button></span>` : "",
      state.filter.hideLate ? `<span class="filter-chip">不含已逾期 <button type="button" id="wo-clear-hidelate" aria-label="清除不含已逾期">✕</button></span>` : "",
    ].join("");

    const sel = state.selectedWO ? getWO(state.selectedWO) : (list[0] || null);
    state.selectedWO = sel?.id ?? null;

    main.innerHTML = `
      <div class="view active">
        <div class="view-head">
          <div><h2>工單管理</h2><div class="sub">搜尋、篩選與維護報修工單</div></div>
        </div>
        <div class="toolbar">
          <div class="search-box"><input type="text" id="wo-q" placeholder="搜尋工單編號、標題或物業…" value="${escapeHtml(state.filter.q)}"></div>
          <select id="wo-cat"><option value="all">全部類別</option>${catOptions}</select>
          <select id="wo-status"><option value="all">全部狀態</option>${statusOptions}</select>
          <select id="wo-month"><option value="all" ${state.filter.month === "all" ? "selected" : ""}>全部月份</option>${monthOptions}</select>
          <button class="btn btn-primary" id="wo-new">＋ 新增叫修案件</button>
          ${lateChips}
        </div>
        <div class="grid-2">
          <div class="card">
            <div class="table-wrap">
              <table class="data">
                <thead><tr>
                  <th data-sort="no">工單編號</th>
                  <th data-sort="title">標題 / 物業</th>
                  <th data-sort="category">類別</th>
                  <th data-sort="status">狀態</th>
                  <th data-sort="hours">工時</th>
                  <th data-sort="dispatchAt">派發日期</th>
                  <th data-sort="dueAt">期限</th>
                </tr></thead>
                <tbody>
                  ${list.map((w) => {
                    const prop = getProperty(w.propertyId);
                    return `<tr data-wo="${w.id}" class="${sel && sel.id === w.id ? "selected" : ""}">
                      <td class="mono">${escapeHtml(w.no)}</td>
                      <td><div class="cell-title">${escapeHtml(w.title)}</div><div class="cell-sub">${prop ? escapeHtml(prop.name) : "—"} · ${escapeHtml(w.unit || "—")}</div></td>
                      <td>${catLabel(w.category)}</td>
                      <td>${statusBadge(w.status)}</td>
                      <td>${w.hours != null ? `<span class="mono">${w.hours}h</span>` : "—"}</td>
                      <td>${fmtDate(workOrderStartAt(w))}</td>
                      <td>${slaBadge(w)}</td>
                    </tr>`;
                  }).join("") || `<tr><td colspan="7" class="detail-empty" style="text-align:center; padding:30px">沒有符合條件的工單</td></tr>`}
                </tbody>
              </table>
            </div>
          </div>
          ${renderDetail(sel)}
        </div>
      </div>
    `;

    showWebRepairs(main);
    $("#wo-new", main).addEventListener("click", () => openNewWorkOrderModal());
    const q = $("#wo-q", main);
    q.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      state.filter.q = q.value.trim();
      renderWorkOrders();
    });
    $("#wo-cat", main).addEventListener("change", (e) => { state.filter.category = e.target.value; renderWorkOrders(); });
    $("#wo-status", main).addEventListener("change", (e) => { state.filter.status = e.target.value; renderWorkOrders(); });
    $("#wo-month", main).addEventListener("change", (e) => { state.filter.month = e.target.value; renderWorkOrders(); });
    const clearLate = $("#wo-clear-late", main);
    if (clearLate) clearLate.addEventListener("click", () => { state.filter.lateOnly = false; renderWorkOrders(); });
    const clearHideLate = $("#wo-clear-hidelate", main);
    if (clearHideLate) clearHideLate.addEventListener("click", () => { state.filter.hideLate = false; renderWorkOrders(); });
    $$("th[data-sort]", main).forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.dataset.sort;
        if (state.sort.key === k) state.sort.dir = state.sort.dir === "asc" ? "desc" : "asc";
        else state.sort = { key: k, dir: "asc" };
        renderWorkOrders();
      });
    });
    // Keep the list and scroll position intact when only the selection changes.
    const rows = $(".grid-2 table.data tbody", main);
    const renderedOrders = db.workOrders;
    const renderedDay = automationDateKey(Date.now());
    rows.addEventListener("click", event => {
      const tr = event.target.closest("tr[data-wo]");
      if (!tr || !rows.contains(tr)) return;
      state.selectedWO = tr.dataset.wo;
      const selected = getWO(state.selectedWO);
      const detail = $(".detail-panel", main);
      if (!selected || !detail || renderedOrders !== db.workOrders || isMobile()
        || renderedDay !== automationDateKey(Date.now())) return renderWorkOrders();
      $("tr.selected", rows)?.classList.remove("selected");
      tr.classList.add("selected");
      detail.outerHTML = renderDetail(selected);
      bindDetailActions(main, renderWorkOrders);
    });
    bindDetailActions(main, renderWorkOrders);
  }

  /* ---------- 工單詳細面板 ---------- */
  function renderDetail(wo) {
    if (!wo) {
      return `<div class="card detail-panel"><div class="detail-empty"><div class="big">📄</div>請選擇一筆工單查看詳細資料</div></div>`;
    }
    const prop = getProperty(wo.propertyId);
    const tech = getTech(wo.technicianId);
    const techOptions = roster.users.map((user) =>
      `<option value="${escapeHtml(user.id)}" ${assignedToUser(wo, user) ? "selected" : ""}>${escapeHtml(user.username)}${user.supervisor ? "（長官）" : ""}</option>`
    ).join("");
    const nextActions = (STATUS[wo.status].next || [])
      .map((s) => `<button class="btn btn-ghost btn-sm" data-status="${s}">設為${STATUS[s].label}</button>`).join("");

    const timeline = (wo.timeline || []).slice().reverse().map((t) =>
      `<li><div class="t-time">${fmtDateTime(t.time)}</div><div class="t-text">${escapeHtml(t.text)}</div></li>`
    ).join("");

    return `<div class="card detail-panel">
      <div class="detail-head">
        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap">
          <span class="mono">${escapeHtml(wo.no)}</span>
          ${statusBadge(wo.status)} 
        </div>
        <h3 style="margin-top:8px; font-size:17px">${escapeHtml(wo.title)}</h3>
        <div class="cell-sub">${prop ? escapeHtml(prop.name) : "—"} · ${escapeHtml(wo.unit || "—")}</div>
      </div>
      <div class="detail-body">
        <div class="kv"><span class="k">類別</span><span class="v">${CATEGORIES[wo.category].ico} ${catLabel(wo.category)}</span></div>
        ${wo.item ? `<div class="kv"><span class="k">修繕項目</span><span class="v">${escapeHtml(wo.item)}</span></div>` : ""}
        ${wo.date ? `<div class="kv"><span class="k">新增日期</span><span class="v">${escapeHtml(wo.date)}</span></div>` : ""}
        <div class="kv"><span class="k">報修人</span><span class="v">${escapeHtml(wo.reportedBy || "—")}</span></div>
        <div class="kv"><span class="k">建立時間</span><span class="v">${fmtDateTime(wo.createdAt)}</span></div>
        <div class="kv"><span class="k">期限</span><span class="v">${slaBadge(wo)}</span></div>
        <div class="kv"><span class="k">負責技師</span><span class="v">${tech ? escapeHtml(tech.name) : "尚未指派"}</span></div>
        ${wo.hours != null ? `<div class="kv"><span class="k">本單工時</span><span class="v">${wo.hours} 小時${wo.cost != null ? ` ／ 成本 NT$ ${Number(wo.cost).toLocaleString()}` : ""}</span></div>` : ""}
        ${wo.startAt != null ? `<div class="kv"><span class="k">預定施作</span><span class="v">${fmtDateTime(wo.startAt)}</span></div>` : ""}
        ${wo.weekTotalHours != null ? `<div class="kv"><span class="k">每週分攤</span><span class="v">${escapeHtml(wo.monthLabel || "")}第${escapeHtml(wo.weekLabel || "")}週 · 總工時 ${wo.weekTotalHours}h · ${wo.dutyCount} 名值勤平均 ${wo.shareHours}h／人</span></div>` : ""}
        ${wo.itemNo != null ? `<div class="kv"><span class="k">工項編號</span><span class="v">${wo.itemNo}</span></div>` : ""}
        <div class="kv"><span class="k">問題描述</span><span class="v" style="white-space:pre-line">${escapeHtml(wo.description || "—")}</span></div>
        ${typeof wo.photo === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(wo.photo) ? `<div class="kv"><span class="k">案件照片</span><img src="${escapeHtml(wo.photo)}" alt="案件照片" style="max-width:100%;max-height:300px;object-fit:contain"></div>` : ""}
        ${wo.routineForm?.questions?.length ? `<details class="wo-form-preview"><summary>填寫表單（${wo.routineForm.questions.length} 題）</summary>
          <p>由處理人在 App 逐單填寫並上傳。</p>
          <ol>${wo.routineForm.questions.map(q=>`<li>${escapeHtml(q.label)} · ${escapeHtml([q.method,q.unit,q.options.join('、'),q.target].filter(Boolean).join(' ／ '))}</li>`).join('')}</ol></details>` : ""}
        ${wo.notes ? `<div class="kv"><span class="k">備註</span><span class="v" style="white-space:pre-line">${escapeHtml(wo.notes)}</span></div>` : ""}

        <div style="margin-top:16px">
          <label for="det-tech" style="font-size:12px; font-weight:600; color:var(--text-muted)">變更處理人</label>
          <div style="display:flex; gap:8px; margin-top:5px">
            <select id="det-tech" style="flex:1">${techOptions || `<option value="">無可選處理人</option>`}</select>
            <button class="btn btn-ghost btn-sm" id="det-change">變更</button>
          </div>
        </div>
        <div style="margin-top:16px">
          <label for="det-dispatch-time">分派時間（必填）</label>
          <div style="display:flex;gap:8px;margin-top:5px">
            <input id="det-dispatch-time" type="time" required value="${escapeHtml(wo.dispatchTime||'08:00')}" ${wo.mobileDispatchDate?'disabled':''}>
            ${!wo.mobileDispatchDate?'<button class="btn btn-ghost btn-sm" id="det-save-dispatch">儲存時間</button>':''}
          </div>
          <p style="font-size:12px;color:var(--text-muted)">每天 08:35 派發 08:35～13:00 前的任務；13:00 派發 13:00～18:00 前的任務；18:00 派發當天 18:00～隔天 08:35 前的任務。${wo.mobileDispatchDate?'此任務已派發，不會重新派發。':''}</p>
        </div>
        <div class="detail-actions">${nextActions}</div>

        <div style="margin-top:18px">
          <h4 style="font-size:13px; margin-bottom:10px; color:var(--text-muted)">處理歷程</h4>
          ${wo.lastModifiedBy ? `<div>最後修改：${escapeHtml(wo.lastModifiedBy)}</div>` : ""}
          <ul class="timeline">${timeline || "<li><span class='t-text'>尚無紀錄</span></li>"}</ul>
        </div>
      </div>
    </div>`;
  }

  function bindDetailActions(root, onAfter) {
    const wo = state.selectedWO ? getWO(state.selectedWO) : null;
    if (!wo) return;
    const refresh = onAfter || renderWorkOrders;
    const dispatchButton=$("#det-save-dispatch",root);
    dispatchButton?.addEventListener('click',async()=>{
      const time=$("#det-dispatch-time",root).value;
      if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)){toast('請填寫分派時間','warn');return;}
      dispatchButton.disabled=true;
      try{
        await taskSyncQueue;
        const response=await fetch(`${API_BASE}/api/web/tasks/${encodeURIComponent(wo.id)}`,{method:'PUT',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({...sharedTask(wo),dispatchTime:time,baseVersion:wo.lastModifiedAt||0})});
        const result=await response.json();
        if(!response.ok)throw Error(result.message||'儲存失敗，請重新整理後再試');
        remoteTasks.version = undefined;
        Object.assign(wo,normalizeWorkOrder(result.task));remoteTasks.set(String(wo.id),JSON.stringify(sharedTask(wo)));persistLocal();
        toast('分派時間已儲存','success');refresh();
      }catch(error){toast(error.message,'error');}finally{dispatchButton.disabled=false;}
    });
    const detTech = $("#det-tech", root);
    if (detTech) {
      const assigneeDraft = window.WebActionGuards.trackAssignee(detTech, { key: `workorder:${wo.id}`, title: wo.title });
      $("#det-change", root).addEventListener("click", async () => {
        if (detTech.value) {
          const button = $("#det-change", root);
          button.disabled = true;
          try {
            const saved = await assignTech(wo.id, detTech.value);
            assigneeDraft.saved();
            toast(`已轉移給 ${saved.technicianName}`, "success");
            refresh();
          } catch (error) { toast(error.message || "任務轉移失敗", "error"); }
          finally { button.disabled = false; }
        } else toast("請先選擇處理人", "warn");
      });
    }
    $$("button[data-status]", root).forEach((b) => {
      b.addEventListener("click", async () => {
        const view = state.view;
        const buttons = $$("button[data-status]", root);
        buttons.forEach(button => { button.disabled = true; });
        try {
          if (b.dataset.status === "done" && !await window.WebActionGuards.confirmComplete(wo)) return;
          await changeStatus(wo.id, b.dataset.status);
          toast(`工單已更新為「${statusLabel(b.dataset.status)}」`, "success");
          if (state.view === view) refresh();
          else if (state.view === "schedule") renderSchedule();
        } catch (error) { toast(error.message, "error"); }
        finally { buttons.forEach(button => { button.disabled = false; }); }
      });
    });
  }

  /* ---------- 工單管理（行動版卡片列表） ---------- */
  function renderWorkOrdersMobile() {
    const main = $("#main");
    const list = filteredWOs();
    const catOptions = Object.keys(CATEGORIES).map((c) => `<option value="${c}" ${state.filter.category === c ? "selected" : ""}>${CATEGORIES[c].label}</option>`).join("");
    const statusOptions = `<option value="active" ${state.filter.status === "active" ? "selected" : ""}>處理中（含廠商、待上傳）</option>` +
      Object.keys(STATUS).map((s) => `<option value="${s}" ${state.filter.status === s ? "selected" : ""}>${STATUS[s].label}</option>`).join("");
    const monthKeys = new Set(db.workOrders.map((w) => monthKeyOf(workOrderStartAt(w))).filter(Boolean));
    monthKeys.add(monthKeyOf(now));
    const monthOptions = Array.from(monthKeys).sort().reverse()
      .map((k) => `<option value="${k}" ${state.filter.month === k ? "selected" : ""}>${monthLabelOf(k)}</option>`).join("");
    const lateChips = [
      state.filter.lateOnly ? `<span class="filter-chip">僅顯示已逾期 <button type="button" id="wo-clear-late" aria-label="清除僅顯示已逾期">✕</button></span>` : "",
      state.filter.hideLate ? `<span class="filter-chip">不含已逾期 <button type="button" id="wo-clear-hidelate" aria-label="清除不含已逾期">✕</button></span>` : "",
    ].join("");

    main.innerHTML = `
      <div class="view active">
        <div class="view-head">
          <div><h2>工單管理</h2><div class="sub">點選卡片查看詳情與派工</div></div>
        </div>
        <div class="toolbar">
          <div class="search-box"><input type="text" id="wo-q" placeholder="搜尋工單、標題或物業…" value="${escapeHtml(state.filter.q)}"></div>
          <select id="wo-cat"><option value="all">全部類別</option>${catOptions}</select>
          <select id="wo-status"><option value="all">全部狀態</option>${statusOptions}</select>
          <select id="wo-month"><option value="all" ${state.filter.month === "all" ? "selected" : ""}>全部月份</option>${monthOptions}</select>
          <button class="btn btn-primary" id="wo-new">＋ 新增叫修案件</button>
          ${lateChips}
        </div>
        <div class="wo-card-list">
          ${list.map((w) => {
            const prop = getProperty(w.propertyId);
            const tech = getTech(w.technicianId);
            return `<div class="wo-card" data-wo="${w.id}">
              <div class="wc-top">
                <div class="wc-title">${escapeHtml(w.title)}</div>
                
              </div>
              <div class="wc-badges">${statusBadge(w.status)} <span class="badge badge-soft-gray">${catLabel(w.category)}</span>${w.hours != null ? ` <span class="badge badge-soft-blue">${w.hours}h</span>` : ""}</div>
              <div class="wc-meta">
                <span>🏠 ${prop ? escapeHtml(prop.name) : "—"} · ${escapeHtml(w.unit || "—")}</span>
                <span>${tech ? "👷 " + escapeHtml(tech.name) : "⚠️ 待派工"}</span>
                <span>派發日期 ${fmtDate(workOrderStartAt(w))}</span>
                <span>期限 ${slaBadge(w)}</span>
              </div>
            </div>`;
          }).join("") || `<div class="detail-empty"><div class="big">📭</div>沒有符合條件的工單</div>`}
        </div>
      </div>
    `;

    showWebRepairs(main);
    $("#wo-new", main).addEventListener("click", () => openNewWorkOrderModal());
    const q = $("#wo-q", main);
    q.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      state.filter.q = q.value.trim();
      renderWorkOrders();
    });
    $("#wo-cat", main).addEventListener("change", (e) => { state.filter.category = e.target.value; renderWorkOrders(); });
    $("#wo-status", main).addEventListener("change", (e) => { state.filter.status = e.target.value; renderWorkOrders(); });
    $("#wo-month", main).addEventListener("change", (e) => { state.filter.month = e.target.value; renderWorkOrders(); });
    const clearLate = $("#wo-clear-late", main);
    if (clearLate) clearLate.addEventListener("click", () => { state.filter.lateOnly = false; renderWorkOrders(); });
    const clearHideLate = $("#wo-clear-hidelate", main);
    if (clearHideLate) clearHideLate.addEventListener("click", () => { state.filter.hideLate = false; renderWorkOrders(); });
    $$(".wo-card", main).forEach((c) => {
      c.addEventListener("click", () => openDetailSheet(c.dataset.wo));
    });
  }

  /* ---------- 工單詳情底部選單（行動版） ---------- */
  function openDetailSheet(woId) {
    const wo = getWO(woId);
    if (!wo) return;
    state.selectedWO = woId;
    const overlay = document.createElement("div");
    overlay.className = "sheet-backdrop active";
    overlay.innerHTML = `
      <div class="sheet" style="max-height:92vh">
        <div style="display:flex; align-items:center; padding:10px 4px 6px">
          <button class="icon-btn" id="ds-back" aria-label="返回" style="width:50px;height:50px;font-size:24px">←</button>
          <div style="font-size:20px; font-weight:700; flex:1; text-align:center">工單詳情</div>
          <div style="width:50px"></div>
        </div>
        ${renderDetail(wo)}
      </div>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    $("#ds-back", overlay).addEventListener("click", close);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
    bindDetailActions(overlay, () => { close(); render(); });
  }

  /* ---------- 派工看板 ---------- */
  async function refreshKanbanTasks() {
    if (state.view !== "kanban") return;
    const sequence = ++kanbanSyncSequence;
    const main = $("#main");
    kanbanRefreshing = true;
    kanbanSyncError = "";
    renderKanban();
    const pendingWrites = taskSyncQueue;
    try {
      await pendingWrites;
      const response = await fetch(TASK_API, { cache: "no-store", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (!Array.isArray(payload.tasks)) throw new Error("工單資料格式不正確");
      if (sequence !== kanbanSyncSequence || state.view !== "kanban" || !main.isConnected) return;
      // 讀取期間如有本機狀態變更，不使用較舊的回應覆蓋。
      if (pendingWrites !== taskSyncQueue) return;
      remoteTasks = new Map(payload.tasks.map(task => [String(task.id), JSON.stringify(task)]));
      remoteTasks.version = response.headers?.get?.("etag")?.match(/^(?:W\/)?"tasks-([\w-]{43})"$/)?.[1];
      db.workOrders = payload.tasks;
      normalizeWorkspaceData(db);
      persistLocal();
      taskLastSyncedAt = Date.now();
    } catch (error) {
      if (sequence === kanbanSyncSequence) kanbanSyncError = `更新失敗，保留原有工單：${error.message}`;
    } finally {
      if (sequence === kanbanSyncSequence) {
        kanbanRefreshing = false;
        if (state.view === "kanban" && main.isConnected) renderKanban();
      }
    }
  }

  function kanbanStatus(wo) {
    if (wo.status === "done" || wo.mobileStatus === "done") return "done";
    if (wo.status === "vendor") return "vendor";
    // 轉移只更換處理人；App 接取前仍屬待派工。
    if (wo.mobileStatus === "todo" || wo.mobileStatus === "unassigned") return "pending";
    // App 接取後 web status 為 progress；保留明確設定的待上傳狀態。
    if (wo.mobileStatus === "waiting_upload" || wo.mobileStatus === "uploaded") {
      return wo.status === "parts" ? "parts" : "progress";
    }
    return wo.status;
  }

  function renderKanban() {
    const main = $("#main");
    const previousBoard = $(".kanban", main);
    const scrollTop = previousBoard?.scrollTop || 0, scrollLeft = previousBoard?.scrollLeft || 0;
    const tomorrow = startOfDay(Date.now());
    tomorrow.setDate(tomorrow.getDate() + 1);
    const today = startOfDay(Date.now()).getTime();
    const cols = [
      { key: "late", color: "var(--danger)" },
      { key: "pending", color: "#f59e0b" },
      { key: "progress", color: "#3b82f6" },
      { key: "vendor", color: STATUS.vendor.color },
      { key: "parts", color: "#8b5cf6" },
      { key: "done", color: "#10b981" },
    ];
    const byColumn = new Map(cols.map(c => [c.key, []]));
    for (const wo of siteOrders()) {
      const status = kanbanStatus(wo);
      if (status === "done") {
        if (Number(wo.completedAt) >= today && Number(wo.completedAt) < tomorrow.getTime()) byColumn.get("done").push(wo);
      } else if (workOrderStartAt(wo) < tomorrow.getTime()) {
        if (slaState(wo) === "late") byColumn.get("late").push(wo);
        else if (status !== "late") byColumn.get(status)?.push(wo);
      }
    }
    const colHtml = cols.map((c) => {
      const items = byColumn.get(c.key);
      if (c.key === "late") items.sort((a, b) => a.dueAt - b.dueAt);
      const cards = items.map((w) => {
        const tech = getTech(w.technicianId);
        const prop = getProperty(w.propertyId);
        return `<div class="kanban-card${c.key === "late" ? " is-overdue" : ""}" draggable="true" data-wo="${w.id}" role="button" tabindex="0">
          <div class="k-title">${escapeHtml(w.title)}</div>
          <div class="k-meta"> <span class="badge badge-soft-gray">${catLabel(w.category)}</span></div>
          <div class="k-foot">
            <span>${prop ? escapeHtml(prop.name) : "—"}</span>
            <span style="margin-left:auto">${tech ? "👷 " + escapeHtml(tech.name) : "⚠️ 待派"}</span>
          </div>
        </div>`;
      }).join("");
      return `<div class="kanban-col" data-status="${c.key}">
        <div class="kanban-col-head"><span class="kanban-dot" style="background:${c.color}"></span>${c.key === "late" ? "已逾期" : c.key === "done" ? "今日已完成" : STATUS[c.key].label}<span class="count">${items.length}</span></div>
        <div class="kanban-body">${cards || `<div class="detail-empty" style="padding:20px">尚無工單</div>`}</div>
      </div>`;
    }).join("");

    main.innerHTML = `
      <div class="view active kanban-view">
        <div class="view-head">
          <div><h2>派工看板</h2><div class="sub">顯示今天及以前的未完成工單與今日完成工單；逾期依期限由早到晚排列。點選卡片查看工單詳情，拖曳至狀態欄可變更狀態。</div></div>
        </div>
        <div class="kanban">${colHtml}</div>
        <div class="kanban-sync-bar">
          <span class="cell-sub" role="status" aria-live="polite">${escapeHtml(kanbanSyncError || (kanbanRefreshing ? "正在取得最新工單…" : taskLastSyncedAt ? `最後更新：${fmtDateTime(taskLastSyncedAt)}` : "尚未成功讀取 API 工單"))}</span>
          <button class="btn btn-ghost btn-sm" id="kanban-refresh" type="button" ${kanbanRefreshing ? "disabled" : ""}>${kanbanRefreshing ? "更新中…" : "更新工單"}</button>
        </div>
      </div>
    `;

    const board = $(".kanban", main);
    board.scrollTop = scrollTop;
    board.scrollLeft = scrollLeft;
    $("#kanban-refresh", main).addEventListener("click", () => void refreshKanbanTasks());

    let dragId = null;
    $$(".kanban-card", main).forEach((card) => {
      card.addEventListener("click", () => openCalendarWorkOrder(card.dataset.wo));
      card.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openCalendarWorkOrder(card.dataset.wo);
        }
      });
      card.addEventListener("dragstart", (e) => {
        dragId = card.dataset.wo;
        card.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
      });
      card.addEventListener("dragend", () => {
        card.classList.remove("dragging");
        $$(".kanban-col", main).forEach((c) => c.classList.remove("drop-target"));
      });
    });
    $$(".kanban-col", main).forEach((col) => {
      // 逾期由期限自動判斷，不是可拖曳變更的工單狀態。
      if (col.dataset.status === "late") return;
      col.addEventListener("dragover", (e) => {
        e.preventDefault();
        col.classList.add("drop-target");
      });
      col.addEventListener("dragleave", () => col.classList.remove("drop-target"));
      col.addEventListener("drop", async (e) => {
        e.preventDefault();
        col.classList.remove("drop-target");
        if (dragId) {
          const id = dragId;
          dragId = null;
          try {
            await changeStatus(id, col.dataset.status);
            toast(`工單已移至「${statusLabel(col.dataset.status)}」`, "success");
            if (state.view === "kanban") renderKanban();
            else if (state.view === "schedule") renderSchedule();
          } catch (error) { toast(error.message, "error"); }
        }
      });
    });
  }

  /* ---------- 行事曆日期輔助 ---------- */
  function startOfDay(ts) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d;
  }
  function fmtMD(ts) {
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }
  /**
   * 工單在月曆上佔用的日期區間：
   * - 有派發日 startAt 的任務只顯示在派發當天，期限仍保留在工單資料中
   * - 其他工單以期限當天為準（沒有期限則用建立日）
   */
  function woSpan(wo) {
    const startTs = wo.startAt || wo.dueAt || wo.createdAt;
    const endTs = wo.dueAt || wo.startAt || wo.createdAt;
    const start = startOfDay(startTs);
    // 月曆以派發日為準，不把完成期限（例如 D+7）展開成連續任務。
    const end = wo.startAt ? new Date(start) : startOfDay(endTs);
    return { start, end, startTs, endTs };
  }

  /* ---------- 行事曆（月曆） ---------- */
  function openCalendarWorkOrder(id) {
    if (!getWO(id)) return;
    if (!filteredWOs().some((order) => order.id === id)) {
      state.filter = {
        ...state.filter,
        q: "", category: "all", month: "all", status: "all",
        lateOnly: false, hideLate: false,
      };
    }
    navigate("workorders", id);
    if (isMobile()) openDetailSheet(id);
    else $("#main tr.selected[data-wo]")?.scrollIntoView({ block: "center" });
  }

  function calendarStatus(wo) {
    return kanbanStatus(wo);
  }

  function calendarCycleRank(wo) {
    const cycle = String(wo.cycle || String(wo.description || "").match(/週期[：:]\s*(半年|日|週|周|月|季|年)/)?.[1] || "")
      .trim().replace(/^每/, "").replace("周", "週");
    return ({ 日: 0, 週: 1, 月: 2, 季: 3, 半年: 4, 年: 5 })[cycle] ?? 6;
  }

  function compareCalendarTasks(a, b) {
    return a.start.getTime() - b.start.getTime()
      || calendarCycleRank(a.wo) - calendarCycleRank(b.wo)
      || a.startTs - b.startTs
      || String(a.wo.title).localeCompare(String(b.wo.title), "zh-Hant");
  }

  function renderSchedule() {
    const main = $("#main");
    const today = new Date();
    if (!state.calMonth) state.calMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const year = state.calMonth.getFullYear();
    const month = state.calMonth.getMonth();
    const MAX_LANES = 3; // 每天最多顯示 3 條任務列，其餘以「＋N 筆」開啟視窗

    const monthStartDay = startOfDay(new Date(year, month, 1));
    const monthEndDay = startOfDay(new Date(year, month + 1, 0));

    // 任務只顯示在派發當天，完成期限仍保留於工單資料。
    const spans = siteOrders()
      .filter((wo) => wo.startAt || wo.dueAt || wo.createdAt)
      .map((wo) => ({ wo, ...woSpan(wo) }));

    // 本月工單（以施作日/期限落在本月者統計，避免把跨月任務重複計入）
    const monthEventSpans = spans
      .filter((sp) => sp.start >= monthStartDay && sp.start <= monthEndDay)
      .sort(compareCalendarTasks);
    const monthEvents = monthEventSpans.map((sp) => sp.wo);

    const first = new Date(year, month, 1);
    const startOffset = first.getDay(); // 週日 = 0
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cellCount = Math.ceil((startOffset + daysInMonth) / 7) * 7;
    const gridStartDay = startOfDay(new Date(year, month, 1 - startOffset));
    const gridEndDay = startOfDay(new Date(year, month, cellCount - startOffset));
    // 顯示範圍包含前後月份補出的日期，標頭筆數仍僅統計本月份。
    const visibleSpans = spans.filter((sp) => sp.end >= gridStartDay && sp.start <= gridEndDay)
      .sort(compareCalendarTasks);

    const dayKey = (d) => startOfDay(d).getTime();

    let weeksHtml = "";
    for (let w = 0; w < cellCount / 7; w += 1) {
      const rowStart = new Date(year, month, 1 - startOffset + w * 7);
      const rowEnd = new Date(rowStart);
      rowEnd.setDate(rowEnd.getDate() + 6);
      const rowStartDay = startOfDay(rowStart);
      const rowEndDay = startOfDay(rowEnd);

      // 本週每一天的任務（含跨日任務）
      const dayCells = [];
      for (let d = 0; d < 7; d += 1) {
        const date = new Date(rowStart);
        date.setDate(date.getDate() + d);
        const day = startOfDay(date);
        const inMonth = date.getMonth() === month;
        const isToday = date.toDateString() === today.toDateString();
        const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
        const isWeekend = date.getDay() === 0 || date.getDay() === 6;
        const isHoliday = HOLIDAYS_BY_YEAR[date.getFullYear()]?.has(dateKey) || false;
        const active = visibleSpans.filter((sp) => day >= sp.start && day <= sp.end);
        dayCells.push({ date, inMonth, isToday, isWeekend, isHoliday, active });
      }

      // 本週的任務條區段，包含畫面上前後月份的日期。
      const segs = [];
      visibleSpans.forEach((sp) => {
        const segStart = sp.start > rowStartDay ? sp.start : rowStartDay;
        const segEnd = sp.end < rowEndDay ? sp.end : rowEndDay;
        if (segStart > segEnd) return;
        const c1 = Math.round((segStart - rowStartDay) / D);
        const c2 = Math.round((segEnd - rowStartDay) / D);
        if (c1 < 0 || c1 > 6) return;
        segs.push({
          sp,
          c1,
          c2: Math.min(6, c2),
          lane: -1,
          contL: sp.start < rowStartDay,
          contR: sp.end > rowEndDay,
        });
      });

      // 同一週內用貪心法分配列（lane），重疊的任務不會疊在一起
      segs.sort((a, b) => a.c1 - b.c1
        || calendarCycleRank(a.sp.wo) - calendarCycleRank(b.sp.wo)
        || b.c2 - a.c2 || compareCalendarTasks(a.sp, b.sp));
      const laneEnds = [];
      segs.forEach((seg) => {
        let lane = 0;
        while (lane < laneEnds.length && laneEnds[lane] >= seg.c1) lane += 1;
        if (lane === laneEnds.length) laneEnds.push(seg.c2);
        else laneEnds[lane] = seg.c2;
        seg.lane = lane;
      });

      const visibleLanes = Math.min(Math.max(laneEnds.length, 1), MAX_LANES);
      const laneById = new Map(segs.map((seg) => [seg.sp.wo.id, seg.lane]));

      const bars = segs
        .filter((seg) => seg.lane < MAX_LANES)
        .map((seg) => {
          const wo = seg.sp.wo;
          const tech = getTech(wo.technicianId);
          const tip = [
            wo.title,
            `施作 ${fmtDateTime(wo.startAt || wo.createdAt)}`,
            `期限 ${wo.dueAt ? fmtMD(wo.dueAt) : "無期限"}`,
            statusLabel(wo.status),
            tech ? tech.name : "待派工",
          ].join("｜");
          const deadline = seg.sp.endTs > seg.sp.startTs
            ? `<span class="dl">期限 ${fmtMD(seg.sp.endTs)}</span>`
            : "";
          return `<div class="cal-bar st-${calendarStatus(wo)}${slaState(wo) === "late" ? " is-overdue" : ""}${seg.contL ? " cont-l" : ""}${seg.contR ? " cont-r" : ""}"
            style="grid-column:${seg.c1 + 1} / ${seg.c2 + 2}; grid-row:${seg.lane + 1}"
            data-wo="${wo.id}" title="${escapeHtml(tip)}" role="button" tabindex="0">
            <span class="n">${escapeHtml(wo.title)}</span>${deadline}
          </div>`;
        })
        .join("");

      const cellsHtml = dayCells.map(({ date, inMonth, isToday, isWeekend, isHoliday, active }) => {
        const hidden = active.filter((sp) => (laneById.get(sp.wo.id) ?? 99) >= MAX_LANES).length;
        const dots = active
          .slice(0, 3)
          .map((sp) => `<span class="cal-dot st-${calendarStatus(sp.wo)}${slaState(sp.wo) === "late" ? " is-overdue" : ""}"></span>`)
          .join("");
        const dotMore = active.length > 3 ? `<span class="cal-dot-more">+${active.length - 3}</span>` : "";
        const moreBtn = hidden > 0
          ? `<button class="cal-more-btn" type="button" data-day="${dayKey(date)}" aria-label="查看 ${date.getMonth() + 1} 月 ${date.getDate()} 日全部任務">＋${hidden} 筆</button>`
          : "";
        const clickable = active.length > 0;
        const dayClass = `${inMonth ? "" : " other"}${isToday ? " today" : ""}${isWeekend ? " weekend" : ""}${isHoliday ? " holiday" : ""}`;
        return `<div class="cal-cell${dayClass}"${clickable ? ` data-day="${dayKey(date)}"` : ""}>
          <div class="cal-date"><span class="cal-date-number">${date.getDate()}</span></div>
          <div class="cal-dots">${dots}${dotMore}</div>
          ${moreBtn}
        </div>`;
      }).join("");

      weeksHtml += `<div class="cal-week" style="--lanes:${visibleLanes}">
        ${cellsHtml}
        <div class="cal-bar-layer">${bars}</div>
      </div>`;
    }

    const weekdays = ["日", "一", "二", "三", "四", "五", "六"]
      .map((d, i) => `<div class="${i === 0 ? "sun" : i === 6 ? "sat" : ""}">${d}</div>`)
      .join("");

    main.innerHTML = `
      <div class="view active calendar-view">
        <div class="view-head">
          <div class="cal-actions">
            <button class="btn btn-ghost btn-sm" id="cal-prev" type="button">◀ 上月</button>
            <button class="btn btn-ghost btn-sm" id="cal-today" type="button">本月</button>
            <button class="btn btn-ghost btn-sm" id="cal-next" type="button">下月 ▶</button>
          </div>
          <div class="cal-legend" aria-label="任務狀態顏色說明">
            <div class="cal-legend-items">
              <span><i style="background:#eab308" aria-hidden="true"></i>未分派、未接取</span>
              <span><i style="background:var(--purple)" aria-hidden="true"></i>待上傳</span>
              <span><i style="background:var(--info)" aria-hidden="true"></i>未完成</span>
              <span><i style="background:var(--vendor)" aria-hidden="true"></i>轉派廠商處理中</span>
              <span><i style="background:var(--success)" aria-hidden="true"></i>已完成</span>
              <span><i style="background:var(--danger)" aria-hidden="true"></i>已逾期</span>
            </div>
            <div class="cal-legend-note">未完成且超過 D+7 最後處理日才標紅；D+7 當天仍依原狀態顯色。</div>
          </div>
        </div>
        <div class="card cal-card">
          <div class="card-head cal-head">
            <h3>${year} 年 ${month + 1} 月</h3>
            <span class="spacer"></span>
            <span class="cell-sub">${monthEvents.length} 筆工單</span>
          </div>
          <div class="cal-weekdays">${weekdays}</div>
          <div class="cal-grid">${weeksHtml}</div>
        </div>
      </div>
    `;

    $("#cal-prev", main).addEventListener("click", () => {
      state.calMonth = new Date(year, month - 1, 1);
      renderSchedule();
    });
    $("#cal-next", main).addEventListener("click", () => {
      state.calMonth = new Date(year, month + 1, 1);
      renderSchedule();
    });
    $("#cal-today", main).addEventListener("click", () => {
      state.calMonth = new Date(today.getFullYear(), today.getMonth(), 1);
      renderSchedule();
    });
    $$(".cal-bar", main).forEach((el) => {
      el.addEventListener("click", () => openCalendarWorkOrder(el.dataset.wo));
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openCalendarWorkOrder(el.dataset.wo);
        }
      });
    });
    $$(".cal-more-btn", main).forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openDayTasksModal(Number(btn.dataset.day));
      });
    });
    $$(".cal-cell[data-day]", main).forEach((cell) => {
      cell.addEventListener("click", (e) => {
        if (e.target.closest(".cal-more-btn")) return;
        openDayTasksModal(Number(cell.dataset.day));
      });
    });
  }

  /** 點開某一天，以視窗列出當天所有任務 */
  function openDayTasksModal(dayTs) {
    const day = startOfDay(dayTs);
    const list = siteOrders()
      .map((wo) => ({ wo, ...woSpan(wo) }))
      .filter((sp) => day >= sp.start && day <= sp.end)
      .sort(compareCalendarTasks);
    const weekday = ["日", "一", "二", "三", "四", "五", "六"][day.getDay()];

    const overlay = document.createElement("div");
    overlay.className = "modal-backdrop";
    overlay.innerHTML = `
      <div class="modal" style="max-width:560px">
        <div class="modal-head">
          <h3>${day.getMonth() + 1} 月 ${day.getDate()} 日（${weekday}）任務${list.length ? `（${list.length}）` : ""}</h3>
          <button class="icon-btn close" id="day-close" type="button" aria-label="關閉">✕</button>
        </div>
        <div class="modal-body">
          ${list.length ? `<div class="day-task-list">${list.map((sp) => {
            const wo = sp.wo;
            const tech = getTech(wo.technicianId);
            const meta = [
              statusLabel(wo.status),
              tech ? tech.name : "待派工",
              `期限 ${fmtMD(sp.endTs)} ${fmtHM(sp.endTs)}`,
              wo.hours != null ? `${wo.hours}h` : null,
            ].filter(Boolean).join(" · ");
            return `<div class="day-task${slaState(wo) === "late" ? " is-overdue" : ""}" data-wo="${wo.id}" role="button" tabindex="0">
              <div class="dt-time">${fmtHM(sp.startTs)}</div>
              <div class="dt-main">
                <div class="dt-title">${escapeHtml(wo.title)}</div>
                <div class="dt-meta">${escapeHtml(meta)}</div>
              </div>
            </div>`;
          }).join("")}</div>` : `<div class="detail-empty"><div class="big">📭</div>這一天沒有任務</div>`}
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    $("#day-close", overlay).addEventListener("click", close);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
    $$(".day-task", overlay).forEach((el) => {
      const go = () => {
        close();
        openCalendarWorkOrder(el.dataset.wo);
      };
      el.addEventListener("click", go);
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          go();
        }
      });
    });
  }

  /* ---------- 技師名冊（資料來源：backend/data/app.accdb → Users.username） ---------- */
  /** 校正後的「伺服器現在時間」 */
  function serverNow() {
    return Date.now() + clock.skew;
  }

  /** 套用伺服器回傳的校時資訊（伺服器時間 + 每日 09:00 邊界） */
  function applyServerClock(payload) {
    if (!payload || typeof payload.serverNow !== "number") return false;
    clock.skew = payload.serverNow - Date.now();
    if (payload.timeZone) clock.timeZone = payload.timeZone;
    if (typeof payload.todayNineAt === "number") clock.todayNineAt = payload.todayNineAt;
    if (typeof payload.nextNineAt === "number") clock.nextNineAt = payload.nextNineAt;
    clock.calibrated = typeof clock.todayNineAt === "number" && typeof clock.nextNineAt === "number";
    return clock.calibrated;
  }

  /** 以伺服器時區顯示時間 */
  function fmtServerTime(ts) {
    if (!ts) return "—";
    try {
      return new Intl.DateTimeFormat("zh-TW", {
        timeZone: clock.timeZone || undefined,
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(ts));
    } catch (e) {
      return fmtDateTime(ts);
    }
  }

  /** 以伺服器時間判斷：今天 09:00 的自動同步是否還沒成功（無資料時改由錯誤卡片處理） */
  function needsManualSync() {
    if (roster.loading || !roster.users.length) return false;
    if(roster.error)return true;
    if (!clock.calibrated) return Boolean(roster.error); // 連校時都失敗：保守提示
    if (serverNow() < clock.todayNineAt) return false;
    return !roster.fetchedAt || roster.fetchedAt < clock.todayNineAt;
  }

  /** 以伺服器時間判斷：現在是否需要跑一次同步 */
  function syncDue() {
    if (!roster.fetchedAt) return true;
    if (roster.error) return true; // 上次失敗，開啟名冊時再試一次
    if(serverNow()-roster.fetchedAt>=30000)return true;
    if (!clock.calibrated) return false;
    return serverNow() >= clock.todayNineAt && roster.fetchedAt < clock.todayNineAt;
  }

  function stopRosterTimer() {
    if (roster.timer) {
      clearTimeout(roster.timer);
      roster.timer = null;
    }
  }

  /** 在班別起訖點或30秒後同步，避免整天停留在舊出勤狀態。 */
  function startRosterTimer() {
    stopRosterTimer();
    const now=serverNow();
    const boundary=Math.min(now+30000,...roster.users.map(user=>user.attendanceNextChangeAt).filter(time=>Number.isFinite(time)&&time>now));
    const delay = Math.max(100, boundary-now);
    roster.timer = setTimeout(() => {
      roster.timer = null;
      if (state.view === "technicians") void loadRoster(false);
    }, delay);
  }

  /** 同步失敗時，把下一次自動同步排到隔天 09:00，避免計時器卡住 */
  function scheduleNextDayNine() {
    if (!clock.nextNineAt) return;
    let next = clock.nextNineAt;
    const now = serverNow();
    while (next <= now) next += 24 * H;
    clock.nextNineAt = next;
    if (state.view === "technicians") startRosterTimer();
  }

  /** 向伺服器校時（伺服器＝目前本機的系統時間） */
  async function calibrateClock() {
    const res = await fetch(`${API_BASE}/api/time`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`校時失敗 HTTP ${res.status}`);
    if (!applyServerClock(await res.json())) throw new Error("校時回應格式不正確");
  }

  /** 讀取上次同步結果；沒有快取就回傳 false */
  function readRosterCache() {
    try {
      const raw = localStorage.getItem(ROSTER_CACHE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.users) || typeof parsed.syncedAt !== "number") return false;
      roster.users = parsed.users.filter((u) => u && typeof u.username === "string");
      roster.fetchedAt = parsed.syncedAt; // 存的是伺服器時間
      if (parsed.timeZone) clock.timeZone = parsed.timeZone;
      return true;
    } catch (e) {
      return false;
    }
  }

  function writeRosterCache() {
    try {
      localStorage.setItem(
        ROSTER_CACHE_KEY,
        JSON.stringify({ users: roster.users, syncedAt: roster.fetchedAt, timeZone: clock.timeZone })
      );
    } catch (e) { /* 快取失敗不影響名冊顯示 */ }
  }

  /** 需要同步才抓資料，否則直接顯示快取；並依伺服器時間排定下一次 09:00 */
  async function ensureRosterFresh() {
    if (roster.loading) return;

    try {
      await calibrateClock();
    } catch (e) {
      // 無法校時（API 掛掉）：直接試著同步；失敗時保留快取並提示手動同步
      loadRoster(!roster.users.length);
      return;
    }

    if (syncDue()) {
      loadRoster(!roster.fetchedAt);
      return;
    }

    renderTechBody();
    renderTechMeta();
    startRosterTimer();
  }

  /** 讀取 Users 資料表；showLoading 為 true 時先顯示「讀取中」 */
  async function loadRoster(showLoading) {
    const seq = ++roster.seq;
    roster.loading = true;
    if (showLoading) roster.error = null;
    renderTechBody();
    renderTechMeta();

    try {
      const res = await fetch(`${API_BASE}/api/users`, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`API 回應 HTTP ${res.status}`);
      const data = await res.json();
      if (seq !== roster.seq) return; // 已有更新的請求

      roster.users = Array.isArray(data.users) ? data.users : [];
      roster.error = null;
      // 同步時間以伺服器時間記錄，並用回應內的資訊重排下一次 09:00
      roster.fetchedAt = typeof data.serverNow === "number" ? data.serverNow : Date.now();
      applyServerClock(data);
      writeRosterCache();
      if (state.view === "technicians") startRosterTimer();
    } catch (err) {
      if (seq !== roster.seq) return;
      // 保留上次同步的資料，同步失敗時提示使用者手動同步
      roster.error = err instanceof TypeError
        ? "無法連線到後端 API（可能是 API 尚未啟動，或被瀏覽器的跨網域限制擋下）"
        : (err && err.message) || "讀取資料表失敗";
      scheduleNextDayNine();
    } finally {
      if (seq === roster.seq) {
        roster.loading = false;
        if (state.view === "technicians") {
          renderTechBody();
          renderTechMeta();
        }
      }
    }
  }

  function renderTechBody() {
    const box = $("#tech-body");
    if (!box) return;

    const bannerText = clock.calibrated
      ? `⚠️ 班表狀態尚未更新成功${roster.fetchedAt ? `（最後成功同步：${escapeHtml(fmtServerTime(roster.fetchedAt))}）` : ""}${roster.error ? `：${escapeHtml(roster.error)}` : ""}。請按「立即同步」重試。`
      : `⚠️ 目前無法向伺服器校時，無法確認自動同步狀態${roster.error ? `：${escapeHtml(roster.error)}` : ""}。請確認後端 API 後按「立即同步」重試。`;
    const banner = needsManualSync()
      ? `<div class="sync-warning">
          <span>${bannerText}</span>
          <button class="btn btn-primary btn-sm" id="tech-sync-now" type="button">立即同步</button>
        </div>`
      : "";

    if (roster.error && !roster.users.length) {
      box.innerHTML = `${banner}
        <div class="detail-empty">
          <div class="big">🔌</div>
          <div class="cell-title">無法讀取人員名冊</div>
          <div class="cell-sub" style="margin-top:8px">${escapeHtml(roster.error)}</div>
          <div class="cell-sub" style="margin-top:4px">請確認網路連線後重新讀取。</div>
          <div style="margin-top:16px"><button class="btn btn-primary btn-sm" id="tech-retry" type="button">重新讀取</button></div>
        </div>`;
    } else if (roster.loading && !roster.users.length) {
      box.innerHTML = `${banner}<div class="detail-empty"><div class="big">⏳</div>正在讀取人員名冊…</div>`;
    } else if (!roster.users.length) {
      box.innerHTML = `${banner}<div class="detail-empty"><div class="big">📭</div>目前沒有人員資料</div>`;
    } else {
      box.innerHTML = `
        ${banner}
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th style="width:70px">#</th><th>使用者名稱</th><th>職稱</th><th style="width:220px">班表出勤狀態</th></tr></thead>
            <tbody>
              ${roster.users.map((u, i) => `<tr>
                <td class="mono">${String(i + 1).padStart(2, "0")}</td>
                <td class="cell-title">👷 ${escapeHtml(u.username)}</td>
                <td>${escapeHtml(u.group || "—")}</td>
                <td><span class="badge ${rosterStatus(u).cls}">${escapeHtml(rosterStatus(u).label)}</span>
                  ${u.shiftCode?`<div class="cell-sub">${escapeHtml(u.shiftCode)}${u.shiftStartAt&&u.shiftEndAt?` · ${escapeHtml(fmtServerTime(u.shiftStartAt))}～${escapeHtml(fmtServerTime(u.shiftEndAt))}`:''}</div>`:''}</td>
              </tr>`).join("")}
            </tbody>
          </table>
        </div>`;
    }

    const syncNow = $("#tech-sync-now", box);
    if (syncNow) syncNow.addEventListener("click", () => loadRoster(true));
    const retry = $("#tech-retry", box);
    if (retry) retry.addEventListener("click", () => loadRoster(true));
  }

  function renderTechMeta() {
    const meta = $("#tech-meta");
    if (!meta) return;

    const syncText = roster.error ? "資料抓取失敗" : roster.loading ? "資料抓取中" : roster.fetchedAt ? "資料抓取成功" : "尚未抓取資料";
    meta.classList.toggle("is-error", Boolean(roster.error));
    meta.classList.toggle("is-loading", !roster.error && roster.loading);
    meta.classList.toggle("is-idle", !roster.error && !roster.loading && !roster.fetchedAt);
    meta.setAttribute("role", "img");
    meta.setAttribute("aria-label", syncText);
    meta.title = syncText;
    meta.innerHTML = '<span class="dot" aria-hidden="true"></span>';
  }

  function renderTechnicians() {
    if (!roster.cacheLoaded) {
      roster.cacheLoaded = true;
      readRosterCache();
    }

    const main = $("#main");
    main.innerHTML = `
      <div class="view active">
        <div class="view-head">
          <div>
            <h2>人員名冊</h2>
          </div>
          <button class="btn btn-ghost btn-sm" id="tech-refresh" type="button">↻ 立即同步</button>
        </div>
        <div class="card">
          <div id="tech-body"></div>
          <div class="data-source" id="tech-meta"></div>
        </div>
      </div>
    `;

    $("#tech-refresh", main).addEventListener("click", () => loadRoster(true));
    renderTechBody();
    renderTechMeta();
    ensureRosterFresh(); // 向伺服器校時，必要時同步並排定下一次 09:00
  }

  /* ---------- 物業 ---------- */
  function renderProperties() {
    const main = $("#main");
    main.innerHTML = `
      <div class="view active">
        <div class="view-head">
          <div><h2>物業管理</h2><div class="sub">委託管理的建物與社區</div></div>
        </div>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>物業名稱</th><th>類型</th><th>地址</th><th>戶數</th><th>處理中工單</th></tr></thead>
              <tbody>
                ${db.properties.map((p) => {
                  const active = db.workOrders.filter((w) => w.propertyId === p.id && w.status !== "done").length;
                  return `<tr>
                    <td class="cell-title">🏠 ${escapeHtml(p.name)}</td>
                    <td><span class="badge badge-soft-gray">${escapeHtml(p.type)}</span></td>
                    <td>${escapeHtml(p.address)}</td>
                    <td>${p.units}</td>
                    <td>${active ? `<span class="badge badge-soft-blue">${active} 件</span>` : `<span class="badge badge-soft-green">0</span>`}</td>
                  </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  /* ---------- 報表 ---------- */
  let reportRequest = 0;
  const routineAxes={row:'name',col:'status',month:''}, beaconAxes={row:'sensor',col:'lamp',month:''};
  function reportTaskTitle(group) {
    if(group.kind==='routine')return group.title;
    const timestamp=group.createdAt;
    const date=timestamp==null?null:new Date(typeof timestamp==='string'&&/^\d+$/.test(timestamp)?Number(timestamp):timestamp);
    const formatter=reportTaskTitle.formatter ??= new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'});
    const label=date&&!Number.isNaN(date.getTime())?formatter.format(date):'未記錄建立日期';
    return `${label} ${group.title}`;
  }
  function formatWorkMinutes(value) {
    if(value == null) return '—';
    const minutes=Math.max(0,Math.ceil(Number(value)));
    const hours=Math.floor(minutes/60),remain=minutes%60;
    return hours ? `${hours}小時${remain ? remain+'分' : ''}` : `${minutes}分`;
  }
  function taskAverageMinutes(employees) {
    const records=employees.filter(employee=>Number(employee.count)>0);
    const count=records.reduce((sum,employee)=>sum+Number(employee.count),0);
    if(!count||records.some(employee=>employee.totalMs==null||!Number.isFinite(Number(employee.totalMs))))return null;
    const totalMs=records.reduce((sum,employee)=>sum+Number(employee.totalMs),0);
    return totalMs/count/60000;
  }
  function beaconTimestamp(value) {
    if (value == null || !Number.isFinite(new Date(value).getTime())) return "未記錄";
    const formatter=beaconTimestamp.formatter ??= new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    return formatter.format(new Date(value));
  }
  function beaconDuration(value) {
    if (value == null || !Number.isFinite(value) || value < 0) return "—";
    if (value < 1000) return "不足 1 秒";
    const seconds = Math.floor(value / 1000);
    const days = Math.floor(seconds / 86400), hours = Math.floor(seconds % 86400 / 3600);
    return `${days ? days + " 天 " : ""}${hours ? hours + " 小時 " : ""}${Math.floor(seconds % 3600 / 60)} 分 ${seconds % 60} 秒`;
  }
  function beaconLight(level) {
    const lights = { YELLOW: ["黃燈", "yellow"], FLASHING_RED: ["閃紅燈", "flashing-red"], RED: ["紅燈", "red"], MAINTENANCE: ["維修燈", "maintenance"] };
    const [label, tone] = lights[level] || [level || "未亮燈", "none"];
    return `<span class="beacon-light beacon-light-${tone}">${escapeHtml(label)}</span>`;
  }
  function renderBeaconReports(reports, query, completed=false) {
    if (!Array.isArray(reports)) return '<section class="duration-section"><h3>烽火台任務歷程</h3><div class="card card-body" role="status">目前無法取得烽火台歷程資料。</div></section>';
    const matches = reports.filter(report => String(report.title || "").toLocaleLowerCase().includes(query));
    const eventLabels = { received: "收到需派發任務的信號", light_changed: "燈號變更", assigned:'指派', claimed:'接取', submitted: "送主管覆核", review_rejected: "主管覆核退回", maintenance_closed: '改為維修燈，自動結案', review_approved: "主管覆核通過" };
    return `<section class="duration-section beacon-reports"><h3>${completed?'烽火台已完成案件（近兩年）':'烽火台任務歷程'}</h3>
      <p class="duration-note">以同一設備、感測器及事件輪次呈現。總時長自首次收到派發信號起算，至主管覆核通過或切換維修燈結案為止，包含等待、處理及覆核時間；所有時間均為台北時間。</p>
      ${matches.length ? matches.map(report => `<details class="card duration-task">
        <summary>${escapeHtml(report.title)}${report.isTest ? ' <span class="cell-sub">（測試事件）</span>' : ''}${completed?'　'+beaconLight(report.initialLevel)+'　'+beaconTimestamp(report.maintenanceAt ?? report.approvedAt)+' 完成':''}</summary>
        <div class="card-body beacon-report-summary">
          <div>首次收到信號：${beaconTimestamp(report.receivedAt)}　${report.initialLevel == null ? '（當下燈號未記錄）' : beaconLight(report.initialLevel)}</div>
          <div>${report.maintenanceAt ? '改為維修燈，自動結案：' + beaconTimestamp(report.maintenanceAt) : '主管覆核通過：' + (report.historyAvailable === false ? '未記錄' : report.approvedAt == null ? '尚未覆核完成' : beaconTimestamp(report.approvedAt))}</div>
          <div><strong>開始至結束總時長：${report.historyAvailable === false ? '缺少歷程，無法計算' : (report.closedAt ?? report.approvedAt) == null ? '尚未結束' : beaconDuration(report.durationMs)}</strong></div>
          ${report.receivedAt == null ? '<div role="status">缺少首次信號紀錄，無法計算完整總時長。</div>' : ''}
        </div>
        ${report.historyAvailable === false ? '<div class="card-body" role="status">此舊版任務未保存可用的燈號及主管覆核歷程。</div>' : ''}
        <div class="table-wrap"><table class="data"><thead><tr><th>事件</th><th>時間</th><th>當下燈號</th>${completed?'':'<th>經手人員</th>'}</tr></thead><tbody>
          ${(report.timeline || []).map(event => `<tr><td>${eventLabels[event.type] || escapeHtml(event.type)}</td><td>${beaconTimestamp(event.occurredAt ?? event.at)}</td>
            <td>${event.type === 'light_changed' ? beaconLight(event.from) + ' → ' : ''}${beaconLight(event.level)}${event.type === 'review_approved' ? ' → 熄燈' : ''}</td>
            ${completed?'':'<td>'+escapeHtml([event.operator,event.handler||event.reviewer].filter(Boolean).join(' → ')||'—')+'</td>'}</tr>`).join('')}
        </tbody></table></div></details>`).join('') : `<div class="card card-body">${query ? '沒有符合搜尋的烽火台任務。' : '目前尚無烽火台信號紀錄。'}</div>`}</section>`;
  }
  function reportMatrix(host, records, beacon, settings) {
    const e=escapeHtml;
    const axes=beacon
      ? {sensor:'感測器',lamp:'初始燈號',status:'狀態',month:'接報月份',equipment:'設備',reviewer:'覆核人員'}
      : {name:'任務名稱',status:'狀態',month:'排程月份',person:'目前處理人',cycle:'週期'};
    const lights={YELLOW:'黃燈',FLASHING_RED:'閃紅燈',RED:'紅燈',MAINTENANCE:'維修燈'};
    const orders={cycle:['日','週','月','季','半年','年'],lamp:Object.values(lights),
      status:['待派工','待接取','處理中','轉派廠商處理中','待上傳','待主管覆核','已逾期','已完成']};
    const rows=records.map(task=>{
      const date=beacon?task.receivedAt:task.startAt||task.createdAt;
      const at=new Date(date||0).getTime()||0;
      const base={task,at,month:at?automationDateKey(at).slice(0,7):'日期未記錄'};
      if(!beacon)return {...base,name:task.title||'未命名',cycle:task.cycle||'未記錄',
        person:task.assignedTo||task.technicianName||'未指派',
        status:kanbanStatus(task)!=='done'&&slaState(task)==='late'?'已逾期':statusLabel(kanbanStatus(task))||'未記錄'};
      const events=task.timeline||[];
      const review=events.findLast(x=>x.type==='review_approved');
      const last=events.findLast(x=>!['received','light_changed'].includes(x.type));
      return {...base,sensor:task.title?.split('｜')[2]||task.sensorId||task.title,
        lamp:lights[task.initialLevel]||'未記錄',equipment:task.equipmentId||'未記錄',
        reviewer:task.maintenanceAt?'維修自動結案':review?.reviewer||(task.approvedAt?'未記錄':'尚未覆核'),
        status:(task.closedAt||task.approvedAt)?'已完成':task.historyAvailable===false?'缺少歷程':
          last?.type==='submitted'?'待主管覆核':last?.type==='assigned'?'待接取':
          ['claimed','review_rejected'].includes(last?.type)?'處理中':'未結案'};
    }).sort((a,b)=>b.at-a.at);
    const unique=(list,key)=>[...new Set(list.map(r=>r[key]))].sort((a,b)=>{
      const rank=x=>orders[key]?.includes(x)?orders[key].indexOf(x):100;
      return rank(a)-rank(b)||String(a).localeCompare(String(b),'zh-Hant-TW-u-co-stroke',{numeric:true});
    });
    function draw(){
      const {row,col,month}=settings;
      const filtered=month?rows.filter(r=>r.month===month):rows;
      const buckets=new Map(), buttons=[];
      const key=(a,b)=>JSON.stringify([a,b]);
      for(const r of filtered)for(const id of [key(r[row],r[col]),key(r[row],null),key(null,r[col]),key(null,null)]){
        if(!buckets.has(id))buckets.set(id,[]);
        buckets.get(id).push(r);
      }
      const columns=unique(filtered,col), labels=unique(filtered,row);
      function cell(a,b){
        const list=buckets.get(key(a,b));
        if(!list)return '<td class="mx-empty">—</td>';
        const title=[a,b].filter(x=>x!=null).join(' · ')||'全部案件';
        const index=buttons.push({title,list})-1;
        return `<td><button type="button" data-cell="${index}" aria-label="${e(title)}，${list.length} 筆，查看處理歷程">${list.length}</button></td>`;
      }
      const select=(field,title,choices)=>`<label>${title}<select data-axis="${field}">${choices.map(([k,v])=>
        `<option value="${e(k)}" ${settings[field]===k?'selected':''}>${e(v)}</option>`).join('')}</select></label>`;
      const line=a=>`<tr><th scope="row">${e(a??'合計')}</th>${columns.map(b=>cell(a,b)).join('')}${cell(a,null)}</tr>`;
      host.innerHTML=`<div class="mx-bar"><h3>${beacon?'烽火台任務':'例行任務'} <span>${filtered.length} 筆</span></h3>
        ${select('row','列',Object.entries(axes))}${select('col','欄',Object.entries(axes))}
        ${select('month',axes.month,[['','全部月份'],...[...new Set([...unique(rows,'month'),month].filter(Boolean))].sort().reverse().map(v=>[v,v])])}</div>
        <p class="duration-note">${beacon?'每次告警算一筆，燈號變化合併在同一事件。':'每張工單算一筆，含未來排程。處理人以目前指派為準。'}點選數字查看處理歷程。</p>
        ${filtered.length?`<div class="mx-scroll" tabindex="0"><table><thead><tr><th scope="col">${axes[row]} ／ ${axes[col]}</th>
        ${columns.map(v=>`<th scope="col">${e(v)}</th>`).join('')}<th scope="col">合計</th></tr></thead>
        <tbody>${labels.map(line).join('')}</tbody><tfoot>${line(null)}</tfoot></table></div>`:'<p role="status">沒有符合條件的任務。</p>'}`;
      host.onchange=event=>{
        const field=event.target.dataset.axis;
        if(!field)return;
        const other=field==='row'?'col':'row';
        if(field!=='month'&&event.target.value===settings[other])settings[other]=settings[field];
        settings[field]=event.target.value;
        draw();
        host.querySelector('[data-axis="'+field+'"]').focus({preventScroll:true});
      };
      host.onclick=event=>{
        const button=event.target.closest('[data-cell]');
        if(button)showHistory(buttons[button.dataset.cell]);
      };
    }
    function showHistory({title,list}){
      const dialog=document.createElement('dialog');
      dialog.className='mx-dialog';
      dialog.setAttribute('aria-label','任務處理歷程');
      dialog.innerHTML=`<header><div><h3>處理歷程</h3>${e(title)} · ${list.length} 筆</div><button class="btn btn-ghost">關閉</button></header><div class="mx-list"></div>`;
      document.body.append(dialog);
      dialog.querySelector('button').onclick=()=>dialog.close();
      dialog.onclose=()=>dialog.remove();
      const box=dialog.querySelector('.mx-list');
      let offset=0;
      function append(){
        for(const r of list.slice(offset,offset+20)){
          const t=r.task;
          const item=document.createElement('details');
          item.className='duration-task card';
          item.innerHTML=`<summary>${e(t.title)} · ${e(r.status)}<span class="cell-sub">${beacon?e(r.lamp):e(t.no||t.id)+' · '+e(r.person)}　${beacon?'接報':'排程'} ${r.at?beaconTimestamp(r.at):'未記錄'}</span></summary>`;
          item.ontoggle=()=>{
            if(!item.open||item.children.length>1)return;
            if(beacon){
              const template=document.createElement('template');
              template.innerHTML=renderBeaconReports([t],'');
              item.append(...template.content.querySelectorAll('details > div'));
            } else {
              const events=(t.timeline||[]).map(x=>({time:x.time,text:x.text}));
              for(const [time,text,pattern] of [[t.mobileDispatchedAt,'派發工單',/輪派|派發/],[t.acceptedAt,'接取任務',/接取/],[t.completedAt,'完成工單',/完成/]]){
                if(time&&!events.some(x=>Number(x.time)===Number(time)&&pattern.test(x.text)))events.push({time,text});
              }
              events.sort((a,b)=>a.time-b.time);
              item.insertAdjacentHTML('beforeend',`<div class="card-body"><strong>${e(r.cycle)} · ${e(r.person)}</strong>
                ${events.length?`<ol class="mx-timeline">${events.map(x=>`<li><time>${beaconTimestamp(x.time)}</time> ${e(x.text)}</li>`).join('')}</ol>`:'<p>尚無處理歷程紀錄。</p>'}</div>`);
            }
          };
          box.append(item);
          if(!offset&&item===box.firstElementChild)item.open=true;
        }
        offset+=20;
        if(offset<list.length){
          const more=document.createElement('button');
          more.className='btn btn-ghost';more.textContent='顯示更多（剩餘 '+(list.length-offset)+' 筆）';
          more.onclick=()=>{more.remove();append();};box.append(more);
        }
      }
      append();dialog.showModal();
    }
    draw();
  }
  async function renderReports() {
    const sequence=++reportRequest,main=$('#main');
    main.innerHTML='<div class="view active"><div class="view-head"><h2>任務處理時長報表</h2></div><div class="card card-body" role="status">正在載入處理時間…</div></div>';
    try {
      const response=await fetch(API_BASE+'/api/reports/task-durations',{cache:'no-store'});
      if(!response.ok)throw new Error('無法載入報表，請確認 API 連線後重新開啟報表。');
      const data=await response.json();
      const templates=data.excludesAutomationNames?[]:await window.MaintenanceMaster.loadRoutines(API_BASE).catch(()=>null);
      if(sequence!==reportRequest||state.view!=='reports'||!main.isConnected)return;
      const nameKey=value=>String(value??'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
      const reserved=new Set((templates||[]).flatMap(t=>[t.name,t.source==='系統管理員'?'':t.source]).map(nameKey).filter(Boolean));
      // Older APIs mix external alarms and timing-only entries into this list.
      const manualWebIds=new Set(db.workOrders.filter(t=>!t.cycle&&!t.automationRuleId&&!t.externalEventId&&
        !t.sensorTest&&['repair','emergency'].includes(t.caseType)).map(t=>t.id));
      const reportGroups=(Array.isArray(data.groups)?data.groups:[]).filter(g=>{
        if(g.kind==='routine')return true;
        if(!templates||reserved.has(nameKey(g.title)))return false;
        if(data.manualCasesOnly===true||manualWebIds.has(g.taskId))return true;
        // Legacy summaries synthesize createdAt from the ID when only a timer remains.
        const inferred=/^repair-([0-9]{13})$/.exec(g.taskId);
        return /^(repair|manual)-/.test(g.taskId)&&g.createdAt!=null&&
          !(inferred&&Number(g.createdAt)===Number(inferred[1]));
      });
      const drawReport=()=>{
      const query=state.reportQuery.toLocaleLowerCase();
      const matches=reportGroups.filter(group=>String(group.title||'').toLocaleLowerCase().includes(query));
      const sections=[['routine','例行任務人員工時'],['nonroutine','非例行任務（App／Web 手動新增）']].map(([kind,label])=>{
        const groups=matches.filter(group=>group.kind===kind);
        const note=kind==='routine'?'統計所有月份的實際經手工時，扣除暫停時間。':'只列手動建立的一次性案件，排除自動化規則中的工項。';
        return `<details id="report-${kind}" class="card duration-task"><summary>${label}（${groups.length}）</summary>
          <div class="card-body"><p class="duration-note">${note}</p>${kind==='nonroutine'&&!templates?'<p role="alert">無法核對自動化規則，請重新載入報表。</p>':groups.length ? groups.map(group=>`
          <details class="card duration-task">
            <summary>${escapeHtml(reportTaskTitle(group))}${kind==='routine'?`<span class="cell-sub">　已完成 ${group.employees.reduce((n,e)=>n+e.count,0)} 筆</span>`:''}</summary>
            <div class="table-wrap"><table class="data"><thead><tr><th>員工</th><th>帳號</th>${kind==='routine'?'<th>有效處理紀錄</th>':''}<th>${kind==='nonroutine'?'處理時間':'平均處理時長'}</th></tr></thead><tbody>
            ${group.employees.length?group.employees.map(employee=>`<tr><td>${escapeHtml(employee.name)}</td><td class="mono">${escapeHtml(employee.account)}</td>${kind==='routine'?`<td>${employee.count}</td>`:''}<td>${formatWorkMinutes(kind==='nonroutine'?(Number(employee.count)>0&&employee.totalMs!=null?Number(employee.totalMs)/60000:null):employee.averageMinutes)}</td></tr>`).join(''):`<tr><td colspan="${kind==='nonroutine'?3:4}">尚無已同步的經手紀錄</td></tr>`}
            </tbody>${kind==='routine'?`<tfoot class="duration-total"><tr>
              <th scope="row" colspan="2">總計平均處理時長</th>
              <td>${group.employees.reduce((sum,employee)=>sum+Number(employee.count||0),0)}</td>
              <td>${formatWorkMinutes(taskAverageMinutes(group.employees))}</td>
            </tr></tfoot>`:''}</table></div>
          </details>`).join('') : `<div class="card card-body">${query?'沒有符合搜尋的任務。':'目前沒有此類任務。'}</div>`}</div></details>`;
      });
      main.innerHTML=`<div class="view active">
        <form class="toolbar" id="report-search" role="search">
          <div class="search-box"><input type="text" id="report-q" aria-label="搜尋任務名稱" placeholder="搜尋任務名稱，按 Enter 搜尋…" value="${escapeHtml(state.reportQuery)}"></div>
          <button class="btn btn-ghost" type="submit">搜尋</button>
          ${query?'<button class="btn btn-ghost" type="button" id="report-clear">清除搜尋</button>':''}
        </form>
        <div class="cell-sub" role="status" aria-live="polite">${query?`「${escapeHtml(state.reportQuery)}」的搜尋結果`:''}</div>
        <section id="routine-matrix" class="card mx-panel"></section>
        ${sections[0]}
        <section id="beacon-matrix" class="card mx-panel"></section>
        ${sections[1]}</div>`;
      const routineRows=data.routineOrders??db.workOrders.filter(t=>t.automationRuleId||t.cycle);
      const match=t=>String(t.title||'').toLocaleLowerCase().includes(query);
      const routineHost=$('#routine-matrix',main);
      reportMatrix(routineHost,routineRows.filter(match),false,routineAxes);
      if(!data.routineOrders)routineHost.insertAdjacentHTML('afterend','<p class="duration-note">目前 API 僅提供工單清單內的例行任務，可能不含較早結案的工單。</p>');
      if(Array.isArray(data.beaconReports))reportMatrix($('#beacon-matrix',main),data.beaconReports.filter(match),true,beaconAxes);
      else $('#beacon-matrix',main).textContent='目前無法取得烽火台歷程資料。';
      $('#report-search',main).addEventListener('submit',event=>{
        event.preventDefault();
        state.reportQuery=$('#report-q',main).value.trim();
        drawReport();
      });
      const clear=$('#report-clear',main);
      if(clear)clear.addEventListener('click',()=>{state.reportQuery='';drawReport();});
      };
      drawReport();
    } catch(error) {
      if(sequence===reportRequest&&state.view==='reports'&&main.isConnected)main.innerHTML=`<div class="view active"><h2>任務處理時長報表</h2><div class="card card-body" role="alert">${escapeHtml(error.message)}</div></div>`;
    }
  }

  /* ---------- 自動化規則 ---------- */
  function renderRules() {
    const main = $("#main");
    main.innerHTML = `<iframe id="automation-rules-frame" class="automation-rules-frame" src="./自動化規則.html?v=93&year=${new Date().getFullYear()}&reload=${Date.now()}" title="年度每日保養自動排程"></iframe>`;
  }

  function automationStaff() {
    return roster.users.filter((user) => user.supervisor !== true);
  }

  async function refreshAutomationRoster() {
    try {
      const response = await fetch(`${API_BASE}/api/users`, { cache: "no-store", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      roster.users = Array.isArray(payload.users) ? payload.users : [];
      roster.fetchedAt = typeof payload.serverNow === "number" ? payload.serverNow : Date.now();
      writeRosterCache();
    } catch (error) {
      if (!roster.users.length) readRosterCache();
      if (!roster.users.length) throw new Error(`無法取得機電工程師人員名冊：${error.message}`);
    }
  }

  function automationTaskHash(name) {
    let hash = 2166136261;
    for (const char of String(name)) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
    return (hash >>> 0).toString(36);
  }

  function automationDateKey(value) {
    const formatter = automationDateKey.formatter ??= new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
    });
    const parts = formatter.formatToParts(value instanceof Date ? value : new Date(value));
    const date = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return `${date.year}-${date.month}-${date.day}`;
  }

  function maintenanceCategory(name) {
    if (/空調|冰水|冷卻|風機|送風/.test(name)) return "hvac";
    if (/消防|滅火|灑水|避難/.test(name)) return "fire";
    if (/門鎖|自動門|監視|機械保全|電梯/.test(name)) return "access";
    if (/水電|水池|水泵|水泵|揚水|污水|下水|水管|水量|停水/.test(name)) return "plumbing";
    return "other";
  }

  function isAutomationScheduledOrder(order) {
    return order?.automationRuleId === "maintenance-45-items"
      || /^imp-/i.test(String(order?.id || ""))
      || /保養排程|自動排程/.test(String(order?.reportedBy || ""));
  }

  async function applyAutomationPlan(message) {
    const frame = $("#automation-rules-frame");
    if (message.source !== "maintenance-automation" || !Array.isArray(message.days)) return;
    const reportResult = (success, messageText) => {
      if (frame?.contentWindow) {
        frame.contentWindow.postMessage({ source: "maintenance-automation-result", success, message: messageText }, window.location.origin === "null" ? "*" : window.location.origin);
      } else {
        toast(messageText, success ? "success" : "error");
      }
    };
    try {
      await taskSyncQueue;
      await refreshAutomationRoster();
      const staff = automationStaff();
      if (!staff.length) throw new Error("Users 名冊中沒有非長官人員，尚未變更工單。");

      const planYear = Number(message.year);
      if (!Number.isInteger(planYear)) throw new Error("排程年度格式不正確。");
      const todayKey = automationDateKey(Date.now());
      // Applying or refreshing a plan may only change today and future assignments.
      const fromDate = todayKey > `${planYear}-01-01` ? todayKey : `${planYear}-01-01`;
      const toDate = `${planYear}-12-31`;
      if (fromDate > toDate) throw new Error("過去年度計畫僅供檢視，不會重建工單。");
      const inRange = (key) => key >= fromDate && key <= toDate;
      const holidayKeys = new Set(Array.isArray(message.holidays) ? message.holidays : []);
      message.days.forEach((day) => {
        const date = String(day?.date || "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number(date.slice(0, 4)) !== planYear) throw new Error("排程日期或年度不正確，尚未變更工單。");
        const weekday = new Date(`${date}T12:00:00+08:00`).getUTCDay();
        if ((day.tasks || []).length && (weekday === 0 || weekday === 6 || holidayKeys.has(date))) throw new Error(`排程含有假日任務 ${date}，尚未變更工單。`);
      });
      HOLIDAYS_BY_YEAR[planYear] = holidayKeys;
      const entries = message.days
        .filter((day) => day && inRange(String(day.date)))
        .flatMap((day) => (Array.isArray(day.tasks) ? day.tasks : []).map((entry) => ({ date: String(day.date), entry })))
        .filter(({ entry }) => entry?.task?.name);
      const signature = automationTaskHash(JSON.stringify({ days: message.days, staff: staff.map((user) => user.id) }));
      const matchesExistingPlan = entries.length > 0 && entries.every(({ date, entry }) => {
        const current = getWO(`auto-${planYear}-${date}-${automationTaskHash(entry.task.name)}`);
        return current && Number(current.hours) === Number(entry.task.hours)
          && Number(current.requiredPeople) === Number(entry.task.people)
          && JSON.stringify(current.routineAssetIds || []) === JSON.stringify(entry.task.routineAssetIds || [])
          && current.startAt === Date.parse(`${date}T09:00:00+08:00`)
          && current.dueAt === taskDeadlineAt(current)
          && staff.some((user) => String(user.id) === String(current.technicianId));
      }) && db.workOrders.filter((order) => isAutomationScheduledOrder(order)
        && order.startAt && inRange(automationDateKey(order.startAt))).length === entries.length;
      if (message.reason === "load" && (db.automationPlanSignatures?.[planYear] === signature || matchesExistingPlan)) {
        db.automationPlanSignatures = { ...db.automationPlanSignatures, [planYear]: signature };
        persistLocal();
        reportResult(true, "目前計畫已與工單連結；按下重新排程可重新同步今天起至年底的安排。");
        return;
      }
      const entriesByDate = new Map();
      entries.forEach(({ date, entry }) => {
        if (!entriesByDate.has(date)) entriesByDate.set(date, []);
        entriesByDate.get(date).push(entry);
      });
      const desired = new Map();
      entriesByDate.forEach((dayEntries, date) => {

        dayEntries.sort((a, b) => Number(b.task.hours) - Number(a.task.hours)).forEach((entry) => {
          const task = entry.task;
          const id = `auto-${planYear}-${date}-${automationTaskHash(task.name)}`;
          const prev = getWO(id);
          if (prev && (prev.status === "done" || prev.mobileDispatchDate || prev.acceptedAt || prev.transferredAt)) {
            desired.set(id, prev);
            return;
          }

          // The backend owns round membership and the automatic assignment log.
          // Keep an existing assignee only as a draft until the server responds.
          const assigned = staff.find(person => String(person.id) === String(prev?.technicianId)) || staff[0];

          const startAt = Date.parse(`${date}T09:00:00+08:00`);
          const category = maintenanceCategory(task.name);
          const title = task.name;
          const order = {
            ...(prev || {}),
            id,
            no: `WO-${planYear}-${date.replaceAll("-", "")}-${automationTaskHash(task.name).slice(-4)}`,
            title,
            category,
            priority: "medium",
            status: prev?.status || "pending",
            propertyId: task.facilityId || "p7",
            routineFacilityId: task.facilityId,
            routineTemplateId:task.routineTemplateId||prev?.routineTemplateId,
            routineFacilityName: task.facilityName,
            propertyName: task.facilityName || "摩天大樓",
            routineAssetIds: task.routineAssetIds,
            unit: "共用機電設備",
            technicianId: assigned.id,
            technicianName: assigned.username,
            assignedTo: assigned.username,
            assignedToId: assigned.account,
            mobileStatus: prev?.mobileStatus || "todo",
            reportedBy: "年度保養自動排程",
            createdAt: prev?.createdAt || Date.now(),
            dueAt: taskDeadlineAt({ startAt }),
            startAt,
            dispatchTime: prev?.dispatchTime && prev.dispatchTime !== (prev.routineDispatchTime || '08:00')
              ? prev.dispatchTime : task.dispatchTime || prev?.dispatchTime || '08:00',
            routineDispatchTime: task.dispatchTime || '08:00',
            hours: Number(task.hours) || 0,
            requiredPeople: Number(task.people) || 1,
            itemNo: Array.isArray(message.items) ? message.items.findIndex((item) => item.name === task.name) + 1 : null,
            cycle: task.cycle,
            cycleStart: entry.cycleStart,
            cycleEnd: entry.cycleEnd,
            deferred: entry.deferred === true,
            automationRuleId: "maintenance-45-items",
            automationPlanYear: planYear,
            description: `${planYear} 年度保養安排｜${date}\n週期：${task.cycle || "—"}｜需求人數：${task.people || 1} 人｜每人作業時間：${task.hours || 0} 小時${task.source ? `\n來源工項：${task.source}` : ""}`,
            timeline: prev?.timeline || [{ time: Date.now(), text: `依自動化規則排程，指派給機電工程師：${assigned.username}` }],
          };
          if (Array.isArray(task.routineAssetIds) && !task.routineAssetIds.length) {
            for (const key of ['assetIds','floorNames','locationDisplay','assetMatchSource','equipment']) delete order[key];
          }
          desired.set(id, order);
        });
      });

      const nextOrders = db.workOrders.filter((order) => {
        if (!isAutomationScheduledOrder(order)) return true;
        const key = order.startAt ? automationDateKey(order.startAt) : null;
        if (!key || !inRange(key) || desired.has(order.id) || order.status === "done" || order.mobileDispatchDate || order.acceptedAt || order.transferredAt) return true;
        return false;
      });
      desired.forEach((order, id) => {
        const index = nextOrders.findIndex((current) => current.id === id);
        if (index >= 0) nextOrders[index] = order;
        else nextOrders.push(order);
      });

      const snapshot = nextOrders.map(sharedTask);
      const nextMap = new Map(snapshot.map((order) => [String(order.id), JSON.stringify(order)]));
      const response = await fetch(TASK_API + '/sync', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseVersions:taskBases(snapshot,[...remoteTasks.keys()].filter(id=>!nextMap.has(id))),
          expectedExistingIds: [...remoteTasks.keys()],
          tasks: snapshot.filter((order) => remoteTasks.get(String(order.id)) !== JSON.stringify(order)),
          deletedIds: Array.from(remoteTasks.keys()).filter((id) => !nextMap.has(id)),
        }),
      });
      if (!response.ok) throw new Error('工單同步失敗 HTTP ' + response.status + '，保留原有工單。');
      const result = await response.json();
      const canonicalResponse = await fetch(TASK_API, { cache: 'no-store' });
      if (!canonicalResponse.ok) throw new Error('排程已保存，讀取輪派結果失敗，請重新整理。');
      const canonical = await canonicalResponse.json();
      db.workOrders = canonical.tasks.map(normalizeWorkOrder);
      remoteTasks = new Map(canonical.tasks.map(order => [String(order.id), JSON.stringify(order)]));
      if (!result.conflicts?.length) db.automationPlanSignatures = { ...db.automationPlanSignatures, [planYear]: signature };
      persistLocal();
      reportResult(true, result.conflicts?.length
        ? `已同步 ${result.saved} 筆，${result.conflicts.length} 筆保留先送達後台的修改。`
        : '已同步 ' + entries.length + ' 筆安排（' + fromDate + ' 至 ' + toDate + '）；同一任務輪完本輪非主管名單後才進入下一輪，新人自下一輪加入；期限為 D+7 當天結束。過去、已完成與手動叫修案件保留。');
    } catch (error) {
      reportResult(false, error.message || "同步工單失敗。");
      console.error("[automation] 同步保養工單失敗", error);
    }
  }

  let automationPlanQueue = Promise.resolve();
  window.addEventListener("message", (event) => {
    const frame = $("#automation-rules-frame");
    if (!frame || (window.location.origin !== "null" && event.origin !== window.location.origin) || event.source !== frame.contentWindow) return;
    if (event.data?.source === "maintenance-automation-ready") {
      const reply = (message) => event.source.postMessage(message, window.location.origin === "null" ? "*" : window.location.origin);
      Promise.all([refreshAutomationRoster(), loadOfficialCalendars(), window.MaintenanceMaster.loadRoutines(API_BASE)])
        .then(([, calendars, routines]) => reply({ source: "maintenance-automation-config", staffCount: automationStaff().length, calendars, routines }))
        .catch((error) => reply({ source: "maintenance-automation-config", staffCount: 0, message: error.message }));
      return;
    }
    if (event.data?.source === "maintenance-automation") {
      automationPlanQueue = automationPlanQueue.then(() => applyAutomationPlan(event.data));
    }
  });

  /* ---------- 更多功能表（行動版） ---------- */
  function openMoreSheet() {
    const overlay = document.createElement("div");
    overlay.className = "sheet-backdrop active";
    overlay.innerHTML = `
      <div class="sheet">
        <div class="sheet-title">更多功能</div>
        ${NAV.map((n) => `<div class="sheet-item" data-view="${n.id}"><span class="si-ico">${n.ico}</span>${n.label}</div>`).join("")}
      </div>
    `;
    document.body.appendChild(overlay);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
    $$(".sheet-item", overlay).forEach((it) => {
      it.addEventListener("click", () => {
        const v = it.dataset.view;
        overlay.remove();
        navigate(v);
      });
    });
  }

  /* ---------- 新增工單彈窗（含自動派工推薦） ---------- */
  function confirmDiscardCaseForm() {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.className = "discard-form-dialog";
      dialog.setAttribute("role", "alertdialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-labelledby", "discard-form-title");
      dialog.setAttribute("aria-describedby", "discard-form-description");
      dialog.setAttribute("closedby", "none");
      dialog.innerHTML = `<h3 id="discard-form-title">是否清除表單內容？</h3>
        <p id="discard-form-description">表單有尚未送出的內容。按「確定」將清除內容並關閉；按「返回」可繼續填寫。</p>
        <div class="discard-form-actions"><button type="button" class="btn btn-ghost" id="discard-form-back" autofocus>返回</button><button type="button" class="btn btn-danger" id="discard-form-confirm">確定</button></div>`;
      dialog.addEventListener("cancel", (event) => event.preventDefault());
      const previousOverflow = document.body.style.overflow;
      const finish = (discard) => {
        dialog.close(); dialog.remove(); document.body.style.overflow = previousOverflow; resolve(discard);
      };
      $("#discard-form-back", dialog).addEventListener("click", () => finish(false));
      $("#discard-form-confirm", dialog).addEventListener("click", () => finish(true));
      document.body.appendChild(dialog);
      document.body.style.overflow = "hidden";
      // A modal dialog makes the rest of the document inert, including keyboard focus.
      dialog.showModal();
    });
  }

  function protectUnsavedCaseForm(overlay) {
    const fields = Array.from(overlay.querySelectorAll("input, select, textarea"));
    const initial = new Map(fields.map((field) => [field, field.value]));
    let confirming = false;
    return {
      resetField(field) { initial.set(field, field.value); },
      finish() { overlay.remove(); },
      async requestClose() {
        if (confirming || !overlay.isConnected) return;
        if (!fields.some((field) => field.value !== initial.get(field))) { overlay.remove(); return; }
        confirming = true;
        try { if (await confirmDiscardCaseForm()) overlay.remove(); }
        finally { confirming = false; }
      },
    };
  }

  function openNewWorkOrderModal({ caseType = "repair" } = {}) {
    if (initialTasksLoading) return toast("工單正在同步，請稍後再新增", "warn");
    const isEmergency = caseType === "emergency";
    const repairId='repair-web-'+(crypto.randomUUID?.()||'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{
      const n=crypto.getRandomValues(new Uint8Array(1))[0]&15;return (c==='x'?n:(n&3)|8).toString(16);
    }));
    const caseLabel = isEmergency ? "緊急通報案件" : "叫修案件";
    const overlay = document.createElement("div");
    overlay.className = "modal-backdrop";
    const categoryOptions = Object.keys(REPAIR_ITEMS).map((category) => `<option value="${category}">${category}</option>`).join("");
    const date = new Date();
    const today = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

    overlay.innerHTML = `
      <div class="modal">
        <div class="modal-head"><h3>新增${caseLabel}</h3><button class="icon-btn close" id="m-close">✕</button></div>
        <div class="modal-body">
          <div class="repair-form">
            <div class="field"><label>建物 <span class="req">*</span></label><select id="m-site"><option value="">請選擇建物</option>${seedProperties.map(p=>`<option value="${escapeHtml(p.id)}"${(state.selectedPropertyId===p.id||seedProperties.length===1)?' selected':''}>${escapeHtml(p.name)}</option>`).join('')}</select></div>
            <div class="field"><label>任務標題 <span class="req">*</span></label><input type="text" id="m-title" placeholder="請輸入任務標題"></div>
            <div class="field repair-half"><label>新增日期 <span class="req">*</span></label><input type="date" id="m-date" value="${today}"></div>
            <div class="field repair-half"><label>修繕類別 <span class="req">*</span></label><select id="m-cat"><option value="">請選擇修繕類別</option>${categoryOptions}</select></div>
            <div class="field repair-half"><label>指定處理人 <span class="req">*</span></label><select id="m-assignee"><option value="">請選擇處理人</option></select></div>
            <div class="field repair-half"><label>修繕項目 <span class="req">*</span></label><select id="m-item" disabled><option value="">請先選擇修繕類別</option></select></div>
            <div class="field"><label>修繕內容說明 <span class="req">*</span></label><textarea id="m-desc" placeholder="請描述需要修繕的內容"></textarea></div>
            <div class="field"><label>上傳照片（選填）</label><input type="file" id="m-photo" accept="image/*"><img id="m-photo-preview" alt="案件照片預覽" hidden style="max-width:100%;max-height:240px;object-fit:contain"><button type="button" class="btn btn-ghost" id="m-photo-remove" hidden>移除照片</button></div>
            <div class="field"><label>備註</label><textarea id="m-notes" placeholder="選填"></textarea></div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" id="m-cancel">取消</button>
          <button class="btn btn-primary" id="m-submit">送出案件</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    let draftGuard;
    const close = () => draftGuard?.requestClose();
    $("#m-close", overlay).addEventListener("click", close);
    $("#m-cancel", overlay).addEventListener("click", close);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });

    let selectedPhoto = "";
    let photoLoading = false;
    const photoInput = $("#m-photo", overlay);
    const photoPreview = $("#m-photo-preview", overlay);
    const photoRemove = $("#m-photo-remove", overlay);
    const clearPhoto = () => {
      selectedPhoto = "";
      photoInput.value = "";
      photoPreview.removeAttribute("src");
      photoPreview.hidden = photoRemove.hidden = true;
    };
    photoRemove.addEventListener("click", clearPhoto);
    photoInput.addEventListener("change", async () => {
      const file = photoInput.files?.[0];
      if (!file) return;
      if (!file.type.startsWith("image/")) { clearPhoto(); toast("請選擇圖片檔案", "warn"); return; }
      photoLoading = true;
      try {
        selectedPhoto = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const image = new Image();
        await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = selectedPhoto; });
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 800 / Math.max(image.width, image.height));
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        selectedPhoto = canvas.toDataURL('image/jpeg', 0.5);
        photoPreview.src = selectedPhoto;
        photoPreview.hidden = photoRemove.hidden = false;
      } catch { clearPhoto(); toast("無法讀取照片，請重新選取", "error"); }
      finally { photoLoading = false; }
    });
    const assigneeSelect = $("#m-assignee", overlay);
    let assigneeTouched = false;
    assigneeSelect.addEventListener("change", () => { assigneeTouched = true; });
    const showAssignees = () => {
      const recommended = !isEmergency && roster.users.find((user) => String(user.group || "").trim() === "機電副組長");
      const selected = assigneeTouched ? assigneeSelect.value : recommended?.id ?? assigneeSelect.value;
      assigneeSelect.innerHTML = `<option value="">請選擇處理人</option>${roster.users.map((user) => `<option value="${escapeHtml(user.id)}">${escapeHtml(user.username)}${user.group ? `（${escapeHtml(user.group)}）` : ""}${recommended && String(user.id) === String(recommended.id) ? "(最近人選)" : ""}</option>`).join("")}`;
      assigneeSelect.value = String(selected || "");
      if (!assigneeTouched) draftGuard?.resetField(assigneeSelect);
    };
    showAssignees();
    draftGuard = protectUnsavedCaseForm(overlay);
    refreshAutomationRoster().then(showAssignees).catch(() => toast("無法載入大樓人員名冊", "error"));
    $("#m-cat", overlay).addEventListener("change", (event) => {
      const itemSelect = $("#m-item", overlay);
      const items = REPAIR_ITEMS[event.target.value] || [];
      itemSelect.innerHTML = `<option value="">${items.length ? "請選擇修繕項目" : "請先選擇修繕類別"}</option>${items.map((item) => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`).join("")}`;
      itemSelect.disabled = !items.length;
    });

    $("#m-submit", overlay).addEventListener("click", async event => {
      if (photoLoading) { toast("照片載入中，請稍候", "warn"); return; }
      const title = $("#m-title", overlay).value.trim();
      const dateValue = $("#m-date", overlay).value;
      const category = $("#m-cat", overlay).value;
      const item = $("#m-item", overlay).value;
      const assigneeId = assigneeSelect.value;
      const description = $("#m-desc", overlay).value.trim();
      const facility=$("#m-site",overlay).value;
      if(!facility||!getProperty(facility)){toast("請選擇有效建物","warn");return;}
      if (!title || !dateValue || !category || !item || !assigneeId || !description) {
        toast("除上傳照片與備註外，所有欄位皆為必填", "warn");
        return;
      }
      if (!rosterUser(assigneeId) || !REPAIR_ITEMS[category]?.includes(item)) {
        toast("請重新選擇修繕項目及處理人", "warn");
        return;
      }
      const data = {
        caseType,
        title,
        date: dateValue.replaceAll("-", "/"),
        startAt: Date.parse(`${dateValue}T09:00:00+08:00`),
        category,
        item,
        propertyId: facility,
        reportedBy: "系統管理員",
        description,
        notes: $("#m-notes", overlay).value.trim(),
        photo: selectedPhoto,
        autoDispatch: false,
        assignTechId: assigneeId,
      };

      if(!isEmergency){
        const send=event.currentTarget;
        send.disabled=true;
        try{
          const response=await fetch(API_BASE+'/api/web/repairs',{
            method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({...data,id:repairId,facilityId:facility,assignedToId:rosterUser(assigneeId).account}),
          });
          const result=await response.json();
          if(!response.ok||!result.task)throw Error(result.message||'叫修建立失敗');
          toast('已建立叫修，處理人：'+result.task.assignedTo,'success');
          draftGuard.finish();
          state.filter.month=dateValue.slice(0,7);
          state.selectedPropertyId=facility;
          navigate('workorders');
        }catch(error){toast(error.message||'未確認送出結果，請在此視窗重試','error');}
        finally{send.disabled=false;}
        return;
      }
      const wo = createWorkOrder(data);
      toast(`${caseLabel} ${wo.no} 已建立，處理人：${wo.technicianName}`, "success");
      draftGuard.finish();
      render();
    });
  }

  /* ---------- 啟動 ---------- */
  // 工單管理在跨越手機斷點時，重新切換表格與卡片版型。
  window.matchMedia("(max-width: 760px)").addEventListener("change", () => {
    if (state.view === "workorders") {
      document.querySelectorAll(".sheet-backdrop").forEach((sheet) => sheet.remove());
      render();
    }
  });
  restoreActiveView();
  initTheme();
  readRosterCache();
  const cachedCalendars = window.DispatchCalendar.readCached?.() || [];
  for (const calendar of cachedCalendars) HOLIDAYS_BY_YEAR[calendar.year] = new Set(calendar.holidays);
  render();

  // Each result updates its own data. Keep an open form intact until it closes.
  function repaintAfterSync(relevantViews) {
    if (!relevantViews.includes(state.view)) return;
    if (taskRefreshBlocked()) {
      if (document.visibilityState === "hidden") {
        document.addEventListener("visibilitychange", () => repaintAfterSync(relevantViews), { once: true });
      } else {
        setTimeout(() => repaintAfterSync(relevantViews), 500);
      }
      return;
    }
    render();
  }

  async function refreshSites(){
    try{
      const res=await fetch(API_BASE+'/api/operations/sites',{cache:'no-store'});
      if(!res.ok)return;
      const sites=await res.json();
      if(!Array.isArray(sites))return;
      const next=sites.map(s=>({type:'大樓',units:'—',address:'',...seedProperties.find(p=>p.id===s.id),...s}));
      seedProperties.splice(0,seedProperties.length,...next);
      db.properties=next;
      if(!next.some(p=>p.id===state.selectedPropertyId))state.selectedPropertyId='';
      const select=$("#building-select");
      if(select){
        select.replaceChildren(new Option('全部案場',''),...next.map(p=>new Option(p.name,p.id)));
        select.value=state.selectedPropertyId;
      }
      repaintAfterSync(["dashboard","workorders","kanban","schedule"]);
    }catch{/* Earlier APIs continue to use the original site. */}
  }
  window.addEventListener('dispatch-sites-changed',refreshSites);
  void refreshSites();
  taskSyncQueue = bootstrapSharedTasks().finally(() => {
    initialTasksLoading = false;
    repaintAfterSync(["dashboard", "workorders", "kanban", "schedule", "technicians", "reports"]);
    if (kanbanSyncError) toast(kanbanSyncError, "warn");
  });
  void refreshAutomationRoster().then(() => {
    repaintAfterSync(["dashboard", "workorders", "kanban", "schedule", "technicians", "reports"]);
  }).catch(error => toast(error.message, "warn"));
  void loadOfficialCalendars().then(calendars => {
    if (calendars !== cachedCalendars) repaintAfterSync(["schedule"]);
  }).catch(error => toast(error.message, "warn"));

  setInterval(() => void refreshSharedTasksInBackground(), 30000);
  window.addEventListener("focus", () => void refreshSharedTasksInBackground());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshSharedTasksInBackground();
  });
});













