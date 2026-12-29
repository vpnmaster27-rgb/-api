import { readFile } from 'node:fs/promises';
import { withDispatchTransaction, shutdown } from '../src/db.js';

try {
  const sql = await readFile(new URL('../sql/maintenance-master.sql', import.meta.url), 'utf8');
  const forms = await readFile(new URL('../sql/routine-forms.sql', import.meta.url), 'utf8');
  await withDispatchTransaction(async conn => {
    const facilities = await conn.query("SELECT id FROM public.asset_facilities WHERE id='p7'");
    if (!facilities.length) throw new Error('請先匯入摩天大樓的 COBie 主檔，再初始化例行任務。');
    await conn.query(sql);
    await conn.query(forms);
  });
  console.log('大樓主檔與例行任務資料庫已就緒。');
} finally {
  await shutdown();
}
