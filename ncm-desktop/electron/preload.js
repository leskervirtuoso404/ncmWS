'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  init: () => ipcRenderer.invoke('app:init'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  parseInput: (text) => ipcRenderer.invoke('ncm:parse', text),
  searchSongs: (keyword) => ipcRenderer.invoke('ncm:search', keyword),
  chooseDir: () => ipcRenderer.invoke('dialog:dir'),
  startCrawl: (payload) => ipcRenderer.invoke('crawl:start', payload),
  cancelCrawl: () => ipcRenderer.invoke('crawl:cancel'),
  pauseCrawl: (paused) => ipcRenderer.invoke('crawl:pause', paused),
  checkCookie: (cookie) => ipcRenderer.invoke('cookie:check', cookie),
  autoCookie: () => ipcRenderer.invoke('cookie:auto'),
  importCookie: () => ipcRenderer.invoke('cookie:import'),
  ffmpegStatus: () => ipcRenderer.invoke('ffmpeg:status'),
  ffmpegDownload: () => ipcRenderer.invoke('ffmpeg:download'),
  ffmpegPick: () => ipcRenderer.invoke('ffmpeg:pick'),
  convertDialog: (opts) => ipcRenderer.invoke('ffmpeg:convert-dialog', opts),
  onCrawlProgress: (cb) => ipcRenderer.on('crawl:progress', (e, data) => cb(data)),
  onFfmpegProgress: (cb) => ipcRenderer.on('ffmpeg:progress', (e, data) => cb(data)),
});
