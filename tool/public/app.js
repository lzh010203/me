'use strict';
const $=id=>document.getElementById(id);
const token=document.querySelector('meta[name="qa-token"]').content;
const projectFrames=new Map();
let projects=[],activeLink='',activeFileKey='',busy=false,shownResult=null;
const localProject=()=>projects.find(project=>project.name===$('project').value);
const percent=value=>value==null?'不适用':value.toFixed(2)+'%';
const validRoute=(route,project)=>project.pages.includes(route==='/'?'/index.html':route);
const mappingKey=project=>'visual-qa.page-mappings.'+JSON.stringify([project.name,activeFileKey]);

function savedMappings(project){
  try{return new Map(JSON.parse(localStorage.getItem(mappingKey(project))||'[]'));}
  catch{return new Map();}
}
function restoreMappings(project){
  for(const [id,route] of savedMappings(project)){
    if(!/^\d+:\d+$/.test(id)||!validRoute(route,project))continue;
    if(!projectFrames.has(id))projectFrames.set(id,{id,name:id,route:'',manual:true});
    projectFrames.get(id).route=route;
  }
}
function saveMapping(frame,project){
  const route=frame.route.trim();
  if(route&&!validRoute(route,project))return;
  const mappings=savedMappings(project);
  if(route)mappings.set(frame.id,route);
  else mappings.delete(frame.id);
  try{localStorage.setItem(mappingKey(project),JSON.stringify([...mappings]));}
  catch{status('浏览器无法保存页面关联，当前关联仍可用于验收。');}
}

async function api(endpoint,body){
  const res=await fetch('/api/'+endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-QA-Token':token},body:JSON.stringify(body)});
  const data=await res.json();if(!res.ok)throw new Error(data.error||'请求失败');return data;
}
const pagePresence=globalThis.crypto.randomUUID();
function sendPresence(){api('presence',{page:pagePresence}).catch(()=>{});}
sendPresence();
setInterval(sendPresence,12000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)sendPresence();});
window.addEventListener('pageshow',sendPresence);
window.addEventListener('pagehide',()=>{
  fetch('/api/presence',{method:'POST',keepalive:true,
    headers:{'Content-Type':'application/json','X-QA-Token':token},
    body:JSON.stringify({page:pagePresence,closed:true})
  }).catch(()=>{});
});
const normalizePage=name=>name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
function matchLocalPages(frames,project){
  const candidates=new Map();
  for(const route of project.pages){
    const name=decodeURIComponent(route.split('/').at(-1)).replace(/\.html?$/i,'');
    const aliases=[name,name.replace(/^\d+(?:[-_.]\d+)*[-_. ]*/,'')];
    if(route.toLowerCase()==='/index.html')aliases.push('首页','主页','home','homepage');
    for(const alias of new Set(aliases.map(normalizePage).filter(Boolean))){
      if(!candidates.has(alias))candidates.set(alias,new Set());
      candidates.get(alias).add(route);
    }
  }
  const used=new Set([...projectFrames.values()].map(frame=>frame.route).filter(Boolean));
  const proposals=new Map();
  for(const frame of frames){
    if(frame.route)continue;
    const routes=candidates.get(normalizePage(frame.name));
    if(routes?.size!==1)continue;
    const [route]=routes;
    if(used.has(route))continue;
    if(!proposals.has(route))proposals.set(route,[]);
    proposals.get(route).push(frame);
  }
  for(const [route,matching] of proposals)if(matching.length===1)matching[0].route=route;
}

