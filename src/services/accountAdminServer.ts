import { createClient } from '@supabase/supabase-js';
import type { Request, Response } from 'express';
export async function accountAdmin(req: Request, res: Response) {
 const reply=(body:unknown,status=200)=>res.status(status).json(body);
 if(req.method!=='POST') return reply({error:'Method not allowed'},405);
 try {
 const db=createClient((process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL)!,process.env.SUPABASE_SERVICE_ROLE_KEY!,{auth:{persistSession:false}});
 const token=req.get('Authorization')?.replace(/^Bearer /i,'');
 if(!token) return reply({error:'Unauthorized'},401);
 const {data:{user},error}=await db.auth.getUser(token);
 if(error||!user) return reply({error:'Unauthorized'},401);
 const {data:admin}=await db.from('account_profiles').select('role,status,expires_at').eq('id',user.id).single();
 if(!admin||admin.role!=='admin'||admin.status!=='active'||(admin.expires_at&&Date.parse(admin.expires_at)<=Date.now())) return reply({error:'Forbidden'},403);
 const b=req.body;
 if(b.action==='status'){
 if(b.id===user.id||!['active','locked'].includes(b.status)) return reply({error:'Invalid status'},400);
 const {error}=await db.from('account_profiles').update({status:b.status}).eq('id',b.id).select('id').single();
 if(error) return reply({error:error.message},400);
 return reply({success:true});
 }
 if(b.action!=='create') return reply({error:'Invalid action'},400);
 const username=String(b.username||'').trim().toLowerCase();
 if(!/^[a-z0-9_.-]{3,64}$/.test(username)||typeof b.password!=='string'||b.password.length<8||!['admin','accountant','user'].includes(b.role)) return reply({error:'Tên đăng nhập, mật khẩu hoặc quyền không hợp lệ.'},400);
 if(b.role!=='admin'&&(!Number.isInteger(b.days)||b.days<1||b.days>3660)) return reply({error:'Thời hạn không hợp lệ.'},400);
 const email=username+'@hoadondientu.vn';
 const {data,error:createError}=await db.auth.admin.createUser({email,password:b.password,email_confirm:true});
 if(createError||!data.user) return reply({error:createError?.message||'Cannot create account'},400);
 const {error:profileError}=await db.from('account_profiles').insert({id:data.user.id,username,email:String(b.email||email),full_name:String(b.fullName||username),role:b.role,status:'active',expires_at:b.role==='admin'?null:new Date(Date.now()+b.days*86400000).toISOString()});
 if(profileError){await db.auth.admin.deleteUser(data.user.id);return reply({error:profileError.message},400);}
 return reply({success:true});
 }catch{return reply({error:'Không thể xử lý yêu cầu.'},500);}
}
