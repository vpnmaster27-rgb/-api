import readExcel from 'read-excel-file/node';
import writeExcel from 'write-excel-file/node';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { createHash } from 'node:crypto';
import sharp from 'sharp';

export const headers=['工項名稱','對象類型','對象','工項主旨','輸入方法','輸入選項','單位'];
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clean=v=>String(v??'').trim();
const key=v=>clean(v).normalize('NFC');
const fail=(message,status=400,errors)=>Object.assign(new Error(message),{status,errors});
export async function blankForm(){
  const row=headers.map(value=>({value,fontWeight:'bold',color:'#FFFFFF',backgroundColor:'#942434',align:'center'}));
  const buffer=await writeExcel([row],{sheet:'維護題項匯入大表',stickyRowsCount:1,columns:[30,16,32,42,16,32,12].map(width=>({width}))}).toBuffer();
  // Excel input prompts keep the sheet blank and preserve the original seven columns.
  const files=unzipSync(buffer),path='xl/worksheets/sheet1.xml';
  const hints=['請輸入本大樓的例行任務名稱。','請選擇設備或空間。','請填寫主檔中的名稱。設備須已關聯到該工項。','每列填寫一道題目。','請選擇填答方式。','單選及多選請用「、」分隔，例如 是、否。','僅數值題填寫，例如 V。'];
  const choices={B:'設備,空間',E:'數值,照片,單選,多選,文字'};
  const checks=hints.map((hint,i)=>{
    const col='ABCDEFG'[i],options=choices[col];
    return `<dataValidation type="${options?'list':'none'}" allowBlank="1" showInputMessage="1" showErrorMessage="1" promptTitle="${headers[i]}" prompt="${hint}" sqref="${col}2:${col}20000">${options?'<formula1>"'+options+'"</formula1>':''}</dataValidation>`;
  });
  files[path]=strToU8(strFromU8(files[path]).replace('</sheetData>','</sheetData><dataValidations count="7">'+checks.join('')+'</dataValidations>'));
  return Buffer.from(zipSync(files));
}

export async function parseFile(file){
  let sheets;
  try{
    if(!Buffer.isBuffer(file)) throw Error();
    let bytes=0,count=0;
    const xml=unzipSync(file,{filter:entry=>{
      bytes+=entry.originalSize;
      if(++count>300||bytes>16000000)throw Error();
      return /^xl\/worksheets\/[^/]+\.xml$/i.test(entry.name);
    }});
    for(const value of Object.values(xml)){
      const text=strFromU8(value);
      if(/<f[ >]/.test(text))throw fail('請把公式轉為固定值後再匯入。');
      for(const m of text.matchAll(/\br="([A-Z]+)(\d+)"/g)){
        if(m[1].length>1||+m[2]>20000)throw fail('工作表超出範圍，請用空白表格分批匯入（最多 19999 列）。');
      }
    }
    sheets=await readExcel(file);
  }catch(e){if(e.status)throw e;throw fail('無法讀取 Excel，請使用未加密的 .xlsx 空白表格。');}
  const rows=[],errors=[];
  for(const {sheet,data} of sheets){
    if(!data.some(row=>row.some(clean)))continue;
    const [head,...body]=data;
    if(headers.some((h,i)=>clean(head[i])!==h)){
      errors.push(sheet+' 第 1 列欄位應為「'+headers.join('、')+'」');continue;
    }
    // The supplied workbook has prefilled legacy metadata in hidden columns H:N.
    const legacy=head.slice(7,14).join('|')==='回覆單位|來源表名|異常類型|異常現象|巡檢頻度值|巡檢頻度單位|異常表達式';
    if(head.slice(legacy?14:7).some(clean))errors.push(sheet+' 含未支援的欄位');
    body.forEach((row,i)=>{
      const at=sheet+' 第 '+(i+2)+' 列';
      if(row.slice(legacy?14:7).some(clean))errors.push(at+' 有多餘的資料');
      const fields=headers.map((_,i)=>clean(row[i]));
      if(fields.some(Boolean))rows.push({at,fields});
    });
  }
  if(!rows.length&&!errors.length)errors.push('沒有題目，請從第 2 列開始填寫。');
  return {rows,errors};
}

