import {readCache} from './readCache.js';
export const COBIE_SECTION='【COBie設備與樓層】';

async function loadEquipment(conn) {
  const assets=await conn.query(`SELECT a.id,a.facility_id,a.name,a.manufacturer,a.model_number,a.tag_number,a.description,a.property_memo,
    c.id AS category_id,c.name AS category,f.name AS floor,f.level_order,f.category AS floor_category
    FROM public.assets a JOIN public.asset_categories c ON c.id=a.category_id
    JOIN public.asset_spaces s ON s.id=a.space_id JOIN public.asset_floors f ON f.id=s.floor_id WHERE a.active=true`);
  const rules=await conn.query('SELECT facility_id,task_title,category_id FROM public.maintenance_asset_rules WHERE enabled=true');
  return {assets,rules};
}

function loadLinks(conn) {
  return conn.query("SELECT work_order_id,asset_id FROM public.work_order_assets WHERE match_source='explicit'");
}

// Updating work-order links must not reload every COBie asset.
export async function loadAssetCatalog(conn) {
  const equipment=await loadEquipment(conn);
  return {...equipment,explicit:await loadLinks(conn)};
}

export async function readAssetCatalog(conn) {
  const equipment=await readCache.value(conn,'equipment',
    ['assets','asset_categories','asset_spaces','asset_floors','maintenance_asset_rules'],()=>loadEquipment(conn));
  const explicit=await readCache.value(conn,'asset-links',['work_order_assets'],()=>loadLinks(conn));
  return {...equipment,explicit};
}

function floorOrder(asset) {
  const level=Number(asset.level_order)||0;
  return asset.floor_category==='UNDERGROUND'?-Math.abs(level):level;
}

const equipmentNameOrder=new Intl.Collator('zh-Hant',{numeric:true});

export function decorateAssetTask(task,catalog,linksByOrder) {
  const facility=task.propertyId;
  const direct=linksByOrder ? linksByOrder.get(String(task.id)) || []
    : catalog.explicit.filter(link=>link.work_order_id===String(task.id));
  const rule=!Array.isArray(task.routineAssetIds)&&catalog.rules.find(r=>r.facility_id===facility&&r.task_title===task.title);
  const ids=new Set(task.routineAssetIds || direct.map(link=>link.asset_id));
  const selection=catalog.assets.filter(a=>a.facility_id===facility&&(ids.size?ids.has(a.id):rule&&a.category_id===rule.category_id))
    .sort((a,b)=>equipmentNameOrder.compare(a.name,b.name)||floorOrder(a)-floorOrder(b));
  if(!selection.length)return task;
  const floors=[...new Set(selection.slice().sort((a,b)=>floorOrder(a)-floorOrder(b)).map(a=>a.floor))];
  const base=String(task.description||'').split(COBIE_SECTION)[0].trimEnd();
  const lines=selection.map((a,i)=>{
    const details=[`${i+1}. ${a.name}`,`樓層：${a.floor}`,`類別：${a.category}`];
    if(a.manufacturer)details.push(`製造商：${a.manufacturer}`);
    if(a.model_number)details.push(`型號：${a.model_number}`);
    if(a.tag_number)details.push(`TAG：${a.tag_number}`);
    if(a.description)details.push(`規格／備註：${a.description}`);
    if(a.property_memo)details.push(`財產備註：${a.property_memo}`);
    return details.join('\n');
  });
  return {...task,assetIds:selection.map(a=>a.id),floorNames:floors,locationDisplay:floors.join('、'),unit:floors.join('、'),
    assetMatchSource:ids.size?'explicit':'rule',
    equipment:selection.map(a=>({id:a.id,name:a.name,floor:a.floor,category:a.category,manufacturer:a.manufacturer,modelNumber:a.model_number,tagNumber:a.tag_number,description:a.description,propertyMemo:a.property_memo})),
    description:`${base}\n\n${COBIE_SECTION}\n作業樓層：${floors.join('、')}\n設備數量：${selection.length} 台\n\n${lines.join('\n\n')}`.trim()};
}

export async function hydrateAssetTasks(conn,tasks,catalog) {
  if(!tasks.length)return [];
  const data=catalog||await readAssetCatalog(conn);
  // Keep this index local to one revision. Writes still use the transaction's catalog.
  const linksByOrder=new Map();
  for(const link of data.explicit){
    if(!linksByOrder.has(link.work_order_id))linksByOrder.set(link.work_order_id,[]);
    linksByOrder.get(link.work_order_id).push(link);
  }
  return tasks.map(task=>decorateAssetTask(task,data,linksByOrder));
}

// Called only after work order insertion, so the FK is always valid.
export async function persistTaskAssets(conn,task,catalog) {
  if(Array.isArray(task.routineAssetIds)&&!task.routineAssetIds.length) {
    await conn.query('DELETE FROM public.work_order_assets WHERE work_order_id=$1',[String(task.id)]);
    return task;
  }
  const data=catalog||await loadAssetCatalog(conn);
  const decorated=decorateAssetTask(task,data);
  if(decorated===task)return task;
  if(task.routineAssetIds?.length) {
    await conn.query('DELETE FROM public.work_order_assets WHERE work_order_id=$1 AND NOT (asset_id=ANY($2::uuid[]))',[String(task.id),decorated.assetIds]);
    await conn.query(`INSERT INTO public.work_order_assets(work_order_id,asset_id,match_source)
      SELECT $1,unnest($2::uuid[]),'explicit' ON CONFLICT(work_order_id,asset_id) DO UPDATE SET match_source='explicit'`,[String(task.id),decorated.assetIds]);
  }
  if(decorated.assetMatchSource==='rule') {
    await conn.query("DELETE FROM public.work_order_assets WHERE work_order_id=$1 AND match_source='rule'",[String(task.id)]);
    await conn.query(`INSERT INTO public.work_order_assets(work_order_id,asset_id,match_source)
      SELECT $1,id,'rule' FROM public.assets WHERE id=ANY($2::uuid[]) ON CONFLICT(work_order_id,asset_id) DO NOTHING`,[String(task.id),decorated.assetIds]);
  }
  await conn.query('UPDATE public.mechanical_work_orders SET maintenance_payload=$1,maintenance_updated_at=$2 WHERE maintenance_id=$3',[JSON.stringify(decorated),Date.now(),String(task.id)]);
  return decorated;
}
