import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {Script} from 'node:vm';
const root=fileURLToPath(new URL('../',import.meta.url));
const staged=process.argv.includes('--staged');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024});
const read=file=>(staged?git('show',':'+file):readFileSync(resolve(root,file),'utf8')).replaceAll('\r\n','\n');
const hash=text=>createHash('sha256').update(text).digest('hex');
const {files}=JSON.parse(read('site/release.json'));
const website={};
for(const [file,digest] of Object.entries(files)){
  if(!/^[\p{L}\d._/-]+$/u.test(file)||file.includes('..'))throw Error('網站清單路徑錯誤');
  const text=read('site/'+file);
  if(hash(text)!==digest)throw Error('網站內容與發布清單不一致 '+file);
  if(file.endsWith('.js'))new Script(text,{filename:file});
  website[file]=text;
}
for(const entry of ['index.html','自動化規則.html','sensor-demo.html']){
  for(const m of website[entry].matchAll(/(?:src|href)="\.\/([^"?]+\.(?:css|js))/g)){
    if(!website[m[1]])throw Error('缺少 '+m[1]);
  }
}
for(const [file,marker] of [['app.js','/api/web/repairs'],['operations.js','name="month"'],['maintenance-master.js','匯入表單'],['emergency-panel.js','emergencies']]){
  if(!website[file]?.includes(marker))throw Error('功能檢查失敗 '+file);
}
for(const [file,marker] of [['tasks','/tasks/app'],['repairs','/web/repairs'],['users','/users/app'],['auth','/password/change']]){
  if(!read('src/routes/'+file+'.js').includes(marker))throw Error('缺少 API '+marker);
}
read('scripts/check-release.mjs');
read('src/appScope.js');
read('src/todayDispatch.js');
assert.ok(read('src/app.js').includes("'/api/today-dispatch/:kind',requireSession"));
read('src/supabase-root.crt');
if(!staged){
  // Pure business checks. Never create production orders during startup.
  const {assertLatestMutation}=await import('../src/taskMutation.js');
  const {ownsOrder}=await import('../src/appScope.js');
  const {changeRepairStatus,transferRepair}=await import('../src/repairTasks.js');
  const {sensorCycles}=await import('../src/operationsReport.js');
  assert.throws(()=>assertLatestMutation({lastModifiedAt:12},11),e=>e.status===409);
  assert.equal(ownsOrder({assignedAccount:2,assignedTo:'同名'},{account:1,username:'同名'}),false);
  const accepted=changeRepairStatus({status:'todo',assignedToId:1},'waiting_upload',1000);
  assert.equal(changeRepairStatus(accepted,'done',2000).completedAt,2000);
  assert.equal(transferRepair(accepted,{account:2},{account:1},1500).mobileStatus,'todo');
  const alarm={sensorLevel:'YELLOW',sensorCase:{history:[{cycle:1,type:'signal',at:1},{cycle:1,type:'clear',at:2},{cycle:2,type:'signal',at:3}]}};
  assert.equal(sensorCycles(alarm,'test').length,2);
}
const commit=process.env.RENDER_GIT_COMMIT||(existsSync(resolve(root,'.git'))?git('rev-parse','HEAD').trim():'local');
const digest=hash(JSON.stringify(files));
console.log('[release]',staged?'staged':process.env.RENDER_GIT_COMMIT||'local HEAD '+commit,'Web',digest);
if(process.argv.includes('--build')){
  writeFileSync(resolve(root,'site/version.json'),JSON.stringify({commit,digest})+'\n');
}
