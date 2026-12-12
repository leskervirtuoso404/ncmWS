# 网易云音频助手（ncm-desktop）

基于 Electron 的网易云音乐歌曲 / 歌单爬取工具，支持批量下载音频、记录歌曲信息为 CSV、m4a 转 mp3。

## 技术路线

- **主进程直接调网易云 JSON 接口**（Node 内置 fetch），不依赖 Python；与仓库中 `src/step4_audio.py`、`genre_testset/src/build_testset.py` 使用的是同一套接口：
  - 歌单歌曲：`/api/v6/playlist/detail` + `/api/song/detail`
  - 播放直链：`/api/song/enhance/player/url/v1?level=exhigh&encodeType=aac`（网页点击播放时的实际请求），无直链时回退旧接口 `br=320000`
  - 语种 / 歌曲类型：`/api/rep/ugc/album/get`（音乐百科 UGC 接口，需登录 Cookie）
  - 登录检测：`/api/nuser/account/get`
- **渲染进程** 只做界面，所有网络与文件操作经 `preload` 暴露的 IPC 调用主进程；开启 `contextIsolation`，关闭 `nodeIntegration`。
- **音频转换** 调用本机 ffmpeg（`-codec:a libmp3lame -b:a Nk`）。未检测到时可用应用内按钮自动下载：优先 npmmirror 的 ffmpeg-static 镜像（单文件 gz，约 29 MB），失败再回退 gyan.dev / GitHub BtbN 整包，安装到 `%APPDATA%/网易云音频助手/ffmpeg/ffmpeg.exe`。
- **无系统标题栏**：`titleBarStyle: 'hidden'` + `titleBarOverlay`，保留原生最小化/最大化/关闭按钮；顶部深色条仅放 `renderer/assets/topbar.png`（无文字），主体界面沿用网易云音乐网页的浅色配色（白底 + `#c20c0c` 强调色）。
- **打包**：electron-builder + NSIS（`npm run dist`）。

## 运行

```bash
cd ncm-desktop
npm install
npm start
```

在开发目录运行时，会自动读取上层项目的 `data/cookies.json` 作为默认 Cookie。

## 功能

### 输入与解析

- 支持歌曲链接、歌单链接、纯 song id；自动区分单曲 / 歌单。
- 「一键粘贴」读取剪贴板后直接解析。
- 歌单默认全选，可点行取消/选中（多选），顶部「全选」勾选框可一键全选或取消。

### 爬取

- 点击「开始爬取」后选择保存目录；按选中歌曲逐首下载，支持 1–4 并发、失败重试、音质档位（standard/higher/exhigh/lossless）。
- 默认把下载的 m4a 转为 mp3（码率 128/192/256/320 kbps 可选）；关闭开关则保留原始格式。
- 每首下载完成后即写入文件，界面逐行显示状态（下载中 / 转换中 / 已保存 / 失败）。
- 结束时在保存目录生成 CSV：`爬取记录_YYYYMMDDHHMMSS.csv`，字段与 `genre_testset/data/testset_all.csv` 对齐：
  `序号, 歌曲名称, song id, 总时长, 歌手, artist id, 专辑, album id, 语种, 歌曲类型, 歌曲类型_en, genre, 音频文件`
  「记录流派」关闭时，语种 / 歌曲类型 / genre 留空。

### 命名设置

- 卡片默认折叠，折叠时只显示当前命名方式（如 `歌手 - 歌曲名`），点击标题展开。
- 信息段：歌手、歌曲名、专辑、流派、时长，可拖动排序、勾选启用，相邻信息段用自定义连接符连接（默认 ` - `）。
- 文件名非法字符（`\ / : * ? " < > |`）替换为 `_`，重名自动追加 ` (2)`。
- 示例预览随设置实时更新。

### 格式转换工具

- 卡片默认折叠，点击标题展开。
- 单独选择 m4a 文件批量转 mp3，可选转换后删除原 m4a。

### Cookie

- 启动时自动尝试读取项目 `data/cookies.json`；也可粘贴、导入文件、点击「检测登录」验证，Cookie 保存在应用数据目录的 `settings.json`。

## 目录

```
ncm-desktop/
├── electron/
│   ├── main.js       # 窗口、IPC、爬取流程、CSV 输出
│   ├── ncm.js        # 网易云接口封装
│   ├── ffmpeg.js     # ffmpeg 定位 / 下载 / 转换
│   └── preload.js    # contextBridge API
├── renderer/
│   ├── assets/
│   │   ├── topbar.png # 顶部深色条 logo
│   │   └── logo.png   # 应用图标（256×256，窗口运行时使用）
│   ├── index.html
│   ├── style.css
│   └── renderer.js
├── assets/
│   └── logo.png       # 窗口图标（由上层 logo.png 生成）
├── build/
│   └── icon.ico       # 安装包 / exe 图标（16~256 多尺寸）
└── package.json
```

## 打包

```bash
npm run dist
```

产物输出到 `release/`（NSIS 安装包）。应用图标取自 `build/icon.ico`（由项目根目录 `logo.png` 生成的多尺寸 ico），窗口与任务栏图标取自 `assets/logo.png`。
