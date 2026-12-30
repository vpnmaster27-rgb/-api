(() => {
  'use strict';
  const base=(window.DISPATCH_API_BASE||'https://dispatch-api-nrv9.onrender.com').replace(/\/+$/,'');
  const storageKey='dispatch-web-session:'+base;
  const root=document.getElementById('app');
  let token=sessionStorage.getItem(storageKey)||'',exiting=false;
  function leave(){
    if(exiting)return;
    exiting=true;
    token='';
    sessionStorage.removeItem(storageKey);
    sessionStorage.removeItem('dispatch-active-view-v1');
    root.replaceChildren();
    location.reload();
  }
  async function request(url,options={}){
    const target=new URL(url,location.href);
    if(target.origin!==new URL(base).origin||!target.pathname.startsWith('/api/'))throw Error('API 位置不符');
    const headers=new Headers(options.headers);
    if(token)headers.set('Authorization','Bearer '+token);
    const res=await fetch(target,{cache:'no-store',...options,headers,redirect:'error'});
    if(token&&(res.status===401||res.status===403&&(await res.clone().json().catch(()=>({}))).error==='access_denied'))leave();
    return res;
  }
  async function api(path,data,method=data?'POST':'GET'){
    const res=await request(base+'/api/'+path,{
      method,signal:AbortSignal.timeout(60000),
      ...(data?{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})
    });
    const result=await res.json().catch(()=>null);
    if(!res.ok||!result)throw Error(result?.message||(res.status===429?'嘗試次數過多，請稍後再試。':'無法連線至新版 API。'));
    return result;
  }
  async function logout(){
    try{await api('session/logout',{});}
    catch{if(!exiting&&!confirm('伺服器未確認登出，仍要清除此分頁的登入資訊嗎？'))return;}
    leave();
  }
  function login(start,change=false,message=''){
    root.className='web-signin';
    root.innerHTML='<section class="access-card"><header><span>維</span><strong>維管中樞</strong></header>'+
      '<h1>'+(change?'設定新密碼':'登入維管中樞平台')+'</h1>'+
      '<form>'+(change?'<label>新密碼<input type="password" name="password" autocomplete="new-password" required placeholder="4 至 10 個字元"></label><label>確認新密碼<input type="password" name="confirmation" autocomplete="new-password" required></label>':
      '<label>帳號<input name="account" inputmode="numeric" pattern="[0-9]+" autocomplete="username" required placeholder="請輸入員工編號"></label><label>密碼<input type="password" name="password" autocomplete="current-password" required placeholder="請輸入密碼"></label>')+
      '<div role="alert"></div><button class="btn btn-primary">'+(change?'儲存並登入':'登入')+'</button></form>'+(change?'<button type="button" class="btn">返回登入</button>':'')+'</section>';
    const form=root.querySelector('form'),error=form.querySelector('[role=alert]'),submit=form.querySelector('button');
    error.textContent=message;
    if(change)root.querySelector('button[type=button]').onclick=logout;
    form.onsubmit=async e=>{
      e.preventDefault();submit.disabled=true;error.textContent='';
      try{
        const data=await api(change?'password/change':'web/login',Object.fromEntries(new FormData(form)));
        if(!data.token)throw Error('登入回應不完整，請重新登入。');
        token=data.token;
        if(data.mustChangePassword){login(start,true);return;}
        const user=await api('web/session');
        if(!user.permissions?.web)throw Error('沒有網站權限。');
        sessionStorage.setItem(storageKey,token);
        start(user);
      }catch(e){error.textContent=e.name==='TypeError'?'無法連線，請確認網路或 API 服務。':e.message;}
      finally{submit.disabled=false;}
    };
    form.querySelector('input').focus();
  }
  async function start(render){
    function enter(user){
      root.className='app-shell';root.replaceChildren();
      render(user);
      let checking=false;
      const verify=async()=>{
        if(checking||document.hidden||exiting)return;
        checking=true;
        try{
          const current=await api('web/session');
          if(current.group!==user.group||current.account!==user.account||current.permissions.settings!==user.permissions.settings)location.reload();
        }catch{/* A network interruption alone should not remove a session. */}
        finally{checking=false;}
      };
      setInterval(verify,60000);
      document.addEventListener('visibilitychange',verify);
      window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
    }
    if(!token)return login(enter);
    let user;
    try{user=await api('web/session');}
    catch(e){if(!exiting){sessionStorage.removeItem(storageKey);token='';login(enter,false,e.message);}return;}
    if(user.permissions?.web)enter(user);else leave();
  }
  async function matrix(host){
    host.innerHTML='<section class="card card-body access-matrix"><h2>職稱與平台權限</h2><p>依人員名冊的職稱套用。烽火台後台目前僅保存勾選設定。</p><div role="status">讀取中…</div><div class="table-wrap"><table class="data"><thead><tr><th>職稱</th><th>權限設定</th><th>維管中樞平台</th><th>烽火台後台</th><th>派工 App</th></tr></thead><tbody></tbody></table></div><footer><button class="btn" type="button">新增職稱</button><button class="btn" type="button">重新讀取</button><button class="btn btn-primary" type="button">儲存權限</button></footer></section>';
    const box=host.firstElementChild,body=box.querySelector('tbody'),notice=box.querySelector('[role=status]');
    const [add,reload,save]=box.querySelectorAll('button');
    let previous,dirty=false;
    function busy(value){for(const control of box.querySelectorAll('button,input:not([data-fixed])'))control.disabled=value;}
    function row(item){
      const tr=body.insertRow(),td=tr.insertCell();
      if(item)td.textContent=item.group_label;
      else{
        const name=document.createElement('input');name.maxLength=64;name.placeholder='輸入職稱';name.setAttribute('aria-label','新職稱');
        const remove=document.createElement('button');remove.className='btn';remove.textContent='移除';remove.onclick=()=>tr.remove();
        td.append(name,remove);name.focus();
      }
      for(const key of ['settings','web','beacon','app']){
        const input=document.createElement('input');
        input.type='checkbox';input.name=key;input.checked=item?.[key]===true;
        const cell=tr.insertCell();
        input.setAttribute('aria-label',(item?.group_label||'新職稱')+' '+box.querySelectorAll('th')[cell.cellIndex].textContent);
        if(key==='settings'||(item?.settings&&key==='web')){
          input.disabled=true;input.dataset.fixed='1';input.title='僅資訊人員可管理權限，須保留其平台存取。';
        }
        cell.append(input);
      }
    }
    function show(rows){
      previous=rows;body.replaceChildren();rows.forEach(row);dirty=false;
    }
    function changed(){dirty=true;notice.textContent='變更尚未儲存。';}
    box.oninput=changed;
    add.onclick=()=>{row();changed();};
    reload.onclick=()=>{if(!dirty||confirm('捨棄未儲存的變更並重新讀取？'))matrix(host);};
    save.onclick=async()=>{
      const rows=Array.from(body.rows,tr=>({
        group_label:tr.cells[0].querySelector('input')?.value.trim()??tr.cells[0].textContent,
        ...Object.fromEntries(Array.from(tr.querySelectorAll('[type=checkbox]'),c=>[c.name,c.checked]))
      }));
      if(rows.some(r=>!r.group_label)||new Set(rows.map(r=>r.group_label)).size!==rows.length){notice.textContent='職稱不可空白或重複。';return;}
      if(!dirty)return;
      if(!confirm('儲存後會影響這些職稱的所有帳號，確定更新嗎？'))return;
      busy(true);
      try{show((await api('web/permissions',{previous,rows},'PUT')).rows);notice.textContent='權限已儲存。';}
      catch(e){notice.textContent=e.message;}
      finally{busy(false);}
    };
    busy(true);
    try{show((await api('web/permissions')).rows);notice.textContent='僅資訊人員可修改本表。';busy(false);}
    catch(e){notice.textContent=e.message;reload.disabled=false;}
  }
  window.DispatchAccess={start,request,logout,matrix};
})();
