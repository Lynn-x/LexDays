// 旅行地图的纯地理部分：WGS84 椭球 Albers 等积圆锥投影 + 城市坐标联想词典。
// 词典每一项只有 { name, aliases, lat, lon }，不设国家、地区一类的归属字段（一个中国原则；台湾省城市与大陆城市同列）。
// 投影参数与 travel-basemap.ts 的离线海岸线一致：标准纬线 25°N / 47°N，中央经线 105°E，原点纬度 35°N，单位千米，y 轴向下。

export interface GeoPlace { name: string; aliases: string[]; lat: number; lon: number }

const A = 6378.137, F = 1 / 298.257223563, E2 = 2 * F - F * F, E = Math.sqrt(E2);
const RAD = Math.PI / 180;
const m = (phi: number) => Math.cos(phi) / Math.sqrt(1 - E2 * Math.sin(phi) ** 2);
const q = (phi: number) => {
	const s = Math.sin(phi);
	return (1 - E2) * (s / (1 - E2 * s * s) - (1 / (2 * E)) * Math.log((1 - E * s) / (1 + E * s)));
};
const PHI1 = 25 * RAD, PHI2 = 47 * RAD, PHI0 = 35 * RAD, LAM0 = 105 * RAD;
const M1 = m(PHI1), M2 = m(PHI2), Q1 = q(PHI1), Q2 = q(PHI2);
const N = (M1 * M1 - M2 * M2) / (Q2 - Q1), C = M1 * M1 + N * Q1;
const RHO0 = A * Math.sqrt(C - N * q(PHI0)) / N;

/** 经纬度 → 底图坐标（千米，x 向东，y 向南） */
export function project(lat: number, lon: number): [number, number] {
	let dl = lon * RAD - LAM0;
	if (dl > Math.PI) dl -= 2 * Math.PI;
	if (dl < -Math.PI) dl += 2 * Math.PI;
	const rho = A * Math.sqrt(Math.max(0, C - N * q(lat * RAD))) / N, theta = N * dl;
	return [rho * Math.sin(theta), -(RHO0 - rho * Math.cos(theta))];
}

/** 中国陆地与岛屿（含台湾岛、海南岛）的经纬度外接框：西、南、东、北 */
export const CHINA_ENVELOPE: [number, number, number, number] = [73.5, 18, 135.2, 53.8];

