/* Authenticated emergency work queue; partner credentials never enter the browser. */
window.EmergencyPanel={mount(main,{apiBase}){
  let session=null,tasks=[],people=[],busy=false,error='',filter='todo',pending=false;
  try{session=JSON.parse(sessionStorage.getItem('emergency-supervisor-session'));}catch{}
  const e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const labels={unassigned:'未分派',todo:'待接取',waiting_upload:'處理中',parts:'待料',done:'已完成'};
  async function call(path,body){
    const response=await fetch(apiBase+path,{method:body?'POST':'GET',cache:'no-store',signal:AbortSignal.timeout(20000),
      headers:{'Content-Type':'application/json',...(session?.token?{Authorization:'Bearer '+session.token}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const result=await response.json();
    if(response.status===401){session=null;sessionStorage.removeItem('emergency-supervisor-session');}
    if(!response.ok)throw Error(result.message||'無法取得緊急案件');
    return result;
  }
  function draw(){
    if(!main.isConnected)return;
    if(!session){
      main.innerHTML=`<section class="card card-body"><h2>緊急異常任務</h2><p>請使用員工帳號登入。所有人可自行接取，主管另可指派。</p><form id="emergency-login"><label>員工編號<input name="account" autocomplete="username" required></label><label>密碼<input name="password" type="password" autocomplete="current-password" required></label><button class="btn btn-primary" ${busy?'disabled':''}>登入</button></form><p role="alert">${e(error)}</p></section>`;
      main.querySelector('form').onsubmit=async event=>{
        event.preventDefault();if(busy)return;busy=true;
        const data=new FormData(event.target);error='';
        try{
          const user=await call('/api/login',{account:data.get('account'),password:data.get('password')});
          session=user;sessionStorage.setItem('emergency-supervisor-session',JSON.stringify(user));
          busy=false;await refresh();
        }catch(err){error=err.message;busy=false;draw();}
      };
      return;
    }
    const shown=tasks.filter(task=>(task.mobileStatus||task.status)===filter);
    main.innerHTML=`<section><div class="view-head"><div><h2>緊急異常任務</h2><p>外部事件開放所有人自行接取；主管另外可指派給出勤人員。</p></div><button id="emergency-logout" class="btn btn-ghost">登出 ${e(session.username)}</button></div>
      <div class="toolbar">${Object.entries(labels).map(([key,label])=>`<button class="btn ${filter===key?'btn-primary':'btn-ghost'}" data-filter="${key}">${label}（${tasks.filter(t=>(t.mobileStatus||t.status)===key).length}）</button>`).join('')}<button class="btn btn-ghost" id="emergency-refresh">重新整理</button></div>
      <p role="alert">${e(error)}</p>${shown.length?shown.map(task=>`<article class="card card-body" style="margin-bottom:16px"><h3>${e(task.title)}</h3><p>${e(task.severity)} · ${e(task.location)} · ${e(labels[task.mobileStatus||task.status])}</p>
      <p>事件：${e(task.externalEventId)} · 處理人：${e(task.assignedTo||'尚未接取')}</p><p style="white-space:pre-wrap">${e(task.description)}</p>
      ${(task.images||[]).filter(url=>/^https?:\/\//i.test(url)).map(url=>`<img src="${e(url)}" alt="現場照片" loading="lazy" style="max-width:240px;max-height:200px">`).join('')}
      ${task.status!=='done'&&session.supervisor?`<div class="toolbar"><select aria-label="出勤處理人" data-target="${e(task.id)}"><option value="">選擇出勤人員</option>${people.filter(p=>p.isPresent&&String(p.account)!==String(task.assignedToId)).map(p=>`<option value="${e(p.account)}">${e(p.username)}（${e(p.account)}）</option>`).join('')}</select><button class="btn btn-primary" data-transfer="${e(task.id)}" ${busy?'disabled':''}>${task.assignedToId==null?'分派':'轉派'}</button></div>`:''}
      ${task.status!=='done'&&(task.assignedToId==null||String(task.assignedToId)===String(session.account))?`<div class="toolbar">${task.mobileStatus==='todo'||task.mobileStatus==='unassigned'?`<button class="btn btn-primary" data-claim="${e(task.id)}" ${busy?'disabled':''}>接取任務</button>`:`<button class="btn btn-ghost" data-state="${task.mobileStatus==='parts'?'waiting_upload':'parts'}" data-id="${e(task.id)}" ${busy?'disabled':''}>${task.mobileStatus==='parts'?'恢復處理':'待料'}</button><button class="btn btn-primary" data-state="done" data-id="${e(task.id)}" ${busy?'disabled':''}>標記完成</button>`}</div>`:''}
      <details><summary>處理歷程</summary>${(task.timeline||[]).map(item=>`<p>${e(new Date(item.time).toLocaleString())} ${e(item.text)}</p>`).join('')}</details></article>`).join(''):'<div class="card card-body">此分類目前沒有任務</div>'}</section>`;
    main.querySelector('#emergency-logout').onclick=async()=>{try{await call('/api/session/logout',{});}catch{}finally{session=null;sessionStorage.removeItem('emergency-supervisor-session');tasks=[];draw();}};
    main.querySelector('#emergency-refresh').onclick=()=>void refresh();
    main.querySelectorAll('[data-filter]').forEach(button=>button.onclick=()=>{filter=button.dataset.filter;draw();});
    main.querySelectorAll('[data-transfer]').forEach(button=>button.onclick=async()=>{
      if(busy)return;
      const task=tasks.find(t=>t.id===button.dataset.transfer),select=[...main.querySelectorAll('[data-target]')].find(s=>s.dataset.target===task.id);
      if(!select.value){error='請選擇出勤人員';draw();return;}
      busy=true;error='';
      try{const result=await call('/api/emergencies/'+encodeURIComponent(task.id)+'/transfer',{revision:task.revision,account:Number(select.value)});tasks=tasks.map(t=>t.id===task.id?result.task:t);}
      catch(err){error=err.message;}finally{busy=false;draw();}
    });
    const change=async(id,status)=>{
      if(busy)return;busy=true;error='';
      const task=tasks.find(t=>t.id===id),claim=status==='claim'&&task.assignedToId==null;
      try{const result=await call('/api/emergencies/'+encodeURIComponent(id)+'/'+(claim?'claim':'status'),{revision:task.revision,...(claim?{}:{status:status==='claim'?'waiting_upload':status})});tasks=tasks.map(t=>t.id===id?result.task:t);}
      catch(err){error=err.message;}finally{busy=false;draw();}
    };
    main.querySelectorAll('[data-claim]').forEach(button=>button.onclick=()=>change(button.dataset.claim,'claim'));
    main.querySelectorAll('[data-state]').forEach(button=>button.onclick=()=>change(button.dataset.id,button.dataset.state));
  }
  async function refresh(){
    if(!session||busy||pending||!main.isConnected)return;
    pending=true;
    try{
      const [incoming,roster]=await Promise.all([call('/api/emergencies'),call('/api/users')]);
      if(busy)return;
      tasks=incoming.tasks;people=roster.users;error='';
    }catch(err){error=err.message;}finally{pending=false;if(!main.contains(document.activeElement)||!document.activeElement?.matches('input,select'))draw();}
  }
  draw();void refresh();
  const timer=setInterval(()=>{if(!main.isConnected){clearInterval(timer);return;}if(document.visibilityState==='visible'&&!main.querySelector('input:focus,select:focus'))void refresh();},30000);
}};
