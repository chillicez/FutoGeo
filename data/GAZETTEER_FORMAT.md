# FutoGeo 本地热门地名库 · 格式说明

本目录包含 FutoGeo 使用的离线地名与地标索引 `gazetteer.json`。它用于在搜索地点时优先命中本地数据，减少在线地理编码请求，并作为断网时的兜底数据源。

> 说明：本文件只描述数据格式与接入建议。当前应用源码未接入该库，程序侧如何使用由后续修改决定。

## 1. 文件概览

| 项目 | 值 |
| --- | --- |
| 文件 | `data/gazetteer.json` |
| 编码 | UTF-8（无 BOM），JSON |
| 当前版本 | `version: 1` |
| 当前条目数 | 2909 |
| 当前体积 | 约 1.49 MB |
| 生成日期 | `generatedAt: "2026-12-24"` |
| 默认坐标系 | `defaultCrs: "wgs84"` |
| 类型分布 | `country` 170、`admin1` 283、`city` 2155、`landmark` 301 |
| 重点国家条目数 | CN 431、US 413、JP 278、KR 160、DE 151、FR 127、IT 140、ES 134、NL 82、BE 59、PL 103、SE 81、AT 41、DK 48 |

数据为静态索引，不包含行政区划边界、道路、多边形或路径；坐标均为代表点（城市/行政区中心点或地标点位）。

## 2. 顶层结构

```json
{
  "version": 1,
  "name": "FutoGeo 本地热门地名库",
  "description": "离线热门地名与地标索引，用于本地优先搜索；不包含行政区划边界。",
  "generatedAt": "2026-12-24",
  "defaultCrs": "wgs84",
  "crsNotes": {
    "wgs84": "默认坐标系；lat/lon 为 WGS-84。",
    "gcj02": "如后续加入 GCJ-02 条目，必须在条目上显式设置 \"crs\": \"gcj02\"，使用前转换为 WGS-84。",
    "forbidden": "禁止收录 BD-09（百度坐标）；校验器会拒绝任何 bd09/baidu 标记。"
  },
  "sources": [
    { "id": "geonames", "name": "GeoNames", "url": "https://www.geonames.org/", "license": "CC BY 4.0", "note": "..." }
  ],
  "counts": {
    "total": 2909,
    "byType": { "country": 170, "admin1": 283, "city": 2155, "landmark": 301 },
    "byCountry": { "CN": 431, "US": 413, "JP": 278 }
  },
  "entries": []
}
```

### 顶层字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `version` | number | 数据格式主版本号。当前为 `1`。消费方应忽略不认识的字段，不因新增可选字段报错。 |
| `name` | string | 数据库显示名称。 |
| `description` | string | 数据范围说明。 |
| `generatedAt` | string | 生成日期，`YYYY-MM-DD`。 |
| `defaultCrs` | string | 默认坐标系，当前固定为 `wgs84`。 |
| `crsNotes` | object | 各坐标系约定与禁用项说明，供程序展示或调试参考。 |
| `sources` | array | 数据来源列表，字段为 `id`、`name`、`url`、`license`、`note`。 |
| `counts` | object | 统计信息：`total`、`byType`、`byCountry`。仅作参考，不应替代对 `entries` 的实际遍历。 |
| `entries` | array | 地名条目数组，按 `country → admin1 → city → landmark` 及重要度排序。 |

## 3. 条目字段

