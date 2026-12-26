'use strict';

/**
 * 构建期多语言名称增强模块（P1 / P2 / P3）：
 *  - P1: 利用 Natural Earth 10m admin1 + GeoNames 补齐 CN:admin2、EU:admin1/2 的 en/ja，并清洗 CN:admin2 拼音名
 *  - P2: 利用 GeoNames（allCountries + alternateNamesV2）补齐 JP:admin2（1,718 市区町村）的日文汉字名
 *  - P3: 清洗 EU:admin3 (LAU) 行政冗余后缀、希腊/西里尔文拉丁转写，并为欧洲主要城市（cities15000）补齐 en/ja
 *
 * 依赖说明：
 *  - ne1_10m.geojson 位于 .cache/reverse-src/（必定存在）
 *  - GeoNames 原始文件位于 .workbuddy-ai/tmp/gazetteer-src/（或通过 GEONAMES_SRC 环境变量指定）；若不存在则自动降级为仅 NE + 规则清洗，不阻塞构建。
 */

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const geo = require('./geo');
const io = require('./io');
const { createSpatialIndex } = require('./spatial');
const { pinyin } = require('pinyin-pro');

const CJK_RE = /[\u3400-\u9fff]/;
const KANA_RE = /[\u3040-\u30ff]/;
const GREEK_RE = /[\u0370-\u03ff\u1f00-\u1fff]/;
const CYRILLIC_RE = /[\u0400-\u04ff]/;

/** 日文汉字/新字体 → 规范简体中文映射表（覆盖全部 1,614 个纯汉字日本市区町村）。 */
const JP_KANJI_TO_SC = {
  '後':'后','宮':'宫','謝':'谢','綾':'绫','亀':'龟','岡':'冈','勢':'势','豊':'丰','島':'岛','長':'长',
  '陽':'阳','華':'华','辺':'边','摂':'摄','條':'条','門':'门','東':'东','貝':'贝','塚':'冢','浜':'滨',
  '賀':'贺','愛':'爱','郷':'乡','竜':'龙','養':'养','篠':'筱','姫':'姬','戸':'户','穂':'穗','滝':'泷',
  '沢':'泽','陸':'陆','遠':'远','並':'并','鶴':'鹤','黒':'黑','渋':'涩','橋':'桥','練':'练','馬':'马',
  '飾':'饰','蔵':'藏','鷹':'鹰','飯':'饭','間':'间','須':'须','見':'见','蓮':'莲','鴻':'鸿','広':'广',
  '倉':'仓','勝':'胜','総':'总','網':'网','孫':'孙','栄':'荣','習':'习','銚':'铫','鋸':'锯','館':'馆',
  '鴨':'鸭','葉':'叶','桜':'樱','結':'结','嶋':'岛','磯':'矶','湯':'汤','瀬':'濑','鎌':'镰','開':'开',
  '駒':'驹','鳩':'鸠','張':'张','曽':'曾','爾':'尔','紀':'纪','読':'读','諸':'诸','諏':'诹','訪':'访',
  '備':'备','鏡':'镜','義':'义','掛':'挂','気':'气','薩':'萨','児':'儿','於':'于','種':'种','徳':'德',
  '霧':'雾','論':'论','龍':'龙','検':'检','鍋':'锅','農':'农','蘇':'苏','錦':'锦','産':'产','築':'筑',
  '別':'别','糸':'丝','恵':'惠','雲':'云','時':'时','対':'对','諫':'谏','鳥':'鸟','芸':'艺','払':'拂',
  '頓':'顿','塩':'盐','興':'兴','紋':'纹','湧':'涌','呂':'吕','鳴':'鸣','藍':'蓝','訓':'训','釧':'钏',
  '標':'标','羅':'罗','頃':'顷','樹':'树','帯':'带','様':'样','唄':'呗','増':'增','歳':'岁','達':'达',
  '極':'极','爺':'爷','蘭':'兰','積':'积','呉':'吴','風':'风','舎':'舍','鰐':'鳄','階':'阶','頭':'头',
  '遊':'游','発':'发','舘':'馆','魚':'鱼','檜':'桧','鮫':'鲛','聖':'圣','籠':'笼','護':'护','鷲':'鹫',
  '鈴':'铃','納':'纳','沖':'冲','縄':'绳','覇':'霸','満':'满','設':'设','進':'进','飛':'飞','焼':'烧',
  '熱':'热','場':'场','務':'务','県':'县','濃':'浓','輪':'轮','曇':'昙','喬':'乔','売':'卖','績':'绩',
  '鯖':'鲭','灘':'滩','烏':'乌','調':'调','區':'区','國':'国',
};

