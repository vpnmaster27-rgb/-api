import {appScope} from '../appScope.js';
import { Router } from 'express';
import sharp from 'sharp';
import { requireSession } from '../authSessions.js';
import { withDb, withDispatchTransaction } from '../db.js';
import { directory, saveEntry } from '../operations.js';
import { report } from '../operationsReport.js';
import { ownsRepair, repairError as fail } from '../repairTasks.js';

const manage = req => Boolean(req.webUser) || req.authAccess?.isAdmin || req.authUser.supervisor === true;
const editMaster = req => req.webUser ? ['資訊人員','總管理員','維管中樞管理員'].includes(req.webUser.group_label?.trim()) : req.authAccess.isAdmin;
async function readable(c, req, kind, id) {
  if (manage(req)) return;
  if (kind !== 'repair') fail(403, '僅限主管查閱');
  const [row] = await c.query('SELECT payload FROM public.mechanical_work_orders WHERE repair_id=$1', [id]);
  if (!row || !ownsRepair(row.payload, req.authUser)) fail(403, '案件已轉派或無權查閱');
}
export function createOperationsRouter(read = withDb, write = withDispatchTransaction, auth = requireSession) {
  const r = Router();
  const run = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e.status) return res.status(e.status).json({ message: e.message });
      if (e.code === '23505') return res.status(409).json({ message: '編號、名稱、版本或對照已存在' });
      if (['42P01', '42703'].includes(e.code)) return res.status(503).json({ message: '尚未初始化營運主檔' });
      if (/^22|^23/.test(e.code)) return res.status(400).json({ message: '請確認日期及所選主檔資料' });
      next(e);
    }
  };
  r.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  r.get(
    '/sites',
    run(async (req, res) =>
      res.json(
        await read((c) =>
          c.query(
            `SELECT id,name FROM public.asset_facilities WHERE active AND (now() AT TIME ZONE 'Asia/Taipei')::date BETWEEN coalesce(starts,'-infinity') AND coalesce(ends,'infinity') ORDER BY name`
          )
        )
      )
    )
  );
  r.use(auth);
  r.get(
    '/directory',
    run(async (req, res) => res.json(await read(async c=>{
      const data=await directory(c);
      const scope=await appScope(c,req.authUser);
      data.postings=data.postings.filter(p=>scope.sites.has(p.facility_id));
      return data;
    })))
  );
  r.get(
    '/history/:kind/:id',
    run(async (req, res) => {
      const { kind, id } = req.params;
      res.json(
        await read(async (c) => {
          await readable(c, req, kind, id);
          if (kind === 'emergency' && req.query.cycle) {
            const [row] = await c.query(
              "SELECT payload#>'{sensorCase,history}' AS history FROM public.mechanical_work_orders WHERE emergency_id=$1",
              [id]
            );
            const events = (row?.history || [])
              .filter((e) => String(e.cycle) === req.query.cycle)
              .map((e) => ({
                occurred_at: e.type === 'maintenance_closed' ? e.occurredAt ?? e.at : e.at,
                action: e.type,
                operator_name: e.by || e.account,
                status: e.to || e.level,
                detail: { reason: e.note || (e.simulated ? '模擬解除' : e.verifiedAt ? '已確認轉綠' : null) },
              }));
            return { events, files: [] };
          }
          const args = [kind, id];
          const events = await c.query(
            'SELECT * FROM public.ops_events WHERE kind=$1 AND task_id=$2 ORDER BY seq',
            args
          );
          const files = await c.query(
            'SELECT id,stage,author,captured_at,uploaded_at,octet_length(content) AS bytes FROM public.ops_files WHERE kind=$1 AND task_id=$2 ORDER BY uploaded_at',
            args
          );
          if (!['manual','emergency','maintenance','repair'].includes(kind)) fail(400, '案件種類錯誤');
          const [info] = await c.query(
            `SELECT payload::jsonb->>'description' AS description,
        payload::jsonb->'timeline' AS timeline,payload::jsonb->'applicableSops' AS sops,payload::jsonb->>'locationNote' AS location, payload::jsonb->>'photo' AS photo,
        payload::jsonb->>'floorName' AS floor,payload::jsonb->>'spaceName' AS space,payload::jsonb->>'assetName' AS asset
        FROM (SELECT coalesce(payload,maintenance_payload::jsonb) AS payload FROM public.mechanical_work_orders WHERE kind=$2 AND id=$1) AS task`,
            [id, kind]
          );
          if(kind==='maintenance'&&Array.isArray(info?.timeline)){
            for(const e of info.timeline)if(e.formVersion)events.push({occurred_at:e.time,action:e.text.split('：').pop(),operator_name:e.text.split('：')[0],detail:{}});
            events.sort((x,y)=>Number(x.occurred_at)-Number(y.occurred_at));
          }
          if(info)delete info.timeline;
          return { events, files, info };
        })
      );
    })
  );
  r.get(
    '/file/:id',
    run(async (req, res) => {
      const data = await read(async (c) => {
        const [file] = await c.query('SELECT kind,task_id FROM public.ops_files WHERE id=$1', [req.params.id]);
        if (!file) fail(404, '沒有此照片');
        await readable(c, req, file.kind, file.task_id);
        return (
          await c.query(
            `SELECT encode(${req.query.preview ? 'preview' : 'content'},'base64') AS data FROM public.ops_files WHERE id=$1`,
            [req.params.id]
          )
        )[0];
      });
      res.json({ uri: 'data:image/jpeg;base64,' + data.data.replace(/\s/g, '') });
    })
  );
  r.post(
    '/files/:id',
    run(async (req, res) => {
      const { id, photo, stage, capturedAt } = req.body || {};
      if (
        typeof photo !== 'string' ||
        !['異常', '處理', '完工'].includes(stage) ||
        !/^data:image\/(jpeg|png|webp);base64,/.test(photo)
      )
        fail(400, '請選擇有效照片');
      const image = sharp(Buffer.from(photo.split(',')[1], 'base64'), { limitInputPixels: 36000000 }).rotate();
      let content, preview;
      try {
        content = await image.jpeg({ quality: 88 }).toBuffer();
        preview = await sharp(content).resize({ width: 300, withoutEnlargement: true }).jpeg().toBuffer();
      } catch {
        fail(400, '無法讀取照片，請更換檔案');
      }
      await write(async (c) => {
        const [row] = await c.query('SELECT payload FROM public.mechanical_work_orders WHERE repair_id=$1 FOR UPDATE', [
          req.params.id,
        ]);
        if (
          !row ||
          !(
            ownsRepair(row.payload, req.authUser) ||
            String(row.payload.createdByAccount) === String(req.authUser.account)
          )
        )
          fail(403, '無法上傳至此案件');
        const added = await c.query(
          `INSERT INTO public.ops_files(id,kind,task_id,author,stage,mime,content,preview,captured_at)
        VALUES($1,'repair',$2,$3,$4,'image/jpeg',$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
          [id, req.params.id, req.authUser.account, stage, content, preview, capturedAt || null]
        );
        if (!added.length) {
          if (
            !(
              await c.query('SELECT id FROM public.ops_files WHERE id=$1 AND task_id=$2 AND author=$3', [
                id,
                req.params.id,
                req.authUser.account,
              ])
            ).length
          )
            fail(409, '附件識別碼重複');
          return;
        }
        await c.query(
          `INSERT INTO public.ops_events(kind,task_id,action,operator_name,occurred_at) VALUES('repair',$1,$2,$3,$4)`,
          [req.params.id, stage + '照片', req.authUser.username, Date.now()]
        );
      });
      res.json({ id });
    })
  );
  r.get(
    '/asset/:id',
    run(async (req, res) => {
      const id = req.params.id;
      const list = await read((c) =>
        c.query(
          `SELECT w.id, w.maintenance_payload::jsonb->>'title' AS title,w.maintenance_payload::jsonb->>'status' AS status FROM public.work_order_assets a JOIN public.mechanical_work_orders w ON w.maintenance_id=a.work_order_id WHERE a.asset_id=$1 AND ($3 OR coalesce(w.maintenance_payload::jsonb->>'assignedAccount',w.maintenance_payload::jsonb->>'assignedToId')=$4)
      UNION ALL SELECT id,payload->>'title',payload->>'status' FROM public.mechanical_work_orders WHERE repair_id IS NOT NULL AND payload->>'assetId'=$2 AND ($3 OR payload->>'assignedToId'=$4)
      UNION ALL SELECT id::text,payload->>'title',payload->>'status' FROM public.mechanical_work_orders WHERE manual_id IS NOT NULL AND payload->>'assetId'=$2 AND ($3 OR payload->>'assignedToId'=$4)`,
          [id, id, manage(req), String(req.authUser.account)]
        )
      );
      res.json(list);
    })
  );
  r.use((req, res, next) => (manage(req) ? next() : res.status(403).json({ message: '請使用主管或管理員帳號' })));
  r.get(
    '/master',
    run(async (req, res) => {
      const admin = editMaster(req);
      const data = await read((c) => directory(c, admin));
      res.json(
        admin ? { ...data, editable: true } : { facilities: data.facilities, assets: data.assets, editable: false }
      );
    })
  );
  r.post(
    '/master/:section',
    run(async (req, res) => {
      if (!editMaster(req)) fail(403, '只有管理員能修改主檔');
      await write((c) => saveEntry(c, req.params.section, req.body));
      res.json({ ok: true });
    })
  );
  r.get(
    '/report',
    run(async (req, res) => res.json(await read((c) => report(c, req.query))))
  );
  return r;
}
