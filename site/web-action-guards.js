/* Local UI safeguards; pending assignee selections are never submitted automatically. */
(function () {
  'use strict';
  const drafts = new Map();
  let confirmingLeave = false;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function confirmAction(title, message) {
    return new Promise(resolve => {
      const dialog = document.createElement('dialog');
      dialog.className = 'discard-form-dialog';
      dialog.setAttribute('role', 'alertdialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-labelledby', 'web-action-title');
      dialog.setAttribute('aria-describedby', 'web-action-description');
      dialog.setAttribute('closedby', 'none');
      dialog.innerHTML = `<h3 id="web-action-title">${escape(title)}</h3><p id="web-action-description">${escape(message)}</p>
        <div class="discard-form-actions"><button type="button" class="btn btn-ghost" data-action-back autofocus>返回</button><button type="button" class="btn btn-primary" data-action-confirm>確定</button></div>`;
      dialog.addEventListener('cancel', event => event.preventDefault());
      const overflow = document.body.style.overflow;
      const finish = result => {
        dialog.close(); dialog.remove(); document.body.style.overflow = overflow; resolve(result);
      };
      dialog.querySelector('[data-action-back]').onclick = () => finish(false);
      dialog.querySelector('[data-action-confirm]').onclick = () => finish(true);
      document.body.appendChild(dialog);
      document.body.style.overflow = 'hidden';
      dialog.showModal();
    });
  }

  function trackAssignee(select, { key, title }) {
    const initial = select.value;
    const saved = drafts.get(key);
    if (saved) {
      if (saved.value === initial) drafts.delete(key);
      else {
        select.value = saved.value;
        // Keep the draft if a refreshed roster temporarily lacks the selected person.
        if (select.value !== saved.value) {
          const option = document.createElement('option');
          option.value = saved.value; option.textContent = saved.label;
          select.appendChild(option); select.value = saved.value;
        }
        drafts.set(key, { ...saved, initial, select });
      }
    }
    select.addEventListener('change', () => {
      if (select.value === initial) drafts.delete(key);
      else drafts.set(key, { value: select.value, initial, label: select.selectedOptions?.[0]?.textContent || select.value, title, select });
    });
    return { saved() { drafts.delete(key); } };
  }

  // Capture navigation before existing handlers change the selected task or redraw a page.
  document.addEventListener('click', async event => {
    const target = event.target instanceof Element ? event.target : event.target?.parentElement;
    if (!target) return;
    const action = target.closest('.nav-item, .mn-item, .wo-card, tr[data-wo], #ds-back, [data-filter], #emergency-refresh, [data-status], [data-state]')
      || (target.matches('.sheet-backdrop') ? target : null);
    if (!action) return;
    const pending = [...drafts.entries()].filter(([, draft]) => draft.select.isConnected);
    if (!pending.length) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (confirmingLeave) return;
    confirmingLeave = true;
    try {
      const names = [...new Set(pending.map(([, draft]) => draft.title))].join('、');
      if (!await confirmAction('是否放棄尚未套用的處理人變更？', `「${names}」已選擇新的處理人，但尚未按下變更或分派。按「確定」放棄選擇並繼續；按「返回」保留選擇。`)) return;
      for (const [key, draft] of pending) { draft.select.value = draft.initial; drafts.delete(key); }
      if (action.isConnected) action.click();
    } finally { confirmingLeave = false; }
  }, true);

  window.WebActionGuards = {
    trackAssignee,
    confirmComplete(task) {
      return confirmAction('確認標記完成', `確定將「${task.title || '未命名案件'}」標記為已完成？${task.no ? ` 工單編號：${task.no}。` : ''}按「確定」送出，按「返回」維持目前狀態。`);
    },
  };
})();
