'use strict';

const { app, BrowserWindow, ipcMain, dialog, clipboard, Menu } = require('electron');
const fs = require('fs');
const path = require('path');

app.setName('网易云音频爬虫');

const { NcmClient, parseInput, splitTags, tagsToEn, msToMmss } = require('./ncm');
const { findFfmpeg, downloadFfmpeg, convert } = require('./ffmpeg');

const DEFAULT_SETTINGS = {
  cookie: '',
  convertToMp3: true,
  bitrate: 128,
  recordGenre: true,
  level: 'exhigh',
  concurrency: 2,
  retries: 1,
  ffmpegPath: '',
  saveDir: '',
  naming: {
    connector: ' - ',
    segments: [
      { key: 'artist', enabled: true },
      { key: 'title', enabled: true },
      { key: 'album', enabled: false },
      { key: 'genre', enabled: false },
      { key: 'duration', enabled: false },
    ],
  },
};

let win = null;
let settings = { ...DEFAULT_SETTINGS };
let crawlState = { cancelled: false, paused: false };

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf-8'));
    settings = {
      ...DEFAULT_SETTINGS,
      ...saved,
      naming: { ...DEFAULT_SETTINGS.naming, ...(saved.naming || {}) },
    };
    if (!Array.isArray(settings.naming.segments) || !settings.naming.segments.length) {
      settings.naming = { ...DEFAULT_SETTINGS.naming };
    }
  } catch {
    settings = { ...DEFAULT_SETTINGS };
  }
  if (!settings.cookie) settings.cookie = readProjectCookie();
  return settings;
}

function saveSettings(next) {
  settings = { ...settings, ...next };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), 'utf-8');
  return settings;
}

function normalizeCookieFile(file) {
  const text = fs.readFileSync(file, 'utf-8');
  try {
    const j = JSON.parse(text);
    if (typeof j.cookie === 'string') return j.cookie;
    if (Array.isArray(j.cookies)) return j.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch {
    // 纯文本 cookie
  }
  return text.trim();
}

/** 自动尝试读取项目中的 data/cookies.json。 */
function readProjectCookie() {
  const candidates = [
    path.join(app.getAppPath(), '..', 'data', 'cookies.json'),
    path.join(process.cwd(), '..', 'data', 'cookies.json'),
    path.join(process.cwd(), 'data', 'cookies.json'),
    path.join(app.getPath('userData'), 'cookies.json'),
  ];
  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) {
        const cookie = normalizeCookieFile(file);
        if (cookie) return cookie;
      }
    } catch {
      // 忽略不可读文件
    }
  }
  return '';
}

