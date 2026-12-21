DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE nodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hostname TEXT NOT NULL UNIQUE,
  ip TEXT NOT NULL,
  score INTEGER NOT NULL DEFAULT 0,
  ping INTEGER NOT NULL DEFAULT 0,
  speed_bps INTEGER NOT NULL DEFAULT 0,
  country_long TEXT NOT NULL,
  country_short TEXT NOT NULL,
  num_sessions INTEGER NOT NULL DEFAULT 0,
  uptime_ms INTEGER NOT NULL DEFAULT 0,
  total_users INTEGER NOT NULL DEFAULT 0,
  total_traffic INTEGER NOT NULL DEFAULT 0,
  log_type TEXT NOT NULL DEFAULT '',
  operator TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  proto TEXT NOT NULL DEFAULT 'other',
  remote_host TEXT NOT NULL DEFAULT '',
  port INTEGER NOT NULL DEFAULT 0,
  prefix TEXT NOT NULL DEFAULT 'other',
  ovpn TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expired_at INTEGER,
  last_checked_at INTEGER,
  last_check_ok INTEGER,
  check_method TEXT,
  check_detail TEXT NOT NULL DEFAULT '',
  connect_ms INTEGER,
  fail_count INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