function status(message){$('status').textContent=message;}
function setBusy(value){
  busy=value;
  for(const element of document.querySelectorAll('input, select, button:not(.view-comparison)'))element.disabled=value;
  updateRetry();
}
function updateRetry(){
  $('retryFailed').hidden=![...projectFrames.values()].some(frame=>frame.failed);
}
function renderProjects(){
  const prior=$('project').value;
  $('project').replaceChildren(new Option('请选择本地项目',''));
  for(const project of projects)$('project').add(new Option(project.name,project.name));
  $('project').value=projects.some(project=>project.name===prior)?prior:projects.length===1?projects[0].name:'';
  $('projectOptions').hidden=projects.length<=1;
  const routes=localProject()?.pages||[];
  $('routes').replaceChildren(...routes.map(route=>new Option(decodeURIComponent(route),route)));
}
function renderFrames(){
  const frames=[...projectFrames.values()];
  $('projectPanel').hidden=!frames.length;
  const rows=$('rows');
  rows.replaceChildren();
  for(const frame of frames){
    const row=rows.insertRow();
    row.insertCell().textContent=frame.page?frame.page+' / '+frame.name:frame.name;
    const input=document.createElement('input');
    input.setAttribute('list','routes');
    input.setAttribute('aria-label',frame.name+' 的本地页面');
    input.value=frame.route;
    input.placeholder='/index.html';
    input.disabled=busy;
    input.addEventListener('input',()=>{
      if(frame.result&&shownResult===frame.result.id)hideComparison();
      frame.route=input.value;
      delete frame.result;
      delete frame.message;
      delete frame.failed;
      updateOutcome(frame);
      updateRetry();
    });
    input.addEventListener('change',()=>saveMapping(frame,localProject()));
    row.insertCell().append(input);
    frame.outcome=row.insertCell();
    updateOutcome(frame);
  }
}
function updateOutcome(frame){
  const cell=frame.outcome;
  cell.textContent=frame.message||(!frame.route.trim()?'未对应':'待验收');
  if(frame.result){
    if(!frame.message)cell.textContent=percent(frame.result.stats.match)+' ';
    const button=document.createElement('button');
    button.type='button';
    button.className='view-comparison row-action';
    button.textContent='查看对比';
    button.addEventListener('click',()=>showResult(frame.result));
    cell.append(button);
  }
  if(frame.route.trim()){
    const button=document.createElement('button');
    button.type='button';
    button.className='row-action';
    button.textContent='重新验收';
    button.disabled=busy;
    button.addEventListener('click',()=>rerun([frame]));
    cell.append(button);
  }
}
function hideComparison(){
  shownResult=null;
  $('comparison').hidden=true;
}
function showResult(result,scroll=true){
  shownResult=result.id;
  function jobFile(file){return '/api/jobs/'+result.id+'/'+file+'?token='+encodeURIComponent(token);}
  $('comparison').hidden=false;
  $('target').textContent=result.meta.finalUrl;
  $('match').textContent='匹配率 '+percent(result.stats.match)+' · 差异 '+percent(result.stats.difference);
  $('warnings').textContent=result.meta.warnings.join(' ');
  $('warnings').hidden=!result.meta.warnings.length;
  $('design').src=jobFile('design.png');
  $('actual').src=jobFile('actual.png');
  $('diff').src=jobFile('diff.png');
  $('export').href=jobFile('report.html');
  if(scroll)$('comparison').scrollIntoView();
}
$('project').addEventListener('change',()=>{
  for(const [id,frame] of projectFrames){
    if(frame.manual){projectFrames.delete(id);continue;}
    frame.route='';
    delete frame.result;
    delete frame.message;
    delete frame.failed;
  }
  hideComparison();
  renderProjects();
  if(localProject()&&activeFileKey){
    restoreMappings(localProject());
    matchLocalPages([...projectFrames.values()],localProject());
  }
  renderFrames();
  updateRetry();
});
$('forget').addEventListener('click',async()=>{
  try{
    await api('figma/forget',{});
    $('figmaToken').value='';
    status('本机保存的令牌已清除。');
  }catch(error){status(error.message);}
});
$('addFrame').addEventListener('click',()=>{
  const id=$('frameId').value.trim().replace('-',':');
  if(!/^\d+:\d+$/.test(id)){status('请输入有效的 Frame 节点 ID。');return;}
  if(!projectFrames.has(id))projectFrames.set(id,{id,name:id,route:'',manual:true});
  $('frameId').value='';
  renderFrames();
});

