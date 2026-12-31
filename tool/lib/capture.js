import { chromium } from 'playwright';
import { checkSize } from './compare.js';

const pause=ms=>new Promise(r=>setTimeout(r,ms));
export async function capture(options){
  const {url,width,height,scale=1,fullPage=true,wait=1000,lazy=true,selectors=[],channel='chromium',mobile=false}=options;
  let parsed;
  try{parsed=new URL(url);}catch{throw new Error('请输入完整的网址，例如 https://example.com/。');}
  if(!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password)throw new Error('仅支持不含用户名密码的 HTTP/HTTPS URL。');
  const launchOptions={headless:true};
  if(channel==='edge')launchOptions.channel='msedge';
  if(channel==='chrome')launchOptions.channel='chrome';
  if(process.env.QA_BROWSER_PATH)launchOptions.executablePath=process.env.QA_BROWSER_PATH;
  let browser;
  try{browser=await chromium.launch(launchOptions);}catch(e){throw new Error('浏览器启动失败。请运行 playwright install chromium，或在设置中选择已安装的 Edge/Chrome。\n'+e.message);}
  const warnings=[];
  try{
    const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:scale,isMobile:mobile,hasTouch:mobile,locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:false});
    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    const response=await page.goto(parsed.href,{waitUntil:'domcontentloaded',timeout:45000});
    if(response && response.status()>=400)warnings.push('网页返回 HTTP '+response.status()+'；请确认截图是否为错误页面。');
    await page.waitForLoadState('load',{timeout:12000}).catch(()=>warnings.push('页面 load 等待超时，已继续截图。'));
    await page.evaluate(async()=>{if(document.fonts)await Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,8000))]);});
    await page.addStyleTag({content:'html { scroll-behavior: auto !important; }'}).catch(()=>{});
    const getDimensions=()=>page.evaluate(()=>({width:Math.max(document.documentElement.scrollWidth,document.body?.scrollWidth||0,innerWidth),height:Math.max(document.documentElement.scrollHeight,document.body?.scrollHeight||0,innerHeight)}));
    if(fullPage&&lazy){
      const revealCandidates=await page.evaluateHandle(()=>{
        const candidates=new Map();
        for(const element of document.body.querySelectorAll('*')){
          if(element.closest('[data-aos]'))continue;
          const rect=element.getBoundingClientRect();
          if(rect.top<innerHeight||!rect.width||!rect.height||rect.right<=0||rect.left>=innerWidth)continue;
          const style=getComputedStyle(element);
          const hidden=style.visibility==='hidden'||Number(style.opacity)<=.05;
          const shifted=style.transform!=='none'&&!new DOMMatrixReadOnly(style.transform).isIdentity;
          if(hidden||shifted)candidates.set(element,{hidden,shifted,revealed:false});
        }
        return candidates;
      });
      let y=0;
      for(let step=0;step<60;step++){
        const d=await getDimensions();checkSize(Math.round(d.width*scale),Math.round(d.height*scale));
        y=Math.min(y+Math.max(200,Math.floor(height*.8)),Math.max(0,d.height-height));
        await page.evaluate(p=>window.scrollTo(0,p),y);await pause(90);
        await page.evaluate(candidates=>{
          for(const [element,state] of candidates){
            if(state.revealed)continue;
            const rect=element.getBoundingClientRect();
            if(rect.bottom<=0||rect.top>=innerHeight)continue;
            const style=getComputedStyle(element);
            const visible=style.visibility==='visible'&&Number(style.opacity)>.05;
            const inPlace=style.transform==='none'||new DOMMatrixReadOnly(style.transform).isIdentity;
            state.revealed=visible&&(state.hidden||inPlace);
          }
        },revealCandidates);
        if(y>=d.height-height)break;
        if(step===59)warnings.push('懒加载滚动达到上限，部分图片可能尚未加载。');
      }
      await page.evaluate(()=>window.scrollTo(0,0));await pause(150);
      await pause(wait);
      await page.evaluate(candidates=>{
        for(const [element,state] of candidates){
          if(!state.revealed||!element.isConnected)continue;
          const style=getComputedStyle(element);
          const hidden=style.visibility==='hidden'||Number(style.opacity)<.95;
          const shifted=style.transform!=='none'&&!new DOMMatrixReadOnly(style.transform).isIdentity;
          if((state.hidden&&hidden)||(state.shifted&&shifted)){
            element.setAttribute('data-visual-qa-keep-visible','');
          }
        }
      },revealCandidates);
      await revealCandidates.dispose();
    }else{
      await pause(wait);
    }
    // Keep reveal elements visible after the page returns to the top.
    await page.addStyleTag({content:`
      [data-aos], [data-visual-qa-keep-visible] {
        transition: none !important;
        opacity: 1 !important;
        transform: none !important;
      }
      [data-visual-qa-keep-visible] {
        animation: none !important;
        visibility: visible !important;
        translate: none !important;
        rotate: none !important;
        scale: none !important;
      }
    `});
    await page.evaluate(async()=>{await Promise.race([Promise.all([...document.images].filter(i=>i.complete===false&&i.loading!=='lazy').map(i=>typeof i.decode==='function'?i.decode().catch(()=>{}):Promise.resolve())),new Promise(r=>setTimeout(r,4000))]);}).catch(()=>{});
    const d=await getDimensions();checkSize(Math.round((fullPage?d.width:width)*scale),Math.round((fullPage?d.height:height)*scale));
    const masks=[];
    for(const selector of selectors){
      try{
        const locator=page.locator(selector), count=await locator.count();
        if(!count){warnings.push('屏蔽选择器未匹配：'+selector);continue;}
        for(let i=0;i<Math.min(count,50);i++){
          const box=await locator.nth(i).boundingBox({timeout:1000}).catch(()=>null);
          if(box)masks.push({name:selector,x:box.x*scale,y:box.y*scale,width:box.width*scale,height:box.height*scale});
        }
        if(count>50)warnings.push('选择器匹配超过 50 个，仅处理前 50 个：'+selector);
      }catch{warnings.push('无效或无法读取的选择器：'+selector);}
    }
    if(masks.length>50)warnings.push('自动屏蔽区超过 50 个，仅保留前 50 个。');
    const buffer=await page.screenshot({type:'png',fullPage,animations:'disabled',caret:'hide',scale:'device',timeout:45000});
    return {buffer,masks:masks.slice(0,50),warnings,finalUrl:page.url(),httpStatus:response?.status()??null};
  }finally{await browser.close();}
}