/** 检测 Cookie 登录态，返回 { ok, message }。 */
async function checkCookie(cookie) {
  const client = new NcmClient(typeof cookie === 'string' ? cookie : settings.cookie);
  if (!client.cookie) return { ok: false, message: '未填写 Cookie' };
  try {
    const info = await client.checkLogin();
    return info.loggedIn
      ? { ok: true, message: info.nickname ? `已登录：${info.nickname}` : '登录有效' }
      : { ok: false, message: 'Cookie 失效' };
  } catch (err) {
    return { ok: false, message: `检测失败：${err.message}` };
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 1020,
    minHeight: 660,
    backgroundColor: '#f2f2f2',
    title: '网易云音频爬虫',
    icon: path.join(__dirname, '..', 'assets', 'logo.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#242424', symbolColor: '#d8d8d8', height: 56 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('closed', () => {
    win = null;
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sanitizeFileName(text) {
  return String(text)
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
}

function segmentValue(key, song, genreEn) {
  switch (key) {
    case 'artist':
      return song.artists.map((a) => a.name).join(' & ');
    case 'title':
      return song.name;
    case 'album':
      return song.album.name;
    case 'genre':
      return genreEn || '';
    case 'duration':
      return msToMmss(song.duration);
    default:
      return '';
  }
}

function buildBaseName(song, naming, genreEn) {
  const parts = (naming.segments || [])
    .filter((s) => s.enabled)
    .map((s) => segmentValue(s.key, song, genreEn))
    .filter(Boolean);
  return parts.length ? parts.join(naming.connector || ' - ') : song.name;
}

function uniquePath(dir, baseName, ext, used) {
  let name = `${sanitizeFileName(baseName)}${ext}`;
  const stem = sanitizeFileName(baseName);
  for (let i = 2; fs.existsSync(path.join(dir, name)) || used.has(name); i += 1) {
    name = `${stem} (${i})${ext}`;
  }
  used.add(name);
  return path.join(dir, name);
}

function csvCell(value) {
  const text = value == null ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const CSV_HEADER = ['序号', '歌曲名称', 'song id', '总时长', '歌手', 'artist id', '专辑', 'album id',
  '语种', '歌曲类型', '歌曲类型_en', 'genre', '音频文件'];

function writeCsv(dir, rows) {
  const name = `爬取记录_${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.csv`;
  const file = path.join(dir, name);
  const lines = [CSV_HEADER.map(csvCell).join(',')];
  for (const row of rows) lines.push(CSV_HEADER.map((k) => csvCell(row[k])).join(','));
  fs.writeFileSync(file, '\ufeff' + lines.join('\r\n'), 'utf-8');
  return file;
}

async function runPool(items, limit, worker) {
  let index = 0;
  const size = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: size }, async () => {
    for (;;) {
      // 暂停时不再领取新任务，已在下载的歌曲会继续完成
      while (crawlState.paused && !crawlState.cancelled) await sleep(200);
      if (crawlState.cancelled) return;
      const i = index++;
      if (i >= items.length) return;
      await worker(items[i], i);
    }
  }));
}

async function handleCrawl(payload) {
  const { dir, songs, options } = payload;
  if (!dir) throw new Error('未选择保存目录');
  if (!songs || !songs.length) throw new Error('请先选择要爬取的歌曲');
  if (!settings.cookie && !options.cookie) throw new Error('未设置 Cookie，请在设置区粘贴或导入登录 Cookie');

  const client = new NcmClient(options.cookie || settings.cookie);
  client.setCookie(options.cookie || settings.cookie);

  let ffmpegPath = options.ffmpegPath || settings.ffmpegPath || 'ffmpeg';
  if (options.convertToMp3) {
    const ff = await findFfmpeg({ ffmpegPath: options.ffmpegPath || settings.ffmpegPath });
    if (!ff.ok) throw new Error('FFMPEG_MISSING');
    ffmpegPath = ff.path;
  }

  fs.mkdirSync(dir, { recursive: true });
  crawlState = { cancelled: false, paused: false };

  const ids = songs.map((s) => s.id);
  const details = await client.songDetail(ids);
  const total = songs.length;
  const usedNames = new Set();
  const rows = [];
  let done = 0;
  let failed = 0;
  let cookieFailStreak = 0;
  let cookieAborted = false;

  const send = (data) => win && !win.isDestroyed() && win.webContents.send('crawl:progress', data);

  // 冷却 30s 的登录态探测：用于把「无音源」进一步区分为 Cookie 失效
  let loginCheckedAt = 0;
  let loginOk = true;
  const verifyLogin = async () => {
    if (Date.now() - loginCheckedAt < 30000) return loginOk;
    try {
      loginOk = (await client.checkLogin()).loggedIn;
    } catch {
      loginOk = false;
    }
    loginCheckedAt = Date.now();
    return loginOk;
  };

  const naming = options.naming || settings.naming;
  const level = options.level || settings.level;
  const retries = Number(options.retries ?? settings.retries) || 0;
  const concurrency = Number(options.concurrency ?? settings.concurrency) || 1;
  // 命名里启用了「流派」段时，即使不记录流派（不写 CSV）也要抓取流派
  const needGenre = Boolean(options.recordGenre)
    || (naming.segments || []).some((s) => s.key === 'genre' && s.enabled);

  await runPool(songs, concurrency, async (item, i) => {
    const song = details.get(item.id);
    const position = i + 1;
    const rowIndex = item.rowIndex ?? i;
    const base = { index: position, rowIndex, total, songId: item.id, name: song ? song.name : item.name };
    if (!song) {
      done += 1;
      failed += 1;
      send({ ...base, status: 'failed', message: '歌曲不存在或已下架' });
      send({ type: 'tick', done, total, failed });
      return;
    }
    send({ ...base, status: 'downloading', message: '获取播放地址' });

    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const audio = await client.playUrl(item.id, level);
        await sleep(150);
        if (!audio) throw new Error('无音源（无版权 / 下架 / 需付费）');

        let genre = { language: '', tags: [] };
        if (needGenre && song.album.id) {
          try {
            const wiki = await client.albumWiki(song.album.id);
            const hit = wiki.get(item.id);
            if (hit) genre = hit;
          } catch (e) {
            if (e.message === 'COOKIE_INVALID') genre = { language: '', tags: [] };
          }
        }
        const tagsText = genre.tags.join(' / ');
        const genreEn = tagsToEn(splitTags(tagsText));

        send({ ...base, status: 'downloading', message: '下载音频' });
        const { buffer, ext } = await client.downloadAudio(audio.url);
        const baseName = buildBaseName(song, naming, genreEn);

        let fileName;
        if (options.convertToMp3) {
          send({ ...base, status: 'converting', message: `转换为 mp3 ${options.bitrate}kbps` });
          const tmp = path.join(dir, `.tmp_${item.id}_${Date.now()}${ext}`);
          fs.writeFileSync(tmp, buffer);
          const target = uniquePath(dir, baseName, '.mp3', usedNames);
          try {
            await convert(tmp, target, options.bitrate || 128, ffmpegPath);
          } finally {
            fs.rmSync(tmp, { force: true });
          }
          fileName = path.basename(target);
        } else {
          const target = uniquePath(dir, baseName, ext, usedNames);
          fs.writeFileSync(target, buffer);
          fileName = path.basename(target);
        }

        rows.push({
          序号: position,
          歌曲名称: song.name,
          'song id': item.id,
          总时长: msToMmss(song.duration),
          歌手: song.artists.map((a) => a.name).join(' / '),
          'artist id': song.artists.map((a) => a.id).join(' / '),
          专辑: song.album.name,
          'album id': song.album.id,
          语种: options.recordGenre ? genre.language : '',
          歌曲类型: options.recordGenre ? tagsText : '',
          歌曲类型_en: options.recordGenre ? genreEn : '',
          genre: options.recordGenre ? genreEn : '',
          音频文件: fileName,
        });
        send({ ...base, status: 'done', message: fileName });
        lastError = null;
        break;
      } catch (e) {
        lastError = e;
        if (e.message === 'COOKIE_INVALID') break;
        if (attempt < retries) {
          send({ ...base, status: 'retry', message: `失败，重试 ${attempt + 1}/${retries}：${e.message}` });
          await sleep(800);
        }
      }
    }
    done += 1;
    if (lastError) {
      failed += 1;
      // 「无音源」再确认一次登录态，Cookie 失效时按 Cookie 问题处理
      let error = lastError;
      if (error.message !== 'COOKIE_INVALID' && /无音源/.test(error.message) && !(await verifyLogin())) {
        error = new Error('COOKIE_INVALID');
      }
      if (error.message === 'COOKIE_INVALID') {
        cookieFailStreak += 1;
        send({ ...base, status: 'failed', message: 'Cookie 失效，无播放地址' });
        if (cookieFailStreak >= 2 && !cookieAborted) {
          cookieAborted = true;
          crawlState.cancelled = true;
          send({ type: 'cookieInvalid', message: '连续两首 Cookie 失效，已暂停爬取' });
        }
      } else {
        cookieFailStreak = 0;
        send({ ...base, status: 'failed', message: lastError.message });
      }
    } else {
      cookieFailStreak = 0;
    }
    send({ type: 'tick', done, total, failed });
  });

  rows.sort((a, b) => a.序号 - b.序号);
  const csvPath = options.recordGenre && rows.length ? writeCsv(dir, rows) : '';
  return {
    total, done, failed, saved: rows.length, canceled: crawlState.cancelled,
    cookieInvalid: cookieAborted, csvPath, dir,
  };
}

function registerIpc() {
  ipcMain.handle('app:init', async () => {
    const ff = await findFfmpeg(settings);
    const cookieCheck = await checkCookie(settings.cookie);
    return {
      settings,
      ffmpeg: ff,
      appVersion: app.getVersion(),
      cookieFile: readProjectCookie() ? 'data/cookies.json' : '',
      cookieCheck,
    };
  });

  ipcMain.handle('settings:save', (e, next) => saveSettings(next));

  ipcMain.handle('clipboard:read', () => clipboard.readText());

  ipcMain.handle('ncm:parse', async (e, text) => {
    const parsed = parseInput(text);
    const client = new NcmClient(settings.cookie);
    return parsed.type === 'playlist'
      ? await client.fetchPlaylist(parsed.id)
      : await client.fetchSong(parsed.id);
  });

  ipcMain.handle('ncm:search', async (e, keyword) => {
    const text = String(keyword || '').trim();
    if (!text) throw new Error('请输入歌曲名进行搜索');
    const client = new NcmClient(settings.cookie);
    return await client.searchSongs(text);
  });

  ipcMain.handle('cookie:check', (e, cookie) => checkCookie(cookie));

  ipcMain.handle('cookie:auto', () => {
    const cookie = readProjectCookie();
    return cookie ? { ok: true, cookie } : { ok: false, message: '未找到项目 data/cookies.json' };
  });

  ipcMain.handle('cookie:import', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择 cookies.json 或文本文件',
      properties: ['openFile'],
      filters: [{ name: 'Cookie 文件', extensions: ['json', 'txt'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const cookie = normalizeCookieFile(res.filePaths[0]);
    return { ok: Boolean(cookie), cookie };
  });

  ipcMain.handle('dialog:dir', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择音频保存目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? { canceled: true } : { dir: res.filePaths[0] };
  });

  ipcMain.handle('crawl:start', async (e, payload) => handleCrawl(payload));

  ipcMain.handle('crawl:cancel', () => {
    crawlState.cancelled = true;
    return { ok: true };
  });

  ipcMain.handle('crawl:pause', (e, paused) => {
    crawlState.paused = Boolean(paused);
    return { paused: crawlState.paused };
  });

  ipcMain.handle('ffmpeg:status', async () => findFfmpeg(settings));

  ipcMain.handle('ffmpeg:download', async () => {
    try {
      const out = await downloadFfmpeg((p) => win && !win.isDestroyed() && win.webContents.send('ffmpeg:progress', p));
      const status = await findFfmpeg(settings);
      return { ok: true, path: out.path, status };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  });

  ipcMain.handle('ffmpeg:pick', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择 ffmpeg.exe',
      properties: ['openFile'],
      filters: [{ name: 'ffmpeg', extensions: ['exe'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    saveSettings({ ffmpegPath: res.filePaths[0] });
    return { ok: true, status: await findFfmpeg(settings) };
  });

  ipcMain.handle('ffmpeg:convert-dialog', async (e, { replace } = {}) => {
    const ff = await findFfmpeg(settings);
    if (!ff.ok) return { ok: false, code: 'FFMPEG_MISSING' };
    const res = await dialog.showOpenDialog(win, {
      title: '选择要转换的 m4a 文件',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'm4a 音频', extensions: ['m4a', 'M4A'] }],
    });
    if (res.canceled) return { canceled: true };
    const results = [];
    for (const file of res.filePaths) {
      const out = file.replace(/\.m4a$/i, '.mp3');
      try {
        await convert(file, out, settings.bitrate || 128, ff.path);
        if (replace) fs.rmSync(file, { force: true });
        results.push({ file, ok: true, out });
      } catch (err) {
        results.push({ file, ok: false, message: err.message });
      }
    }
    return { ok: true, results };
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  loadSettings();
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
