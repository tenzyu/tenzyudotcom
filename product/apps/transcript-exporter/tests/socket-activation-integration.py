"""Exercise real TCP descriptor inheritance and two idle exits in a private loopback namespace.

Uses only a temporary synthetic archive and a test pairing token.
Run with python3 product/apps/transcript-exporter/tests/socket-activation-integration.py.
"""
from contextlib import closing
import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")
TOKEN = "a" * 64
PORT = 17383
SNAPSHOT = {
    "schemaVersion": 1, "id": "s",
    "source": {"provider": "chatgpt", "conversationId": "c"},
    "title": "Fixture", "createdAt": None, "updatedAt": None,
    "exportedAt": "2026-01-01T00:00:00Z",
    "capture": {"method": "observed-network", "freshness": "unverified",
                "rawRecordCount": 1},
    "coverage": {"activePath": "observed-complete",
                 "revisions": "not-loaded", "assets": "unavailable"},
    "messages": {"m0": {"providerId": "m", "role": "user",
                        "createdAt": None, "parentProviderId": None,
                        "hasVersions": False,
                        "parts": [{"kind": "markdown", "text": "first",
                                   "language": None, "availability": "inline"}]}},
    "activePath": ["m0"], "revisions": [],
}
# exec preserves PID, as systemd does when passing LISTEN_PID to ExecStart.
WRAPPER = """import os,sys
fd=int(sys.argv[1])
if fd != 3:
    os.dup2(fd,3,inheritable=True)
    os.close(fd)
os.set_inheritable(3,True)
os.environ.update(LISTEN_PID=str(os.getpid()),LISTEN_FDS='1',LISTEN_FDNAMES='receiver')
os.execv(sys.argv[2],sys.argv[2:])
"""

def main():
    assert NODE, "Node.js unavailable"
    use_default = "--default-idle" in sys.argv[1:]
    with tempfile.TemporaryDirectory() as tmp, socket.socket() as listener:
        root = Path(tmp)
        config = root / "config"
        token_path = config / "transcript-exporter" / "receiver-token"
        token_path.parent.mkdir(parents=True, mode=0o700)
        token_path.write_text(TOKEN + "\n")
        token_path.chmod(0o600)
        env = {**os.environ, "XDG_CONFIG_HOME": str(config)}
        env.pop("TRANSCRIPT_RECEIVER_IDLE_MS", None)
        if not use_default:
            env["TRANSCRIPT_RECEIVER_IDLE_MS"] = "250"
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", PORT))
        listener.listen(511)
        digests = []
        for generation in range(2):
            # A TCP request is already queued while no receiver process exists.
            with closing(http.client.HTTPConnection("127.0.0.1", PORT, timeout=5)) as client:
                client.request("POST", "/v1/snapshots", body=json.dumps(SNAPSHOT),
                               headers={"Authorization": "Bearer " + TOKEN,
                                        "Content-Type": "application/json"})
                start = time.monotonic()
                child = subprocess.Popen(
                    [sys.executable, "-c", WRAPPER, str(listener.fileno()),
                     NODE, str(ROOT / "scripts/receiver.mjs"), str(root / "archive")],
                    env=env, pass_fds=(listener.fileno(),),
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                try:
                    response = client.getresponse()
                    receipt = json.loads(response.read())
                    assert response.status == 200, receipt
                    assert receipt["ok"] and receipt["created"] == (generation == 0), receipt
                    digests.append(receipt["digest"])
                    print(f"generation {generation+1}: queued request acknowledged in "
                          f"{(time.monotonic()-start)*1000:.1f} ms; created={receipt['created']}")
                    acknowledged = time.monotonic()
                    out, err = child.communicate(timeout=12 if use_default else 5)
                    idle_seconds = time.monotonic() - acknowledged
                    if use_default:
                        assert 4.5 <= idle_seconds < 12, idle_seconds
                    print(f"generation {generation+1}: post-ack exit after {idle_seconds:.3f}s")
                    assert child.returncode == 0, (child.returncode, out, err)
                    assert "(socket activated)" in out, out
                    print(f"generation {generation+1}: clean idle exit")
                finally:
                    if child.poll() is None:
                        child.kill()
                        child.wait()
        assert digests[0] == digests[1]
        assert listener.getsockname() == ("127.0.0.1", PORT)
        assert token_path.read_text().strip() == TOKEN
        print("PASS: listener retained by parent, duplicate receipt after reactivation, token unchanged")


if __name__ == "__main__":
    main()
