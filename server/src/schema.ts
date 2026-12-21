import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One .ovpn node from VPN Gate. Header fields are kept verbatim as the API
// reported them at the last list fetch that included the node; the check
// fields are ours (connectivity verification results).
export const nodes = sqliteTable("nodes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  hostname: text("hostname").notNull().unique(),
  ip: text("ip").notNull(),
  score: integer("score").notNull().default(0),
  ping: integer("ping").notNull().default(0),
  speedBps: integer("speed_bps").notNull().default(0),
  countryLong: text("country_long").notNull(),
  countryShort: text("country_short").notNull(),
  numSessions: integer("num_sessions").notNull().default(0),
  uptimeMs: integer("uptime_ms").notNull().default(0),
  totalUsers: integer("total_users").notNull().default(0),
  totalTraffic: integer("total_traffic").notNull().default(0),
  logType: text("log_type").notNull().default(""),
  operator: text("operator").notNull().default(""),
  message: text("message").notNull().default(""),
  // Derived from the decoded .ovpn config.
  proto: text("proto", { enum: ["tcp", "udp", "other"] }).notNull().default("other"),
  remoteHost: text("remote_host").notNull().default(""),
  port: integer("port").notNull().default(0),
  prefix: text("prefix", { enum: ["public", "vpn", "other"] }).notNull().default("other"),
  ovpn: text("ovpn").notNull(),
  // Lifecycle: active -> expired (failed a daily check) -> deleted (failed
  // the 72h expired recheck).
  status: text("status", { enum: ["active", "expired"] }).notNull().default("active"),
  firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).notNull(),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
  expiredAt: integer("expired_at", { mode: "timestamp_ms" }),
  lastCheckedAt: integer("last_checked_at", { mode: "timestamp_ms" }),
  // 1 = reachable, 0 = failed, null = never checked / check inconclusive.
  lastCheckOk: integer("last_check_ok"),
  checkMethod: text("check_method", { enum: ["tcp", "list"] }),
  checkDetail: text("check_detail").notNull().default(""),
  connectMs: integer("connect_ms"),
  failCount: integer("fail_count").notNull().default(0),
  // IP geolocation estimate (ip-api.com, zh-CN): US state / JP prefecture
  // in `region`, city in `city`. `geoIp` is the IP the estimate was for, so
  // a node whose IP changes gets re-located on the next daily run. Empty =
  // unknown / not looked up yet; never affects verification or downloads.
  region: text("region").notNull().default(""),
  // ip-api 的一级地区代码: 美国两字母州码 (CA/IL), 日本 ISO 数字码
  // 01-47 (13 = 东京都)。下载文件名的地区缩写靠它生成, 不靠中文地名猜。
  regionCode: text("region_code").notNull().default(""),
  city: text("city").notNull().default(""),
  geoIp: text("geo_ip").notNull().default(""),
  geoAt: integer("geo_at", { mode: "timestamp_ms" }),
});

// Run summaries for the two scheduled jobs (key -> JSON string).
export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
