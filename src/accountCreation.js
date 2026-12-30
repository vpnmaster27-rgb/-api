export const ACCOUNT_ROLES=Object.freeze(['管理員','機電','清潔','保全']);
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
export async function createAccount(conn,operator,body){
  if(operator?.can_create_accounts!==true)fail(403,'此帳號沒有新增帳號的權限');
  if(operator.must_change_password===true)fail(403,'請先設定自己的登入密碼');
  const account=typeof body?.account==='string'||typeof body?.account==='number'?String(body.account).trim():'';
  const username=typeof body?.username==='string'?body.username.trim():'';
  const title=typeof body?.group==='string'?body.group.trim():'';
  const role=typeof body?.role==='string'?body.role.trim():'';
  if(!/^\d+$/.test(account)||!Number.isSafeInteger(Number(account))||Number(account)>2147483647)fail(400,'員編請填寫有效的數字');
  if(!username||username.length>64)fail(400,'姓名必填，最多64個字');
  if(!title||title.length>64)fail(400,'職稱必填，最多64個字');
  if(title==='資訊人員'&&operator.group_label?.trim()!=='資訊人員')fail(403,'僅資訊人員可建立具有權限設定資格的帳號');
  if(!ACCOUNT_ROLES.includes(role))fail(400,'請選擇組別：管理員、機電、清潔或保全');
  const [saved]=await conn.query(`INSERT INTO public.users(account,username,password,group_label,role,supervisor,can_create_accounts,must_change_password)
    VALUES($1,$2,$3,$4,$5,false,false,true)
    ON CONFLICT DO NOTHING RETURNING id,account,username,group_label,role,supervisor,can_create_accounts,must_change_password`,
    [Number(account),username,'123456',title,role]);
  if(!saved)fail(409,'此員編或姓名已存在，請確認後再新增');
  return saved;
}
