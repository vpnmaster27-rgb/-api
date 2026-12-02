import 'dotenv/config';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const base=String(process.argv[2]||'').replace(/\/$/,'');
assert(/^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(base),'Expected Render HTTPS service URL');
assert(process.env.PARTNER_API_KEY,'PARTNER_API_KEY required');
const body={event_id:'integration-test-20261202-'+randomUUID(),category:'POWER',
  occurred_at:new Date().toISOString(),location:'摩天大樓 API 串接測試區',severity:'YELLOW',
  description:'API 部署驗證資料，非真實異常事件',images:[]};
const escape=value=>String(value).replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/\n/g,'\\n');
function curl(path,payload,key=process.env.PARTNER_API_KEY){
  const config=[`url = "${base+path}"`];
  if(payload!==undefined){config.push('request = "POST"','header = "Content-Type: application/json"',
    `header = "Authorization: Bearer ${key}"`,`data = "${escape(JSON.stringify(payload))}"`);}
  const result=spawnSync(process.platform==='win32'?'curl.exe':'curl',
    ['--silent','--show-error','--max-time','120','--write-out','\n%{http_code}','--config','-'],
    {input:config.join('\n')+'\n',encoding:'utf8'});
  if(result.status!==0)throw Error('curl failed: '+result.stderr);
  const lines=result.stdout.trim().split('\n'),status=Number(lines.pop());
  return {status,body:JSON.parse(lines.join('\n'))};
}
const health=curl('/health');assert.equal(health.status,200);
const created=curl('/v1/emergency-tasks',body);assert.equal(created.status,201);assert(created.body.task_id);
const duplicate=curl('/v1/emergency-tasks',body);assert.equal(duplicate.status,409);
const unauthorized=curl('/v1/emergency-tasks',body,'incorrect-key');assert.equal(unauthorized.status,401);
const invalid=curl('/v1/emergency-tasks',{...body,event_id:body.event_id+'-invalid',severity:'GREEN'});assert.equal(invalid.status,400);
const result={base,event_id:body.event_id,task_id:created.body.task_id,
  results:{health:health.status,created:created.status,duplicate:duplicate.status,unauthorized:unauthorized.status,invalid:invalid.status}};
fs.writeFileSync('deployment-result.private.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result));
