import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { TASK_TIME_ZONE } from './taskDates.js';

/**
 * 任務完成紀錄（純文字 log）。
 *
 * 目錄結構：
 *   log/<大樓名>/<yyyy-mm>-<大樓名>.txt
 *   例：log/摩天大樓/2026-12-摩天大樓.txt
 *
 * 每棟大樓一個資料夾、每個月一個 txt 檔；每完成一筆工單追加一行：
 *   任務名稱、處理時間、上傳時間、處理人。
 *
 * 寫入失敗（例如磁碟滿、權限不足）只印錯誤，絕不影響 API 回應。
 */

const pad = (value) => String(value).padStart(2, '0');

/** 以台北時區拆解時間，取不到有效時間回傳 null */
function taipeiParts(value) {
  const numeric = Number(value);
  // 0 或空值代表「沒有這個時間」，不可當成 1970-01-01
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  const date = new Date(numeric);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TASK_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date).map(({ type, value: part }) => [type, part]));
  return {
    monthKey: `${parts.year}-${parts.month}`,
    stamp: `${parts.year}-${parts.month}-${parts.day} ${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}`,
  };
}

/** 大樓名稱：叫修／通報單用 building，自動化保養工單用 propertyName */
export function buildingOf(task) {
  const name = String(task?.propertyName || task?.building || '').trim();
  return name || '未分類';
}

/** 檔名／資料夾名稱去除 Windows 不合法字元 */
export function safeSegment(name) {
  const cleaned = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 80);
  return cleaned || '未分類';
}

export function logRoot() {
  return path.resolve(process.env.TASK_LOG_DIR ?? fileURLToPath(new URL('../log',import.meta.url)));
}

/** log/大樓/yyyy-mm-大樓.txt */
export function logFileFor(building, at = Date.now()) {
  const parts = taipeiParts(at) ?? taipeiParts(Date.now());
  const safe = safeSegment(building);
  return { monthKey: parts.monthKey, file: path.join(logRoot(), safe, `${parts.monthKey}-${safe}.txt`) };
}

function durationText(startedAt, completedAt, pausedMs) {
  const start = Number(startedAt) || 0;
  const end = Number(completedAt) || 0;
  if (!start || !end || end < start) return null;
  const minutes = Math.max(0, Math.ceil((end - start - (Number(pausedMs) || 0)) / 60000));
  return `${minutes} 分`;
}

/** 一行紀錄：任務名稱、處理時間（時長）、上傳時間、處理人 */
export function formatTaskLogLine({ task, startedAt, completedAt, uploadedAt = Date.now(), handler, account, pausedMs }) {
  const title = String(task?.title || task?.name || '（未命名任務）').replace(/[\r\n]+/g, ' ').trim();
  const duration = durationText(startedAt, completedAt, pausedMs);
  const uploaded = taipeiParts(uploadedAt) ?? taipeiParts(Date.now());
  const handling = duration ?? '未計時';
  const person = String(handler || '').trim() || '未分派';
  const who = account ? `${person}（${account}）` : person;
  return `[${uploaded.stamp}] 任務：${title} ｜ 處理時間：${handling} ｜ 上傳時間：${uploaded.stamp} ｜ 處理人：${who}`;
}

// 同一時間只允許一個 append，避免多筆同時寫入互相蓋掉
let queue = Promise.resolve();

/**
 * 追加一筆任務紀錄。永不 reject。
 * @param {{task:object,startedAt?:number,completedAt?:number,uploadedAt?:number,handler?:string,account?:number|string,pausedMs?:number}} entry
 */
export function appendTaskLog(entry) {
  const work = queue.then(async () => {
    const uploadedAt = Number(entry?.uploadedAt) || Date.now();
    const building = buildingOf(entry?.task);
    const { monthKey, file } = logFileFor(building, uploadedAt);
    const marker = entry.recordId ? ` ｜ 紀錄ID：${entry.recordId}` : '';
    const line = formatTaskLogLine({ ...entry, uploadedAt }) + marker;
    try {
      await mkdir(path.dirname(file), { recursive: true });
      let content = null;
      try {
        content = await readFile(file, 'utf8');
      } catch {
        content = null;
      }
      // 同一筆重複觸發（例如補跑或重送）不重複寫入
      if (content !== null && marker && content.includes(marker+'\n')) {
        const lines=content.split('\n');
        const index=lines.findIndex(value=>value.endsWith(marker));
        if(lines[index]!==line){lines[index]=line;await writeFile(file,lines.join('\n'),'utf8');}
        return true;
      }
      if (content !== null && !marker && content.includes(line)) return true;
      // 新檔案先寫一行表頭，方便人工辨識是哪棟、哪個月
      if (content === null) {
        await writeFile(file, `# ${building}　${monthKey} 任務處理紀錄（每筆一行）\n`, 'utf8');
      }
      await appendFile(file, `${line}\n`, 'utf8');
      return true;
    } catch (error) {
      console.error('[task-log] 無法寫入任務紀錄', file, error?.message || error);
      return false;
    }
  });
  queue = work.catch(() => undefined);
  return work;
}
