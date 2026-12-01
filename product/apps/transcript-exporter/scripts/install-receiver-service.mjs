import {mkdir,writeFile,realpath} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

if(process.platform!=='linux'||!process.argv[2])throw new Error('Usage: node scripts/install-receiver-service.mjs ARCHIVE_DIRECTORY (Linux systemd user session)');
const directory=resolve(process.argv[2]);
const receiver=fileURLToPath(new URL('./receiver.mjs',import.meta.url));
const config=process.env.XDG_CONFIG_HOME??join(homedir(),'.config');
const tokenPath=join(config,'transcript-exporter','receiver-token');
await realpath(tokenPath);
const unitDir=join(config,'systemd','user');
await mkdir(unitDir,{recursive:true,mode:0o700});
const quote=value=>{
  if(/[\r\n\0]/.test(value))throw new Error('Unsupported path');
  return JSON.stringify(value.replaceAll('%','%%'));
};
const unit=`[Unit]
Description=Local transcript archive receiver

[Service]
Type=simple
ExecStart=:${quote(process.execPath)} ${quote(receiver)} ${quote(directory)}
Restart=on-failure
RestartSec=2s
NoNewPrivileges=true
UMask=0077

[Install]
WantedBy=default.target
`;
await writeFile(join(unitDir,'transcript-receiver.service'),unit,{mode:0o600});
for(const args of [['daemon-reload'],['enable','transcript-receiver.service'],['restart','transcript-receiver.service']]){
  const result=spawnSync('systemctl',['--user',...args],{stdio:'inherit'});
  if(result.error||result.status!==0)throw result.error??new Error('systemctl failed: '+args.join(' '));
}
