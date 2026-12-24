# 数据来源、许可与合规说明

`data/gazetteer.json` 由公开地理数据与人工整理内容构建，用于 FutoGeo 的本地地点搜索。本文档记录数据来源、许可证、坐标系约定与使用限制。

## 1. 数据来源

| 来源 ID | 名称 | 网址 | 许可证 | 用途 |
| --- | --- | --- | --- | --- |
| `geonames` | GeoNames | https://www.geonames.org/ | CC BY 4.0 | 城市坐标与人口、一级行政区坐标、多语言别名（`cities15000.txt`、`allCountries.txt`、`alternateNamesV2.txt`、`admin1CodesASCII.txt`、`countryInfo.txt`） |
| `natural-earth` | Natural Earth | https://www.naturalearthdata.com/ | Public Domain | 国家/地区代表点、国家中文名（`ne_countries.geojson`） |
| `wikipedia` | Wikipedia / Wikidata | https://www.wikipedia.org/ | CC BY-SA 4.0 / CC0（坐标事实数据） | 地标坐标、中文名与多语言名称（Wikipedia API `coordinates` + `langlinks`） |
| `manual` | 人工维护 | — | 项目自有整理 | 中国港澳台省级条目、部分一级行政区中文名、部分城市中文名兜底、地标列表与坐标兜底 |

### 处理说明

- 国家中文名来自 Natural Earth 属性并统一转为简体；对部分国家名做了人工覆盖与别名补充。
- 城市中文名优先取 GeoNames `alternateNamesV2` 中标记为中文（`zh`/`zh-CN`/`zh-Hans`/`zh-TW` 等）的名称，经 OpenCC 繁转简并规范化日文新字体（如 `広→广`、`済→济`、`県→县`、`徳→德`）；缺失时使用人工维护表兜底，仍缺失则回退英文名。
- 别名包含：中文名、英文名、当地语言名、拼音全拼与首字母缩写；部分条目包含繁体或历史别名。
- 地标列表为人工挑选的热门景点/地标，坐标通过 Wikipedia API 获取；少量页面缺坐标时使用人工兜底坐标。

## 2. 许可证与署名要求

### GeoNames — CC BY 4.0

使用本库中来自 GeoNames 的城市/行政区数据时，应保留署名。建议在应用“关于/数据来源”页面或文档中注明：

> 地名数据部分来自 GeoNames（https://www.geonames.org/），依据 Creative Commons Attribution 4.0 International（CC BY 4.0）许可使用。

CC BY 4.0 许可证全文：https://creativecommons.org/licenses/by/4.0/

### Natural Earth — Public Domain

Natural Earth 数据为公有领域，无强制署名要求；仍建议注明来源：

> 国家/地区数据来自 Natural Earth（https://www.naturalearthdata.com/）。

### Wikipedia / Wikidata — CC BY-SA 4.0 / CC0

地标名称与坐标来自 Wikipedia / Wikidata。坐标等事实数据在 Wikidata 中通常以 CC0 提供；Wikipedia 文本/名称受 CC BY-SA 4.0 约束。若在应用中展示地标名称，建议注明：

> 地标信息来自 Wikipedia / Wikidata（https://www.wikipedia.org/），遵循 CC BY-SA 4.0 许可。

CC BY-SA 4.0 许可证全文：https://creativecommons.org/licenses/by-sa/4.0/

### 人工整理内容

人工维护的条目与兜底名称由本项目整理，随项目分发。若对外再分发本数据库，请同时保留本说明文件与上述署名信息。

## 3. 坐标系与合规约定

1. **默认 WGS-84**：当前 `gazetteer.json` 所有条目均为 WGS-84，`crs: "wgs84"`。
2. **GCJ-02 必须显式标注**：如后续加入 GCJ-02 坐标，条目必须设置 `"crs": "gcj02"`，且使用前转换为 WGS-84 再写入照片或用于 WGS-84 地图。
3. **禁止 BD-09**：不收录百度 BD-09 坐标，数据中不允许出现 `bd09`/`baidu` 标记。
4. **中国港澳台归属**：香港特别行政区、澳门特别行政区、台湾省作为中国省级行政区收录（`country: "CN"`），不作为独立国家条目；国家条目中不包含 `TW`、`HK`、`MO` 代码。中国省级行政区共 34 个（含直辖市、自治区、特别行政区、台湾省）。
5. **不包含边界**：本库只包含地名/地标点位与属性，不包含国界、行政区边界、海岸线等几何数据。地图展示应使用合规底图服务与数据；不要用本库推导或绘制领土/边界范围。
6. **用途限制**：本库为地点搜索索引，坐标精度为公开数据/代表点级别，不适用于测绘、导航、工程测量或任何需要权威精度的场景。

## 4. 数据范围

- 国家/地区：170 条（不含作为独立国家收录的中国港澳台）。
- 一级行政区：283 条，重点覆盖中国 34 个省级行政区、美国 50 州 + 哥伦比亚特区、日本 47 都道府县、韩国 17 个一级行政区、欧盟重点 10 国（德、法、意、西、荷、比、波、瑞典、奥、丹）一级行政区。
- 城市：2155 条。中国约 300、美国约 300、日本约 200、韩国约 120、德国 120、法国 100、意大利 100、西班牙 100、荷兰 60、比利时 50、波兰 80、瑞典 50、奥地利 40、丹麦 35，并补充全球人口前 800 城市与港澳台主要城市。
- 地标：301 条，覆盖中国、美国、日本、韩国、欧洲主要国家的热门景点/地标。
- 当前已知限制：约 224 个城市缺少中文别名（显示为英文/拉丁转写），主要集中在意大利、西班牙、荷兰、波兰、印度、美国等；非重点国家城市的一级行政区名可能为英文。后续可继续人工补全。

## 5. 更新与分发

- 数据为静态文件，随应用打包分发时请保持 `data/gazetteer.json` 与 `data/SOURCES.md`、`data/GAZETTEER_FORMAT.md` 同目录。
- 更新数据后应重新校验：JSON 可解析、ID 唯一、坐标范围合法、无 `(0,0)`、`crs` 合法、无 `bd09/baidu`。
- 如需替换数据源或改变许可，应同步更新本文件与 `gazetteer.json` 顶层的 `sources` 数组。
