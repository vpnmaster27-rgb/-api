// Run in memory with OPS_QA_ROOT containing PGlite and Playwright.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import path from 'node:path';
import express from 'express';
const require=createRequire(process.env.OPS_QA_ROOT?path.join(process.env.OPS_QA_ROOT,'test.js'):import.meta.url);
const {PGlite}=require('@electric-sql/pglite');
const {chromium}=require('playwright-core');
process.env.DATABASE_URL='postgres://localhost:1/isolated';
process.env.CORS_ORIGIN='*';
const {pool}=await import('../src/db.js');
const {createApp}=await import('../src/app.js');
const db=new PGlite();
const query=(sql,args)=>db.query(sql,args);
pool.query=query;
pool.connect=async()=>({query,release(){}});
await db.exec(`CREATE SCHEMA dispatch_private;
  CREATE TABLE public.users(id integer PRIMARY KEY,account int,username text,password text,group_label text,supervisor boolean default true,role text default '管理員',must_change_password boolean default false);
  CREATE TABLE public.app_sessions(user_id int,token_hash text,created_at timestamptz default now(),last_active_at timestamptz);`);
await db.exec(await readFile(new URL('../sql/group-permissions.sql',import.meta.url),'utf8'));
const groups=[["資訊人員",true,true,true,true],["總管理員",false,true,true,true],["維管中樞管理員",false,true,false,false],["烽火台管理員",false,false,true,true],["區經理",false,true,true,true],["主任",false,true,false,true],["機電組長",false,true,false,true],["機電工程師",false,false,false,true]];
for(const [i,row] of groups.entries()){
  await db.query('INSERT INTO dispatch_private.group_permissions(group_label,can_settings,can_web,can_beacon,can_app,sort_order) VALUES($1,$2,$3,$4,$5,$6)',[...row,i]);
  await db.query("INSERT INTO users(id,account,username,password,group_label) VALUES($1,$1,'測試','fixture',$2)",[101+i,row[0]]);
}
await db.query("INSERT INTO users(id,account,username,password,group_label) VALUES(109,109,'測試','fixture','其他')");
const server=createApp().listen(0,'127.0.0.1');await once(server,'listening');
const url='http://127.0.0.1:'+server.address().port;
const call=async(k,token,body,method=body?'POST':'GET')=>fetch(url+'/api/'+k,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});
const login=(account,web=true)=>call(web?'web/login':'login',null,{account,password:'fixture'});
const web=express();
web.get(['/', '/index.html'],async(req,res)=>res.type('html').send(await readFile('../index.html','utf8')));
web.get(/^\/(?:[\w-]+\.(?:css|js)|data\/weekly-orders-115-1112.js)$/, (req,res)=>res.sendFile(req.path.slice(1),{root:'..'}));
const ui=web.listen(0,'127.0.0.1');await once(ui,'listening');
const browser=await chromium.launch({executablePath:process.env.OPS_CHROME});
try{
  for(const k of ['tasks','operations/sites','operations/master','users','web/maintenance/catalog','web/permissions','reports/task-durations','web/emergencies','web/repairs'])assert.equal((await call(k)).status,401,k);
  assert.equal((await login(108)).status,403);
  assert.equal((await login(109)).status,403);
  assert.equal((await login(103,false)).status,403);
  const phone=await (await login(108,false)).json();
  assert.equal((await call('tasks',phone.token)).status,403);
  const admin=await (await login(102)).json();
  assert.equal((await call('web/permissions',admin.token)).status,403);
  assert.equal((await call('web/permissions',admin.token,{},'PUT')).status,403);
  const {createAccount}=await import('../src/accountCreation.js');
  await assert.rejects(createAccount(null,{can_create_accounts:true,group_label:'主任'},
    {account:199,username:'測試',group:'資訊人員',role:'管理員'}),{status:403});
  const errors=[];
  const p=await browser.newPage({viewport:{width:1440,height:900}});
  p.setDefaultTimeout(7000);
  p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(url=>window.DISPATCH_API_BASE=url,url);
  await p.route('**/*',route=>{
    const u=route.request().url();
    if(u.startsWith(url+'/api/')){
      const key=u.split('/api/')[1].split('?')[0];
      if(['web/login','web/session','web/permissions','session/logout','password/change'].includes(key))return route.continue();
      if(!route.request().headers().authorization)errors.push('missing token '+key);
      const mock={tasks:{tasks:[]},users:{users:[]},'operations/sites':[],'operations/master':{editable:false,facilities:[],assets:[]},'web/repairs':{tasks:[]}};
      return route.fulfill({json:mock[key]||{},headers:{'Access-Control-Allow-Origin':'*'}});
    }
    return u.startsWith('http://127.0.0.1:'+ui.address().port)?route.continue():route.abort();
  });
  await p.goto('http://127.0.0.1:'+ui.address().port+'/');
  const signIn=async id=>{
    await p.fill('[name=account]',String(id));await p.fill('[name=password]','fixture');
    await p.click('.access-card button');await p.locator('#site-logout').waitFor();
  };
  await signIn(101);
  await p.click('.nav-item[data-view=operations]');await p.locator('#ops-panel').waitFor();
  assert.equal(await p.locator('#ops-panel input[type=password]').count(),0);
  await p.click('.nav-item[data-view=permissions]');
  await p.locator('.access-matrix tbody tr').first().waitFor();
  assert.equal(await p.locator('.access-matrix tbody tr').count(),9);
  const it=await p.evaluate(()=>JSON.parse(JSON.stringify(sessionStorage)));
  const token=it[Object.keys(it).find(k=>k.startsWith('dispatch-web-session'))];
  const old=await (await call('web/permissions',token)).json();
  assert.deepEqual(old.rows.slice(0,8).map(r=>Object.values(r)),groups);
  await p.reload();await p.locator('.access-matrix tbody tr').first().waitFor();
  const escalate=old.rows.map((r,i)=>i===1?{...r,settings:true}:r);
  assert.equal((await call('web/permissions',token,{previous:old.rows,rows:escalate},'PUT')).status,400);
  assert.equal((await call('web/permissions',token,{previous:old.rows,rows:[{...old.rows[0],web:false},...old.rows.slice(1)]},'PUT')).status,400);
  const checkbox=p.getByLabel('總管理員 維管中樞平台',{exact:true});
  await checkbox.uncheck();
  p.on('dialog',d=>d.accept());
  await p.getByText('儲存權限',{exact:true}).click();
  await p.getByText('權限已儲存。').waitFor();
  assert.equal((await call('web/session',admin.token)).status,403);
  assert.equal((await call('web/permissions',token,{previous:old.rows,rows:old.rows},'PUT')).status,409);
  await p.click('#site-logout');await p.locator('.access-card').waitFor();
  assert.equal((await call('web/session',token)).status,401);
  await p.setViewportSize({width:390,height:844});await signIn(106);
  assert.equal(await p.locator('[data-view=permissions]').count(),0);
  assert.ok(await p.locator('#site-logout').isVisible());
  await p.click('#site-logout');await p.locator('.access-card').waitFor();
  await db.query("UPDATE users SET must_change_password=true WHERE id=103");
  await p.fill('[name=account]','103');await p.fill('[name=password]','fixture');await p.click('.access-card button');
  await p.fill('[name=confirmation]','testnew');await p.fill('[name=password]','testnew');await p.click('.access-card form button');
  await p.locator('#site-logout').waitFor();
  assert.equal(await p.locator('[data-view=permissions]').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS browser login, operations SSO, permission matrix, role revocation, stale updates, logout, mobile and direct API checks');
}finally{await browser.close();ui.close();server.close();await db.close();}
