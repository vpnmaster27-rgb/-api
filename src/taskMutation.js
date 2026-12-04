export const WEB_OPERATOR = '系統管理員';

export function mutationTime(value, fallback = Date.now()) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function assertLatestMutation(task, time) {
  if (mutationTime(task?.lastModifiedAt, 0) >= time) {
    throw Object.assign(new Error('已有時間較晚或相同的工單修改，請重新整理'), { status: 409 });
  }
}

export function stampTask(task, time, operator) {
  return { ...task, lastModifiedAt: time, lastModifiedBy: operator };
}
