import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function checkPortListening(host, port) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(700);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(port, host);
  });
}

async function waitForPort(host, port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await checkPortListening(host, port)) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function resolvePhpExe() {
  const candidates = [
    'C:\\xampp_lite_8_5\\apps\\php\\php.exe',
    'D:\\xampp_lite_8_5\\apps\\php\\php.exe',
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      return p;
    }
  }
  return 'php';
}

function resolveApacheExe() {
  const candidates = [
    'D:\\xampp_lite_8_5\\apps\\apache\\bin\\httpd.exe',
    'C:\\xampp_lite_8_5\\apps\\apache\\bin\\httpd.exe',
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      return p;
    }
  }
  return null;
}

function resolveTmpDir() {
  const candidates = ['D:\\xampp_lite_8_5\\tmp', 'C:\\xampp_lite_8_5\\tmp'];
  for (const dir of candidates) {
    if (existsSync(path.dirname(dir))) {
      try {
        mkdirSync(dir, { recursive: true });
      } catch {
        // Ignore
      }
      return dir;
    }
  }
  const fallback = path.join(rootDir, 'storage', 'framework', 'cache');
  mkdirSync(fallback, { recursive: true });
  return fallback;
}

function spawnPersistentDetached(commandLine, workDir, exeFallback, argsFallback, envMap) {
  if (process.platform === 'win32') {
    const escapedCmd = commandLine.replace(/'/g, "''");
    const escapedDir = workDir.replace(/'/g, "''");
    const psScript = [
      '$si = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]0 } -ClientOnly;',
      `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${escapedCmd}'; CurrentDirectory = '${escapedDir}'; ProcessStartupInformation = $si };`,
      'exit [int]$r.ReturnValue',
    ].join(' ');

    const wmiRes = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
      { cwd: workDir, stdio: 'ignore' },
    );
    if (wmiRes.status === 0) {
      return true;
    }
  }

  const child = spawn(exeFallback, argsFallback, {
    cwd: workDir,
    env: envMap,
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.unref();
  return true;
}

async function main() {
  // 1. Always remove stale Vite `public/hot` so closing VS Code never leaves broken :5173 asset links
  const hotPath = path.join(rootDir, 'public', 'hot');
  if (existsSync(hotPath)) {
    rmSync(hotPath, { force: true });
  }

  // 2. Build latest production Vite bundle (~1.5s) so both eve.localhost and 127.0.0.1:8000 stay synced
  const viteBin = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');
  console.log('\nBuilding latest Eve frontend assets...');
  const buildRes = spawnSync(process.execPath, [viteBin, 'build'], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  if (buildRes.status !== 0) {
    process.exit(buildRes.status ?? 1);
  }

  const tmpDir = resolveTmpDir();
  const xamppRoot = existsSync('D:\\xampp_lite_8_5') ? 'D:/xampp_lite_8_5' : 'C:/xampp_lite_8_5';
  const serverEnv = {
    ...process.env,
    XAMPP_LITE_ROOT: xamppRoot,
    TMP: tmpDir,
    TEMP: tmpDir,
  };

  // 3. Ensure XAMPP Apache (http://eve.localhost) is running independently outside VS Code
  let apacheUp = await checkPortListening('127.0.0.1', 80);
  if (!apacheUp) {
    const httpdExe = resolveApacheExe();
    if (httpdExe) {
      const apacheRoot = path.dirname(path.dirname(httpdExe)).replace(/\\/g, '/');
      const apacheCmd = `cmd.exe /c "set XAMPP_LITE_ROOT=${xamppRoot}&& set TMP=${tmpDir}&& set TEMP=${tmpDir}&& "${httpdExe}" -d "${apacheRoot}""`;
      spawnPersistentDetached(
        apacheCmd,
        path.dirname(httpdExe),
        httpdExe,
        ['-d', apacheRoot],
        serverEnv,
      );
      apacheUp = await waitForPort('127.0.0.1', 80, 7000);
    }
  }

  // 4. Ensure Laravel server (http://127.0.0.1:8000) is running independently outside VS Code
  let artisanUp = await checkPortListening('127.0.0.1', 8000);
  if (!artisanUp) {
    const phpExe = resolvePhpExe();
    const artisanCmd = `cmd.exe /c "set XAMPP_LITE_ROOT=${xamppRoot}&& set TMP=${tmpDir}&& set TEMP=${tmpDir}&& "${phpExe}" artisan serve --host=127.0.0.1 --port=8000"`;
    spawnPersistentDetached(
      artisanCmd,
      rootDir,
      phpExe,
      ['artisan', 'serve', '--host=127.0.0.1', '--port=8000'],
      serverEnv,
    );
    artisanUp = await waitForPort('127.0.0.1', 8000, 8000);
  }

  console.log('\n======================================================');
  console.log('  Eve is READY (keeps running even after closing VS Code!)');
  console.log('======================================================');
  console.log(`  XAMPP URL : http://eve.localhost ${apacheUp ? '(RUNNING)' : '(Apache not started)'}`);
  console.log(`  Local URL : http://127.0.0.1:8000 ${artisanUp ? '(RUNNING)' : '(Failed to start)'}`);
  console.log('======================================================\n');
}

void main();
