/* Web administrator emergency queue; partner credentials never enter the browser. */
window.EmergencyPanel={mount(main,{apiBase,renderBeaconReports}){
  let completedSensors=[];
  let tasks=[],sensorTasks=[],people=[],busy=false,error='',filter='todo',pending=false;
  const e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const labels={unassigned:'未分派',todo:'待接取',waiting_upload:'處理中',parts:'待料',done:'已完成'};
  const sensorLevels={YELLOW:'黃燈',FLASHING_RED:'閃紅燈',RED:'紅燈',MAINTENANCE:'維修燈'};
  // Display order only. Preserve the API order for equal levels.
  const lampRank={RED:3,FLASHING_RED:2,YELLOW:1};
  function renderSensors(){
    if(!sensorTasks.length)return '';
    // Match canHandleSensor + supervisor in sensorDispatch. This is a shared
    // assignment queue, so the worker's attendance check does not apply here.
    const supervisors=people.filter(p=>p.supervisor===true&&p.account!=null&&['機電','管理員'].includes(p.role?.trim()))
      .sort((a,b)=>a.account-b.account)
      .map(p=>e(p.username||p.account)+(p.group?'（'+e(p.group)+'）':'')).join('、');
    return `<section aria-label="烽火台工單"><h3>烽火台工單</h3>
      ${sensorTasks.map(task=>`<article class="card card-body" style="margin-bottom:16px">
        <h4>${e(task.title)}</h4>
        <p>設備：${e(task.equipmentId)} · 異常等級：${e(sensorLevels[task.level])}</p>
        ${task.phase==='awaiting_assignment'&&!task.assigned
          ? `<p>狀態：待主管指派</p><p>目前負責主管：<strong>${supervisors||'目前沒有具指派權限的主管'}</strong></p>`
          : `<p>狀態：${e(task.phase==='review'?'待主管覆核':labels[task.status])} · 處理人：${task.assigned?'已指派':'未分派'}</p>`}
        <details><summary>燈號歷程</summary>${task.signals.map(signal=>`<p>${e(new Date(signal.at).toLocaleString())}
          ${e(sensorLevels[signal.from]||'未亮燈')} → ${e(sensorLevels[signal.to])}</p>`).join('')}</details>
      </article>`).join('')}</section>`;
  }
  async function call(path,body){
    const response=await window.DispatchAccess.request(apiBase+path,{method:body?'POST':'GET',cache:'no-store',signal:AbortSignal.timeout(20000),
      headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const result=await response.json();
    if(!response.ok)throw Error(result.message||'無法取得緊急案件');
    return result;
  }
  function draw(){
    if(!main.isConnected)return;
    tasks=tasks.filter(task=>(task.status!=='done'&&task.mobileStatus!=='done')||!Number(task.completedAt)||Date.now()<Number(task.completedAt)+14*86400000);
    const shown=tasks.filter(task=>(task.mobileStatus||task.status)===filter);
    const closed=filter==='done'&&completedSensors.length?renderBeaconReports(completedSensors,'',true):'';
    const sensors=filter==='done'?'':renderSensors();
    main.innerHTML=`<section><div class="view-head"><div><h2>緊急異常任務</h2><p>目前操作身分：系統管理員</p></div></div>
      <div class="toolbar">${Object.entries(labels).map(([key,label])=>`<button class="btn ${filter===key?'btn-primary':'btn-ghost'}" data-filter="${key}">${label}（${tasks.filter(t=>(t.mobileStatus||t.status)===key).length+(key==='done'?completedSensors.length:0)}）</button>`).join('')}<button class="btn btn-ghost" id="emergency-refresh">重新整理</button></div>
      <p role="alert">${e(error)}</p>${closed||sensors}${shown.length?shown.map(task=>`<article class="card card-body" style="margin-bottom:16px"><h3>${e(task.title)}</h3><p>${e(task.location)} · ${e(labels[task.mobileStatus||task.status])}</p>
      <p>事件：${e(task.externalEventId)} · 處理人：${e(task.assignedTo||'尚未接取')}</p><p style="white-space:pre-wrap">${e(task.description)}</p>
      ${(task.images||[]).filter(url=>/^https?:\/\//i.test(url)).map(url=>`<img src="${e(url)}" alt="現場照片" loading="lazy" style="max-width:240px;max-height:200px">`).join('')}
      ${task.status!=='done'?`<div class="toolbar"><select aria-label="出勤處理人" data-target="${e(task.id)}"><option value="">選擇出勤人員</option>${people.filter(p=>p.isPresent&&String(p.account)!==String(task.assignedToId)).map(p=>`<option value="${e(p.account)}">${e(p.username)}（${e(p.account)}）</option>`).join('')}</select><button class="btn btn-primary" data-transfer="${e(task.id)}" ${busy?'disabled':''}>${task.assignedToId==null?'分派':'轉派'}</button></div>`:''}
      ${task.status!=='done'&&task.assignedToId!=null?`<div class="toolbar">${task.mobileStatus==='todo'?`<button class="btn btn-primary" data-state="waiting_upload" data-id="${e(task.id)}" ${busy?'disabled':''}>開始處理</button>`:`<button class="btn btn-ghost" data-state="${task.mobileStatus==='parts'?'waiting_upload':'parts'}" data-id="${e(task.id)}" ${busy?'disabled':''}>${task.mobileStatus==='parts'?'恢復處理':'待料'}</button><button class="btn btn-primary" data-state="done" data-id="${e(task.id)}" ${busy?'disabled':''}>標記完成</button>`}</div>`:''}
      <details><summary>處理歷程</summary>${(task.timeline||[]).map(item=>`<p>${e(new Date(item.time).toLocaleString())} ${e(item.text)}</p>`).join('')}</details></article>`).join(''):closed||sensors?'':'<div class="card card-body">此分類目前沒有任務</div>'}</section>`;
    main.querySelector('#emergency-refresh').onclick=()=>void refresh();
    const assigneeDrafts=new Map();
    main.querySelectorAll('[data-target]').forEach(select=>{
      const task=tasks.find(task=>task.id===select.dataset.target);
      assigneeDrafts.set(task.id,window.WebActionGuards.trackAssignee(select,{key:`emergency:${task.id}`,title:task.title}));
    });
    main.querySelectorAll('[data-filter]').forEach(button=>button.onclick=()=>{filter=button.dataset.filter;draw();});
    main.querySelectorAll('[data-transfer]').forEach(button=>button.onclick=async()=>{
      if(busy)return;
      const task=tasks.find(t=>t.id===button.dataset.transfer),select=[...main.querySelectorAll('[data-target]')].find(s=>s.dataset.target===task.id);
      if(!select.value){error='請選擇出勤人員';draw();return;}
      busy=true;error='';
      try{const result=await call('/api/web/emergencies/'+encodeURIComponent(task.id)+'/transfer',{revision:task.revision,account:Number(select.value)});assigneeDrafts.get(task.id)?.saved();tasks=tasks.map(t=>t.id===task.id?result.task:t);}
      catch(err){error=err.message;}finally{busy=false;draw();}
    });
    const change=async(id,status)=>{
      if(busy)return;busy=true;error='';
      const task=tasks.find(t=>t.id===id);
      try{if(status==='done'&&!await window.WebActionGuards.confirmComplete(task))return;const result=await call('/api/web/emergencies/'+encodeURIComponent(id)+'/status',{revision:task.revision,status});tasks=tasks.map(t=>t.id===id?result.task:t);}
      catch(err){error=err.message;}finally{busy=false;draw();}
    };
    main.querySelectorAll('[data-state]').forEach(button=>button.onclick=()=>change(button.dataset.id,button.dataset.state));
  }
  async function refresh(){
    if(busy||pending||!main.isConnected)return;
    pending=true;
    try{
      const [incoming,roster]=await Promise.all([call('/api/web/emergencies'),call('/api/users')]);
      if(busy)return;
      tasks=incoming.tasks;
      sensorTasks=(incoming.sensorTasks??[]).filter(task=>task.level!=='MAINTENANCE').sort((a,b)=>(lampRank[b.level]??0)-(lampRank[a.level]??0));
      people=roster.users;error='';
      if(Array.isArray(incoming.completedSensorTasks)) completedSensors=incoming.completedSensorTasks;
      else {
        // Older API versions already expose the deduplicated cycles in reports.
        try {
          const {beaconReports}=await call('/api/reports/task-durations');
          const now=Date.now(),offset=8*3600000;
          completedSensors=beaconReports.filter(report=>{
            const approvedAt=report.closedAt??report.approvedAt;
            if(!approvedAt||approvedAt>now)return false;
            const expires=new Date(approvedAt+offset),month=expires.getUTCMonth();
            expires.setUTCFullYear(expires.getUTCFullYear()+2);
            if(expires.getUTCMonth()!==month)expires.setUTCDate(0);
            return now<expires.getTime()-offset;
          }).sort((a,b)=>(b.closedAt??b.approvedAt)-(a.closedAt??a.approvedAt));
        } catch { error='無法更新烽火台已完成案件，請重新整理。'; }
      }
    }catch(err){error=err.message;}finally{pending=false;if(!main.contains(document.activeElement)||!document.activeElement?.matches('input,select'))draw();}
  }
  draw();void refresh();
  const timer=setInterval(()=>{if(!main.isConnected){clearInterval(timer);return;}if(document.visibilityState==='visible'&&!main.querySelector('input:focus,select:focus'))void refresh();},30000);
}};
