import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {readScheduleFile,storeSchedule,validateSchedule} from '../src/staffScheduleImport.js';
import {withDb,withDispatchTransaction,shutdown} from '../src/db.js';
import {replanSchedule} from '../src/scheduleReplan.js';
import {taipeiDateKey} from '../src/taskDates.js';

const args=process.argv.slice(2),filename=args.find(arg=>!arg.startsWith('--'));
if(!filename)throw new Error('用法：node --env-file=.env scripts/import-staff-schedule.mjs <xlsx或json路徑> [--apply]');
try{
  let schedule;
  if(filename.toLowerCase().endsWith('.json')){
    const buffer=await readFile(filename);schedule=JSON.parse(buffer.toString('utf8'));
    schedule.digest=createHash('sha256').update(buffer).digest('hex');schedule.warnings??=[];
  }else schedule=await readScheduleFile(filename);
  validateSchedule(schedule);
  const users=await withDb(conn=>conn.query('SELECT account,username,supervisor FROM public.users'));
  const unknown=[...new Set(schedule.entries.filter(row=>!users.some(p=>Number(p.account)===row.account)).map(row=>row.account))];
  if(unknown.length)throw new Error(`不在DB的員工：${unknown.join(',')}`);
  if(args.includes('--apply')||args.includes('--simulate')){
    try{console.log(JSON.stringify(await withDispatchTransaction(async conn=>{
      const imported=await storeSchedule(conn,schedule,path.basename(filename));
      const before=await conn.query('SELECT id,maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id IS NOT NULL');
      const plan=await replanSchedule(conn,schedule.dates,taipeiDateKey());
      const after=await conn.query('SELECT id,maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id IS NOT NULL');
      const old=new Map(before.map(row=>[row.id,row.payload]));
      const changed=after.flatMap(row=>row.payload===old.get(row.id)?[]:[JSON.parse(row.payload)]);
      const result={...imported,...plan,changed:changed.length,supervisorUnassigned:changed.filter(t=>t.assignmentSource==='automatic_supervisor').length};
      if(args.includes('--simulate'))throw Object.assign(new Error('班表模擬已回滾，未更動正式資料'),{simulation:result});
      return result;
    }),null,2));}catch(error){if(error.simulation)console.log(JSON.stringify({dryRun:true,...error.simulation},null,2));else throw error;}
  }else console.log(JSON.stringify({dryRun:true,from:schedule.dates[0],to:schedule.dates.at(-1),
    people:new Set(schedule.entries.map(row=>row.account)).size,entries:schedule.entries.length,
    working:schedule.entries.filter(row=>row.isWorking).length,off:schedule.entries.filter(row=>!row.isWorking).length,
    warnings:schedule.warnings},null,2));
}finally{await shutdown();}
