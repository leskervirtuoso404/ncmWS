'use strict';

/**
 * 网易云音乐接口封装（主进程使用，不依赖 Python）。
 * - 歌单 / 歌曲信息：/api/v6/playlist/detail、/api/song/detail
 * - 关键词搜索单曲：/api/cloudsearch/pc（type=1）
 * - 播放直链：/api/song/enhance/player/url/v1（网页点击播放时实际请求的接口）
 * - 流派信息：/api/rep/ugc/album/get（音乐百科 UGC 接口，需登录 Cookie）
 */

const BASE = 'https://music.163.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/120.0.0.0 Safari/537.36';

const PLAYLIST_DETAIL_API = `${BASE}/api/v6/playlist/detail`;
const SONG_DETAIL_API = `${BASE}/api/song/detail`;
const SEARCH_API = `${BASE}/api/cloudsearch/pc`;
const PLAY_URL_API = `${BASE}/api/song/enhance/player/url/v1`;
const PLAY_URL_API_LEGACY = `${BASE}/api/song/enhance/player/url`;
const ALBUM_WIKI_API = `${BASE}/api/rep/ugc/album/get`;
const ACCOUNT_API = `${BASE}/api/nuser/account/get`;

const BATCH_SIZE = 200;
const LEVEL_BR = { standard: 128000, higher: 192000, exhigh: 320000, lossless: 999000 };

const ZH2EN = {
  流行: 'pop', 电子: 'electronic', 摇滚: 'rock', 嘻哈说唱: 'hiphop',
  原声带: 'soundtrack', 'R&B': 'rnb', '另类/独立': 'alternative', 二次元: 'acg',
  轻音乐: 'easy_listening', 民谣: 'folk', 古典: 'classical', 朋克: 'punk',
  放克: 'funk', 国风: 'guofeng', 金属: 'metal', 其他: 'other',
  乡村: 'country', 爵士: 'jazz', 新世纪: 'new_age', 唱作人: 'singer_songwriter',
  纯演奏音乐: 'instrumental', 节日音乐: 'holiday', 宗教: 'religious',
  世界音乐: 'world', 儿童: 'children', 实验: 'experimental', 舞台: 'stage',
  慢摇DJ: 'slow_dj', 蓝调: 'blues', 雷鬼: 'reggae',
  中国传统特色: 'chinese_traditional', 世界乐器体裁: 'world_instrument',
  拉丁音乐: 'latin',
};

function normalizeCookie(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.startsWith('{')) {
    try {
      const j = JSON.parse(text);
      if (typeof j.cookie === 'string') return j.cookie.trim();
      if (Array.isArray(j.cookies)) return j.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      const kv = Object.entries(j).filter(([, v]) => typeof v === 'string');
      if (kv.length) return kv.map(([k, v]) => `${k}=${v}`).join('; ');
    } catch {
      return '';
    }
    return '';
  }
  return text.replace(/^cookie\s*:\s*/i, '');
}

function splitTags(text) {
  return String(text || '').split(' / ').map((t) => t.trim()).filter(Boolean);
}

function tagsToEn(tags) {
  return (tags || []).map((t) => ZH2EN[t] || t).join(' / ');
}