async function runFrames(frames,project,link,formToken){
  for(const [index,frame] of frames.entries()){
    frame.message='正在验收';
    updateOutcome(frame);
    status('正在验收 '+(index+1)+' / '+frames.length+' · '+frame.name);
    try{
      const route=frame.route.trim();
      if(!validRoute(route,project))throw new Error('请选择项目中的 HTML 页面。');
      const design=await api('figma/import',{link,token:formToken,node:frame.id,scale:1});
      const url=new URL('.'+route,project.base).href;
      const result=await api('capture',{url,design:design.image,designName:frame.name,designSource:'figma',channel:'chrome'});
      const http=result.meta.httpStatus;
      if(http>=400)throw new Error('网页 HTTP '+http);
      if(result.stats.match==null)throw new Error('没有可比较的像素。');
      const refreshComparison=frame.result&&shownResult===frame.result.id;
      frame.result=result;
      if(refreshComparison)showResult(result,false);
      frame.failed=false;
      frame.message='';
    }catch(error){
      frame.failed=true;
      frame.message=error.message+(frame.result?'（可查看上次结果）':'');
    }
    updateOutcome(frame);
  }
  const failed=frames.filter(frame=>frame.failed).length;
  const covered=new Set([...projectFrames.values()].filter(frame=>frame.result&&!frame.failed)
    .map(frame=>frame.route.trim()==='/'?'/index.html':frame.route.trim()));
  status('已完成 '+(frames.length-failed)+' 项 · 失败 '+failed+' 项 · 未覆盖 '+project.pages.filter(route=>!covered.has(route)).length+' 个本地页面');
}

async function rerun(frames){
  const project=localProject();
  if(busy||!project||!activeLink||!frames.length)return;
  setBusy(true);
  try{await runFrames(frames,project,activeLink,$('figmaToken').value);}
  finally{setBusy(false);}
}
$('retryFailed').addEventListener('click',()=>rerun([...projectFrames.values()].filter(frame=>frame.failed)));

$('quickForm').addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy)return;
  setBusy(true);
  const link=$('quickLink').value.trim();
  const formToken=$('figmaToken').value;
  try{
    status('正在读取本地项目和 Figma 页面…');
    if(link!==activeLink){
      projectFrames.clear();
      activeLink='';
      activeFileKey='';
      hideComparison();
      renderFrames();
      updateRetry();
    }
    projects=await api('local-projects',{});
    renderProjects();
    const project=localProject();
    if(!project){
      status(projects.length?'请选择一个本地项目，再点击开始验收。':'「验收项目」中没有找到包含 HTML 页面的静态项目。');
      return;
    }
    if(link!==activeLink||!projectFrames.size){
      let data;
      try{data=await api('figma/frames',{link,token:formToken,project:true});}
      catch(error){$('authorization').open=true;throw error;}
      for(const frame of data.frames.filter(frame=>frame.pageCandidate)){
        if(!projectFrames.has(frame.id))projectFrames.set(frame.id,{...frame,route:''});
      }
      activeLink=link;
      activeFileKey=data.fileKey;
      restoreMappings(project);
      if(data.tokenSaved){
        $('figmaToken').value='';
        $('authorization').open=false;
      }
    }
    $('projectPanel').hidden=false;
    const frames=[...projectFrames.values()];
    matchLocalPages(frames,project);
    renderFrames();
    $('projectPanel').hidden=false;
    const configured=frames.filter(frame=>frame.route.trim());
    if(!configured.length){status('请给 Frame 选择对应的本地页面，再开始验收。');return;}
    await runFrames(configured,project,link,formToken);
  }catch(error){status(error.message);}
  finally{setBusy(false);}
});

