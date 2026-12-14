import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {receiverUnits} from '../scripts/receiver-units.mjs';

const installer=fileURLToPath(new URL('../scripts/install-receiver-service.mjs',import.meta.url));
const service='transcript-receiver.service',socket='transcript-receiver.socket';
const previous='[Unit]\nDescription=Old receiver\n[Service]\nType=simple\n[Install]\nWantedBy=default.target\n';
const mock=`#!${process.execPath}
const fs=require('node:fs'),path=require('node:path');
const {XDG_CONFIG_HOME:config,MOCK_STATE:file,FAIL_ENABLE:fail}=process.env;
const args=process.argv.slice(2);
if(args.shift()!=='--user')process.exit(2);
const verb=args.shift(),name=args.find(x=>!x.startsWith('--'));
const s=JSON.parse(fs.readFileSync(file));
const exists=n=>fs.existsSync(path.join(config,'systemd','user',n));
const save=()=>fs.writeFileSync(file,JSON.stringify(s));
if(verb==='show'){
  if(!name){console.log('fixture');process.exit(0);}
  if(!exists(name)){console.log('LoadState=not-found');process.exit(1);}
  if(args.includes('--property=FragmentPath,DropInPaths')){
    console.log('FragmentPath='+path.join(config,'systemd','user',name)+'\\nDropInPaths='+(s.dropIn??''));
    process.exit(0);
  }
  const unit=s[name]??{};
  const enabled=unit.enabled?'enabled':fs.readFileSync(path.join(config,'systemd','user',name),'utf8').includes('WantedBy=')?'disabled':'static';
  console.log('LoadState=loaded\\nActiveState='+(unit.active?'active':'inactive')+'\\nUnitFileState='+enabled);
  process.exit(0);
}
s.log.push([verb,...args]);
if(verb==='daemon-reload'){save();process.exit(0);}
const unit=s[name]??(s[name]={});
if(verb==='stop')unit.active=false;
else if(verb==='disable')unit.enabled=false;
else if(verb==='enable'){
  unit.enabled=true;
  if(args.includes('--now')){
    if(fail==='1'){save();process.exit(1);}
    unit.active=true;
  }
}else if(verb==='start')unit.active=true;
else process.exit(3);
save();
`;

for(const fail of [false,true])test('installer '+(fail?'rolls back failed socket activation':'replaces the eager unit with socket-only activation'),{skip:process.platform!=='linux'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-installer-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,'config'),units=join(config,'systemd','user'),bin=join(dir,'bin');
  const token=join(config,'transcript-exporter','receiver-token'),state=join(dir,'state.json');
  await mkdir(units,{recursive:true});await mkdir(bin);await mkdir(join(config,'transcript-exporter'));
  await writeFile(token,'a'.repeat(64),{mode:0o600});
  await writeFile(join(units,service),previous,{mode:0o600});
  await writeFile(state,JSON.stringify({[service]:{enabled:true,active:true},log:[]}));
  await writeFile(join(bin,'systemctl'),mock,{mode:0o700});
  const child=spawnSync(process.execPath,[installer,join(dir,'archive')],{
    encoding:'utf8',env:{...process.env,XDG_CONFIG_HOME:config,MOCK_STATE:state,FAIL_ENABLE:fail?'1':'0',PATH:bin+':'+process.env.PATH}
  });
  assert.equal(child.status,fail?1:0,child.stderr);
  const next=JSON.parse(await readFile(state,'utf8'));
  assert.equal(await readFile(token,'utf8'),'a'.repeat(64));
  if(fail){
    assert.equal(await readFile(join(units,service),'utf8'),previous);
    await assert.rejects(readFile(join(units,socket)),{code:'ENOENT'});
    assert.equal(next[service].enabled,true);
    assert.equal(next[service].active,true);
    assert.equal(next[socket].enabled,false);
  }else{
    assert.equal(next[service].enabled,false);
    assert.equal(next[service].active,false);
    assert.equal(next[socket].enabled,true);
    assert.equal(next[socket].active,true);
    assert.doesNotMatch(await readFile(join(units,service),'utf8'),/WantedBy=/);
    assert.match(await readFile(join(units,socket),'utf8'),/ListenStream=127.0.0.1:17383/);
  }
});

for(const modified of [false,true])test('no-argument reinstall '+(modified?'rejects an overridden unit before mutations':'preserves the existing archive path'),{skip:process.platform!=='linux'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-reinstall-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,'config'),units=join(config,'systemd','user'),bin=join(dir,'bin');
  const token=join(config,'transcript-exporter','receiver-token'),state=join(dir,'state.json');
  const directory=join(dir,'existing archive % with spaces');
  await mkdir(directory);await mkdir(units,{recursive:true});await mkdir(bin);await mkdir(join(config,'transcript-exporter'));
  await writeFile(token,'a'.repeat(64),{mode:0o600});
  await writeFile(join(directory,'sentinel'),'original archive');
  const old=receiverUnits({node:'/old/node',receiver:'/old/scripts/receiver.mjs',directory}).service
    .replace('Requires=transcript-receiver.socket\nAfter=transcript-receiver.socket\n','')+'\n[Install]\nWantedBy=default.target\n';
  await writeFile(join(units,service),old,{mode:0o600});
  await writeFile(state,JSON.stringify({[service]:{enabled:true,active:true},log:[],dropIn:modified?'/tmp/local.conf':''}));
  await writeFile(join(bin,'systemctl'),mock,{mode:0o700});
  const child=spawnSync(process.execPath,[installer],{encoding:'utf8',env:{...process.env,XDG_CONFIG_HOME:config,MOCK_STATE:state,PATH:bin+':'+process.env.PATH}});
  assert.equal(child.status,modified?1:0,child.stderr);
  assert.equal(await readFile(join(directory,'sentinel'),'utf8'),'original archive');
  assert.equal(await readFile(token,'utf8'),'a'.repeat(64));
  const next=JSON.parse(await readFile(state,'utf8'));
  if(modified){
    assert.equal(await readFile(join(units,service),'utf8'),old);
    assert.deepEqual(next.log,[]);
  }else{
    const value=await readFile(join(units,service),'utf8');
    assert.ok(value.includes(JSON.stringify(directory.replaceAll('%','%%'))));
    assert.equal(next[socket].enabled,true);
    assert.equal(next[service].enabled,false);
  }
});