export function planForms(parsed,templates,assets,spaces){
  const errors=[...parsed.errors], groups=new Map(),seen=new Set();
  const index=(records,keys)=>{
    const map=new Map();
    for(const row of records)for(const name of new Set(keys.map(k=>key(row[k])).filter(Boolean))){
      map.set(name,map.has(name)?null:row);
    }
    return map;
  };
  const tasks=index(templates,['name']);
  const targets=new Map([['設備',index(assets,['name'])],['空間',index(spaces,['source_name','display_name'])]]);
  for(const {at,fields} of parsed.rows){
    const [name,type,target,label,method,choices,unit]=fields;
    const issues=[];
    const task=tasks.get(key(name)),obj=targets.get(type)?.get(key(target));
    if(!task)issues.push(!name?'缺少工項名稱':task===null?'工項重名':'找不到例行工項');
    if(!targets.has(type))issues.push('對象類型須為設備或空間');
    else if(!obj)issues.push(!target?'缺少對象':obj===null?type+'名稱重複':'找不到有效'+type);
    else if(type==='設備'&&task&&!task.assetIds.includes(obj.id))issues.push('設備未關聯至此工項');
    if(!label)issues.push('缺少工項主旨');
    if(!['單選','多選','照片','文字','數值'].includes(method))issues.push('輸入方法無效「'+method+'」');
    const options=choices?choices.split('、').map(clean):[];
    if(['單選','多選'].includes(method)){
      if(options.length<2||options.some(x=>!x)||new Set(options).size!==options.length)issues.push('請用「、」分隔至少兩個不重複的選項');
    }else if(choices)issues.push('只有單選或多選可填輸入選項');
    if(unit&&method!=='數值')issues.push('只有數值可填單位');
    if(fields.some(v=>v.length>1000||v.includes('\0')))issues.push('欄位過長或含無效字元');
    const identity=[task?.id,type,obj?.id,label];
    if(task&&obj&&label){
      if(seen.has(hash(identity)))issues.push('同對象的題目重複「'+label+'」');
      seen.add(hash(identity));
    }
    if(issues.length){errors.push(at+'（'+[name,type,target].join('／')+'）'+issues.join('、'));continue;}
    if(!groups.has(task.id))groups.set(task.id,{id:task.id,name:task.name,previous:task.form?.version??null,questions:[]});
    groups.get(task.id).questions.push({id:hash([...identity,method,options,unit]).slice(0,24),type,target,targetId:obj.id,label,method,options,unit});
  }
  if(errors.length)throw fail('整份未匯入，請修正後重新上傳。',422,errors);
  const forms=[...groups.values()].map(group=>({...group,version:hash(group.questions)}));
  return {forms,token:hash(forms)};
}

export async function ready(conn){
  const [row]=await conn.query("SELECT to_regclass('public.routine_forms') IS NOT NULL AND to_regclass('public.routine_form_submissions') IS NOT NULL AS ready");
  return row.ready;
}
export async function loadForms(conn,items){
  if(!await ready(conn))return items;
  const forms=await conn.query('SELECT template_id,version,questions FROM public.routine_forms');
  const index=new Map(forms.map(({template_id,...form})=>[template_id,form]));
  return items.map(row=>index.has(row.id)?{...row,form:index.get(row.id)}:row);
}

export async function importForms(conn,facility,parsed,list,token){
  if(!facility)throw fail('請選擇大樓');
  const tasks=(await list(conn)).filter(t=>t.facilityId===facility);
  if(!tasks.length)throw fail('請先在本棟建立例行任務，再匯入表單');
  const assets=await conn.query('SELECT id,name FROM public.assets WHERE facility_id=$1 AND active',[facility]);
  const spaces=await conn.query('SELECT id,source_name,display_name FROM public.asset_spaces WHERE facility_id=$1',[facility]);
  const plan=planForms(parsed,tasks,assets,spaces);
  if(token===undefined)return plan;
  if(!token||token!==plan.token)throw fail('主檔或表單已變更，請重新預覽。',409);
  if(!await ready(conn))throw fail('表單資料表尚未初始化，請聯絡管理員執行主檔更新',503);
  for(const {id,questions,previous,version} of plan.forms){
    if(previous===version)continue;
    await conn.query('INSERT INTO public.routine_forms VALUES($1,$2,$3) ON CONFLICT(template_id) DO UPDATE SET version=$2,questions=$3',[id,version,JSON.stringify(questions)]);
    await conn.query("INSERT INTO public.maintenance_master_changes(section,record_id,changed_fields) VALUES('routines',$1,ARRAY['form'])",[id]);
  }
  return {count:plan.forms.length,total:parsed.rows.length};
}

async function currentForm(conn,task){
  if(!taskFacility(task)||!await ready(conn))return;
  const [form]=await conn.query('SELECT f.* FROM public.routine_forms f JOIN public.routine_templates t ON t.id=f.template_id WHERE t.facility_id=$1 AND (($3::text IS NULL AND t.name=$2) OR t.id::text=$3)',[taskFacility(task),key(task.title),task.routineTemplateId||null]);
  return form;
}

export async function requireSubmission(conn,task){
  if(!task||task.status==='done'||task.mobileStatus==='done')return;
  const form=await currentForm(conn,task);
  if(!form)return;
  const [answer]=await conn.query('SELECT 1 FROM public.routine_form_submissions WHERE task_id=$1 AND template_id=$2 AND version=$3 AND account=$4',
    [task.id,form.template_id,form.version,String(task.assignedAccount??task.assignedToId)]);
  if(!answer)throw fail('請先由處理人在 App 填寫並上傳此工單的表單。',409);
}

async function checkOwner(conn,id,user,lock=false){
  const [row]=await conn.query('SELECT maintenance_payload AS payload FROM public.mechanical_work_orders WHERE maintenance_id=$1'+(lock?' FOR UPDATE':''),[id]);
  if(!row)throw fail('找不到工單',404);
  const task=JSON.parse(row.payload);
  if(!user.account||String(task.assignedAccount??task.assignedToId)!==String(user.account))throw fail('只有目前處理人可存取這份表單',403);
  return task;
}

