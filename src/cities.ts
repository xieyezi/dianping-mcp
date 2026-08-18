import type { City } from "./types.js";

const CITY_ENTRIES: Array<[number, string, ...string[]]> = [
  [1, "上海", "上海市", "shanghai"],
  [2, "北京", "北京市", "beijing"],
  [3, "杭州", "杭州市", "hangzhou"],
  [4, "广州", "广州市", "guangzhou"],
  [5, "南京", "南京市", "nanjing"],
  [6, "苏州", "苏州市", "suzhou"],
  [7, "深圳", "深圳市", "shenzhen"],
  [8, "成都", "成都市", "chengdu"],
  [9, "重庆", "重庆市", "chongqing"],
  [10, "天津", "天津市", "tianjin"],
  [11, "宁波", "宁波市", "ningbo"],
  [12, "扬州", "扬州市", "yangzhou"],
  [13, "无锡", "无锡市", "wuxi"],
  [14, "福州", "福州市", "fuzhou"],
  [15, "厦门", "厦门市", "xiamen"],
  [16, "武汉", "武汉市", "wuhan"],
  [17, "西安", "西安市", "xian", "xi'an"],
  [18, "沈阳", "沈阳市", "shenyang"],
  [19, "大连", "大连市", "dalian"],
  [20, "长沙", "长沙市", "changsha"],
  [21, "青岛", "青岛市", "qingdao"],
  [22, "济南", "济南市", "jinan"],
];

const CITY_LOOKUP = new Map<string, City>();

for (const [id, name, ...aliases] of CITY_ENTRIES) {
  const city = { id, name };
  CITY_LOOKUP.set(String(id), city);
  CITY_LOOKUP.set(name.toLowerCase(), city);
  for (const alias of aliases) {
    CITY_LOOKUP.set(alias.toLowerCase(), city);
  }
}

export function resolveCity(value: string): City {
  const normalized = value.trim().toLowerCase();
  const city = CITY_LOOKUP.get(normalized);
  if (city) {
    return city;
  }

  if (/^[1-9]\d*$/.test(normalized)) {
    return { id: Number(normalized), name: `城市 ${normalized}` };
  }

  const supported = CITY_ENTRIES.map(([, name]) => name).join("、");
  throw new Error(`不支持城市“${value}”。可传入大众点评城市 ID，或使用：${supported}`);
}

export function buildSearchUrl(cityId: number, keyword: string, page: number): string {
  const base = `https://www.dianping.com/search/keyword/${cityId}/0_${encodeURIComponent(keyword)}`;
  return page === 1 ? base : `${base}/p${page}`;
}
