import type { User } from '@supabase/supabase-js';

export function accountFromAuth(user: User) {
 const m = user.app_metadata || {};
 const role = ['admin','accountant','user'].includes(m.role) ? String(m.role) : 'user';
 const status: 'active'|'locked' = m.status === 'active' ? 'active' : 'locked';
 return {id:user.id,email:user.email,username:typeof m.username==='string'?m.username:user.email||user.id,fullName:typeof m.full_name==='string'?m.full_name:'',role,status,expiresAt:typeof m.expires_at==='string'?m.expires_at:null,createdAt:user.created_at,lastLogin:user.last_sign_in_at,lastSeenAt:typeof m.last_seen_at==='string'?m.last_seen_at:null};
}
export function activeAccount(user: User) {
 const p=accountFromAuth(user);
 if(p.status!=='active') return false;
 if(p.expiresAt===null) return p.role==='admin';
 const expiry=Date.parse(p.expiresAt);
 return Number.isFinite(expiry)&&expiry>Date.now();
}
