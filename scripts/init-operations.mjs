import { readFile } from 'node:fs/promises';
import { withDispatchTransaction, shutdown } from '../src/db.js';

try {
  const sql = await readFile(new URL('../sql/operations.sql', import.meta.url), 'utf8');
  await withDispatchTransaction(async (c) => {
    const missing = await c.query(
      `SELECT name FROM unnest($1::text[]) AS source(name)
      WHERE to_regclass('public.'||name) IS NULL`,
      [
        [
          'users',
          'work_orders',
          'asset_facilities',
          'asset_floors',
          'asset_spaces',
          'assets',
          'work_order_assets',
          'repair_tasks',
          'emergency_tasks',
          'task_work_times',
          'read_revisions',
        ],
      ]
    );
    if (missing.length) throw Error('請先完成既有模組初始化：' + missing.map((t) => t.name).join('、'));
    await c.query(sql);
  });
  console.log('營運管理資料表與歷程觸發器已就緒。');
} finally {
  await shutdown();
}
