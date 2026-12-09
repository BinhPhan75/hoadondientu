/**
 * Supabase Client & Authentication Service
 * Manages authentication, user session persistence, and user management
 */
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { accountFromAuth, activeAccount } from './accountAuthPolicy';
import { safeStorage } from '../utils/safeStorage';

export interface SupabaseUser {
  id: string;
  email?: string;
  username?: string;
  fullName?: string;
  role?: 'admin' | 'user' | 'accountant' | string;
  status?: 'active' | 'locked';
  createdAt?: string;
  lastLogin?: string;
  lastSeenAt?: string | null;
  expiresAt?: string | null;
}

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  isConfigured: boolean;
}

const STORAGE_KEY_CONFIG_URL = 'supabase_config_url';
const STORAGE_KEY_CONFIG_KEY = 'supabase_config_anon_key';
const STORAGE_KEY_USER_SESSION = 'supabase_auth_user';
const STORAGE_KEY_REMEMBER_AUTH = 'supabase_remember_login';

// Fallback or environment credentials
export const getSupabaseConfig = (): SupabaseConfig => {
  const envUrl = (
    (import.meta as any).env?.VITE_SUPABASE_URL ||
    (import.meta as any).env?.SUPABASE_URL ||
    (typeof process !== 'undefined' ? (process.env?.VITE_SUPABASE_URL || process.env?.SUPABASE_URL) : '') ||
    ''
  ).trim();

  const envKey = (
    (import.meta as any).env?.VITE_SUPABASE_ANON_KEY ||
    (import.meta as any).env?.SUPABASE_ANON_KEY ||
    (typeof process !== 'undefined' ? (process.env?.VITE_SUPABASE_ANON_KEY || process.env?.SUPABASE_ANON_KEY) : '') ||
    ''
  ).trim();

  const customUrl = (localStorage.getItem(STORAGE_KEY_CONFIG_URL) || '').trim();
  const customKey = (localStorage.getItem(STORAGE_KEY_CONFIG_KEY) || '').trim();

  const url = envUrl || customUrl || 'https://default-tax-einvoice.supabase.co';
  const anonKey = envKey || customKey || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.placeholder';

  const isConfigured = Boolean((envUrl && envKey) || (customUrl && customKey));

  return { url, anonKey, isConfigured };
};

export const saveSupabaseConfig = (url: string, anonKey: string): void => {
  safeStorage.setItem(STORAGE_KEY_CONFIG_URL, url.trim());
  safeStorage.setItem(STORAGE_KEY_CONFIG_KEY, anonKey.trim());
  _supabaseInstance = null; // Reset instance to recreate with new config
};

export const clearSupabaseConfig = (): void => {
  safeStorage.removeItem(STORAGE_KEY_CONFIG_URL);
  safeStorage.removeItem(STORAGE_KEY_CONFIG_KEY);
  _supabaseInstance = null;
};

let _supabaseInstance: SupabaseClient | null = null;

export const getSupabaseClient = (): SupabaseClient => {
  if (!_supabaseInstance) {
    const config = getSupabaseConfig();
    _supabaseInstance = createClient(config.url, config.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });
  }
  return _supabaseInstance;
};

/**
 * Get currently stored user session from localStorage
 */
export const getStoredUserSession = (): SupabaseUser | null => {
  try {
    const saved = safeStorage.getItem(STORAGE_KEY_USER_SESSION);
    if (!saved) return null;
    return JSON.parse(saved) as SupabaseUser;
  } catch {
    return null;
  }
};

/**
 * Store user session in localStorage
 */
export const storeUserSession = (user: SupabaseUser, remember: boolean = true): void => {
  try {
    safeStorage.setItem(STORAGE_KEY_REMEMBER_AUTH, remember ? 'true' : 'false');
    safeStorage.setItem(STORAGE_KEY_USER_SESSION, JSON.stringify(user));
  } catch (err) {
    console.error('Failed to store user session:', err);
  }
};

/**
 * Log out user from Supabase and clear session
 */
export const logoutSupabase = async (): Promise<void> => {
  try {
    const client = getSupabaseClient();
    await client.auth.signOut().catch(() => {});
  } catch {}
  safeStorage.removeItem(STORAGE_KEY_USER_SESSION);
};


export const validateAccountSession = async (): Promise<SupabaseUser | null> => {
 if (!getSupabaseConfig().isConfigured) return null;
 const client=getSupabaseClient();
 const {data:{user},error}=await client.auth.getUser();
 if(error||!user) return null;
 return activeAccount(user) ? accountFromAuth(user) : null;
};
export const loginWithSupabase = async (usernameOrEmail:string,password:string,remember=true): Promise<{success:boolean;user?:SupabaseUser;error?:string}> => {
 if(!getSupabaseConfig().isConfigured) return {success:false,error:'Hệ thống chưa được cấu hình kết nối. Vui lòng liên hệ quản trị viên.'};
 const client=getSupabaseClient();
 const input=usernameOrEmail.trim().toLowerCase();
 const response=await fetch('/api/account-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({usernameOrEmail:input,password})});
 const data=await response.json();
 if(!response.ok) return {success:false,error:data.error||'Đăng nhập thất bại.'};
 const {error}=await client.auth.setSession({access_token:data.access_token,refresh_token:data.refresh_token});
 if(error) return {success:false,error:'Không thể xác lập phiên đăng nhập.'};
 const user=await validateAccountSession();
 if(!user){await logoutSupabase();return {success:false,error:'Tài khoản đã hết hạn, bị khóa hoặc chưa được cấp quyền. Vui lòng liên hệ quản trị viên để gia hạn.'};}
 storeUserSession(user,remember);
 return {success:true,user};
};
export const listSupabaseUsers = async (): Promise<SupabaseUser[]> => {
 const {data:{session}}=await getSupabaseClient().auth.getSession();
 if(!session) throw new Error('Phiên đăng nhập không hợp lệ.');
 const response=await fetch('/api/account-admin',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token},body:JSON.stringify({action:'list'})});
 const data=await response.json();
 if(!response.ok||!data.success) throw new Error(data.error||'Không thể tải tài khoản.');
 return data.users;
};
const adminAction=async(body:object):Promise<{success:boolean;error?:string}>=>{
 try{
 const {data:{session}}=await getSupabaseClient().auth.getSession();
 if(!session) return {success:false,error:'Phiên đăng nhập không hợp lệ.'};
 const response=await fetch('/api/account-admin',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token},body:JSON.stringify(body)});
 const data=await response.json();
 if(!response.ok) return {success:false,error:data?.error||'Không thể thực hiện thao tác quản trị.'};
 return data?.success?{success:true}:{success:false,error:data?.error||'Thao tác thất bại.'};
 }catch{return {success:false,error:'Lỗi kết nối Supabase.'};}
};
export const createSupabaseUser=async(user:{username:string;email:string;password?:string;fullName:string;role:string;status:string;days?:number})=>adminAction({action:'create',...user});
export const updateSupabaseUser=async(userId:string,updates:Partial<SupabaseUser & {password?:string}>)=>adminAction({action:'status',id:userId,status:updates.status});
export const renewSupabaseUser=async(id:string,days:number,amount:number)=>adminAction({action:'renew',id,days,amount});

export const sendAccountHeartbeat=()=>adminAction({action:'heartbeat'});
export const resetSupabaseUserPassword=(id:string,password:string)=>adminAction({action:'reset-password',id,password});
