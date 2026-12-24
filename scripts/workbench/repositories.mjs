import net from 'node:net';
import {once} from 'node:events';
import {lookup} from 'node:dns/promises';

// This socket is mounted only during an authorized main-shell resolution. No
// project-supplied URL becomes a host destination outside these repositories.
const repositories=new Set(['repo.maven.apache.org','repo1.maven.org','dl.google.com','maven.google.com',
  'plugins.gradle.org','plugins-artifacts.gradle.org','repo.gradle.org']);
const local=new net.BlockList();
for (const [network,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],
  ['169.254.0.0',16],['172.16.0.0',12],['192.168.0.0',16],['198.18.0.0',15],['224.0.0.0',3]]) local.addSubnet(network,bits);

export async function repositoryProxy(socket) {
  const connections=new Set();
  const server=net.createServer(client=>{
    connections.add(client);
    client.setTimeout(60000,()=>client.destroy());
    let remote,header='';
    client.on('close',()=>{connections.delete(client);remote?.destroy();});
    client.on('error',()=>client.destroy());
    async function request(data) {
      header+=data.toString('latin1');
      if (header.length>8192) return client.destroy();
      if (!header.includes('\r\n\r\n')) return;
      client.removeListener('data',request);
      client.pause();
      const name=/^CONNECT ([a-z0-9.-]+):443 HTTP\/1\.[01]\r\n/.exec(header)?.[1];
      if (!repositories.has(name) || !header.endsWith('\r\n\r\n')) return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      try {
        const {address}=await lookup(name,{family:4});
        if (client.destroyed || local.check(address)) return client.destroy();
        remote=net.connect(443,address);
        remote.on('error',()=>client.destroy());
        await once(remote,'connect');
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        remote.pipe(client);client.pipe(remote);
      } catch { client.destroy(); }
    }
    client.on('data',request);
  });
  server.maxConnections=16;
  server.listen(socket);
  await once(server,'listening');
  return ()=>{server.close();for (const conn of connections) conn.destroy();};
}

// Bubblewrap gives the resolver its own loopback. Adapt Java's TCP proxy API
// to the one mounted UNIX socket. Bind before starting the wrapper.
export const relay=`import socket,socketserver,select,threading,subprocess,os,sys
class Relay(socketserver.BaseRequestHandler):
    def handle(self):
        with socket.socket(socket.AF_UNIX) as peer:
            peer.connect('/repositories')
            while True:
                ready,_,_=select.select([self.request,peer],[],[],60)
                if not ready: return
                for source in ready:
                    data=source.recv(65536)
                    if not data: return
                    (peer if source is self.request else self.request).sendall(data)
with socketserver.ThreadingTCPServer(('127.0.0.1',0),Relay) as server:
    server.daemon_threads=True
    threading.Thread(target=server.serve_forever,daemon=True).start()
    os.environ['JAVA_TOOL_OPTIONS']+=' -Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort='+str(server.server_address[1])
    sys.exit(subprocess.call(['/usr/bin/sh','gradlew','--no-daemon','--max-workers=2',sys.argv[1]]))`;
