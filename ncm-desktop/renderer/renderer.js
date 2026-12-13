'use strict';

const $ = (id) => document.getElementById(id);

const SEGMENT_META = [
  { key: 'artist', label: '歌手' },
  { key: 'title', label: '歌曲名' },
  { key: 'album', label: '专辑' },
  { key: 'genre', label: '流派' },
  { key: 'duration', label: '时长' },
];

const DEMO_SONG = {
  name: '晴天',
  artists: [{ name: '周杰伦' }],
  album: { name: '叶惠美' },
  duration: 269000,
};

const state = {
  settings: null,
  parsed: null,
  selected: new Set(),
  crawling: false,
  ffmpeg: { ok: false },
  naming: { connector: ' - ', segments: [] },
  saveDir: '',
  cookieOk: null,
  paused: false,
  statusBeforePause: '',
  stopping: false,
  saveTimer: null,
};

const esc = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const mmss = (ms) => {
  const t = Math.round((ms || 0) / 1000);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

function toast(message, ms = 2600) {
  const el = $('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.add('hidden'), ms);
}

function cleanError(err) {
  return String((err && err.message) || err)
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '');
}

/* ---------------- 设置 ---------------- */

function collect() {
  return {
    cookie: $('cookieInput').value.trim(),
    convertToMp3: $('convertSwitch').checked,
    bitrate: Number($('bitrateSelect').value),
    recordGenre: $('genreSwitch').checked,
    level: $('levelSelect').value,
    concurrency: Math.min(4, Math.max(1, Number($('concurrencyInput').value) || 1)),
    retries: Math.min(3, Math.max(0, Number($('retriesInput').value) || 0)),
    saveDir: state.saveDir,
    naming: { connector: $('connectorInput').value || ' - ', segments: state.naming.segments },
  };
}

function persist() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => window.api.saveSettings(collect()), 250);
}

function renderSegments() {
  const ul = $('segList');
  ul.innerHTML = '';
  state.naming.segments.forEach((seg, index) => {
    const meta = SEGMENT_META.find((m) => m.key === seg.key) || { label: seg.key };
    const li = document.createElement('li');
    li.draggable = true;
    li.dataset.index = index;
    li.className = seg.enabled ? '' : 'disabled';
    li.innerHTML = `<span class="grip">⋮⋮</span>
      <input type="checkbox" ${seg.enabled ? 'checked' : ''} />
      <span class="seg-label">${esc(meta.label)}</span>`;
    li.querySelector('input').addEventListener('change', (e) => {
      seg.enabled = e.target.checked;
      li.classList.toggle('disabled', !seg.enabled);
      updatePreview();
      persist();
    });
    ul.appendChild(li);
  });
}

