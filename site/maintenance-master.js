(() => {
  const labels = {facilities:'大樓', floors:'樓層', spaces:'空間', categories:'設備類別', models:'型號', assets:'設備'};
  const refs = {floor_id:'floors', space_id:'spaces', category_id:'categories', model_id:'models'};
  const cycles = ['日','週','月','季','半年','年'];
  const required = ['name','source_name','display_name','external_code','floor_id','space_id'];
  const columns = {facilities:['name','external_code'], floors:['name','category','level_order'],
    spaces:['source_name','display_name','floor_id'], categories:['name','description'], models:['model_number','manufacturer','category_id'],
    assets:['name','space_id','category_id','tag_number','maintenance_minutes']};

  const strokeOrder=new Intl.Collator('zh-Hant-TW-u-co-stroke',{numeric:true,sensitivity:'base'});
  function sortGroup(text) {
    if(/^[a-z]/i.test(text)) return 0;
    if(/^\d/.test(text)) return 1;
    return /^\p{Script=Han}/u.test(text)?2:3;
  }
  function compareValues(left,right,key,direction) {
    const a=String(left??'').trim().normalize('NFKC'), b=String(right??'').trim().normalize('NFKC');
    if(!a||!b) return Number(!a)-Number(!b);
    if(key==='cycle') return direction*(cycles.indexOf(a)-cycles.indexOf(b));
    if(['level_order','maintenance_minutes','people','minutes'].includes(key)) return direction*(Number(a)-Number(b));
    return direction*(sortGroup(a)-sortGroup(b)||strokeOrder.compare(a,b));
  }

  function el(tag,text,cls) {
    const node=document.createElement(tag);
    if(text!=null) node.textContent=text;
    if(cls) node.className=cls;
    return node;
  }
  function button(title,handler,primary=false) {
    const b=el('button',title,primary?'btn btn-primary':'btn');
    b.type='button'; b.onclick=handler;
    return b;
  }
  function field(label,control) {
    const wrap=el('label',null,'mm-field');
    wrap.append(el('span',label),control);
    return wrap;
  }
  function option(value,label) { return new Option(label,value); }
  async function request(base,path,options={}) {
    const response=await window.DispatchAccess.request(base+'/api/web/maintenance/'+path,{cache:'no-store',signal:AbortSignal.timeout(65000),...options});
    if(!response.ok) {
      const body=await response.json().catch(()=>({}));
      throw Object.assign(new Error(response.status===404?'API 找不到主檔端點，請確認已連到新版 API。':body.message||'無法讀取主檔（HTTP '+response.status+'）'),{errors:body.errors,status:response.status});
    }
    return response.status===204?null:response.json();
  }
  function editDialog(host,title,save) {
    const dialog=el('dialog',null,'mm-dialog'), form=el('form'), body=el('div',null,'mm-fields');
    const error=el('p',null,'mm-error'), actions=el('div',null,'mm-actions');
    error.setAttribute('role','alert');
    const cancel=button('取消',()=>dialog.close()), submit=el('button','儲存','btn btn-primary');
    submit.type='submit'; actions.append(cancel,submit);
    form.append(el('h2',title),body,error,actions); dialog.append(form); host.append(dialog);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.oncancel=e=>{if(submit.disabled)e.preventDefault();};
    form.onsubmit=async e=>{
      e.preventDefault(); submit.disabled=cancel.disabled=true; error.textContent='';
      try { await save(form); dialog.close(); }
      catch(err) { error.textContent=err.message; }
      finally { submit.disabled=cancel.disabled=false; }
    };
    return {body,dialog};
  }

  async function mount(host,base,view,onImported) {
    const panel=el('section',null,'card card-body mm-panel');
    const status=el('p','正在讀取主檔…'), toolbar=el('div',null,'mm-tools'), results=el('div',null,'table-wrap');
    status.setAttribute('role','status'); panel.append(toolbar,status,results); host.replaceChildren(panel);
    let catalog, routines, facility='', section='assets', search='';
    const references=new Map();
    let sortIndex=view==='routines'?1:0, direction=1;
    const rowName=(type,row)=>type==='spaces'?row.source_name+(row.display_name!==row.source_name?' · '+row.display_name:''):
      type==='models'?row.manufacturer+' · '+row.model_number:row.name;
    function valueText(key,row) {
      if(refs[key]) {
        const target=references.get(refs[key]).get(row[key]);
        return target?rowName(refs[key],target):'';
      }
      return row[key]??'';
    }
    async function reload(notice='') {
      try {
        [catalog,routines]=await Promise.all([request(base,'catalog'),view==='routines'?request(base,'routines'):[]]);
        if(!panel.isConnected)return;
        references.clear();
        for(const type of Object.values(refs)){
          const index=new Map();
          for(const row of catalog[type].rows) if(!index.has(row.id))index.set(row.id,row);
          references.set(type,index);
        }
        facility=facility||catalog.facilities.rows[0]?.id||'';
        renderTools(); list();
        if(notice) status.textContent=notice+'　'+status.textContent;
      } catch(error) {
        status.textContent=(notice?notice+'　':'')+error.message;
        toolbar.replaceChildren(button('重新讀取',()=>reload()));
        results.replaceChildren();
      }
    }
    function renderTools() {
      const buildings=el('select');
      catalog.facilities.rows.forEach(r=>buildings.add(option(r.id,r.name)));
      buildings.value=facility; buildings.onchange=()=>{facility=buildings.value;renderTools();list();};
      toolbar.replaceChildren(field('大樓',buildings));
      if(view==='catalog') {
        const types=el('select');
        Object.entries(labels).forEach(([key,label])=>types.add(option(key,label)));
        types.value=section;
        types.onchange=()=>{section=types.value;search='';sortIndex=0;direction=1;renderTools();list();};
        toolbar.append(field('主檔種類',types));
      }
      const input=el('input'); input.type='search';input.placeholder=view==='catalog'?'輸入名稱、位置或編號':'輸入任務或設備名稱';input.value=search;
      input.oninput=()=>{search=input.value;list();}; toolbar.append(field('搜尋',input));
      if(view==='routines'){
        const file=el('input');file.type='file';file.accept='.xlsx';file.hidden=true;
        file.onchange=()=>{const book=file.files[0];file.value='';if(book)void importBook(book);};
        const download=button('下載空白表格',async()=>{
          download.disabled=true;
          try{
            const res=await window.DispatchAccess.request(base+'/api/web/maintenance/forms/template');
            if(!res.ok)throw Error('無法下載空白表格');
            const link=el('a');link.href=URL.createObjectURL(await res.blob());
            link.download='例行任務表單.xlsx';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
          }catch(e){status.textContent=e.message;}finally{download.disabled=false;}
        });
        const upload=button('匯入表單',()=>file.click());
        upload.disabled=!routines.some(r=>r.facilityId===facility);
        toolbar.append(button('新增例行任務',()=>editRoutine(),true),download,file,upload,el('small','先建立本棟例行任務，再整批匯入。重複工項以新表單取代，其他工項保留。'));
      }
    }
    function formDialog(title){
      const dialog=el('dialog',null,'mm-dialog mm-import');
      const content=el('div'),actions=el('div',null,'mm-actions');
      dialog.append(el('h2',title),content,actions);
      dialog.addEventListener('close',()=>dialog.remove(),{once:true});
      panel.append(dialog);dialog.showModal();
      return {dialog,content,actions};
    }
    function preview(host,group){
      const list=el('ol');
      for(const q of group.questions){
        const li=el('li');
        li.append(el('strong',q.label+(q.unit?'（'+q.unit+'）':'')),el('div',[q.type,q.target,q.method,q.options.join('、')].filter(Boolean).join(' · ')));
        list.append(li);
      }
      host.append(el('h3',group.name+'　'+group.questions.length+' 題'),list);
    }
    async function importBook(file){
      const {dialog,content,actions}=formDialog('匯入例行任務表單');
      const url='?facility='+encodeURIComponent(facility);
      const opts={method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file};
      const close=button('返回',()=>dialog.close());
      function showError(error,writing=false){
        dialog.oncancel=null;
        const uncertain=writing&&(!error.status||error.status>=500);
        content.replaceChildren(el('p',uncertain?'未能確認寫入結果，請重新讀取後再核對。':error.message,'mm-error'));
        if(error.errors){
          const list=el('ul');
          for(const msg of error.errors)list.append(el('li',msg));
          content.append(list);
        }
        actions.replaceChildren(close);close.focus();
      }
      content.append(el('p','正在核對 '+file.name+' 的工項、對象與題目…'));
      try{
        if(!/\.xlsx$/i.test(file.name)||file.size>4*1024*1024)throw Error('請選擇 4 MB 以內的 .xlsx 檔案。');
        const {forms,token}=await request(base,'forms/preview'+url,opts);
        if(!dialog.open)return;
        const building=catalog.facilities.rows.find(r=>r.id===facility)?.name;
        content.replaceChildren(el('p',building+' · '+forms.length+' 個工項。每張同名工單都需個別填寫，包含日後派發的工單。'));
        const replacing=forms.filter(f=>f.previous&&f.previous!==f.version);
        if(replacing.length)content.append(el('p','將替換以下工項的題目，已完成的填答紀錄會保留。'+replacing.map(f=>f.name).join('、'),'mm-error'));
        forms.forEach(f=>preview(content,f));
        actions.append(close,button('確認匯入',async()=>{
          dialog.oncancel=e=>e.preventDefault();
          actions.replaceChildren(el('span','正在匯入…'));
          try{
            const data=await request(base,'forms/import'+url+'&token='+token,opts);
            dialog.close();onImported?.(facility,forms);await reload('已匯入 '+data.count+' 個工項，共 '+data.total+' 題。');
          }catch(error){showError(error,true);}
        },true));close.focus();
      }catch(error){showError(error);}
    }
    function list() {
      const table=el('table',null,'data'), head=table.createTHead().insertRow(), body=table.createTBody();
      const headers=view==='catalog'?[...columns[section].map(k=>catalog[section].fields[k]),'操作']:['名稱','週期','人數','操作'];
      headers.forEach((h,i)=>{
        const th=el('th');
        th.scope='col';
        head.append(th);
        if(i===headers.length-1) {
          th.textContent=h;
          return;
        }
        const active=i===sortIndex, ascending=active&&direction===1;
        if(active) th.setAttribute('aria-sort',ascending?'ascending':'descending');
        const toggle=el('button',h,'mm-sort');
        toggle.type='button';
        toggle.title=ascending?'改為降冪排列':'改為升冪排列';
        const arrow=el('span',active?(ascending?'▲':'▼'):'△');
        arrow.setAttribute('aria-hidden','true');
        toggle.append(arrow);
        toggle.onclick=()=>{
          direction=ascending?-1:1;
          sortIndex=i;
          list();
          results.querySelectorAll('.mm-sort')[i].focus({preventScroll:true});
        };
        th.append(toggle);
      });
      const query=search.trim().toLocaleLowerCase();
      const assets=new Map(catalog.assets.rows.map(a=>[a.id,a]));
      const equipmentNames=row=>row.assetIds.map(id=>assets.get(id)?.name||id).join('、');
      const items=view==='catalog'?catalog[section].rows.filter(r=>r.facility_id===facility):routines.filter(r=>r.facilityId===facility);
      if(view==='catalog') {
        const key=columns[section][sortIndex], first=columns[section][0];
        items.sort((a,b)=>compareValues(valueText(key,a),valueText(key,b),key,direction)
          ||compareValues(valueText(first,a),valueText(first,b),first,1));
      } else {
        const key=['name','cycle','people'][sortIndex];
        items.sort((a,b)=>compareValues(a[key],b[key],key,direction)
          ||compareValues(a.name,b.name,'name',1));
      }
      let count=0;
      for(const row of items) {
        let cells;
        if(view==='catalog') cells=columns[section].map(k=>valueText(k,row));
        else {
          cells=[row.name,row.cycle,row.people+' 人'];
        }
        const searchValues=view==='catalog'?cells:[...cells,equipmentNames(row),row.minutes,row.dispatchTime];
        if(!searchValues.join(' ').toLocaleLowerCase().includes(query))continue;
        const tr=body.insertRow(); count++;
        cells.forEach((v,i)=>{
          const td=tr.insertCell();
          td.textContent=v===''?(view==='catalog'&&columns[section][i]==='maintenance_minutes'?'待填':'—'):v;
        });
        const ops=tr.insertCell();
        if(view==='routines'){
          ops.className='mm-routine-actions';
          ops.append(button('檢視內容',()=>{
            const {dialog,content,actions}=formDialog(row.name);
            dialog.setAttribute('aria-label',row.name+' 任務內容');
            const summary=el('dl',null,'mm-routine-summary');
            for(const [name,value] of [
              ['預估時間',row.minutes==null?'待補設備工時':row.minutes+' 分鐘'],
              ['發佈時間',row.dispatchTime??'08:00'],
              ['設備',equipmentNames(row)||'尚未對應設備'],
            ])summary.append(el('dt',name),el('dd',value));
            content.append(summary);
            if(row.form?.questions?.length)preview(content,{name:'表單內容',questions:row.form.questions});
            else content.append(el('h3','表單內容'),el('p','尚未匯入表單。'));
            const close=button('關閉',()=>dialog.close());
            actions.append(close);close.focus({preventScroll:true});
          }));
        }
        ops.append(button('編輯',()=>view==='catalog'?editRow(row):editRoutine(row)));
      }
      results.replaceChildren(table);
      status.textContent=count?'顯示 '+count+' 筆，共 '+items.length+' 筆。':'沒有符合條件的資料。';
      if(view==='routines'&&routines.some(r=>!r.revision||!r.dispatchTime)) {
        status.textContent+=' 目前 API 版本過舊，發佈時間暫顯示預設值。請重新啟動 API 並重新整理網頁後再儲存。';
      }
    }
    function editRow(row) {
      const fields=catalog[section].fields, inputs=[], extraInputs=[];
      const {dialog,body}=editDialog(panel,'編輯'+labels[section],async()=>{
        const changed=entries=>Object.fromEntries(entries.filter(([,input,initial])=>input.value!==initial).map(([k,input])=>[k,input.value||null]));
        await request(base,'catalog/'+section+'/'+encodeURIComponent(row.id),{method:'PATCH',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({revision:row.revision,changes:changed(inputs),extra:changed(extraInputs)})});
        await reload('已儲存'+labels[section]+'。');
      });
      Object.entries(fields).forEach(([key,label])=>{
        let input;
        if(refs[key]) {
          input=el('select'); input.add(option('','請選擇'));
          catalog[refs[key]].rows.filter(r=>r.facility_id===facility).forEach(r=>input.add(option(r.id,rowName(refs[key],r))));
        } else {
          input=el(['description','property_memo'].includes(key)?'textarea':'input');
          if(['maintenance_minutes','level_order','mezzanine_order'].includes(key)){
            input.type='number';input.step=key==='maintenance_minutes'?'1':'any';if(key==='maintenance_minutes')input.min='1';
          }
        }
        input.required=required.includes(key)||(section==='assets'&&key==='category_id')||(section==='models'&&['manufacturer','model_number'].includes(key));
        input.value=row[key]??'';inputs.push([key,input,input.value]);body.append(field(label,input));
      });
      if(Object.keys(row.extra).length) {
        const details=el('details'), grid=el('div',null,'mm-fields');
        details.className='mm-wide'; details.append(el('summary','其他 COBie 欄位'),grid);body.append(details);
        for(const [key,value] of Object.entries(row.extra)) {
          const input=el('input'); input.value=value??'';
          extraInputs.push([key,input,input.value]);grid.append(field(key,input));
        }
      }
      dialog.showModal();
    }
    function editRoutine(row) {
      const assets=catalog.assets.rows.filter(a=>a.active&&a.facility_id===facility), selected=new Set(row?.assetIds);
      const name=el('input'), cycle=el('select'), people=el('input'), searchBox=el('input');
      const pick=el('div',null,'mm-picker'), estimate=el('p');
      const time=el('select'), minutes=el('input');
      const {dialog,body}=editDialog(panel,row?'編輯例行任務':'新增例行任務',async()=>{
        if(routines.some(r=>!r.revision||!r.dispatchTime)) throw new Error('目前 API 尚未支援新版欄位，請重新啟動 API 並重新整理網頁。');
        const result=await request(base,row?'routines/'+row.id:'routines',{method:row?'PATCH':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
          name:name.value,cycle:cycle.value,people:Number(people.value),assetIds:[...selected],facilityId:facility,
          revision:row?.revision,formVersion:row?.form?.version,dispatchTime:time.value,manualMinutes:minutes.value===''?null:Number(minutes.value)})});
        if(!row)search='';
        await reload(row?'已更新例行任務。':'已新增例行任務。');
      });
      name.required=true;name.maxLength=120;cycles.forEach(c=>cycle.add(option(c,c)));people.type='number';people.min='1';people.step='1';people.required=true;
      for(let i=0;i<48;i++) {
        const label=String(Math.floor(i/2)).padStart(2,'0')+(i%2?':30':':00');
        time.add(option(label,label));
      }
      time.value=row?.dispatchTime??'08:00';
      name.value=row?.name??''; cycle.value=row?.cycle??cycles[0]; people.value=row?.people??1;
      minutes.type='number'; minutes.min='1'; minutes.step='1'; minutes.value=row?.manualMinutes??'';
      minutes.oninput=updateTotal;
      searchBox.type='search';searchBox.placeholder='設備名稱、類別、空間或標籤';
      const table=el('table'), header=table.createTHead().insertRow(), rows=table.createTBody();
      table.setAttribute('aria-label','選擇設備');
      const headings=['選取','設備名稱','設備類別','所在空間','標籤編號','單台保養時間（分鐘）'];
      for(const title of headings) {
        const th=el('th',title); th.scope='col'; header.append(th);
      }
      pick.append(table);
      function updateTotal(){
        const checked=assets.filter(a=>selected.has(a.id));
        const missing=checked.filter(a=>a.maintenance_minutes==null);
        const auto=checked.length&&!missing.length?checked.reduce((sum,a)=>sum+Number(a.maintenance_minutes),0):row?.legacyMinutes;
        minutes.placeholder=auto?'自動計算 '+auto:'請輸入分鐘數';
        estimate.textContent='已選 '+checked.length+' 台。'+(minutes.value?'手動設定 '+minutes.value+' 分鐘，清空可恢復自動計算。':
          auto?'預估 '+auto+' 分鐘。'+(missing.length?'部分設備尚未填寫工時，沿用任務預設值。':''):
          '請填寫預估時間，或選擇已設定工時的設備。');
      }
      function showAssets(){
        rows.replaceChildren();
        pick.scrollTop=0;
        const query=searchBox.value.trim().toLowerCase();
        for(const a of assets) {
          const values=[a.name,valueText('category_id',a),valueText('space_id',a),a.tag_number];
          if(!values.join(' ').toLowerCase().includes(query))continue;
          const tr=rows.insertRow();
          const cb=el('input');cb.type='checkbox';cb.checked=selected.has(a.id);
          cb.setAttribute('aria-label','選取 '+values.filter(Boolean).join('，'));
          tr.insertCell().append(cb);
          for(const value of values) tr.insertCell().textContent=value||'—';
          tr.insertCell().textContent=a.maintenance_minutes??'待填';
          tr.onclick=event=>{if(event.target!==cb)cb.click();};
          cb.onchange=()=>{if(cb.checked)selected.add(a.id);else selected.delete(a.id);updateTotal();};
        }
        if(!rows.rows.length) {
          const empty=rows.insertRow().insertCell();
          empty.colSpan=headings.length; empty.textContent='沒有符合的設備。';
        }
      }
      searchBox.oninput=showAssets;pick.classList.add('mm-wide');estimate.className='mm-wide';
      if(row?.form)body.append(el('p','編輯任務將保留現有表單與填答紀錄。','mm-wide'));
      body.append(field('名稱',name),field('週期',cycle),field('人數',people),field('發佈時間',time),
        el('small','重新排程後生效。08:35 派發 08:35～13:00 前的任務；13:00 派發 13:00～18:00 前的任務；18:00 派發當天 18:00～隔天 08:35 前的任務。','mm-wide'),
        field('預估時間（分鐘）',minutes),field('搜尋設備',searchBox),estimate,pick);
      showAssets();updateTotal();dialog.showModal();
    }
    await reload();
  }
  window.MaintenanceMaster={mount,loadRoutines:base=>request(base,'routines')};
})();

