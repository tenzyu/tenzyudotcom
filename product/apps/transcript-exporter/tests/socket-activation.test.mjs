import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {connect} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {startReceiver} from '../native/receiver.mjs';
import {inheritedListener} from '../native/socket-activation.mjs';
import {receiverUnits,existingArchiveDirectory} from '../scripts/receiver-units.mjs';

test('activation environment is consumed and malformed inputs fail closed',()=>{
  assert.equal(inheritedListener({},123),null);
  const env={LISTEN_PID:'123',LISTEN_FDS:'1',LISTEN_FDNAMES:'receiver',OTHER:'untouched'};
  assert.equal(inheritedListener(env,123),3);
  assert.deepEqual(env,{OTHER:'untouched'});
  for(const invalid of [{LISTEN_FDS:'1'}, {LISTEN_PID:'124',LISTEN_FDS:'1'},
    {LISTEN_PID:'123',LISTEN_FDS:'2'}, {LISTEN_PID:'123',LISTEN_FDS:'1',LISTEN_FDNAMES:'other'}])
    assert.throws(()=>inheritedListener(invalid,123),/Expected one receiver socket/);
});

test('installer generates socket-only boot activation and preserves escaping',()=>{
  const {service,socket}=receiverUnits({node:'/a/node',receiver:'/b/receiver.mjs',directory:'/archive % test'});
  assert.match(service,/Requires=transcript-receiver.socket/);
  assert.match(service,/ExecStart=:"\/a\/node" "\/b\/receiver.mjs" "\/archive %% test"/);
  assert.doesNotMatch(service,/WantedBy=/);
  assert.match(socket,/ListenStream=127.0.0.1:17383/);
  assert.match(socket,/Accept=no/);
  assert.match(socket,/FileDescriptorName=receiver/);
  assert.match(socket,/WantedBy=sockets.target/);
});

test('idle timeout waits for open requests and resets after connection close',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'transcript-idle-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=await startReceiver({directory:dir,token:'a'.repeat(64),port:0,idleMs:150});
  const port=server.address().port;
  const sock=connect(port,'127.0.0.1');
  t.after(()=>sock.destroy());
  await new Promise((resolve,reject)=>{sock.once('connect',resolve);sock.once('error',reject);});
  sock.write('POST /v1/snapshots HTTP/1.1\r\nHost: 127.0.0.1:'+port+'\r\nAuthorization: Bearer '+'a'.repeat(64)+'\r\nContent-Type: application/json\r\nContent-Length: 10\r\n\r\n{');
  await sleep(300);
  assert.equal(server.listening,true);
  sock.destroy();
  await Promise.race([server.receiverDrained,sleep(3000).then(()=>assert.fail('idle shutdown did not finish'))]);
  assert.equal(server.listening,false);
});

test('invalid idle configuration fails before opening an archive',async()=>{
  await assert.rejects(startReceiver({directory:'/nonexistent',token:'a'.repeat(64),idleMs:-1}),/Invalid idle timeout/);
});

test('reinstall recovers only exact old and new units, including escaped percent and spaces',()=>{
  const paths={node:'/old/node',receiver:'/old/scripts/receiver.mjs',directory:'/archive %% \"test\"'};
  const {service}=receiverUnits(paths);
  const eager=service.replace('Requires=transcript-receiver.socket\nAfter=transcript-receiver.socket\n','')+'\n[Install]\nWantedBy=default.target\n';
  assert.equal(existingArchiveDirectory(service),paths.directory);
  assert.equal(existingArchiveDirectory(eager),paths.directory);
  for(const bad of [service+'Environment=FOO=bar\n',service.replace('%%','%x'),service.replace('ExecStart=:','ExecStart='),service.replace('/old/scripts/receiver.mjs','/tmp/other.mjs')])
    assert.throws(()=>existingArchiveDirectory(bad));
});