let dragFrom = -1;
function bindSegmentDrag() {
  const ul = $('segList');
  ul.addEventListener('dragstart', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    dragFrom = Number(li.dataset.index);
    li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  ul.addEventListener('dragend', () => {
    ul.querySelectorAll('li').forEach((el) => el.classList.remove('dragging', 'drag-over'));
  });
  ul.addEventListener('dragover', (e) => {
    e.preventDefault();
    const li = e.target.closest('li');
    ul.querySelectorAll('li').forEach((el) => el.classList.remove('drag-over'));
    if (li) li.classList.add('drag-over');
  });
  ul.addEventListener('drop', (e) => {
    e.preventDefault();
    const li = e.target.closest('li');
    if (!li || dragFrom < 0) return;
    const to = Number(li.dataset.index);
    const [moved] = state.naming.segments.splice(dragFrom, 1);
    state.naming.segments.splice(to, 0, moved);
    dragFrom = -1;
    renderSegments();
    updatePreview();
    persist();
  });
}

function segValue(seg, song, genre) {
  switch (seg.key) {
    case 'artist': return (song.artists || []).map((a) => a.name).join(' & ');
    case 'title': return song.name || '';
    case 'album': return (song.album || {}).name || '';
    case 'genre': return genre || '';
    case 'duration': return mmss(song.duration);
    default: return '';
  }
}

function updatePreview() {
  const connector = $('connectorInput').value || ' - ';
  const parts = state.naming.segments
    .filter((s) => s.enabled)
    .map((s) => segValue(s, DEMO_SONG, 'pop'))
    .filter(Boolean);
  $('namePreview').textContent = parts.length ? parts.join(connector) : DEMO_SONG.name;
  updateNamingSummary();
}

/** 折叠状态下展示当前命名方式，如「歌手 - 歌曲名」。 */
function updateNamingSummary() {
  const connector = $('connectorInput').value || ' - ';
  const labels = state.naming.segments
    .filter((s) => s.enabled)
    .map((s) => (SEGMENT_META.find((m) => m.key === s.key) || { label: s.key }).label);
  $('namingSummary').textContent = labels.length ? labels.join(connector) : '歌曲名';
}

function bindCollapsible() {
  document.querySelectorAll('.collapsible .card-head').forEach((head) => {
    head.addEventListener('click', () => head.closest('.collapsible').classList.toggle('open'));
  });
}

function renderFfmpeg(ff) {
  state.ffmpeg = ff || { ok: false, path: '' };
  const el = $('ffmpegState');
  const sourceLabel = { custom: '自定义路径', downloaded: '应用内下载', system: '系统 PATH' }[ff && ff.source] || '';
  if (ff && ff.ok) {
    el.className = 'ffmpeg-state ok';
    el.textContent = `ffmpeg 可用（${sourceLabel}）`;
  } else {
    el.className = 'ffmpeg-state err';
    el.textContent = '未检测到 ffmpeg，M4A → MP3 转换不可用';
  }
}

function renderDirHint() {
  const el = $('dirHint');
  el.textContent = state.saveDir ? `保存到：${state.saveDir}` : '未设置保存路径，开始爬取时选择';
  el.title = state.saveDir || '';
}

/* ---------------- 结果表 ---------------- */

function syncSelection() {
  const rows = $('songBody').querySelectorAll('tr[data-index]');
  rows.forEach((tr) => {
    tr.classList.toggle('selected', state.selected.has(Number(tr.dataset.index)));
  });
  const total = state.parsed ? state.parsed.songs.length : 0;
  $('selCount').textContent = total ? `已选 ${state.selected.size} / ${total}` : '';
  const all = $('selectAll');
  all.checked = total > 0 && state.selected.size === total;
  all.indeterminate = state.selected.size > 0 && state.selected.size < total;
}

function toggleRow(index) {
  if (state.crawling) return;
  if (state.selected.has(index)) state.selected.delete(index);
  else state.selected.add(index);
  syncSelection();
}

function renderTable(selectAll = true) {
  const body = $('songBody');
  body.innerHTML = '';
  const data = state.parsed;
  if (!data) return;
  const frag = document.createDocumentFragment();
  data.songs.forEach((song, i) => {
    const tr = document.createElement('tr');
    tr.dataset.index = i;
    const artists = song.artists.map((a) => a.name).join(' / ');
    tr.innerHTML = `<td>${i + 1}</td>
      <td title="${esc(song.name)}">${esc(song.name)}</td>
      <td title="${esc(artists)}">${esc(artists)}</td>
      <td title="${esc(song.album.name)}">${esc(song.album.name)}</td>
      <td>${mmss(song.duration)}</td>
      <td class="status">—</td>`;
    tr.addEventListener('click', () => toggleRow(i));
    frag.appendChild(tr);
  });
  body.appendChild(frag);
  state.selected = selectAll ? new Set(data.songs.map((_, i) => i)) : new Set();
  syncSelection();
}

function setRowStatus(index, status, message) {
  const tr = $('songBody').querySelector(`tr[data-index="${index}"]`);
  if (!tr) return;
  const td = tr.querySelector('td.status');
  const labels = {
    downloading: '下载中', converting: '转换中', retry: '重试中', done: '已保存', failed: '失败', waiting: '等待中',
  };
  td.className = `status ${status}`;
  td.textContent = labels[status] || status;
  td.title = message || '';
}

/* ---------------- 解析 / 搜索 ---------------- */

const LINK_PATTERN = /music\.163\.com|(?:playlist|song)\?id=\d+|playlist\/\d+|song\/\d+|^\d+$/i;

function fillEmptyRow(text) {
  $('songBody').innerHTML = `<tr class="empty"><td colspan="6">${esc(text)}</td></tr>`;
}

async function parseInput() {
  const text = $('urlInput').value.trim();
  if (!text) return toast('请先输入歌曲或歌单链接，或直接输入歌曲名');
  return LINK_PATTERN.test(text) ? parseLink(text) : searchByKeyword(text);
}

async function parseLink(text) {
  $('parseBtn').disabled = true;
  $('inputHint').textContent = '正在解析，请稍候 ...';
  try {
    const data = await window.api.parseInput(text);
    state.parsed = data;
    renderTable();
    const kind = data.type === 'playlist' ? `歌单「${data.name}」` : '单曲';
    $('resultTitle').textContent = `${kind} · ${data.songs.length} 首`;
    $('inputHint').textContent = data.type === 'playlist'
      ? `共 ${data.total} 首，成功加载 ${data.songs.length} 首${data.missing ? `，${data.missing} 首无版权未加载` : ''}；默认全选，可点击行取消选择`
      : '单曲信息已载入，可直接开始爬取';
  } catch (err) {
    state.parsed = null;
    fillEmptyRow('粘贴链接后点击「解析 / 搜索」查看歌曲列表');
    $('resultTitle').textContent = '解析失败';
    $('selCount').textContent = '';
    $('inputHint').textContent = cleanError(err);
  } finally {
    $('parseBtn').disabled = false;
  }
}

async function searchByKeyword(keyword) {
  $('parseBtn').disabled = true;
  $('inputHint').textContent = `正在搜索「${keyword}」...`;
  try {
    const data = await window.api.searchSongs(keyword);
    if (!data.songs.length) {
      state.parsed = null;
      fillEmptyRow('没有找到相关歌曲，换个关键词试试');
      $('resultTitle').textContent = `搜索「${keyword}」· 0 条`;
      $('selCount').textContent = '';
      $('inputHint').textContent = '没有找到相关歌曲';
      return;
    }
    state.parsed = data;
    renderTable(false);
    $('resultTitle').textContent = `搜索「${keyword}」· 共 ${data.total} 条`;
    $('inputHint').textContent =
      `本页 ${data.songs.length} 条，点击行选中要下载的具体版本（可多选，再次点击取消）`;
  } catch (err) {
    state.parsed = null;
    fillEmptyRow('搜索失败，请稍后重试');
    $('resultTitle').textContent = '搜索失败';
    $('selCount').textContent = '';
    $('inputHint').textContent = cleanError(err);
  } finally {
    $('parseBtn').disabled = false;
  }
}

/* ---------------- 爬取 ---------------- */

function setCrawling(flag) {
  state.crawling = flag;
  state.paused = false;
  state.stopping = false;
  $('parseBtn').disabled = flag;
  $('startBtn').classList.remove('holding');
  $('startBtn').textContent = flag ? '暂停' : '开始爬取';
  syncStartEnabled();
  if (flag) $('startBtn').title = '点击暂停 / 继续，长按终止爬取';
}

/** Cookie 检测通过（true）才允许开始爬取；null 表示未检测。 */
function syncStartEnabled() {
  $('startBtn').disabled = state.crawling ? false : state.cookieOk !== true;
  if (!state.crawling) {
    $('startBtn').title = state.cookieOk === true ? '' : 'Cookie 未通过检测，请先点「检测登录」';
  }
}

/** 爬取中点击按钮：在暂停 / 继续之间切换。 */
async function togglePause() {
  const res = await window.api.pauseCrawl(!state.paused);
  state.paused = Boolean(res.paused);
  $('startBtn').textContent = state.paused ? '继续' : '暂停';
  if (state.paused) {
    state.statusBeforePause = $('statusText').textContent;
    $('statusText').textContent = '已暂停：点击「继续」恢复，长按「继续」终止爬取';
  } else {
    $('statusText').textContent = state.statusBeforePause || '继续爬取 ...';
  }
}

/** 同步设置区与折叠摘要里的 Cookie 状态文案。 */
function setCookieState(message, ok) {
  const color = ok === true ? 'var(--ok)' : ok === false ? 'var(--warn)' : '';
  $('cookieState').textContent = message;
  $('cookieState').style.color = color;
  $('cookieSummary').textContent = message || '未检测';
  $('cookieSummary').style.color = color;
}

function setCookieOk(ok, message) {
  state.cookieOk = ok;
  if (message) setCookieState(message, ok);
  syncStartEnabled();
}

/** Cookie 内容被改动后需重新检测才能恢复开始爬取。 */
function markCookieDirty(message = 'Cookie 已修改，请重新检测登录') {
  state.cookieOk = null;
  setCookieState(message, null);
  syncStartEnabled();
}

/** 折叠状态下展示关键爬取参数。 */
function renderCrawlSummary() {
  const option = $('levelSelect').selectedOptions[0];
  const level = option ? option.textContent : '极高（m4a）';
  $('crawlSummary').textContent =
    `${level} · 并发 ${$('concurrencyInput').value || 1} · 重试 ${$('retriesInput').value || 0}`;
}

async function startCrawl() {
  if (state.crawling) return;
  if (!state.parsed) return toast('请先解析链接或搜索歌曲');
  const indexes = [...state.selected].sort((a, b) => a - b);
  if (!indexes.length) return toast('请至少选择一首歌曲');
  if (!$('cookieInput').value.trim()) return toast('请先在设置区填写或自动读取 Cookie');
  if (state.cookieOk !== true) return toast('Cookie 未通过检测，请先点「检测登录」');
  if ($('convertSwitch').checked && !state.ffmpeg.ok) {
    return toast('未检测到 ffmpeg，请先下载 / 选择 ffmpeg，或关闭「转换为 MP3」');
  }
  let dir = state.saveDir;
  if (!dir) {
    const picked = await window.api.chooseDir();
    if (picked.canceled) return;
    dir = picked.dir;
    state.saveDir = dir;
    renderDirHint();
    window.api.saveSettings({ saveDir: dir });
  }

  const songs = indexes.map((i) => ({ ...state.parsed.songs[i], rowIndex: i }));
  indexes.forEach((i) => setRowStatus(i, 'waiting', ''));
  setCrawling(true);
  $('progressBar').style.width = '0%';
  $('statusText').textContent = `开始爬取 ${songs.length} 首 ...`;

  try {
    const res = await window.api.startCrawl({ dir, songs, options: collect() });
    if (res.cookieInvalid) {
      setCookieOk(false, 'Cookie 失效，已暂停爬取');
      $('statusText').textContent =
        `已暂停：Cookie 失效（成功 ${res.saved}，失败 ${res.failed}）；更新 Cookie 并点「检测登录」后可继续`;
      $('progressBar').style.width = '100%';
      toast('连续两首 Cookie 失效，已暂停爬取', 5000);
      return;
    }
    const prefix = res.canceled ? '已取消：' : '完成：';
    $('statusText').textContent =
      `${prefix}成功 ${res.saved} 首，失败 ${res.failed} 首${res.csvPath ? ` · CSV：${res.csvPath}` : ''}`;
    $('progressBar').style.width = '100%';
    toast(`${prefix}成功 ${res.saved}，失败 ${res.failed}`);
  } catch (err) {
    const message = cleanError(err);
    $('statusText').textContent = `爬取失败：${message}`;
    toast(message, 4000);
  } finally {
    setCrawling(false);
  }
}

function onProgress(data) {
  if (!data) return;
  if (data.type === 'tick') {
    $('progressBar').style.width = `${Math.round((data.done / Math.max(1, data.total)) * 100)}%`;
    return;
  }
  if (data.type === 'cookieInvalid') {
    setCookieOk(false, data.message);
    $('statusText').textContent = data.message;
    toast(data.message, 5000);
    return;
  }
  setRowStatus(data.rowIndex, data.status, data.message);
  if (state.paused || state.stopping) return;
  const labels = { downloading: '下载中', converting: '转换中', retry: '重试中', done: '已保存', failed: '失败' };
  const tail = data.status === 'done' ? data.message : `${labels[data.status] || ''} ${data.message || ''}`;
  $('statusText').textContent = `[${data.index}/${data.total}] ${data.name} · ${tail}`.trim();
}

function onFfmpegProgress(p) {
  if (!p) return;
  if (p.phase === 'download') {
    const percent = p.total ? Math.round((p.received / p.total) * 100) : 0;
    $('statusText').textContent = `${p.message} ${p.total ? `${percent}% (${(p.received / 1048576).toFixed(1)} MB)` : ''}`;
    $('progressBar').style.width = `${percent}%`;
  } else {
    $('statusText').textContent = p.message;
    $('progressBar').style.width = '100%';
  }
}

/* ---------------- 绑定 ---------------- */

function bind() {
  $('parseBtn').addEventListener('click', parseInput);
  $('urlInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') parseInput();
  });
  $('pasteBtn').addEventListener('click', async () => {
    const text = await window.api.readClipboard();
    if (!text) return toast('剪贴板为空');
    $('urlInput').value = text.trim();
    parseInput();
  });

  $('selectAll').addEventListener('change', (e) => {
    if (!state.parsed || state.crawling) return;
    state.selected = e.target.checked ? new Set(state.parsed.songs.map((_, i) => i)) : new Set();
    syncSelection();
  });

  // 爬取中：点击暂停 / 继续，长按终止
  let longPressTimer = null;
  let longPressFired = false;
  $('startBtn').addEventListener('click', () => {
    if (longPressFired) {
      longPressFired = false;
      return;
    }
    if (state.crawling) togglePause();
    else startCrawl();
  });
  $('startBtn').addEventListener('mousedown', () => {
    if (!state.crawling) return;
    clearTimeout(longPressTimer);
    $('startBtn').classList.add('holding');
    longPressTimer = setTimeout(async () => {
      longPressFired = true;
      state.stopping = true;
      await window.api.cancelCrawl();
      $('statusText').textContent = '正在终止爬取（当前歌曲会继续完成）...';
    }, 600);
  });
  ['mouseup', 'mouseleave'].forEach((ev) => {
    $('startBtn').addEventListener(ev, () => {
      clearTimeout(longPressTimer);
      $('startBtn').classList.remove('holding');
    });
  });

  ['convertSwitch', 'bitrateSelect', 'genreSwitch', 'levelSelect', 'concurrencyInput', 'retriesInput']
    .forEach((id) => $(id).addEventListener('change', () => {
      if (id === 'convertSwitch') $('bitrateField').style.opacity = $('convertSwitch').checked ? '1' : '.45';
      if (['levelSelect', 'concurrencyInput', 'retriesInput'].includes(id)) renderCrawlSummary();
      persist();
    }));

  $('connectorInput').addEventListener('input', () => {
    updatePreview();
    persist();
  });

  $('cookieInput').addEventListener('change', () => {
    markCookieDirty();
    persist();
  });

  $('cookieAutoBtn').addEventListener('click', async () => {
    const res = await window.api.autoCookie();
    if (res.ok) {
      $('cookieInput').value = res.cookie;
      markCookieDirty('已读取本地 Cookie，请检测登录');
      persist();
    } else {
      setCookieState(res.message, false);
    }
  });

  $('cookieImportBtn').addEventListener('click', async () => {
    const res = await window.api.importCookie();
    if (res.canceled) return;
    if (res.ok) {
      $('cookieInput').value = res.cookie;
      markCookieDirty('已导入 Cookie，请检测登录');
      persist();
    } else {
      setCookieState('文件内容为空或格式无法识别', false);
    }
  });

  $('cookieCheckBtn').addEventListener('click', async () => {
    setCookieState('检测中 ...', null);
    const res = await window.api.checkCookie($('cookieInput').value.trim());
    setCookieOk(res.ok, res.message);
  });

  $('ffmpegDownloadBtn').addEventListener('click', async () => {
    const btn = $('ffmpegDownloadBtn');
    btn.disabled = true;
    btn.textContent = '下载中 ...';
    const res = await window.api.ffmpegDownload();
    btn.disabled = false;
    btn.textContent = '下载 ffmpeg';
    if (res.ok) {
      renderFfmpeg(res.status);
      toast('ffmpeg 已就绪，可以转换为 MP3');
    } else {
      toast(res.message, 4000);
    }
    $('progressBar').style.width = '0%';
  });

  $('ffmpegPickBtn').addEventListener('click', async () => {
    const res = await window.api.ffmpegPick();
    if (res.canceled) return;
    renderFfmpeg(res.status);
    toast(res.status.ok ? '已设置 ffmpeg 路径' : '该文件不可用');
  });

  $('ffmpegRecheckBtn').addEventListener('click', async () => {
    renderFfmpeg(await window.api.ffmpegStatus());
  });

  $('convertToolBtn').addEventListener('click', async () => {
    $('convertLog').textContent = '转换中 ...';
    const res = await window.api.convertDialog({ replace: $('replaceCheckbox').checked });
    if (res.canceled) {
      $('convertLog').textContent = '';
      return;
    }
    if (!res.ok) {
      $('convertLog').textContent = 'ffmpeg 不可用，请先下载或选择 ffmpeg 路径';
      return;
    }
    const ok = res.results.filter((r) => r.ok).length;
    const failed = res.results.filter((r) => !r.ok);
    $('convertLog').textContent = `转换完成：成功 ${ok} 个${failed.length ? `，失败 ${failed.length} 个（${failed[0].message}）` : ''}`;
  });

  $('dirBtn').addEventListener('click', async () => {
    if (state.crawling) return;
    const res = await window.api.chooseDir();
    if (res.canceled) return;
    state.saveDir = res.dir;
    renderDirHint();
    window.api.saveSettings({ saveDir: res.dir });
    toast('保存路径已更新');
  });

  bindSegmentDrag();
  bindCollapsible();
}

