import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendTaskLog, buildingOf, formatTaskLogLine, logFileFor, safeSegment } from '../src/taskLog.js';

const at = (iso) => Date.parse(iso);

test('每棟大樓一個資料夾、一個月一個檔，檔名為 yyyy-mm-大樓',()=>{
  const scheduled={title:'水電度數紀錄表',propertyName:'摩天大樓'};
  const repair={title:'漏水',building:'天母御璽大樓'};
  assert.equal(buildingOf(scheduled),'摩天大樓');
  assert.equal(buildingOf(repair),'天母御璽大樓');
  assert.equal(buildingOf({title:'沒有大樓'}),'未分類');

  const december=logFileFor(buildingOf(scheduled),at('2026-12-03T15:42:10+08:00'));
  assert.equal(december.monthKey,'2026-12');
  assert.equal(path.basename(december.file),'2026-12-摩天大樓.txt');
  assert.equal(path.basename(path.dirname(december.file)),'摩天大樓');

  // 同一棟大樓、不同月份要落在不同檔案
  const january=logFileFor('摩天大樓',at('2027-01-02T00:10:00+08:00'));
  assert.equal(path.basename(january.file),'2027-01-摩天大樓.txt');

  // 台北時區跨日的邊界：UTC 12/31 16:30 = 台北 1/1 00:30
  const boundary=logFileFor('摩天大樓',Date.parse('2026-12-31T16:30:00Z'));
  assert.equal(boundary.monthKey,'2027-01');
});

test('檔名濾掉 Windows 不合法字元',()=>{
  assert.equal(safeSegment('A/B:C*D?E"F<G>H|I'),'A_B_C_D_E_F_G_H_I');
  assert.equal(safeSegment('   '),'未分類');
  assert.equal(safeSegment(''),'未分類');
});

test('每筆任務一行：任務名稱、處理時間、上傳時間、處理人',()=>{
  const line=formatTaskLogLine({
    task:{title:'水電度數紀錄表',propertyName:'摩天大樓'},
    startedAt:at('2026-12-03T15:00:00+08:00'),
    completedAt:at('2026-12-03T15:42:00+08:00'),
    uploadedAt:at('2026-12-03T15:42:10+08:00'),
    handler:'陳德銘',account:112021,
  });
  assert.equal(line,'[2026-12-03 15:42:10] 任務：水電度數紀錄表 ｜ 處理時間：42 分 ｜ 上傳時間：2026-12-03 15:42:10 ｜ 處理人：陳德銘（112021）');

  // 沒有計時紀錄時不可整行消失
  const untimed=formatTaskLogLine({task:{title:'電梯電力回升紀錄表'},completedAt:at('2026-12-03T15:42:00+08:00'),uploadedAt:at('2026-12-03T15:42:10+08:00'),handler:'林冠伸'});
  assert.match(untimed,/處理時間：未計時/);
  assert.match(untimed,/處理人：林冠伸$/);

  // 暫停時間要從處理時間扣掉（10:00～10:30，中途暫停 10 分 → 20 分）
  const paused=formatTaskLogLine({task:{title:'叫修'},startedAt:at('2026-12-03T10:00:00+08:00'),completedAt:at('2026-12-03T10:30:00+08:00'),uploadedAt:at('2026-12-03T10:31:00+08:00'),handler:'林冠伸',pausedMs:10*60000});
  assert.match(paused,/處理時間：20 分/);
});

test('實際寫檔：分區、表頭、逐筆追加、重複不重寫',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tasklog-'));
  process.env.TASK_LOG_DIR=dir;
  try{
    await appendTaskLog({task:{title:'水電度數紀錄表',propertyName:'摩天大樓'},startedAt:at('2026-12-03T15:00:00+08:00'),completedAt:at('2026-12-03T15:42:00+08:00'),uploadedAt:at('2026-12-03T15:42:10+08:00'),handler:'陳德銘',account:112021});
    await appendTaskLog({task:{title:'漏水',building:'天母御璽大樓'},completedAt:at('2026-12-03T16:00:00+08:00'),uploadedAt:at('2026-12-03T16:00:30+08:00'),handler:'林冠伸',account:113046});
    await appendTaskLog({task:{title:'水電度數紀錄表',propertyName:'摩天大樓'},startedAt:at('2026-12-03T15:00:00+08:00'),completedAt:at('2026-12-03T15:42:00+08:00'),uploadedAt:at('2026-12-03T15:42:10+08:00'),handler:'陳德銘',account:112021});

    const scheduled=path.join(dir,'摩天大樓','2026-12-摩天大樓.txt');
    const repair=path.join(dir,'天母御璽大樓','2026-12-天母御璽大樓.txt');
    assert.equal(fs.existsSync(scheduled),true);
    assert.equal(fs.existsSync(repair),true);

    const scheduledText=fs.readFileSync(scheduled,'utf8');
    const lines=scheduledText.trim().split('\n');
    assert.equal(lines.length,2,'表頭 + 一筆任務，重複觸發不應再寫一行');
    assert.match(lines[0],/^# 摩天大樓　2026-12 任務處理紀錄/);
    assert.match(lines[1],/^\[2026-12-03 15:42:10\] 任務：水電度數紀錄表/);

    assert.match(fs.readFileSync(repair,'utf8'),/任務：漏水 ｜ 處理時間：未計時/);
  } finally {
    delete process.env.TASK_LOG_DIR;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