export async function submitForm(read,write,id,user,body){
  const form=await read(async conn=>currentForm(conn,await checkOwner(conn,id,user)));
  if(!form||form.version!==body?.version)throw fail('題目已更新，請重新整理任務',409);
  // Decode outside the dispatch lock. Recheck ownership and version at commit.
  const answers=await validateAnswers(form.questions,body.answers);
  await write(async conn=>{
    const task=await checkOwner(conn,id,user,true);
    const latest=await currentForm(conn,task);
    if(task.status==='done'||task.mobileStatus==='done')throw fail('工單已完成',409);
    if(latest?.version!==form.version||latest.template_id!==form.template_id)throw fail('表單已變動，請重新整理',409);
    const [previous]=await conn.query('SELECT version,account,answers=$2::jsonb AS identical FROM public.routine_form_submissions WHERE task_id=$1',[id,JSON.stringify(answers)]);
    const same=previous?.version===form.version && previous.account===String(user.account);
    if(same && previous.identical)return;
    const action=!previous?'首次填答':same?'重新填答':'補作答';
    const time=Date.now();
    task.timeline=[...(task.timeline||[]),{time,text:user.username+'：'+action,account:String(user.account),formVersion:form.version}];
    await conn.query('UPDATE public.mechanical_work_orders SET maintenance_payload=$1,maintenance_updated_at=$2 WHERE maintenance_id=$3',[JSON.stringify(task),time,id]);
    await conn.query(`INSERT INTO public.routine_form_submissions(task_id,template_id,version,questions,answers,account)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(task_id) DO UPDATE SET template_id=$2,version=$3,questions=$4,answers=$5,account=$6,submitted_at=now()`,
      [id,form.template_id,form.version,JSON.stringify(form.questions),JSON.stringify(answers),String(user.account)]);
  });
}

export async function readAnswers(conn,id,user){
  await checkOwner(conn,id,user);
  if(!await ready(conn))return {};
  const [row]=await conn.query('SELECT version,answers,submitted_at FROM public.routine_form_submissions WHERE task_id=$1 AND account=$2',[id,String(user.account)]);
  return row||{};
}

function taskFacility(task){
  return task.routineFacilityId||task.propertyId||task.facilityId;
}
function routineKey(t){
  return JSON.stringify([taskFacility(t),key(t.title)]);
}
export async function attachForms(conn,tasks){
  if(!tasks.length||!await ready(conn))return tasks;
  const rows=await conn.query('SELECT t.id AS template_id,t.name,t.facility_id,f.version,f.questions FROM public.routine_forms f JOIN public.routine_templates t ON f.template_id=t.id');
  const byId=new Map(rows.map(({template_id,name,facility_id,...form})=>[facility_id+':'+template_id,form]));
  const byName=new Map(rows.map(({name,facility_id,...form})=>[JSON.stringify([facility_id,key(name)]),form]));
  const done=tasks.filter(t=>t.status==='done'||t.mobileStatus==='done').map(t=>String(t.id));
  const history=done.length?await conn.query('SELECT task_id,version,questions FROM public.routine_form_submissions WHERE task_id=ANY($1::text[])',[done]):[];
  const snapshots=new Map(history.map(({task_id,...form})=>[task_id,form]));
  return tasks.map(t=>{
    const old=snapshots.get(String(t.id));
    const current=t.routineTemplateId?byId.get(taskFacility(t)+':'+t.routineTemplateId):byName.get(routineKey(t));
    const routineForm=(t.status==='done'||t.mobileStatus==='done')&&old?old:current;
    return routineForm?{...t,routineForm}:t;
  });
}

export async function validateAnswers(questions,answers){
  if(!answers||typeof answers!=='object'||Array.isArray(answers)||Object.keys(answers).length!==questions.length)throw fail('請填寫全部題目');
  const saved={};
  for(const q of questions){
    const v=answers[q.id],bad=()=>fail(q.target+'／'+q.label+' 未填寫或格式不正確');
    if(q.method==='多選'){
      if(!Array.isArray(v)||!v.length||new Set(v).size!==v.length||v.some(x=>!q.options.includes(x)))throw bad();
    }else{
      if(typeof v!=='string'||!v.trim()||v.includes('\0'))throw bad();
      if(q.method==='數值'&&!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v.trim()))throw bad();
      if(q.method==='單選'&&!q.options.includes(v))throw bad();
      if(q.method==='照片'){
        const match=/^data:image\/(?:jpeg|png|webp);base64,([a-zA-Z0-9+/]+=*)$/.exec(v);
        if(!match)throw bad();
        try{
          const photo=await sharp(Buffer.from(match[1],'base64'),{limitInputPixels:40000000}).rotate().resize({width:2000,height:2000,fit:'inside',withoutEnlargement:true}).jpeg({quality:85}).toBuffer();
          saved[q.id]='data:image/jpeg;base64,'+photo.toString('base64');
          continue;
        }catch{throw bad();}
      }
      if(v.length>5000)throw bad();
    }
    saved[q.id]=v;
  }
  return saved;
}
