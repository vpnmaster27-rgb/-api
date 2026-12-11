import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccount} from '../src/accountCreation.js';

test('supervisor, administrator and forged body flags do not grant account creation',async()=>{
  const conn={query(){throw Error('Must not reach database');}};
  for(const user of [{supervisor:true},{role:'管理員'},{can_create_accounts:false},{can_create_accounts:'true'}])
    await assert.rejects(createAccount(conn,user,{can_create_accounts:true,canCreateAccounts:true}),error=>error.status===403);
});
test('all four required fields and allowed organization group are validated before inserting',async()=>{
  const body={account:'900001',username:'新同仁',group:'清潔人員',role:'清潔'},conn={query(){throw Error('Invalid data must not be inserted');}};
  for(const key of ['account','username','group','role'])await assert.rejects(createAccount(conn,{can_create_accounts:true},{...body,[key]:''}),error=>error.status===400);
  await assert.rejects(createAccount(conn,{can_create_accounts:true},{...body,role:'任意組別'}),error=>error.status===400);
});
test('four fields map to DB columns; elevated flags and custom password are ignored, conflicts return 409',async()=>{
  let values,sql;
  const conn={query:async(statement,args)=>{sql=statement;values=args;return [{id:1}];}};
  const body={account:' 900001 ',username:' 新同仁 ',group:' 清潔人員 ',role:' 清潔 ',password:'different',supervisor:true,can_create_accounts:true};
  await createAccount(conn,{can_create_accounts:true},body);
  assert.deepEqual(values,[900001,'新同仁','123456','清潔人員','清潔']);assert.ok(sql.includes('false,false,true'));
  await assert.rejects(createAccount({query:async()=>[]},{can_create_accounts:true},body),error=>error.status===409);
});
