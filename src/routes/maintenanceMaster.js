import {blankForm,parseFile,importForms,loadForms} from '../routineForms.js';
import { Router, raw } from 'express';
import { withDb, withDispatchTransaction } from '../db.js';

import {readCache} from '../readCache.js';

// Only these sections have revision triggers. Always fetch untracked sections.
const trackedTables = new Set(['assets','asset_categories','asset_spaces','asset_floors']);
const sections = {
  facilities: ['asset_facilities', {name:'大樓名稱', external_code:'大樓代碼'}],
  floors: ['asset_floors', {name:'樓層名稱', category:'樓層類別', level_order:'樓層順序', mezzanine_order:'夾層順序'}],
  spaces: ['asset_spaces', {source_name:'空間名稱', display_name:'顯示名稱', floor_id:'所屬樓層', category:'空間類別'}],
  categories: ['asset_categories', {name:'設備類別', description:'說明'}],
  models: ['asset_models', {manufacturer:'製造商', model_number:'型號', category_id:'設備類別', description:'說明'}],
  assets: ['assets', {name:'設備名稱', maintenance_minutes:'單台保養時間（分鐘）', space_id:'所在空間', category_id:'設備類別', model_id:'設備型號', manufacturer:'製造商', model_number:'型號文字', tag_number:'標籤編號', serial_number:'序號', property_number:'財產編號', description:'設備說明', property_memo:'財產備註'}],
};
const mappedKeys = {
  floors:['Name','Category','LevelOrder','MezzanineOrder'],
  spaces:['Name','FloorName','Category'], categories:['Name','Description'],
  models:['Manufacturer','ModelNumber','Description','Category'],
  assets:['Name','Space','Manufacturer','ModelNumber','Category','Description','TagNumber','SerialNumber','PropertyNumber','PropertyMemo'],
};
const relations = {space_id:'asset_spaces', category_id:'asset_categories', model_id:'asset_models', floor_id:'asset_floors'};
const required = new Set(['name','external_code','source_name','display_name','floor_id','space_id']);
const uuid = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
const problem = (message,status=400) => Object.assign(new Error(message), {status});

function extraFields(section, source) {
  return Object.fromEntries(Object.entries(source || {}).filter(([key]) =>
    key && key !== 'sourceRow' && !mappedKeys[section]?.includes(key)));
}

export async function listRoutines(conn) {
  const rows=await conn.query(`SELECT t.id,t.name,t.facility_id AS "facilityId", f.name AS "facilityName",t.cycle,t.people,t.source,
      ids."assetIds", ids.missing, t.legacy_minutes AS "legacyMinutes",
      t.xmin::text AS revision,t.dispatch_time AS "dispatchTime",t.manual_minutes AS "manualMinutes",
      t.edited,(t.explicit_assets OR t.legacy_minutes IS NULL) AS "explicitAssets",
      COALESCE(t.manual_minutes,CASE WHEN cardinality(ids."assetIds")>0 AND ids.missing=0 THEN ids.minutes ELSE t.legacy_minutes END) AS minutes
    FROM public.routine_templates t JOIN public.asset_facilities f ON f.id=t.facility_id
    CROSS JOIN LATERAL (
      SELECT COALESCE(array_agg(a.id ORDER BY a.name,a.id),'{}') AS "assetIds",
        count(*) FILTER (WHERE a.maintenance_minutes IS NULL OR NOT a.active)::int AS missing,
        sum(a.maintenance_minutes)::double precision AS minutes
      FROM public.assets a WHERE a.facility_id=t.facility_id AND (
        EXISTS (SELECT 1 FROM public.routine_template_assets l WHERE l.template_id=t.id AND l.asset_id=a.id)
        OR (NOT t.explicit_assets AND t.legacy_minutes IS NOT NULL AND a.active AND EXISTS (
          SELECT 1 FROM public.maintenance_asset_rules r WHERE r.facility_id=t.facility_id
          AND r.enabled AND r.task_title=t.name AND r.category_id=a.category_id)))
    ) ids ORDER BY array_position(ARRAY['日','週','月','季','半年','年'],t.cycle),t.name`);
  return loadForms(conn,rows);
}

