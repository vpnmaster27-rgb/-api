(() => {
  const labels = {facilities:'大樓', floors:'樓層', spaces:'空間', categories:'設備類別', models:'型號', assets:'設備'};
  const refs = {floor_id:'floors', space_id:'spaces', category_id:'categories', model_id:'models'};
  const cycles = ['日','週','月','季','半年','年'];
  const required = ['name','source_name','display_name','external_code','floor_id','space_id'];
  const columns = {facilities:['name','external_code'], floors:['name','category','level_order'],
    spaces:['source_name','display_name','floor_id'], categories:['name','description'], models:['model_number','manufacturer','category_id'],
    assets:['name','space_id','category_id','tag_number','maintenance_minutes']};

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
    const response=await fetch(base+'/api/web/maintenance/'+path,{cache:'no-store',signal:AbortSignal.timeout(65000),...options});
    if(!response.ok) {
      const body=await response.json().catch(()=>({}));
      throw new Error(response.status===404?'API 找不到主檔端點，請確認已連到新版 API。':body.message||'無法讀取主檔（HTTP '+response.status+'）');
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

  async function mount(host,base,view) {
    const panel=el('section',null,'card card-body mm-panel');
    const status=el('p','正在讀取主檔…'), toolbar=el('div',null,'mm-tools'), results=el('div',null,'table-wrap');
    status.setAttribute('role','status'); panel.append(toolbar,status,results); host.replaceChildren(panel);
    let catalog, routines, facility='', section='assets', search='';
    const rowName=(type,row)=>type==='spaces'?row.source_name+(row.display_name!==row.source_name?' · '+row.display_name:''):
      type==='models'?row.manufacturer+' · '+row.model_number:row.name;
    function valueText(key,row) {
      if(refs[key]) {
        const target=catalog[refs[key]].rows.find(r=>r.id===row[key]);
        return target?rowName(refs[key],target):'';
      }
      return row[key]??'';
    }
    async function reload(notice='') {
      try {
        [catalog,routines]=await Promise.all([request(base,'catalog'),view==='routines'?request(base,'routines'):[]]);
        if(!panel.isConnected)return;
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
      buildings.value=facility; buildings.onchange=()=>{facility=buildings.value;list();};
      toolbar.replaceChildren(field('大樓',buildings));
      if(view==='catalog') {
        const types=el('select');
        Object.entries(labels).forEach(([key,label])=>types.add(option(key,label)));
        types.value=section;
        types.onchange=()=>{section=types.value;search='';renderTools();list();};
        toolbar.append(field('主檔種類',types));
      }
      const input=el('input'); input.type='search';input.placeholder=view==='catalog'?'輸入名稱、位置或編號':'輸入任務或設備名稱';input.value=search;
      input.oninput=()=>{search=input.value;list();}; toolbar.append(field('搜尋',input));
      if(view==='routines') toolbar.append(button('新增例行任務',addRoutine,true));
    }
    function list() {
      const table=el('table',null,'data'), head=table.createTHead().insertRow(), body=table.createTBody();
      const headers=view==='catalog'?[...columns[section].map(k=>catalog[section].fields[k]),'操作']:['名稱','週期','人數','設備','預估時間'];
      headers.forEach(h=>head.append(el('th',h)));
      const query=search.trim().toLocaleLowerCase();
      const assets=new Map(catalog.assets.rows.map(a=>[a.id,a]));
      const items=view==='catalog'?catalog[section].rows.filter(r=>r.facility_id===facility):routines.filter(r=>r.facilityId===facility);
      let count=0;
      for(const row of items) {
        let cells;
        if(view==='catalog') cells=columns[section].map(k=>valueText(k,row));
        else {
          const names=row.assetIds.map(id=>assets.get(id)?.name||id);
          cells=[row.name,row.cycle,row.people+' 人',names.join('、')||'尚未對應設備',
            row.minutes==null?'待補設備工時':row.minutes+' 分鐘'+(row.legacyMinutes&&(!names.length||row.missing)?'（原工項工時）':'')];
        }
        if(!cells.join(' ').toLocaleLowerCase().includes(query))continue;
        const tr=body.insertRow(); count++;
        cells.forEach((v,i)=>{
          const td=tr.insertCell();
          if(view==='routines'&&i===3&&row.assetIds.length>3) {
            const details=el('details'); details.append(el('summary',row.assetIds.length+' 台設備'),el('p',v));td.append(details);
          } else td.textContent=v===''?(view==='catalog'&&columns[section][i]==='maintenance_minutes'?'待填':'—'):v;
        });
        if(view==='catalog') tr.insertCell().append(button('編輯',()=>editRow(row)));
      }
      results.replaceChildren(table);
      status.textContent=count?'顯示 '+count+' 筆，共 '+items.length+' 筆。':'沒有符合條件的資料。';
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
    function addRoutine() {
      const assets=catalog.assets.rows.filter(a=>a.active&&a.facility_id===facility), selected=new Set();
      const name=el('input'), cycle=el('select'), people=el('input'), searchBox=el('input');
      const pick=el('div',null,'mm-picker'), estimate=el('p');
      const {dialog,body}=editDialog(panel,'新增例行任務',async()=>{
        if(!selected.size)throw new Error('請至少選擇一台設備。');
        await request(base,'routines',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
          name:name.value,cycle:cycle.value,people:Number(people.value),assetIds:[...selected],facilityId:facility})});
        search=''; await reload('已新增例行任務。');
      });
      name.required=true;name.maxLength=120;cycles.forEach(c=>cycle.add(option(c,c)));people.type='number';people.min='1';people.step='1';people.value='1';people.required=true;
      searchBox.type='search';searchBox.placeholder='設備名稱、空間或標籤';
      function updateTotal(){
        const checked=assets.filter(a=>selected.has(a.id));
        const missing=checked.filter(a=>a.maintenance_minutes==null);
        estimate.textContent='已選 '+checked.length+' 台，'+(missing.length?'請先至大樓主檔補時間：'+missing.map(a=>a.name).join('、'):
          '預估 '+checked.reduce((sum,a)=>sum+a.maintenance_minutes,0)+' 分鐘。');
      }
      function showAssets(){
        pick.replaceChildren();
        const query=searchBox.value.trim().toLowerCase();
        for(const a of assets) {
          const text=[a.name,valueText('space_id',a),a.tag_number].filter(Boolean).join(' · ');
          if(!text.toLowerCase().includes(query))continue;
          const cb=el('input');cb.type='checkbox';cb.checked=selected.has(a.id);
          cb.onchange=()=>{if(cb.checked)selected.add(a.id);else selected.delete(a.id);updateTotal();};
          const line=el('label');line.append(cb,document.createTextNode(text+'（'+(a.maintenance_minutes==null?'待填時間':a.maintenance_minutes+' 分鐘')+'）'));pick.append(line);
        }
        if(!pick.childElementCount)pick.textContent='沒有符合的設備。';
      }
      searchBox.oninput=showAssets;pick.classList.add('mm-wide');estimate.className='mm-wide';
      body.append(field('名稱',name),field('週期',cycle),field('人數',people),field('搜尋設備',searchBox),pick,estimate);
      showAssets();updateTotal();dialog.showModal();
    }
    await reload();
  }
  window.MaintenanceMaster={mount,loadRoutines:base=>request(base,'routines')};
})();