function msToMmss(ms) {
  const total = Math.round((ms || 0) / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function parseInput(text) {
  const t = String(text || '').trim();
  if (!t) throw new Error('请输入歌曲或歌单链接');
  const playlist = t.match(/playlist\?id=(\d+)/) || t.match(/playlist\/(\d+)/);
  if (playlist) return { type: 'playlist', id: playlist[1] };
  const song = t.match(/song\?id=(\d+)/) || t.match(/song\/(\d+)/);
  if (song) return { type: 'song', id: Number(song[1]) };
  if (/^\d+$/.test(t)) return { type: 'song', id: Number(t) };
  throw new Error('无法识别的链接，请粘贴网易云歌曲或歌单链接');
}

function normSong(song) {
  const artists = song.ar || song.artists || [];
  const album = song.al || song.album || {};
  return {
    id: song.id,
    name: song.name || '',
    duration: song.dt || song.duration || 0,
    artists: artists.filter((a) => a && a.name).map((a) => ({ id: a.id, name: a.name })),
    album: { id: album.id || 0, name: album.name || '' },
  };
}

class NcmClient {
  constructor(cookie = '') {
    this.albumCache = new Map();
    this.setCookie(cookie);
  }

  setCookie(cookie) {
    this.cookie = normalizeCookie(cookie);
    const m = this.cookie.match(/(?:^|;\s*)__csrf=([^;]+)/);
    this.csrf = m ? m[1] : '';
  }

  headers(extra = {}) {
    return {
      'User-Agent': UA,
      Referer: `${BASE}/`,
      ...(this.cookie ? { Cookie: this.cookie } : {}),
      ...extra,
    };
  }

  async getJson(url, params = {}) {
    const u = new URL(url);
    Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, String(v)));
    const res = await fetch(u, { headers: this.headers() });
    if (!res.ok) throw new Error(`接口返回 HTTP ${res.status}`);
    const data = await res.json();
    if (data.code === 301) throw new Error('COOKIE_INVALID');
    return data;
  }

  async checkLogin() {
    const data = await this.getJson(ACCOUNT_API);
    const profile = data.profile || (data.account && data.account.nickname ? { nickname: data.account.nickname } : null);
    return { loggedIn: Boolean(data.account), nickname: profile ? profile.nickname || '' : '' };
  }

  async songDetail(ids) {
    const result = new Map();
    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
      const batch = ids.slice(i, i + BATCH_SIZE);
      const body = new URLSearchParams({
        ids: JSON.stringify(batch),
        c: JSON.stringify(batch.map((id) => ({ id }))),
      });
      const res = await fetch(SONG_DETAIL_API, { method: 'POST', headers: this.headers(), body });
      if (!res.ok) throw new Error(`歌曲信息接口返回 HTTP ${res.status}`);
      const data = await res.json();
      for (const s of data.songs || []) result.set(s.id, normSong(s));
    }
    return result;
  }

  async fetchPlaylist(id) {
    const data = await this.getJson(PLAYLIST_DETAIL_API, { id, n: 1000, s: 0 });
    const pl = data.playlist;
    if (!pl) throw new Error(`歌单 ${id} 获取失败（code=${data.code}）`);
    const ids = (pl.trackIds || []).map((t) => t.id);
    if (!ids.length) throw new Error('歌单中没有歌曲');
    const details = await this.songDetail(ids);
    const songs = ids.map((sid) => details.get(sid)).filter(Boolean);
    return {
      type: 'playlist',
      id: String(pl.id),
      name: pl.name || `歌单 ${id}`,
      total: ids.length,
      missing: ids.length - songs.length,
      songs,
    };
  }

  async fetchSong(id) {
    const details = await this.songDetail([id]);
    const song = details.get(id);
    if (!song) throw new Error('歌曲不存在或已下架');
    return { type: 'song', id: String(id), name: song.name, total: 1, missing: 0, songs: [song] };
  }

  /** 按歌曲名 / 歌手 / 专辑关键词搜索单曲，返回本页结果与总数。 */
  async searchSongs(keyword, limit = 30, offset = 0) {
    const body = new URLSearchParams({
      s: keyword,
      type: '1',
      limit: String(limit),
      offset: String(offset),
      total: 'true',
      csrf_token: this.csrf,
    });
    const res = await fetch(SEARCH_API, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/x-www-form-urlencoded' }),
      body,
    });
    if (!res.ok) throw new Error(`搜索接口返回 HTTP ${res.status}`);
    const data = await res.json();
    const result = data.result || {};
    const songs = (result.songs || []).map(normSong).filter((s) => s.id);
    return {
      type: 'search',
      keyword,
      total: result.songCount || songs.length,
      songs,
    };
  }

  /** 播放直链；无音源时返回 null。 */
  async playUrl(id, level = 'exhigh') {
    const data = await this.getJson(PLAY_URL_API, {
      ids: JSON.stringify([id]), level, encodeType: 'aac',
    });
    let item = (data.data || [])[0] || {};
    if (!item.url) {
      const br = LEVEL_BR[level] || 320000;
      const legacy = await this.getJson(PLAY_URL_API_LEGACY, { ids: JSON.stringify([id]), br });
      item = (legacy.data || [])[0] || {};
    }
    return item.url ? { url: item.url, type: item.type || '', size: item.size || 0 } : null;
  }

  /** 专辑音乐百科：{ songId: { language, tags[] } }。需登录 Cookie。 */
  async albumWiki(albumId) {
    if (!albumId) return new Map();
    if (this.albumCache.has(albumId)) return this.albumCache.get(albumId);
    const result = new Map();
    try {
      const data = await this.getJson(ALBUM_WIKI_API, { albumId, csrf_token: this.csrf });
      const songs = (data.data && data.data.songRepVos) || [];
      for (const s of songs) {
        result.set(s.songId, {
          language: s.language || '',
          tags: (s.songTags || []).map((t) => t.name).filter(Boolean),
        });
      }
    } catch (e) {
      if (e.message === 'COOKIE_INVALID') throw e;
      // 单张专辑取不到流派不影响下载，留空即可
    }
    this.albumCache.set(albumId, result);
    return result;
  }

  async downloadAudio(url) {
    const res = await fetch(url, { headers: this.headers({ Accept: '*/*' }) });
    if (!res.ok) throw new Error(`音频下载失败 HTTP ${res.status}`);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 100 * 1024) throw new Error('音频文件过小，可能下载失败');
    const pathname = new URL(url).pathname.toLowerCase();
    const ext = ['.m4a', '.mp3', '.flac', '.ogg', '.wav'].find((e) => pathname.endsWith(e)) || '.m4a';
    return { buffer, ext };
  }
}

module.exports = {
  NcmClient, normalizeCookie, parseInput, splitTags, tagsToEn, msToMmss, normSong, ZH2EN,
};
