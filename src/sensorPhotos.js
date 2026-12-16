import sharp from 'sharp';
import { repairError } from './repairTasks.js';

// Keep image bytes out of the repeated emergency list, history and lamp payloads.
export async function storeSensorPhoto(conn, photo, owner) {
  if (typeof photo !== 'string' || !photo) repairError(400, '請上傳現場照片。');
  if (photo.length > 1800000) repairError(400, '照片太大，請選擇較小的照片。');
  const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(photo);
  if (!match) repairError(400, '請上傳 JPEG 或 PNG 照片。');
  let bytes;
  try {
    const image = sharp(Buffer.from(match[2], 'base64'), {limitInputPixels: 50000000, failOn:'warning'});
    const info = await image.metadata();
    if (info.format !== match[1] || info.pages > 1) throw Error('format');
    bytes = await image.rotate().resize(1600,1600,{fit:'inside',withoutEnlargement:true}).jpeg({quality:80}).toBuffer();
  } catch {
    repairError(400, '照片無法讀取，請重新選擇照片。');
  }
  await conn.query('CREATE SCHEMA IF NOT EXISTS dispatch_private');
  await conn.query(`CREATE TABLE IF NOT EXISTS dispatch_private.sensor_photos (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id bigint NOT NULL,
    jpeg bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
  const [row] = await conn.query('INSERT INTO dispatch_private.sensor_photos(owner_id,jpeg) VALUES ($1,$2) RETURNING id', [owner,bytes]);
  return row.id;
}
