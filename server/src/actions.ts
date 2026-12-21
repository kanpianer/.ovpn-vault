// ovpn 节点库 — VPN Gate 日本/美国 .ovpn 节点的下载、存活验证与失效清理。
//
// 数据源: https://www.vpngate.net/api/iphone/ (HTTPS 在本运行时会被重置,
// 同主机 HTTP 可用, 所以先试 HTTPS 再回退 HTTP)。
// 存活验证: 运行时直连 TCP/UDP 是关的, 所以 TCP 节点用 check-host.net 的
// 多检测点 TCP 连接检查 (真实连到 .ovpn 里的 remote 端口); UDP 节点无法
// 用通用探针验证 (OpenVPN 不回垃圾包), 以「仍在 VPN Gate 最新名单里」为准,
// 界面上标明验证方式。检测服务本身出问题时结论为「无结果」, 绝不算失效。

import {
defineAction,
refreshData,
refreshStatus,
refreshStatusSchema,
z,
type ActionsModule,
type Ctx,
} from "@hatch/space-sdk";
import { asc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";

const DAILY_KEY = "vpngate-daily";
const MIN_SPEED_BPS = 30_000_000;
const COUNTRIES = new Set(["Japan", "United States"]);

type NodeRow = typeof schema.nodes.$inferSelect;

const nodeSchema = z.object({
  id: z.number(),
  hostname: z.string(),
  ip: z.string(),
  score: z.number(),
  ping: z.number(),
  speedBps: z.number(),
  countryLong: z.string(),
  countryShort: z.string(),
  numSessions: z.number(),
  uptimeMs: z.number(),
  totalUsers: z.number(),
  totalTraffic: z.number(),
  logType: z.string(),
  operator: z.string(),
  message: z.string(),
  proto: z.enum(["tcp", "udp", "other"]),
  remoteHost: z.string(),
  port: z.number(),
  prefix: z.enum(["public", "vpn", "other"]),
  status: z.enum(["active", "expired"]),
  firstSeenAt: z.string(),
  lastSeenAt: z.string(),
  expiredAt: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  lastCheckOk: z.boolean().nullable(),
  checkMethod: z.enum(["tcp", "list"]).nullable(),
  checkDetail: z.string(),
  connectMs: z.number().nullable(),
  failCount: z.number(),
  // IP 定位估算: 美国州 / 日本都道府县 + 城市, 空字符串 = 未知。
  region: z.string(),
  city: z.string(),
  geoAt: z.string().nullable(),
  // 服务端 blob 的真实文件链接。iOS WebView 会拦页面里临时拼的 blob: 下载,
  // 真实 URL 的 <a> 才能被系统接走下载/打开。配置本身是 VPN Gate 公开数据,
  // blob 存 public, 这样链接在 Safari 里打开也不需要登录态。
  downloadUrl: z.string(),
  // 下载文件名, 见 ovpnFilename。
  filename: z.string(),
});

const summarySchema = z.object({
  at: z.string(),
  text: z.string(),
});

// 下载文件名格式: 国别_地区缩写_P/V/O_IP地址.ovpn, 如 US_CA_V_76.88.245.7.ovpn、
// JP_TKY_P_219.100.37.96.ovpn。美国用两字母州缩写, 日本用三字母都道府县
// 英文缩写 (下表 47 个固定映射, 不撞码), 定位查不到地区用 UNK 占位。
// 国别用 CountryShort 大写; hostname 以 public 开头 P、vpn 开头 V、其他 O。
// 单个下载、压缩包内文件、系统分享、下载链接明文最后一段都用它。
type NamedNode = {
  countryShort: string;
  prefix: "public" | "vpn" | "other";
  ip: string;
  region: string;
  regionCode: string;
  geoIp: string;
};

function ovpnFilename(row: NamedNode): string {
  const country = row.countryShort.toUpperCase().replace(/[^A-Z]/g, "") || "XX";
  const kind = row.prefix === "public" ? "P" : row.prefix === "vpn" ? "V" : "O";
  const ip = row.ip.trim().replace(/[^\w.]+/g, "-") || "unknown";
  return `${country}_${regionAbbrev(country, row)}_${kind}_${ip}.ovpn`;
}

// 日本 47 都道府县: [ip-api ISO 数字码, 三字母缩写, 英文名, 中文名...]
const JP_PREFECTURES: [string, string, string, ...string[]][] = [
  ["01", "HOK", "Hokkaido", "北海道"], ["02", "AOM", "Aomori", "青森"],
  ["03", "IWT", "Iwate", "岩手"], ["04", "MYG", "Miyagi", "宫城", "宮城"],
  ["05", "AKT", "Akita", "秋田"], ["06", "YGT", "Yamagata", "山形"],
  ["07", "FKS", "Fukushima", "福岛", "福島"], ["08", "IBK", "Ibaraki", "茨城"],
  ["09", "TCG", "Tochigi", "栃木", "櫪木"], ["10", "GNM", "Gunma", "群马", "群馬"],
  ["11", "STM", "Saitama", "埼玉"], ["12", "CHB", "Chiba", "千叶", "千葉"],
  ["13", "TKY", "Tokyo", "东京", "東京"], ["14", "KNG", "Kanagawa", "神奈川"],
  ["15", "NGT", "Niigata", "新潟"], ["16", "TYM", "Toyama", "富山"],
  ["17", "ISK", "Ishikawa", "石川"], ["18", "FKI", "Fukui", "福井"],
  ["19", "YMN", "Yamanashi", "山梨"], ["20", "NGN", "Nagano", "长野", "長野"],
  ["21", "GFU", "Gifu", "岐阜"], ["22", "SZK", "Shizuoka", "静冈", "靜岡"],
  ["23", "AIC", "Aichi", "爱知", "愛知"], ["24", "MIE", "Mie", "三重"],
  ["25", "SHG", "Shiga", "滋贺", "滋賀"], ["26", "KYT", "Kyoto", "京都"],
  ["27", "OSK", "Osaka", "大阪"], ["28", "HYG", "Hyogo", "兵库", "兵庫"],
  ["29", "NRA", "Nara", "奈良"], ["30", "WKY", "Wakayama", "和歌山"],
  ["31", "TTR", "Tottori", "鸟取", "鳥取"], ["32", "SMN", "Shimane", "岛根", "島根"],
  ["33", "OKY", "Okayama", "冈山", "岡山"], ["34", "HRS", "Hiroshima", "广岛", "廣島"],
  ["35", "YGC", "Yamaguchi", "山口"], ["36", "TKS", "Tokushima", "德岛", "德島"],
  ["37", "KGW", "Kagawa", "香川"], ["38", "EHM", "Ehime", "爱媛", "愛媛"],
  ["39", "KCH", "Kochi", "高知"], ["40", "FKO", "Fukuoka", "福冈", "福岡"],
  ["41", "SGA", "Saga", "佐贺", "佐賀"], ["42", "NGS", "Nagasaki", "长崎", "長崎"],
  ["43", "KMM", "Kumamoto", "熊本"], ["44", "OIT", "Oita", "大分"],
  ["45", "MYZ", "Miyazaki", "宫崎", "宮崎"], ["46", "KGS", "Kagoshima", "鹿儿岛", "鹿兒島"],
  ["47", "OKN", "Okinawa", "冲绳", "沖繩"],
];

// 美国州/特区/属地: [两字母缩写, 英文名, 中文名...]。ip-api 中文名不固定
// (加州而非加利福尼亚州), 所以代码优先, 名字只作补码前的兜底。
const US_STATES: [string, string, ...string[]][] = [
  ["AL", "Alabama", "阿拉巴马"], ["AK", "Alaska", "阿拉斯加"],
  ["AZ", "Arizona", "亚利桑那", "亞利桑那"], ["AR", "Arkansas", "阿肯色"],
  ["CA", "California", "加利福尼亚", "加利福尼亞", "加州"], ["CO", "Colorado", "科罗拉多", "科羅拉多"],
  ["CT", "Connecticut", "康涅狄格", "康乃狄克"], ["DE", "Delaware", "特拉华", "特拉華"],
  ["DC", "District of Columbia", "哥伦比亚特区", "哥倫比亞特區", "华盛顿特区", "華盛頓特區"],
  ["FL", "Florida", "佛罗里达", "佛羅里達"], ["GA", "Georgia", "佐治亚", "佐治亞", "乔治亚", "喬治亞"],
  ["HI", "Hawaii", "夏威夷"], ["ID", "Idaho", "爱达荷", "愛達荷"],
  ["IL", "Illinois", "伊利诺伊", "伊利諾伊"], ["IN", "Indiana", "印第安纳", "印第安納"],
  ["IA", "Iowa", "艾奥瓦", "艾奧瓦", "爱荷华", "愛荷華"], ["KS", "Kansas", "堪萨斯", "堪薩斯"],
  ["KY", "Kentucky", "肯塔基"], ["LA", "Louisiana", "路易斯安那", "路易斯安納"],
  ["ME", "Maine", "缅因", "緬因"], ["MD", "Maryland", "马里兰", "馬里蘭"],
  ["MA", "Massachusetts", "马萨诸塞", "馬薩諸塞", "麻萨诸塞"], ["MI", "Michigan", "密歇根"],
  ["MN", "Minnesota", "明尼苏达", "明尼蘇達"], ["MS", "Mississippi", "密西西比"],
  ["MO", "Missouri", "密苏里", "密蘇里"], ["MT", "Montana", "蒙大拿", "蒙大拿州", "蒙塔纳"],
  ["NE", "Nebraska", "内布拉斯加", "內布拉斯加"], ["NV", "Nevada", "内华达", "內華達"],
  ["NH", "New Hampshire", "新罕布什尔", "新罕布什爾"], ["NJ", "New Jersey", "新泽西", "新澤西"],
  ["NM", "New Mexico", "新墨西哥"], ["NY", "New York", "纽约", "紐約"],
  ["NC", "North Carolina", "北卡罗来纳", "北卡羅來納"], ["ND", "North Dakota", "北达科他", "北達科他"],
  ["OH", "Ohio", "俄亥俄"], ["OK", "Oklahoma", "俄克拉何马", "俄克拉荷马", "俄克拉何馬"],
  ["OR", "Oregon", "俄勒冈", "俄勒岡", "奥勒冈"], ["PA", "Pennsylvania", "宾夕法尼亚", "賓夕法尼亞"],
  ["RI", "Rhode Island", "罗得岛", "羅得島", "罗德岛"], ["SC", "South Carolina", "南卡罗来纳", "南卡羅來納"],
  ["SD", "South Dakota", "南达科他", "南達科他"], ["TN", "Tennessee", "田纳西", "田納西"],
  ["TX", "Texas", "德克萨斯", "德克薩斯", "得克萨斯"], ["UT", "Utah", "犹他", "猶他"],
  ["VT", "Vermont", "佛蒙特"], ["VA", "Virginia", "弗吉尼亚", "弗吉尼亞", "维吉尼亚"],
  ["WA", "Washington", "华盛顿", "華盛頓"], ["WV", "West Virginia", "西弗吉尼亚", "西弗吉尼亞"],
  ["WI", "Wisconsin", "威斯康星", "威斯康辛"], ["WY", "Wyoming", "怀俄明", "懷俄明"],
  ["PR", "Puerto Rico", "波多黎各"], ["GU", "Guam", "关岛", "關島"],
  ["VI", "U.S. Virgin Islands", "美属维尔京群岛"], ["AS", "American Samoa", "美属萨摩亚"],
  ["MP", "Northern Mariana Islands", "北马里亚纳群岛"],
];

function regionAbbrev(country: string, row: NamedNode): string {
  // IP 变了还没重新定位时旧定位作废, 和界面显示未知一致。
  if (row.geoIp !== row.ip) return "UNK";
  const code = row.regionCode.trim().toUpperCase();
  const name = row.region.trim();
  // 地名兜底比对: 原样、英文小写、去掉 县/縣/府/都/州 后缀再比。
  const variants = new Set([
    name,
    name.toLowerCase(),
    name.replace(/(县|縣|府|都|州)$/, ""),
    name.replace(/\s+(Prefecture|State)$/i, "").toLowerCase(),
  ]);
  const byName = (names: string[]) =>
    names.some((n) => variants.has(n) || variants.has(n.toLowerCase()));
  if (country === "JP") {
    const hit =
      JP_PREFECTURES.find(([num]) => num === code.padStart(2, "0") && /^\d{1,2}$/.test(code)) ??
      JP_PREFECTURES.find(([, , ...names]) => byName(names));
    return hit?.[1] ?? "UNK";
  }
  if (country === "US") {
    const hit =
      US_STATES.find(([abbr]) => abbr === code) ??
      US_STATES.find(([, ...names]) => byName(names));
    return hit?.[0] ?? "UNK";
  }
  return "UNK";
}

// blob key 的最后一段就是下载文件名 (iOS 忽略 <a download> 时靠 URL 取名);
// 前面带 hostname, 免得两个节点同 IP 时互相覆盖。
function ovpnBlobKey(row: NamedNode & { hostname: string }): string {
  return `ovpn/${row.hostname.replace(/[^\w.-]+/g, "_")}/${ovpnFilename(row)}`;
}

async function ensureOvpnBlob(
  ctx: Ctx,
  row: NamedNode & { hostname: string; ovpn: string },
  force = false,
): Promise<string> {
  const key = ovpnBlobKey(row);
  if (force || !(await ctx.blobs.head(key))) {
    await ctx.blobs.put(key, row.ovpn, { contentType: "application/x-openvpn-profile", public: true });
  }
  return plainBlobUrl(await ctx.blobs.getUrl(key, { public: true }), key);
}

// getUrl 给的链接最后一段是整个 key 的 base64, iOS 忽略 <a download>
// 时就拿那段 base64 当落盘名 (真机实测: b3Zwbi92cG40OTgwMzQ0NDkv...),
// 响应也不带 Content-Disposition。实测同一路由接受明文 key 路径
// (./blobs/ovpn/vpn498034449/JP_V_123.198.173.155.ovpn 返回 200,
// Content-Type application/x-openvpn-profile, 正文是真配置), 所以把
// 最后一段换回明文 key: URL 最后一段就是规定文件名, 谁取名都对。
function plainBlobUrl(url: string, key: string): string {
  const q = url.indexOf("?");
  const path = q >= 0 ? url.slice(0, q) : url;
  const query = q >= 0 ? url.slice(q) : "";
  const cut = path.lastIndexOf("/");
  if (cut < 0) return url;
  const plain = key.split("/").map(encodeURIComponent).join("/");
  return `${path.slice(0, cut + 1)}${plain}${query}`;
}

function toNode(row: NodeRow, downloadUrl: string): z.infer<typeof nodeSchema> {
  return {
    id: row.id,
    hostname: row.hostname,
    ip: row.ip,
    score: row.score,
    ping: row.ping,
    speedBps: row.speedBps,
    countryLong: row.countryLong,
    countryShort: row.countryShort,
    numSessions: row.numSessions,
    uptimeMs: row.uptimeMs,
    totalUsers: row.totalUsers,
    totalTraffic: row.totalTraffic,
    logType: row.logType,
    operator: row.operator,
    message: row.message,
    proto: row.proto,
    remoteHost: row.remoteHost,
    port: row.port,
    prefix: row.prefix,
    status: row.status,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    expiredAt: row.expiredAt?.toISOString() ?? null,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    lastCheckOk: row.lastCheckOk == null ? null : row.lastCheckOk === 1,
    checkMethod: row.checkMethod,
    checkDetail: row.checkDetail,
    connectMs: row.connectMs,
    failCount: row.failCount,
    // IP 变了但还没重新定位时, 旧定位作废, 显示未知而不是错的地方。
    region: row.geoIp === row.ip ? row.region : "",
    city: row.geoIp === row.ip ? zhCity(row.city) : "",
    geoAt: row.geoIp === row.ip ? (row.geoAt?.toISOString() ?? null) : null,
    downloadUrl,
    filename: ovpnFilename(row),
  };
}

export const Actions = {
  getLibrary: defineAction({
    description:
      "Lists every node in the active and expired .ovpn libraries with VPN Gate header fields, last connectivity check result, and the last run summaries.",
    request: z.object({}),
    response: z.object({
      nodes: z.array(nodeSchema),
      status: refreshStatusSchema,
      daily: summarySchema.nullable(),
      expiredRun: summarySchema.nullable(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.nodes).orderBy(asc(schema.nodes.id));
      const urls = new Map<number, string>();
      await mapConcurrent(rows, 8, async (row) => {
        urls.set(row.id, await ensureOvpnBlob(ctx, row));
      });
      return {
        nodes: rows.map((r) => toNode(r, urls.get(r.id) ?? "")),
        status: await refreshStatus(ctx, DAILY_KEY),
        daily: await readMeta(ctx, "daily"),
        expiredRun: await readMeta(ctx, "expired"),
      };
    },
  }),

  refreshDaily: defineAction({
    description:
      "Downloads the VPN Gate list, keeps Japan/United States nodes at 30 Mbps or faster, verifies connectivity of active and newly listed nodes, and moves failures to the expired library. Runs every 24 hours.",
    request: z.object({}),
    response: z.object({ summary: summarySchema, status: refreshStatusSchema }),
    async handler(ctx) {
      let summary: z.infer<typeof summarySchema> = { at: new Date().toISOString(), text: "" };
      const status = await refreshData(ctx, DAILY_KEY, {
        label: "VPN Gate 节点名单",
        timeoutMs: 540_000,
        fetch: (signal) => fetchVpnGate(signal),
        save: async (list) => {
          summary = await runDaily(ctx, list);
        },
      });
      ctx.invalidateQueries();
      return { summary, status };
    },
  }),

  recheckExpired: defineAction({
    description:
      "Re-verifies every node in the expired library: reachable nodes return to the active library, nodes that fail again are removed entirely. Runs every 72 hours.",
    request: z.object({}),
    response: z.object({ summary: summarySchema }),
    async handler(ctx) {
      const summary = await runExpiredRecheck(ctx);
      ctx.invalidateQueries();
      return { summary };
    },
  }),

  checkNode: defineAction({
    description:
      "Verifies one node's connectivity right now and updates its library status (an expired node is never deleted by a manual check).",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ node: nodeSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, args.id));
      if (!row) throw new Error("这个节点已经不在库里了");
      let listed: Set<string> | null = null;
      if (row.proto !== "tcp") {
        listed = await fetchVpnGate()
          .then((l) => new Set(l.allHostnames))
          .catch(() => null);
      }
      const outcomes = await verifyNodes([row], listed);
      const outcome = outcomes.get(row.id);
      if (outcome) await applyOutcome(ctx, row, outcome, "manual");
      const [fresh] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, args.id));
      ctx.invalidateQueries();
      const final = fresh ?? row;
      return { node: toNode(final, await ensureOvpnBlob(ctx, final)) };
    },
  }),

  removeNode: defineAction({
    description: "Removes one node and its .ovpn config from the library.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ removed: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, args.id));
      await db.delete(schema.nodes).where(eq(schema.nodes.id, args.id));
      if (row) await ctx.blobs.delete(ovpnBlobKey(row)).catch(() => {});
      ctx.invalidateQueries();
      return { removed: true };
    },
  }),

  downloadNodes: defineAction({
    description: "Returns the .ovpn config files for the given node ids so the page can save them.",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }),
    response: z.object({
      files: z.array(z.object({ id: z.number(), filename: z.string(), content: z.string() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.nodes)
        .where(inArray(schema.nodes.id, args.ids));
      const byId = new Map(rows.map((r) => [r.id, r]));
      return {
        files: args.ids
          .map((id) => byId.get(id))
          .filter((r): r is NodeRow => r != null)
          .map((r) => ({
            id: r.id,
            filename: ovpnFilename(r),
            content: r.ovpn,
          })),
      };
    },
  }),
  prepareZip: defineAction({
    description: "Packs the given nodes' .ovpn configs into a zip stored server-side and returns its real download URL (iOS blocks in-page blob downloads).",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(500), label: z.string().max(20) }),
    response: z.object({ url: z.string(), filename: z.string(), count: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.nodes).where(inArray(schema.nodes.id, args.ids));
      const byId = new Map(rows.map((r) => [r.id, r]));
      const files = args.ids
        .map((id) => byId.get(id))
        .filter((r): r is NodeRow => r != null)
        .map((r) => ({
          filename: ovpnFilename(r),
          content: r.ovpn,
        }));
      if (!files.length) throw new Error("这些节点已经不在库里了");
      // 同 IP 同类节点文件名会撞, 解压时互相覆盖; 只有撞了才加序号。
      const seen = new Map<string, number>();
      for (const f of files) {
        const n = (seen.get(f.filename) ?? 0) + 1;
        seen.set(f.filename, n);
        if (n > 1) f.filename = f.filename.replace(/\.ovpn$/, `_${n}.ovpn`);
      }
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const filename = `ovpn-${args.label}-${files.length}-${stamp}.zip`;
      // 每次打包用新目录, 免得 iOS/中间缓存拿旧包; 旧包只是几百 KB 公开配置。
      // key 最后一段就是压缩包文件名, 明文链接同单个 .ovpn。
      const key = `ovpn-zips/${stamp}-${Date.now()}/${filename}`;
      await ctx.blobs.put(key, buildZip(files), { contentType: "application/zip", public: true });
      return {
        url: plainBlobUrl(await ctx.blobs.getUrl(key, { public: true }), key),
        filename,
        count: files.length,
      };
    },
  }),
  locateNodes: defineAction({
    description: "Fills in IP geolocation estimates (US state or Japanese prefecture, plus city) for nodes that do not have one yet or whose IP changed, and stores them. Also runs automatically in the daily refresh.",
    request: z.object({}),
    response: z.object({ summary: summarySchema }),
    async handler(ctx) {
      const result = await locateMissing(ctx);
      ctx.invalidateQueries();
      return {
        summary: {
          at: new Date().toISOString(),
          text: result.needed
            ? `定位 ${result.needed} 个节点:查到 ${result.located},未知 ${result.needed - result.located}`
            : "库里节点都有定位了",
        },
      };
    },
  }),
} satisfies ActionsModule;

