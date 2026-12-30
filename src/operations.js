import { randomUUID } from 'node:crypto';
import { repairError as fail } from './repairTasks.js';

const str = (v, n = 140) => {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || v.trim().length > n) fail(400, '資料格式或長度錯誤');
  return v.trim() || null;
};
const need = (v, n) => str(v, n) || fail(400, '請填寫必要欄位');
const day = (v) => (v ? need(v, 10) : null);
export async function directory(c, admin = false) {
  const output = {};
  const queries = {
    facilities:
      'SELECT id,external_code,name,district,owner_type,site_type,address,short_name,active,director,starts::text AS starts,ends::text AS ends,xmin::text AS rev FROM public.asset_facilities ORDER BY name',
    floors: 'SELECT id,facility_id,name FROM public.asset_floors ORDER BY level_order,name',
    spaces: 'SELECT id,facility_id,floor_id,display_name AS name FROM public.asset_spaces ORDER BY display_name',
    assets: 'SELECT id,facility_id,space_id,name,tag_number FROM public.assets WHERE active ORDER BY name',
    postings: admin
      ? 'SELECT id,account,facility_id,kind,department,duty,manager,starts::text AS starts,ends::text AS ends,xmin::text AS rev FROM public.ops_postings ORDER BY starts DESC'
      : `SELECT account,facility_id,kind FROM public.ops_postings WHERE (now() AT TIME ZONE 'Asia/Taipei')::date BETWEEN starts AND coalesce(ends,'infinity'::date)`,
    sops: 'SELECT * FROM public.ops_sops ' + (admin ? '' : 'WHERE active ') + 'ORDER BY published_at DESC',
  };
  if (admin) {
    queries.people = 'SELECT account,username AS name FROM public.users ORDER BY username';
    queries.links = 'SELECT * FROM public.ops_links ORDER BY modified_at DESC';
  }
  for (const [name, sql] of Object.entries(queries)) output[name] = await c.query(sql);
  if (!admin) {
    output.facilities = output.facilities.map(({ id, name, starts, ends, active }) => ({
      id,
      name,
      starts,
      ends,
      active,
    }));
  }
  return output;
}
export async function resolveLocation(c, b) {
  if (!b.facilityId) {
    if (b.floorId || b.spaceId || b.assetId) fail(400, '請選擇建物');
    return {};
  }
  const [place] = await c.query(
    `SELECT f.id AS "facilityId", f.name AS building,
    l.id AS "floorId", l.name AS "floorName", s.id AS "spaceId",s.display_name AS "spaceName",
    a.id AS "assetId",a.name AS "assetName"
    FROM public.asset_facilities f
    LEFT JOIN public.asset_floors l ON l.facility_id=f.id AND l.id=$2
    LEFT JOIN public.asset_spaces s ON s.facility_id=f.id AND s.floor_id=l.id AND s.id=$3
    LEFT JOIN public.assets a ON a.facility_id=f.id AND a.space_id=s.id AND a.id=$4 AND a.active
    WHERE f.id=$1 AND f.active AND (now() AT TIME ZONE 'Asia/Taipei')::date BETWEEN coalesce(f.starts,'-infinity') AND coalesce(f.ends,'infinity')`,
    [b.facilityId, b.floorId || null, b.spaceId || null, b.assetId || null]
  );
  if (!place || ['floorId', 'spaceId', 'assetId'].some((k) => b[k] && !place[k]))
    fail(409, '案場已停用或位置與設備不相符，請重新選擇');
  return place;
}
export async function saveEntry(c, section, b) {
  const site = str(b.facility_id),
    id = str(b.id),
    name = str(b.name);
  if (b.starts && b.ends && b.starts > b.ends) fail(400, '結束日不可早於開始日');
  if (section === 'facilities') {
    const args = [
      need(b.external_code),
      need(name),
      str(b.short_name),
      str(b.district),
      str(b.site_type),
      str(b.owner_type),
      str(b.address, 300),
      b.director || null,
      day(b.starts),
      day(b.ends),
      b.active !== false,
    ];
    if (!id)
      return c.query(
        `INSERT INTO public.asset_facilities(external_code,name,short_name,district,site_type,owner_type,address,director,starts,ends,active,id)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [...args, randomUUID()]
      );
    const rows = await c.query(
      `UPDATE public.asset_facilities SET external_code=$1,name=$2,short_name=$3,district=$4,site_type=$5,owner_type=$6,address=$7,director=$8,starts=$9,ends=$10,active=$11
     WHERE id=$12 AND xmin::text=$13 RETURNING id`,
      [...args, id, b.rev]
    );
    if (!rows.length) fail(409, '建物已異動，請重新整理');
    return;
  }
  if (section === 'floors' || section === 'spaces') {
    need(site);
    need(name);
    if (
      section === 'floors' &&
      (await c.query('SELECT id FROM public.asset_floors WHERE facility_id=$1 AND name=$2', [site, name])).length
    )
      fail(409, '同棟已有這個樓層');
    const [source] = await c.query(
      `INSERT INTO public.asset_imports(facility_id,source_file,source_sha256) VALUES($1,'Web 手動新增',encode(sha256(convert_to($2,'UTF8')),'hex')) RETURNING id`,
      [site, JSON.stringify({ section, site, name, floor: b.floor_id })]
    );
    if (section === 'floors')
      return c.query(
        "INSERT INTO public.asset_floors(facility_id,name,source_row,source_data,import_id) VALUES($1,$2,0,'{}',$3)",
        [site, name, source.id]
      );
    const rows = await c.query(
      `INSERT INTO public.asset_spaces(facility_id,floor_id,source_name,display_name,source_row,source_data,import_id)
      SELECT facility_id,id,name||' / '||$3,$3,0,'{}',$4 FROM public.asset_floors WHERE facility_id=$1 AND id=$2 RETURNING id`,
      [site, need(b.floor_id), name, source.id]
    );
    if (!rows.length) fail(400, '樓層與建物不符');
    return;
  }
  if (section === 'postings') {
    need(site);
    need(b.starts);
    need(b.kind);
    if (!b.account || String(b.manager) === String(b.account)) fail(400, '請確認派駐人員與主管');
    const args = [
      site,
      b.account,
      b.kind,
      b.starts,
      day(b.ends),
      str(b.duty),
      str(b.department),
      b.manager || null,
      id,
    ];
    const overlaps = await c.query(
      `SELECT 1 FROM public.ops_postings WHERE account=$2 AND id IS DISTINCT FROM $6::uuid
      AND (facility_id=$1 OR (kind='主要' AND $3='主要'))
      AND daterange(starts,ends,'[]') && daterange($4,$5,'[]')`,
      [...args.slice(0, 5), id]
    );
    if (overlaps.length) fail(409, '同棟派駐或主要派駐期間重疊');
    if (!id)
      return c.query(
        'INSERT INTO public.ops_postings(facility_id,account,kind,starts,ends,duty,department,manager) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        args.slice(0, 8)
      );
    if (
      !(
        await c.query(
          'UPDATE public.ops_postings SET facility_id=$1,account=$2,kind=$3,starts=$4,ends=$5,duty=$6,department=$7,manager=$8 WHERE id=$9 AND xmin::text=$10 RETURNING id',
          [...args, b.rev]
        )
      ).length
    )
      fail(409, '派駐已異動，請重新整理');
    return;
  }
  if (section === 'links') {
    if (id) return c.query('UPDATE public.ops_links SET active=false,modified_at=now() WHERE id=$1', [id]);
    const entity = need(b.entity),
      local = need(b.local_id);
    const stores = {
      建物: 'asset_facilities WHERE id',
      人員: 'users WHERE account',
      設備: 'assets WHERE id',
      工單: 'mechanical_work_orders WHERE maintenance_id',
      叫修: 'mechanical_work_orders WHERE repair_id',
      緊急事件: 'mechanical_work_orders WHERE emergency_id',
      手動通報: 'mechanical_work_orders WHERE manual_id',
      SOP: 'ops_sops WHERE id',
    };
    if (!Object.hasOwn(stores, entity)) fail(400, '無效的資料類型');
    if (
      !(
        await c.query(
          `SELECT 1 FROM public.${stores[entity]}::text=$1`,
          [local]
        )
      ).length
    )
      fail(400, '找不到對應的本機資料');
    return c.query('INSERT INTO public.ops_links(entity,local_id,origin,external_id) VALUES($1,$2,$3,$4)', [
      need(b.entity),
      need(b.local_id),
      need(b.origin),
      need(b.external_id),
    ]);
  }
  if (section === 'sops') {
    if (id) return c.query('UPDATE public.ops_sops SET active=false WHERE id=$1', [id]);
    const url = need(b.url, 1800);
    if (!URL.canParse(url) || new URL(url).protocol !== 'https:') fail(400, '文件需使用 HTTPS 連結');
    if (
      b.asset_id &&
      !(await c.query('SELECT 1 FROM public.assets WHERE id=$1 AND facility_id=$2 AND active', [b.asset_id, site]))
        .length
    )
      fail(400, '設備與建物不符');
    const scope = [need(b.code), site, b.asset_id || null, str(b.category)];
    await c.query(
      'UPDATE public.ops_sops SET active=false WHERE code=$1 AND facility_id IS NOT DISTINCT FROM $2 AND asset_id IS NOT DISTINCT FROM $3 AND category IS NOT DISTINCT FROM $4 AND active',
      scope
    );
    return c.query(
      'INSERT INTO public.ops_sops(code,facility_id,asset_id,category,title,version,url) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [...scope, need(b.title), need(b.version), url]
    );
  }
  fail(404, '找不到主檔');
}
