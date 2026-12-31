import http from 'node:http';
import {createReadStream, promises as fs} from 'node:fs';
import path from 'node:path';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync=promisify(execFile);
const folderDialog=`
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$dialog = New-Object Windows.Forms.FolderBrowserDialog
$dialog.ShowNewFolderButton = $false
$window = New-Object Windows.Forms.Form
$window.TopMost = $true
try {
  if ($dialog.ShowDialog($window) -eq 'OK') { [Console]::Write($dialog.SelectedPath) }
} finally { $dialog.Dispose(); $window.Dispose() }
`;

export async function chooseProjectFolder(){
  if(process.platform!=='win32')throw new Error('文件夹选择器需要 Windows。');
  const {stdout}=await execFileAsync('powershell.exe',['-NoProfile','-STA','-EncodedCommand',
    Buffer.from(folderDialog,'utf16le').toString('base64')],{windowsHide:true});
  return stdout;
}

const mime={
  '.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8',
  '.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.mjs':'text/javascript; charset=utf-8','.json':'application/json',
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif',
  '.webp':'image/webp','.avif':'image/avif','.svg':'image/svg+xml','.ico':'image/x-icon',
  '.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.otf':'font/otf',
  '.mp4':'video/mp4','.webm':'video/webm','.pdf':'application/pdf'
};
const included=entry=>!entry.name.startsWith('.')&&entry.name!=='node_modules';
const within=(root,target)=>target.startsWith(root+path.sep);

async function htmlPages(dir,prefix=''){
  const entries=await fs.readdir(dir,{withFileTypes:true});
  const pages=[];
  for(const entry of entries.filter(included)){
    const route=prefix+'/'+encodeURIComponent(entry.name);
    if(entry.isDirectory())pages.push(...await htmlPages(path.join(dir,entry.name),route));
    else if(entry.isFile()&&/\.html?$/i.test(entry.name))pages.push(route);
  }
  return pages.sort((a,b)=>a.localeCompare(b,'zh-CN'));
}

export function localProjects(root,pickFolder=chooseProjectFolder){
  let preview;
  let selected;
  async function startPreview(){
    const server=http.createServer(async(req,res)=>{
      try{
        const host='127.0.0.1:'+server.address().port;
        if(req.headers.host!==host||!['GET','HEAD'].includes(req.method))throw new Error();
        const url=new URL(req.url,'http://'+host);
        const parts=url.pathname.split('/').slice(1).filter(Boolean).map(decodeURIComponent);
        if(parts.length<1||parts.some(name=>!included({name})||/[\\/:\x00-\x1f]/.test(name)))throw new Error();
        if(url.pathname.endsWith('/'))parts.push('index.html');
        if(parts.length<2)throw new Error();
        let project=selected?.id===parts[0]?selected.folder:null;
        if(!project){
          const realRoot=await fs.realpath(root);
          project=await fs.realpath(path.join(realRoot,parts[0]));
          if(!within(realRoot,project))throw new Error();
        }
        const file=await fs.realpath(path.join(project,...parts.slice(1)));
        const ext=path.extname(file).toLowerCase();
        if(!within(project,file)||!Object.hasOwn(mime,ext))throw new Error();
        const info=await fs.stat(file);
        if(!info.isFile())throw new Error();
        res.writeHead(200,{'Content-Type':mime[ext],'Content-Length':info.size,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
        if(req.method==='HEAD')res.end();
        else createReadStream(file).on('error',()=>res.destroy()).pipe(res);
      }catch{
        res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});
        res.end('本地项目文件不存在。');
      }
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    server.unref();
    return 'http://127.0.0.1:'+server.address().port;
  }
  function previewOrigin(){
    preview??=startPreview().catch(()=>{preview=undefined;throw new Error('无法启动本地项目预览。');});
    return preview;
  }
  async function list(){
    const entries=await fs.readdir(root,{withFileTypes:true}).catch(e=>{
      if(e.code==='ENOENT')return [];
      throw e;
    });
    const projects=[];
    for(const entry of entries.filter(e=>included(e)&&e.isDirectory())){
      const pages=await htmlPages(path.join(root,entry.name));
      if(pages.length)projects.push({name:entry.name,pages});
    }
    if(!projects.length)return projects;
    const origin=await previewOrigin();
    return projects.map(project=>({...project,base:origin+'/'+encodeURIComponent(project.name)+'/'}));
  }
  async function choose(){
    const folder=await pickFolder();
    if(!folder)return null;
    const project=await fs.realpath(folder);
    const pages=await htmlPages(project);
    if(!pages.length)throw new Error('所选文件夹没有可验收的 HTML 页面。请选择静态站点的输出目录。');
    const id='selected-'+createHash('sha256').update(project).digest('hex');
    const origin=await previewOrigin();
    selected={id,folder:project};
    return {id,name:path.basename(project)||project,pages,base:origin+'/'+id+'/'};
  }
  return {list,choose};
}
