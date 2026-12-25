# FutoGeo 离线坐标反查（逆地理编码）数据库

用于把照片 GPS 坐标解析为「国家 · 一级行政区 · 二级行政区 · 市镇/区县」名称，**仅用于显示照片位置**，不用于边界渲染或绘制领土/边界范围。全部为构建期脚本与纯函数查询模块，不进入 Electron 运行时（后续集成 IPC/UI 暂不在本阶段）。

## 1. 运行命令

```bash
# 0) 安装构建期依赖（mapshaper、pinyin-pro 已在 devDependencies）
npm install

# 1) 下载原始边界数据到 .cache/reverse-src/（已 gitignore；支持断点跳过，--force 强制重下）
npm run reverse:download
#   可选：node scripts/reverse-geo/download.js --only gb,nuts,lau,ne,datav

# 2) 构建反查库到 data/reverse/（约 38s，可 --only CN,JP,KR,US,EU,GLOBAL，--skip-lau 跳过 126MB LAU）
npm run reverse:build
#   全量重建前建议先清空旧产物：rm -rf data/reverse；--only 仅用于局部调试（manifest 会缺少其他分组）

# 3) 校验产物（schema、sha256、坐标范围、环、bbox、网格桶、parent 引用、禁止 bd09/baidu）
npm run reverse:validate

# 4) 运行单元测试（含合成夹具与真实产物回归）
node --test tests/reverse-geo.test.js
npm test
```

构建报告：`reports/reverse-geo-build-report.json`；校验报告：`reports/reverse-geo-validation.json`。

## 2. 数据来源与许可

| 来源 | 许可 | 用途 |
| --- | --- | --- |
| geoBoundaries gbOpen（CN ADM1/ADM3、JP/KR/US ADM1/ADM2） | 逐国不同（CN/JP ODbL 1.0、KR CC BY 3.0、US Public Domain） | 中国省/区县（省级与地级由 ADM3 按归属融合，规避 GB CHN ADM1 边界缺陷）、日本都道府县/市区町村、韩国市道/市郡区、美国州/县 |
| Eurostat GISCO NUTS 2021 1:10M | CC BY 4.0 | EU 一级/二级行政区 |
| Eurostat GISCO LAU 2021 1:1M | CC BY 4.0 | EU 市镇（LAU），EU 27 国全部到 LAU 级 |
| Natural Earth 1:10m admin 0 / admin 1 | Public Domain | 其余全球区域国家级 + 一级行政区兜底、多语言国名、EU 一级行政区英/日文补全 |
| 阿里云 DataV.GeoAtlas | 未声明开放许可 | 仅作中国地级市/区县名称、代码、归属参考；其 GCJ-02 参考多边形在构建期显式转换为 WGS-84，仅用于港澳分区与 2 个无 ADM3 数据的不设区地级市兜底 |
| GeoNames（`allCountries` / `cities15000` / `alternateNamesV2`） | CC BY 4.0 | 构建期离线多语言名称增强：CN 地级市日文、JP 市区町村日文汉字、KR 市郡区韩文谚文、EU 行政区与主要城市英/日文 |
| Wikipedia 跨语言链接（`ko` / `ja` / `en`） | CC BY-SA 4.0 | 固化在 `scripts/reverse-geo/data/jp-kr-admin2-i18n.json` 的静态权威对照表：韩国全部 228 个市郡区中文/韩文/日文名、日本 104 个含假名及缺失市区町村的中文/日文名 |

- 库内坐标统一 **WGS-84**；GCJ-02 只在构建期（DataV 参考）或查询入口 `crs:'gcj02'` 显式转换；**BD-09（bd09/baidu）一律拒绝**。
- 每个来源的 `license` / `attribution` / `sourceFiles`（文件字节数与 SHA-256）写入 `manifest.json`，校验器强制检查。
- 正式分发前建议复核 DataV 参考数据的许可，或将港澳/不设区地级市兜底多边形替换为明确开放许可的数据源。

## 3. 产物结构（`data/reverse/`）

```
manifest.json            # schema/版本/生成时间/crs 说明/来源许可/各分片元数据/统计
shards/
  GLOBAL-0.json          # 全球国家级兜底（239 条）
  GLOBAL-1.json          # 全球一级行政区兜底（4543 条）
  CN-1/2/3.json          # 中国：省 34 / 地级 359 / 区县 2850
  JP-1/2.json            # 日本：都道府县 47 / 市区町村 1718
  KR-1/2.json            # 韩国：17 / 228
  US-1/2.json            # 美国：州 56 / 县 3233
  AT-1/3.json …          # EU 27 国：按需 admin1/admin2/admin3（LAU）
```

分片格式 `futogeo-reverse-shard-v1`：

