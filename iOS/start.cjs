// Picks a port that this Windows install can actually bind (Hyper-V/WSL may reserve 8081-8480),
// then starts the Expo dev server for Expo Go on the local network.
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

function available(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host: '0.0.0.0', exclusive: true }, () => server.close(() => resolve(true)));
  });
}

(async () => {
  let port = 0;
  for (let candidate = 19000; candidate < 19100 && !port; candidate++) {
    if (await available(candidate)) port = candidate;
  }
  if (!port) {
    console.error('找不到可用的本地端口（19000-19099），请关闭占用这些端口的程序后重试。');
    process.exit(1);
  }
  console.log('手机端开发服务端口：' + port);
  const cli = path.join(__dirname, 'node_modules', 'expo', 'bin', 'cli');
  const child = spawn(process.execPath, [cli, 'start', '--lan', '--port', String(port)], {
    cwd: __dirname, stdio: 'inherit',
  });
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
})();
