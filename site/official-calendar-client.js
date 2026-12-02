(function () {
  'use strict';
  const endpoint = 'https://imlldhntcnxuxagplqyv.supabase.co/functions/v1/official-calendar';
  let request;
  window.DispatchCalendar = {
    load() {
      if (!request) request = fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
        .then(async response => {
          if (!response.ok) throw new Error('官方日曆暫時無法讀取，請稍後重新開啟網站。');
          const data = await response.json();
          if (!Array.isArray(data.calendars)) throw new Error('官方日曆回應格式不正確。');
          return data.calendars.map(calendar => {
            const year = Number(calendar.year);
            const expected = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000;
            if (!Number.isInteger(year) || year < 2000 || year > 2200 || calendar.row_count !== expected
              || !Array.isArray(calendar.holidays) || !calendar.holidays.length
              || calendar.holidays.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(date) || !date.startsWith(year + '-'))) {
              throw new Error('官方日曆年度或日期驗證失敗。');
            }
            return { ...calendar, year };
          });
        }).catch(error => { request = null; throw error; });
      return request;
    },
    apply(calendars, target) {
      for (const calendar of calendars) target[calendar.year] = [...calendar.holidays];
    },
  };
})();
