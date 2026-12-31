import {downloadImage,imageInfo,readLimited} from './design.js';
const API='https://api.figma.com/v1/';
export function nodeID(value){
  const id=String(value||'').trim();
  if(!/^\d+[:-]\d+$/.test(id))throw new Error('请输入正确的 Frame 节点 ID，例如 12:34 或 12-34。');
  return id.replace('-',':');
}
export function parseFigmaLink(value){
  let u;try{u=new URL(String(value||'').trim());}catch{throw new Error('请输入完整 Figma 分享链接。');}
  if(u.protocol!=='https:'||!['www.figma.com','figma.com'].includes(u.hostname)||u.port||u.username||u.password)throw new Error('仅支持 figma.com 的 HTTPS 分享链接。');
  const parts=u.pathname.split('/').filter(Boolean);
  if(!['file','design','proto'].includes(parts[0])||!/^[A-Za-z0-9]{4,128}$/.test(parts[1]||''))throw new Error('请使用 Figma Design 文件或 Frame 链接。');
  // For branch URLs, the API uses the branch key rather than main file key.
  const key=parts[2]==='branch'&&/^[A-Za-z0-9]{4,128}$/.test(parts[3]||'')?parts[3]:parts[1];
  const raw=u.searchParams.get('node-id');
  let node=null;if(raw){try{node=nodeID(raw);}catch{}}
  return {key,node};
}
function accessToken(value){
  const token=String(value||'').trim();
  if(!token||token.length>512||/[^\x21-\x7e]/.test(token))throw new Error('请在本机填写有效的 Figma Personal Access Token。');
  return token;
}
async function requestAPI(route,params,token,fetchImpl){
  const url=new URL(route,API);for(const [k,v] of Object.entries(params))url.searchParams.set(k,String(v));
  const secret=accessToken(token);
  let res;try{res=await fetchImpl(url,{headers:{'X-Figma-Token':secret,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(45000)});}catch{throw new Error('无法连接 Figma 官方 API，请检查网络。');}
  if(!res.ok){
    await res.body?.cancel();
    if(res.status===401||res.status===403)throw new Error('Figma 授权失败：Token 无效、已过期，缺少 file_content:read 权限，或账号无文件访问权。');
    if(res.status===404)throw new Error('Figma 文件不存在或当前账号无访问权限。');
    if(res.status===429)throw new Error('Figma API 调用额度已用完或限流，请稍后重试，或改用 PNG/JPG 导入。');
    throw new Error('Figma API 请求失败：HTTP '+res.status+'。');
  }
  const buffer=await readLimited(res,24*1024*1024);
  let data;try{data=JSON.parse(buffer.toString('utf8'));}catch{throw new Error('Figma API 返回内容无法解析。');}
  if(data.err||data.error)throw new Error('Figma 未能处理请求，请检查文件权限或 Frame 节点。');
  return data;
}
export async function listFrames({link,token,project=false},{fetchImpl=fetch}={}){
  const {key,node}=parseFigmaLink(link);
  const data=await requestAPI('files/'+key,{depth:project===true?4:3},token,fetchImpl);
  const frames=[];const types=new Set(['FRAME','COMPONENT','INSTANCE','COMPONENT_SET','SECTION','GROUP']);
  function walk(n,page='',containerOnly=true){
    if(!n||frames.length>=5000)return;
    if(project===true&&n.visible===false)return;
    if(n.type==='CANVAS')page=String(n.name||'Page');
    if(types.has(n.type)&&/^\d+:\d+$/.test(n.id||'')&&n.visible!==false){
      const r=n.absoluteBoundingBox;
      frames.push({id:n.id,name:String(n.name||n.id).slice(0,200),page:page.slice(0,100),type:n.type,width:Math.round(Number(r?.width)||0),height:Math.round(Number(r?.height)||0)});
      if(project===true&&n.type==='FRAME')frames.at(-1).pageCandidate=containerOnly;
    }
    const childContainer=containerOnly&&['DOCUMENT','CANVAS','SECTION','GROUP'].includes(n.type);
    for(const child of n.children||[])walk(child,page,childContainer);
  }
  walk(data.document);
  return {fileKey:key,fileName:String(data.name||'Figma').slice(0,150),selectedNode:node,frames};
}
export async function importFigma({link,token,node:chosen,scale=1},{fetchImpl=fetch}={}){
  const {key,node}=parseFigmaLink(link),id=nodeID(chosen||node);
  scale=Number(scale);if(![1,2,3].includes(scale))throw new Error('Figma 导出倍率必须为 1、2 或 3。');
  const data=await requestAPI('images/'+key,{ids:id,format:'png',scale,use_absolute_bounds:true},token,fetchImpl);
  const rendered=data.images?.[id];
  if(typeof rendered!=='string'||!rendered)throw new Error('Figma 无法渲染这个节点；请选择可见的 Frame。');
  // Do not send the access token to the signed image URL or redirects.
  const bytes=await downloadImage(rendered,{fetchImpl,httpsOnly:true});
  return {...imageInfo(bytes,'Figma Frame '+id+'.png','figma'),node:id,scale};
}
