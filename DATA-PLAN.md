# Data Plan

## Context provenance
- `维护一个.ovpn库；每24小时在：https://www.vpngate.net/api/iphone/ 下载一次.ovpn文件，只下载Japan、Unite States地区的节点，速度低于30Mbps的不下载，hostname以public和vpn开头的区分开来，最重要的是对.ovpn节点进行可连接验证（存活验证），每24小时对.ovpn节点进行一次存活验证，失效的放到已失效库内，对已失效库每七十二小时进行一次存活检测，再失效就剔除库` (verbatim request; defines filters, prefix grouping, and the active → expired → removed lifecycle)
- `通过返回的表头属性对节点进行分类` (verbatim request; classification/filter/sort surfaces are built from the CSV header fields, not invented categories)
- Builder-discovered: the runtime's direct raw TCP is switched off (probe below), so connectivity verification runs through check-host.net's public multi-node TCP connect checks, labeled as such in the UI. UDP nodes cannot be port-verified that way (generic UDP probes get no OpenVPN reply), so UDP liveness = still present in VPN Gate's own verified server list, also labeled in the UI.

## Tested sources
### VPN Gate iPhone API (user-named)
**Used by**: `refreshDaily` (24h cron + manual + post-submit seed), `recheckExpired` (72h, UDP list-presence only)
**Test command**: `curl -s --http1.1 -A 'Mozilla/5.0' 'http://www.vpngate.net/api/iphone/'` and the same via Bun `fetch` in /tmp/probe.ts
**Sample output**: HTTP 200, 1,320,424 bytes in 8.2s. Line 1 `*vpn_servers`, line 2 header `#HostName,IP,Score,Ping,Speed,CountryLong,CountryShort,NumVpnSessions,Uptime,TotalUsers,TotalTraffic,LogType,Operator,Message,OpenVPN_ConfigData_Base64`, then 98 server rows. HTTPS to the same host fails from this runtime (`ECONNRESET` in Bun, curl code 000) while HTTP works, so the action tries HTTPS first and falls back to HTTP on the same user-named host.
**Processing**: Parse CSV properly (quoted fields possible), keep CountryLong in {Japan, United States}, Speed (bps) >= 30,000,000, non-empty OpenVPN_ConfigData_Base64. Probe run: 51 nodes kept (Japan 47, United States 4); hostname prefixes public 19 / vpn 31 / other 1 (`2i6`); LogType all `2weeks`. Decode base64 .ovpn, extract `proto` (tcp 46 / udp 5 in probe) and first `remote host port` (public-* = TCP 443; vpn* = dynamic ports 995–24157). Upsert by HostName; store all header fields + decoded config text. Note Speed is VPN Gate's measured bps (some values implausibly high, e.g. 4,053 Mbps — shown as reported, sourced to VPN Gate).

### check-host.net public TCP connect checks (connectivity verification)
**Used by**: `refreshDaily`, `recheckExpired`, `checkNode`
**Test command**: Bun fetch `https://check-host.net/check-tcp?host=<ip>:<port>&max_nodes=3` (Accept: application/json), wait ~9s, then `https://check-host.net/check-result/<request_id>`
**Sample output**: Live node 219.100.37.209:443 → 3/3 nodes connected (`{"address":"219.100.37.209","time":0.256219}` etc.). Dead-port control 219.100.37.209:59999 → 3/3 `Connection timed out`. Batch of 12 real listed nodes: all submissions HTTP 200 (250ms apart), 8 connected 3/3, 4 failed 3/3 (e.g. 76.88.245.7:1257, 23.93.12.181:1782) — i.e. listing alone does not mean reachable, which is exactly what the verification must catch. UDP probe 133.203.95.212:1432 → all `timeout` even while listed, confirming UDP cannot be verified this way.
**Processing**: TCP node alive iff >=1 of 3 check nodes connects; an all-fail result is re-checked once with fresh check nodes before declaring failure. If check-host itself errors/times out, the node's status is left unchanged and the check error is recorded — never counted as death. Record method, nodes ok/total, fastest connect ms, checked-at. Submissions run with small concurrency and spacing; results polled until non-null or deadline.

