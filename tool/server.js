import http from 'node:http';
import { promises as fs } from 'node:fs';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { PNG } from 'pngjs';
import { capture } from './lib/capture.js';
import { compare,decodePNG,checkSize,rects } from './lib/compare.js';
import {readImageURI,decodeImage,asPNG,importDesign} from './lib/design.js';
import {listFrames,importFigma} from './lib/figma.js';
import { buildReport } from './lib/report.js';
import {localProjects} from './lib/local-projects.js';
import {figmaTokenStore} from './lib/figma-token.js';

const ROOT=path.dirname(fileURLToPath(import.meta.url)), PROJECT=path.dirname(ROOT);
const STATE=process.env.QA_STATE_DIR||process.env.QA_DATA_DIR||path.join(ROOT,'data','jobs');
const TEMP=path.join(os.tmpdir(),'b2b-visual-qa');
const DATA=process.env.QA_DATA_DIR||path.join(TEMP,randomUUID());
const projects=localProjects(path.join(PROJECT,'验收项目'));
const figmaTokens=figmaTokenStore(path.join(STATE,'.figma-token'));
const temporary=!process.env.QA_DATA_DIR;
const portableId=process.env.QA_PORTABLE_ID||'';
const figmaSettings='https://www.figma.com/settings';
const startedAt=Date.now();
const lease=90000;
const pages=new Map();
let cleaning=null;
const PORT=Number(process.env.QA_PORT||3000),TOKEN=randomBytes(24).toString('hex');
const staticFiles={'/demo-design.png':['../examples/demo-design.png','image/png'],'/demo-design.jpg':['../examples/demo-design.jpg','image/jpeg'],'/demo':['demo.html','text/html; charset=utf-8'],'/':['index.html','text/html; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8'],'/app.js':['app.js','text/javascript; charset=utf-8']};
const maxConcurrentReviews=3;
let activeRequests=0,exclusiveRequest=false;
const writeJSON=(file,value)=>fs.writeFile(file,JSON.stringify(value,null,2),'utf8');
const readJSON=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const dataPath=id=>{
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))throw new Error('任务编号无效。');
  return path.join(DATA,id);
};
function send(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));}
async function body(req){
  if(!String(req.headers['content-type']).startsWith('application/json'))throw new Error('仅支持 JSON 请求。');
  const chunks=[];let size=0,tooLarge=false;
  for await(const c of req){size+=c.length;if(size>84*1024*1024){tooLarge=true;}else if(!tooLarge)chunks.push(c);}
  if(tooLarge)throw new Error('每张图片最大 30 MB。');
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
const int=(value,min,max,desc)=>{const n=Number(value);if(!Number.isInteger(n)||n<min||n>max)throw new Error(desc+'必须为 '+min+'～'+max+' 的整数。');return n;};
async function analyze(id,options,saveAligned=false){
  const dir=dataPath(id),meta=await readJSON(path.join(dir,'meta.json'));
  const [a,b]=await Promise.all([fs.readFile(path.join(dir,'original-design.png')),fs.readFile(path.join(dir,'original-actual.png'))]);
  const design=decodePNG(a),actual=decodePNG(b);
  const w=Math.max(design.width,actual.width),h=Math.max(design.height,actual.height);
  const manualMasks=rects(options.masks,w,h),autoMasks=options.useAutoMasks===false?[]:meta.autoMasks, modules=rects(options.modules,w,h);
  if(manualMasks.length+autoMasks.length>50)throw new Error('手动与自动屏蔽区域合计最多 50 个。');
  const result=compare(design,actual,{threshold:options.threshold??.1,includeAA:options.includeAA===true,masks:[...autoMasks,...manualMasks],modules});
  if(saveAligned){
    await fs.writeFile(path.join(dir,'design.png'),PNG.sync.write(result.design));
    await fs.writeFile(path.join(dir,'actual.png'),PNG.sync.write(result.actual));
  }
  await fs.writeFile(path.join(dir,'diff.png'),PNG.sync.write(result.diff));
  const {width,height,stats,masks,threshold,includeAA}=result;
  const output={id,meta,width,height,stats,modules:result.modules,masks,manualMasks,threshold,includeAA,useAutoMasks:options.useAutoMasks!==false};
  await writeJSON(path.join(dir,'result.json'),output);
  return output;
}
async function createJob(data){
  await cleaning;
  const raw=readImageURI(data.design),decoded=decodeImage(raw);
  const design=decoded.image,buffer=asPNG(raw,decoded);
  const scale=int(data.scale??1,1,3,'导出倍率');
  const width=data.autoWidth!==false?int(Math.round(design.width/scale),100,7680,'自动视口宽度'):int(data.width,100,7680,'视口宽度');
  const height=int(data.height??900,100,4320,'视口高度');
  const wait=int(data.wait??1000,0,15000,'截图等待时间');
  const channel=['chromium','edge','chrome'].includes(data.channel)?data.channel:'chromium';
  const fullPage=data.fullPage!==false;
  checkSize(width*scale,height*scale);
  const selectors=String(data.selectors||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean).slice(0,50);
  const url=String(data.url||'').trim();
  const imported=typeof data.actualImage==='string'&&data.actualImage.length>0;
  let shot;
  if(imported){
    const importedBuffer=asPNG(readImageURI(data.actualImage));
    shot={buffer:importedBuffer,masks:[],warnings:['使用本地已有截图；未执行网页访问，浏览器参数仅供参考，CSS 自动屏蔽不可用。'],finalUrl:url||'本地截图',httpStatus:null};
  }else shot=await capture({url,width,height,scale,fullPage,wait,selectors,channel,lazy:data.lazy!==false,mobile:data.mobile===true});
  const actual=decodePNG(shot.buffer);
  const maxW=Math.max(design.width,actual.width),maxH=Math.max(design.height,actual.height);
  checkSize(maxW,maxH);
  const id=randomUUID(),dir=dataPath(id);
  const meta={id,imported,createdAt:new Date().toISOString(),url,finalUrl:shot.finalUrl,httpStatus:shot.httpStatus,designName:String(data.designName||'设计稿').slice(0,200),designSource:['upload','url','figma'].includes(data.designSource)?data.designSource:'upload',designFormat:decoded.format,design:{width:design.width,height:design.height},actual:{width:actual.width,height:actual.height},viewport:{width,height},scale,fullPage,wait,channel,mobile:data.mobile===true,lazy:data.lazy!==false,selectors,autoMasks:rects(shot.masks,maxW,maxH),warnings:shot.warnings};
  if(decoded.format==='jpeg')meta.warnings.push('设计稿为有损压缩 JPEG；压缩噪声可能影响像素匹配率，精确验收建议使用 PNG。');
  if(design.width!==actual.width||design.height!==actual.height)meta.warnings.push('设计稿与截图尺寸不同，未拉伸；缺失区域计为差异。');
  await fs.mkdir(dir,{recursive:true});
  try{
    await Promise.all([fs.writeFile(path.join(dir,'original-design.png'),buffer),fs.writeFile(path.join(dir,'original-actual.png'),shot.buffer),writeJSON(path.join(dir,'meta.json'),meta)]);
    return await analyze(id,{threshold:data.threshold,includeAA:data.includeAA},true);
  }catch(e){await fs.rm(dir,{recursive:true,force:true});throw e;}
}
async function streamFile(res,file,mime,download){
  const info=await fs.stat(file);
  res.writeHead(200,{'Content-Type':mime,'Content-Length':info.size,'Cache-Control':'no-store',...(download?{'Content-Disposition':'attachment; filename="'+download+'"'}:{})});
  const stream=createReadStream(file);stream.on('error',()=>res.destroy());stream.pipe(res);
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  const host=req.headers.host;
  if(!['127.0.0.1:'+PORT,'localhost:'+PORT].includes(host))return send(res,403,{error:'仅允许本机访问。'});
  try{
    const u=new URL(req.url,'http://'+host),p=u.pathname;
    if(req.method==='GET'&&staticFiles[p]){
      res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'");
      if(p==='/'){
        const html=(await fs.readFile(path.join(ROOT,'public','index.html'),'utf8'))
          .replace('__QA_TOKEN__',TOKEN).replace('__QA_DESKTOP__',portableId?'1':'0');
        res.writeHead(200,{'Content-Type':staticFiles[p][1],'Cache-Control':'no-store'});return res.end(html);
      }
      return await streamFile(res,path.join(ROOT,'public',staticFiles[p][0]),staticFiles[p][1]);
    }
    if(req.method==='GET'&&p==='/api/health')return send(res,200,{ok:true,version:'2.0.0',portableId});
    const fileRoute=p.match(/^\/api\/jobs\/([a-f0-9-]+)\/(design|actual|diff|original-design|original-actual)\.png$/);
    if(req.method==='GET'&&fileRoute&&u.searchParams.get('token')===TOKEN){
      return await streamFile(res,path.join(dataPath(fileRoute[1]),fileRoute[2]+'.png'),'image/png');
    }
    const reportRoute=p.match(/^\/api\/jobs\/([a-f0-9-]+)\/report\.html$/);
    if(req.method==='GET'&&reportRoute&&u.searchParams.get('token')===TOKEN){
      if(exclusiveRequest)return send(res,409,{error:'正在处理任务，请稍后再导出。'});
      const dir=dataPath(reportRoute[1]),result=await readJSON(path.join(dir,'result.json'));
      const [design,actual,diff]=await Promise.all(['design','actual','diff'].map(k=>fs.readFile(path.join(dir,k+'.png'))));
      const html=buildReport(result.meta,result,{design,actual,diff});
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Disposition':'attachment; filename="visual-qa-'+reportRoute[1]+'.html"','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; img-src data:"});return res.end(html);
    }
    if(req.method==='POST'&&p==='/api/presence'){
      if(req.headers['x-qa-token']!==TOKEN||(req.headers.origin&&req.headers.origin!=='http://'+host))return send(res,403,{error:'请求验证失败。'});
      const data=await body(req);
      if(typeof data.page!=='string'||!/^[\w-]{1,64}$/.test(data.page))return send(res,400,{error:'页面编号无效。'});
      pages.set(data.page,Date.now()-(data.closed===true?lease-5000:0));
      if(temporary)await fs.utimes(DATA,new Date(),new Date()).catch(()=>{});
      return send(res,200,{});
    }
    if(req.method==='POST'&&['/api/capture','/api/analyze','/api/design/import','/api/figma/frames','/api/figma/import','/api/figma/forget','/api/figma/settings','/api/local-projects','/api/local-projects/choose'].includes(p)){
      if(req.headers['x-qa-token']!==TOKEN||(req.headers.origin&&req.headers.origin!=='http://'+host))return send(res,403,{error:'请求验证失败，请刷新工具页面。'});
      const exclusive=p!=='/api/capture'&&p!=='/api/figma/import';
      if(exclusiveRequest||(exclusive?activeRequests>0:activeRequests>=maxConcurrentReviews)){
        return send(res,409,{error:'正在处理其他任务，请稍候。'});
      }
      activeRequests++;
      exclusiveRequest=exclusive;
      try{
        const data=await body(req);
        if(p==='/api/local-projects')return send(res,200,await projects.list());
        if(p==='/api/local-projects/choose')return send(res,200,await projects.choose());
        if(p==='/api/figma/settings'){
          if(!portableId||process.platform!=='win32')return send(res,404,{error:'请在浏览器中打开 Figma 设置。'});
          const chrome=process.env.QA_EXTERNAL_CHROME;
          const child=spawn(chrome||'rundll32.exe',chrome?[figmaSettings]:['url.dll,FileProtocolHandler',figmaSettings],
            {windowsHide:!chrome,detached:true,stdio:'ignore'});
          await once(child,'spawn');
          child.unref();
          return send(res,200,{});
        }
        if(p==='/api/figma/forget'){
          await figmaTokens.clear();
          return send(res,200,{});
        }
        const figmaRequest=p.startsWith('/api/figma/');
        const supplied=figmaRequest&&typeof data.token==='string'?data.token.trim():'';
        if(figmaRequest){
          data.token=supplied||process.env.QA_FIGMA_TOKEN||await figmaTokens.get().catch(()=>{
            throw new Error('无法读取已保存的 Figma 令牌，请在手动设置中重新填写。');
          });
        }
        const output=p==='/api/capture'?await createJob(data):p==='/api/analyze'?await analyze(data.id,data):p==='/api/design/import'?await importDesign(data):p==='/api/figma/frames'?await listFrames(data):await importFigma(data);
        if(supplied)output.tokenSaved=await figmaTokens.save(supplied).catch(()=>false);
        return send(res,200,output);
      }finally{
        activeRequests--;
        if(exclusive)exclusiveRequest=false;
      }
    }
    send(res,404,{error:'资源不存在。'});
  }catch(e){console.error('Request failed:',e.name||'Error');if(!res.headersSent)send(res,400,{error:String(e.message||e).slice(0,1500)});else res.destroy();}
});
server.requestTimeout=180000;
await fs.mkdir(DATA,{recursive:true});
await fs.mkdir(STATE,{recursive:true});
if(temporary){
  for(const entry of await fs.readdir(TEMP,{withFileTypes:true})){
    if(!entry.isDirectory()||entry.name===path.basename(DATA)||!/^[-a-f0-9]{36}$/.test(entry.name))continue;
    const dir=path.join(TEMP,entry.name);
    const info=await fs.stat(dir).catch(()=>null);
    if(info&&Date.now()-info.mtimeMs>86400000)await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
  }
  setInterval(()=>{
    const now=Date.now();
    for(const [id,seen] of pages)if(now-seen>lease)pages.delete(id);
    if(pages.size||activeRequests||cleaning)return;
    cleaning=fs.rm(DATA,{recursive:true,force:true}).catch(()=>{}).finally(()=>{
      cleaning=null;
      if(portableId&&!pages.size&&Date.now()-startedAt>lease)server.close(()=>process.exit(0));
    });
  },5000).unref();
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{
    await fs.rm(DATA,{recursive:true,force:true}).catch(()=>{});
    process.exit(0);
  });
}
server.on('error',e=>{console.error('启动失败：'+e.message+'。如端口被占用，请关闭旧窗口或修改 QA_PORT。');process.exitCode=1;});
server.listen(PORT,'127.0.0.1',()=>{
  const address='http://127.0.0.1:'+PORT;
  console.log('B2B Visual QA: '+address+'\nKeep this window open. Ctrl+C to stop. Data: '+DATA);
  if(process.argv.includes('--open')&&process.platform==='win32')spawn('cmd.exe',['/c','start','',address],{windowsHide:true,detached:true,stdio:'ignore'}).unref();
});
