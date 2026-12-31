import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

export const MAX_PIXELS = 30_000_000;
export const MAX_EDGE = 30000;
export function checkSize(w,h){
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>MAX_EDGE||h>MAX_EDGE||w*h>MAX_PIXELS) throw new Error('图片或截图过大：单边最多 30,000 px，总像素最多 3000 万。请分段验收或降低导出倍率。');
}
export function decodePNG(buffer){
  if(buffer.length<33 || buffer.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||buffer.subarray(12,16).toString()!=='IHDR')throw new Error('请上传有效的 PNG 图片。');
  checkSize(buffer.readUInt32BE(16),buffer.readUInt32BE(20));
  return PNG.sync.read(buffer);
}
export function rects(list,w,h){
  if(!Array.isArray(list))return [];
  if(list.length>50)throw new Error('每类区域最多支持 50 个。');
  return list.flatMap(r=>{
    const a=[r.x,r.y,r.width,r.height].map(Number);
    if(a.some(n=>!Number.isFinite(n))||a[2]<=0||a[3]<=0)return [];
    const x=Math.max(0,Math.min(w,Math.floor(a[0]))), y=Math.max(0,Math.min(h,Math.floor(a[1])));
    const right=Math.max(x,Math.min(w,Math.ceil(a[0]+a[2]))),bottom=Math.max(y,Math.min(h,Math.ceil(a[1]+a[3])));
    return right>x&&bottom>y?[{x,y,width:right-x,height:bottom-y,name:String(r.name||'区域').slice(0,80)}]:[];
  });
}
function padded(image,w,h){
  const png=new PNG({width:w,height:h});
  png.data.fill(255);
  // Composite transparent artwork on white (common Figma export background).
  for(let y=0;y<image.height;y++){
    let dst=y*w*4,src=y*image.width*4;
    for(let x=0;x<image.width;x++,dst+=4,src+=4){
      const a=image.data[src+3]/255;
      png.data[dst]=Math.round(image.data[src]*a+255*(1-a));
      png.data[dst+1]=Math.round(image.data[src+1]*a+255*(1-a));
      png.data[dst+2]=Math.round(image.data[src+2]*a+255*(1-a));
    }
  }
  return png;
}
export function normalize(design,actual){
  const width=Math.max(design.width,actual.width),height=Math.max(design.height,actual.height);
  checkSize(width,height);
  return {design:padded(design,width,height),actual:padded(actual,width,height),width,height};
}
export function compare(design,actual,{threshold=.1,includeAA=false,masks=[],modules=[]}={}){
  const {design:a,actual:b,width:w,height:h}=normalize(design,actual);
  threshold=Number(threshold);
  if(!Number.isFinite(threshold)||threshold<0||threshold>1)throw new Error('差异容忍度必须为 0～1。');
  masks=rects(masks,w,h);modules=rects(modules,w,h);
  const diff=new PNG({width:w,height:h});
  pixelmatch(a.data,b.data,diff.data,w,h,{threshold,includeAA,diffMask:true,diffColor:[239,68,68]});
  const mask=new Uint8Array(w*h);
  for(const r of masks)for(let y=r.y;y<r.y+r.height;y++)mask.fill(1,y*w+r.x,y*w+r.x+r.width);
  // Count only pixels covered by at least one original image. Size mismatches always count.
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x,p=i*4,ad=x<design.width&&y<design.height,bd=x<actual.width&&y<actual.height;
    if(mask[i]||(!ad&&!bd)){
      mask[i]=1;diff.data[p]=100;diff.data[p+1]=116;diff.data[p+2]=139;diff.data[p+3]=255;
    }else if(ad!==bd){diff.data[p]=239;diff.data[p+1]=68;diff.data[p+2]=68;diff.data[p+3]=255;}
    else if(!diff.data[p+3]){
      const g=Math.round(.299*a.data[p]+.587*a.data[p+1]+.114*a.data[p+2]);
      diff.data[p]=diff.data[p+1]=diff.data[p+2]=Math.round(220+g*.137);diff.data[p+3]=255;
    }
  }
  // Pixelmatch output has red for differences; use separate flag derived from red color.
  const stats=r=>{
    let total=0,different=0,excluded=0;
    for(let y=r.y;y<r.y+r.height;y++)for(let x=r.x;x<r.x+r.width;x++){
      const i=y*w+x,p=i*4;
      if(mask[i]){excluded++;continue;}
      total++;if(diff.data[p]===239&&diff.data[p+1]===68&&diff.data[p+2]===68)different++;
    }
    return {total,different,excluded,match:total?100*(total-different)/total:null,difference:total?100*different/total:null};
  };
  return {width:w,height:h,design:a,actual:b,diff,stats:stats({x:0,y:0,width:w,height:h}),modules:modules.map(r=>({...r,...stats(r)})),masks,threshold,includeAA};
}
