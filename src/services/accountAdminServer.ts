import { createClient } from '@supabase/supabase-js';
import type { User } from '@supabase/supabase-js';
import type { Request, Response } from 'express';
import { accountFromAuth, activeAccount } from './accountAuthPolicy';
const url=()=>process.env.VITE_SUPABASE_URL||process.env.SUPABASE_URL||'';
const opts={auth:{persistSession:false,autoRefreshToken:false}};
const adminClient=()=>createClient(url(),process.env.SUPABASE_SERVICE_ROLE_KEY||'',opts);
async function allUsers(db:ReturnType<typeof adminClient>):Promise<User[]> {
 const users:User[]=[];
 for(let page=1;page<=1000;page++){
  const {data,error}=await db.auth.admin.listUsers({page,perPage:100});
  if(error) throw error;
  users.push(...data.users);
  if(data.users.length<100) return users;
 }
 throw new Error('Account list too large');
}
export async function accountAdmin(req:Request,res:Response) {
 res.set('Cache-Control','no-store');
 const reply=(body:unknown,status=200)=>res.status(status).json(body);
 try {
 const db=adminClient();
 const token=req.get('Authorization')?.replace(/^Bearer /i,'');
 if(!token) return reply({error:'Phiên đăng nhập không hợp lệ.'},401);
 const {data:{user},error}=await db.auth.getUser(token);
 if(error||!user||!activeAccount(user)) return reply({error:'Phiên đăng nhập không hợp lệ.'},403);
 const b=req.body||{};
 if(b.action==='heartbeat'){
  const {error}=await db.auth.admin.updateUserById(user.id,{app_metadata:{last_seen_at:new Date().toISOString()}});
  return error?reply({error:'Không thể cập nhật trạng thái.'},503):reply({success:true});
 }
 if(accountFromAuth(user).role!=='admin') return reply({error:'Không có quyền quản trị.'},403);
 if(b.action==='reset-password'){
  if(typeof b.id!=='string'||b.id===user.id||typeof b.password!=='string'||b.password.length<8||b.password.length>72) return reply({error:'Mật khẩu phải có từ 8 đến 72 ký tự.'},400);
  const {data,error}=await db.auth.admin.getUserById(b.id);
  if(error||!data.user||accountFromAuth(data.user).role==='admin') return reply({error:'Không thể đặt lại mật khẩu tài khoản này.'},403);
  const result=await db.auth.admin.updateUserById(b.id,{password:b.password});
  return result.error?reply({error:'Không thể đặt lại mật khẩu.'},400):reply({success:true});
 }
 if(b.action==='list') return reply({success:true,users:(await allUsers(db)).map(accountFromAuth)});
 if(b.action==='status'||b.action==='renew'){
  if(typeof b.id!=='string'||b.id===user.id) return reply({error:'Tài khoản không hợp lệ.'},400);
  const {data,error}=await db.auth.admin.getUserById(b.id);
  if(error||!data.user) return reply({error:'Không tìm thấy tài khoản.'},404);
  const target=data.user,p=accountFromAuth(target);
  let changes:Record<string,unknown>;
  if(b.action==='status'){
   if(!['active','locked'].includes(b.status)) return reply({error:'Trạng thái không hợp lệ.'},400);
   if(p.role==='admin') return reply({error:'Không thể khóa tài khoản quản trị qua chức năng này.'},400);
   changes={status:b.status};
  }else{
   if(p.role==='admin'||!Number.isInteger(b.days)||b.days<1||b.days>3660||!Number.isSafeInteger(b.amount)||b.amount<=0) return reply({error:'Thời hạn hoặc số tiền không hợp lệ.'},400);
   const old=Date.parse(p.expiresAt||'');
   const expires_at=new Date(Math.max(Number.isFinite(old)?old:0,Date.now())+b.days*86400000).toISOString();
   changes={expires_at,last_renewal:{paid_amount:b.amount,days:b.days,at:new Date().toISOString(),admin_id:user.id,old_expiry:p.expiresAt,new_expiry:expires_at}};
  }
  const {error:updateError}=await db.auth.admin.updateUserById(target.id,{app_metadata:changes});
  if(updateError) return reply({error:'Không thể cập nhật tài khoản.'},400);
  return reply({success:true});
 }
 if(b.action!=='create') return reply({error:'Thao tác không hợp lệ.'},400);
 const username=String(b.username||'').trim().toLowerCase();
 const email=String(b.email||'').trim().toLowerCase();
 if(!/^[a-z0-9_.-]{3,64}$/.test(username)||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||typeof b.password!=='string'||b.password.length<8||!['accountant','user'].includes(b.role)||!Number.isInteger(b.days)||b.days<1||b.days>3660) return reply({error:'Thông tin tài khoản hoặc thời hạn không hợp lệ.'},400);
 if((await allUsers(db)).some(u=>accountFromAuth(u).username.toLowerCase()===username)) return reply({error:'Tên đăng nhập đã tồn tại.'},409);
 const {error:createError}=await db.auth.admin.createUser({email,password:b.password,email_confirm:true,app_metadata:{username,full_name:String(b.fullName||username),role:b.role,status:'active',expires_at:new Date(Date.now()+b.days*86400000).toISOString()}});
 if(createError) return reply({error:'Không thể tạo tài khoản. Kiểm tra email và mật khẩu.'},400);
 return reply({success:true});
 }catch{return reply({error:'Không thể xử lý yêu cầu.'},500);}
}
export async function accountLogin(req:Request,res:Response){
 res.set('Cache-Control','no-store');
 const invalid=()=>res.status(401).json({error:'Tài khoản hoặc mật khẩu không chính xác.'});
 try{
 const input=String(req.body?.usernameOrEmail||'').trim().toLowerCase(),password=req.body?.password;
 if(!input||input.length>254||typeof password!=='string'||!password||password.length>4096) return invalid();
 let email=input;
 if(!input.includes('@')){
 const matches=(await allUsers(adminClient())).filter(u=>accountFromAuth(u).username.toLowerCase()===input);
 if(matches.length!==1||!matches[0].email) return invalid();
 email=matches[0].email;
 }
 const auth=createClient(url(),process.env.VITE_SUPABASE_ANON_KEY||process.env.SUPABASE_ANON_KEY||'',opts);
 const {data,error}=await auth.auth.signInWithPassword({email,password});
 if(error||!data.user||!data.session) return invalid();
 if(!activeAccount(data.user)){
 await auth.auth.signOut({scope:'local'});
 return res.status(403).json({error:'Tài khoản đã hết hạn, bị khóa hoặc chưa được cấp quyền. Vui lòng liên hệ quản trị viên.'});
 }
 return res.json({access_token:data.session.access_token,refresh_token:data.session.refresh_token});
 }catch{return res.status(503).json({error:'Không thể kết nối hệ thống. Vui lòng thử lại.'});}
}
