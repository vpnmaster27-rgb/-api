import fs from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { withDispatchTransaction,shutdown } from '../src/db.js';
import { loadAssetCatalog,decorateAssetTask,persistTaskAssets } from '../src/taskAssets.js';
import { taipeiDateKey,taskDeadlineAt } from '../src/taskDates.js';

const text=value=>value==null?null:String(value).trim()||null;
const numeric=value=>value==null||value===''?null:Number(value);
const key=(...parts)=>JSON.stringify(parts.map(text));
const taskState=t=>JSON.stringify([t.id,t.title,t.status,t.mobileStatus,t.technicianId,t.assignedTo,t.assignedAccount,t.assignedSupervisor,t.assignmentSource,t.requiredPeople,t.hours,t.startAt,t.dueAt,t.mobileDispatchDate,t.autoAssignment]);
const rules=[['冷卻水泵','冷卻水泵'],['冷卻水塔清洗','冷卻水塔'],['發電機保養','發電機設備'],['發電機檢查','發電機設備']];
try{
  const source=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
  const {Floor,Space,AssetCategory,AssetModel,Asset}=source.sheets;
  assert.equal(Floor.length,60);assert.equal(Space.length,60);assert.equal(Asset.length,196);
  const floorNames=new Set(Floor.map(r=>text(r.Name))),spaceNames=new Set(Space.map(r=>text(r.Name))),categoryNames=new Set(AssetCategory.map(r=>text(r.Name)));
  assert.equal(floorNames.size,Floor.length);assert.equal(spaceNames.size,Space.length);
  for(const r of Space)assert(floorNames.has(text(r.FloorName)),'Unresolved floor');
  for(const r of Asset){assert(spaceNames.has(text(r.Space)),'Unresolved space');assert(categoryNames.has(text(r.Category)),'Unresolved category');}
  if(!process.argv.includes('--apply')){
    console.log(JSON.stringify({preview:true,floors:Floor.length,spaces:Space.length,assets:Asset.length,categories:AssetCategory.length,models:AssetModel.length,rules}));
  }else{
    const summary=await withDispatchTransaction(async conn=>{
      const [manager]=await conn.query('SELECT id,account,username,supervisor FROM public.users WHERE account=115070');
      assert(manager?.supervisor,'Target supervisor not found');
      const before=(await conn.query('SELECT id,maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id IS NOT NULL FOR UPDATE')).map(r=>JSON.parse(r.payload));
      const oldStates=new Map(before.map(t=>[t.id,taskState(t)]));
      await conn.query("INSERT INTO public.asset_facilities(id,external_code,name) VALUES('p7','L126','摩天大樓') ON CONFLICT(id) DO UPDATE SET external_code=EXCLUDED.external_code,name=EXCLUDED.name");
      await conn.query(fs.readFileSync(new URL('../sql/maintenance-master.sql',import.meta.url),'utf8'));
      const [batch]=await conn.query(`INSERT INTO public.asset_imports(facility_id,source_file,source_sha256) VALUES('p7',$1,$2)
        ON CONFLICT(facility_id,source_sha256) DO UPDATE SET source_file=EXCLUDED.source_file RETURNING id`,[source.sourceFile,source.sha256]);
      const floors=new Map(),spaces=new Map(),categories=new Map(),models=new Map();
      for(const r of Floor){
        const [row]=await conn.query(`INSERT INTO public.asset_floors(facility_id,name,category,level_order,mezzanine_order,source_row,source_data,import_id)
          VALUES('p7',$1,$2,$3,$4,$5,$6::jsonb,$7) ON CONFLICT(facility_id,name) DO UPDATE SET category=EXCLUDED.category,level_order=EXCLUDED.level_order,mezzanine_order=EXCLUDED.mezzanine_order,source_row=EXCLUDED.source_row,source_data=EXCLUDED.source_data,import_id=EXCLUDED.import_id RETURNING id`,
        [text(r.Name),text(r.Category),numeric(r.LevelOrder),numeric(r.MezzanineOrder),r.sourceRow,JSON.stringify(r),batch.id]);floors.set(text(r.Name),row.id);
      }
      for(const r of Space){
        const [row]=await conn.query(`INSERT INTO public.asset_spaces(facility_id,floor_id,source_name,display_name,category,source_row,source_data,import_id)
          VALUES('p7',$1,$2,$3,$4,$5,$6::jsonb,$7) ON CONFLICT(facility_id,source_name) DO UPDATE SET floor_id=EXCLUDED.floor_id,display_name=EXCLUDED.display_name,category=EXCLUDED.category,source_row=EXCLUDED.source_row,source_data=EXCLUDED.source_data,import_id=EXCLUDED.import_id RETURNING id`,
        [floors.get(text(r.FloorName)),text(r.Name),text(r.FloorName),text(r.Category),r.sourceRow,JSON.stringify(r),batch.id]);spaces.set(text(r.Name),row.id);
      }
      for(const r of AssetCategory){
        const [row]=await conn.query(`INSERT INTO public.asset_categories(facility_id,name,description,source_data,import_id) VALUES('p7',$1,$2,$3::jsonb,$4)
          ON CONFLICT(facility_id,name) DO UPDATE SET description=EXCLUDED.description,source_data=EXCLUDED.source_data,import_id=EXCLUDED.import_id RETURNING id`,[text(r.Name),text(r.Description),JSON.stringify(r),batch.id]);categories.set(text(r.Name),row.id);
      }
      for(const r of AssetModel){
        const [row]=await conn.query(`INSERT INTO public.asset_models(facility_id,category_id,manufacturer,model_number,description,source_row,source_data,import_id)
          VALUES('p7',$1,$2,$3,$4,$5,$6::jsonb,$7) ON CONFLICT(facility_id,manufacturer,model_number) DO UPDATE SET category_id=EXCLUDED.category_id,description=EXCLUDED.description,source_row=EXCLUDED.source_row,source_data=EXCLUDED.source_data,import_id=EXCLUDED.import_id RETURNING id`,
        [categories.get(text(r.Category)),text(r.Manufacturer),text(r.ModelNumber),text(r.Description),r.sourceRow,JSON.stringify(r),batch.id]);models.set(key(r.Manufacturer,r.ModelNumber),row.id);
      }
      const sourceKeys=new Set();
      for(const r of Asset){
        const sourceKey=createHash('sha256').update(key('p7',r.Space,r.Category,r.Name,r.TagNumber)).digest('hex');
        assert(!sourceKeys.has(sourceKey),'Duplicate composite asset key');sourceKeys.add(sourceKey);
        await conn.query(`INSERT INTO public.assets(facility_id,source_key,name,space_id,category_id,model_id,manufacturer,model_number,tag_number,serial_number,property_number,description,property_memo,source_row,source_data,import_id)
          VALUES('p7',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) ON CONFLICT(facility_id,source_key) DO UPDATE SET name=EXCLUDED.name,space_id=EXCLUDED.space_id,category_id=EXCLUDED.category_id,model_id=EXCLUDED.model_id,manufacturer=EXCLUDED.manufacturer,model_number=EXCLUDED.model_number,tag_number=EXCLUDED.tag_number,serial_number=EXCLUDED.serial_number,property_number=EXCLUDED.property_number,description=EXCLUDED.description,property_memo=EXCLUDED.property_memo,source_row=EXCLUDED.source_row,source_data=EXCLUDED.source_data,import_id=EXCLUDED.import_id`,
        [sourceKey,text(r.Name),spaces.get(text(r.Space)),categories.get(text(r.Category)),models.get(key(r.Manufacturer,r.ModelNumber))||null,text(r.Manufacturer),text(r.ModelNumber),text(r.TagNumber),text(r.SerialNumber),text(r.PropertyNumber),text(r.Description),text(r.PropertyMemo),r.sourceRow,JSON.stringify(r),batch.id]);
      }
      for(const [title,category]of rules)await conn.query(`INSERT INTO public.maintenance_asset_rules(facility_id,task_title,category_id) VALUES('p7',$1,$2)
        ON CONFLICT(facility_id,task_title) DO UPDATE SET category_id=EXCLUDED.category_id,enabled=true`,[title,categories.get(category)]);
      const catalog=await loadAssetCatalog(conn);
      const byTitle={};
      for(const task of before){
        const decorated=decorateAssetTask(task,catalog);
        if(decorated===task)continue;
        await persistTaskAssets(conn,task,catalog);
        assert.equal(taskState(decorated),oldStates.get(task.id),'Dispatch/timing state changed');
        byTitle[task.title]=(byTitle[task.title]||0)+1;
      }
      const split=catalog.assets.filter(a=>a.category==='分離式空調主機'&&/^分離式空調主機-0000[1-7]$/.test(a.name));
      assert.equal(split.length,7,'Expected exactly split AC assets 1–7');
      const today=taipeiDateKey(),startAt=Date.parse(`${today}T09:00:00+08:00`),testId='test-cobie-split-ac-115070';
      const testTask={id:testId,no:'TEST-COBIE-AC-115070',title:'分離式空調主機保養維護',propertyId:'p7',propertyName:'摩天大樓',category:'hvac',
        status:'progress',mobileStatus:'todo',technicianId:Number(manager.id),technicianName:manager.username,assignedTo:manager.username,assignedToId:115070,assignedAccount:115070,assignedSupervisor:true,assignmentSource:'manual',
        requiredPeople:1,createdAt:Date.now(),startAt,dueAt:taskDeadlineAt({startAt}),mobileDispatchDate:today,isTest:true,reportedBy:'COBie設備測試',
        description:'分離式空調主機保養維護測試。\n作業對象：COBie 分離式空調主機第 1～7 號，共 7 台。\n請依設備逐台進行檢查、清潔與保養，完成後記錄處理結果。',
        timeline:[{time:Date.now(),text:`建立 COBie 設備測試任務，指定 ${manager.username}（115070）`} ]};
      await conn.query('INSERT INTO public.mechanical_work_orders(maintenance_id,maintenance_payload,maintenance_updated_at) VALUES($1,$2,$3) ON CONFLICT(maintenance_id) DO NOTHING',[testId,JSON.stringify(testTask),Date.now()]);
      await conn.query(`INSERT INTO public.work_order_assets(work_order_id,asset_id,match_source) SELECT $1,id,'explicit' FROM public.assets WHERE id=ANY($2::uuid[])
        ON CONFLICT(work_order_id,asset_id) DO UPDATE SET match_source='explicit'`,[testId,split.map(a=>a.id)]);
      const fresh=await loadAssetCatalog(conn);
      const [current]=await conn.query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id=$1',[testId]);
      const test=await persistTaskAssets(conn,JSON.parse(current.payload),fresh);
      assert.equal(test.equipment.length,7);assert.equal(test.assignedAccount,115070);assert.equal(test.mobileStatus,'todo');
      console.log(JSON.stringify({imported:true,sourceFile:source.sourceFile,floors:Floor.length,spaces:Space.length,categories:AssetCategory.length,models:AssetModel.length,assets:Asset.length,matchedTasks:byTitle,test:{id:test.id,title:test.title,assignedTo:test.assignedTo,account:test.assignedAccount,status:test.mobileStatus,floors:test.floorNames,equipment:test.equipment.map(a=>({name:a.name,floor:a.floor,manufacturer:a.manufacturer,model:a.modelNumber}))}}));
      return true;
    });
    assert(summary);
  }
}finally{await shutdown();}
