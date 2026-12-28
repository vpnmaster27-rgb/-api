(() => {
  let token = '',
    root,
    base,
    data,
    report,
    tab = 'report',
    editing = null,
    generation = 0;
  const labels = {
    report: '營運統計',
    facilities: '建物',
    floors: '樓層',
    spaces: '空間',
    postings: '人員派駐',
    links: '外部編號',
    sops: 'SOP 版本',
  };
  const kinds = { repair: '叫修', maintenance: '工單', manual: '手動緊急通報', partner: '外部緊急通報', beacon: '烽火台' };
  const states = {
    done: '已完成',
    waiting_upload: '處理中',
    vendor: '轉派廠商處理中',
    todo: '待接單',
    parts: '等待材料',
    pending: '待派工',
    progress: '處理中',
    MAINTENANCE: '維修燈',
    review: '待覆核',
    idle: '待命',
    unassigned: '未指派',
    uploaded: '已上傳',
  };
  const actions = {
    maintenance_closed: '改為維修燈，自動結案',
    clear: '覆核解除',
    reject: '覆核退回',
    submit: '送審',
    claim: '接單',
    signal: '告警',
    assign: '指派',
  };
  const esc = (x) =>
    String(x ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  const el = (s) => root.querySelector(s);
  const time = (t) =>
    t ? new Date(Number(t)).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '—';
  const mins = (t) => (t == null ? '—' : (t / 60000).toFixed(1) + ' 分');
  const day = (d) => (typeof d === 'string' ? d.slice(0, 10) : '');
  const lookup = (list, id) => list.find((a) => String(a.id ?? a.account) === String(id))?.name || id || '—';
  const option = (id, name) => `<option value="${esc(id)}">${esc(name)}</option>`;
  const opts = (list) =>
    list.map((a) => option(a.id ?? a.account, a.name + (a.tag_number ? ' · ' + a.tag_number : ''))).join('');
  const table = (head, rows) =>
    `<div class="ops-table"><table><thead><tr>${head.map((h) => '<th>' + h + '</th>').join('')}</tr></thead><tbody>${rows.map((row) => '<tr>' + row.map((cell) => '<td>' + cell + '</td>').join('') + '</tr>').join('')}</tbody></table>${rows.length ? '' : '<p>這個範圍沒有資料</p>'}</div>`;
  async function api(path, body) {
    const res = await fetch(base + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      cache: 'no-store',
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 404 && ['operations/master', 'operations/sites'].includes(path)) {
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base, location.href).hostname);
      throw Error(local
        ? '本機 API 尚未提供營運管理。請先初始化營運資料表，再重新啟動新版本機 API。'
        : '線上 API 尚未提供營運管理。請先初始化營運資料表，再部署新版 API。');
    }
    const value = await res.json();
    if (!res.ok) {
      if (res.status === 401) {
        token = '';
        login();
      }
      throw Error(value.message || '無法讀取，請重新登入');
    }
    return value;
  }
  const ops = (path, body) => api('operations/' + path, body);
  function error(e) {
    if (el('[role=alert]')) el('[role=alert]').textContent = e.message;
  }
  function login() {
    generation++;
    data = null;
    editing = null;
    report = null;
    tab = 'report';
    root.innerHTML =
      '<section class="ops"><form class="ops-box"><h2>營運管理</h2><p>使用現有主管或管理員帳號查看跨案場資料。</p><label>帳號<input required name="account" inputmode="numeric"></label><label>密碼<input required type="password" name="password"></label><button>進入管理</button><div role="alert"></div></form></section>';
    el('form').onsubmit = async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      form.querySelector('button').disabled = true;
      try {
        // Check module availability before creating a persistent session on an older API.
        await ops('sites');
        const user = await api('login', Object.fromEntries(new FormData(form)));
        token = user.token;
        if (!user.supervisor && !user.isAdmin) {
          await api('session/logout', {});
          token = '';
          throw Error('需使用主管或管理員帳號');
        }
        await load();
      } catch (e) {
        token = '';
        login();
        error(e);
      } finally {
        form.querySelector('button').disabled = false;
      }
    };
  }
  async function load() {
    const gen = ++generation;
    const result = await ops('master');
    if (gen !== generation) return;
    data = result;
    editing = null;
    if (!data.editable) tab = 'report';
    root.innerHTML = `<section class="ops"><div class="ops-bar">${Object.entries(labels)
      .filter(([key]) => data.editable || key === 'report')
      .map(([id, title]) => `<button data-tab="${id}">${title}</button>`)
      .join(
        ''
      )}<button id="ops-out">登出管理</button></div><div role="alert"></div><div id="ops-panel"></div></section>`;
    el('#ops-out').onclick = async () => {
      try {
        await api('session/logout', {});
      } finally {
        token = '';
        data = null;
        report = null;
        login();
      }
    };
    root.querySelectorAll('[data-tab]').forEach(
      (b) =>
        (b.onclick = () => {
          tab = b.dataset.tab;
          editing = null;
          render();
        })
    );
    render();
  }
  function render() {
    generation++;
    el('[role=alert]').textContent = '';
    root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('chosen', b.dataset.tab === tab));
    if (tab === 'report') dashboard();
    else master();
  }
  function dependent(form, field, list, empty) {
    const select = form.elements[field],
      site = form.elements.facility_id;
    const refresh = () => {
      select.innerHTML = option('', empty) + opts(list.filter((x) => x.facility_id === site.value));
    };
    site.addEventListener('change', refresh);
    refresh();
  }
  function master() {
    const d = data,
      site = opts(d.facilities),
      people = opts(d.people);
    const text = (key, title, required = false, type = 'text') =>
      `<label>${title}<input type="${type}" name="${key}" ${required ? 'required' : ''} value="${esc(editing?.[key] ?? '')}"></label>`;
    const select = (key, title, options, optional = false) =>
      `<label>${title}<select name="${key}" ${optional ? '' : 'required'}>${option('', optional ? '不限／未設定' : '請選擇') + options}</select></label>`;
    const siteField = select('facility_id', '建物', site, tab === 'sops');
    const fields = {
      facilities:
        text('external_code', '建物代碼', true) +
        text('name', '名稱', true) +
        text('short_name', '簡稱') +
        text('district', '區域') +
        text('site_type', '案場類型') +
        text('owner_type', '業主分類') +
        text('address', '地址') +
        select('director', '主任', people, true) +
        text('starts', '起始日', false, 'date') +
        text('ends', '結束日', false, 'date') +
        select('active', '狀態', option('true', '啟用') + option('false', '停用')),
      floors: siteField + text('name', '樓層名稱', true),
      spaces: siteField + select('floor_id', '樓層', '') + text('name', '空間名稱', true),
      postings:
        siteField +
        select('account', '人員', people) +
        select('kind', '類型', option('主要', '主要') + option('支援', '支援')) +
        text('department', '部門') +
        text('duty', '職務') +
        select('manager', '直屬主管', people, true) +
        text('starts', '起始日', true, 'date') +
        text('ends', '結束日', false, 'date'),
      links:
        select(
          'entity',
          '資料類型',
          ['建物', '人員', '設備', '叫修', '工單', '緊急事件', '手動通報', 'SOP'].map((v) => option(v, v)).join('')
        ) +
        text('local_id', '本機 ID／人員帳號', true) +
        text('origin', '外部系統名稱', true) +
        text('external_id', '外部編號', true),
      sops:
        text('code', '文件編號', true) +
        text('title', '文件名稱', true) +
        text('version', '版本', true) +
        siteField +
        select('asset_id', '設備', '', true) +
        text('category', '適用叫修類別') +
        text('url', 'HTTPS 文件網址', true, 'url'),
    };
    const columns = {
      facilities: {
        external_code: '代碼',
        name: '建物',
        id: '本機 ID',
        district: '區域',
        director: '主任',
        active: '狀態',
      },
      floors: { facility_id: '建物', name: '樓層' },
      spaces: { facility_id: '建物', floor_id: '樓層', name: '空間' },
      postings: {
        facility_id: '建物',
        account: '人員',
        kind: '派駐',
        duty: '職務',
        manager: '主管',
        starts: '起始日',
        ends: '結束日',
      },
      links: { entity: '類型', local_id: '本機 ID', origin: '來源', external_id: '外部編號', active: '狀態' },
      sops: {
        id: '本機 ID',
        code: '編號',
        title: '文件',
        version: '版本',
        facility_id: '建物',
        asset_id: '設備',
        category: '類別',
        active: '狀態',
      },
    }[tab];
    const related = {
      account: d.people,
      manager: d.people,
      director: d.people,
      facility_id: d.facilities,
      floor_id: d.floors,
      asset_id: d.assets,
    };
    const editable = ['facilities', 'postings'].includes(tab),
      disable = ['links', 'sops'].includes(tab);
    const hint = {
      links: '僅保存本機對照，不傳送資料。',
      sops: '同編號及適用範圍發布新版本後，舊版轉為歷史。適用類別須與叫修類別一致。',
      postings: '日期含首尾日。主要派駐不可重疊，支援可跨棟。',
      floors: '修改現有樓層請至「大樓主檔」。',
      spaces: '修改現有空間請至「大樓主檔」。',
    };
    const rows = d[tab].map((row, i) => [
      ...Object.keys(columns).map((k) =>
        esc(
          related[k] ? lookup(related[k], row[k]) : k === 'active' ? (row.active ? '啟用' : '停用') : row[k] || '—'
        )
      ),
      editable || (disable && row.active) ? `<button data-row="${i}">${editable ? '編輯' : '停用'}</button>` : '',
    ]);
    el('#ops-panel').innerHTML =
      `<div class="ops-box"><h3>${editing ? '編輯' : '新增'}${labels[tab]}</h3><p>${hint[tab] || ''}</p><form>${fields[tab]}<button>儲存</button>${editing ? '<button type="button" id="ops-cancel">取消</button>' : ''}</form></div>${table([...Object.values(columns), ''], rows)}`;
    const form = el('form');
    if (tab === 'spaces') dependent(form, 'floor_id', d.floors, '選擇樓層');
    if (tab === 'sops') dependent(form, 'asset_id', d.assets, '不限設備');
    if (tab === 'facilities') form.elements.active.value = String(editing?.active ?? true);
    if (editing) {
      for (const field of form.querySelectorAll('select')) field.value = editing[field.name] ?? '';
      el('#ops-cancel').onclick = () => {
        editing = null;
        render();
      };
    }
    async function save(body, button) {
      button.disabled = true;
      try {
        await ops('master/' + tab, body);
        if (tab === 'facilities') window.dispatchEvent(new Event('dispatch-sites-changed'));
        await load();
      } catch (e) {
        error(e);
      } finally {
        button.disabled = false;
      }
    }
    form.onsubmit = (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      if (editing) Object.assign(body, { id: editing.id, rev: editing.rev });
      if (tab === 'facilities') body.active = body.active === 'true';
      if (tab === 'sops' && !confirm('確認發布此版本？同範圍的現行版本將停用。')) return;
      save(body, form.querySelector('button'));
    };
    root.querySelectorAll('[data-row]').forEach(
      (btn) =>
        (btn.onclick = () => {
          const row = d[tab][btn.dataset.row];
          if (editable) {
            editing = row;
            render();
            el('form').scrollIntoView({ block: 'center' });
          } else if (confirm('確定停用此筆資料？')) save({ id: row.id }, btn);
        })
    );
  }
  function dashboard() {
    el('#ops-panel').innerHTML =
      `<form class="ops-box"><label>案場<select name="facility_id">${option('', '全部建物') + opts(data.facilities)}</select></label><label>設備<select name="asset"></select></label><label>類型<select name="kind">${
        option('', '全部類型') +
        Object.entries(kinds)
          .map((x) => option(...x))
          .join('')
      }</select></label><label>從<input type="date" name="from"></label><label>至<input type="date" name="to"></label><button>查詢</button></form><div id="ops-result"></div>`;
    const form = el('form');
    dependent(form, 'asset', data.assets, '全部設備');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const gen = ++generation;
      const params = new URLSearchParams(new FormData(form));
      params.set('site', params.get('facility_id'));
      el('#ops-result').textContent = '整理案件中…';
      el('[role=alert]').textContent = '';
      try {
        if (params.get('from') && params.get('to') && params.get('from') > params.get('to'))
          throw Error('結束日不可早於開始日');
        const result = await ops('report?' + params);
        if (gen !== generation) return;
        report = result;
        draw();
      } catch (e) {
        if (gen === generation) {
          el('#ops-result').textContent = '';
          error(e);
        }
      }
    };
    form.requestSubmit();
  }
  function draw() {
    const { summary: s, rows } = report;
    const hasBeacons = rows.some((r) => r.kind === 'emergency' && r.cycle);
    const metrics = [
      ['待接單', rows.filter((r) => r.status === 'todo').length],
      [
        '處理中',
        rows.filter((r) => ['waiting_upload', 'uploaded', 'progress', 'in_progress'].includes(r.status)).length,
      ],
      ['案件', s.total],
      ['完成', s.completed],
      ['已逾期未結', s.late],
      ['期限內完成／已到期', s.onTime + ' / ' + s.due],
      ['待覆核', rows.filter((r) => r.status === 'review').length],
      ...(hasBeacons ? [['烽火台事件', rows.filter((r) => r.cycle).length]] : []),
      ['轉派次數', s.transfers],
      ['末段淨工時', s.hours.toFixed(1) + ' 小時'],
    ];
    const breakdown = (title, get) => {
      const groups = new Map();
      for (const r of rows) {
        const group = get(r);
        for (const name of Array.isArray(group) ? group : [group || '未記錄']) {
          if (!groups.has(name)) groups.set(name, { count: 0, done: 0, late: 0 });
          const v = groups.get(name);
          v.count++;
          if (r.done) v.done++;
          else if (r.due && r.due < Date.now()) v.late++;
        }
      }
      const detail = [...groups.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .map(([name, v]) => [esc(name), v.count, v.done, v.late]);
      return `<details><summary>${title} · ${detail.length}</summary>${table([title, '總數', '完成', '逾期未結'], detail)}</details>`;
    };
    const head = [
      '類型',
      '案件',
      '建物',
      '處理人',
      '狀態',
      '排程／建單',
      '接單',
      '完工',
      '淨工時',
      ...(hasBeacons ? ['烽火台燈號持續', '覆核退回'] : []),
    ];
    const values = rows.map((r) => [
      r.kind === 'emergency' ? (r.cycle ? kinds.beacon : kinds.partner) : kinds[r.kind],
      r.title,
      r.site ? lookup(data.facilities, r.site) : r.building || '—',
      r.person || '—',
      states[r.status] || r.status,
      time(r.date),
      time(r.acceptedAt),
      time(r.at),
      mins(r.elapsed),
      ...(hasBeacons ? (r.cycle ? [mins(r.alarmDuration), r.rejected ?? '—'] : ['', '']) : []),
    ]);
    el('#ops-result').innerHTML =
      `<div class="ops-metrics">${metrics.map(([k, v]) => `<div>${k}<strong>${v}</strong></div>`).join('')}</div>
    <p>以台灣日期篩選。無排程或建單日期 ${report.undated} 筆僅列入不限期間。無期限 ${s.missingDue} 筆不計準時率。工時自接單起算，扣除暫停，轉派只計最後一段。</p>
    <div class="ops-box">${breakdown('各案場', (r) => (r.site ? lookup(data.facilities, r.site) : r.building))}${breakdown('處理人', (r) => r.person)}${breakdown('工作類別', (r) => r.category)}${breakdown('關聯設備', (r) => r.assets.map((id) => lookup(data.assets, id) + ' · ' + id))}</div>
    <button id="ops-csv">匯出 CSV</button><div id="ops-detail"></div>${table(
      [...head, ''],
      values.map((v, i) => [...v.map(esc), `<button data-history="${i}">歷程</button>`])
    )}`;
    el('#ops-csv').onclick = () => {
      const csv = [head, ...values]
        .map((row) =>
          row
            .map(
              (x) =>
                '"' +
                String(x ?? '')
                  .replace(/^([\s]*[=+@-])/, "'$1")
                  .replaceAll('"', '""') +
                '"'
            )
            .join(',')
        )
        .join('\r\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
      a.download = '營運統計.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    root
      .querySelectorAll('[data-history]')
      .forEach((b) => (b.onclick = () => history(rows[b.dataset.history]).catch(error)));
  }
  async function history(r) {
    const box = el('#ops-detail');
    const gen = ++generation;
    const { events, files, info } = await ops(
      'history/' + r.kind + '/' + encodeURIComponent(r.id) + (r.cycle ? '?cycle=' + r.cycle : '')
    );
    if (gen !== generation) return;
    box.innerHTML = `<div class="ops-box"><h3>${esc(r.title)} · ${esc(r.id)}</h3><p>${esc([info?.floor, info?.space, info?.asset, info?.location, info?.description, ...(info?.sops || []).map((s) => s.code + ' ' + s.version)].filter(Boolean).join(' · '))}</p>${table(
      ['時間', '動作', '操作人', '狀態', '對象／原因'],
      events.map((e) =>
        [
          time(e.occurred_at),
          actions[e.action] || e.action,
          e.operator_name || '—',
          states[e.status] || e.status,
          e.detail?.reason || e.detail?.target || '—',
        ].map(esc)
      )
    )}<div class="ops-images"></div></div>`;
    box.scrollIntoView({ block: 'start' });
    if (/^data:image\/(jpeg|png|webp);base64,/.test(info?.photo)) {
      const original = document.createElement('img');
      original.src = info.photo;
      original.alt = '原始照片';
      original.onclick = () => original.classList.toggle('full');
      box.querySelector('.ops-images').append(original);
    }
    for (const f of files) {
      const img = document.createElement('img');
      img.alt = f.stage + '照片';
      img.src = (await ops('file/' + f.id + '?preview=1')).uri;
      img.onclick = async () => {
        img.src = (await ops('file/' + f.id)).uri;
        img.classList.toggle('full');
      };
      if (gen !== generation) return;
      box.querySelector('.ops-images').append(img);
    }
  }
  window.Operations = {
    mount(node, url) {
      generation++;
      root = node;
      base = url;
      if (token)
        load().catch((e) => {
          login();
          error(e);
        });
      else login();
    },
  };
})();
