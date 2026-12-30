import {Router} from 'express';
import {withDb,withDispatchTransaction} from '../db.js';
import {publicUser,requireSession} from '../authSessions.js';

const IT='資訊人員';
export function permissions(user){
  const group=user.group_label?.trim();
  return {
    settings:group===IT&&user.can_settings===true,
    web:user.can_web===true,
    beacon:user.can_beacon===true,
    app:user.can_app===true
  };
}

export const accessRouter=Router();
const deny=res=>res.status(403).json({error:'access_denied',message:'此職稱沒有使用權限，請聯絡資訊人員。'});

// Browser routes and employee routes share identity, but never infer Web
// privileges from a supervisor flag or a client-supplied platform header.
export function authorizePlatform(req,res,next){
  const path=req.path.toLowerCase().replace(/\/+$/,'');
  if(['/time','/login','/web/login','/session/logout','/password/change'].includes(path)||
     /^\/sensor-demo(\/|$)/.test(path))return next();
  const web=/^\/(web|reports)(\/|$)/.test(path)||path==='/tasks'||path==='/tasks/sync'||
    path==='/tasks/initialize'||(path==='/users'&&['GET','HEAD'].includes(req.method))||
    /^\/operations\/(master|sites|report)(\/|$)/.test(path);
  const shared=/^\/operations\/(directory|file|asset|history)(\/|$)/.test(path);
  return requireSession(req,res,()=>{
    const rights=permissions(req.authUser);
    res.set('Cache-Control','no-store');
    if(path==='/session/resume')return rights.app?next():deny(res);
    if(req.authUser.must_change_password)return res.status(403).json({error:'password_required',message:'請先變更初始密碼。'});
    if(web){
      if(!rights.web||(/^\/web\/permissions(\/|$)/.test(path)&&!rights.settings))return deny(res);
      req.webUser=req.authUser;
    }else if(shared){
      if(!rights.app&&!rights.web)return deny(res);
      if(rights.web)req.webUser=req.authUser;
    }else if(!rights.app)return deny(res);
    next();
  });
}
accessRouter.get('/web/session',(req,res)=>res.json({...publicUser(req.authUser),permissions:permissions(req.authUser)}));

const matrix=async conn=>conn.query(
  `WITH labels AS (
    SELECT group_label FROM dispatch_private.group_permissions
    UNION SELECT btrim(group_label) FROM public.users WHERE nullif(btrim(group_label),'') IS NOT NULL
  )
  SELECT l.group_label,coalesce(p.can_settings,false) AS settings,coalesce(p.can_web,false) AS web,
    coalesce(p.can_beacon,false) AS beacon,coalesce(p.can_app,false) AS app
  FROM labels l LEFT JOIN dispatch_private.group_permissions p USING(group_label)
  ORDER BY p.sort_order NULLS LAST,l.group_label`);
accessRouter.get('/web/permissions',async(_req,res)=>res.json({rows:await withDb(matrix)}));
accessRouter.put('/web/permissions',async(req,res)=>{
  const {rows,previous}=req.body||{};
  const result=await withDispatchTransaction(async conn=>{
    // Re-read inside the transaction to avoid overwriting a simultaneous edit.
    const [editor]=await conn.query("SELECT id FROM public.users WHERE id=$1 AND btrim(group_label)=$2 FOR SHARE",[req.authUser.id,IT]);
    if(!editor)return {status:403,message:'僅資訊人員可修改權限'};
    const current=await matrix(conn);
    const fields=['group_label','settings','web','beacon','app'];
    if(!Array.isArray(previous)||previous.length!==current.length||current.some((r,i)=>fields.some(k=>previous[i]?.[k]!==r[k])))
      return {status:409,message:'權限表已更新，請重新讀取後再修改。'};
    if(!Array.isArray(rows)||!rows.length||rows.length>200||rows.length<current.length)return {status:400,message:'請確認職稱與權限欄位'};
    const seen=new Set();
    for(const [i,row] of rows.entries()){
      const group=row?.group_label;
      if(typeof group!=='string'||!group||group.trim()!==group||group.length>64||/[\x00-\x1f]/.test(group)||seen.has(group)||
        (current[i]&&current[i].group_label!==group)||fields.slice(1).some(k=>typeof row[k]!=='boolean')||
        row.settings!==(group===IT)||(group===IT&&!row.web))return {status:400,message:'職稱不可重複，僅資訊人員可管理權限，且須保留網站存取。'};
      seen.add(group);
    }
    for(const [i,row] of rows.entries()){
      await conn.query(`INSERT INTO dispatch_private.group_permissions(group_label,can_settings,can_web,can_beacon,can_app,sort_order,updated_by)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(group_label) DO UPDATE SET can_web=$3,can_beacon=$4,can_app=$5,sort_order=$6,updated_by=$7,updated_at=now()
        WHERE (group_permissions.can_web,group_permissions.can_beacon,group_permissions.can_app,group_permissions.sort_order)
          IS DISTINCT FROM ($3,$4,$5,$6)`,[row.group_label,row.settings,row.web,row.beacon,row.app,i+1,req.authUser.account]);
    }
    return {rows:await matrix(conn)};
  });
  res.status(result.status||200).json(result);
});
