# FutoGeo

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

> 轻量级桌面照片 GPS 地理标记工具 · Electron + 原生 HTML / CSS / JavaScript + Leaflet

FutoGeo 是一款专注于**照片地理标记与浏览**（不涉及图像内容编辑）的桌面端工具。打开本地照片目录后，通过 ExifTool 读取与写入 EXIF / GPS 元数据，在直观的工作台中完成定位、标记、校正与批量保存。

---

## 主要功能

- **交互地图与多选聚合**：
  - 支持 **Esri / ArcGIS**、**OpenStreetMap** 免费底图，以及通过设置页接入 **天地图**（含路名与地标注记层）、**Mapbox**、**自定义 XYZ 瓦片**。
  - 支持根据照片坐标是否位于中国境内**自动切换国内外底图**（多选跨国照片时以主选照片为准），并在需要时自动进行 WGS-84 ↔ GCJ-02 纠偏；提供地图「锁定比例」选框。
  - 多选含 GPS 照片时以不同颜色 Marker 标记并按屏幕像素网格自动聚合，点击 Marker 会在胶片条中闪烁对应照片。
  - **Marker 拖拽编辑**：单选主 Marker（实心或虚线）、多选单点 Marker 及临时分组 Marker 均支持直接拖动至新位置，松手后自动逆纠偏为 WGS-84、转为虚线待保存状态、异步查询地面海拔并支持撤销/重做；多个相近坐标聚合的 Marker 禁止直接拖动并给出非阻塞提示。
- **地点搜索、本地地名索引与快捷坐标栏**：
  - 内置离线地名库 `data/gazetteer.json`（支持中 / 日 / 英语别名，2,909 条热门城市、行政区与地标），可在「设置 → 地图服务」中开启/关闭「优先使用本地数据库」（默认开启）：完全匹配直接秒级返回；未完全命中时调用远程搜索，并在多结果或无远程结果/断网时以分割线附上高门限（`> 0.8`）本地推荐。
  - 地图标题栏右侧集成 **OSM Nominatim** 与 **天地图** 地点搜索（1 次 / 秒限速，无实时联想但保留本地搜索历史）；单条结果自动跳转，多条点击跳转，搜索结果以绿色菱形靶心 Marker 标注。
  - 顶部状态栏居中同时显示当前照片坐标与搜索坐标（含命中地名，可点击 `×` 清除），点击坐标即可在不改变缩放比例下平移定位。
- **导入 GPX / KML 轨迹匹配照片 GPS**：
  - 在胶片条右键菜单或顶部「编辑」菜单导入 `.gpx` / `.kml` 轨迹文件，弹出三列时间轴对照预览对话框（自适应采样展示，悬停照片名可预览缩略图）。
  - 提供「照片时区（含分/秒时钟微调）」与「轨迹文件时区」独立控制并实时重算预览；基于局部瞬时速度动态调节允许间隔（高速收紧防偏移、低速放宽减少误跳过，支持精确 / 吸附 / 线性插值 / 端点吸附 / 超窗跳过）。
  - 确认应用仅将坐标与海拔写入内存临时 GPS 并记录为单次可撤销 / 重做操作，绝不修改照片原始拍摄时间。
- **安全写入与专有 RAW 保护**：
  - 常规格式（JPG / JPEG / PNG / BMP / TIF / TIFF / DNG）直写原文件，写入前在同目录 `.futogeo-backup/` 自动创建原子备份，成功即删、失败自动还原。
  - 专有 RAW（CR2 / CR3 / NEF / ARW / RAF / ORF / RW2）优先读取同名 `.xmp` 伴生文件；无伴生 GPS 时仅读取本体并在缩略图标注 `RAW` 徽章；所有修改、保存与清除**仅操作 `.xmp` 伴生文件，绝不修改 RAW 原片**。
  - **XMP 外部改写检测与备份**：写入或清除 `.xmp` 前自动创建原子备份并校验文件指纹（存在性 + 大小 + 修改时间 + SHA-1）；若被外部程序修改/新建/删除，逐张弹窗确认（支持「仅限本次操作不再询问」），先重新载入最新 `.xmp` 保留其他标签后再写入。
