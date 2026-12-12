'use strict';

/** ffmpeg 定位、下载与 m4a→mp3 转换。 */

const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { execFile, spawn } = require('child_process');

/** 优先国内镜像（单文件 gz，约 29MB），失败再回退官方整包 zip。 */
const SOURCES = [
  { url: 'https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.0/ffmpeg-win32-x64.gz', kind: 'gz' },
  { url: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip', kind: 'zip' },
  { url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip', kind: 'zip' },
];

function run(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 1 << 24, ...options }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message || '').toString().trim().slice(-400)));
      else resolve({ stdout: stdout.toString(), stderr: stderr.toString() });
    });
  });
}

function localDir() {
  return path.join(app.getPath('userData'), 'ffmpeg');
}

function localBinary() {
  return path.join(localDir(), 'ffmpeg.exe');
}

/** 依次查找：设置中指定 → 应用数据目录 → 系统 PATH。 */
async function findFfmpeg(settings = {}) {
  const custom = settings.ffmpegPath && String(settings.ffmpegPath).trim();
  if (custom && fs.existsSync(custom)) return { ok: true, path: custom, source: 'custom' };
  if (fs.existsSync(localBinary())) return { ok: true, path: localBinary(), source: 'downloaded' };
  try {
    await run('ffmpeg', ['-version']);
    return { ok: true, path: 'ffmpeg', source: 'system' };
  } catch {
    return { ok: false, path: '', source: 'none' };
  }
}

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === name) return full;
    if (entry.isDirectory()) {
      const found = findFile(full, name);
      if (found) return found;
    }
  }
  return '';
}

/** 下载到本地文件，带进度回调。 */
async function downloadTo(url, dest, onProgress) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') || 0);
  const out = fs.createWriteStream(dest);
  let received = 0;
  let lastTick = 0;
  try {
    for await (const chunk of res.body) {
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      received += chunk.length;
      if (Date.now() - lastTick > 300) {
        lastTick = Date.now();
        onProgress && onProgress({ phase: 'download', message: '正在下载 ffmpeg ...', received, total });
      }
    }
  } finally {
    await new Promise((resolve) => out.end(resolve));
  }
  if (total && received < total * 0.9) throw new Error('下载不完整');
}

async function downloadFfmpeg(onProgress) {
  fs.mkdirSync(localDir(), { recursive: true });
  const tmp = path.join(localDir(), 'ffmpeg-download.tmp');
  let lastError = null;

  for (const { url, kind } of SOURCES) {
    try {
      onProgress && onProgress({ phase: 'download', message: `正在下载 ${new URL(url).host} ...`, received: 0, total: 0 });
      await downloadTo(url, tmp, onProgress);

      onProgress && onProgress({ phase: 'extract', message: '正在安装 ffmpeg ...', received: 0, total: 0 });
      if (kind === 'gz') {
        const binTmp = `${localBinary()}.tmp`;
        await pipeline(fs.createReadStream(tmp), zlib.createGunzip(), fs.createWriteStream(binTmp));
        fs.renameSync(binTmp, localBinary());
      } else {
        const extractDir = path.join(localDir(), 'extract');
        fs.rmSync(extractDir, { recursive: true, force: true });
        fs.mkdirSync(extractDir, { recursive: true });
        await run('tar', ['-xf', tmp, '-C', extractDir]);
        const found = findFile(extractDir, 'ffmpeg.exe');
        if (!found) throw new Error('压缩包中未找到 ffmpeg.exe');
        fs.copyFileSync(found, localBinary());
        fs.rmSync(extractDir, { recursive: true, force: true });
      }
      fs.rmSync(tmp, { force: true });
      return { ok: true, path: localBinary() };
    } catch (e) {
      lastError = e;
      fs.rmSync(tmp, { force: true });
    }
  }
  throw new Error(`ffmpeg 下载失败：${lastError ? lastError.message : '未知错误'}`);
}

function convert(input, output, kbps, ffmpegPath) {
  return new Promise((resolve, reject) => {
    const args = ['-y', '-i', input, '-vn', '-codec:a', 'libmp3lame', '-b:a', `${kbps}k`, output];
    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(`ffmpeg 退出码 ${code}：${stderr.split('\n').slice(-3).join(' ')}`));
    });
  });
}

module.exports = { findFfmpeg, downloadFfmpeg, convert };
