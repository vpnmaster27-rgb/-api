import 'dotenv/config';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { withDb, shutdown } from '../src/db.js';

const schemaFile = fileURLToPath(new URL('../sql/schema.sql', import.meta.url));

try {
  const schema = await fs.readFile(schemaFile, 'utf8');
  await withDb((conn) => conn.query(schema));
  const rotationSchema = await fs.readFile(new URL('../sql/rotation.sql', import.meta.url), 'utf8');
  await withDb((conn) => conn.query(rotationSchema));
  const timingSchema = await fs.readFile(new URL('../sql/work-timing.sql', import.meta.url), 'utf8');
  await withDb((conn) => conn.query(timingSchema));
  const attendanceSchema = await fs.readFile(new URL('../sql/attendance.sql', import.meta.url), 'utf8');
  await withDb((conn) => conn.query(attendanceSchema));
  const assetSchema = await fs.readFile(new URL('../sql/asset-master.sql', import.meta.url), 'utf8');
  await withDb((conn) => conn.query(assetSchema));
  const maintenanceSchema = await fs.readFile(new URL('../sql/maintenance-master.sql', import.meta.url), 'utf8');
  await withDb(conn => conn.query(maintenanceSchema));
  const scheduleSchema = await fs.readFile(new URL('../sql/staff-schedules.sql', import.meta.url), 'utf8');
  await withDb((conn) => conn.query(scheduleSchema));
  const accountSchema = await fs.readFile(new URL('../sql/account-permissions.sql', import.meta.url), 'utf8');
  await withDb((conn) => conn.query(accountSchema));
  const cacheSchema = await fs.readFile(new URL('../sql/read-cache.sql', import.meta.url), 'utf8');
  await withDb((conn) => conn.query(cacheSchema));
  console.log('Supabase PostgreSQL 資料表結構已就緒。');
} finally {
  await shutdown();
}
