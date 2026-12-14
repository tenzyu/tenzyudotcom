import {isAbsolute} from 'node:path';

export function receiverUnits({node,receiver,directory}){
  const quote=value=>{
    if(/[\r\n\0]/.test(value))throw new Error('Unsupported path');
    return JSON.stringify(value.replaceAll('%','%%'));
  };
  return {
    service:`[Unit]
Description=Local transcript archive receiver
Requires=transcript-receiver.socket
After=transcript-receiver.socket

[Service]
Type=simple
ExecStart=:${quote(node)} ${quote(receiver)} ${quote(directory)}
Restart=on-failure
RestartSec=2s
NoNewPrivileges=true
UMask=0077
`,
    socket:`[Unit]
Description=Local transcript archive receiver socket

[Socket]
ListenStream=127.0.0.1:17383
Accept=no
FileDescriptorName=receiver
Service=transcript-receiver.service

[Install]
WantedBy=sockets.target
`
  };
}

// Accept only the exact unit forms written by this installer and its eager
// predecessor. This is not a generic systemd ExecStart interpreter.
export function existingArchiveDirectory(unit){
  const lines=unit.split('\n').filter(line=>line.startsWith('ExecStart='));
  const quoted='"(?:[^"\\\\]|\\\\.)*"';
  const match=lines.length===1&&new RegExp('^ExecStart=:('+quoted+') ('+quoted+') ('+quoted+')$').exec(lines[0]);
  if(!match)throw Error('Cannot safely recover archive path; pass ARCHIVE_DIRECTORY explicitly');
  const decode=value=>{
    const path=JSON.parse(value);
    if(/%(?!%)/.test(path.replaceAll('%%',''))||!isAbsolute(path)||/[\r\n\0]/.test(path))
      throw Error('Unsupported existing receiver path');
    return path.replaceAll('%%','%');
  };
  const [node,receiver,directory]=match.slice(1).map(decode);
  if(!receiver.endsWith('/scripts/receiver.mjs'))throw Error('Not an installer-managed receiver');
  const {service}=receiverUnits({node,receiver,directory});
  const eager=service.replace('Requires=transcript-receiver.socket\nAfter=transcript-receiver.socket\n','')+
    '\n[Install]\nWantedBy=default.target\n';
  if(unit!==service&&unit!==eager)throw Error('Existing unit has local modifications; pass ARCHIVE_DIRECTORY explicitly');
  return directory;
}
