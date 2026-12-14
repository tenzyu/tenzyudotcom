// systemd's sd_listen_fds convention; never silently bind a second listener
// when a malformed activation environment is present.
export function inheritedListener(env=process.env,pid=process.pid){
  const keys=['LISTEN_PID','LISTEN_FDS','LISTEN_FDNAMES'];
  if(keys.every(key=>env[key]===undefined))return null;
  if(env.LISTEN_PID!==String(pid)||env.LISTEN_FDS!=='1'||
      (env.LISTEN_FDNAMES!==undefined&&env.LISTEN_FDNAMES!=='receiver'))
    throw new Error('Expected one receiver socket inherited from systemd');
  for(const key of keys)delete env[key];
  return 3;
}
