import React,{useState,useRef} from 'react';
import JSZip from 'jszip';
import type {GDTInvoice} from '../types';
import {parseGDTInvoiceXml,hasGenuineItems} from '../utils/xmlParser';

// This origin is injected by the deployment configuration, never hard-coded.
const configuredParentOrigin = import.meta.env.VITE_PMKT_ORIGIN?.trim() || '';
function getParentOrigin(): string | null {
 // Desktop uses a dynamic loopback port. Require the explicit origin and the browser's actual parent referrer.
 try {
  const requested = new URLSearchParams(window.location.search).get('pmktDesktopOrigin');
  if (requested && document.referrer) {
   const local = new URL(requested);
   const parent = new URL(document.referrer);
   if (local.protocol === 'http:' && local.hostname === '127.0.0.1' && local.port && local.origin === requested && parent.origin === local.origin && window.parent !== window) return local.origin;
  }
 } catch { /* Fall back to the configured online origin. */ }
 try {
  const parsed = new URL(configuredParentOrigin);
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.origin !== configuredParentOrigin || parsed.username || parsed.password) return null;
  return parsed.origin;
 } catch { return null; }
}
export function PmktPurchaseTransfer({selected,invoices,resolveXml}:{selected:GDTInvoice[];invoices:GDTInvoice[];resolveXml:(invoice:GDTInvoice)=>Promise<string>}){
 const [status,setStatus]=useState('');
 const [busy,setBusy]=useState(false),lock=useRef(false);
 const parentOrigin = getParentOrigin();
 const embedded=Boolean(parentOrigin)&&new URLSearchParams(window.location.search).get('pmkt')==='purchase'&&window.parent!==window;
 if(!embedded)return null;
 const collect=async()=>{
  if(!selected.length)throw Error('Chọn ít nhất một hóa đơn mua vào.');
  const items=selected.map(s=>invoices.find(i=>i.id===s.id)||s);
  if(items.some(i=>i.loaiHdon!=='purchase'))throw Error('Chỉ chọn hóa đơn mua vào.');
  const files:{name:string;xml:string}[]=[], failures:string[]=[];
  const norm=(v:unknown)=>String(v??'').trim().toUpperCase();
  const number=(v:unknown)=>norm(v).replace(/^0+(?=\d)/,'');
  for(let index=0;index<items.length;index++){
   const i=items[index];
   setStatus('Kiểm tra XML '+(index+1)+'/'+items.length+' · HĐ '+i.khhdon+'/'+i.shdon);
   try{
    const existing=i.rawXml||selected.find(v=>v.id===i.id)?.rawXml;
    const xml=existing||await resolveXml(i);
    if(!xml||xml.length>4*1024*1024)throw Error('XML rỗng hoặc quá lớn');
    const parsed=parseGDTInvoiceXml(xml);
    if(norm(parsed.nbmst)!==norm(i.nbmst)||norm(parsed.khhdon)!==norm(i.khhdon)||number(parsed.shdon)!==number(i.shdon)||norm(parsed.khmshdon)!==norm(i.khmshdon))throw Error('XML không đúng định danh hóa đơn');
    if(!hasGenuineItems(parsed.items))throw Error('XML thiếu chi tiết hàng hóa');
    files.push({name:`HD_${i.khhdon}_${i.shdon}_${i.nbmst}.xml`,xml});
   }catch(e){failures.push(i.khhdon+'/'+i.shdon+' · '+i.nbmst+': '+(e instanceof Error?e.message:String(e)));}
   if(!i.rawXml&&index+1<items.length)await new Promise(r=>setTimeout(r,250));
  }
  if(failures.length)throw Error('Chưa chuyển danh sách: '+failures.length+'/'+items.length+' hóa đơn lỗi. '+failures.join(' | '));
  if(files.some(f=>!f.xml.length||f.xml.length>4*1024*1024||f.name.length>250))throw Error('Có tệp XML không hợp lệ hoặc vượt giới hạn an toàn của từng tệp.');
  return files;
 };
 async function transfer(download:boolean){
  if(lock.current)return;lock.current=true;setBusy(true);
  try{
   const files=await collect();
   if(download){const zip=new JSZip();files.forEach((f,i)=>zip.file(`${i+1}_${f.name.replace(/[^\w.-]/g,'_')}`,f.xml));const blob=await zip.generateAsync({type:'blob'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='Hoa_don_mua_vao_XML.zip';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);setStatus('Đã tải XML đã chọn.');}
   else{
    if(!parentOrigin)throw Error('Chưa cấu hình origin PMKT.');
    if(new URL(parentOrigin).hostname==='127.0.0.1' && !window.confirm('Chuyển XML các hóa đơn đã chọn đến HoangMySoft đang chạy trên máy này ('+parentOrigin+')?')) return;
    const batches:typeof files[]=[];let batch:typeof files=[],size=0;
    for(const file of files){
     if(batch.length>=20||size+file.xml.length>10*1024*1024){batches.push(batch);batch=[];size=0;}
     batch.push(file);size+=file.xml.length;
    }
    if(batch.length)batches.push(batch);
    const id=crypto.randomUUID();
    let sent=0;
    for(let index=0;index<batches.length;index++){
     setStatus('Đang chuyển '+sent+'/'+files.length+' hóa đơn · lô '+(index+1)+'/'+batches.length);
     await new Promise<void>((resolve,reject)=>{
      const receive=(e:MessageEvent)=>{
       if(e.origin!==parentOrigin||e.source!==window.parent||e.data?.type!=='PMKT_PURCHASE_XML_ACK_V2'||e.data.id!==id||e.data.index!==index)return;
       cleanup();if(e.data.error)reject(new Error(String(e.data.error)));else resolve();
      };
      const timeout=window.setTimeout(()=>{cleanup();reject(new Error('PMKT chưa xác nhận nhận lô XML. Hãy tải lại cả hai ứng dụng sau khi deploy và chuyển lại danh sách.'));},30000);
      const cleanup=()=>{window.clearTimeout(timeout);window.removeEventListener('message',receive);};
      window.addEventListener('message',receive);
      try{window.parent.postMessage({type:'PMKT_PURCHASE_XML_BATCH_V2',id,index,total:batches.length,files:batches[index]},parentOrigin);}catch(e){cleanup();reject(e);}
     });
     sent+=batches[index].length;
    }
    setStatus('PMKT đã nhận đủ '+files.length+' hóa đơn. Kiểm tra danh sách và bấm Tự động nhập kho tại PMKT.');
   }
  }catch(e){setStatus(e instanceof Error?e.message:'Không chuyển được XML.');}finally{lock.current=false;setBusy(false);}
 }
 return <section className="bg-blue-50 border p-3 text-sm"><div className="flex gap-3"><button className="px-3 py-2 bg-white border rounded" disabled={busy} onClick={()=>void transfer(true)}>Tải XML đã chọn</button><button className="px-3 py-2 bg-blue-600 text-white rounded" disabled={busy} onClick={()=>void transfer(false)}>Chuyển hóa đơn đã chọn sang PMKT</button></div>{status&&<p role="status">{status}</p>}</section>;
}
