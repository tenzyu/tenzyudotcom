export function webURL(value){
  if(typeof value!=='string'||value.length>8192||!/^(?:https?):\/\//i.test(value)||/[\u0000-\u0020\u007f\\]/u.test(value))return null;
  try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&url.hostname&&!url.username&&!url.password?url.href:null;}catch{return null;}
}
