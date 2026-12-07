import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {roleAccess,canAccessRole} from '../src/roleAccess.js';
import {publicUser,tokenHash} from '../src/authSessions.js';
import {createApp} from '../src/app.js';
import {withDb,shutdown} from '../src/db.js';

assert.deepEqual(roleAccess({role:' 機電\r\n'}),{role:'機電',isAdmin:false});
assert.deepEqual(roleAccess({role:' 管理員 '}),{role:'管理員',isAdmin:true});
assert.deepEqual(roleAccess({group_label:'管理員',supervisor:true,isAdmin:true}),{role:null,isAdmin:false});
assert.equal(canAccessRole({role:'管理員'},[]),true);
assert.equal(canAccessRole({role:'機電',supervisor:true},['保全']),false);
assert.equal(canAccessRole({role:'機電'},['機電']),true);
assert.equal(publicUser({id:1,account:1,role:'機電',group_label:'機電工程師'}).group,'機電工程師');

const context=vm.createContext({});
const source=fs.readFileSync(new URL('../../../and/src/services/roleAccess.js',import.meta.url),'utf8').replaceAll('export ','');
vm.runInContext(source+';globalThis.api={roleAccess,canAccessModule,canAccessRole,withRoleAccess}',context);
const mobile=context.api,rules={maintenance:['機電'],repair:['保全'],sop:[]};
assert.equal(mobile.canAccessModule({role:' 機電\n'},'maintenance',rules),true);
assert.equal(mobile.canAccessModule({role:'機電'},'repair',rules),false);
assert.equal(mobile.canAccessModule({role:'管理員'},'sop',rules),true);
assert.equal(mobile.canAccessModule({role:'機電'},'sop',rules),false);
assert.equal(mobile.canAccessModule({role:'機電'},'settings',rules),true);
assert.equal(mobile.canAccessModule(null,'settings',rules),false);
assert.equal(mobile.withRoleAccess({role:'機電',isAdmin:true}).isAdmin,false);
assert.equal(mobile.withRoleAccess({role:'管理員'}).isAdmin,true);

const query=(sql,args)=>withDb(c=>c.query(sql,args));
const sessions=[];let server;
try{
  // Credentials stay in memory and are never printed or stored by the test.
  const users=await query('SELECT * FROM public.users ORDER BY account');
  const admin=users.find(u=>String(u.role).trim()==='管理員');
  const employee=users.find(u=>String(u.role).trim()==='機電');
  assert.ok(admin&&employee);
  const base=process.env.TEST_API_BASE||await new Promise(resolve=>{server=createApp().listen(0,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`));});
  for(const user of [employee,admin]){
    const login=await fetch(`${base}/api/login`,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({account:String(user.account),password:user.password,role:'管理員',isAdmin:true})});
    assert.equal(login.status,200);const session=await login.json();sessions.push(session.token);
    const expected=String(user.role).trim();
    assert.equal(session.role,expected);assert.equal(session.isAdmin,expected==='管理員');
    const response=await fetch(`${base}/api/session/resume`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${session.token}`},body:JSON.stringify({role:'管理員'})});
    assert.equal(response.status,200);const resumed=await response.json();
    assert.equal(resumed.role,expected);assert.equal(resumed.isAdmin,expected==='管理員');
    assert.equal(resumed.supervisor,user.supervisor===true);
  }
  console.log('PASS: role normalization, administrator bypass, no supervisor/title escalation, future module rules, login and resume using DB role, forged role ignored');
}finally{
  for(const token of sessions)await query('DELETE FROM public.app_sessions WHERE token_hash=$1',[tokenHash(token)]);
  if(server)await new Promise(resolve=>server.close(resolve));
  await shutdown();
}
