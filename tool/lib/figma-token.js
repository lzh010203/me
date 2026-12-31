import {spawn} from 'node:child_process';
import {promises as fs} from 'node:fs';

const setup='$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.Security; $scope=[Security.Cryptography.DataProtectionScope]::CurrentUser; ';
const encrypt=setup+
  '$bytes=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd()); '+
  '$result=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,$scope); '+
  '[Console]::Write([Convert]::ToBase64String($result))';
const decrypt=setup+
  '$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); '+
  '$result=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,$scope); '+
  '[Console]::Write([Text.Encoding]::UTF8.GetString($result))';

function protect(command,value){
  return new Promise((resolve,reject)=>{
    const encoded=Buffer.from(command,'utf16le').toString('base64');
    const child=spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{
      windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:10000
    });
    let output='';
    child.stdout.setEncoding('utf8').on('data',chunk=>{output+=chunk;});
    child.stdin.on('error',reject);
    child.on('error',reject);
    child.on('close',code=>{
      if(code===0&&output.trim())resolve(output.trim());
      else reject(new Error('Windows 无法处理本机 Figma 令牌。'));
    });
    child.stdin.end(value,'utf8');
  });
}

export function figmaTokenStore(file){
  let saved;
  let pendingWrite=Promise.resolve();
  function queueWrite(write){
    const result=pendingWrite.then(write);
    pendingWrite=result.catch(()=>{});
    return result;
  }
  return {
    async get(){
      if(process.platform!=='win32')return '';
      if(saved!==undefined)return saved;
      const encrypted=await fs.readFile(file,'utf8').catch(e=>{
        if(e.code==='ENOENT')return '';
        throw e;
      });
      saved=encrypted?await protect(decrypt,encrypted):'';
      return saved;
    },
    save(value){return queueWrite(async()=>{
      if(process.platform!=='win32')return false;
      if(saved===value)return true;
      const encrypted=await protect(encrypt,value);
      const pending=file+'.tmp';
      await fs.writeFile(pending,encrypted,'utf8');
      await fs.rename(pending,file);
      saved=value;
      return true;
    });},
    clear(){return queueWrite(async()=>{
      await fs.rm(file,{force:true});
      saved='';
      await fs.rm(file+'.tmp',{force:true});
    });}
  };
}