async function boot() {
  try {
    const init = await window.api.init();
    state.settings = init.settings;
    state.naming = {
      connector: init.settings.naming.connector || ' - ',
      segments: init.settings.naming.segments.map((s) => ({ ...s })),
    };
    $('cookieInput').value = init.settings.cookie || '';
    $('convertSwitch').checked = Boolean(init.settings.convertToMp3);
    $('bitrateSelect').value = String(init.settings.bitrate || 128);
    $('genreSwitch').checked = Boolean(init.settings.recordGenre);
    $('levelSelect').value = init.settings.level || 'exhigh';
    $('concurrencyInput').value = init.settings.concurrency || 2;
    $('retriesInput').value = init.settings.retries ?? 1;
    $('connectorInput').value = state.naming.connector;
    state.saveDir = init.settings.saveDir || '';
    renderDirHint();
    $('bitrateField').style.opacity = $('convertSwitch').checked ? '1' : '.45';
    renderSegments();
    renderCrawlSummary();
    updatePreview();
    renderFfmpeg(init.ffmpeg);
    const ck = init.cookieCheck || { ok: false, message: '未检测 Cookie' };
    const suffix = ck.ok && init.cookieFile ? `（本地 ${init.cookieFile}）` : '';
    setCookieOk(Boolean(ck.ok), `${ck.message}${suffix}`);
    if (!ck.ok && init.settings.cookie) {
      $('statusText').textContent = 'Cookie 失效，「开始爬取」已锁定；更新后点「检测登录」';
    }
    window.api.onCrawlProgress(onProgress);
    window.api.onFfmpegProgress(onFfmpegProgress);
  } catch (err) {
    toast(`初始化失败：${cleanError(err)}`, 5000);
  }
  bind();
}

boot();