- `coordScale`：坐标量化倍数（多数 10000 = 4 位小数；LAU 与 GLOBAL 一级为 1000 = 3 位小数）。
- `features[]`：`{ code, parent, id?, names, bbox:[minLon,minLat,maxLon,maxLat], rings }`；`rings` 为 delta 整数编码扁平数组（首点绝对坐标，后续为差值），隐式闭合、不重复首尾点；多环按奇偶规则支持孔洞与多部件。
- `grid`：`{ cell, cols, rows, cells: { "ix,iy": [featureIndex...] } }` 网格桶索引，按 bbox 覆盖写入；跨 180° 经线的要素经度展开到 ±180 之外并环绕入桶。

### 当前统计（全量构建）

- 国家/地区分片 31 个（CN/JP/KR/US + EU 27）+ GLOBAL 2 个，共 72 个分片、**109,610 条要素**、1,918,580 个顶点。
- 产物体积 **32.99 MB**（分片 32.88 MB + manifest 0.12 MB），其中 EU 约 18.8 MB（FR 6.46 MB / DE 2.31 MB / ES 1.64 MB / IT 1.57 MB / EL 1.45 MB），GLOBAL 兜底 7.10 MB，CN 3.45 MB，US 2.19 MB，JP 1.09 MB，KR 0.13 MB。
- 多语言覆盖：
  - **全球国家 / 一级**：`zh` 100%、`en` 100%、`ja` 99.8%–100%。
  - **中国（CN）**：省级 `zh`/`en`/`ja` 100%；地级市 `zh`/`en` 100%（已去 `shi` 后缀并补齐港澳 26 区标准英文名）、`ja` 56.3%；区县 `zh`/`en` 100%。
  - **日本（JP）**：都道府县 47 条与市区町村 1,718 条均实现 **`zh` 100% / `ja` 100% / `en` 100%**（如 `东京都 · 涩谷区` / `東京都 · 渋谷区` / `Tokyo · Shibuya`）。
  - **韩国（KR）**：市道 17 条与市郡区 228 条均实现 **`zh` 100% / `ko` 100% / `en` 100%**，日文 `ja` 一级 100%、二级 91.2%（如 `首尔特别市 · 钟路区` / `ソウル特別市 · 鐘路区`）。
  - **美国（US）**：州/属地 `zh`/`en`/`ja` 100%；县 `en` 100%。
  - **欧盟（EU 27）**：一级 `en` 96.9% / `ja` 94.1%；二级 `en` 61.3% / `ja` 34.9%；LAU 清洗德语行政后缀并对希腊/保加利亚非拉丁名做拉丁转写，欧洲主要城市补齐 `en`/`ja`。
- 校验：`errors=0`，`warnings=15`（90 个环在简化+坐标量化后存在自交，全部为告警不阻塞，供后续排查）。

## 4. 查询模块

- `src/shared/reverse-geocode-core.js`：UMD 纯函数模块（浏览器挂 `FutoReverseGeocode`，Node `require`），无 I/O。
- `src/shared/reverse-geo-loader.js`：Node 端按 `manifest.json` 读取分片并调用 `buildReverseIndex()`；`countries` 可限定国家做懒加载，`includeGlobal:false` 不加载全球兜底层（此时查询返回 `INDEX_UNAVAILABLE`）。

```js
const { loadReverseIndex } = require('./src/shared/reverse-geo-loader');
const { reverseGeocode } = require('./src/shared/reverse-geocode-core');

const index = loadReverseIndex('data/reverse'); // 全量约 0.6s / 27MB 级分片
reverseGeocode(index, 39.9042, 116.4074, { lang: 'zh' });
// { ok:true, accuracy:'exact', country:{code:'CN',name:'中国',...},
//   admin1:{name:'北京市'}, admin2:null, admin3:{name:'东城区'},
//   display:'中国 · 北京市 · 东城区', cacheKey:'39.9042,116.4074|zh', ... }

reverseGeocode(index, gcjLat, gcjLon, { lang: 'en', crs: 'gcj02' }); // 显式 GCJ-02 → WGS-84，convertedFrom:'gcj02'
reverseGeocode(index, 39.9042, 116.4074, { crs: 'bd09' });           // ok:false, error.code:'FORBIDDEN_CRS'
```

### 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `lang` | `'zh'` | `zh` / `en` / `ja`，其余按 `zh`；按语种独立回退：`zh → en → local → ja → ko`、`en → local → zh → ja → ko`、`ja → en → local → zh → ko`（`CN` 下 `ja` 优先回退 `zh` 再回退 `en`），避免向英/日语输出泄露简体中文 |
| `crs` | `'wgs84'` | `wgs84` 或 `gcj02`（函数内显式转换）；`bd09`/`baidu` 返回 `FORBIDDEN_CRS` |
| `snapMeters` | `1500` | 边界/缝隙兜底：同父级内找最近边界的最大距离 |
| `countryFallbackMeters` | `10000` | 国家层未命中时找最近国家的最大距离 |
| `cacheDigits` | `4` | `cacheKey` 量化小数位（`lat,lon|lang`） |

