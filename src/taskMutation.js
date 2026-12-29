export const WEB_OPERATOR = '系統管理員';

// The first writer holding the dispatch transaction wins. Client clocks never arbitrate.
export function mutationTime(previous) {
  const prior=Number(previous?.lastModifiedAt)||0;
  const now=Date.now();
  return prior===now || (prior>now && prior-now<1000) ? prior+1 : now;
}

export function assertLatestMutation(task, baseVersion) {
  if (task && Number(task.lastModifiedAt||0)!==baseVersion) {
    throw Object.assign(new Error('已有其他操作先送達後台，請重新整理後再操作'), {status:409});
  }
}

export function stampTask(task, time, operator) {
  return { ...task, lastModifiedAt: time, lastModifiedBy: operator };
}