/** 外接框投影后的范围；圆锥投影的南北极值出现在中央经线和两侧，所以三条经线都要取 */
export function projectedBounds(points: readonly [number, number][]): [number, number, number, number] {
	const [w, s, e, n] = CHINA_ENVELOPE;
	const all: [number, number][] = [];
	for (const lon of [w, 105, e]) for (const lat of [s, n]) all.push(project(lat, lon));
	for (const [lat, lon] of points) all.push(project(lat, lon));
	const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
	return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// name, lat, lon, 别名（用 / 分隔）
const RAW: [string, number, number, string?][] = [
	['北京', 39.90, 116.40, 'Beijing'], ['上海', 31.23, 121.47, 'Shanghai'], ['天津', 39.13, 117.20, 'Tianjin'], ['重庆', 29.56, 106.55, 'Chongqing'],
	['哈尔滨', 45.80, 126.53, 'Harbin'], ['长春', 43.82, 125.32, 'Changchun'], ['沈阳', 41.80, 123.43, 'Shenyang'], ['大连', 38.91, 121.61, 'Dalian'],
	['呼和浩特', 40.84, 111.75, 'Hohhot'], ['石家庄', 38.04, 114.51, 'Shijiazhuang'], ['太原', 37.87, 112.55, 'Taiyuan'], ['平遥', 37.19, 112.18, 'Pingyao'],
	['济南', 36.65, 117.12, 'Jinan'], ['青岛', 36.07, 120.38, 'Qingdao'], ['烟台', 37.46, 121.45, 'Yantai'], ['威海', 37.51, 122.12, 'Weihai'], ['泰安', 36.19, 117.09, '泰山/Tai\'an'],
	['郑州', 34.75, 113.62, 'Zhengzhou'], ['洛阳', 34.62, 112.45, 'Luoyang'], ['开封', 34.80, 114.31, 'Kaifeng'],
	['西安', 34.34, 108.94, 'Xi\'an/Xian'], ['兰州', 36.06, 103.83, 'Lanzhou'], ['敦煌', 40.14, 94.66, 'Dunhuang'], ['张掖', 38.93, 100.45, 'Zhangye'], ['嘉峪关', 39.77, 98.29, 'Jiayuguan'],
	['西宁', 36.62, 101.78, 'Xining'], ['青海湖', 36.89, 100.20, 'Qinghai Lake'], ['银川', 38.49, 106.23, 'Yinchuan'],
	['乌鲁木齐', 43.83, 87.62, 'Urumqi'], ['喀什', 39.47, 75.99, 'Kashgar'], ['伊犁', 43.92, 81.32, '伊宁/Yining'], ['吐鲁番', 42.95, 89.19, 'Turpan'],
	['阿勒泰', 47.84, 88.14, 'Altay'], ['禾木', 48.57, 87.42, 'Hemu'], ['喀纳斯', 48.70, 87.03, 'Kanas'], ['赛里木湖', 44.60, 81.20, 'Sayram Lake'],
	['拉萨', 29.65, 91.13, 'Lhasa'], ['林芝', 29.65, 94.36, 'Nyingchi'], ['日喀则', 29.27, 88.88, 'Shigatse'], ['纳木错', 30.73, 90.60, 'Namtso'],
	['成都', 30.57, 104.07, 'Chengdu'], ['九寨沟', 33.26, 103.92, 'Jiuzhaigou'], ['乐山', 29.55, 103.77, 'Leshan'], ['峨眉山', 29.60, 103.48, 'Emei'], ['稻城', 29.04, 100.30, '稻城亚丁/Daocheng'], ['康定', 30.05, 101.96, 'Kangding'],
	['贵阳', 26.65, 106.63, 'Guiyang'], ['遵义', 27.73, 106.93, 'Zunyi'], ['荔波', 25.41, 107.88, 'Libo'], ['黔东南', 26.58, 107.98, '凯里/西江/Kaili'],
	['昆明', 25.04, 102.71, 'Kunming'], ['大理', 25.61, 100.27, '洱海/Dali'], ['丽江', 26.87, 100.23, 'Lijiang'], ['香格里拉', 27.83, 99.71, 'Shangri-La'], ['西双版纳', 22.01, 100.80, '景洪/Xishuangbanna'], ['腾冲', 25.02, 98.49, 'Tengchong'],
	['南宁', 22.82, 108.32, 'Nanning'], ['桂林', 25.27, 110.29, 'Guilin'], ['阳朔', 24.78, 110.50, 'Yangshuo'], ['北海', 21.48, 109.12, 'Beihai'],
	['广州', 23.13, 113.26, 'Guangzhou'], ['深圳', 22.54, 114.06, 'Shenzhen'], ['珠海', 22.27, 113.58, 'Zhuhai'], ['汕头', 23.35, 116.68, 'Shantou'], ['潮州', 23.66, 116.62, 'Chaozhou'], ['佛山', 23.02, 113.12, 'Foshan'],
	['香港', 22.32, 114.17, 'Hong Kong'], ['澳门', 22.20, 113.54, 'Macau/Macao'],
	['海口', 20.04, 110.20, 'Haikou'], ['三亚', 18.25, 109.51, 'Sanya'], ['万宁', 18.80, 110.39, 'Wanning'],
	['长沙', 28.23, 112.94, 'Changsha'], ['张家界', 29.12, 110.48, 'Zhangjiajie'], ['凤凰', 27.95, 109.60, '凤凰古城/Fenghuang'],
	['武汉', 30.59, 114.31, 'Wuhan'], ['宜昌', 30.69, 111.29, 'Yichang'], ['恩施', 30.27, 109.49, 'Enshi'],
	['南昌', 28.68, 115.86, 'Nanchang'], ['景德镇', 29.27, 117.18, 'Jingdezhen'], ['婺源', 29.25, 117.86, 'Wuyuan'], ['庐山', 29.56, 115.98, '九江/Lushan'],
	['合肥', 31.82, 117.23, 'Hefei'], ['黄山', 30.13, 118.17, 'Huangshan'], ['宏村', 30.00, 117.99, 'Hongcun'],
	['南京', 32.06, 118.80, 'Nanjing'], ['苏州', 31.30, 120.62, 'Suzhou'], ['无锡', 31.49, 120.31, 'Wuxi'], ['扬州', 32.39, 119.41, 'Yangzhou'], ['常州', 31.81, 119.97, 'Changzhou'],
	['杭州', 30.27, 120.16, 'Hangzhou'], ['宁波', 29.87, 121.54, 'Ningbo'], ['绍兴', 30.00, 120.58, 'Shaoxing'], ['乌镇', 30.75, 120.49, 'Wuzhen'], ['舟山', 30.02, 122.21, '普陀山/Zhoushan'], ['千岛湖', 29.61, 119.04, 'Qiandao Lake'],
	['福州', 26.07, 119.30, 'Fuzhou'], ['厦门', 24.48, 118.09, '鼓浪屿/Xiamen'], ['泉州', 24.87, 118.68, 'Quanzhou'], ['武夷山', 27.76, 118.04, 'Wuyishan'], ['平潭', 25.50, 119.79, 'Pingtan'],
	['台北', 25.03, 121.57, '中国台北/Taipei'], ['新北', 25.01, 121.47, 'New Taipei'], ['基隆', 25.13, 121.74, 'Keelung'], ['桃园', 24.99, 121.30, 'Taoyuan'], ['新竹', 24.81, 120.97, 'Hsinchu'],
	['台中', 24.15, 120.67, 'Taichung'], ['台南', 22.99, 120.21, 'Tainan'], ['高雄', 22.63, 120.30, 'Kaohsiung'], ['花莲', 23.99, 121.60, 'Hualien'], ['台东', 22.76, 121.14, 'Taitung'],
	['垦丁', 21.95, 120.80, '恒春/Kenting'], ['日月潭', 23.86, 120.92, 'Sun Moon Lake'], ['阿里山', 23.51, 120.80, 'Alishan'], ['九份', 25.11, 121.84, 'Jiufen'], ['宜兰', 24.75, 121.75, 'Yilan'], ['澎湖', 23.57, 119.58, '马公/Penghu'], ['金门', 24.43, 118.32, 'Kinmen'],
	['漠河', 52.97, 122.54, 'Mohe'], ['呼伦贝尔', 49.21, 119.77, '海拉尔/Hulunbuir'], ['长白山', 42.01, 128.06, 'Changbai'], ['承德', 40.95, 117.96, 'Chengde'], ['秦皇岛', 39.94, 119.60, '北戴河/Qinhuangdao'],
	['东京', 35.68, 139.69, 'Tokyo'], ['京都', 35.01, 135.77, 'Kyoto'], ['大阪', 34.69, 135.50, 'Osaka'], ['奈良', 34.69, 135.80, 'Nara'], ['札幌', 43.06, 141.35, 'Sapporo'], ['冲绳', 26.21, 127.68, '那霸/Okinawa'], ['福冈', 33.59, 130.40, 'Fukuoka'],
	['首尔', 37.57, 126.98, 'Seoul'], ['釜山', 35.18, 129.08, 'Busan'], ['济州岛', 33.50, 126.53, 'Jeju'],
	['曼谷', 13.76, 100.50, 'Bangkok'], ['清迈', 18.79, 98.98, 'Chiang Mai'], ['普吉岛', 7.88, 98.39, 'Phuket'], ['新加坡', 1.35, 103.82, 'Singapore'], ['吉隆坡', 3.14, 101.69, 'Kuala Lumpur'],
	['河内', 21.03, 105.85, 'Hanoi'], ['胡志明市', 10.82, 106.63, 'Ho Chi Minh City'], ['岘港', 16.05, 108.22, 'Da Nang'], ['暹粒', 13.36, 103.86, '吴哥/Siem Reap'], ['巴厘岛', -8.34, 115.09, 'Bali'], ['马尼拉', 14.60, 120.98, 'Manila'],
];

export const CITIES: GeoPlace[] = RAW.map(([name, lat, lon, alias]) => ({ name, lat, lon, aliases: alias ? alias.split('/') : [] }));

const norm = (s: string) => s.trim().toLowerCase().replace(/[市县区]$/, '');

/** 按名字或别名找城市；找不到返回 undefined */
export function findCity(name: string): GeoPlace | undefined {
	const key = norm(name);
	if (!key) return undefined;
	return CITIES.find((c) => norm(c.name) === key || c.aliases.some((a) => norm(a) === key));
}

/** 输入联想：名字或别名以输入开头的排前面，包含的排后面 */
export function suggestCities(query: string, limit = 8): GeoPlace[] {
	const key = norm(query);
	if (!key) return CITIES.slice(0, limit);
	const hit = (c: GeoPlace, f: (s: string) => boolean) => f(norm(c.name)) || c.aliases.some((a) => f(norm(a)));
	const head = CITIES.filter((c) => hit(c, (s) => s.startsWith(key)));
	const rest = CITIES.filter((c) => !head.includes(c) && hit(c, (s) => s.includes(key)));
	return [...head, ...rest].slice(0, limit);
}

export interface PlaceCluster { name: string; x: number; y: number; members: string[] }

/** 同一趟里屏幕距离不到 minGap（像素）的相邻城市合成一个点：按行程顺序，只和上一个点比 */
export function clusterPlaces(points: readonly { name: string; x: number; y: number }[], minGap = 14): PlaceCluster[] {
	const out: PlaceCluster[] = [];
	for (const p of points) {
		const prev = out.at(-1);
		if (prev && Math.hypot(prev.x - p.x, prev.y - p.y) < minGap) prev.members.push(p.name);
		else out.push({ name: p.name, x: p.x, y: p.y, members: [p.name] });
	}
	return out;
}

/** 「36.07, 120.38」或 [36.07, 120.38] → [纬度, 经度]；越界或写反的不认 */
export function parseLatLon(value: unknown): [number, number] | undefined {
	let pair: unknown[] | undefined;
	if (Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'number' || typeof v === 'string')) pair = value;
	else if (typeof value === 'string') pair = value.split(/[,，\s]+/).filter(Boolean);
	if (!pair || pair.length !== 2) return undefined;
	const [lat, lon] = pair.map(Number) as [number, number];
	return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lat, lon] : undefined;
}
