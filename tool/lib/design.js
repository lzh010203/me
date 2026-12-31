import jpeg from '../vendor/jpeg-js/index.js';
import { PNG } from 'pngjs';
import {checkSize,decodePNG} from './compare.js';

export const MAX_BYTES=30*1024*1024;
const PNG_MAGIC='89504e470d0a1a0a';
const JPEG_MAGIC='ffd8ff';
export function readImageURI(value){
  if(typeof value!=='string')throw new Error('请选择 PNG 或 JPG/JPEG 图片。');
  const match=value.match(/^data:image\/(png|jpeg|jpg);base64,/i);
  if(!match)throw new Error('仅支持 PNG、JPG、JPEG 图片。');
  const base64=value.slice(match[0].length);
  if(base64.length>Math.ceil(MAX_BYTES/3)*4)throw new Error('单张图片最大 30 MB。');
  return Buffer.from(base64,'base64');
}
export function decodeImage(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length>MAX_BYTES)throw new Error('单张图片最大 30 MB。');
  if(bytes.subarray(0,8).toString('hex')===PNG_MAGIC){
    return {image:decodePNG(bytes),format:'png'};
  }
  if(bytes.subarray(0,3).toString('hex')!==JPEG_MAGIC)throw new Error('不是有效的 PNG 或 JPG/JPEG 图片；请确认链接指向图片文件而非网页。');
  let decoded;
  try{decoded=jpeg.decode(bytes,{useTArray:true,formatAsRGBA:true,maxResolutionInMP:30,maxMemoryUsageInMB:384,tolerantDecoding:false});}catch{throw new Error('JPEG 无法解码或超过 3000 万像素限制。');}
  checkSize(decoded.width,decoded.height);
  // Rotate/flip JPEG pixels to match EXIF-oriented browser previews.
  const orientation=exifOrientation(decoded.exifBuffer);
  return {image:orient(decoded,orientation),format:'jpeg'};
}
function exifOrientation(exif){
  if(!exif)return 1;
  try{
    const b=Buffer.from(exif);let start=0;
    if(b[0]===0&&(b.subarray(1,3).toString()==='II'||b.subarray(1,3).toString()==='MM'))start=1;
    if(b.subarray(0,6).toString('hex')==='457869660000')start=6;
    const signature=b.subarray(start,start+2).toString(),le=signature==='II';
    if(!le&&signature!=='MM')return 1;
    const u16=i=>le?b.readUInt16LE(i):b.readUInt16BE(i),u32=i=>le?b.readUInt32LE(i):b.readUInt32BE(i);
    if(u16(start+2)!==42)return 1;
    const pos=start+u32(start+4),n=u16(pos);
    for(let i=0;i<n;i++){const p=pos+2+i*12;if(u16(p)===0x112&&u16(p+2)===3&&u32(p+4)===1){const v=u16(p+8);return v>=1&&v<=8?v:1;}}
  }catch{}
  return 1;
}
function orient({width:w,height:h,data},o){
  if(o===1)return {width:w,height:h,data:Buffer.from(data)};
  const width=o>=5?h:w,height=o>=5?w:h,out=Buffer.alloc(width*height*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    let nx=x,ny=y;
    switch(o){case 2:nx=w-1-x;break;case 3:nx=w-1-x;ny=h-1-y;break;case 4:ny=h-1-y;break;case 5:nx=y;ny=x;break;case 6:nx=h-1-y;ny=x;break;case 7:nx=h-1-y;ny=w-1-x;break;case 8:nx=y;ny=w-1-x;break;}
    const s=(y*w+x)*4,d=(ny*width+nx)*4;out[d]=data[s];out[d+1]=data[s+1];out[d+2]=data[s+2];out[d+3]=data[s+3];
  }
  return {width,height,data:out};
}
export function asPNG(bytes,decoded=decodeImage(bytes)){
  return decoded.format==='png'?bytes:PNG.sync.write(decoded.image);
}
export function imageInfo(bytes,name,source){
  const {image,format}=decodeImage(bytes);
  return {image:'data:image/'+format+';base64,'+bytes.toString('base64'),width:image.width,height:image.height,format,name:String(name||'design.'+format).slice(0,200),source};
}
export function validURL(value,{httpsOnly=false}={}){
  let u;try{u=new URL(String(value||'').trim());}catch{throw new Error('请输入有效的图片网址（HTTP 或 HTTPS）。');}
  if(!['http:','https:'].includes(u.protocol)||(httpsOnly&&u.protocol!=='https:')||u.username||u.password)throw new Error('网址必须是 HTTP(S)，且不能包含用户名或密码。');
  return u;
}
export async function readLimited(res,max){
  const length=Number(res.headers.get('content-length'));
  if(length>max){await res.body?.cancel();throw new Error('返回内容过大，请缩小图片或选择较小 Frame。');}
  if(!res.body)throw new Error('服务返回了空内容。');
  const reader=res.body.getReader();const parts=[];let size=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw new Error('返回内容过大，请缩小图片或选择较小 Frame。');}parts.push(Buffer.from(value));}
  }finally{reader.releaseLock();}
  return Buffer.concat(parts,size);
}
export async function downloadImage(value,{fetchImpl=fetch,httpsOnly=false}={}){
  let u=validURL(value,{httpsOnly});const signal=AbortSignal.timeout(45000);
  for(let i=0;i<5;i++){
    let r;
    try{r=await fetchImpl(u,{redirect:'manual',signal,headers:{Accept:'image/png,image/jpeg,*/*;q=0.1'}});}catch{throw new Error('图片下载失败：请检查网址、网络或访问权限。');}
    if([301,302,303,307,308].includes(r.status)){
      const next=r.headers.get('location');await r.body?.cancel();
      if(!next)throw new Error('图片链接重定向无效。');
      u=validURL(new URL(next,u),{httpsOnly});continue;
    }
    if(!r.ok){await r.body?.cancel();throw new Error('图片下载失败，HTTP '+r.status+'。请确认链接可直接访问。');}
    try{return await readLimited(r,MAX_BYTES);}catch(e){if(signal.aborted)throw new Error('图片下载超时。');throw e;}
  }
  throw new Error('图片链接重定向次数过多。');
}
export async function importDesign(data){
  if(data.source==='upload')return imageInfo(readImageURI(data.image),data.name,'upload');
  if(data.source==='url'){
    const u=validURL(data.url);
    if(['www.figma.com','figma.com'].includes(u.hostname))throw new Error('Figma 分享链接请使用 Figma 链接选项。');
    const bytes=await downloadImage(u);
    let name;try{name=decodeURIComponent(u.pathname.split('/').pop());}catch{}
    return imageInfo(bytes,name||'network-design','url');
  }
  throw new Error('不支持的设计稿导入方式。');
}
