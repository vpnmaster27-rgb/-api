import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../src/app.js';
import {withDb,shutdown} from '../src/db.js';
import {issueSession,tokenHash} from '../src/authSessions.js';
const query=(sql,args=[])=>withDb(conn=>conn.query(sql,args)),tokens=[];
let server;
const name='帳號測試-'+randomUUID().slice(0,8),account=2000000000+Math.floor(Math.random()*1000000);
try{
  assert.equal((await query('SELECT id FROM public.users WHERE account=$1',[account])).length,0);
  const users=await query('SELECT * FROM public.users');
  const creator=users.find(user=>Number(user.account)===115070),ordinary=users.find(user=>!user.can_create_accounts);
  assert.equal(creator.can_create_accounts,true);assert.equal(creator.must_change_password,false);
  for(const user of [creator,ordinary])tokens.push((await issueSession(user)).token);
  const base=await new Promise(resolve=>{server=createApp().listen(0,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`));});
  const call=async(path,body,token)=>{
    const response=await fetch(base+'/api'+path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json()};
  };
  const body={account:String(account),username:name,group:'測試保全職稱',role:'保全',supervisor:true,can_create_accounts:true,canCreateAccounts:true};
  assert.equal((await call('/users',body)).status,401);
  assert.equal((await call('/register',body)).status,401);
  assert.equal((await call('/users',body,tokens[1])).status,403);
  assert.equal((await call('/register',body,tokens[1])).status,403);
  for(const key of ['account','username','group','role'])assert.equal((await call('/users',{...body,[key]:''},tokens[0])).status,400);
  const created=await call('/users',body,tokens[0]);assert.equal(created.status,201,JSON.stringify(created.body));
  assert.equal(created.body.user.canCreateAccounts,false);assert.equal(created.body.user.supervisor,false);assert.equal(created.body.user.mustChangePassword,true);
  assert.equal(created.body.user.password,undefined);
  const [stored]=await query('SELECT * FROM public.users WHERE account=$1',[account]);
  assert.equal(stored.username,name);assert.equal(stored.group_label,'測試保全職稱');assert.equal(stored.role,'保全');assert.equal(stored.password,'123456');
  assert.equal(stored.can_create_accounts,false);assert.equal(stored.supervisor,false);
  assert.equal((await call('/users',body,tokens[0])).status,409);
  assert.equal((await call('/register',body,tokens[0])).status,409);
  const login=await call('/login',{account:String(account),password:'123456'});
  assert.equal(login.status,200);tokens.push(login.body.token);assert.equal(login.body.mustChangePassword,true);
  const resume=await call('/session/resume',{},tokens[0]);assert.equal(resume.body.canCreateAccounts,true);
  console.log('PASS: authenticated permission checks, four required DB fields, no privilege escalation, duplicates, initial password and first-login flag. Temporary account removed below.');
}finally{
  for(const token of tokens)await query('DELETE FROM public.app_sessions WHERE token_hash=$1',[tokenHash(token)]);
  await query('DELETE FROM public.users WHERE account=$1 AND username=$2',[account,name]);
  if(server)await new Promise(resolve=>server.close(resolve));
  await shutdown();
}
