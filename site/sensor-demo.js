(() => {
  const apiOrigin = ['localhost', '127.0.0.1'].includes(location.hostname)
    ? 'http://localhost:3000'
    : 'https://dispatch-api-nrv9.onrender.com';
  const api = apiOrigin + '/api/sensor-demo/sessions';
  const labels = { YELLOW: '黃燈', FLASHING_RED: '閃紅燈', RED: '紅燈' };
  const phases = {
    idle: '未分派', awaiting_assignment: '待主管分派', assigned: '待技師接取',
    in_progress: '處理中', in_review: '待主管覆核', done: '已完成',
  };
  const messages = {
    signal: '燈號已更新', assign: '三張工單已分派', claim: '三張工單已接取',
    draft: '草稿已儲存', submit: '已送主管覆核', reject: '已退回給處理人', approve: '覆核通過，已模擬消除此感測器的燈號',
  };
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const root = document.querySelector('#demo');
  const message = document.querySelector('#message');
  const reset = document.querySelector('#new-session');
  const drafts = new Map();
  let id = sessionStorage.getItem('sensor-demo-session');
  let state;
  let busy = false;
  const light = level => labels[level] ?? '已消燈';

  async function fetchState(path = '', body) {
    const response = await fetch(api + path, {
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(75000),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.message ?? '模擬 API 錯誤'), { data, status: response.status });
    return data;
  }

  async function perform(operation) {
    if (busy) return;
    busy = true;
    document.querySelectorAll('button, textarea, select, input').forEach(control => { control.disabled = true; });
    message.textContent = '處理中…';
    try {
      message.textContent = await operation();
    } catch (error) {
      if (error.data?.sensors) state = error.data;
      message.textContent = error.message;
    } finally {
      busy = false;
      reset.disabled = false;
      if (state) render();
    }
  }

  function start(reuse = false) {
    return perform(async () => {
      if (reuse && id) {
        try {
          state = await fetchState('/' + id);
          return '已載入模擬工單。';
        } catch (error) {
          if (error.status !== 404) throw error;
        }
      }
      state = await fetchState('', {});
      id = state.id;
      sessionStorage.setItem('sensor-demo-session', id);
      drafts.clear();
      return '六張工單已預建。請選擇一顆感測器發送異常燈號。';
    });
  }

  function historyText(event) {
    if (event.action === 'signal') return `${light(event.from)} → ${light(event.to)}`;
    if (event.action === 'clear') return `回傳消燈（${event.sensorId}）`;
    return [messages[event.action], event.worker, event.text, event.note].filter(Boolean).join(' · ');
  }

  function workForm(sensor) {
    const form = {
      awaiting_assignment: `<label>分派給 <select>${state.workers.map(worker => `<option>${escape(worker)}</option>`).join('')}</select></label>
        <button type="button" data-action="assign">主管分派</button>`,
      assigned: '<button type="button" data-action="claim">技師接取</button>',
      in_progress: `<label>處理紀錄<textarea maxlength="2000">${escape(drafts.get(sensor.id) ?? sensor.draft)}</textarea></label>
        <div class="row"><button type="button" data-action="draft">儲存草稿</button><button type="button" data-action="submit">送主管覆核</button></div>`,
      in_review: `<p>送審內容：${escape(sensor.draft)}</p>
        <div class="row"><label>退回原因 <input maxlength="500"></label><button type="button" data-action="reject">主管退回</button>
        <button type="button" data-action="approve">主管覆核通過</button></div>`,
    };
    if (!sensor.level) return '<p>目前沒有顯示中的工單。</p>';
    return `<section><h3>目前顯示的工單</h3>
      <p>異常等級：${light(sensor.level)}　狀態：${phases[sensor.phase]}</p>
      ${sensor.worker ? `<p>處理人：${escape(sensor.worker)}</p>` : ''}
      ${sensor.reviewNote ? `<p>${escape(sensor.reviewNote)}</p>` : ''}
      ${form[sensor.phase] ?? ''}</section>`;
  }

  function render() {
    const expanded = new Set([...root.querySelectorAll('details[open]')].map(details => details.dataset.detail));
    root.innerHTML = `<h2>${escape(state.equipment.name)} · ${escape(state.equipment.id)}</h2>
      <p>設備目前仍亮燈的感測器：${state.activeLights.length} 顆</p>
      <div class="sensor-grid">${state.sensors.map(sensor => `<article class="sensor stack" data-sensor="${sensor.id}">
        <h2 class="row">${escape(sensor.name)} <span class="signal signal-${sensor.level ?? 'off'}">${light(sensor.level)}</span></h2>
        <div class="row">${state.levels.map(level => `<button type="button" data-action="signal" data-level="${level}">送出${light(level)}</button>`).join('')}</div>
        ${workForm(sensor)}
        <details data-detail="${sensor.id}-orders" ${expanded.has(sensor.id+'-orders') ? 'open' : ''}>
          <summary>查看後台三張工單</summary>
          <table><thead><tr><th>等級</th><th>顯示</th><th>狀態</th><th>處理人</th></tr></thead>
          <tbody>${sensor.orders.map(order => `<tr><td>${light(order.level)}</td><td>${order.visible ? '顯示' : '隱藏'}</td><td>${phases[order.status]}</td><td>${escape(order.worker ?? '—')}</td></tr>`).join('')}</tbody></table>
        </details>
        <details data-detail="${sensor.id}-history" ${expanded.has(sensor.id+'-history') ? 'open' : ''}>
          <summary>處理與燈號歷程</summary>
          ${sensor.history.length ? `<ol>${sensor.history.map(event => `<li>第 ${event.cycle} 次 · ${new Date(event.at).toLocaleTimeString()} · ${escape(historyText(event))}</li>`).join('')}</ol>` : '<p>尚無紀錄。</p>'}
        </details>
      </article>`).join('')}</div>`;
  }

  root.addEventListener('input', event => {
    if (event.target.matches('textarea')) drafts.set(event.target.closest('[data-sensor]').dataset.sensor, event.target.value);
  });
  root.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const card = button.closest('[data-sensor]');
    const sensor = state.sensors.find(item => item.id === card.dataset.sensor);
    const action = button.dataset.action;
    const worker = card.querySelector('select')?.value ?? sensor.worker;
    const draft = card.querySelector('textarea')?.value;
    const note = card.querySelector('input')?.value;
    void perform(async () => {
      const path = `/${id}/sensors/${sensor.id}/`;
      let revision = sensor.revision;
      if (action === 'signal' && draft !== undefined && draft !== sensor.draft) {
        state = await fetchState(path + 'draft', { revision, worker, text: draft });
        revision = state.sensors.find(item => item.id === sensor.id).revision;
      }
      state = await fetchState(path + action, {
        revision, worker, text: draft, note, level: button.dataset.level,
        ...(action === 'signal' && { eventId: crypto.randomUUID() }),
      });
      drafts.delete(sensor.id);
      return messages[action];
    });
  });
  reset.addEventListener('click', () => void start());
  setInterval(async () => {
    if (!state || busy || document.visibilityState !== 'visible') return;
    const currentId = id;
    const currentState = state;
    try {
      const latest = await fetchState('/' + currentId);
      if (busy || id !== currentId || state !== currentState) return;
      if (latest.sensors.every((sensor, index) => sensor.revision === state.sensors[index].revision)) return;
      state = latest;
      render();
    } catch (error) {
      if (!busy && id === currentId && error.status === 404) message.textContent = '模擬已結束，請開啟新的模擬。';
    }
  }, 10000);
  void start(true);
})();