每个条目至少包含以下字段：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | 是 | 全局唯一 ID。格式通常为 `country-<iso2小写>`、`admin1-<iso2小写>-<code>`、`city-<iso2小写>-<geonameid>`、`landmark-<slug>`。 |
| `name` | string | 是 | 显示名称，优先简体中文；缺少中文别名时回退为英文/当地拉丁转写。 |
| `fullName` | string | 否 | 全称。主要用于国家（如“中华人民共和国”）和部分一级行政区；无全称时省略该字段。 |
| `aliases` | string[] | 是 | 搜索别名数组，已去重。包含中文简体/繁体、英文、当地语言、拼音全拼与首字母缩写等。 |
| `type` | string | 是 | 条目类型枚举：`country`、`admin1`、`city`、`landmark`。 |
| `subtype` | string | 否 | 细分类型，见第 4 节。`country` 条目当前不输出该字段。 |
| `country` | string | 是 | ISO 3166-1 alpha-2 国家/地区代码（大写）。中国港澳台条目统一为 `CN`，不作为独立国家条目。 |
| `countryName` | string | 是 | 国家/地区中文名称。 |
| `admin1` | string \| null | 是 | 所属一级行政区名称；`country` 条目为 `null`。非重点国家的城市可能保留英文一级行政区名。 |
| `lat` | number | 是 | 纬度，十进制度，WGS-84，保留 5 位小数；范围 `[-90, 90]`。 |
| `lon` | number | 是 | 经度，十进制度，WGS-84，保留 5 位小数；范围 `[-180, 180]`。 |
| `crs` | string | 是 | 条目坐标系。当前全部为 `wgs84`。若未来加入 GCJ-02 条目，必须显式标记 `gcj02`。禁止 `bd09`。 |
| `importance` | number | 是 | 0–100 的整数重要度启发值，用于排序与同名消歧。不是权威排名。 |
| `population` | number | 否 | 城市人口（GeoNames 数据）；无数据时省略。 |
| `source` | string | 是 | 来源 ID：`geonames`、`natural-earth`、`wikipedia`、`manual`。 |
| `sourceId` | string | 是 | 来源侧 ID（GeoNames geonameid、Natural Earth 国家代码、Wikipedia pageid 等）。 |

### 示例：城市

```json
{
  "id": "city-cn-1816670",
  "name": "北京",
  "aliases": ["Peking", "Beijing", "Pekín", "Pékin", "北京市", "베이징", "北京", "bj", "beijingshi"],
  "type": "city",
  "subtype": "capital",
  "country": "CN",
  "countryName": "中国",
  "admin1": "北京市",
  "lat": 39.9075,
  "lon": 116.39723,
  "crs": "wgs84",
  "importance": 94,
  "population": 18960744,
  "source": "geonames",
  "sourceId": "1816670"
}
```

### 示例：国家

```json
{
  "id": "country-ae",
  "name": "阿联酋",
  "fullName": "阿拉伯联合酋长国",
  "aliases": ["阿联酋", "阿拉伯联合酋长国", "United Arab Emirates", "UAE", "阿拉伯聯合大公國", "AE", "ARE"],
  "type": "country",
  "country": "AE",
  "countryName": "阿联酋",
  "admin1": null,
  "lat": 23.46629,
  "lon": 54.54726,
  "crs": "wgs84",
  "importance": 100,
  "source": "natural-earth",
  "sourceId": "ARE"
}
```

### 示例：地标

```json
{
  "id": "landmark-burj-khalifa",
  "name": "哈利法塔",
  "aliases": ["哈利法塔", "Burj Khalifa", "迪拜塔", "halifata", "hlft"],
  "type": "landmark",
  "subtype": "landmark",
  "country": "AE",
  "countryName": "阿联酋",
  "admin1": "迪拜",
  "lat": 25.1972,
  "lon": 55.2742,
  "crs": "wgs84",
  "importance": 78,
  "source": "wikipedia",
  "sourceId": "794957"
}
```

## 4. 类型与 subtype 枚举

### `type: "country"`

- 无 `subtype` 字段。
- 当前收录 170 个国家/地区条目；中国港澳台不作为国家条目收录，相关省级条目在 `admin1` 中。

### `type: "admin1"`

一级行政区（省/州/都道府县/大区/省等）。当前出现的 `subtype`：

| subtype | 含义 | 示例 |
| --- | --- | --- |
| `province` | 省 | 中国广东省、波兰小波兰省 |
| `municipality` | 直辖市 | 北京市、上海市 |
| `autonomous_region` | 自治区 | 广西壮族自治区、西藏自治区 |
| `sar` | 特别行政区 | 香港特别行政区、澳门特别行政区 |
| `state` | 州/邦 | 美国加利福尼亚州、德国巴伐利亚州 |
| `region` | 大区 | 法国法兰西岛大区、意大利伦巴第大区 |
| `prefecture` | 都道府县 | 日本东京都、大阪府 |
| `county` | 省/郡级 | 瑞典斯德哥尔摩省 |
| `autonomous_community` | 自治区 | 西班牙加泰罗尼亚自治区 |
| `autonomous_city` | 自治市 | 西班牙休达、梅利利亚 |
| `metropolitan` | 广域市/特别市 | 韩国大邱广域市、釜山广域市 |
| `special_province` | 特别自治道/特别自治省 | 韩国济州特别自治道、江原特别自治道 |
| `special_city` | 特别市 | 韩国首尔特别市 |
| `federal_district` | 联邦区 | 俄罗斯/其他联邦制国家的一级行政区 |

