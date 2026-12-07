import readExcelFile from 'read-excel-file/node';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const text=value=>String(value??'').trim();
const OFF=new Set(['例假日','假日／休息日','假日/休息日','節日','休','休假','例假','休息日','OFF']);
const minutes=value=>Number(value.slice(0,2))*60+Number(value.slice(2));

export function parseScheduleRows(sheets){
  const entries=[],dates=new Set(),warnings=[],seen=new Set();
  for(const {sheet,data} of sheets){
    const title=data.flat().map(text).find(value=>/\d{4}年\d{1,2}月.*班表/.test(value));
    if(!title)continue;
    const [,year,month]=title.match(/(\d{4})年(\d{1,2})月/).map(Number);
    const header=data.findIndex(row=>row.some(value=>text(value)==='員工編號'));
    if(header<0)throw new Error(`${sheet} 缺少員工編號欄`);
    const headers=data[header].map(text),accountCol=headers.indexOf('員工編號'),nameCol=headers.indexOf('姓名');
    const buildingCol=headers.indexOf('部門名稱');
    const dayRow=data[header+1],columns=[];
    for(let col=0;col<headers.length;col++){
      const day=Number(dayRow[col]);
      if(Number(headers[col])!==month||!Number.isInteger(day)||day<1||day>31)continue;
      const date=`${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
      if(new Date(`${date}T00:00:00Z`).getUTCDate()!==day)throw new Error(`無效日期 ${date}`);
      if(columns.some(c=>c.date===date))throw new Error(`重複日期 ${date}`);
      columns.push({col,date});dates.add(date);
    }
    if(!columns.length)throw new Error(`${sheet} 缺少日期欄`);
    const shifts=new Map();
    for(const cell of data.flat()){
      const match=text(cell).match(/^([A-Z]+\d+)\s+(\d{4})[~～\-](\d{4})$/i);
      if(!match)continue;
      const start=minutes(match[2]);let end=minutes(match[3]);if(end<=start)end+=1440;
      if(start<0||start>=1440||end>2880||Number(match[2].slice(2))>59||Number(match[3].slice(2))>59
        ||Number(match[3].slice(0,2))>24||(match[3].startsWith('24')&&!match[3].endsWith('00')))throw new Error(`無效班別時段 ${cell}`);
      shifts.set(match[1].toUpperCase(),{startMinute:start,endMinute:end});
    }
    for(let row=header+2;row<data.length;row++){
      const values=data[row],account=text(values[accountCol]);
      if(!/^\d+$/.test(account)||!text(values[nameCol]))continue;
      for(const {col,date} of columns){
        const code=text(values[col]),key=`${date}:${Number(account)}`;
        if(seen.has(key))throw new Error(`重複人員日期 ${key}`);seen.add(key);
        if(!code)throw new Error(`${sheet} ${date} 員工 ${account} 班別空白`);
        const shift=shifts.get(code.toUpperCase()),off=OFF.has(code.toUpperCase());
        if(!shift&&!off)throw new Error(`${sheet} ${date} 員工 ${account} 未知班別 ${code}`);
        entries.push({date,account:Number(account),name:text(values[nameCol]),building:text(values[buildingCol]),shiftCode:code,
          isWorking:!!shift,startMinute:shift?.startMinute??null,endMinute:shift?.endMinute??null});
      }
    }
    for(let day=1;day<=new Date(Date.UTC(year,month,0)).getUTCDate();day++){
      const date=`${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
      if(!columns.some(c=>c.date===date))warnings.push(`缺少 ${date}，保留既有預排`);
    }
  }
  if(!entries.length)throw new Error('找不到可匯入的月班表');
  return {entries,dates:[...dates].sort(),warnings};
}

export async function readScheduleFile(filename){
  const buffer=await readFile(filename);
  return {...parseScheduleRows(await readExcelFile(buffer)),digest:createHash('sha256').update(buffer).digest('hex')};
}

export function validateSchedule(schedule){
  if(!Array.isArray(schedule.entries)||!schedule.entries.length||schedule.entries.length>10000)throw new Error('班表需有1～10000筆每日人員資料');
  const seen=new Set(),dates=new Set();
  for(const row of schedule.entries){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||new Date(row.date+'T00:00:00Z').toISOString().slice(0,10)!==row.date)throw new Error('班表日期格式不正確');
    if(!Number.isSafeInteger(row.account)||row.account<=0||!text(row.building)||!text(row.shiftCode)||typeof row.isWorking!=='boolean')throw new Error(`班表 ${row.date} 人員或班別格式不正確`);
    if(row.isWorking&&(!Number.isInteger(row.startMinute)||!Number.isInteger(row.endMinute)||row.startMinute<0||row.startMinute>1439||row.endMinute<=row.startMinute||row.endMinute>2880))throw new Error(`班表 ${row.date} 上班時間不正確`);
    if(!row.isWorking&&(row.startMinute!==null||row.endMinute!==null))throw new Error('休假班別不能填上班時間');
    const key=`${row.date}:${row.account}`;if(seen.has(key))throw new Error(`班表重複 ${key}`);seen.add(key);dates.add(row.date);
  }
  const covered=[...dates].sort();
  if(JSON.stringify(covered)!==JSON.stringify([...schedule.dates].sort()))throw new Error('班表日期範圍與明細不一致');
  return schedule;
}

export async function storeSchedule(conn,schedule,sourceName){
  validateSchedule(schedule);
  const users=await conn.query('SELECT account,username FROM public.users');
  const people=new Map(users.map(user=>[Number(user.account),user]));
  const warnings=[...schedule.warnings];
  for(const entry of schedule.entries){
    if(!people.has(entry.account))throw new Error(`班表員工 ${entry.account} 不在資料庫，整批未匯入`);
    if(people.get(entry.account).username!==entry.name){
      const warning=`${entry.account} 班表姓名「${entry.name}」與資料庫「${people.get(entry.account).username}」不同，依員工編號對應`;
      if(!warnings.includes(warning))warnings.push(warning);
    }
  }
  for(const date of schedule.dates){
    await conn.query(`INSERT INTO public.staff_schedule_days(work_date,source_name,source_digest) VALUES($1,$2,$3)
      ON CONFLICT(work_date) DO UPDATE SET source_name=EXCLUDED.source_name,source_digest=EXCLUDED.source_digest,imported_at=now()`,[date,sourceName,schedule.digest]);
    await conn.query('DELETE FROM public.staff_schedules WHERE work_date=$1',[date]);
  }
  await conn.query(`INSERT INTO public.staff_schedules(work_date,account,building,shift_code,is_working,start_minute,end_minute)
    SELECT date::date,account,building,"shiftCode","isWorking","startMinute","endMinute" FROM jsonb_to_recordset($1::jsonb)
      AS x(date text,account bigint,building text,"shiftCode" text,"isWorking" boolean,"startMinute" integer,"endMinute" integer)`,[JSON.stringify(schedule.entries)]);
  return {dates:schedule.dates.length,people:new Set(schedule.entries.map(row=>row.account)).size,entries:schedule.entries.length,warnings};
}
