/**
 * scripts/dev.js - 开发模式启动器
 *
 * 启动前先检查端口是否被占用：
 *   - 端口空闲：直接使用
 *   - 端口被占用：自动改用下一个可用端口（并明确提示）
 * 然后启动 Vite 开发服务器，等待就绪后启动 Electron 窗口。
 */
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');

const PREFERRED_PORT = 5173; // 与 vite.config.js 保持一致
const HOST = '127.0.0.1';

// 检查端口是否被占用（返回 true=占用）
function checkPort(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ port, host: HOST });
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
  });
}

// 从 start 开始找下一个可用端口
async function findFreePort(start) {
  let port = start;
  while (await checkPort(port)) port++;
  return port;
}

// 等待端口就绪（Vite 启动完成）
function waitPortReady(port, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      checkPort(port).then((busy) => {
        if (busy) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - start > timeoutMs) {
          clearInterval(timer);
          reject(new Error('等待 Vite 启动超时'));
        }
      });
    }, 300);
  });
}

async function main() {
  const viteCli = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
  const electronPath = require('electron');
  const occupied = await checkPort(PREFERRED_PORT);
  const port = occupied ? await findFreePort(PREFERRED_PORT + 1) : PREFERRED_PORT;

  if (occupied) {
    console.log(`\n[启动检查] 端口 ${PREFERRED_PORT} 已被占用，自动改用端口 ${port}\n`);
  } else {
    console.log(`\n[启动检查] 端口 ${PREFERRED_PORT} 空闲，正常启动\n`);
  }

  // 直接管理子进程，避免退出时仅结束 npx 外壳而留下 Vite 监听端口。
  const vite = spawn(process.execPath, [viteCli, '--port', String(port), '--strictPort', '--host', HOST], {
    stdio: 'inherit',
  });
  let electron;
  const cleanup = (code = 0) => {
    vite.kill();
    electron?.kill();
    process.exit(code);
  };
  const fail = (message) => {
    console.error('[启动失败]', message);
    cleanup(1);
  };
  process.on('SIGINT', () => cleanup());
  process.on('SIGTERM', () => cleanup());

  vite.on('error', (error) => fail(`无法启动 Vite：${error.message}`));
  vite.on('exit', (code, signal) => fail(`Vite 已退出（${code ?? signal}）`));

  try {
    await waitPortReady(port);
  } catch (error) {
    fail(error.message);
  }

  const env = { ...process.env, VITE_DEV_SERVER_URL: `http://${HOST}:${port}` };
  delete env.ELECTRON_RUN_AS_NODE;
  electron = spawn(electronPath, ['.'], {
    stdio: 'inherit',
    env,
  });
  electron.on('error', (error) => fail(`无法启动 Electron：${error.message}`));
  electron.on('exit', (code, signal) => {
    if (code !== 0) console.error(`[启动失败] Electron 已退出（${code ?? signal}）`);
    cleanup(code ?? 1);
  });
}

main().catch((e) => {
  console.error('[启动失败]', e);
  process.exit(1);
});