// 最小 ZIP (store, 不压缩) — .ovpn 是小文本, 不值得引压缩库。
function buildZip(files: { filename: string; content: string }[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  for (const file of files) {
    const name = encoder.encode(file.filename);
    const data = encoder.encode(file.content);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(12, dosTime, true);
    dir.setUint16(14, dosDate, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, data.length, true);
    dir.setUint32(24, data.length, true);
    dir.setUint16(28, name.length, true);
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((sum, c) => sum + c.length, 0));
  let pos = 0;
  for (const c of all) { out.set(c, pos); pos += c.length; }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------- VPN Gate

interface ListedNode {
  hostname: string;
  ip: string;
  score: number;
  ping: number;
  speedBps: number;
  countryLong: string;
  countryShort: string;
  numSessions: number;
  uptimeMs: number;
  totalUsers: number;
  totalTraffic: number;
  logType: string;
  operator: string;
  message: string;
  proto: "tcp" | "udp" | "other";
  remoteHost: string;
  port: number;
  prefix: "public" | "vpn" | "other";
  ovpn: string;
}

interface VpnGateList {
  total: number;
  kept: ListedNode[];
  allHostnames: string[];
}

async function fetchVpnGate(signal?: AbortSignal): Promise<VpnGateList> {
  const urls = ["https://www.vpngate.net/api/iphone/", "http://www.vpngate.net/api/iphone/"];
  let lastError: unknown = null;
  for (const url of urls) {
    try {
      const timeout = AbortSignal.timeout(45_000);
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) throw new Error(`VPN Gate 返回 ${res.status}`);
      const text = await res.text();
      const list = parseVpnGate(text);
      if (list.total === 0) throw new Error("VPN Gate 名单是空的");
      return list;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("拉不到 VPN Gate 名单");
}

function parseVpnGate(text: string): VpnGateList {
  const rows = parseCsv(text).filter((r) => r.length > 1);
  const headerRow = rows.find((r) => (r[0] ?? "").replace(/^#/, "") === "HostName");
  if (!headerRow) return { total: 0, kept: [], allHostnames: [] };
  const header = headerRow.map((h) => h.replace(/^#/, "").trim());
  const data = rows.slice(rows.indexOf(headerRow) + 1).filter((r) => r.length >= header.length - 1);
  const kept: ListedNode[] = [];
  const allHostnames: string[] = [];
  for (const cells of data) {
    const get = (name: string) => (cells[header.indexOf(name)] ?? "").trim();
    const hostname = get("HostName");
    if (!hostname || hostname === "*") continue;
    allHostnames.push(hostname);
    const countryLong = get("CountryLong");
    const speedBps = num(get("Speed"));
    const b64 = get("OpenVPN_ConfigData_Base64");
    if (!COUNTRIES.has(countryLong) || speedBps < MIN_SPEED_BPS || !b64) continue;
    let ovpn = "";
    try {
      ovpn = Buffer.from(b64, "base64").toString("utf-8");
    } catch {
      continue;
    }
    if (!/^\s*remote\s+/m.test(ovpn)) continue;
    const protoRaw = (/^\s*proto\s+(\S+)/m.exec(ovpn)?.[1] ?? "").toLowerCase();
    const remote = /^\s*remote\s+(\S+)\s+(\d+)/m.exec(ovpn);
    const lower = hostname.toLowerCase();
    kept.push({
      hostname,
      ip: get("IP"),
      score: num(get("Score")),
      ping: num(get("Ping")),
      speedBps,
      countryLong,
      countryShort: get("CountryShort"),
      numSessions: num(get("NumVpnSessions")),
      uptimeMs: num(get("Uptime")),
      totalUsers: num(get("TotalUsers")),
      totalTraffic: num(get("TotalTraffic")),
      logType: get("LogType"),
      operator: get("Operator"),
      message: get("Message"),
      proto: protoRaw.startsWith("tcp") ? "tcp" : protoRaw.startsWith("udp") ? "udp" : "other",
      remoteHost: remote?.[1] ?? get("IP"),
      port: num(remote?.[2] ?? ""),
      prefix: lower.startsWith("public") ? "public" : lower.startsWith("vpn") ? "vpn" : "other",
      ovpn,
    });
  }
  return { total: allHostnames.length, kept, allHostnames };
}

function num(s: string): number {
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] ?? "";
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// ------------------------------------------------------------ 存活验证

interface Outcome {
  /** true 连通, false 失效, null 检测服务无结果 (不改状态) */
  ok: boolean | null;
  method: "tcp" | "list";
  detail: string;
  connectMs: number | null;
}

async function verifyNodes(
  rows: NodeRow[],
  listedHostnames: Set<string> | null,
): Promise<Map<number, Outcome>> {
  const outcomes = new Map<number, Outcome>();
  const tcp = rows.filter((r) => r.proto === "tcp" && r.port > 0);
  const rest = rows.filter((r) => !(r.proto === "tcp" && r.port > 0));

  for (const row of rest) {
    if (listedHostnames == null) {
      outcomes.set(row.id, {
        ok: null,
        method: "list",
        detail: "UDP 节点靠 VPN Gate 名单判断,这次名单没拉到",
        connectMs: null,
      });
    } else if (listedHostnames.has(row.hostname)) {
      outcomes.set(row.id, {
        ok: true,
        method: "list",
        detail: "UDP 无法远程探端口;仍在 VPN Gate 最新名单里",
        connectMs: null,
      });
    } else {
      outcomes.set(row.id, {
        ok: false,
        method: "list",
        detail: "UDP 无法远程探端口;已不在 VPN Gate 最新名单里",
        connectMs: null,
      });
    }
  }

  if (tcp.length) {
    const first = await checkTcpBatch(tcp);
    // 全灭的再换一批检测点复核一次, 免得误杀。
    const failed = tcp.filter((r) => first.get(r.id)?.ok === false);
    const second = failed.length ? await checkTcpBatch(failed) : new Map<number, Outcome>();
    for (const row of tcp) {
      const a = first.get(row.id);
      const b = second.get(row.id);
      if (a?.ok === false && b) {
        outcomes.set(
          row.id,
          b.ok === true
            ? { ...b, detail: `复核连通:${b.detail}` }
            : b.ok === false
              ? { ...b, detail: `两轮检测都连不上 (${b.detail})` }
              : a,
        );
      } else if (a) outcomes.set(row.id, a);
    }
  }
  return outcomes;
}

async function checkTcpBatch(rows: NodeRow[]): Promise<Map<number, Outcome>> {
  const outcomes = new Map<number, Outcome>();
  const pending = new Map<number, string>(); // node id -> check-host request id

  await mapConcurrent(rows, 4, async (row) => {
    const host = `${row.remoteHost || row.ip}:${row.port}`;
    try {
      const res = await fetch(
        `https://check-host.net/check-tcp?host=${encodeURIComponent(host)}&max_nodes=3`,
        { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000) },
      );
      const json = (await res.json().catch(() => null)) as { request_id?: string } | null;
      if (json?.request_id) pending.set(row.id, json.request_id);
      else
        outcomes.set(row.id, {
          ok: null,
          method: "tcp",
          detail: "检测服务没受理这次检查",
          connectMs: null,
        });
    } catch {
      outcomes.set(row.id, {
        ok: null,
        method: "tcp",
        detail: "检测服务连不上,这次没结论",
        connectMs: null,
      });
    }
    await sleep(200);
  });

  const deadline = Date.now() + 40_000;
  await sleep(6_000);
  while (pending.size) {
    const entries = [...pending.entries()];
    await mapConcurrent(entries, 6, async ([id, requestId]) => {
      try {
        const res = await fetch(`https://check-host.net/check-result/${requestId}`, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(15_000),
        });
        const json = (await res.json().catch(() => null)) as Record<
          string,
          Array<{ time?: number; error?: string }> | null
        > | null;
        if (!json) return;
        const values = Object.values(json);
        const times = values
          .map((v) => (Array.isArray(v) ? v[0]?.time : undefined))
          .filter((t): t is number => typeof t === "number");
        const errors = values.filter((v) => Array.isArray(v) && v[0]?.error).length;
        const answered = times.length + errors;
        if (times.length > 0) {
          pending.delete(id);
          outcomes.set(id, {
            ok: true,
            method: "tcp",
            detail: `${times.length}/${values.length} 个检测点连上 OpenVPN 端口`,
            connectMs: Math.round(Math.min(...times) * 1000),
          });
        } else if (answered >= values.length && values.length > 0) {
          pending.delete(id);
          outcomes.set(id, {
            ok: false,
            method: "tcp",
            detail: `${values.length} 个检测点全连不上`,
            connectMs: null,
          });
        } else if (Date.now() > deadline) {
          pending.delete(id);
          outcomes.set(
            id,
            errors >= 2
              ? { ok: false, method: "tcp", detail: `${errors} 个检测点超时,其余无回音`, connectMs: null }
              : { ok: null, method: "tcp", detail: "检测点迟迟不回,这次没结论", connectMs: null },
          );
        }
      } catch {
        if (Date.now() > deadline) {
          pending.delete(id);
          outcomes.set(id, {
            ok: null,
            method: "tcp",
            detail: "检测服务连不上,这次没结论",
            connectMs: null,
          });
        }
      }
    });
    if (pending.size) await sleep(3_000);
  }
  return outcomes;
}

async function applyOutcome(
  ctx: Ctx,
  row: NodeRow,
  outcome: Outcome,
  mode: "daily" | "manual",
): Promise<"alive" | "expired" | "revived" | "inconclusive"> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const base = {
    lastCheckedAt: now,
    checkMethod: outcome.method,
    checkDetail: outcome.detail,
    connectMs: outcome.connectMs,
  };
  if (outcome.ok == null) {
    await db.update(schema.nodes).set(base).where(eq(schema.nodes.id, row.id));
    return "inconclusive";
  }
  if (outcome.ok) {
    await db
      .update(schema.nodes)
      .set({ ...base, status: "active", expiredAt: null, lastCheckOk: 1, failCount: 0 })
      .where(eq(schema.nodes.id, row.id));
    return row.status === "expired" ? "revived" : "alive";
  }
  await db
    .update(schema.nodes)
    .set({
      ...base,
      status: "expired",
      expiredAt: row.status === "expired" && mode === "daily" ? (row.expiredAt ?? now) : (row.expiredAt ?? now),
      lastCheckOk: 0,
      failCount: row.failCount + 1,
    })
    .where(eq(schema.nodes.id, row.id));
  return "expired";
}

// ---------------------------------------------------------------- 两轮任务

async function runDaily(ctx: Ctx, list: VpnGateList): Promise<z.infer<typeof summarySchema>> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const existing = await db.select().from(schema.nodes);
  const byHostname = new Map(existing.map((r) => [r.hostname, r]));
  let added = 0;
  for (const node of list.kept) {
    const fields = { ...node, lastSeenAt: now };
    const old = byHostname.get(node.hostname);
    if (old) {
      await db.update(schema.nodes).set(fields).where(eq(schema.nodes.id, old.id));
    } else {
      await db.insert(schema.nodes).values({ ...fields, firstSeenAt: now, status: "active" });
      added++;
    }
  }

  // 新节点和换了 IP 的节点顺手定位; 定位服务出问题不拖垮每日轮。
  // 定位要赶在写下载文件之前: 文件名带地区缩写, 先写会落到 UNK 的
  // 旧名上, 之后正确文件名的文件反而可能是上一轮的旧配置。
  const geo = await locateMissing(ctx).catch(() => ({ needed: 0, located: 0 }));

  const all = await db.select().from(schema.nodes);
  const freshHostnames = new Set(list.kept.map((n) => n.hostname));
  await mapConcurrent(
    all.filter((r) => freshHostnames.has(r.hostname)),
    8,
    async (row) => {
      await ensureOvpnBlob(ctx, row, true);
    },
  );
  const toCheck = all.filter((r) => r.status === "active" || freshHostnames.has(r.hostname));
  const outcomes = await verifyNodes(toCheck, new Set(list.allHostnames));

  let alive = 0;
  let moved = 0;
  let revived = 0;
  let inconclusive = 0;
  for (const row of toCheck) {
    const outcome = outcomes.get(row.id);
    if (!outcome) continue;
    const result = await applyOutcome(ctx, row, outcome, "daily");
    if (result === "alive") alive++;
    else if (result === "revived") {
      alive++;
      revived++;
    } else if (result === "expired") moved++;
    else inconclusive++;
  }

  const parts = [
    `名单 ${list.total} 个,日本/美国且 ≥30Mbps 的 ${list.kept.length} 个`,
    added ? `新入库 ${added}` : "没有新节点",
    `验证 ${toCheck.length} 个:连通 ${alive}`,
    moved ? `失效移入已失效库 ${moved}` : "没有失效",
  ];
  if (revived) parts.push(`失效库复活 ${revived}`);
  if (inconclusive) parts.push(`检测无结论 ${inconclusive}(状态不变)`);
  if (geo.needed) parts.push(`IP 定位 ${geo.located}/${geo.needed}`);
  const summary = { at: new Date().toISOString(), text: parts.join(";") };
  await writeMeta(ctx, "daily", summary);
  return summary;
}

async function runExpiredRecheck(ctx: Ctx): Promise<z.infer<typeof summarySchema>> {
  const db = ctx.db<typeof schema>();
  const expired = await db.select().from(schema.nodes).where(eq(schema.nodes.status, "expired"));
  if (!expired.length) {
    const summary = { at: new Date().toISOString(), text: "已失效库是空的,没什么可检测" };
    await writeMeta(ctx, "expired", summary);
    return summary;
  }
  const listed = await fetchVpnGate()
    .then((l) => new Set(l.allHostnames))
    .catch(() => null);
  const outcomes = await verifyNodes(expired, listed);
  let revived = 0;
  let removed = 0;
  let inconclusive = 0;
  for (const row of expired) {
    const outcome = outcomes.get(row.id);
    if (!outcome || outcome.ok == null) {
      if (outcome) await applyOutcome(ctx, row, outcome, "manual");
      inconclusive++;
    } else if (outcome.ok) {
      await applyOutcome(ctx, row, outcome, "manual");
      revived++;
    } else {
      await db.delete(schema.nodes).where(eq(schema.nodes.id, row.id));
      await ctx.blobs.delete(ovpnBlobKey(row)).catch(() => {});
      removed++;
    }
  }
  const parts = [`检测已失效 ${expired.length} 个`];
  parts.push(revived ? `复活回存活库 ${revived}` : "没有复活");
  parts.push(removed ? `再失效剔除 ${removed}` : "没有剔除");
  if (inconclusive) parts.push(`检测无结论 ${inconclusive}(先留着)`);
  const summary = { at: new Date().toISOString(), text: parts.join(";") };
  await writeMeta(ctx, "expired", summary);
  return summary;
}

// ------------------------------------------------------------ IP 定位
//
// ip-api.com 免费批量接口 (一次最多 100 个 IP, lang=zh-CN 返回中文字段;
// 免费档只有 HTTP, HTTPS 实测 403)。定位是 IP 数据库估算: 家宽通常准到
// 市, 机房/官方机可能只是注册地。查不到就留空显示未知, 下一轮再试,
// 绝不影响存活验证和下载。结果存库, 打开页面不重查。

async function locateMissing(ctx: Ctx): Promise<{ needed: number; located: number }> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.nodes);
  const todo = rows.filter(
    (r) => r.geoIp !== r.ip || !r.geoAt || (!r.region && !r.city) || !r.regionCode,
  );
  if (!todo.length) return { needed: 0, located: 0 };
  let located = 0;
  for (let i = 0; i < todo.length; i += 100) {
    const chunk = todo.slice(i, i + 100);
    const res = await fetch(
      "http://ip-api.com/batch?lang=zh-CN&fields=status,query,region,regionName,city",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(chunk.map((r) => ({ query: r.ip }))),
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!res.ok) throw new Error(`IP 定位服务返回 ${res.status}`);
    const json = (await res.json()) as Array<{
      status?: string;
      query?: string;
      // 一级地区代码: 美国 CA/IL 这类两字母州码, 日本 01-47 数字码。
      region?: string;
      regionName?: string;
      city?: string;
    }>;
    const byIp = new Map(json.map((j) => [j.query ?? "", j]));
    const now = new Date();
    for (const row of chunk) {
      const hit = byIp.get(row.ip);
      const ok = hit?.status === "success";
      const region = ok ? (hit?.regionName ?? "").trim() : "";
      const regionCode = ok ? (hit?.region ?? "").trim() : "";
      const city = ok ? (hit?.city ?? "").trim() : "";
      if (region || city) located++;
      await db
        .update(schema.nodes)
        .set({ region, regionCode, city, geoIp: row.ip, geoAt: now })
        .where(eq(schema.nodes.id, row.id));
    }
    if (i + 100 < todo.length) await sleep(2_000);
  }
  return { needed: todo.length, located };
}

// ip-api 中文字段里个别日本城市仍是英文拼写, 常见且确定的几个换中文;
// 拿不准的保持原样, 不猜。
const ZH_CITIES: Record<string, string> = {
  "Chiyoda City": "千代田区",
  Chiyoda: "千代田区",
  Minato: "港区",
  "Minato-ku": "港区",
  Shinjuku: "新宿区",
  Shibuya: "涩谷区",
  Tokyo: "东京",
  Osaka: "大阪市",
  Kyoto: "京都市",
  Nagoya: "名古屋市",
  Yokohama: "横滨市",
  Kobe: "神户市",
  Fukuoka: "福冈市",
  Sapporo: "札幌市",
  Sendai: "仙台市",
  Hiroshima: "广岛市",
  Nagano: "长野市",
  Niigata: "新潟市",
  "Tottori Shi": "鸟取市",
  Tottori: "鸟取市",
  Owariasahi: "尾张旭市",
  Tsukuba: "筑波市",
  Chiba: "千叶市",
  Saitama: "埼玉市",
};

function zhCity(city: string): string {
  return ZH_CITIES[city] ?? city;
}

// ---------------------------------------------------------------- 小工具

async function readMeta(ctx: Ctx, key: string): Promise<z.infer<typeof summarySchema> | null> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.meta).where(eq(schema.meta.key, key));
  if (!row) return null;
  const parsed = summarySchema.safeParse(JSON.parse(row.value) as unknown);
  return parsed.success ? parsed.data : null;
}

async function writeMeta(ctx: Ctx, key: string, value: z.infer<typeof summarySchema>) {
  const db = ctx.db<typeof schema>();
  await db
    .insert(schema.meta)
    .values({ key, value: JSON.stringify(value) })
    .onConflictDoUpdate({ target: schema.meta.key, set: { value: JSON.stringify(value) } });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function mapConcurrent<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const item = items[index++];
      if (item !== undefined) await fn(item);
    }
  });
  await Promise.all(workers);
}