### 判定流程与 `accuracy`

1. 校验经纬度（`INVALID_COORDINATES`）与坐标系。
2. **优先遍历拥有 admin1 分片的细粒度国家**（CN/JP/KR/US/EU），按最小面积命中一级行政区定位国家 —— 可正确识别被包围的飞地（如德国 Büsingen am Hochrhein 归德国而非瑞士）；若国家层存在面积远小于该一级行政区的国家（摩纳哥、圣马力诺等），优先该微型国家。
3. 否则查 GLOBAL 国家层：未命中则在 `countryFallbackMeters` 内找最近国家 → `country_fallback`；仍无 → `none`。
4. `exact`：逐级 PIP（bbox 粗筛 + 网格桶 + 奇偶规则，支持孔洞/多部件/跨 180° 经线），每一级用父级 `parent` 约束；命中最小面积要素。
5. `boundary_snap`：某一级精确未命中时在 `snapMeters` 内找同父级最近边界，返回 `snappedLevel`（`admin1|admin2|admin3`）与 `distanceMeters`，并停止继续向下匹配。
6. `country_fallback`：仅返回国家级，`distanceMeters` 为到最近国家边界的米数。
7. `none`：海上/无数据区域，`ok:true`、`display:''`、各层为 `null`。

返回对象字段：`ok, accuracy, lat, lon（转换后 WGS-84）, input{lat,lon,crs}, lang, convertedFrom, distanceMeters, snappedLevel, cacheKey, source:'offline', country, admin1, admin2, admin3, display`；失败时 `ok:false, error:{code,message}`。相邻层级同名时 `display` 自动去重（如 `卢森堡 · Luxembourg`）。

## 5. 构建要点

- 中国：省级 = ADM3 按省归属融合（`mapshaper -dissolve`）后按 35% 简化；地级 = ADM3 按地级归属融合（25%）；区县 = ADM3（12%）；港澳分区与 2 个不设区地级市用 DataV 参考多边形兜底。geoBoundaries CHN ADM2 的 `*shi` 实为旧城区小多边形，不用于地级市。
- 日本/韩国/美国：geoBoundaries ADM1 + ADM2，ADM2 用代表点匹配 ADM1 归属（40km 最近兜底），跳过无名称要素（JP 24 条）。
- EU：逐国层级映射见 `config.js` `EU_LEVELS`（如 DE/FR/BE 一级=NUTS1，IT/ES/PL/SE 等一级=NUTS2，CZ/FI/RO 等一级=NUTS3；FR 一级额外含 NUTS2 `FRY` 并剔除 RUP）；单一 NUTS3 国家（CY/LU）保留该要素作为一级行政区以保证 LAU 的 parent 链；LAU 归属用代表点在父级索引中查找，20km 最近兜底。
- 全球：Natural Earth 10m admin0/admin1；跳过 13 个非 ISO 实体（北塞浦路斯、联合国缓冲区、索马里兰、关塔那摩、泽凯利亚、亚克罗提利、锡亚琴冰川、南巴塔哥尼亚冰原、比尔泰维勒、威克岛、巴霍努埃沃、塞拉尼利亚、黄岩岛），港澳台归并 CN；跨度 <6°（admin0）/<3°（admin1）的小要素不简化，避免小岛/半岛被丢弃。
- 多语言增强（`lib/i18n-enrich.js`）：构建期完全离线运行，组合 Natural Earth 10m、静态权威表 `data/jp-kr-admin2-i18n.json`（日韩二级行政区）与可选的本地 GeoNames 原始文件，完成日文纯汉字转简体中文、CN 地级市英文清洗、EU LAU 后缀清洗与希腊/西里尔转写；未提供本地 GeoNames 目录时自动优雅降级。
- 简化与量化：`mapshaper -simplify percent% keep-shapes`（拓扑保持），坐标量化 4 位（约 11m）或 3 位（约 111m）。

## 6. 已知限制

- 极小飞地 Campione d'Italia（意大利在瑞士境内的飞地，1.6 km²）因 Natural Earth 10m 国界未挖洞，会解析为「瑞士 · 提契诺州」；同类极微小飞地可能不精确。
- 台湾地区仅有省级（台湾省）多边形，无县市细分。
- EU 三级（95,194 个 LAU 市镇）仅对主要城市补齐 `en`/`ja`，其余小市镇在 `en`/`ja` 模式下回退拉丁转写或当地原名。
- 校验告警的 90 个自交环来自简化与坐标量化，仅影响极少数边界像素级判定，通常由 `boundary_snap` 兜底。
