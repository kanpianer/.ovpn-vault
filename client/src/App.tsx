import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshStatusLine, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type Node = ApiResponse<typeof api, "getLibrary">["nodes"][number];
type Library = "active" | "expired";
type SortKey = "speed" | "score" | "ping" | "connect" | "sessions" | "uptime";

const SORTS: { key: SortKey; label: string; fn: (a: Node, b: Node) => number }[] = [
  { key: "speed", label: "速度快→慢", fn: (a, b) => b.speedBps - a.speedBps },
  { key: "score", label: "评分高→低", fn: (a, b) => b.score - a.score },
  { key: "ping", label: "延迟低→高", fn: (a, b) => (a.ping || 9999) - (b.ping || 9999) },
  {
    key: "connect",
    label: "实测连接快→慢",
    fn: (a, b) => (a.connectMs ?? 99999) - (b.connectMs ?? 99999),
  },
  { key: "sessions", label: "会话少→多", fn: (a, b) => a.numSessions - b.numSessions },
  { key: "uptime", label: "在线久→新", fn: (a, b) => b.uptimeMs - a.uptimeMs },
];

// 主机 = hostname 以 public 开头, 家宽 = 以 vpn 开头, 其他 = 两者都不是。
// 下载文件名里的 P/V/O 仍按原前缀, 不随显示名变。
const PREFIX_GROUPS: { key: Node["prefix"]; label: string; hint: string }[] = [
  { key: "public", label: "主机", hint: "hostname 以 public 开头,多为筑波大学官方机,TCP 443" },
  { key: "vpn", label: "家宽", hint: "hostname 以 vpn 开头,志愿者家宽/个人机,端口各异" },
  { key: "other", label: "其他", hint: "hostname 既不是 public 也不是 vpn 开头" },
];

