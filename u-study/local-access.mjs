import {randomBytes,timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {protectForCurrentUser,unprotectForCurrentUser,writePrivateFile} from './local-secrets.mjs';

export const LOCAL_AUTH='bearer-v1';
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const accessFile=(directory,port)=>path.join(directory,`local-access-${port}.json`);
const purpose='local access';

export function createAccessToken(){return randomBytes(32).toString('base64url');}
export function authorization(token){return token?{Authorization:`Bearer ${token}`} : {};}

export function hasLocalAccess(header,token){
  const supplied=header?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  return !!supplied&&tokenPattern.test(token)&&timingSafeEqual(Buffer.from(supplied),Buffer.from(token));
}

export async function publishLocalAccess(directory,port,instanceId,token){
  const record=JSON.stringify({instanceId,token});
  const content=process.platform==='win32'?JSON.stringify({protected:await protectForCurrentUser(record,purpose)}):record;
  await writePrivateFile(accessFile(directory,port),content);
}

function accessError(code,detail){
  return Object.assign(new Error(`无法验证本地服务 [${code}]：${detail} 请使用启动后台的系统账号，从同一个 U Study 目录启动或停止。`),{code});
}

export async function readLocalAccess(directory,port,instanceId){
  let raw,file,record;
  try{raw=await readFile(accessFile(directory,port),'utf8');}
  catch(error){
    if(error.code==='ENOENT')throw accessError('LOCAL_ACCESS_MISSING',`端口 ${port} 上已有后台，但当前目录缺少本地凭据。请从原目录安全退出旧后台，或保存工作后重启电脑再从完整解压的目录启动。`);
    throw accessError('LOCAL_ACCESS_READ','无法读取本地凭据，请检查目录权限。');
  }
  try{file=JSON.parse(raw);}
  catch{throw accessError('LOCAL_ACCESS_FORMAT','本地凭据文件格式无效。');}
  if(process.platform==='win32'){
    if(typeof file?.protected!=='string'||!file.protected)throw accessError('LOCAL_ACCESS_FORMAT','本地加密凭据格式无效。');
    let decrypted;
    try{decrypted=await unprotectForCurrentUser(file.protected,purpose);}
    catch{throw accessError('LOCAL_ACCESS_DPAPI','Windows 当前用户无法解密本地凭据，请确认未更换 Windows 账号，并检查系统密钥保护。');}
    try{record=JSON.parse(decrypted);}
    catch{throw accessError('LOCAL_ACCESS_FORMAT','解密后的本地凭据格式无效。');}
  }else record=file;
  if(typeof instanceId!=='string'||record?.instanceId!==instanceId)throw accessError('LOCAL_ACCESS_INSTANCE','本地凭据与正在运行的后台实例不一致，可能是旧版后台或不同解压目录。');
  if(typeof record?.token!=='string'||!tokenPattern.test(record.token))throw accessError('LOCAL_ACCESS_FORMAT','本地访问令牌格式无效。');
  return record.token;
}

export function dashboardURL(base,token){return `${base}/#access=${token}`;}