- **高效 GPS 编辑流**：
  - 地图右键赋坐标（自动在线查询地面海拔）、手动输入/修改经纬度与海拔。
  - 支持胶片条与编辑菜单 **复制 / 粘贴 / 取消复制 / 清除 GPS** 及完整 **撤销 / 重做**。
  - 未保存的临时 GPS 按文件夹自动保存草稿，重启或重开目录时提醒恢复。
  - 常用快捷键：`Ctrl/Cmd+O`（打开）、`Ctrl/Cmd+S`（保存）、`Ctrl/Cmd+A`（全选）、`Ctrl/Cmd+C` / `V`（复制/粘贴 GPS）、`Ctrl/Cmd+Z` / `Shift+Z`（撤销/重做）、`Delete`（清除 GPS）、`Esc`（取消选择 / 关闭浮层）。
- **胶片条排序与左下角资源管理器**：
  - **胶片条排序**：支持按生成时间、文件名、有无 GPS 及升序/降序切换并持久化偏好；渐进加载期间保持文件名序不跳动，全部载入完成后自动按当前规则重排。
  - **左下角资源管理器标签**：叠加在 EXIF 参数面板中，标签页切换完全由用户手动控制并记忆上次选择；展示本地磁盘分区、Windows 已映射网络驱动器与已连接 SMB 共享（网络访问内置 3 秒超时保护不阻塞界面），打开文件夹后自动定位展开，仅双击或右键「打开该文件夹」触发切换，右键当前文件夹可增量「重新读取文件夹」。
- **持久化预览缓存**：采用尾 256 KB + 中 64 KB 内容采样哈希，仅修改 EXIF 不重提预览与缩略图；可设置缓存目录与上限（默认 1 GB，LRU 自动淘汰）。
- **通用与网络设置**：支持 `userData` / `portable` 配置模式、HTTP/HTTPS/SOCKS 网络代理。

---

## 界面截图

> **说明**：以下截图中的照片均为内置于 `assets/mock/` 的 **SVG 风景示意图，非真实拍摄照片**；示例坐标仅用于演示软件功能。截图底图使用 **Esri / ArcGIS World Street Map**（© Esri, Maxar, Earthstar Geographics）。

### 1. 多选含 GPS 坐标的照片
![主界面多选纽约景点附近坐标示意图](docs/screenshots/01-multi-select-nyc.png)

### 2. 选中无 GPS 照片并在地图右键赋坐标
![选中无坐标照片并在东京景点右键弹出菜单](docs/screenshots/02-context-menu-tokyo.png)

### 3. OSM 地点搜索跳转
![OSM搜索巴黎景点并显示菱形Marker与顶部搜索坐标](docs/screenshots/03-search-paris.png)

### 4. 设置面板 — 通用
![设置面板通用标签页](docs/screenshots/04-settings-general.png)

### 5. 设置面板 — 地图服务
![设置面板地图服务标签页](docs/screenshots/05-settings-map.png)

---

## 环境要求与运行方式

### 1. 安装依赖
```bash
git clone <your-repo-url>
cd FutoGeo
npm install
```

### 2. 放置 ExifTool（必需）
FutoGeo 固定从项目 `bin/` 目录加载 ExifTool（仓库不包含外部二进制文件）。

请从 [exiftool.org](https://exiftool.org/) 下载后放入：
- **Windows**：将 `exiftool.exe`（或 `exiftool(-k).exe`）及 `exiftool_files/` 目录放入 `bin/`。
- **macOS / Linux**：将 `exiftool` 可执行文件放入 `bin/` 并赋予执行权限。

### 3. 启动
```bash
npm start      # 启动应用
npm run dev    # 开发模式（开放重新加载与开发者工具菜单）
```

---

## 开源说明与底图合规

- 程序仅内置 **Esri / ArcGIS** 与 **OpenStreetMap** 免费瓦片配置，不包含任何未经授权的国内商业地图直连地址。
- 使用 OpenStreetMap 瓦片及 Nominatim 搜索时请遵守其 [Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/) 与 [Nominatim Usage Policy](https://operations.osmfoundation.org/policies/nominatim/)。
- 国内用户建议在「设置 → 地图服务」中填写个人申请的 **天地图 Token**（自动叠加矢量/影像注记层），或配置合法授权的 **自定义 XYZ 瓦片**。

## 许可协议

本项目采用 **[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)**（SPDX 标识：`LicenseRef-MITNC-1.0`），属于基于 MIT 衍生的源码可用（source-available）协议。详细条款见根目录 [LICENSE](LICENSE) 文件；第三方依赖与数据来源仍保留各自原有许可协议（详见 `data/SOURCES.md` 与 `vendor/`）。