function jpKanjiToZh(ja) {
  let out = '';
  for (const ch of String(ja || '')) out += JP_KANJI_TO_SC[ch] || ch;
  return out.trim();
}

function cleanStr(s) {
  return String(s || '').trim().replace(/_+$/, '').trim();
}

function normKey(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/* ------------------------------------------------------------------ */
/* 希腊文 / 保加利亚西里尔文 → 拉丁转写（供 EU LAU 英文回退）            */
/* ------------------------------------------------------------------ */

const GREEK_MAP = {
  Α: 'A', Β: 'V', Γ: 'G', Δ: 'D', Ε: 'E', Ζ: 'Z', Η: 'I', Θ: 'Th', Ι: 'I', Κ: 'K', Λ: 'L', Μ: 'M',
  Ν: 'N', Ξ: 'X', Ο: 'O', Π: 'P', Ρ: 'R', Σ: 'S', Τ: 'T', Υ: 'Y', Φ: 'F', Χ: 'Ch', Ψ: 'Ps', Ω: 'O',
  α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm',
  ν: 'n', ξ: 'x', ο: 'o', π: 'p', ρ: 'r', σ: 's', ς: 's', τ: 't', υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
};

const CYRILLIC_MAP = {
  А: 'A', Б: 'B', В: 'V', Г: 'G', Д: 'D', Е: 'E', Ж: 'Zh', З: 'Z', И: 'I', Й: 'Y', К: 'K', Л: 'L',
  М: 'M', Н: 'N', О: 'O', П: 'P', Р: 'R', С: 'S', Т: 'T', У: 'U', Ф: 'F', Х: 'H', Ц: 'Ts', Ч: 'Ch',
  Ш: 'Sh', Щ: 'Sht', Ъ: 'A', Ь: '', Ю: 'Yu', Я: 'Ya',
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l',
  м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch',
  ш: 'sh', щ: 'sht', ъ: 'a', ь: '', ю: 'yu', я: 'ya',
};

function transliterateNonLatin(text) {
  const base = String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let out = '';
  for (const ch of base) {
    if (GREEK_MAP[ch] !== undefined) out += GREEK_MAP[ch];
    else if (CYRILLIC_MAP[ch] !== undefined) out += CYRILLIC_MAP[ch];
    else out += ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/* ------------------------------------------------------------------ */
/* CN 地级市 / 港澳分区英文名清洗                                       */
/* ------------------------------------------------------------------ */

const CN_SPECIAL_EN = {
  '哈尔滨市': 'Harbin', '齐齐哈尔市': 'Qiqihar', '呼和浩特市': 'Hohhot', '乌鲁木齐市': 'Urumqi',
  '拉萨市': 'Lhasa', '西安市': "Xi'an", '厦门市': 'Xiamen', '青岛市': 'Qingdao',
  '广州市': 'Guangzhou', '深圳市': 'Shenzhen', '成都市': 'Chengdu', '杭州市': 'Hangzhou',
  '南京市': 'Nanjing', '武汉市': 'Wuhan', '苏州市': 'Suzhou', '沈阳市': 'Shenyang',
  '大连市': 'Dalian', '长春市': 'Changchun', '郑州市': 'Zhengzhou', '济南市': 'Jinan',
  '福州市': 'Fuzhou', '昆明市': 'Kunming', '贵阳市': 'Guiyang', '南宁市': 'Nanning',
  '海口市': 'Haikou', '三亚市': 'Sanya', '合肥市': 'Hefei', '南昌市': 'Nanchang',
  '长沙市': 'Changsha', '太原市': 'Taiyuan', '石家庄市': 'Shijiazhuang', '兰州市': 'Lanzhou',
  '西宁市': 'Xining', '银川市': 'Yinchuan', '珠海市': 'Zhuhai', '东莞市': 'Dongguan',
  '佛山市': 'Foshan', '中山市': 'Zhongshan', '无锡市': 'Wuxi', '宁波市': 'Ningbo',
  '温州市': 'Wenzhou', '泉州市': 'Quanzhou', '喀什地区': 'Kashgar', '阿克苏地区': 'Aksu',
  '吐鲁番市': 'Turpan', '克拉玛依市': 'Karamay', '鄂尔多斯市': 'Ordos', '包头市': 'Baotou',
  '呼伦贝尔市': 'Hulunbuir', '大理白族自治州': 'Dali', '西双版纳傣族自治州': 'Xishuangbanna',
  '迪庆藏族自治州': 'Diqing', '阿坝藏族羌族自治州': 'Aba', '甘孜藏族自治州': 'Garze',
  '延边朝鲜族自治州': 'Yanbian', '恩施土家族苗族自治州': 'Enshi', '湘西土家族苗族自治州': 'Xiangxi',
  // 港澳分区兜底英文名
  '中西区': 'Central and Western District', '湾仔区': 'Wan Chai District', '东区': 'Eastern District',
  '南区': 'Southern District', '油尖旺区': 'Yau Tsim Mong District', '深水埗区': 'Sham Shui Po District',
  '九龙城区': 'Kowloon City District', '黄大仙区': 'Wong Tai Sin District', '观塘区': 'Kwun Tong District',
  '葵青区': 'Kwai Tsing District', '荃湾区': 'Tsuen Wan District', '屯门区': 'Tuen Mun District',
  '元朗区': 'Yuen Long District', '北区': 'North District', '大埔区': 'Tai Po District',
  '沙田区': 'Sha Tin District', '西贡区': 'Sai Kung District', '离岛区': 'Islands District',
  '花地玛堂区': 'Nossa Senhora de Fatima', '花王堂区': 'Santo Antonio', '望德堂区': 'Sao Lazaro',
  '大堂区': 'Se', '风顺堂区': 'Sao Lourenco', '嘉模堂区': 'Taipa', '路凼填海区': 'Cotai', '圣方济各堂区': 'Coloane',
};

function cleanCnAdmin2En(zh) {
  if (CN_SPECIAL_EN[zh]) return CN_SPECIAL_EN[zh];
  const core = String(zh || '')
    .replace(/(市|地区|盟)$/u, '')
    .replace(/((?:藏族|彝族|苗族|壮族|瑶族|回族|蒙古族|朝鲜族|傣族|白族|哈尼族|布依族|侗族|土家族|羌族|傈僳族|景颇族|哈萨克|柯尔克孜|黎族|仡佬族)+自治州)$/u, '');
  const base = core || zh;
  try {
    const arr = pinyin(base, { toneType: 'none', type: 'array' });
    const joined = arr.join('');
    if (!joined) return zh;
    return joined.charAt(0).toUpperCase() + joined.slice(1);
  } catch {
    return zh;
  }
}

/* ------------------------------------------------------------------ */
/* EU 行政区与 LAU 名称清洗                                             */
/* ------------------------------------------------------------------ */

const DE_SUFFIX_RE = /,\s*(?:Landeshauptstadt|Kreisfreie Stadt|Freie und Hansestadt|Hansestadt|Universitätsstadt|Wissenschaftsstadt|Große Kreisstadt|Stadt|Markt|Kurstadt|Lutherstadt|Documenta-Stadt|Klingenstadt|Wirtschafts- und Wissenschaftsstadt|Freie Hansestadt|Bundesstadt|Krfr\.\s*St\.)$/i;
const EL_PREFIX_RE = /^(?:Ψευδοκοινοτητα|Ψευδοκοινότητα|Κοινοτητα|Κοινότητα|Δημος|Δήμος|Δημοτικη Ενοτητα|Δημοτική Ενότητα)\s+/iu;

function cleanEuNameForEn(raw, cc) {
  let s = cleanStr(raw);
  if (!s) return '';
  if (cc === 'DE' || cc === 'AT') {
    s = s.replace(DE_SUFFIX_RE, '').trim();
  } else if (cc === 'EL' || cc === 'CY') {
    s = s.replace(EL_PREFIX_RE, '').trim();
    if (GREEK_RE.test(s)) s = transliterateNonLatin(s);
  } else if (cc === 'BG') {
    if (CYRILLIC_RE.test(s)) s = transliterateNonLatin(s);
  }
  // 去掉 GeoNames 英文行政区名中的冗余修饰词（如 State of Berlin / State of Vienna / Paris Department）
  s = s.replace(/^(?:State|Province|Region|Land)\s+of\s+/i, '').replace(/\s+(?:Region|Department|Voivodeship)$/i, '').trim();
  return s;
}

/* ------------------------------------------------------------------ */
/* Natural Earth 10m admin1 空间索引（供 EU:admin1/2 补 en/ja）          */
/* ------------------------------------------------------------------ */

function loadNeAdmin1ByCountry(ne1Path) {
  const ne1 = io.readJson(ne1Path).features;
  const byCountry = new Map();
  for (const f of ne1) {
    const p = f.properties || {};
    let cc = String(p.iso_a2 || '').toUpperCase();
    if (cc === 'GR') cc = 'EL'; // GISCO 希腊代码为 EL
    const polygons = geo.polygonsFromGeometry(f.geometry).polygons;
    if (!cc || polygons.length === 0) continue;
    const en = cleanStr(p.name_en || p.name || '');
    const ja = cleanStr(p.name_ja || '');
    const zh = cleanStr(p.name_zh || '');
    if (!en && !ja) continue;
    let arr = byCountry.get(cc);
    if (!arr) {
      arr = [];
      byCountry.set(cc, arr);
    }
    arr.push({ en, ja, zh, name: cleanStr(p.name || ''), polygons });
  }
  const indices = new Map();
  for (const [cc, list] of byCountry) {
    indices.set(cc, { list, index: createSpatialIndex(list) });
  }
  return indices;
}

/* ------------------------------------------------------------------ */
/* GeoNames 本地离线索引（按需流式读取，无文件时优雅跳过）                */
/* ------------------------------------------------------------------ */

function isGoodJaName(name) {
  const s = cleanStr(name);
  if (!s) return false;
  return CJK_RE.test(s) || KANA_RE.test(s);
}

function pickBestAlt(list, lang) {
  if (!list || list.length === 0) return '';
  const filtered = list.filter((x) => {
    if (x.hist) return false;
    if (lang === 'ja') return isGoodJaName(x.name);
    if (lang === 'en') return /[A-Za-z]/.test(x.name) && !CJK_RE.test(x.name) && !KANA_RE.test(x.name);
    return true;
  });
  if (filtered.length === 0) return '';
  filtered.sort((a, b) => {
    const score = (x) => {
      let s = 0;
      if (x.pref) s += 20;
      if (x.short) s += 8;
      if (x.coll) s -= 4;
      if (lang === 'ja' && CJK_RE.test(x.name)) s += 10; // 日语优先汉字名（渋谷区 / 広州市 / 東京都）
      if (lang === 'ja' && /[\u30A0-\u30FF]/.test(x.name)) s += 4; // 外来地名优先片假名而非平假名（バルセロナ 优于 ばるせろな）
      if (lang === 'en' && /^[A-Za-z0-9\s\-'.]+$/.test(x.name)) s += 5;
      if (x.name.length > 28) s -= 10;
      return s;
    };
    return score(b) - score(a) || a.name.length - b.name.length;
  });
  return cleanStr(filtered[0].name);
}

async function loadGeoNamesData(gnDir, eu27Set, log) {
  const allPath = path.join(gnDir, 'allCountries.txt');
  const citiesPath = path.join(gnDir, 'cities15000.txt');
  const altPath = path.join(gnDir, 'alternateNamesV2.txt');
  if (!fs.existsSync(altPath) || (!fs.existsSync(allPath) && !fs.existsSync(citiesPath))) {
    log('未检测到本地 GeoNames 原始文件，跳过 GeoNames 增强（仅使用 Natural Earth + 规则清洗）');
    return null;
  }

  const startedAt = Date.now();
  const wantedIds = new Set();
  const jpRecords = [];   // JP ADM2 / ADM3 / PPLA2 / PPL
  const cnCities = [];    // CN ADM2 / PPLA / PPLA2 / PPL (pop >= 50000)
  const euAdmins = [];    // EU27 ADM1 / ADM2
  const euCities = [];    // EU27 cities15000

  // 1) 扫描 cities15000.txt（仅 8 MB，快速提取 EU 与 CN 热门城市）
  if (fs.existsSync(citiesPath)) {
    const lines = fs.readFileSync(citiesPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line) continue;
      const p = line.split('\t');
      if (p.length < 15) continue;
      const id = p[0];
      const ccRaw = p[8];
      const cc = ccRaw === 'GR' ? 'EL' : ccRaw;
      const pop = Number(p[14]) || 0;
      const lat = Number(p[4]);
      const lon = Number(p[5]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (eu27Set.has(cc)) {
        wantedIds.add(id);
        euCities.push({ id, cc, name: p[1], ascii: p[2], lat, lon, pop, fcode: p[7] });
      } else if (cc === 'CN' && pop >= 50000) {
        wantedIds.add(id);
        cnCities.push({ id, name: p[1], ascii: p[2], lat, lon, pop, fcode: p[7] });
      }
    }
  }

  // 2) 流式扫描 allCountries.txt：提取 JP ADM2/ADM3、CN ADM2、EU27 ADM1/ADM2
  if (fs.existsSync(allPath)) {
    await new Promise((resolve, reject) => {
      const rl = readline.createInterface({ input: fs.createReadStream(allPath), crlfDelay: Infinity });
      rl.on('line', (line) => {
        if (!line) return;
        const p = line.split('\t');
        if (p.length < 15) return;
        const fclass = p[6];
        if (fclass !== 'A') return; // 只要行政区要素，极大减少内存与耗时
        const fcode = p[7];
        const ccRaw = p[8];
        const cc = ccRaw === 'GR' ? 'EL' : ccRaw;
        const id = p[0];
        const lat = Number(p[4]);
        const lon = Number(p[5]);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

        if (cc === 'JP' && (fcode === 'ADM2' || fcode === 'ADM3')) {
          wantedIds.add(id);
          jpRecords.push({ id, name: p[1], ascii: p[2], altNames: p[3], lat, lon, fcode });
        } else if (cc === 'CN' && fcode === 'ADM2') {
          wantedIds.add(id);
          cnCities.push({ id, name: p[1], ascii: p[2], lat, lon, pop: Number(p[14]) || 0, fcode });
        } else if (eu27Set.has(cc) && (fcode === 'ADM1' || fcode === 'ADM2')) {
          wantedIds.add(id);
          euAdmins.push({ id, cc, name: p[1], ascii: p[2], lat, lon, fcode });
        }
      });
      rl.on('close', resolve);
      rl.on('error', reject);
    });
  }

  // 3) 流式扫描 alternateNamesV2.txt：只提取 wantedIds 的 en / ja 别名
  const altById = new Map();
  await new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input: fs.createReadStream(altPath), crlfDelay: Infinity });
    rl.on('line', (line) => {
      const t1 = line.indexOf('\t');
      if (t1 < 0) return;
      const t2 = line.indexOf('\t', t1 + 1);
      if (t2 < 0) return;
      const id = line.slice(t1 + 1, t2);
      if (!wantedIds.has(id)) return;
      const p = line.split('\t');
      const lang = p[2];
      if (lang !== 'en' && lang !== 'ja') return;
      let rec = altById.get(id);
      if (!rec) {
        rec = { en: [], ja: [] };
        altById.set(id, rec);
      }
      rec[lang].push({
        name: p[3],
        pref: p[4] === '1',
        short: p[5] === '1',
        coll: p[6] === '1',
        hist: p[7] === '1',
      });
    });
    rl.on('close', resolve);
    rl.on('error', reject);
  });

  // 回填 en / ja 到各记录
  const attachNames = (list) => {
    for (const r of list) {
      const alt = altById.get(r.id);
      r.en = (alt && pickBestAlt(alt.en, 'en')) || r.ascii || r.name;
      r.ja = (alt && pickBestAlt(alt.ja, 'ja')) || '';
    }
  };
  attachNames(jpRecords);
  attachNames(cnCities);
  attachNames(euAdmins);
  attachNames(euCities);

  log(
    `GeoNames 离线增强索引加载完成（${((Date.now() - startedAt) / 1000).toFixed(1)}s）：` +
      `JP=${jpRecords.length}, CN=${cnCities.length}, EU_ADM=${euAdmins.length}, EU_CITY=${euCities.length}`,
  );
  return { jpRecords, cnCities, euAdmins, euCities };
}

function sqDistDeg(lon1, lat1, lon2, lat2) {
  const cos = Math.cos(((lat1 + lat2) * Math.PI) / 360);
  const dx = (lon1 - lon2) * cos;
  const dy = lat1 - lat2;
  return dx * dx + dy * dy;
}

/* ------------------------------------------------------------------ */
/* 创建统一增强器                                                       */
/* ------------------------------------------------------------------ */

async function createI18nEnricher({ srcDir, gnDir, eu27, log }) {
  const ne1Path = path.join(srcDir, 'ne1_10m.geojson');
  const ne1ByCountry = fs.existsSync(ne1Path) ? loadNeAdmin1ByCountry(ne1Path) : new Map();
  const jpKrTablePath = path.join(__dirname, '..', 'data', 'jp-kr-admin2-i18n.json');
  let jpKrTable = null;
  if (fs.existsSync(jpKrTablePath)) {
    jpKrTable = io.readJson(jpKrTablePath);
  } else {
    const warnMsg = `未找到 ${jpKrTablePath}，日韩 admin2 多语言增强将降级跳过（产物将缺少日韩部分中/日/韩译名）`;
    if (typeof log === 'function') log(`警告：${warnMsg}`);
    else console.warn(`[reverse-build] 警告：${warnMsg}`);
  }
  const eu27Set = new Set(eu27);
  const gn = gnDir ? await loadGeoNamesData(gnDir, eu27Set, log) : null;

  // 按国家分组 EU GeoNames 记录
  const euAdminsByCc = new Map();
  const euCitiesByCc = new Map();
  if (gn) {
    for (const r of gn.euAdmins) {
      let arr = euAdminsByCc.get(r.cc);
      if (!arr) { arr = []; euAdminsByCc.set(r.cc, arr); }
      arr.push(r);
    }
    for (const r of gn.euCities) {
      let arr = euCitiesByCc.get(r.cc);
      if (!arr) { arr = []; euCitiesByCc.set(r.cc, arr); }
      arr.push(r);
    }
  }

  /** P1: 补齐 CN:admin2 的干净 en 与 ja */
  function enrichCnAdmin2(features) {
    let enFixed = 0;
    let jaAdded = 0;
    const cnRecords = gn ? gn.cnCities : [];
    for (const f of features) {
      const zh = f.names.zh || f.names.local || '';
      if (!zh) continue;
      // 1) 干净的英文名
      const cleanEn = cleanCnAdmin2En(zh);
      if (cleanEn && cleanEn !== f.names.en) {
        f.names.en = cleanEn;
        enFixed += 1;
      }
      // 2) 从 GeoNames 匹配 ja 名（优先 ADM2，其次人口最大城市，空间落在多边形内或 0.35° 内）
      if (cnRecords.length > 0 && !f.names.ja) {
        const rp = geo.representativePoint(f.polygons);
        const bb = geo.bboxOfRings(f.polygons[0]);
        let best = null;
        let bestScore = -1e9;
        for (const r of cnRecords) {
          if (!r.ja) continue;
          const d2 = sqDistDeg(rp[0], rp[1], r.lon, r.lat);
          if (d2 > 0.25) continue; // > ~55km
          let score = -d2 * 500;
          if (r.fcode === 'ADM2') score += 60;
          if (normKey(r.en) === normKey(f.names.en) || normKey(r.ascii) === normKey(f.names.en)) score += 120;
          if (r.lon >= bb[0] && r.lon <= bb[2] && r.lat >= bb[1] && r.lat <= bb[3]) score += 30;
          if (score > bestScore) {
            bestScore = score;
            best = r;
          }
        }
        if (best && bestScore > 20) {
          f.names.ja = best.ja;
          jaAdded += 1;
        }
      }
    }
    log(`CN admin2 i18n 增强：en 规范化=${enFixed}/${features.length}, ja 补齐=${jaAdded}/${features.length}`);
  }

  /** P2+: 补齐 JP:admin2（1,718 市区町村）的日文汉字 ja 与简体中文 zh */
  function enrichJpAdmin2(features) {
    let jaMatched = 0;
    let zhMatched = 0;
    const jpOverrides = (jpKrTable && jpKrTable.jpOverrides) || {};
    for (const f of features) {
      const ov = jpOverrides[f.code];
      if (ov) {
        if (ov.ja) {
          f.names.ja = ov.ja;
          f.names.local = ov.ja;
        }
        if (ov.zh) f.names.zh = ov.zh;
      }
      if (!f.names.ja && gn && gn.jpRecords.length > 0) {
        const enRaw = f.names.en || '';
        if (enRaw) {
          const key = normKey(enRaw.replace(/\s+(City|Ward|Town|Village|Shi|Ku|Cho|Machi|Mura|Son)$/i, ''));
          const rp = geo.representativePoint(f.polygons);
          let best = null;
          let bestScore = -1e9;
          for (const r of gn.jpRecords) {
            if (!r.ja) continue;
            const d2 = sqDistDeg(rp[0], rp[1], r.lon, r.lat);
            if (d2 > 0.16) continue;
            const rBase = normKey(r.ascii.replace(/[\s\-]+(shi|ku|cho|machi|mura|son|gun|city|ward|town|village)$/i, ''));
            const nameExact = key && (rBase === key || normKey(r.ascii) === key);
            if (!nameExact && d2 > 0.0064) continue;
            let score = -d2 * 2000;
            if (nameExact) score += 200;
            if (r.fcode === 'ADM2') score += 40;
            if (/[市区町村]$/.test(r.ja)) score += 30;
            if (score > bestScore) {
              bestScore = score;
              best = r;
            }
          }
          if (best && bestScore > 30) {
            f.names.ja = best.ja;
            f.names.local = best.ja;
          }
        }
      }
      if (!f.names.zh && f.names.ja && CJK_RE.test(f.names.ja) && !KANA_RE.test(f.names.ja)) {
        f.names.zh = jpKanjiToZh(f.names.ja);
      }
      if (f.names.ja) jaMatched += 1;
      if (f.names.zh) zhMatched += 1;
    }
    log(
      `JP admin2 多语言补齐：ja=${jaMatched}/${features.length} (${((jaMatched / features.length) * 100).toFixed(1)}%), ` +
        `zh=${zhMatched}/${features.length} (${((zhMatched / features.length) * 100).toFixed(1)}%)`,
    );
  }

  /** P2+: 补齐 KR:admin2（228 市郡区）的简体中文 zh、韩文谚文 ko 与日文 ja */
  function enrichKrAdmin2(features) {
    const krMap = (jpKrTable && jpKrTable.kr) || {};
    let zhMatched = 0;
    let koMatched = 0;
    let jaMatched = 0;
    for (const f of features) {
      const rec = krMap[f.code];
      if (!rec) continue;
      if (rec.zh) { f.names.zh = rec.zh; zhMatched += 1; }
      if (rec.ko) { f.names.ko = rec.ko; f.names.local = rec.ko; koMatched += 1; }
      if (rec.ja) { f.names.ja = rec.ja; jaMatched += 1; }
    }
    log(`KR admin2 多语言补齐：zh=${zhMatched}/${features.length}, ko=${koMatched}/${features.length}, ja=${jaMatched}/${features.length}`);
  }

  /** P1 & P3: 补齐 EU admin1 / admin2 / admin3 的 en 与 ja，并清洗冗余后缀/非拉丁转写 */
  function enrichEuLevel(cc, level, features) {
    const neEntry = ne1ByCountry.get(cc);
    const gnAdmins = euAdminsByCc.get(cc) || [];
    const gnCities = euCitiesByCc.get(cc) || [];

    if (level === 'admin1' || level === 'admin2') {
      let enCount = 0;
      let jaCount = 0;
      for (const f of features) {
        const local = f.names.local || f.names.en || '';
        const cleaned = cleanEuNameForEn(local, cc);
        if (cleaned && cleaned !== local) f.names.en = cleaned;
        const rp = geo.representativePoint(f.polygons);
        const localKey = normKey(cleaned || local);

        // 1) 先用 GeoNames ADM1/ADM2 按名称+空间匹配
        let bestGn = null;
        let bestGnScore = -1e9;
        for (const r of gnAdmins) {
          const d2 = sqDistDeg(rp[0], rp[1], r.lon, r.lat);
          if (d2 > 1.0) continue;
          const exactName = localKey && (normKey(r.ascii) === localKey || normKey(r.en) === localKey || normKey(r.name) === localKey);
          if (!exactName && d2 > 0.04) continue;
          let score = -d2 * 100 + (exactName ? 150 : 0);
          if (level === 'admin1' && r.fcode === 'ADM1') score += 40;
          if (level === 'admin2' && r.fcode === 'ADM2') score += 40;
          if (score > bestGnScore) { bestGnScore = score; bestGn = r; }
        }
        if (bestGn && bestGnScore > 30) {
          if (bestGn.en && /[A-Za-z]/.test(bestGn.en)) f.names.en = cleanEuNameForEn(bestGn.en, cc) || bestGn.en;
          if (bestGn.ja) f.names.ja = bestGn.ja;
        }

        // 2) 若仍缺 ja 或 en，用 Natural Earth 10m admin1 空间匹配兜底（仅当名称相近或同级，避免把省名误贴到小县）
        if (neEntry && (!f.names.ja || !f.names.en)) {
          const hit = neEntry.index.findContaining(rp[0], rp[1]);
          if (hit) {
            const neKey = normKey(hit.en || hit.name);
            const sameOrAdmin1 = (level === 'admin1' && neEntry.list.length <= features.length * 1.5)
              || (localKey && neKey && (localKey.includes(neKey) || neKey.includes(localKey)));
            if (sameOrAdmin1) {
              if (!f.names.en && hit.en) f.names.en = hit.en;
              if (!f.names.ja && hit.ja) f.names.ja = hit.ja;
            }
          }
        }
        if (f.names.en) enCount += 1;
        if (f.names.ja) jaCount += 1;
      }
      return { enCount, jaCount };
    }

    if (level === 'admin3') {
      // 1) 清洗所有 LAU 的德语冗余后缀 / 希腊与西里尔拉丁转写
      for (const f of features) {
        const local = f.names.local || '';
        const cleaned = cleanEuNameForEn(local, cc);
        if (cleaned && cleaned !== local) {
          f.names.en = cleaned;
        }
      }
      // 2) 用 cities15000 空间包含匹配，为欧洲主要城市补齐 en 与 ja（如 Paris→パリ, Roma→Rome/ローマ, München→Munich/ミュンヘン）
      if (gnCities.length > 0 && features.length > 0) {
        const lauIndex = createSpatialIndex(features);
        // 按人口降序，每个 LAU 只采纳人口最大的核心城市名
        const sortedCities = gnCities.slice().sort((a, b) => b.pop - a.pop);
        const enriched = new Set();
        for (const c of sortedCities) {
          const hit = lauIndex.findContaining(c.lon, c.lat);
          if (!hit || enriched.has(hit.code)) continue;
          // 确认城市名与 LAU 名相符，或该城市人口 >= 80,000（避免大区里的飞地小镇被误命名）
          const lauKey = normKey(hit.names.en || hit.names.local);
          const cityKey = normKey(c.ascii || c.en);
          const nameClose = lauKey && cityKey && (lauKey === cityKey || lauKey.includes(cityKey) || cityKey.includes(lauKey));
          if (!nameClose && c.pop < 80000) continue;
          enriched.add(hit.code);
          if (c.en && /[A-Za-z]/.test(c.en)) hit.names.en = c.en;
          if (c.ja) hit.names.ja = c.ja;
        }
      }
    }
    return { enCount: 0, jaCount: 0 };
  }

  return {
    enrichCnAdmin2,
    enrichJpAdmin2,
    enrichKrAdmin2,
    enrichEuLevel,
  };
}

module.exports = {
  createI18nEnricher,
  cleanCnAdmin2En,
  cleanEuNameForEn,
  transliterateNonLatin,
};