## Long-term data behavior
- **Refresh policy**: 24h cron `refreshDaily`: fetch list, upsert JP/US >=30Mbps nodes, verify every active node plus every node in the fresh list (TCP port connect; UDP list presence), failures move to expired library with expired-at stamp. 72h cron `recheckExpired`: verify expired nodes; pass returns to active, fail deletes the node and its config from the library. Both also manually triggerable; single-node check available. VPN Gate fetch goes through `refreshData` so a failed/empty fetch keeps stored rows and records why.
- **Growth**: Bounded — active accumulates still-reachable nodes even after they leave the daily list (TCP-verified), expired is purged on second failure. Expect tens to low hundreds of rows, ~10KB config each.
- **Ordering**: Default speed descending; sortable by Score, Ping, connect ms, sessions, uptime. Filters from header fields: country, hostname prefix (public/vpn/其他), protocol, LogType, search over hostname/IP/operator.
- **Time semantics**: All check/fetch timestamps are instants rendered viewer-local. Uptime is VPN Gate's reported ms duration, shown as days. Speed/Ping/Score are as of the last list fetch that included the node (last-seen stamp shown in details).

## Rejected approaches
- **Tried**: Direct TCP connect + OpenVPN HARD_RESET handshake from the runtime (`python3 /tmp/probe-net.py` to 219.100.37.209:443).
  **Why rejected**: Connection is intercepted — `muse: Other TCP connections is turned off`. Raw sockets/UDP are unavailable, and tunneling around that switch is not acceptable. check-host.net multi-node TCP connect is the honest reachable-port verification; the UI says plainly it verifies the OpenVPN port accepts connections, not a full tunnel login.
- **Tried**: check-host UDP and ping checks for UDP nodes.
  **Why rejected**: UDP generic probe times out on live listed nodes; ping returned nulls. UDP liveness uses VPN Gate list presence instead, labeled.

### ip-api.com IP geolocation (added 2026-12-21, user asked for state/city distinction)
**Used by**: `locateNodes` (one-time backfill of existing library via post-submit), `refreshDaily` (new nodes and IP changes only; stored in DB, never re-queried on page open)
**Test command**: Bun fetch POST `http://ip-api.com/batch?lang=zh-CN&fields=status,query,countryCode,regionName,city,lat,lon,isp` with 5 real node IPs
**Sample output**: HTTP 200 — 219.100.37.96 → 东京都 / Chiyoda City; 64.44.31.151 → 伊利诺伊州 / 芝加哥; 123.198.173.155 → 神奈川县 / 南足柄市; 76.88.245.7 → 加州. HTTPS on the free tier returns 403, so HTTP is used (only public node IPs are sent). Place names mostly Chinese via lang=zh-CN; a few cities stay English as the database has them.
**Processing**: Batch up to 100 IPs per request; store region (US state / JP prefecture), city, the IP the estimate was for, and lookup time. Labeled in UI as an IP-database estimate (home lines usually city-accurate, datacenter IPs may be registration place); unknown stays empty, retried next daily run, never affects verification or downloads. Filters: region + city selects linked to current library/country.

### Filename region abbreviations (2026-12-21)
User format: `COUNTRY_REGION_P/V/O_IP.ovpn` (e.g. US_CA_V_IP, JP_TKY_P_IP). ip-api `region` field tested live: US returns two-letter state codes (CA, IL, OH), JP returns ISO numeric 01-47 (13 Tokyo, 14 Kanagawa, 01 Hokkaido). Stored as `region_code`; JP maps through a fixed 47-prefecture three-letter table (unique), US uses the state code; Chinese/English region names are only a fallback before backfill, unknown = UNK. `locateNodes` post-submit backfills codes for the existing library; daily run locates before writing download blobs so filenames never carry stale UNK configs.