export function createMaintenanceRouter(read=withDb, write=withDispatchTransaction) {
  const router=Router();
  const run=handler=>async(req,res,next)=>{
    try { await handler(req,res); }
    catch(error) {
      if(error.code==='23505') return res.status(409).json({message:'名稱或識別資料已存在'});
      if(error.code==='42P01'||error.code==='42703') return res.status(503).json({message:'主檔尚未初始化，請先執行主檔資料庫更新。'});
      if(error.status) return res.status(error.status).json({message:error.message,errors:error.errors});
      next(error);
    }
  };
  router.get('/forms/template',run(async(_req,res)=>{
    res.attachment('例行任務表單.xlsx').send(await blankForm());
  }));
  router.post('/forms/:action',raw({type:'application/octet-stream',limit:'4mb'}),run(async(req,res)=>{
    const {action}=req.params;
    if(!['preview','import'].includes(action))throw problem('無效的匯入操作');
    const parsed=await parseFile(req.body);
    const preview=action==='preview';
    const result=await (preview?read:write)(conn=>importForms(conn,req.query.facility,parsed,listRoutines,preview?undefined:req.query.token||''));
    res.json(result);
  }));
  router.get('/routines',run(async(_req,res)=>res.json(await read(listRoutines))));
  router.get('/catalog',run(async(_req,res)=>{
    const catalog={};
    await read(async conn=>{
      for(const [section,[table,fields]] of Object.entries(sections)) {
        const facility=section==='facilities'?'id AS facility_id':'facility_id,source_data';
        const load=()=>conn.query(`SELECT id,${facility},xmin::text AS revision,${Object.keys(fields).join(',')}
          ${section==='assets'?',active':''} FROM public.${table} ORDER BY ${Object.keys(fields)[0]},id`);
        const rows=trackedTables.has(table)
          ? await readCache.value(conn,'master:'+table,[table],load)
          : await load();
        catalog[section]={fields,rows:rows.map(({source_data,...row})=>({...row,extra:extraFields(section,source_data)}))};
      }
    });
    res.json(catalog);
  }));
  router.patch('/catalog/:section/:id',run(async(req,res)=>{
    const {section,id}=req.params;
    if(!Object.hasOwn(sections,section)) throw problem('找不到主檔種類',404);
    if(section!=='facilities'&&!uuid.test(id)) throw problem('主檔編號無效');
    const [table,fields]=sections[section];
    const {changes,extra={},revision}=req.body||{};
    if(!changes||typeof changes!=='object'||Array.isArray(changes)||!extra||typeof extra!=='object'||Array.isArray(extra)) throw problem('修改內容格式錯誤');
    await write(async conn=>{
      const [row]=await conn.query(`SELECT *,xmin::text AS revision FROM public.${table} WHERE id=$1 FOR UPDATE`,[id]);
      if(!row) throw problem('找不到這筆主檔',404);
      if(revision!==row.revision) throw problem('此筆資料已更新，請重新載入後編輯',409);
      const values=[], assignments=[];
      function set(key,value) { values.push(value); assignments.push(key+'=$'+values.length); }
      for(const [key,raw] of Object.entries(changes)) {
        if(!Object.hasOwn(fields,key)) throw problem('無效欄位');
        const value=raw==null?'':String(raw).trim();
        if(!value&&(required.has(key)||(section==='assets'&&key==='category_id')||
          (section==='models'&&['manufacturer','model_number'].includes(key)))) throw problem(fields[key]+'為必填');
        if(key==='maintenance_minutes'&&value&&(!/^\d+$/.test(value)||Number(value)<1||Number(value)>2147483647)) throw problem('保養時間須為正整數分鐘');
        if(key==='maintenance_minutes'&&!value&&(await conn.query('SELECT 1 FROM public.routine_template_assets WHERE asset_id=$1 LIMIT 1',[id])).length)
          throw problem('此設備已用於例行任務，請填寫有效的保養分鐘。');
        if(['level_order','mezzanine_order'].includes(key)&&value&&!Number.isFinite(Number(value))) throw problem('樓層順序須為數字');
        if(Object.hasOwn(relations,key)&&value) {
          if(!uuid.test(value)||!(await conn.query(`SELECT id FROM public.${relations[key]} WHERE id=$1 AND facility_id=$2`,[value,row.facility_id])).length)
            throw problem('請選擇同棟大樓的資料');
        }
        set(key,value||null);
      }
      if(Object.keys(extra).length) {
        const allowed=extraFields(section,row.source_data);
        for(const [key,value] of Object.entries(extra)) {
          if(!Object.hasOwn(allowed,key)||!(typeof value==='string'||value===null)) throw problem('無效的 COBie 欄位');
        }
        values.push(JSON.stringify(extra));
        assignments.push('source_data=source_data || $'+values.length+'::jsonb');
      }
      if(assignments.length) {
        values.push(id);
        await conn.query(`UPDATE public.${table} SET ${assignments.join(',')} WHERE id=$${values.length}`,values);
        await conn.query('INSERT INTO public.maintenance_master_changes(section,record_id,changed_fields) VALUES($1,$2,$3)',
          [section,id,[...Object.keys(changes),...Object.keys(extra)]]);
      }
    });
    res.status(204).end();
  }));
  const saveRoutine=run(async(req,res)=>{
    const {name,cycle,people,assetIds,facilityId,dispatchTime='08:00',manualMinutes=null,revision}=req.body||{};
    const editing=req.method==='PATCH';
    if(editing&&!uuid.test(req.params.id)) throw problem('任務編號錯誤');
    if(typeof dispatchTime!=='string'||!/^([01]\d|2[0-3]):(00|30)$/.test(dispatchTime)) throw problem('發佈時間須為整點或半點');
    if(manualMinutes!=null&&(!Number.isSafeInteger(manualMinutes)||manualMinutes<1||manualMinutes>2147483647)) throw problem('預估時間須為正整數分鐘');
    if(typeof name!=='string'||!name.trim()||name.trim().length>120) throw problem('請輸入 1～120 字的名稱');
    if(!['日','週','月','季','半年','年'].includes(cycle)||!Number.isSafeInteger(people)||people<1||people>2147483647) throw problem('請確認週期與所需人數');
    if(!Array.isArray(assetIds)||assetIds.some(id=>typeof id!=='string'||!uuid.test(id))||
      new Set(assetIds).size!==assetIds.length||typeof facilityId!=='string') throw problem('請選擇同一棟大樓的設備，每台限選一次');
    const result=await write(async conn=>{
      const old=editing?(await listRoutines(conn)).find(r=>r.id===req.params.id&&r.facilityId===facilityId):null;
      if(editing&&!old) throw problem('查無此例行任務',404);
      if(editing&&old.revision!==revision) throw problem('任務已被修改，請重新整理後再編輯',409);
      const assets=await conn.query('SELECT name,maintenance_minutes FROM public.assets WHERE facility_id=$1 AND active AND id=ANY($2::uuid[]) FOR SHARE',[facilityId,assetIds]);
      if(assets.length!==assetIds.length) throw problem('部分設備已停用或不屬於該大樓');
      const missing=assets.filter(asset=>!asset.maintenance_minutes);
      if(manualMinutes==null&&old?.legacyMinutes==null) {
        if(!assets.length) throw problem('請選擇設備或填寫預估時間');
        if(missing.length) throw problem('請先填寫保養時間或手動設定預估時間：'+missing.map(a=>a.name).join('、'));
      }
      const changedAssets=!old||old.assetIds.length!==assetIds.length||old.assetIds.some(id=>!assetIds.includes(id));
      const fields={name:name.trim(),cycle,people,dispatchTime,manualMinutes};
      const changed=Object.keys(fields).filter(k=>!old||old[k]!==fields[k]);
      if(changedAssets)changed.push('assetIds');
      if(!changed.length)return {id:old.id,formRemoved:false};
      if((old?.form?.version??null)!==(req.body.formVersion??null))throw problem('表單已變更，請重新整理後再編輯',409);
      const replaceLinks=changedAssets||old.name!==name.trim();
      const values=[facilityId,name.trim(),cycle,people,dispatchTime,manualMinutes];
      const [template]=editing
        ? await conn.query(`UPDATE public.routine_templates SET name=$2,cycle=$3,people=$4,dispatch_time=$5,manual_minutes=$6,
            explicit_assets=explicit_assets OR $7,edited=true WHERE facility_id=$1 AND id=$8 AND xmin::text=$9 RETURNING id`,
            [...values,replaceLinks,old.id,revision])
        : await conn.query(`INSERT INTO public.routine_templates(facility_id,name,cycle,people,dispatch_time,manual_minutes,explicit_assets)
            VALUES($1,$2,$3,$4,$5,$6,true) RETURNING id`,values);
      if(!template) throw problem('任務已被修改，請重新整理後再編輯',409);
      if(replaceLinks) {
        if(editing) await conn.query('DELETE FROM public.routine_template_assets WHERE template_id=$1',[template.id]);
        await conn.query('INSERT INTO public.routine_template_assets(template_id,asset_id) SELECT $1, unnest($2::uuid[])',[template.id,assetIds]);
      }
      // Bind older open orders before losing their name-based match on rename.
      if(old && old.name!==fields.name)await conn.query(`UPDATE public.mechanical_work_orders
        SET maintenance_payload=jsonb_set(maintenance_payload::jsonb,'{routineTemplateId}',to_jsonb($3::text))::text,maintenance_updated_at=$4
        WHERE maintenance_id IS NOT NULL AND coalesce(maintenance_payload::jsonb->>'routineFacilityId',maintenance_payload::jsonb->>'propertyId',maintenance_payload::jsonb->>'facilityId')=$1
        AND maintenance_payload::jsonb->>'title'=$2 AND maintenance_payload::jsonb->>'routineTemplateId' IS NULL
        AND maintenance_payload::jsonb->>'status' IS DISTINCT FROM 'done' AND maintenance_payload::jsonb->>'mobileStatus' IS DISTINCT FROM 'done'`,[facilityId,old.name,template.id,Date.now()]);
      await conn.query("INSERT INTO public.maintenance_master_changes(section,record_id,changed_fields) VALUES('routines',$1,$2::text[])",[template.id,changed]);
      return {id:template.id,formRemoved:false};
    });
    res.status(editing?200:201).json(result);
  });
  router.post('/routines',saveRoutine);
  router.patch('/routines/:id',saveRoutine);
  return router;
}