export function App() {
  const queryClient = useQueryClient();
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.getLibrary({}) });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["library"] });
    void queryClient.invalidateQueries({ queryKey: ["configs"] });
  };
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<Library>("active");
  const [country, setCountry] = useState("all");
  const [prefix, setPrefix] = useState("all");
  const [proto, setProto] = useState("all");
  const [logType, setLogType] = useState("all");
  const [region, setRegion] = useState("all");
  const [city, setCity] = useState("all");
  const [sort, setSort] = useState<SortKey>("speed");
  const [search, setSearch] = useState("");
  const [footerExpanded, setFooterExpanded] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [showTop, setShowTop] = useState(false);

  // 回到顶部按钮: 向下滚动一段后出现, 接近顶部时隐藏。
  // 滚动可能发生在窗口, 也可能在外壳的滚动容器里, 所以捕获所有
  // scroll 事件, 记住实际滚动的那个元素, 回顶时也滚它。
  const scrollerRef = useRef<Element | null>(null);
  useEffect(() => {
    const update = (e?: Event) => {
      const target = e?.target;
      if (target instanceof Element && target.scrollTop > 0) scrollerRef.current = target;
      const y = Math.max(
        window.scrollY,
        document.documentElement.scrollTop,
        scrollerRef.current?.scrollTop ?? 0,
        target instanceof Element ? target.scrollTop : 0,
      );
      setShowTop(y > 400);
    };
    update();
    document.addEventListener("scroll", update, { capture: true, passive: true });
    window.addEventListener("scroll", update, { passive: true });
    return () => {
      document.removeEventListener("scroll", update, { capture: true });
      window.removeEventListener("scroll", update);
    };
  }, []);
  const scrollToTop = () => {
    scrollerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    document.documentElement.scrollTo({ top: 0, behavior: "smooth" });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // 确认弹窗打开时, Esc 关闭且不触发更新
  useEffect(() => {
    if (!showConfirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowConfirm(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showConfirm]);

  const daily = useMutation({
    mutationFn: () => api.refreshDaily({}),
    onSuccess: ({ summary }) => setNotice(`更新完成:${summary.text}`),
    onError: () => setNotice(""),
    onSettled: invalidate,
  });
  const recheck = useMutation({
    mutationFn: () => api.recheckExpired({}),
    onSuccess: ({ summary }) => setNotice(`失效库检测完成:${summary.text}`),
    onError: (e) => setNotice(`失效库检测失败:${e instanceof Error ? e.message : "请稍后再试"}`),
    onSettled: invalidate,
  });
  const busy = daily.isPending || recheck.isPending;

  const nodes = useMemo(() => library.data?.nodes ?? [], [library.data]);
  const active = nodes.filter((n) => n.status === "active");
  const expired = nodes.filter((n) => n.status === "expired");
  const logTypes = [...new Set(nodes.map((n) => n.logType).filter(Boolean))];
  // 配置内容随列表一起预取, 供详情里的系统保存/复制在点击手势里同步用
  // (iOS 的 navigator.share 要求手势内调用, 先 await 网络会被拒)。
  const configIds = nodes.map((n) => n.id);
  const configs = useQuery({
    queryKey: ["configs", configIds.join(","), library.data?.daily?.at ?? ""],
    queryFn: () => api.downloadNodes({ ids: configIds }),
    enabled: configIds.length > 0,
    staleTime: 5 * 60_000,
  });
  const configById = useMemo(
    () => new Map((configs.data?.files ?? []).map((f) => [f.id, f])),
    [configs.data],
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const sortFn = SORTS.find((s) => s.key === sort)?.fn ?? ((a: Node, b: Node) => b.speedBps - a.speedBps);
    return nodes
      .filter((n) => n.status === tab)
      .filter((n) => country === "all" || n.countryShort === country)
      .filter((n) => prefix === "all" || n.prefix === prefix)
      .filter((n) => proto === "all" || n.proto === proto)
      .filter((n) => logType === "all" || n.logType === logType)
      .filter((n) => region === "all" || (region === "__unknown" ? !n.region : n.region === region))
      .filter((n) => city === "all" || (city === "__unknown" ? !n.city : n.city === city))
      .filter(
        (n) =>
          !q ||
          n.hostname.toLowerCase().includes(q) ||
          n.ip.includes(q) ||
          n.operator.toLowerCase().includes(q) ||
          n.region.toLowerCase().includes(q) ||
          n.city.toLowerCase().includes(q),
      )
      .sort(sortFn);
  }, [nodes, tab, country, prefix, proto, logType, region, city, sort, search]);

  // 一级地区/城市选项随当前库和国家联动; 城市再随选中的一级地区收窄。
  const geoPool = nodes.filter(
    (n) => n.status === tab && (country === "all" || n.countryShort === country),
  );
  const regionOptions = countOptions(geoPool.map((n) => n.region));
  const cityOptions = countOptions(
    geoPool
      .filter((n) => region === "all" || (region === "__unknown" ? !n.region : n.region === region))
      .map((n) => n.city),
  );
  const regionLabel = country === "US" ? "州" : country === "JP" ? "都道府县" : "一级地区";

  const [zip, setZip] = useState<{ url: string; filename: string; count: number; idsKey: string } | null>(null);
  const downloadMany = useMutation({
    mutationFn: (list: Node[]) =>
      api.prepareZip({ ids: list.map((n) => n.id), label: tab }).then((r) => ({
        ...r,
        idsKey: list.map((n) => n.id).join(","),
      })),
    onSuccess: (r) => {
      setZip(r);
      setNotice(`已打包 ${r.count} 个 .ovpn,点下载压缩包`);
    },
    onError: () => setNotice("打包失败,请稍后再试"),
  });

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="page-top mx-auto max-w-[720px] px-4 pb-12 sm:px-6">
        {/* 总览卡:四个计数一行收完,存活总数陶土色略大。
            顶部距离靠 main 的内边距(.page-top),不用卡片外边距:
            外边距会折叠穿过没有内边距的父容器,在手机上看起来贴顶。 */}
        <section className="card p-5">
          <div className="flex items-baseline justify-between gap-x-2 whitespace-nowrap">
            <span className="flex items-baseline gap-1.5">
              {/* 圆点只和标签成组上下居中,圆心对准文字中线;
                  不能在外层 self-center,那会按大数字的高度居中、偏到文字上方 */}
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--clay)]"
                />
                <span className="text-xs text-[var(--dim)] sm:text-sm">存活</span>
              </span>
              <span className="text-2xl font-semibold tracking-tight text-[var(--clay)] sm:text-3xl">
                {active.length}
              </span>
            </span>
            <Count value={active.filter((n) => n.countryShort === "JP").length} label="日本" />
            <Count value={active.filter((n) => n.countryShort === "US").length} label="美国" />
            <Count value={expired.length} label="已失效" hollow />
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowConfirm(true)}
              className="btn-primary"
            >
              {daily.isPending ? "下载并逐个验证中,约几十秒到几分钟…" : "立即更新并验证"}
            </button>
            <button
              type="button"
              disabled={busy || expired.length === 0}
              onClick={() => recheck.mutate()}
              className="btn-soft"
            >
              {recheck.isPending ? "检测失效库中…" : `检测失效库 (${expired.length})`}
            </button>
          </div>
          <RefreshStatusLine
            status={library.data?.status}
            mutation={daily}
            locale="zh-CN"
            text={{
              refreshing: "正在更新…",
              updated: "上次更新 {time}",
              lastUpdated: "上次更新 {time}",
              failed: "上次更新失败,库里还是之前的数据",
              slow: "这次更新有点慢,可能还在跑",
            }}
            className="mt-3 text-xs leading-5 text-[var(--dim)]"
          />
          {library.data?.daily && (
            <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
              每日轮({fmtTime(library.data.daily.at)}):{library.data.daily.text}
            </p>
          )}
          {library.data?.expiredRun && (
            <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
              失效库轮({fmtTime(library.data.expiredRun.at)}):{library.data.expiredRun.text}
            </p>
          )}
          {notice && (
            <p
              role="status"
              className="mt-4 rounded-[20px] bg-[var(--accent-tint)] px-4 py-3 text-sm font-medium"
            >
              {notice}
            </p>
          )}
        </section>

        {/* 库切换:选中胶囊在两格之间滑动 */}
        <div
          role="tablist"
          aria-label="选择节点库"
          className="relative mt-4 grid grid-cols-2 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1"
        >
          <span
            aria-hidden
            className="slide-pill"
            style={{
              top: 4,
              left: 4,
              width: "calc(50% - 4px)",
              height: "calc(100% - 8px)",
              transform: tab === "expired" ? "translateX(100%)" : "translateX(0)",
            }}
          />
          {(
            [
              ["active", `存活库 ${active.length}`],
              ["expired", `已失效库 ${expired.length}`],
            ] as [Library, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              type="button"
              onClick={() => {
                setTab(key);
                setRegion("all");
                setCity("all");
              }}
              className={`relative z-10 min-h-11 rounded-full text-sm transition-colors duration-300 ${
                tab === key ? "font-semibold text-[var(--on-text)]" : "font-medium text-[var(--dim)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* 按表头属性分类 */}
        <section aria-label="分类筛选" className="card mt-4 space-y-5 p-6">
          <ChipRow
            label="地区"
            value={country}
            onChange={(v) => {
              setCountry(v);
              setRegion("all");
              setCity("all");
            }}
            options={[
              ["all", "全部"],
              ["JP", "日本"],
              ["US", "美国"],
            ]}
          />
          <ChipRow
            label="主机名"
            value={prefix}
            onChange={setPrefix}
            options={[
              ["all", "全部"],
              ["public", "主机"],
              ["vpn", "家宽"],
              ["other", "其他"],
            ]}
          />
          <ChipRow
            label="协议"
            value={proto}
            onChange={setProto}
            options={[
              ["all", "全部"],
              ["tcp", "TCP"],
              ["udp", "UDP"],
            ]}
          />
          {logTypes.length > 1 && (
            <ChipRow
              label="日志"
              value={logType}
              onChange={setLogType}
              options={[["all", "全部"], ...logTypes.map((t) => [t, logTypeLabel(t)] as [string, string])]}
            />
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="block min-w-0">
              <span className="mb-2 block text-xs font-semibold text-[var(--dim)]">{regionLabel}</span>
              <select
                aria-label={`按${regionLabel}筛选`}
                value={region}
                onChange={(e) => {
                  setRegion(e.target.value);
                  setCity("all");
                }}
                className="field min-w-0"
              >
                <option value="all">全部</option>
                {regionOptions.map(([value, text]) => (
                  <option key={value} value={value}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0">
              <span className="mb-2 block text-xs font-semibold text-[var(--dim)]">城市</span>
              <select
                aria-label="按城市筛选"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="field min-w-0"
              >
                <option value="all">全部</option>
                {cityOptions.map(([value, text]) => (
                  <option key={value} value={value}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {/* 搜索和排序同一行:搜索占主要宽度,排序定宽在右,不换行 */}
          <div className="flex items-center gap-2">
            <input
              aria-label="搜索主机名、IP、地名或运营者"
              placeholder="搜主机名 / IP"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="field min-w-0 flex-1"
            />
            <select
              aria-label="排序方式"
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
              className="field shrink-0"
              style={{ width: "9rem", paddingLeft: "0.875rem", paddingRight: "0.5rem" }}
            >
              {SORTS.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        </section>

        {/* 列表 */}
        {library.isPending ? (
          <p className="card mt-4 px-6 py-14 text-center text-sm text-[var(--dim)]">读取节点库…</p>
        ) : library.error ? (
          <p className="card mt-4 px-6 py-14 text-center text-sm text-[var(--dim)]">
            节点库读不出来,请稍后重新打开。
          </p>
        ) : nodes.length === 0 ? (
          <div className="card mt-4 px-6 py-14 text-center">
            <p className="text-lg font-semibold">库还是空的</p>
            <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-[var(--dim)]">
              点上面「立即更新并验证」,会从 VPN Gate 下载日本/美国 ≥30 Mbps 的节点并逐个验证存活。
            </p>
          </div>
        ) : visible.length === 0 ? (
          <p className="card mt-4 px-6 py-14 text-center text-sm text-[var(--dim)]">
            {tab === "expired" && expired.length === 0
              ? "已失效库是空的,存活库里的节点上次验证都连得上。"
              : "这个分类下没有节点,换个筛选看看。"}
          </p>
        ) : (
          <>
            <div className="mt-8 flex items-center justify-between gap-3 px-1">
              <p className="text-sm text-[var(--dim)]">
                当前列表{" "}
                <span className="text-base font-semibold text-[var(--text)]">{visible.length}</span> 个
              </p>
              {zip && zip.idsKey === visible.map((n) => n.id).join(",") ? (
                <a
                  href={zip.url}
                  download={zip.filename}
                  aria-label={`下载打包好的 ${zip.count} 个 ovpn 压缩包`}
                  className="btn-primary"
                >
                  下载压缩包 ({zip.count} 个)
                </a>
              ) : (
                <button
                  type="button"
                  disabled={downloadMany.isPending}
                  onClick={() => downloadMany.mutate(visible)}
                  className="btn-soft border border-[var(--border)] bg-[var(--surface)]"
                >
                  {downloadMany.isPending ? "打包中…" : `打包这 ${visible.length} 个`}
                </button>
              )}
            </div>
            {prefix === "all" ? (
              <>
                {PREFIX_GROUPS.map((group) => {
                  const list = visible.filter((n) => n.prefix === group.key);
                  if (!list.length) return null;
                  return (
                    <section key={group.key} className="mt-8">
                      <h2 className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-1">
                        <span className="text-lg font-semibold tracking-tight">{group.label}</span>
                        <span className="rounded-full bg-[var(--chip)] px-2.5 py-0.5 text-xs font-semibold">
                          {list.length}
                        </span>
                        {group.hint && (
                          <span className="w-full text-xs text-[var(--dim)]">{group.hint}</span>
                        )}
                      </h2>
                      <NodeList nodes={list} configById={configById} onNotice={setNotice} />
                    </section>
                  );
                })}
              </>
            ) : (
              <section className="mt-4">
                <NodeList nodes={visible} configById={configById} onNotice={setNotice} />
              </section>
            )}
          </>
        )}

        <footer className="mt-10 px-2 text-xs leading-5 text-[var(--dim)]">
          {/* 折叠时只露实际渲染的前四行: 行高 leading-5 为 1.25rem,
              四行正好 5rem (max-h-20), 段落间无边距, 第五行起被裁掉。
              手机和桌面行宽不同, 露出的字数随实际换行变, 行数不变。 */}
          <div
            id="footer-notes"
            className={footerExpanded ? "space-y-2" : "max-h-20 overflow-hidden"}
          >
          <p>
            VPN Gate 日本 / 美国节点,速度 ≥30 Mbps 才入库。每 24 小时下载新名单并逐个验证存活;
            失效的进已失效库,每 72 小时复检一次,再失效就剔除。
          </p>
          <p>
            存活验证怎么做:TCP 节点用 check-host.net 的 3 个海外检测点真实连接 .ovpn 里的
            OpenVPN 端口,全灭的换一批检测点复核一次才算失效;它证明端口收连接,不等于替你登录隧道测速。
            UDP 端口没法用通用探针验证,以「仍在 VPN Gate 最新名单里」为准,卡片上都标了方式。
            检测服务本身出问题时记「无结论」,不会误杀节点。
          </p>
          <p>
            州/都道府县和城市是按节点 IP 在 ip-api.com 数据库里查的估算位置,家宽节点通常准到市,
            机房和官方机可能只是 IP 注册地;查不到显示未知,不影响存活验证和下载。定位存库,
            每日更新时只给新节点和换了 IP 的节点补查。
          </p>
          <p>
            下载文件名是国别_地区缩写_P/V/O_IP.ovpn:美国用两字母州缩写,如 US_CA_V_76.88.245.7.ovpn;
            日本用三字母都道府县英文缩写,如东京都 JP_TKY_P_219.100.37.96.ovpn、神奈川 KNG、大阪 OSK。
            地区查不到时缩写处用 UNK。
          </p>
          <p>
            速度、Ping、Score、会话数等是 VPN Gate 名单自报的数字(个别速度明显虚高),名单最后见到时间在详情里。
            来源:
            <a
              href="https://www.vpngate.net/api/iphone/"
              target="_blank"
              rel="noreferrer"
              className="underline"
            >
              vpngate.net/api/iphone
            </a>
            {" · "}
            <a href="https://check-host.net" target="_blank" rel="noreferrer" className="underline">
              check-host.net
            </a>
            {" · "}
            <a href="https://ip-api.com" target="_blank" rel="noreferrer" className="underline">
              ip-api.com
            </a>
          </p>
          </div>
          <button
            type="button"
            aria-expanded={footerExpanded}
            aria-controls="footer-notes"
            aria-label={footerExpanded ? "收起底部说明" : "展开底部说明"}
            onClick={() => setFooterExpanded(!footerExpanded)}
            className="btn-soft mt-3 border border-[var(--border)] bg-[var(--surface)]"
          >
            {footerExpanded ? "收起" : "展开"}
          </button>
        </footer>
      </main>

      {/* 更新确认弹窗: 点框外或取消关闭且不触发更新, 点确认才真正开始 */}
      {showConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-5"
          onClick={() => setShowConfirm(false)}
        >
          <div aria-hidden className="absolute inset-0 bg-black/45" />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-update-title"
            aria-describedby="confirm-update-desc"
            className="card detail-open relative w-full max-w-sm p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="confirm-update-title" className="text-lg font-semibold tracking-tight">
              更新并验证？
            </h2>
            <p id="confirm-update-desc" className="mt-2 text-sm leading-6 text-[var(--dim)]">
              将从 VPN Gate 下载新名单，并逐个验证存活。失效的节点会进已失效库，整个过程需要一些时间，约几十秒到几分钟。
            </p>
            <div className="mt-6 flex gap-2">
              <button
                type="button"
                aria-label="取消更新"
                onClick={() => setShowConfirm(false)}
                className="btn-soft flex-1"
              >
                取消
              </button>
              <button
                type="button"
                aria-label="确认更新"
                disabled={busy}
                onClick={() => {
                  setShowConfirm(false);
                  daily.mutate();
                }}
                className="btn-primary flex-1"
              >
                确认更新
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 回到顶部: 右下角简单向上箭头, 滚动一段后出现, 避开底部安全区 */}
      {showTop && (
        <button
          type="button"
          aria-label="回到顶部"
          onClick={scrollToTop}
          className="bottom-safe-offset-5 fixed right-4 z-40 flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow)] transition-transform active:scale-95 sm:right-6"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M12 19V5" />
            <path d="m5 12 7-7 7 7" />
          </svg>
        </button>
      )}
    </div>
  );
}

function Count({ value, label, hollow }: { value: number; label: string; hollow?: boolean }) {
  return (
    <span className="flex items-baseline gap-1.5">
      {/* 同存活:圆点只和标签成组上下居中,圆心对准文字中线 */}
      <span className="inline-flex items-center gap-1.5">
        {hollow && (
          <span
            aria-hidden
            className="inline-block h-2 w-2 shrink-0 rounded-full border-2 border-[var(--dead)]"
          />
        )}
        <span className="text-xs text-[var(--dim)] sm:text-sm">{label}</span>
      </span>
      <span className="text-lg font-semibold tracking-tight sm:text-xl">{value}</span>
    </span>
  );
}

// 筛选胶囊:选中底是一块量出来的胶囊,在选项之间滑动(换行、改尺寸都跟得上)。
function ChipRow({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef(new Map<string, HTMLButtonElement>());
  const [pill, setPill] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const measure = useCallback(() => {
    const el = btnRefs.current.get(value);
    setPill(
      el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null,
    );
  }, [value]);
  const optionsKey = options.map(([k]) => k).join("|");
  useLayoutEffect(measure, [measure, optionsKey]);
  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [measure]);

  return (
    <div>
      <span className="mb-2 block text-xs font-semibold text-[var(--dim)]">{label}</span>
      <div ref={boxRef} className="relative flex flex-wrap gap-1.5">
        {pill && (
          <span
            aria-hidden
            className="slide-pill"
            style={{
              width: pill.w,
              height: pill.h,
              transform: `translate(${pill.x}px, ${pill.y}px)`,
            }}
          />
        )}
        {options.map(([key, text]) => (
          <button
            key={key}
            ref={(el) => {
              if (el) btnRefs.current.set(key, el);
              else btnRefs.current.delete(key);
            }}
            type="button"
            aria-pressed={value === key}
            aria-label={`${label}:${text}`}
            onClick={() => onChange(key)}
            className={`relative z-10 min-h-10 rounded-full px-4 text-sm transition-colors duration-300 ${
              value === key
                ? "font-semibold text-[var(--on-text)]"
                : "bg-[var(--chip)] font-medium text-[var(--dim)]"
            }`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

type ConfigFile = { id: number; filename: string; content: string };

function NodeList({
  nodes,
  configById,
  onNotice,
}: {
  nodes: Node[];
  configById: Map<number, ConfigFile>;
  onNotice: (s: string) => void;
}) {
  return (
    <ul className="mt-4 space-y-3">
      {nodes.map((n) => (
        <NodeRow key={n.id} node={n} configFile={configById.get(n.id)} onNotice={onNotice} />
      ))}
    </ul>
  );
}

function NodeRow({
  node: n,
  configFile,
  onNotice,
}: {
  node: Node;
  configFile?: ConfigFile;
  onNotice: (s: string) => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["library"] });

  const check = useMutation({
    mutationFn: () => api.checkNode({ id: n.id }),
    onSuccess: ({ node }) =>
      onNotice(
        node.lastCheckOk == null
          ? `${n.hostname}:这次检测无结论`
          : `${n.hostname}:${node.lastCheckOk ? "连通" : "连不上,已进已失效库"} — ${node.checkDetail}`,
      ),
    onError: () => onNotice(`${n.hostname} 检测失败,请稍后再试`),
    onSettled: invalidate,
  });
  // 详情里系统保存用的 File, 名字同下载链接的规定格式。
  const shareFile = configFile
    ? new File([configFile.content], configFile.filename, { type: "application/x-openvpn-profile" })
    : null;
  const canShareFile = !!shareFile && typeof navigator !== "undefined" && !!navigator.canShare?.({ files: [shareFile] });
  const remove = useMutation({
    mutationFn: () => api.removeNode({ id: n.id }),
    onSuccess: () => onNotice(`已从库里删掉 ${n.hostname}`),
    onError: () => onNotice(`删 ${n.hostname} 失败`),
    onSettled: invalidate,
  });

  // 状态只靠三色加文字:连通是陶土实心点,失效是空心点,没结论是淡点。
  const alive = n.status !== "expired" && !!n.lastCheckOk;
  const dead = n.status === "expired" || n.lastCheckOk === false;

  return (
    <li className="card p-5">
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className={`mt-2 inline-block h-2.5 w-2.5 shrink-0 rounded-full ${
            alive
              ? "bg-[var(--clay)]"
              : dead
                ? "border-2 border-[var(--dead)]"
                : "bg-[var(--dead)]"
          }`}
        />
        <div className="min-w-0 flex-1">
          <div className="mono break-all text-base font-semibold tracking-tight">{n.hostname}</div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-[var(--chip)] px-2.5 py-1 text-xs font-semibold">
              {n.countryShort === "US" ? "US 美国" : n.countryShort === "JP" ? "JP 日本" : n.countryShort}
            </span>
            <span className="mono rounded-full border border-[var(--border)] px-2.5 py-1 text-xs text-[var(--dim)]">
              {n.proto.toUpperCase()}
              {n.port ? `:${n.port}` : ""}
            </span>
          </div>
          <p className="mt-3 text-sm font-medium">
            {n.region || n.city ? (
              <>
                {[n.region, n.city].filter(Boolean).join(" · ")}
                <span className="ml-1.5 text-xs text-[var(--dim)]">IP 定位估算</span>
              </>
            ) : (
              <span className="text-[var(--dim)]">位置未知</span>
            )}
          </p>
          <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
            Ping {n.ping || "—"}ms · Score {n.score.toLocaleString()} · 会话 {n.numSessions} · 在线{" "}
            {fmtUptime(n.uptimeMs)}
            {n.connectMs != null && n.lastCheckOk ? ` · 实测连接 ${n.connectMs}ms` : ""}
          </p>
          <p className="mt-1.5 text-xs leading-5">
            {n.lastCheckedAt ? (
              <>
                <span className={n.lastCheckOk ? "font-semibold" : "font-semibold text-[var(--dim)]"}>
                  {n.lastCheckOk == null ? "未验证" : n.lastCheckOk ? "✓ 连通" : "✕ 失效"}
                </span>{" "}
                <span className="text-[var(--dim)]">
                  {n.checkDetail} · {fmtTime(n.lastCheckedAt)}
                </span>
              </>
            ) : (
              <span className="text-[var(--dim)]">还没验证过</span>
            )}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-2xl font-semibold leading-7 tracking-tight">
            {Math.round(n.speedBps / 1_000_000).toLocaleString()}
          </div>
          <div className="mt-0.5 text-xs text-[var(--dim)]">Mbps</div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {/* 链接最后一段就是规定文件名 (服务端明文 key), 不带
            target="_blank": 新窗口导航会丢掉 download 属性。 */}
        <a
          href={n.downloadUrl}
          download={n.filename}
          aria-label={`下载 ${n.hostname} 的 ovpn 文件 ${n.filename}`}
          className="btn-primary"
        >
          下载 .ovpn
        </a>
        <button
          type="button"
          disabled={check.isPending}
          onClick={() => check.mutate()}
          aria-label={`检测 ${n.hostname} 存活`}
          className="btn-soft"
        >
          {check.isPending ? "检测中,约十几秒…" : "检测存活"}
        </button>
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${n.hostname} 详情`}
          onClick={() => setOpen(!open)}
          className="btn-ghost ml-auto px-2"
        >
          {open ? "收起详情" : "详情"}
        </button>
      </div>

      {open && (
        <div className="detail-open mt-4 text-sm">
          <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 rounded-[20px] bg-[var(--inset)] p-4 text-sm">
            <Detail k="IP" v={n.ip} mono />
            <Detail k="Remote" v={`${n.remoteHost}${n.port ? `:${n.port}` : ""} (${n.proto})`} mono />
            <Detail k="Country" v={`${n.countryLong} (${n.countryShort})`} />
            <Detail
              k="定位估算"
              v={
                n.region || n.city
                  ? `${[n.region, n.city].filter(Boolean).join(" · ")}(按 IP 数据库估算${n.geoAt ? `,${fmtTime(n.geoAt)} 查` : ""})`
                  : "未知(IP 数据库没查到)"
              }
            />
            <Detail k="LogType" v={n.logType || "—"} mono />
            <Detail k="Operator" v={n.operator || "—"} />
            {n.message && <Detail k="Message" v={n.message} />}
            <Detail k="TotalUsers" v={n.totalUsers.toLocaleString()} mono />
            <Detail k="TotalTraffic" v={fmtBytes(n.totalTraffic)} mono />
            <Detail k="验证方式" v={n.checkMethod === "tcp" ? "TCP 端口实连 (check-host.net)" : n.checkMethod === "list" ? "VPN Gate 名单 (UDP)" : "—"} />
            <Detail k="首次入库" v={fmtTime(n.firstSeenAt)} />
            <Detail k="名单最后见到" v={fmtTime(n.lastSeenAt)} />
            {n.expiredAt && <Detail k="进失效库" v={fmtTime(n.expiredAt)} />}
            {n.failCount > 0 && <Detail k="累计失效次数" v={String(n.failCount)} mono />}
          </dl>
          <div className="mt-4 flex flex-wrap gap-2">
            {canShareFile && shareFile && (
              <button
                type="button"
                aria-label={`保存或分享 ${n.hostname} 的 ovpn 文件`}
                onClick={() => {
                  navigator.share({ files: [shareFile] }).catch(() => {});
                }}
                className="btn-primary"
              >
                保存或分享文件
              </button>
            )}
            <button
              type="button"
              disabled={!configFile}
              aria-label={`复制 ${n.hostname} 的配置内容`}
              onClick={async () => {
                if (!configFile) return;
                const ok = await copyText(configFile.content);
                onNotice(ok ? `已复制 ${n.hostname} 的配置内容` : "复制失败,请用下载按钮");
              }}
              className="btn-soft"
            >
              {configFile ? "复制配置内容" : "读取配置中…"}
            </button>
          </div>
          <p className="mt-3 text-xs leading-5 text-[var(--dim)]">
            点「下载 .ovpn」保存的文件名就是 {n.filename}。想直接转交 OpenVPN 就用上面的保存或分享。
          </p>
          {confirmDelete ? (
            <div className="mt-4 flex flex-wrap items-center gap-2 rounded-[20px] bg-[var(--accent-tint)] p-4">
              <span className="w-full text-sm font-medium">确定把 {n.hostname} 从库里删掉?</span>
              <button
                type="button"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
                className="btn-primary"
              >
                确定删除
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="btn-ghost"
              >
                不删了
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              aria-label={`删除 ${n.hostname}`}
              className="btn-tint mt-4"
            >
              从库里删除
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function Detail({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-[var(--dim)]">{k}</dt>
      <dd className={`min-w-0 break-words ${mono ? "mono" : ""}`}>{v}</dd>
    </>
  );
}

// ---------------------------------------------------------------- 格式化

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtUptime(ms: number): string {
  if (!ms) return "—";
  const days = ms / 86_400_000;
  if (days >= 365) return `${(days / 365).toFixed(1)}年`;
  if (days >= 1) return `${Math.round(days)}天`;
  return `${Math.max(1, Math.round(ms / 3_600_000))}小时`;
}

function fmtBytes(bytes: number): string {
  if (!bytes) return "—";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let v = bytes;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

// 定位筛选选项: 按节点数从多到少, 空值并成「未知」放最后。
function countOptions(values: string[]): [string, string][] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const known = [...counts.entries()]
    .filter(([v]) => v)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"))
    .map(([v, n]) => [v, `${v} (${n})`] as [string, string]);
  const unknown = counts.get("") ?? 0;
  return unknown ? [...known, ["__unknown", `未知 (${unknown})`]] : known;
}

function logTypeLabel(t: string): string {
  const m = /^(\d+)\s*(weeks?|days?|months?)$/i.exec(t.trim());
  if (m) {
    const unit = (m[2] ?? "").toLowerCase();
    return `保留 ${m[1]} ${unit.startsWith("week") ? "周" : unit.startsWith("day") ? "天" : "个月"}`;
  }
  return t;
}