> `subtype` 仅用于展示或筛选，搜索逻辑不应强依赖它。

### `type: "city"`

| subtype | 含义 |
| --- | --- |
| `capital` | 国家首都（GeoNames `PPLC`）。 |
| `admin1_seat` | 一级行政区首府（GeoNames `PPLA`）。 |
| `admin2_seat` | 二级行政区首府（GeoNames `PPLA2`）。 |
| `city` | 其他城市/城镇。 |

### `type: "landmark"`

- `subtype` 固定为 `landmark`。
- 当前 301 条，覆盖中国、美国、日本、韩国、欧洲主要国家的热门景点/地标，来源为 Wikipedia 坐标与名称。

## 5. 坐标系规则（重要）

1. **默认且当前唯一坐标系为 WGS-84**。所有条目的 `lat`/`lon` 都按 WGS-84 理解，`crs` 为 `wgs84`。
2. **GCJ-02 条目必须显式标注**。如果后续人工或程序加入高德/腾讯等 GCJ-02 坐标，必须在对应条目上设置 `"crs": "gcj02"`，不能依赖 `defaultCrs` 推断。
3. **使用前统一转换**：
   - 写入照片 EXIF GPS（FutoGeo 当前按 WGS-84 读写）前，必须把 `gcj02` 转为 WGS-84。
   - 在 WGS-84 底图（Esri/OSM）上显示前，必须把 `gcj02` 转为 WGS-84。
   - 在 GCJ-02 底图（高德/腾讯）上显示前，把 `wgs84` 转为 GCJ-02。
4. **禁止 BD-09**。数据中不得出现 `bd09`、`baidu` 等坐标系标记；构建校验会拒绝此类条目。也不建议在程序中把 BD-09 数据写入该库。
5. 当前构建脚本在写文件前校验：必填字段、ID 唯一、坐标范围、拒绝 `(0,0)`、`crs` 仅允许 `wgs84`、禁止任何 `bd09/baidu` 标记。

## 6. 搜索与接入建议（供后续修改程序参考）

当前程序未接入本库。若后续在 FutoGeo 中启用，建议：

### 6.1 加载

- 在主进程或渲染进程启动时一次性读取 `data/gazetteer.json`（1.5 MB 左右），解析后常驻内存；不要每次搜索都读盘。
- 打包时把 `data/` 目录随应用分发；打包脚本需确认 `data/gazetteer.json` 在 `resources/app/data/` 下可读。
- 若未来条目数增长到数万级，可预生成归一化索引（`normalized → entryIds[]`）并按需懒加载。

### 6.2 归一化

对查询串和条目 `name`/`aliases` 做同一套归一化后再匹配：

- Unicode NFKC；转小写。
- 去除首尾空白，折叠连续空白。
- 可选：去除常见标点、空格、连字符、撇号（如 `Xi'an` → `xian`），便于匹配拼音/英文。
- 中文繁简：条目已包含简体与部分繁体别名；查询侧如使用 OpenCC 繁转简可提高命中率。
- 不要去掉中文内部字符，避免“北京市”和“北京”无法区分优先级。

### 6.3 匹配优先级

建议按以下顺序打分，保证本地结果稳定、可解释：

1. `name` 完全匹配（归一化后相等）——最高分。
2. `name` 前缀匹配。
3. `aliases` 完全匹配（拼音全拼/首字母/英文/繁体/当地语言）。
4. `aliases` 前缀匹配。
5. `name` 或 `aliases` 包含查询串（子串匹配，分数递减）。
6. 可选：编辑距离/模糊匹配（仅在前述无结果时启用，避免噪声）。

同分排序建议：`type` 优先级（`city`/`landmark` 优先于 `admin1`/`country`，或按界面需要调整）→ `importance` 降序 → `population` 降序 → `name` 长度升序。

### 6.4 结果映射

本地条目映射到现有搜索结果的 `{ name, lat, lon, crs, ... }` 结构时：

