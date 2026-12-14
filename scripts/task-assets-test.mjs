import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {decorateAssetTask,COBIE_SECTION} from '../src/taskAssets.js';

const asset=(id,name,floor,level)=>({id,name,floor,level_order:level,floor_category:'ABOVEGROUND',facility_id:'p7',category_id:'tower',category:'冷卻水塔',manufacturer:'maker',model_number:null,tag_number:name,description:'設備規格',property_memo:null});
const catalog={assets:[asset('1','CT-1','48F',48),asset('2','CT-2','15F',15)],rules:[{facility_id:'p7',task_title:'冷卻水塔清洗',category_id:'tower'}],explicit:[]};
test('a routine template keeps its selected equipment even when its title matches a broader rule',()=>{
  const task={id:'new',title:'冷卻水塔清洗',propertyId:'p7',routineAssetIds:['2'],hours:0.5};
  const result=decorateAssetTask(task,catalog);
  assert.deepEqual(result.assetIds,['2']);
  assert.equal(result.assetMatchSource,'explicit');
  assert.equal(result.hours,0.5);
});
test('batch job has multiple assets, floor-only location, preserves work order identity and schedule',()=>{
  const task={id:'job',title:'冷卻水塔清洗',propertyId:'p7',description:'原始工作說明',assignedAccount:101057,hours:4,startAt:123,mobileStatus:'todo'};
  const mapped=decorateAssetTask(task,catalog);
  assert.equal(mapped.equipment.length,2);assert.deepEqual(mapped.floorNames,['15F','48F']);assert.equal(mapped.unit,'15F、48F');
  for(const key of ['id','title','assignedAccount','hours','startAt','mobileStatus'])assert.equal(mapped[key],task[key]);
  assert.equal(mapped.description.split(COBIE_SECTION).length,2);
  assert.deepEqual(decorateAssetTask(mapped,catalog),mapped,'Repeated sync must not duplicate COBie content');
});
test('ambiguous/unmatched jobs remain untouched and explicit links select only requested assets',()=>{
  const unknown={id:'u',title:'電梯電力回升紀錄表',propertyId:'p7',description:'keep',unit:'共用機電設備'};
  assert.equal(decorateAssetTask(unknown,catalog),unknown);
  const explicit={...catalog,explicit:[{work_order_id:'u',asset_id:'2'}]};
  assert.deepEqual(decorateAssetTask(unknown,explicit).assetIds,['2']);
  assert.equal(decorateAssetTask({...unknown,propertyId:'different'},catalog).unit,'共用機電設備');
});
test('App hides estimated hours without removing actual duration or equipment specifications',()=>{
  const source=fs.readFileSync(new URL('../../../and/src/services/taskDisplay.js',import.meta.url),'utf8').replace('export ','')+'\nglobalThis.format=taskWorkDescription;';
  const context=vm.createContext({});vm.runInContext(source,context);
  assert.equal(context.format('週期：月｜需求人數：2 人｜每人作業時間：4 小時\n規格：380V／800KW\n實際處理：1小時30分'),'週期：月｜需求人數：2 人\n規格：380V／800KW\n實際處理：1小時30分');
});
