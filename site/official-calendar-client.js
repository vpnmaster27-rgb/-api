(function () {
  'use strict';
  const endpoint = 'https://imlldhntcnxuxagplqyv.supabase.co/functions/v1/official-calendar';
  const cacheKey = 'dispatch-official-calendars-v1';
  const yearFormatter = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Taipei', year: 'numeric' });
  let cached;
  try {
    const saved = JSON.parse(localStorage.getItem(cacheKey));
    if (Array.isArray(saved?.calendars) && saved.calendars.length) cached = saved;
  } catch { /* A browser without storage can still load the calendar. */ }
  let request;
  window.DispatchCalendar = {
    readCached() {
      return cached?.calendars || [];
    },
    load() {
      const year = yearFormatter.format(new Date());
      if (cached?.fetchedYear === year) return Promise.resolve(cached.calendars);
      if (!request) request = fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
        .then(async response => {
          if (!response.ok) throw new Error('官方日曆暫時無法讀取，請稍後重新開啟網站。');
          const data = await response.json();
          if (!Array.isArray(data.calendars) || !data.calendars.length) throw new Error('官方日曆回應格式不正確。');
          const calendars = data.calendars.map(calendar => {
            const year = Number(calendar.year);
            const expected = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000;
            if (!Number.isInteger(year) || year < 2000 || year > 2200 || calendar.row_count !== expected
              || !Array.isArray(calendar.holidays) || !calendar.holidays.length
              || calendar.holidays.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(date) || !date.startsWith(year + '-'))) {
              throw new Error('官方日曆年度或日期驗證失敗。');
            }
            return { ...calendar, year };
          });
          cached = { fetchedYear: year, calendars };
          try { localStorage.setItem(cacheKey, JSON.stringify(cached)); } catch { /* Keep the current tab's copy. */ }
          return calendars;
        }).finally(() => { request = null; });
      return request;
    },
    apply(calendars, target) {
      for (const calendar of calendars) target[calendar.year] = [...calendar.holidays];
    },
  };
})();