- 保留 `crs` 字段，界面应显示坐标系提示（尤其是 `gcj02` 条目）。
- 显示 `admin1`/`countryName` 作为副标题，帮助重名消歧（如“朝阳”区分北京/长春等）。
- 点击结果后按当前底图坐标系转换后再移动地图；写入照片 GPS 时始终转换为 WGS-84。
- 本地无命中或命中数不足时，再调用在线搜索接口（当前为天地图/Nominatim），并把本地结果与在线结果去重（可按坐标距离 + 名称相似度）。
- 在线请求失败时，本地结果可直接作为离线兜底。

### 6.5 去重与同名处理

- 同一坐标附近（如 50–100 米内）且名称高度相似的条目可在展示层合并，保留 `importance` 更高者。
- 同名城市不要仅按名称去重，应保留 `country`/`admin1`/`population` 供用户选择。
- 地标与城市可能坐标接近（如“上海外滩”与“上海”），属于不同类型，不建议互相覆盖。

### 6.6 展示与合规

- 本库只提供地名/地标点位，不包含国界、行政区边界；不要据此绘制边界线或领土范围。
- 涉及中国地图展示时，底图与行政区划表达应使用合规地图服务/审图号数据；本库中港澳台统一归属 `country: "CN"` 的省级条目。
- 地标坐标来自 Wikipedia，精度为公开坐标级别，不应作为测绘、导航或工程用途。

## 7. 数据质量与已知限制

- 城市以 GeoNames `cities15000` 为主，叠加重点国家人口配额与全球人口前 800 城市；并非全量城市库。
- 中国收录 34 个省级行政区及约 300 个主要城市/市辖区；美国 50 州 + 哥伦比亚特区及约 300 个城市；日本 47 都道府县及约 200 城市；韩国 17 个一级行政区及约 120 城市；欧盟重点 10 国按人口配额收录。
- 部分小城市在 GeoNames 中缺少中文别名，`name` 仍为英文/拉丁转写（当前约 224 个城市，主要在意大利、西班牙、荷兰、波兰、印度、美国等非重点覆盖区）。这不影响英文/拼音搜索，但中文显示不完整；后续可继续补充人工中文名。
- 城市 `admin1` 在非重点国家可能为英文（例如阿联酋城市显示 `Abu Dhabi`），这是数据源限制。
- 少数城市条目为市辖区/城镇（如中国“宝安”“闵行”），`type` 仍为 `city`，`subtype` 可能为 `admin2_seat` 或 `city`；程序展示时建议结合 `admin1` 判断。
- `importance` 为启发式分数（国家 100；一级行政区 80；城市按人口对数 + 首都/首府加权；地标人工赋值），仅用于排序。
- `population` 来自 GeoNames，可能滞后或缺失；不要用于统计用途。
- 当前 `crs` 全部为 `wgs84`，未收录 GCJ-02 条目。

## 8. 校验与更新

构建脚本（维护用，位于开发工作区，不随应用分发）生成数据后会执行校验：

- 必填字段：`id`、`name`、`type`、`country`、`lat`、`lon`、`crs`。
- ID 唯一。
- 坐标有限且在合法范围内，拒绝 `(0,0)`。
- `crs` 必须为 `wgs84`（当前构建）。
- 任何 `bd09`/`baidu` 标记直接失败。

手工编辑 `gazetteer.json` 后，建议至少检查：

```bash
node -e "const d=require('./data/gazetteer.json'); const ids=new Set(); let bad=0; for(const e of d.entries){ if(ids.has(e.id)) bad++; ids.add(e.id); if(!(Math.abs(e.lat)<=90&&Math.abs(e.lon)<=180)) bad++; if(/bd09|baidu/i.test(JSON.stringify(e))) bad++; } console.log('entries',d.entries.length,'errors',bad);"
```

如需新增条目，保持 `id` 唯一、`crs` 明确、`aliases` 包含中文名与至少一个拉丁/拼音别名即可被搜索命中。

## 9. 版本与兼容

- `version: 1` 为当前格式。后续如新增字段（例如 `elevation`、`timezone`、`bbox`）应作为可选字段增量加入，消费方忽略未知字段。
- 如改变 `entries` 基本结构或坐标系语义，应提升 `version` 并在本文档记录迁移说明。
- `counts` 仅作快速展示；程序逻辑应以实际遍历 `entries` 为准。
