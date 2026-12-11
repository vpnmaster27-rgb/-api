/**
 * 伺服器時間，以及台北時區「今天 09:00 / 下一次 09:00」的時間戳。
 *
 * 名冊同步以伺服器時間為準：即使使用者的電腦時間或時區不正確，
 * 仍以 Asia/Taipei 判斷日期，避免雲端主機使用 UTC 時偏移八小時。
 */
import {taipeiDateKey,TASK_TIME_ZONE} from './taskDates.js';
export function serverClock(now=Date.now()) {

  const todayNineAt = Date.parse(`${taipeiDateKey(now)}T09:00:00+08:00`);

  let nextNineAt;
  if (now < todayNineAt) {
    nextNineAt = todayNineAt;
  } else {
    nextNineAt = todayNineAt + 86400000;
  }

  const timeZone=TASK_TIME_ZONE;

  return { serverNow: now, timeZone, todayNineAt, nextNineAt };
}
