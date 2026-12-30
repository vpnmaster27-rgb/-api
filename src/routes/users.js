import {appScope} from '../appScope.js';
import { Router } from 'express';
import { withDb,withDispatchTransaction } from '../db.js';
import { serverClock } from '../serverClock.js';
import {requireSession,publicUser} from '../authSessions.js';
import {createAccount} from '../accountCreation.js';
import {loadRosterSchedules,rosterAttendance} from '../rosterAttendance.js';

export const usersRouter = Router();

export async function createAccountHandler(req,res,next){
  try{
    const user=await withDispatchTransaction(conn=>createAccount(conn,req.authUser,req.body));
    res.status(201).set('Cache-Control','no-store').json({user:publicUser(user),message:'帳號已建立，首次登入需設定密碼'});
  }catch(error){
    if(error.status)return res.status(error.status).json({message:error.message});
    if(error.code==='23505')return res.status(409).json({message:'此員編或姓名已存在，請確認後再新增'});
    next(error);
  }
}
usersRouter.post('/users',requireSession,createAccountHandler);

/**
 * GET /api/users
 *
 * 技師名冊的資料來源：Supabase public.users.username 欄位。
 * 回傳登入識別碼與顯示名稱／群組；password 永遠不會離開伺服器。
 *
 * 前端停留在「技師名冊」時會定時輪詢這支端點，
 * 因此在資料庫更新使用者後，名冊會自動跟著變動。
 */
usersRouter.get('/users', roster);
usersRouter.get('/users/app',requireSession,roster);
async function roster(req,res,next) {
  try {
    const now=Date.now();
    const users = await withDb(async (conn) => {
      const schedule=await loadRosterSchedules(conn,now);
      const rows = await conn.query(
        'SELECT id, account, username, group_label AS "group", role, supervisor, is_present FROM public.users ORDER BY id',
      );
      const scope=!req.webUser && req.authUser && await appScope(conn,req.authUser);
      return (rows ?? []).filter(row=>!scope||scope.member(row.account)).map((row) => ({
        id: Number(row.id),
        account: row.account == null ? null : Number(row.account),
        username: String(row.username ?? '').trim(),
        group: row.group == null ? null : String(row.group).trim(),
        role:typeof row.role==='string'?row.role.trim():null,
        supervisor: row.supervisor === true,
        isPresent: row.is_present === true,
        ...rosterAttendance(row.account,schedule,now),
      }));
    });

    // 資料隨時可能被 Access 修改，不讓瀏覽器或代理快取
    res.set('Cache-Control', 'no-store');
    res.json({
      users,
      count: users.length,
      source: 'public.users.username',
      // 一併回傳伺服器時間，前端以它記錄同步時間並重排下一次 09:00
      ...serverClock(now),
    });
  } catch (err) {
    return next(err);
  }
}
