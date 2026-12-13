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
