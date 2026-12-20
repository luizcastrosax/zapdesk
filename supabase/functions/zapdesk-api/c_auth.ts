import bcrypt from 'npm:bcryptjs@2.4.3';
import { SignJWT, jwtVerify } from 'npm:jose@5.9.6';
import { all, fail, get, settings } from './core.ts';
// ===================== Autenticação =====================
export const PERMISSIONS = ['inbox.ver_todos', 'inbox.transferir', 'contatos.editar', 'contatos.exportar',
  'crm.usar', 'crm.ver_todos', 'campanhas.gerenciar', 'relatorios.ver', 'admin.configurar'];
const ROLE_LEVEL: Record<string, number> = { agent: 1, supervisor: 2, admin: 3 };

export async function key() { return new TextEncoder().encode((await settings()).jwt_secret); }
export async function sign(user: any) {
  return await new SignJWT({ role: user.role }).setProtectedHeader({ alg: 'HS256' }).setSubject(String(user.id))
    .setIssuedAt().setExpirationTime('12h').sign(await key());
}
export async function verifyToken(token: string) {
  const { payload } = await jwtVerify(token, await key());
  const user = await get('select id, name, email, role, status, active, max_concurrent from users where id = ?', Number(payload.sub));
  if (!user || !user.active) throw fail(401, 'usuário inativo');
  user.permissions = await permissionsOf(user);
  return user;
}
export async function permissionsOf(user: any): Promise<string[]> {
  if (user.role === 'admin') return [...PERMISSIONS];
  const explicit = (await all('select permission from user_permissions where user_id = ?', user.id)).map(r => r.permission);
  if (user.role === 'supervisor') return [...new Set([...PERMISSIONS.filter(p => p !== 'admin.configurar'), ...explicit])];
  return explicit;
}
export const hasPerm = (user: any, perm: string) => user.permissions?.includes(perm);
export const isManager = (user: any) => ROLE_LEVEL[user.role] >= ROLE_LEVEL.supervisor;
export async function userDepartments(userId: number): Promise<number[]> {
  return (await all('select department_id from user_departments where user_id = ?', userId)).map(r => r.department_id);
}
export async function publicUser(u: any) {
  return { id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, max_concurrent: u.max_concurrent,
    departments: await userDepartments(u.id), permissions: await permissionsOf(u) };
}
export async function login(email: string, password: string) {
  const user = await get('select * from users where email = ? and active = 1', String(email || '').toLowerCase());
  if (!user || !bcrypt.compareSync(String(password || ''), user.password_hash)) return null;
  return { token: await sign(user), user: await publicUser(user) };
}
export const hashPassword = (p: string) => bcrypt.hashSync(p, 10);

