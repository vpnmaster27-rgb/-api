import { randomBytes, createHash } from 'node:crypto';
import { withDb } from './db.js';
import { roleAccess } from './roleAccess.js';

export const tokenHash = (token) => createHash('sha256').update(token).digest('hex');
export const publicUser = (u) => ({ id: Number(u.id), account: Number(u.account), username: u.username, group: u.group_label ?? null, ...roleAccess(u), supervisor: u.supervisor === true, canCreateAccounts:u.can_create_accounts===true, mustChangePassword: u.must_change_password === true });
export async function issueSession(user, connection = null) {
  const token = randomBytes(32).toString('base64url');
  const insert = c => c.query('INSERT INTO public.app_sessions(token_hash,user_id,last_active_at) VALUES($1,$2,NOW())', [tokenHash(token), user.id]);
  if (connection) await insert(connection); else await withDb(insert);
  return { ...publicUser(user), token };
}
export async function requireSession(req, res, next) {
  if(req.authUser?.token_hash)return next();
  try {
    const token = req.get('Authorization')?.replace(/^Bearer /, '');
    if (!token) return res.status(401).json({ message: '請重新登入' });
    const [user] = await withDb(c => c.query(`SELECT u.*, s.token_hash, s.created_at AS session_created_at,
      p.can_settings,p.can_web,p.can_app,p.can_beacon
      FROM public.app_sessions s JOIN public.users u ON u.id=s.user_id
      LEFT JOIN dispatch_private.group_permissions p ON p.group_label=btrim(u.group_label)
      WHERE s.token_hash=$1`, [tokenHash(token)]));
    // Sessions persist until explicit logout, password change, or account removal.
    if (!user) return res.status(401).json({ message: '登入資格已失效，請重新登入' });
    req.authUser = user;
    req.authAccess = roleAccess(user);
    next();
  } catch (error) { next(error); }
}
