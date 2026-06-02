// PicFlow — Cloudflare Workers + D1 图片代理、管理与分享平台
import { getPublicGalleryHTML, getPublicAlbumHTML } from './public-page.js';

const CACHE_MAX_AGE = 86400;
const ADMIN_PAGE_HTML = getAdminPageHTML();
let dbInitialized = false;

// ─── 路由表 ──────────────────────────────────

const routes = [
  { method: "GET",    pattern: /^\/health$/,                                    handler: "handleRoot" },
  { method: "GET",    pattern: /^\/$/,                                          handler: "handlePublicGallery" },
  { method: "GET",    pattern: /^\/album\/(?<key>[^/]+)$/,                        handler: "handlePublicAlbum" },
  { method: "GET",    pattern: /^\/proxy$/,                                     handler: "handleProxy" },
  { method: "GET",    pattern: /^\/random$/,                                    handler: "handleRandom" },
  { method: "GET",    pattern: /^\/api\/albums$/,                              handler: "handlePublicAlbums" },
  { method: "GET",    pattern: /^\/api\/albums\/(?<key>[^/]+)$/,                 handler: "handlePublicAlbumDetail" },
  { method: "GET",    pattern: /^\/admin\/set-cookie$/,                         handler: "handleSetCookie" },
  { method: "GET",    pattern: /^\/admin\/cookie-status$/,                      handler: "handleCookieStatus" },
  { method: "GET",    pattern: /^\/admin$/,                                     handler: "handleAdminPage" },
  { method: "POST",   pattern: /^\/admin\/images\/add$/,                        handler: "handleAddImages" },
  { method: "DELETE", pattern: /^\/admin\/images\/(?<id>\d+)$/,                handler: "handleDeleteImage" },
  { method: "GET",    pattern: /^\/admin\/images$/,                             handler: "handleListImages" },
  { method: "POST",   pattern: /^\/admin\/albums$/,                             handler: "handleCreateAlbum" },
  { method: "GET",    pattern: /^\/admin\/albums$/,                             handler: "handleListAlbums" },
  { method: "DELETE", pattern: /^\/admin\/albums\/(?<id>\d+)$/,                handler: "handleDeleteAlbum" },
  { method: "POST",   pattern: /^\/admin\/albums\/(?<id>\d+)\/images$/,        handler: "handleAddToAlbum" },
  { method: "POST",   pattern: /^\/admin\/albums\/(?<id>\d+)\/scan-meta$/,     handler: "handleScanAlbumMeta" },
  { method: "GET",    pattern: /^\/admin\/albums\/(?<id>\d+)\/scan-meta\/status$/, handler: "handleScanAlbumMetaStatus" },
  { method: "DELETE", pattern: /^\/admin\/albums\/(?<id>\d+)\/images\/(?<imgId>\d+)$/, handler: "handleRemoveFromAlbum" },
  { method: "POST",   pattern: /^\/admin\/sync\/favorites$/,                    handler: "handleSyncFavorites" },
  { method: "POST",   pattern: /^\/admin\/login$/,                              handler: "handleAdminLogin" },
  { method: "POST",   pattern: /^\/admin\/logout$/,                             handler: "handleAdminLogout" },
  { method: "GET",    pattern: /^\/admin\/settings$/,                           handler: "handleGetSettings" },
  { method: "POST",   pattern: /^\/admin\/settings$/,                           handler: "handleSaveSettings" },
  { method: "PATCH",  pattern: /^\/admin\/images\/(?<id>\d+)$/,                handler: "handleUpdateImage" },
  { method: "POST",   pattern: /^\/admin\/images\/(?<id>\d+)\/refresh-meta$/,  handler: "handleRefreshImageMeta" },
  { method: "GET",    pattern: /^\/admin\/images\/(?<id>\d+)$/,                handler: "handleGetImage" },
  { method: "PUT",    pattern: /^\/admin\/albums\/(?<id>\d+)$/,                handler: "handleUpdateAlbum" },
  { method: "POST",   pattern: /^\/admin\/albums\/(?<id>\d+)\/public$/,        handler: "handleToggleAlbumPublic" },
  { method: "POST",   pattern: /^\/admin\/images\/fix-missing$/,               handler: "handleFixMissingMeta" },
  { method: "GET",    pattern: /^\/admin\/images\/fix-missing\/status$/,       handler: "handleFixMissingMetaStatus" },
  { method: "POST",   pattern: /^\/admin\/images\/batch-delete$/,               handler: "handleBatchDeleteImages" },
  { method: "POST",   pattern: /^\/admin\/images\/batch-albums$/,               handler: "handleBatchAlbumImages" },
];

function matchRoute(method, pathname) {
  for (const r of routes) {
    const m = pathname.match(r.pattern);
    if (r.method === method && m) return { handler: r.handler, params: m.groups || {} };
  }
  return null;
}

// ─── DDL 初始化 ─────────────────────────────

const DDL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wh_id TEXT, source TEXT NOT NULL DEFAULT 'unknown',
    url TEXT NOT NULL, thumbnail TEXT,
    width INTEGER, height INTEGER, ratio TEXT,
    category TEXT DEFAULT 'pc', ratio_group TEXT DEFAULT 'unknown',
    purity TEXT DEFAULT 'sfw',
    wh_category TEXT, tags_raw TEXT DEFAULT '[]',
    created_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_img_url ON images(url)`,
  `CREATE INDEX IF NOT EXISTS idx_img_category ON images(category)`,
  `CREATE INDEX IF NOT EXISTS idx_img_purity ON images(purity)`,
  `CREATE INDEX IF NOT EXISTS idx_img_ratio_group ON images(ratio_group)`,
  `CREATE TABLE IF NOT EXISTS albums (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE, description TEXT DEFAULT '',
    cover TEXT, created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS album_images (
    album_id INTEGER NOT NULL, image_id INTEGER NOT NULL,
    sort_order INTEGER DEFAULT 0,
    PRIMARY KEY (album_id, image_id),
    FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE CASCADE,
    FOREIGN KEY (image_id) REFERENCES images(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_album_img_image ON album_images(image_id)`,
  `CREATE TABLE IF NOT EXISTS image_tags (
    image_id INTEGER NOT NULL, tag TEXT NOT NULL,
    PRIMARY KEY (image_id, tag),
    FOREIGN KEY (image_id) REFERENCES images(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tag ON image_tags(tag)`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT DEFAULT (datetime('now'))
  )`,
];

async function ensureDB(env) {
  if (!env.DB) return false;
  if (dbInitialized) return true;
  for (const sql of DDL_STATEMENTS) {
    await env.DB.prepare(sql).run();
  }
  // migration: add ratio_group to existing tables (safe to re-run)
  try { await env.DB.prepare("ALTER TABLE images ADD COLUMN ratio_group TEXT DEFAULT 'unknown'").run(); } catch {}
  try { await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_img_ratio_group ON images(ratio_group)").run(); } catch {}
  // migration: add is_public to albums
  try { await env.DB.prepare("ALTER TABLE albums ADD COLUMN is_public INTEGER DEFAULT 0").run(); } catch {}
  // migration: add alias to albums
  try { await env.DB.prepare("ALTER TABLE albums ADD COLUMN alias TEXT DEFAULT ''").run(); } catch {}
  try { await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_album_alias ON albums(alias) WHERE alias != ''").run(); } catch {}
  // migration: add views counter to albums
  try { await env.DB.prepare("ALTER TABLE albums ADD COLUMN views INTEGER DEFAULT 0").run(); } catch {}
  dbInitialized = true;
  return true;
}

// ─── 工具函数 ─────────────────────────────

function parseList(str) {
  if (!str || !str.trim()) return [];
  return str.split(",").map(s => s.trim()).filter(Boolean);
}

async function loadConfig(env) {
  const cfg = {
    wallhavenApiKey: env.WALLHAVEN_API_KEY || "",
    wallhavenUsername: env.WALLHAVEN_USERNAME || "",
    adminSecret: env.ADMIN_SECRET || "",
    allowedHosts: parseList(env.ALLOWED_HOSTS),
    allowedOrigins: parseList(env.ALLOWED_ORIGINS),
    disableOriginCheck: (env.DISABLE_ORIGIN_CHECK || "").trim().toLowerCase() === "true",
    wallhavenCookie: "",
  };
  // D1 中的值覆盖 env 变量（首次部署无表时静默跳过）
  if (env.DB) {
    try {
      const rows = await env.DB.prepare("SELECT key, value FROM settings").all();
      if (rows.results) {
        for (const r of rows.results) {
          if (r.key === "admin_secret" && r.value) cfg.adminSecret = r.value;
          if (r.key === "wallhaven_api_key" && r.value) cfg.wallhavenApiKey = r.value;
          if (r.key === "wallhaven_username" && r.value) cfg.wallhavenUsername = r.value;
          if (r.key === "wallhaven_cookie" && r.value) cfg.wallhavenCookie = r.value;
          if (r.key === "allowed_hosts" && r.value) cfg.allowedHosts = parseList(r.value);
          if (r.key === "allowed_origins" && r.value) cfg.allowedOrigins = parseList(r.value);
          if (r.key === "disable_origin_check" && r.value) cfg.disableOriginCheck = r.value === "true";
        }
      }
    } catch {}
  }
  return cfg;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
}

function html(body, status = 200) {
  return new Response(body, {
    status, headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function isPrivateHost(hostname) {
  const p = [/^localhost$/i, /^127\./, /^10\./, /^172\.(1[6-9]|2\d|3[01])\./,
    /^192\.168\./, /^169\.254\./, /^0\.0\.0\.0$/, /^::1$/,
    /^fc00:/i, /^fe80:/i, /\.internal$/i, /\.local$/i];
  return p.some(r => r.test(hostname));
}

function isOriginAllowed(origin, list) {
  if (!origin) return false;
  for (const p of list) {
    if (p === origin) return true;
    if (p.includes("*")) {
      const re = "^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/:\\s]+") + "$";
      if (new RegExp(re).test(origin)) return true;
    }
  }
  return false;
}

function buildHeaders(contentType, contentLength, cacheStatus) {
  const h = new Headers({
    "Content-Type": contentType || "image/jpeg",
    "Cache-Control": `public, max-age=${CACHE_MAX_AGE}`,
    "X-Cache": cacheStatus, "X-Proxied-By": "CF-Worker",
  });
  if (contentLength) h.set("Content-Length", contentLength);
  return h;
}

function addCorsHeaders(response, origin, cfg) {
  const h = new Headers(response.headers);
  const useWhitelist = !cfg.disableOriginCheck && cfg.allowedOrigins.length > 0;
  h.set("Access-Control-Allow-Origin", useWhitelist && origin ? origin : "*");
  h.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  h.set("Access-Control-Allow-Headers", "Content-Type");
  if (useWhitelist) h.set("Vary", "Origin");
  return new Response(response.body, { status: response.status, headers: h });
}

function handleCors(request, cfg) {
  const origin = request.headers.get("Origin") || "*";
  const useWhitelist = !cfg.disableOriginCheck && cfg.allowedOrigins.length > 0;
  const allowOrigin = useWhitelist
    ? isOriginAllowed(origin, cfg.allowedOrigins) ? origin : null
    : "*";
  if (!allowOrigin) return new Response(null, { status: 403 });
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": allowOrigin,
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      ...(useWhitelist ? { Vary: "Origin" } : {}),
    },
  });
}

function checkSecret(url, cfg, request) {
  if (!cfg.adminSecret) return false;
  if (request) {
    const cookie = request.headers.get("Cookie") || "";
    const m = cookie.match(/\badmin_token=([^;]+)/);
    if (m && m[1] === cfg.adminSecret) return true;
  }
  return url.searchParams.get("secret") === cfg.adminSecret;
}

// ─── Wallhaven URL / API 工具 ──────────────

function extractWhId(urlStr) {
  const m = urlStr.match(/wallhaven-([a-z0-9]+)\./i);
  return m ? m[1] : null;
}

function urlToThumb(urlStr) {
  const id = extractWhId(urlStr);
  if (!id) return null;
  const sub = id.slice(0, 2);
  return `https://th.wallhaven.cc/small/${sub}/${id}.jpg`;
}

async function fetchWhMetadata(whId, apiKey) {
  if (!apiKey || !whId) return null;
  try {
    const res = await fetch(`https://wallhaven.cc/api/v1/w/${whId}?apikey=${apiKey}`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.data) return null;
    return data.data;
  } catch { return null; }
}

function classifyCategory(width, height) {
  if (!width || !height) return "pc";
  return width > height ? "pc" : "mobile";
}

function classifyRatioGroup(width, height) {
  if (!width || !height) return "unknown";
  const r = width / height;
  // 竖屏 / portrait
  if (width < height) {
    if (r <= 0.5) return "tall";
    return "portrait";
  }
  // 近方屏
  if (r < 1.26) return "square";
  // 横屏 / PC
  if (r < 2.0) return "standard";
  if (r < 3.0) return "ultrawide";
  return "superwide";
}

async function fetchWhCollections(apiKey) {
  const res = await fetch(`https://wallhaven.cc/api/v1/collections?apikey=${apiKey}`, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (!res.ok) throw new Error(`Failed to fetch collections: ${res.status}`);
  return (await res.json()).data || [];
}

async function fetchCollectionPage(username, collectionId, page, apiKey) {
  const url = `https://wallhaven.cc/api/v1/collections/${username}/${collectionId}?apikey=${apiKey}&page=${page}&purity=111`;
  console.log("[sync] fetching:", url.replace(apiKey, "***"));
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  console.log("[sync] response status:", res.status);
  if (!res.ok) {
    const text = await res.text().catch(()=>"");
    console.log("[sync] response body:", text.slice(0,500));
    throw new Error(`Failed to fetch collection: ${res.status} — ${text.slice(0,200)}`);
  }
  return await res.json();
}

// ─── Cookie 管理 ───────────────────────────

async function getCookie(env) {
  if (!env.DB) return "";
  try {
    const r = await env.DB.prepare("SELECT value FROM settings WHERE key='wallhaven_cookie'").first();
    return r?.value || "";
  } catch { return ""; }
}

async function saveCookie(env, cookie) {
  if (!env.DB || !cookie) return;
  try {
    await env.DB.prepare("INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES ('wallhaven_cookie',?,datetime('now'))").bind(cookie).run();
  } catch {}
}

function mergeCookies(existing, setCookieHeaders) {
  const map = new Map();
  for (const pair of existing.split(";")) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k) map.set(k, v);
  }
  for (const header of setCookieHeaders) {
    const first = header.split(";")[0].trim();
    const idx = first.indexOf("=");
    if (idx === -1) continue;
    const k = first.slice(0, idx).trim();
    const v = first.slice(idx + 1).trim();
    if (k) map.set(k, v);
  }
  return Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join("; ");
}

// ─── 批量处理图片添加（支持任意来源）───────────

async function processImageUrls(urls, apiKey, env, manualCategory, ctx) {
  const results = { total: urls.length, added: 0, skipped: 0, errors: [] };

  // 预查哪些 URL 已存在
  const existingMap = new Map();
  for (let i = 0; i < urls.length; i += 99) {
    const batch = urls.slice(i, i + 99);
    const r = await env.DB.prepare(
      `SELECT url,id FROM images WHERE url IN (${batch.map(() => "?").join(",")})`
    ).bind(...batch).all();
    for (const row of r.results || []) existingMap.set(row.url, row.id);
  }

  // 过滤掉已存在的，只处理新图片
  const newUrls = urls.filter(u => !existingMap.has(u.trim()));

  if (newUrls.length === 0) {
    results.skipped = urls.length;
    return results;
  }

  const CONCURRENCY = 3;
  const BATCH_DELAY = 4000; // 4s 间隔，3 并发 ≈ 0.75 req/s ≤ 45/min
  const MAX_INLINE_MS = 20000; // 最多内联跑 20s，剩余 waitUntil
  const startTime = Date.now();
  let allItems = [];

  // 第一阶段：构建 items（含元数据获取）
  for (let i = 0; i < newUrls.length; i += CONCURRENCY) {
    const elapsed = Date.now() - startTime;
    const isInline = elapsed < MAX_INLINE_MS;
    const chunk = newUrls.slice(i, i + CONCURRENCY);

    const items = await Promise.all(chunk.map(async (rawUrl) => {
      const u = rawUrl.trim();
      if (!u) return null;
      const isWh = u.includes("wallhaven.cc");
      let width = null, height = null, purity = "sfw", whCategory = null,
          tagsRaw = "[]", whId = null, thumbnail = null;

      if (isWh) {
        whId = extractWhId(u);
        thumbnail = urlToThumb(u);
        if (whId && apiKey) {
          const meta = await fetchWhMetadata(whId, apiKey);
          if (meta) {
            width = meta.dimension_x; height = meta.dimension_y;
            purity = meta.purity || "sfw"; whCategory = meta.category;
            thumbnail = meta.thumbs?.small || thumbnail;
            tagsRaw = JSON.stringify((meta.tags || []).map(t => t.name));
          } else {
            // 没取到元数据，稍后异步补
          }
        }
      }
      const source = isWh ? "wallhaven" : "unknown";
      let category;
      if (manualCategory && manualCategory !== "auto") {
        category = manualCategory;
      } else {
        category = classifyCategory(width, height);
      }
      const ratio = width && height ? (width / height).toFixed(2) : null;
      return { whId, source, url: u, thumbnail, width, height, ratio, category, purity, whCategory, tagsRaw, ratio_group: classifyRatioGroup(width, height) };
    }));

    allItems.push(...items.filter(Boolean));

    // 内联阶段等待延迟；超时后转 waitUntil，不再等待
    if (isInline && i + CONCURRENCY < newUrls.length) {
      await new Promise(r => setTimeout(r, BATCH_DELAY));
    }
  }

  // 第二阶段：写入数据库
  for (const item of allItems) {
    try {
      const r = await env.DB.prepare(`
        INSERT INTO images (wh_id,source,url,thumbnail,width,height,ratio,category,ratio_group,purity,wh_category,tags_raw)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      `).bind(
        item.whId, item.source, item.url, item.thumbnail,
        item.width, item.height, item.ratio, item.category,
        item.ratio_group, item.purity, item.whCategory, item.tagsRaw,
      ).run();
      results.added++;
      const newId = r.meta.last_row_id;
      if (item.tagsRaw !== "[]" && item.tagsRaw !== undefined) {
        try {
          const tags = JSON.parse(item.tagsRaw);
          if (tags.length > 0) {
            const tagStmt = env.DB.prepare("INSERT OR IGNORE INTO image_tags (image_id,tag) VALUES (?,?)");
            await env.DB.batch(tags.map(t => tagStmt.bind(newId, t)));
          }
        } catch {}
      }
    } catch (e) {
      results.errors.push({ url: item.url, error: e.message });
    }
  }

  // 第三阶段：内联处理完后，若还有批次的元数据没取到需要补的，走 waitUntil
  // 从 allItems 中找 whId 不为空且 width 为 null 的
  const pendingWhIds = [...new Set(
    allItems.filter(i => i.whId && !i.width && apiKey).map(i => i.whId)
  )];

  if (pendingWhIds.length > 0 && ctx) {
    ctx.waitUntil(refreshMetadataBatch(pendingWhIds, apiKey, env));
  }

  return results;
}

async function refreshMetadataBatch(whIds, apiKey, env) {
  for (const whId of whIds) {
    await new Promise(r => setTimeout(r, 1500));
    const meta = await fetchWhMetadata(whId, apiKey);
    if (!meta) continue;
    const ratio = meta.dimension_x && meta.dimension_y
      ? (meta.dimension_x / meta.dimension_y).toFixed(2) : null;
    await env.DB.prepare(`
      UPDATE images SET width=?,height=?,ratio=?,purity=?,
        wh_category=?,thumbnail=COALESCE(?,thumbnail),tags_raw=?,ratio_group=?,
        category=COALESCE(?,category)
      WHERE wh_id=? AND width IS NULL
    `).bind(
      meta.dimension_x, meta.dimension_y, ratio,
      meta.purity || "sfw", meta.category || null,
      meta.thumbs?.small || null,
      JSON.stringify((meta.tags || []).map(t => t.name)),
      classifyRatioGroup(meta.dimension_x, meta.dimension_y),
      classifyCategory(meta.dimension_x, meta.dimension_y),
      whId,
    ).run();
    if (meta.tags && meta.tags.length > 0) {
      const img = await env.DB.prepare("SELECT id FROM images WHERE wh_id=?").bind(whId).first();
      if (img) {
        const tagStmt = env.DB.prepare("INSERT OR IGNORE INTO image_tags (image_id,tag) VALUES (?,?)");
        await env.DB.batch(meta.tags.map(t => tagStmt.bind(img.id, t.name)));
      }
    }
  }
}

// ─── 路由处理函数 ─────────────────────────

async function handleRoot(request, env, ctx, params, url, cfg) {
  return json({ status: "ok", message: "Image Proxy is running." });
}

// ── 代理 ──────────────────────────────────

async function handleProxy(request, env, ctx, params, url, cfg) {
  const targetUrl = url.searchParams.get("url");
  if (!targetUrl) return json({ error: 'Missing "url" parameter' }, 400);

  let parsedTarget;
  try { parsedTarget = new URL(targetUrl); }
  catch { return json({ error: "Invalid URL" }, 400); }

  if (parsedTarget.protocol !== "https:") return json({ error: "Only HTTPS allowed" }, 403);
  if (isPrivateHost(parsedTarget.hostname)) return json({ error: "Private address not allowed" }, 403);
  if (cfg.allowedHosts.length > 0 && !cfg.allowedHosts.includes(parsedTarget.hostname))
    return json({ error: `Host not allowed: ${parsedTarget.hostname}` }, 403);

  if (!cfg.disableOriginCheck && cfg.allowedOrigins.length > 0) {
    let origin = request.headers.get("Origin") || "";
    if (!origin) {
      const ref = request.headers.get("Referer") || "";
      if (ref) try { origin = new URL(ref).origin; } catch {}
    }
    if (!origin) {
      // <img> 标签请求（referrerpolicy=no-referrer）既无 Origin 也无 Referer。
      // 此时检查 Host 是否同源，仅同源请求放行。
      try {
        const reqUrl = new URL(request.url);
        const host = request.headers.get("Host") || "";
        if (host === reqUrl.host) origin = reqUrl.origin; // 视为同源
      } catch { /* 留空，后续 reject */ }
    }
    if (!isOriginAllowed(origin, cfg.allowedOrigins))
      return json({ error: `Origin not allowed: ${origin}` }, 403);
  }

  const requestOrigin = request.headers.get("Origin") || "";
  const cache = caches.default;
  const cacheKey = new Request(targetUrl);
  const cached = await cache.match(cacheKey);
  if (cached) {
    return addCorsHeaders(
      new Response(cached.body, {
        status: cached.status,
        headers: buildHeaders(
          cached.headers.get("Content-Type"),
          cached.headers.get("Content-Length"), "HIT"
        ),
      }), requestOrigin, cfg,
    );
  }

  const isWallhaven = parsedTarget.hostname.endsWith("wallhaven.cc");
  const isApiEndpoint = parsedTarget.pathname.startsWith("/api/");
  const fetchHeaders = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    Referer: isWallhaven ? `${parsedTarget.protocol}//wallhaven.cc/` : `${parsedTarget.protocol}//${parsedTarget.hostname}/`,
    Accept: "image/webp,image/apng,image/*,*/*;q=0.8",
    "Accept-Encoding": "gzip, deflate, br",
  };

  if (isWallhaven) {
    if (isApiEndpoint && cfg.wallhavenApiKey) fetchHeaders["X-API-Key"] = cfg.wallhavenApiKey;
    else if (!isApiEndpoint) {
      const cookie = await getCookie(env);
      if (cookie) fetchHeaders["Cookie"] = cookie;
    }
  }

  let originResponse;
  try {
    originResponse = await fetch(new Request(targetUrl, {
      method: "GET", headers: fetchHeaders, redirect: "follow",
    }));
  } catch (e) {
    return json({ error: `Failed to fetch origin: ${e.message}` }, 502);
  }

  if (!originResponse.ok) {
    return json({
      error: `Origin returned ${originResponse.status}: ${originResponse.statusText}`,
      target: targetUrl,
      hint: originResponse.status === 403
        ? "源站拒绝访问，可能原因：1) Cookie 未初始化或已彻底过期，请重新调用 /admin/set-cookie  2) 源站封禁了 Cloudflare 出口 IP"
        : originResponse.status === 404 ? "图片不存在或已被删除" : undefined,
    }, originResponse.status);
  }

  if (isWallhaven && !isApiEndpoint) {
    const setCookieHeaders = originResponse.headers.getAll
      ? originResponse.headers.getAll("Set-Cookie")
      : [originResponse.headers.get("Set-Cookie")].filter(Boolean);
    if (setCookieHeaders.length > 0) {
      ctx.waitUntil((async () => {
        const existing = await getCookie(env);
        await saveCookie(env, mergeCookies(existing, setCookieHeaders));
      })());
    }
  }

  const contentType = originResponse.headers.get("Content-Type") || "";
  if (!contentType.startsWith("image/"))
    return json({ error: `Not an image: ${contentType}` }, 415);

  const contentLength = originResponse.headers.get("Content-Length");
  const baseRes = new Response(originResponse.body, {
    status: 200, headers: buildHeaders(contentType, contentLength, "MISS"),
  });
  ctx.waitUntil(cache.put(cacheKey, baseRes.clone()));

  return addCorsHeaders(baseRes, requestOrigin, cfg);
}

// ── 随机壁纸 ──────────────────────────────

async function handleRandom(request, env, ctx, params, url, cfg) {
  let category = url.searchParams.get("category");
  const purity = url.searchParams.get("purity");
  const album = url.searchParams.get("album");
  const tag = url.searchParams.get("tag");
  const ratioGroup = url.searchParams.get("ratio_group");
  const doRedirect = url.searchParams.get("redirect") === "1";
  const useProxy = url.searchParams.get("proxy") !== "0";

  if (!env.DB) return json({ error: "DB not configured" }, 503);

  // 未指定 category 时，根据 User-Agent 自动判断设备
  if (!category) {
    const ua = (request.headers.get("User-Agent") || "").toLowerCase();
    category = /mobile|android|iphone|ipad|phone/i.test(ua) ? "mobile" : "pc";
  }

  const wheres = [];
  const binds = [];

  if (category) { wheres.push("i.category = ?"); binds.push(category); }
  if (purity) {
    const list = purity.split(",").filter(Boolean);
    if (list.length) {
      wheres.push(`i.purity IN (${list.map(() => "?").join(",")})`);
      binds.push(...list);
    }
  }
  if (album) {
    const albumRec = await env.DB.prepare("SELECT * FROM albums WHERE alias=?").bind(album).first();
    if (!albumRec) return json({ error: "Album not found" }, 404);
    if (!albumRec.is_public && !checkSecret(url, cfg, request)) {
      return json({ error: "Album not found" }, 404);
    }
    wheres.push("i.id IN (SELECT ai.image_id FROM album_images ai JOIN albums a ON ai.album_id=a.id WHERE a.alias=?)");
    binds.push(album);
  }
  if (ratioGroup) {
    const rgList = ratioGroup.split(",").filter(Boolean);
    if (rgList.length === 1) {
      wheres.push("i.ratio_group = ?"); binds.push(rgList[0]);
    } else {
      wheres.push(`i.ratio_group IN (${rgList.map(() => "?").join(",")})`);
      binds.push(...rgList);
    }
  }

  if (tag) {
    const list = tag.split(",").filter(Boolean);
    if (list.length) {
      wheres.push(`i.id IN (SELECT image_id FROM image_tags WHERE tag IN (${list.map(() => "?").join(",")}))`);
      binds.push(...list);
    }
  }

  const where = wheres.length ? "WHERE " + wheres.join(" AND ") : "";
  const sql = `SELECT i.* FROM images i ${where} ORDER BY RANDOM() LIMIT 1`;
  const result = await env.DB.prepare(sql).bind(...binds).all();
  if (!result.results || !result.results.length)
    return json({ error: "No matching images found" }, 404);

  const img = result.results[0];
  const baseUrl = `${url.protocol}//${url.host}`;
  const imgUrl = useProxy ? `${baseUrl}/proxy?url=${encodeURIComponent(img.url)}` : img.url;
  const tagsResult = await env.DB.prepare(
    "SELECT tag FROM image_tags WHERE image_id=? ORDER BY tag"
  ).bind(img.id).all();
  const tags = (tagsResult.results || []).map(r => r.tag);

  if (doRedirect) {
    return new Response(null, {
      status: 302,
      headers: { Location: imgUrl, "Access-Control-Allow-Origin": "*" },
    });
  }

  return json({
    id: img.id,
    url: imgUrl,
    raw_url: img.url,
    thumbnail: img.thumbnail,
    width: img.width,
    height: img.height,
    ratio: img.ratio,
    category: img.category,
    ratio_group: img.ratio_group,
    purity: img.purity,
    tags,
    source: img.source,
  });
}

// ── 公开图册列表 ──────────────────────────

async function handlePublicAlbums(request, env, ctx, params, url, cfg) {
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  const r = await env.DB.prepare(`
    SELECT a.id,a.alias,a.name,a.description,a.cover,a.created_at,
      (SELECT COUNT(*) FROM album_images WHERE album_id=a.id) AS image_count
    FROM albums a ORDER BY a.updated_at DESC
  `).all();
  return json({ albums: r.results || [] });
}

async function handlePublicAlbumDetail(request, env, ctx, params, url, cfg) {
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  const albumKey = params.key;
  const album = await env.DB.prepare("SELECT * FROM albums WHERE alias=? OR id=?").bind(albumKey, albumKey).first();
  if (!album) return json({ error: "Album not found" }, 404);
  ctx.waitUntil(env.DB.prepare("UPDATE albums SET views=views+1 WHERE id=?").bind(album.id).run());
  const images = await env.DB.prepare(`
    SELECT i.* FROM images i
    JOIN album_images ai ON ai.image_id=i.id
    WHERE ai.album_id=? ORDER BY ai.sort_order, i.id
  `).bind(album.id).all();
  return json({ album: { ...album, views: (album.views || 0) + 1 }, images: images.results || [] });
}

// ── Admin: set-cookie ─────────────────────

async function handleSetCookie(request, env, ctx, params, url, cfg) {
  if (!cfg.adminSecret) return json({ error: "ADMIN_SECRET not configured" }, 503);
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  const cookie = url.searchParams.get("cookie");
  if (!cookie) return json({ error: 'Missing "cookie" parameter' }, 400);
  await saveCookie(env, cookie);
  return json({ success: true, message: "Cookie saved." });
}

// ── Admin: cookie-status ──────────────────

async function handleCookieStatus(request, env, ctx, params, url, cfg) {
  if (!cfg.adminSecret) return json({ error: "ADMIN_SECRET not configured" }, 503);
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  const cookie = await getCookie(env);
  return json({ has_cookie: !!cookie, preview: cookie ? cookie.slice(0, 20) + "..." : null });
}

// ── Admin: 登录（Cookie 认证）────────────

async function handleAdminLogin(request, env, ctx, params, url, cfg) {
  if (!cfg.adminSecret) return json({ error: "ADMIN_SECRET not configured" }, 503);
  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Invalid JSON" }, 400); }
  if (body.secret !== cfg.adminSecret) return json({ error: "Invalid secret" }, 401);
  const cookie = `admin_token=${cfg.adminSecret}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400`;
  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Set-Cookie": cookie },
  });
}

// ── Admin: 退出登录 ────────────────────────

async function handleAdminLogout(request, env, ctx, params, url, cfg) {
  const cookie = `admin_token=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;
  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Set-Cookie": cookie },
  });
}

// ── Admin: 获取设置 ────────────────────────

async function handleGetSettings(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  const keys = ["admin_secret","wallhaven_api_key","wallhaven_username","wallhaven_cookie","allowed_hosts","allowed_origins","disable_origin_check"];
  const result = {};
  for (const k of keys) result[k] = "";
  if (env.DB) {
    try {
      const rows = await env.DB.prepare(`SELECT key, value FROM settings WHERE key IN (${keys.map(()=>"?").join(",")})`).bind(...keys).all();
      if (rows.results) for (const r of rows.results) result[r.key] = r.value;
    } catch {}
  }
  // 仅 admin_secret 掩码显示，其它字段原文返回
  const masked = {};
  for (const [k, v] of Object.entries(result)) {
    if (k === "admin_secret") masked[k] = v ? v.slice(0, 4) + "****" : "";
    else masked[k] = v || "";
  }
  return json({ ...masked, _has_cookie: !!result.wallhaven_cookie });
}

// ── Admin: 保存设置 ────────────────────────

async function handleSaveSettings(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Invalid JSON" }, 400); }
  const allowed = ["admin_secret","wallhaven_api_key","wallhaven_username","wallhaven_cookie","allowed_hosts","allowed_origins","disable_origin_check"];
  const stmt = env.DB.prepare("INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES (?,?,datetime('now'))");
  const batch = [];
  for (const k of allowed) {
    if (body[k] !== undefined) {
      batch.push(stmt.bind(k, body[k]));
    }
  }
  if (batch.length) await env.DB.batch(batch);
  return json({ success: true });
}

// ── Admin: 管理页面 HTML ──────────────────

async function handleAdminPage(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return html(ADMIN_PAGE_HTML.replace("{{SECRET_OK}}", "false"), 200);
  return html(ADMIN_PAGE_HTML.replace("{{SECRET_OK}}", "true"), 200);
}

// ── Admin: 批量添加图片 ───────────────────

async function handleAddImages(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  let text;
  try { text = await request.text(); }
  catch { return json({ error: "Cannot read body" }, 400); }

  let urls = [];
  const ct = request.headers.get("Content-Type") || "";
  if (ct.includes("application/json")) {
    try {
      const body = JSON.parse(text);
      urls = Array.isArray(body.urls) ? body.urls : (Array.isArray(body) ? body : [text]);
    } catch { urls = [text]; }
  } else {
    urls = text.split("\n").map(s => s.trim()).filter(Boolean);
  }

  if (!urls.length) return json({ error: "No URLs provided" }, 400);
  const manualCategory = url.searchParams.get("category") || "auto";
  if (!["auto", "pc", "mobile"].includes(manualCategory)) {
    return json({ error: 'category must be auto, pc, or mobile' }, 400);
  }
  const results = await processImageUrls(urls, cfg.wallhavenApiKey, env, manualCategory, ctx);

  // 如果指定了图册，将本次所有图片（新增+已存在）关联到图册
  const albumId = url.searchParams.get("album_id");
  let linked = 0;
  if (albumId && results.total > 0) {
    // 分批查找图库 ID，避免 D1 绑定变量超限（最多 100）
    const allIds = [];
    const batchSize = 90;
    for (let i = 0; i < urls.length; i += batchSize) {
      const batch = urls.slice(i, i + batchSize);
      const ids = await env.DB.prepare(
        `SELECT id FROM images WHERE url IN (${batch.map(() => "?").join(",")})`
      ).bind(...batch).all();
      if (ids.results) allIds.push(...ids.results);
    }
    if (allIds.length > 0) {
      // 分批关联图册，同样避免 D1 batch 超限
      for (let i = 0; i < allIds.length; i += batchSize) {
        const batch = allIds.slice(i, i + batchSize);
        const stmt = env.DB.prepare("INSERT OR IGNORE INTO album_images (album_id,image_id) VALUES (?,?)");
        const batchResult = await env.DB.batch(batch.map(img => stmt.bind(albumId, img.id)));
        linked += batchResult.reduce((n, r) => n + (r.meta?.changes || 0), 0);
      }
      await env.DB.prepare("UPDATE albums SET updated_at=datetime('now') WHERE id=?").bind(albumId).run();
    }
  }

  return json({ success: true, ...results, linked });
}

// ── Admin: 删除图片 ──────────────────────

async function handleDeleteImage(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  const id = params.id;
  await env.DB.prepare("DELETE FROM images WHERE id=?").bind(id).run();
  return json({ success: true });
}

// ── Admin: 批量删除图片 ──────────────────

async function handleBatchDeleteImages(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Invalid JSON" }, 400); }
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length === 0) return json({ error: "ids required" }, 400);
  const placeholders = ids.map(() => "?").join(",");
  await env.DB.prepare(`DELETE FROM images WHERE id IN (${placeholders})`).bind(...ids).run();
  return json({ success: true, deleted: ids.length });
}

// ── Admin: 批量绑定图册 ──────────────────

async function handleBatchAlbumImages(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Invalid JSON" }, 400); }
  const ids = body.ids;
  const albumIds = body.album_ids || [];
  if (!Array.isArray(ids) || ids.length === 0) return json({ error: "ids required" }, 400);
  if (!Array.isArray(albumIds)) return json({ error: "album_ids must be array" }, 400);
  const delStmt = env.DB.prepare("DELETE FROM album_images WHERE image_id=?");
  const insStmt = env.DB.prepare("INSERT OR IGNORE INTO album_images (album_id,image_id) VALUES (?,?)");
  const batch = [];
  for (const id of ids) {
    batch.push(delStmt.bind(id));
    for (const aid of albumIds) {
      batch.push(insStmt.bind(aid, id));
    }
  }
  await env.DB.batch(batch);
  if (albumIds.length) {
    const now = new Date().toISOString();
    const updStmt = env.DB.prepare("UPDATE albums SET updated_at=? WHERE id=?");
    await env.DB.batch(albumIds.map(aid => updStmt.bind(now, aid)));
  }
  return json({ success: true, affected: ids.length });
}

// ── Admin: 列出图片 ──────────────────────

async function handleListImages(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  const page = parseInt(url.searchParams.get("page") || "1", 10);
  const idsOnly = url.searchParams.get("ids_only");
  const maxPerPage = idsOnly === "1" ? 10000 : 100;
  const perPage = Math.min(parseInt(url.searchParams.get("per_page") || "24", 10), maxPerPage);
  const albumId = url.searchParams.get("album_id");
  const category = url.searchParams.get("category");
  const ratioGroup = url.searchParams.get("ratio_group");
  const missingMeta = url.searchParams.get("missing_meta");
  const noAlbum = url.searchParams.get("no_album");
  const offset = (page - 1) * perPage;

  const wheres = [];
  const binds = [];

  if (albumId && !noAlbum) { wheres.push("ai.album_id=?"); binds.push(albumId); }
  if (category) { wheres.push("i.category=?"); binds.push(category); }
  if (ratioGroup) { wheres.push("i.ratio_group=?"); binds.push(ratioGroup); }
  if (missingMeta === "1") { wheres.push("(i.width IS NULL OR i.ratio_group IS NULL OR i.ratio_group='unknown' OR i.category IS NULL OR i.category='')"); }
  if (noAlbum === "1") { wheres.push("i.id NOT IN (SELECT image_id FROM album_images)"); }

  const selectFields = idsOnly === "1" ? "i.id" : "i.*";
  let sql, countSql;
  const whereClause = wheres.length ? "WHERE " + wheres.join(" AND ") : "";

  if (albumId && !noAlbum) {
    sql = `SELECT ${selectFields} FROM images i JOIN album_images ai ON i.id=ai.image_id ${whereClause} ORDER BY i.id DESC LIMIT ? OFFSET ?`;
    countSql = `SELECT COUNT(*) AS c FROM images i JOIN album_images ai ON i.id=ai.image_id ${whereClause}`;
  } else {
    sql = `SELECT ${selectFields} FROM images i ${whereClause} ORDER BY i.id DESC LIMIT ? OFFSET ?`;
    countSql = `SELECT COUNT(*) AS c FROM images i ${whereClause}`;
  }

  if (idsOnly === "1") {
    const allSql = `SELECT i.id FROM images i ${whereClause} ORDER BY i.id DESC`;
    const items = await env.DB.prepare(allSql).bind(...binds).all();
    return json({ ids: (items.results || []).map(r => r.id) });
  }

  const countResult = await env.DB.prepare(countSql).bind(...binds).first("c");
  const items = await env.DB.prepare(sql).bind(...binds, perPage, offset).all();
  return json({
    images: items.results || [],
    page, per_page: perPage, total: countResult || 0,
  });
}

// ── Admin: 创建图册 ──────────────────────

async function handleCreateAlbum(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Invalid JSON" }, 400); }
  if (!body.name || !body.name.trim()) return json({ error: "name required" }, 400);
  // auto-generate alias from name
  let alias = body.name.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-|-$/g, '').replace(/-+/g, '-') || 'album';
  // ensure uniqueness
  let suffix = '';
  while (true) {
    const exists = await env.DB.prepare("SELECT id FROM albums WHERE alias=?").bind(alias + suffix).first();
    if (!exists) { alias = alias + suffix; break; }
    suffix = suffix ? (parseInt(suffix.slice(1)) + 1).toString() : '2';
    suffix = '-' + suffix;
  }
  try {
    const r = await env.DB.prepare(
      "INSERT INTO albums (name,alias,description,cover) VALUES (?,?,?,?)"
    ).bind(body.name.trim(), alias, body.description || "", body.cover || null).run();
    return json({ success: true, id: r.meta.last_row_id, alias });
  } catch (e) {
    return json({ error: e.message }, 409);
  }
}

// ── Admin: 列出图册 ──────────────────────

async function handleListAlbums(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  const r = await env.DB.prepare(`
    SELECT a.*, (SELECT COUNT(*) FROM album_images WHERE album_id=a.id) AS image_count
    FROM albums a ORDER BY a.updated_at DESC
  `).all();
  return json({ albums: r.results || [] });
}

// ── Admin: 删除图册 ──────────────────────

async function handleDeleteAlbum(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  const id = params.id;
  let deletedCount = 0;
  if (url.searchParams.get("delete_images") === "1") {
    const related = await env.DB.prepare("SELECT image_id FROM album_images WHERE album_id=?").bind(id).all();
    const ids = (related.results || []).map(r => r.image_id);
    deletedCount = ids.length;
    if (ids.length) {
      const placeholders = ids.map(() => "?").join(",");
      await env.DB.prepare(`DELETE FROM images WHERE id IN (${placeholders})`).bind(...ids).run();
    }
  }
  await env.DB.prepare("DELETE FROM albums WHERE id=?").bind(id).run();
  return json({ success: true, deleted_images: deletedCount });
}

// ── Admin: 向图册添加图片 ─────────────────

async function handleAddToAlbum(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Invalid JSON" }, 400); }
  const imageIds = Array.isArray(body.image_ids) ? body.image_ids : [body.image_id];
  const albumId = params.id;
  if (!imageIds.length) return json({ error: "image_ids required" }, 400);
  const stmt = env.DB.prepare("INSERT OR IGNORE INTO album_images (album_id,image_id) VALUES (?,?)");
  await env.DB.batch(imageIds.map(id => stmt.bind(albumId, id)));
  await env.DB.prepare("UPDATE albums SET updated_at=datetime('now') WHERE id=?").bind(albumId).run();
  return json({ success: true, added: imageIds.length });
}

// ── Admin: 从图册移除图片 ─────────────────

async function handleRemoveFromAlbum(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
    await env.DB.prepare("DELETE FROM album_images WHERE album_id=? AND image_id=?")
      .bind(params.id, params.imgId).run();
  await env.DB.prepare("UPDATE albums SET updated_at=datetime('now') WHERE id=?").bind(params.id).run();
  return json({ success: true });
}

// ── Admin: 获取单张图片（含所属图册）─────────

async function handleGetImage(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  const img = await env.DB.prepare("SELECT * FROM images WHERE id=?").bind(params.id).first();
  if (!img) return json({ error: "Not found" }, 404);
  const albums = await env.DB.prepare(`
    SELECT a.id,a.name FROM albums a JOIN album_images ai ON a.id=ai.album_id WHERE ai.image_id=?
  `).bind(params.id).all();
  img.albums = albums.results || [];
  return json(img);
}

async function handleRefreshImageMeta(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  if (!cfg.wallhavenApiKey) return json({ error: "API key not configured" }, 503);
  const img = await env.DB.prepare("SELECT * FROM images WHERE id=?").bind(params.id).first();
  if (!img) return json({ error: "Not found" }, 404);
  if (!img.wh_id) return json({ error: "Image has no wh_id, cannot refresh metadata" }, 400);

  const meta = await fetchWhMetadata(img.wh_id, cfg.wallhavenApiKey);
  if (!meta) return json({ error: "Failed to fetch metadata from Wallhaven" }, 502);

  const ratio = meta.dimension_x && meta.dimension_y
    ? (meta.dimension_x / meta.dimension_y).toFixed(2) : null;
  await env.DB.prepare(`
    UPDATE images SET width=?,height=?,ratio=?,purity=?,wh_category=?,
      thumbnail=COALESCE(?,thumbnail),tags_raw=?,category=?,ratio_group=?
    WHERE id=?
  `).bind(
    meta.dimension_x, meta.dimension_y, ratio,
    meta.purity || "sfw", meta.category || null,
    meta.thumbs?.small || null,
    JSON.stringify((meta.tags || []).map(t => t.name)),
    classifyCategory(meta.dimension_x, meta.dimension_y),
    classifyRatioGroup(meta.dimension_x, meta.dimension_y),
    img.id,
  ).run();

  // 补标签
  if (meta.tags && meta.tags.length > 0) {
    const tagStmt = env.DB.prepare("INSERT OR IGNORE INTO image_tags (image_id,tag) VALUES (?,?)");
    await env.DB.batch(meta.tags.map(t => tagStmt.bind(img.id, t.name)));
  }

  return json({ success: true, width: meta.dimension_x, height: meta.dimension_y,
    purity: meta.purity, tags: (meta.tags||[]).map(t=>t.name) });
}

// ── Admin: 修改图片信息 ─────────────────────

async function handleUpdateImage(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Invalid JSON" }, 400); }
  const id = params.id;

  // Partial update: only set fields that are provided
  const sets = [];
  const binds = [];
  if (body.category !== undefined) { sets.push("category=?"); binds.push(body.category); }
  if (body.width !== undefined) { sets.push("width=?"); binds.push(body.width); }
  if (body.height !== undefined) { sets.push("height=?"); binds.push(body.height); }
  if (body.purity !== undefined) { sets.push("purity=?"); binds.push(body.purity); }

  if (sets.length > 0) {
    const sql = `UPDATE images SET ${sets.join(",")} WHERE id=?`;
    await env.DB.prepare(sql).bind(...binds, id).run();
  }

  // Album associations: replace if album_ids provided
  if (body.album_ids !== undefined) {
    await env.DB.prepare("DELETE FROM album_images WHERE image_id=?").bind(id).run();
    if (body.album_ids.length > 0) {
      const stmt = env.DB.prepare("INSERT INTO album_images (album_id,image_id) VALUES (?,?)");
      await env.DB.batch(body.album_ids.map(aid => stmt.bind(aid, id)));
    }
  }

  return json({ success: true });
}

// ── Admin: 重命名图册 ─────────────────────

async function handleUpdateAlbum(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Invalid JSON" }, 400); }
  const updates = [];
  const binds = [];
  if (body.name !== undefined) { updates.push("name=?"); binds.push(body.name.trim()); }
  if (body.alias !== undefined) { updates.push("alias=?"); binds.push(body.alias.trim()); }
  if (body.description !== undefined) { updates.push("description=?"); binds.push(body.description); }
  if (body.is_public !== undefined) { updates.push("is_public=?"); binds.push(body.is_public ? 1 : 0); }
  if (!updates.length) return json({ error: "no fields to update" }, 400);
  updates.push("updated_at=datetime('now')");
  binds.push(params.id);
  await env.DB.prepare(`UPDATE albums SET ${updates.join(",")} WHERE id=?`).bind(...binds).run();
  return json({ success: true });
}

// ── Admin: 切换公开状态 ───────────────

async function handleToggleAlbumPublic(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Invalid JSON" }, 400); }
  await env.DB.prepare("UPDATE albums SET is_public=?,updated_at=datetime('now') WHERE id=?")
    .bind(body.is_public ? 1 : 0, params.id).run();
  return json({ success: true });
}

// ── 公开页面 ─────────────────────────

async function handlePublicGallery(request, env, ctx, params, url, cfg) {
  if (!env.DB) return new Response("DB not configured", { status: 503 });
  const r = await env.DB.prepare(`
    SELECT a.*,
      (SELECT COUNT(*) FROM album_images WHERE album_id=a.id) AS image_count,
      (SELECT i.thumbnail FROM album_images ai JOIN images i ON i.id=ai.image_id WHERE ai.album_id=a.id LIMIT 1) AS cover
    FROM albums a WHERE a.is_public=1 ORDER BY a.updated_at DESC
  `).all();
  const albums = r.results || [];
  const totalViews = albums.reduce((s, a) => s + (a.views || 0), 0);
  const html = getPublicGalleryHTML(albums, totalViews, url.origin);
  return new Response(html, { headers: { "Content-Type": "text/html;charset=utf-8" } });
}

async function handlePublicAlbum(request, env, ctx, params, url, cfg) {
  if (!env.DB) return new Response("DB not configured", { status: 503 });
  const albumKey = params.key;
  const album = await env.DB.prepare("SELECT * FROM albums WHERE alias=? OR id=?").bind(albumKey, albumKey).first();
  if (!album) return new Response("Album not found", { status: 404 });
  if (!album.is_public) return new Response("Album not found", { status: 404 });
  ctx.waitUntil(env.DB.prepare("UPDATE albums SET views=views+1 WHERE id=?").bind(album.id).run());
  const r = await env.DB.prepare(`
    SELECT i.* FROM images i JOIN album_images ai ON ai.image_id=i.id
    WHERE ai.album_id=? ORDER BY ai.rowid
  `).bind(album.id).all();
  const html = getPublicAlbumHTML(album, r.results || [], url.origin);
  return new Response(html, { headers: { "Content-Type": "text/html;charset=utf-8" } });
}

// ── 扫描补元 ──────────────────────────

const SCAN_BATCH_SIZE = 8;     // 每批处理张数（8×1.5s≈12s，安全边界）
const SCAN_DELAY_MS   = 1500;  // 单张间隔，Wallhaven API 限速友好
const SCAN_STALE_MS   = 120_000; // 2 分钟无更新视为 stale

/** 更新 D1 settings 中的任务进度（读-改-写，try-catch 防并发崩溃） */
async function updateTaskProgress(db, taskKey, doneInc, failedInc, status) {
  try {
    const row = await db.prepare("SELECT value FROM settings WHERE key=?").bind(taskKey).first();
    if (!row) return;
    const state = JSON.parse(row.value);
    if (doneInc)   state.done   = (state.done   || 0) + doneInc;
    if (failedInc) state.failed = (state.failed || 0) + failedInc;
    if (status)    state.status = status;
    state.updatedAt = Date.now();
    await db.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=?")
      .bind(JSON.stringify(state), taskKey).run();
  } catch {}
}

/** 处理一批 whIds，完成后将剩余写回 D1，由 handleScanAlbumMeta（首次）和 status 轮询（续批）触发 */
async function processScanBatch(env, taskKey, apiKey) {
  const db = env.DB;
  const row = await db.prepare("SELECT value FROM settings WHERE key=?").bind(taskKey).first();
  if (!row) return;
  const taskState = JSON.parse(row.value);
  if (taskState.status !== "running") return;

  const pending = taskState.pending || [];
  if (!pending.length) { await updateTaskProgress(db, taskKey, 0, 0, "done"); return; }

  const batch = pending.splice(0, SCAN_BATCH_SIZE);
  // 先写回剩余列表，让前端轮询能看到最新进度
  taskState.pending = pending;
  taskState.updatedAt = Date.now();
  await db.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=?")
    .bind(JSON.stringify(taskState), taskKey).run();

  let doneInc = 0, failedInc = 0;
  for (const whId of batch) {
    if (SCAN_DELAY_MS > 0) await new Promise(r => setTimeout(r, SCAN_DELAY_MS));
    try {
      const meta = await fetchWhMetadata(whId, apiKey);
      if (!meta) { failedInc++; continue; }
      const ratio = meta.dimension_x && meta.dimension_y
        ? (meta.dimension_x / meta.dimension_y).toFixed(2) : null;
      // COALESCE 仅在目标列为 NULL 时填充，已有值的不覆盖
      await db.prepare(`
        UPDATE images
        SET width      = COALESCE(width, ?),
            height     = COALESCE(height, ?),
            ratio      = COALESCE(ratio, ?),
            purity     = COALESCE(purity, ?),
            wh_category= COALESCE(wh_category, ?),
            thumbnail  = COALESCE(thumbnail, ?),
            tags_raw   = CASE WHEN tags_raw='[]' OR tags_raw IS NULL THEN ? ELSE tags_raw END,
            category   = ?,
            ratio_group= ?
        WHERE wh_id = ?
      `).bind(
        meta.dimension_x, meta.dimension_y, ratio,
        meta.purity || "sfw",
        meta.category || null,
        meta.thumbs?.small || null,
        JSON.stringify((meta.tags || []).map(t => t.name)),
        classifyCategory(meta.dimension_x, meta.dimension_y),
        classifyRatioGroup(meta.dimension_x, meta.dimension_y),
        whId,
      ).run();
      if (meta.tags && meta.tags.length > 0) {
        const img = await db.prepare("SELECT id FROM images WHERE wh_id=?").bind(whId).first();
        if (img) {
          const tagStmt = db.prepare("INSERT OR IGNORE INTO image_tags (image_id,tag) VALUES (?,?)");
          await db.batch(meta.tags.map(t => tagStmt.bind(img.id, t.name)));
        }
      }
      doneInc++;
    } catch {
      failedInc++;
    }
  }

  await updateTaskProgress(db, taskKey, doneInc, failedInc);

  if (pending.length > 0) {
    // 还有剩余，标记 hasPending 让前端轮询触发下一批
    const updated = await db.prepare("SELECT value FROM settings WHERE key=?").bind(taskKey).first();
    if (updated) {
      const s = JSON.parse(updated.value);
      s.hasPending = true;
      s.updatedAt = Date.now();
      await db.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=?")
        .bind(JSON.stringify(s), taskKey).run();
    }
  } else {
    await updateTaskProgress(db, taskKey, 0, 0, "done");
  }
}

async function handleScanAlbumMeta(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  if (!cfg.wallhavenApiKey) return json({ error: "API key not configured" }, 503);

  const albumId = params.id;
  const forceAll = url.searchParams.get("force") === "1";

  // force=1 时强制扫描所有，否则只补缺失项
  const sql = forceAll
    ? `SELECT DISTINCT i.wh_id FROM images i
       JOIN album_images ai ON ai.image_id=i.id
       WHERE ai.album_id=? AND i.wh_id IS NOT NULL`
    : `SELECT DISTINCT i.wh_id FROM images i
       JOIN album_images ai ON ai.image_id=i.id
       WHERE ai.album_id=? AND i.wh_id IS NOT NULL
         AND (i.width IS NULL OR i.thumbnail IS NULL OR i.ratio_group='unknown' OR i.ratio_group IS NULL)`;

  const missing = await env.DB.prepare(sql).bind(albumId).all();
  const uniqueIds = [...new Set((missing.results || []).map(r => r.wh_id).filter(Boolean))];
  if (uniqueIds.length === 0) return json({ success: true, message: "没有需要补元的图片", total: 0 });

  const taskKey = "task:scan_album_" + albumId;
  const initState = {
    status: "running",
    total: uniqueIds.length,
    done: 0,
    failed: 0,
    hasPending: uniqueIds.length > SCAN_BATCH_SIZE,
    pending: uniqueIds,
    updatedAt: Date.now(),
  };
  await env.DB.prepare(
    "INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES (?,?,datetime('now'))"
  ).bind(taskKey, JSON.stringify(initState)).run();

  ctx.waitUntil(processScanBatch(env, taskKey, cfg.wallhavenApiKey));

  return json({
    success: true,
    taskKey,
    total: uniqueIds.length,
    batchSize: SCAN_BATCH_SIZE,
    message: "补元任务已启动，每批 " + SCAN_BATCH_SIZE + " 张，共 " + uniqueIds.length + " 张",
  });
}

async function handleScanAlbumMetaStatus(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);

  const taskKey = "task:scan_album_" + params.id;
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(taskKey).first();
  if (!row) return json({ success: true, status: "no_task" });

  const state = JSON.parse(row.value);
  const elapsed = Date.now() - (state.updatedAt || 0);

  // 自动续批：有剩余且未超时 → 清除标记并触发下一批
  if (state.status === "running" && state.hasPending && elapsed < SCAN_STALE_MS) {
    if (!cfg.wallhavenApiKey) return json({ success: true, ...state, status: "error", error: "API key missing" });
    state.hasPending = false;
    state.updatedAt = Date.now();
    await env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=?")
      .bind(JSON.stringify(state), taskKey).run();
    ctx.waitUntil(processScanBatch(env, taskKey, cfg.wallhavenApiKey));
  }

  if (state.status === "running" && elapsed > SCAN_STALE_MS) state.status = "stale";

  return json({
    success: true,
    status: state.status,
    total: state.total,
    done: state.done,
    failed: state.failed,
    remaining: (state.pending || []).length,
    updatedAt: state.updatedAt,
  });
}

// ── Admin: 全局缺元补元 ──────────────────────

async function handleFixMissingMeta(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  if (!cfg.wallhavenApiKey) return json({ error: "API key not configured" }, 503);

  const missing = await env.DB.prepare(`
    SELECT DISTINCT wh_id FROM images
    WHERE wh_id IS NOT NULL
      AND (width IS NULL OR ratio_group IS NULL OR ratio_group='unknown' OR category IS NULL OR category='')
  `).all();
  const uniqueIds = (missing.results || []).map(r => r.wh_id).filter(Boolean);
  if (uniqueIds.length === 0) return json({ success: true, message: "没有需要补元的图片", total: 0 });

  const taskKey = "task:fix_missing";
  const initState = {
    status: "running",
    total: uniqueIds.length,
    done: 0,
    failed: 0,
    hasPending: uniqueIds.length > SCAN_BATCH_SIZE,
    pending: uniqueIds,
    updatedAt: Date.now(),
  };
  await env.DB.prepare(
    "INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES (?,?,datetime('now'))"
  ).bind(taskKey, JSON.stringify(initState)).run();

  ctx.waitUntil(processScanBatch(env, taskKey, cfg.wallhavenApiKey));

  return json({ success: true, total: uniqueIds.length, batchSize: SCAN_BATCH_SIZE });
}

async function handleFixMissingMetaStatus(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);

  const taskKey = "task:fix_missing";
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(taskKey).first();
  if (!row) return json({ success: true, status: "no_task" });

  const state = JSON.parse(row.value);
  const elapsed = Date.now() - (state.updatedAt || 0);

  if (state.status === "running" && state.hasPending && elapsed < SCAN_STALE_MS) {
    if (!cfg.wallhavenApiKey) return json({ success: true, ...state, status: "error", error: "API key missing" });
    state.hasPending = false;
    state.updatedAt = Date.now();
    await env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=?")
      .bind(JSON.stringify(state), taskKey).run();
    ctx.waitUntil(processScanBatch(env, taskKey, cfg.wallhavenApiKey));
  }

  if (state.status === "running" && elapsed > SCAN_STALE_MS) state.status = "stale";

  return json({
    success: true,
    status: state.status,
    total: state.total,
    done: state.done,
    failed: state.failed,
    remaining: (state.pending || []).length,
    updatedAt: state.updatedAt,
  });
}

// ── Admin: 同步 Wallhaven 收藏 ─────────────

async function handleSyncFavorites(request, env, ctx, params, url, cfg) {
  if (!checkSecret(url, cfg, request)) return json({ error: "Invalid secret" }, 401);
  if (!env.DB) return json({ error: "DB not configured" }, 503);
  if (!cfg.wallhavenApiKey) return json({ error: "WALLHAVEN_API_KEY not configured" }, 503);

  const collectionId = url.searchParams.get("collection_id");
  const page = parseInt(url.searchParams.get("page") || "1", 10);

  // 没有指定 collection_id → 列出收藏
  if (!collectionId) {
    try {
      const collections = await fetchWhCollections(cfg.wallhavenApiKey);
      return json({
        collections,
        hint: 'Use ?collection_id=N&page=1 to sync a collection, syncs as album "Wallhaven - {label}"',
      });
    } catch (e) {
      return json({ error: e.message }, 502);
    }
  }

  if (!cfg.wallhavenUsername) return json({ error: "WALLHAVEN_USERNAME not configured" }, 503);

  console.log("[sync] username:", cfg.wallhavenUsername, "collectionId:", collectionId, "page:", page);

  try {
    const data = await fetchCollectionPage(cfg.wallhavenUsername, collectionId, page, cfg.wallhavenApiKey);
    const wallpapers = data.data || [];
    const meta = data.meta || {};

    // 获取收藏标签名
    const collections = await fetchWhCollections(cfg.wallhavenApiKey);
    const coll = collections.find(c => String(c.id) === String(collectionId));
    const albumLabel = coll ? `Wallhaven - ${coll.label}` : `Wallhaven Collection ${collectionId}`;

    // 确保图册存在
    let album;
    const existing = await env.DB.prepare("SELECT * FROM albums WHERE name=?").bind(albumLabel).first();
    if (existing) {
      album = existing;
    } else {
      const r = await env.DB.prepare("INSERT INTO albums (name) VALUES (?)").bind(albumLabel).run();
      album = { id: r.meta.last_row_id };
    }

    // 处理壁纸
    const urls = wallpapers.map(w => w.path).filter(Boolean);
    const processResults = await processImageUrls(urls, cfg.wallhavenApiKey, env, "auto", ctx);

    // 将图片关联到图册（无论新增还是已存在）
    if (urls.length > 0) {
      const newImages = await env.DB.prepare(
        `SELECT id FROM images WHERE url IN (${urls.map(() => "?").join(",")})`
      ).bind(...urls).all();
      const stmt = env.DB.prepare("INSERT OR IGNORE INTO album_images (album_id,image_id) VALUES (?,?)");
      await env.DB.batch((newImages.results || []).map(img => stmt.bind(album.id, img.id)));
      await env.DB.prepare("UPDATE albums SET updated_at=datetime('now'),cover=COALESCE(?,cover) WHERE id=?")
        .bind(wallpapers[0]?.thumbs?.small || null, album.id).run();
    }

    return json({
      success: true,
      album: albumLabel,
      album_id: album.id,
      page: meta.current_page || page,
      total_pages: meta.last_page || 1,
      total: meta.total || 0,
      ...processResults,
    });
  } catch (e) {
    return json({ error: e.message }, 502);
  }
}

// ─── 主入口 ───────────────────────────────

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      const cfg = await loadConfig(env);
      return handleCors(request, cfg);
    }

    const url = new URL(request.url);
    const pathname = url.pathname;
    const cfg = await loadConfig(env);
    const match = matchRoute(request.method, pathname);

    if (!match) {
      return json({ error: "Not Found", path: pathname }, 404);
    }

    // Ensure DB is initialized on first request
    if (env.DB && !dbInitialized && match.handler !== "handleRoot" && match.handler !== "handleProxy") {
      await ensureDB(env);
    }

    try {
      const handlers = {
        handleRoot, handleProxy, handleRandom, handlePublicAlbums, handlePublicAlbumDetail,
        handleSetCookie, handleCookieStatus, handleAdminPage,
        handleAddImages, handleDeleteImage, handleListImages,
        handleCreateAlbum, handleListAlbums, handleDeleteAlbum,
        handleAddToAlbum, handleRemoveFromAlbum, handleGetImage,
        handleUpdateImage, handleUpdateAlbum, handleAdminLogin,
        handleAdminLogout, handleGetSettings, handleSaveSettings, handleSyncFavorites,
        handleRefreshImageMeta, handleScanAlbumMeta, handleScanAlbumMetaStatus,
        handleFixMissingMeta, handleFixMissingMetaStatus,
        handlePublicGallery, handlePublicAlbum, handleToggleAlbumPublic,
        handleBatchDeleteImages, handleBatchAlbumImages,
      };
      const fn = handlers[match.handler];
      if (!fn) return json({ error: "Handler not found" }, 500);

      return await fn(request, env, ctx, match.params, url, cfg);
    } catch (e) {
      return json({ error: e.message || "Internal error" }, 500);
    }
  },
};

// ─── 内嵌管理页面 HTML ─────────────────────

function getAdminPageHTML() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>图片代理管理</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0f172a;color:#e2e8f0;min-height:100vh}
.hidden{display:none!important}
.container{max-width:1200px;margin:0 auto;padding:20px}
.auth-box{max-width:400px;margin:100px auto;text-align:center}
.auth-box h1{margin-bottom:24px;font-size:24px}
.auth-box input{width:100%;padding:12px;border:1px solid #334155;border-radius:8px;background:#1e293b;color:#e2e8f0;font-size:16px;margin-bottom:12px}
.auth-box button{width:100%;padding:12px;background:#3b82f6;color:#fff;border:none;border-radius:8px;font-size:16px;cursor:pointer}
.auth-box .error{color:#ef4444;margin-top:8px}
.header{display:flex;justify-content:space-between;align-items:center;padding:16px 20px;background:#1e293b;border-bottom:1px solid #334155}
.header h1{font-size:18px;color:#94a3b8}
.header .user{font-size:14px;color:#64748b}
.tabs{display:flex;gap:0;background:#1e293b;border-bottom:1px solid #334155;overflow-x:auto}
.tab{padding:12px 24px;cursor:pointer;color:#94a3b8;border-bottom:2px solid transparent;white-space:nowrap;transition:.15s}
.tab:hover{color:#e2e8f0}
.tab.active{color:#3b82f6;border-bottom-color:#3b82f6}
.content{padding:24px 20px}
.card{background:#1e293b;border-radius:12px;padding:20px;margin-bottom:16px}
.card h3{font-size:16px;margin-bottom:12px;color:#94a3b8}
textarea{width:100%;min-height:180px;padding:12px;border:1px solid #334155;border-radius:8px;background:#0f172a;color:#e2e8f0;font-size:14px;font-family:monospace;resize:vertical}
.btn{display:inline-block;padding:10px 20px;border:none;border-radius:8px;font-size:14px;cursor:pointer;transition:.15s}
.btn-primary{background:#3b82f6;color:#fff}
.btn-primary:hover{background:#2563eb}
.btn-danger{background:#ef4444;color:#fff}
.btn-danger:hover{background:#dc2626}
.btn-sm{padding:6px 12px;font-size:12px}
.outline{background:transparent;border:1px solid #3b82f6;color:#3b82f6}
.outline:hover{background:#3b82f6;color:#fff}
.mt-12{margin-top:12px}
.mb-12{margin-bottom:12px}
.ml-4{margin-left:4px}
.url-row{display:flex;gap:8px;margin:4px 0 8px}
.url-inp{flex:1;padding:8px 10px;background:#1e293b;border:1px solid #334155;border-radius:6px;color:#e2e8f0;font-size:12px}
.page-jump{width:40px;text-align:center;background:transparent;border:none;border-bottom:1px solid #64748b;color:#e2e8f0;font-size:13px;margin:0 2px;outline:none}
.flex{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
.grid-item{background:#0f172a;border-radius:8px;overflow:hidden;position:relative}
.grid-item img{width:100%;height:150px;object-fit:cover;display:block}
.grid-item .info{padding:8px;font-size:12px;color:#94a3b8}
.grid-item .info .id{color:#64748b;font-size:10px}
.grid-item .del-btn{position:absolute;top:4px;right:4px;background:rgba(239,68,68,.8);color:#fff;border:none;border-radius:4px;width:24px;height:24px;cursor:pointer;font-size:14px;line-height:24px;text-align:center;opacity:0;transition:.15s}
.grid-item:hover .del-btn{opacity:1}
.grid-item .select-cb{position:absolute;top:4px;left:4px;width:18px;height:18px;cursor:pointer;z-index:3;accent-color:#3b82f6}
.grid-item .badge{position:absolute;top:28px;left:4px;font-size:10px;padding:2px 6px;border-radius:4px;background:rgba(0,0,0,.6);color:#e2e8f0}
.batch-bar{display:flex;gap:8px;align-items:center;padding:8px 12px;background:#1e293b;border-radius:8px;margin-bottom:12px}
.batch-bar .count{color:#94a3b8;font-size:13px}
.batch-bar .btn{font-size:12px;padding:4px 10px}
.pagination{display:flex;gap:8px;align-items:center;justify-content:center;margin-top:16px;flex-wrap:wrap}
.pagination button{padding:6px 14px;background:#334155;color:#e2e8f0;border:none;border-radius:6px;cursor:pointer}
.pagination button:hover{background:#475569}
.pagination .info{color:#64748b;font-size:13px}
.album-list{display:grid;gap:8px}
.album-item{display:flex;justify-content:space-between;align-items:center;padding:12px 16px;background:#0f172a;border-radius:8px}
.album-item .name{font-weight:500}
.album-item .count{color:#64748b;font-size:13px}
.album-item .actions{display:flex;gap:8px}
input[type=text],input[type=password]{width:100%;padding:10px 12px;border:1px solid #334155;border-radius:8px;background:#0f172a;color:#e2e8f0;font-size:14px}
select{padding:10px 12px;border:1px solid #334155;border-radius:8px;background:#0f172a;color:#e2e8f0;font-size:14px}
.toast{position:fixed;bottom:24px;right:24px;padding:12px 20px;border-radius:8px;color:#fff;font-size:14px;z-index:100;animation:fadeIn .3s}
.toast-success{background:#22c55e}
.toast-error{background:#ef4444}
.toast-info{background:#3b82f6}
@keyframes fadeIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}
.empty{text-align:center;padding:40px;color:#64748b}
hr{border:none;border-top:1px solid #334155;margin:16px 0}
.sync-info{font-size:13px;color:#94a3b8;margin-top:8px}
.loading{text-align:center;padding:40px;color:#64748b}
.edit-btn{position:absolute;bottom:4px;right:4px;background:rgba(59,130,246,.8);color:#fff;border:none;border-radius:4px;width:24px;height:24px;cursor:pointer;font-size:12px;line-height:24px;text-align:center;opacity:0;transition:.15s;z-index:2}
.grid-item:hover .edit-btn{opacity:1}
.meta-btn{position:absolute;bottom:4px;right:32px;background:rgba(16,185,129,.8);color:#fff;border:none;border-radius:4px;width:24px;height:24px;cursor:pointer;font-size:10px;line-height:24px;text-align:center;opacity:0;transition:.15s;z-index:2}
.grid-item:hover .meta-btn{opacity:1}
.meta-btn[disabled]{opacity:.3;cursor:not-allowed}
.grid-item{cursor:pointer}
.filter-bar{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.filter-bar select{min-width:120px}
/* lightbox */
.lb-overlay{position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.92);z-index:1000;display:flex;align-items:center;justify-content:center;user-select:none}
.lb-img{max-width:100vw;max-height:100vh;object-fit:contain;transition:transform .2s;cursor:grab;touch-action:none}
.lb-img.dragging{cursor:grabbing;transition:none}
.lb-nav{position:absolute;top:0;bottom:0;width:80px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:40px;cursor:pointer;background:transparent;border:none;transition:.15s;z-index:2}
.lb-nav:hover{background:rgba(255,255,255,.08)}
.lb-nav.prev{left:0}
.lb-nav.next{right:0}
.lb-close{position:fixed;top:16px;right:24px;color:#fff;font-size:32px;cursor:pointer;border:none;background:none;z-index:1001;line-height:1}
.lb-controls{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);display:flex;gap:8px;align-items:center;background:rgba(0,0,0,.6);padding:8px 16px;border-radius:20px;z-index:1001}
.lb-controls button{color:#fff;background:rgba(255,255,255,.15);border:none;border-radius:6px;padding:6px 12px;cursor:pointer;font-size:13px;transition:.15s}
.lb-controls button:hover{background:rgba(255,255,255,.3)}
.lb-counter{color:#94a3b8;font-size:13px;padding:0 8px}
/* edit modal */
.modal-overlay{position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.6);z-index:2000;display:flex;align-items:center;justify-content:center}
.modal-card{background:#1e293b;border-radius:12px;padding:24px;min-width:360px;max-width:500px;width:90%;max-height:90vh;overflow-y:auto}
.modal-card h3{font-size:16px;margin-bottom:16px;color:#e2e8f0}
.modal-card label{display:block;font-size:13px;color:#94a3b8;margin-bottom:4px;margin-top:12px}
.modal-card input[type=text],.modal-card input[type=number]{width:100%;padding:8px 10px;border:1px solid #334155;border-radius:6px;background:#0f172a;color:#e2e8f0;font-size:14px}
.modal-card .radio-group{display:flex;gap:16px;margin-top:4px}
.modal-card .radio-group label{display:flex;align-items:center;gap:4px;cursor:pointer;margin:0;font-size:13px;color:#94a3b8}
.modal-card .modal-img{margin-top:12px;max-height:120px;border-radius:6px}
.modal-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:20px}
.scan-status{padding:12px;border:1px solid #334155;border-radius:8px;margin-bottom:12px;font-size:14px;background:#1e293b;color:#e2e8f0}
.scan-status.running{background:#1e293b;color:#facc15;border-color:#facc15}
.scan-status.done{background:#052e16;color:#86efac;border-color:#22c55e}
.scan-status.error{background:#450a0a;color:#fca5a5;border-color:#ef4444}
@keyframes spin{to{transform:rotate(360deg)}}
.scan-status .spin{display:inline-block;animation:spin 1s linear infinite}
</style></head>
<body>
<div id="app"></div>
<script>
const SCRIPT_MODE = {{SECRET_OK}};
function qs(params){const p=new URLSearchParams(params);return p.toString()}
async function api(method,path,body){
  const opt={method,headers:{}};
  if(body){opt.headers["Content-Type"]="application/json";opt.body=JSON.stringify(body)}
  const r=await fetch(path,opt);
  return r.json();
}
async function apiPost(path,body){return api("POST",path,body)}
async function apiDel(path){return api("DELETE",path)}

function toast(msg,type="success"){
  const d=document.createElement("div");
  d.className="toast toast-"+type;
  d.textContent=msg;
  document.body.appendChild(d);
  setTimeout(()=>d.remove(),3000);
}

// ─── Auth Gate ───
if(!SCRIPT_MODE){
  document.getElementById("app").innerHTML=\`
<div class="auth-box">
  <h1>🔐 图片代理管理</h1>
  <input type="password" id="secretInput" placeholder="输入 ADMIN_SECRET">
  <button onclick="login()">验证</button>
  <div class="error hidden" id="authError">密钥验证失败</div>
</div>\`;
  window.login=async function(){
    const v=document.getElementById("secretInput").value;
    if(!v)return;
    try {
      const r=await fetch("/admin/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({secret:v})});
      const d=await r.json();
      if(d.success) location.reload();
      else document.getElementById("authError").classList.remove("hidden");
    } catch(e) {
      document.getElementById("authError").classList.remove("hidden");
    }
  };
  window.doLogout=async function(){
    await fetch("/admin/logout",{method:"POST"});
    location.reload();
  };
  throw null; // stop rendering
}
window.doLogout=async function(){
  await fetch("/admin/logout",{method:"POST"});
  location.reload();
};

// ─── App ───
const state={tab:"add",albums:[],images:[],totalImages:0,page:1,perPage:24,loading:false,syncCollections:[],catRadio:"auto",currentScanAlbum:0,scanPoll:null,selectedIds:new Set(),selectAllMode:false};
const lb={open:false,images:[],index:0,zoom:1,rot:0,dx:0,dy:0,dlx:0,dly:0}; // lightbox state
let _lbDragging=false,_lbStartX=0,_lbStartY=0;

const app=document.getElementById("app");

// ─── URL Hash State ───
function applyHash(){
  const h=location.hash.slice(1);
  if(!h){state.tab="add";render();return}
  const parts=h.split("|");
  const tab=parts[0];const o={tab};
  for(let i=1;i<parts.length;i++){const kv=parts[i].split("=");if(kv[0]==="p")o.page=parseInt(kv[1],10)||1;else if(kv[0]==="a")o.albumId=kv[1];else if(kv[0]==="c")o.cat=kv[1];else if(kv[0]==="r")o.rg=kv[1];else if(kv[0]==="m")o.mm=kv[1];else if(kv[0]==="n")o.na=kv[1]}
  state.tab=o.tab;render();
  if(o.tab==="browse"){
    if(o.albumId){const e=document.getElementById("browseAlbumFilter");if(e)e.value=o.albumId}
    if(o.cat){const e=document.getElementById("browseCatFilter");if(e)e.value=o.cat}
    if(o.rg){const e=document.getElementById("browseRatioFilter");if(e)e.value=o.rg}
    if(o.mm==="1"){const e=document.getElementById("browseMissingMeta");if(e)e.checked=true}
    if(o.na==="1"){const e=document.getElementById("browseNoAlbum");if(e)e.checked=true}
    loadImages(o.page||1)
  }else if(o.tab==="albums"){loadAlbums().then(render);if(state.currentScanAlbum)scanResumePoll(state.currentScanAlbum)}
  else if(o.tab==="settings")loadSettings()
}
function updateBrowseHash(){
  const albumId=document.getElementById("browseAlbumFilter")?.value||"";
  const cat=document.getElementById("browseCatFilter")?.value||"";
  const rg=document.getElementById("browseRatioFilter")?.value||"";
  const mm=document.getElementById("browseMissingMeta")?.checked?"1":"";
  const na=document.getElementById("browseNoAlbum")?.checked?"1":"";
  const page=state.page||1;let h="browse";
  if(page>1)h+="|p="+page;if(albumId)h+="|a="+albumId;if(cat)h+="|c="+cat;if(rg)h+="|r="+rg;if(mm)h+="|m=1";if(na)h+="|n=1";
  history.replaceState(null,"","#"+h)
}

async function loadAlbums(){
  const r=await api("GET","/admin/albums");
  if(r.albums)state.albums=r.albums;
}
let _prevBrowseFilters = {};

async function loadImages(page){
  const albumId=document.getElementById("browseAlbumFilter")?.value||"";
  const cat=document.getElementById("browseCatFilter")?.value||"";
  const rg=document.getElementById("browseRatioFilter")?.value||"";
  const mm=document.getElementById("browseMissingMeta")?.checked?1:0;
  const na=document.getElementById("browseNoAlbum")?.checked?1:0;
  const filters={albumId,cat,rg,mm,na};
  if(JSON.stringify(filters)!==JSON.stringify(_prevBrowseFilters)){state.selectedIds=new Set();state.selectAllMode=false;_prevBrowseFilters=filters}
  state.loading=true;render();
  let path="/admin/images?page="+page+"&per_page="+state.perPage;
  if(albumId)path+="&album_id="+albumId;
  if(cat)path+="&category="+cat;
  if(rg)path+="&ratio_group="+rg;
  if(mm)path+="&missing_meta=1";
  if(na)path+="&no_album=1";
  const r=await api("GET",path);
  if(r.images){state.images=r.images;state.totalImages=r.total;state.page=r.page}
  state.loading=false;render();
  if(albumId){const el=document.getElementById("browseAlbumFilter");if(el)el.value=albumId}
  if(cat){const el=document.getElementById("browseCatFilter");if(el)el.value=cat}
  if(rg){const el=document.getElementById("browseRatioFilter");if(el)el.value=rg}
  if(mm){const el=document.getElementById("browseMissingMeta");if(el)el.checked=true}
  if(na){const el=document.getElementById("browseNoAlbum");if(el)el.checked=true}
  const btn=document.getElementById("fixMissingBtn");
  if(btn)btn.style.display=mm?"":"none";
  updateBrowseHash();
}

function render(){
  const tab=state.tab;
  app.innerHTML=\`
<div class="header">
  <h1>🖼 图片代理管理</h1>
  <span class="user">总数: \${state.totalImages||0} | <a href="#" onclick="event.preventDefault();doLogout()" style="color:#ef4444;text-decoration:none">退出</a></span>
</div>
<div class="tabs">
  <div class="tab\${tab==="add"?" active":""}" onclick="switchTab('add')">📥 批量添加</div>
  <div class="tab\${tab==="albums"?" active":""}" onclick="switchTab('albums')">📚 图册</div>
  <div class="tab\${tab==="browse"?" active":""}" onclick="switchTab('browse')">🖼 浏览</div>
  <div class="tab\${tab==="sync"?" active":""}" onclick="switchTab('sync')">🔄 Wallhaven</div>
  <div class="tab\${tab==="settings"?" active":""}" onclick="switchTab('settings')">⚙️ 设置</div>
</div>
<div class="content">\${renderTab(tab)}</div>\`;
}

function renderTab(tab){
  if(tab==="add")return renderAdd();
  if(tab==="albums")return renderAlbums();
  if(tab==="browse")return renderBrowse();
  if(tab==="sync")return renderSync();
  if(tab==="settings")return renderSettings();
}

function renderAdd(){return\`
<div class="card">
  <h3>批量添加图片</h3>
  <p style="color:#64748b;font-size:13px;margin-bottom:12px">每行一个图片链接（任意来源），Wallhaven 链接会自动获取元数据</p>
  <div class="flex mb-12" style="gap:16px">
    <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#94a3b8">
      <input type="radio" name="catRadio" value="auto" checked onchange="state.catRadio='auto'"> 自动识别
    </label>
    <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#94a3b8">
      <input type="radio" name="catRadio" value="pc" onchange="state.catRadio='pc'"> PC / 横屏
    </label>
    <label style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#94a3b8">
      <input type="radio" name="catRadio" value="mobile" onchange="state.catRadio='mobile'"> 移动 / 竖屏
    </label>
  </div>
  <textarea id="addUrls" placeholder="https://w.wallhaven.cc/full/rd/wallhaven-rdlgdq.png\\nhttps://example.com/some-image.jpg"></textarea>
  <div class="flex mt-12">
    <select id="addAlbum"><option value="">不加入图册</option>\${state.albums.map(a=>'<option value="'+a.id+'">'+a.name+'</option>').join("")}</select>
    <button class="btn btn-primary" onclick="doAdd()" id="addBtn">添加</button>
  </div>
  <div id="addResult" class="mt-12"></div>
</div>
<div class="card">
  <h3>新建图册</h3>
  <div class="flex">
    <input type="text" id="newAlbumName" placeholder="图册名称" style="flex:1">
    <button class="btn btn-primary" onclick="doCreateAlbum()">创建</button>
  </div>
</div>\`;}

function renderAlbums(){return\`
<div class="card">
  <h3>图册列表</h3>
  \${state.albums.length===0?'<div class="empty">暂无图册</div>':''}
  <div class="album-list">
    \${state.albums.map(a=>'<div class="album-item"><div style="cursor:pointer;flex:1" onclick="switchTab(\\'browse\\','+a.id+')"><div class="name">'+a.name+'</div><div class="count">'+a.image_count+' 张</div></div><div class="actions"><button class="btn btn-sm outline" onclick="event.stopPropagation();doShowAlbumUrl('+a.id+',\\''+a.name.replace(/'/g,"\\'")+'\\',\\''+(a.alias||'')+'\\')" title="调用示例">🔗</button><button class="btn btn-sm" style="background:#334155;color:#e2e8f0" onclick="event.stopPropagation();doScanAlbumMeta('+a.id+',event.shiftKey)" title="Shift+点击强制全量重刷">📡</button><button class="btn btn-sm" style="background:#334155;color:#e2e8f0" onclick="event.stopPropagation();doTogglePublic('+a.id+','+(a.is_public?1:0)+')" title="切换公开/私有">'+(a.is_public?'\uD83C\uDF10':'\uD83D\uDD12')+'</button><button class="btn btn-sm" style="background:#334155;color:#e2e8f0" onclick="event.stopPropagation();doEditAlbum('+a.id+')" title="编辑">✏️</button><button class="btn btn-sm btn-danger" onclick="event.stopPropagation();doDeleteAlbum('+a.id+',event)">删除</button></div></div>').join("")}
  </div>
</div>\`;}

function renderBrowse(){return\`
<div class="card" style="padding-bottom:12px">
  <div class="filter-bar">
    <select id="browseAlbumFilter" onchange="loadImages(1)">
      <option value="">全部图册</option>
      \${state.albums.map(a=>'<option value="'+a.id+'">'+a.name+'</option>').join("")}
    </select>
    <select id="browseCatFilter" onchange="loadImages(1)">
      <option value="">全部</option>
      <option value="pc">PC / 横屏</option>
      <option value="mobile">移动 / 竖屏</option>
    </select>
    <select id="browseRatioFilter" onchange="loadImages(1)">
      <option value="">全部比例</option>
      <option value="square">方屏</option>
      <option value="standard">标准(4:3~16:9)</option>
      <option value="ultrawide">超宽(21:9)</option>
      <option value="superwide">带鱼屏</option>
      <option value="portrait">竖屏</option>
      <option value="tall">长竖屏</option>
      <option value="unknown">未知</option>
    </select>
    <label style="display:flex;align-items:center;gap:4px;font-size:13px;color:#94a3b8;cursor:pointer;white-space:nowrap">
      <input type="checkbox" id="browseMissingMeta" onchange="loadImages(1)">
      缺元
    </label>
    <label style="display:flex;align-items:center;gap:4px;font-size:13px;color:#94a3b8;cursor:pointer;white-space:nowrap">
      <input type="checkbox" id="browseNoAlbum" onchange="loadImages(1)">
      无图册
    </label>
    <span style="color:#64748b;font-size:13px;margin-left:auto">共 \${state.totalImages} 张</span>
    <button id="fixMissingBtn" class="btn btn-sm btn-primary" style="display:none" onclick="doFixMissingMeta()">补元</button>
  </div>
</div>
<div class="batch-bar" id="batchBar" style="display:\${state.selectedIds.size?'flex':'none'}">
  <input type="checkbox" id="selectAllCb" \${state.selectAllMode?'checked':''} onchange="doToggleSelectAll(this.checked)">
  <span class="count">全选 / 已选 <strong id="selCount">\${state.selectedIds.size}</strong> 张</span>
  <button class="btn btn-sm btn-danger" onclick="doBatchDelete()">批量删除</button>
  <button class="btn btn-sm" style="background:#334155;color:#e2e8f0" onclick="doBatchBindAlbums()">批量绑定图册</button>
</div>
\${state.loading?'<div class="loading">加载中...</div>':state.images.length===0?'<div class="empty">暂无图片</div>':''}
<div class="grid">\${state.images.map((img,i)=>'<div class="grid-item"><input type="checkbox" class="select-cb" '+(state.selectedIds.has(img.id)?'checked':'')+' onchange="doToggleSelect('+img.id+',this.checked)" onclick="event.stopPropagation()"><img src="/proxy?url='+encodeURIComponent(img.thumbnail||img.url)+'" loading="lazy" onclick="openLightbox('+i+')" onerror="this.style.display=\\'none\\'"><button class="del-btn" onclick="event.stopPropagation();doDeleteImage('+img.id+')">×</button><button class="edit-btn" onclick="event.stopPropagation();openEditModal('+img.id+')">✎</button><button class="meta-btn" onclick="event.stopPropagation();doQuickRefreshMeta('+img.id+')"'+(img.wh_id?'':' disabled title="非 Wallhaven"')+'>↻</button><div class="badge">'+(img.category||'')+'</div><div class="info">'+((img.width||'?')+'×'+(img.height||'?')+' · '+(img.purity||'?'))+'<br><span style="font-size:10px;color:#64748b">'+(img.ratio_group||'')+' · #'+img.id+'</span></div></div>').join("")}
</div>
\${state.totalImages>state.perPage?'<div class="pagination">':''}
\${state.totalImages>state.perPage?'<button onclick="loadImages('+(state.page-1)+')" '+(state.page<=1?'disabled':'')+'>← 上一页</button>':''}
\${state.totalImages>state.perPage?'<span class="info">第<input class="page-jump" id="pageJump" value="'+state.page+'" onchange="jumpPage(this)" onfocus="this.select()" size="3">/'+Math.ceil(state.totalImages/state.perPage)+' 页</span>':''}
\${state.totalImages>state.perPage?'<button onclick="loadImages('+(state.page+1)+')" '+(state.page>=Math.ceil(state.totalImages/state.perPage)?'disabled':'')+'>下一页 →</button>':''}
\${state.totalImages>state.perPage?'</div>':''}\`;}

function renderSync(){return\`
<div class="card">
  <h3>从 Wallhaven 同步收藏</h3>
  <p style="color:#64748b;font-size:13px;margin-bottom:12px">先列出收藏列表，然后逐页同步到本地图册</p>
  <button class="btn btn-primary" onclick="doListCollections()">列出收藏</button>
  <div id="syncCollectionsList" class="mt-12"></div>
</div>
<div class="card" id="syncProgress" style="display:none">
  <h3>同步进度</h3>
  <div id="syncProgressInfo"></div>
</div>\`;}

function renderSettings(){return\`
<div class="card" id="settingsTab">
  <h3>系统设置</h3>
  <p style="color:#64748b;font-size:13px;margin-bottom:12px">所有设置保存在 D1 数据库中，会覆盖环境变量值</p>
  <label>管理密钥 (admin_secret)</label>
  <input type="password" id="setAdminSecret" placeholder="留空则不修改">
  <label>Wallhaven API Key</label>
  <input type="text" id="setApiKey" placeholder="留空则不修改">
  <label>Wallhaven 用户名</label>
  <input type="text" id="setUsername" placeholder="留空则不修改">
  <label>Wallhaven Cookie（用于访问 R18 图片）</label>
  <textarea id="setCookie" placeholder="remember_token=xxx; laravel_session=xxx" style="min-height:60px"></textarea>
  <label>允许代理的 Host (allowed_hosts，逗号分隔，支持https://*.ex.com通配)</label>
  <input type="text" id="setAllowedHosts" placeholder="example.com, img.example.com">
  <label>允许访问的 Origin (allowed_origins，逗号分隔，支持https://*.ex.com通配)</label>
  <input type="text" id="setAllowedOrigins" placeholder="https://example.com">
  <label style="display:flex;align-items:center;gap:8px;margin-top:12px;cursor:pointer">
    <input type="checkbox" id="setDisableOriginCheck">
    <span>禁用 Origin 校验 (disable_origin_check)</span>
  </label>
  <div id="settingsStatus" style="font-size:13px;color:#94a3b8;margin-top:8px"></div>
  <button class="btn btn-primary mt-12" onclick="doSaveSettings()">保存设置</button>
</div>\`;}

// ─── Actions ───
function scanBar(){const e=document.getElementById("scanBar");return e}
function showScanBar(html){let e=scanBar();if(!e){e=document.createElement("div");e.id="scanBar";e.className="scan-status";const c=document.querySelector(".content");if(c)c.insertBefore(e,c.firstChild)}e.innerHTML=html;return e}
function scanStopPoll(){if(state.scanPoll){clearInterval(state.scanPoll);state.scanPoll=null}}
async function scanResumePoll(albumId){
  if(!albumId)return;
  const s=await api("GET","/admin/albums/"+albumId+"/scan-meta/status");
  if(s.status==="running"){
    showScanBar('<span class="spin">\u27F3</span> 恢复轮询: '+s.done+"/"+s.total+(s.failed?", 失败 "+s.failed:""));
    state.currentScanAlbum=albumId;startScanPolling(albumId);
  }else if(s.status==="done"){
    scanStopPoll();state.currentScanAlbum=0;
    const e=showScanBar("&#9989; 完成: "+s.done+"/"+s.total+(s.failed?", 失败 "+s.failed:""));
    setTimeout(()=>{if(e.parentNode)e.remove()},30000);
  }else if(s.status==="stale"||s.status==="no_task"){state.currentScanAlbum=0}
}
function startScanPolling(albumId){
  scanStopPoll();
  state.currentScanAlbum=albumId;
  state.scanPoll=setInterval(async()=>{
    try{
      const s=await api("GET","/admin/albums/"+albumId+"/scan-meta/status");
      if(s.status==="running"){
        const e=scanBar();
        const remainText=s.remaining!=null?' [剩余 '+s.remaining+' 张]':'';
        if(e)e.innerHTML='<span class="spin">\u27F3</span> 扫描中: '+s.done+"/"+s.total+(s.failed?", 失败 "+s.failed:"")+remainText;
        else startScanPolling(albumId);
      } else if(s.status==="done"||s.status==="stale"){
        scanStopPoll();state.currentScanAlbum=0;
        const e=showScanBar("&#9989; 补元完成: "+s.done+"/"+s.total+(s.failed?", 失败 "+s.failed:""));
        e.className="scan-status done";
        setTimeout(()=>{if(e&&e.parentNode)e.remove()},30000);
        loadAlbums();
      } else {
        scanStopPoll();state.currentScanAlbum=0;
        const e=scanBar();
        if(e){e.className="scan-status error";e.textContent="\u274C 任务异常"}
      }
    }catch(e){}
  },2000);
}
window.switchTab=function(t,albumId){
  let h=t;if(albumId)h+="|a="+albumId;
  history.replaceState(null,"","#"+h);
  state.tab=t;render();
  if(t==="browse"){state.selectedIds=new Set();state.selectAllMode=false;if(albumId){const s=document.getElementById("browseAlbumFilter");if(s)s.value=albumId}loadImages(1)}
  if(t==="albums"){loadAlbums().then(render);if(state.currentScanAlbum)scanResumePoll(state.currentScanAlbum)}
  if(t==="settings")loadSettings()
};

window.doShowAlbumUrl=function(id,name,alias){
  const base=location.origin;
  const key=alias||id;
  const html='<div class="modal-overlay" onclick="if(event.target===this)this.remove()"><div class="modal-card"><h3 style="margin-bottom:12px">📎 '+name+'</h3>'
    +'<label style="font-size:12px;color:#94a3b8">JSON — 自动识别设备（默认手机→mobile/桌面→pc）</label>'
    +'<div class="url-row"><input class="inp url-inp" readonly value="'+base+'/random?album='+key+'" id="url1"><button class="btn btn-sm btn-primary" onclick="copyUrl(\\'url1\\')">复制</button></div>'
    +'<label style="font-size:12px;color:#94a3b8;margin-top:8px;display:block">JSON — 指定横屏 pc</label>'
    +'<div class="url-row"><input class="inp url-inp" readonly value="'+base+'/random?album='+key+'&category=pc" id="url2"><button class="btn btn-sm btn-primary" onclick="copyUrl(\\'url2\\')">复制</button></div>'
    +'<label style="font-size:12px;color:#94a3b8;margin-top:8px;display:block">JSON — 指定比例组 wide</label>'
    +'<div class="url-row"><input class="inp url-inp" readonly value="'+base+'/random?album='+key+'&ratio_group=16:9" id="url3"><button class="btn btn-sm btn-primary" onclick="copyUrl(\\'url3\\')">复制</button></div>'
    +'<label style="font-size:12px;color:#94a3b8;margin-top:8px;display:block">直接跳转图片 — 302 重定向</label>'
    +'<div class="url-row"><input class="inp url-inp" readonly value="'+base+'/random?album='+key+'&redirect=1" id="url4"><button class="btn btn-sm btn-primary" onclick="copyUrl(\\'url4\\')">复制</button></div>'
    +'<label style="font-size:12px;color:#94a3b8;margin-top:8px;display:block">列出图册所有图片（JSON）</label>'
    +'<div class="url-row"><input class="inp url-inp" readonly value="'+base+'/api/albums/'+key+'" id="url5"><button class="btn btn-sm btn-primary" onclick="copyUrl(\\'url5\\')">复制</button></div>'
    +'<div style="margin-top:16px;text-align:right"><button class="btn btn-primary" onclick="this.closest(\\'.modal-overlay\\').remove()">关闭</button></div></div></div>';
  const el=document.createElement("div");
  el.innerHTML=html;
  document.body.appendChild(el.firstElementChild);
};

window.copyUrl=function(id){
  const inp=document.getElementById(id);
  if(!inp)return;
  inp.select();navigator.clipboard?.writeText(inp.value);
  toast("已复制");
};
window.doAdd=async function(){
  const text=document.getElementById("addUrls").value;
  if(!text.trim())return toast("请先粘贴图片地址","error");
  const albumId=document.getElementById("addAlbum").value;
  if(!albumId)return toast("请先选择目标图册","error");
  const cat=state.catRadio||"auto";
  const btn=document.getElementById("addBtn");
  btn.disabled=true;btn.textContent="处理中...";
  try {
    const params={category:cat};
    if(albumId)params.album_id=albumId;
    const r=await fetch("/admin/images/add?"+qs(params),{method:"POST",body:text});
    const data=await r.json();
    document.getElementById("addResult").innerHTML='<div style="font-size:13px;color:'+(data.success?'#22c55e':'#ef4444')+'">新增: '+data.added+' | 已存在: '+data.skipped+(data.linked?' | 关联图册: '+data.linked:'')+' | 错误: '+(data.errors?.length||0)+'</div>';
    toast("添加完成: "+(data.added||data.linked)+" 张");
    loadAlbums();
  } catch(e) {
    toast("请求失败: "+e.message,"error");
  }
  btn.disabled=false;btn.textContent="添加";
};

window.doCreateAlbum=async function(){
  const name=document.getElementById("newAlbumName").value.trim();
  if(!name)return toast("请输入图册名称","error");
  const r=await apiPost("/admin/albums",{name});
  if(r.success){toast("图册已创建");document.getElementById("newAlbumName").value="";loadAlbums().then(render)}
  else toast(r.error,"error");
};

window.doDeleteAlbum=async function(id,ev){
  const shift=ev&&ev.shiftKey;
  if(shift){
    if(!confirm("⚠️ Shift+删除：将同时删除此图册下所有关联的图片（不可恢复），确认？"))return;
  } else {
    if(!confirm("确认删除此图册？图片本身不会删除"))return;
  }
  await apiDel("/admin/albums/"+id+(shift?"?delete_images=1":""));
  toast(shift?"已删除图册及关联图片":"已删除");
  loadAlbums().then(render);
};

window.doScanAlbumMeta=async function(albumId,force){
  showScanBar('<span class="spin">\u27F3</span> 正在启动补元扫描'+(force?'[强制]':'')+'...');
  const r=await apiPost("/admin/albums/"+albumId+"/scan-meta"+(force?"?force=1":""));
  if(!r.success){const e=scanBar();if(e){e.className="scan-status error";e.textContent="\u274C "+(r.error||"启动失败")}setTimeout(()=>{if(e&&e.parentNode)e.remove()},8000);return}
  if(r.total===0){const e=scanBar();if(e){e.className="scan-status done";e.textContent="没有需要补元的图片"}setTimeout(()=>{if(e&&e.parentNode)e.remove()},5000);return}
  showScanBar('<span class="spin">\u27F3</span> 扫描中: 0/'+r.total+(r.batchSize?' [每批 '+r.batchSize+' 张]':''));
  startScanPolling(albumId);
};

window.doDeleteImage=async function(id){
  if(!confirm("确认删除此图片？"))return;
  await apiDel("/admin/images/"+id);
  toast("已删除");
  state.selectedIds.delete(id);
  loadImages(state.page);
};

// ─── 多选 ───
window.doToggleSelect=function(id,checked){
  if(checked)state.selectedIds.add(id);else state.selectedIds.delete(id);
  const el=document.getElementById("selCount");if(el)el.textContent=state.selectedIds.size;
  document.getElementById("batchBar").style.display=state.selectedIds.size?"flex":"none";
};
window.doToggleSelectAll=async function(checked){
  if(!checked){state.selectedIds=new Set();state.selectAllMode=false;render();return}
  const albumId=document.getElementById("browseAlbumFilter")?.value||"";
  const cat=document.getElementById("browseCatFilter")?.value||"";
  const rg=document.getElementById("browseRatioFilter")?.value||"";
  const mm=document.getElementById("browseMissingMeta")?.checked?1:0;
  const na=document.getElementById("browseNoAlbum")?.checked?1:0;
  let path="/admin/images?ids_only=1&per_page=99999";
  if(albumId)path+="&album_id="+albumId;
  if(cat)path+="&category="+cat;
  if(rg)path+="&ratio_group="+rg;
  if(mm)path+="&missing_meta=1";
  if(na)path+="&no_album=1";
  const r=await api("GET",path);
  state.selectedIds=new Set(r.ids||[]);state.selectAllMode=true;
  render();
  // restore filter values after render
  if(albumId){const el=document.getElementById("browseAlbumFilter");if(el)el.value=albumId}
  if(cat){const el=document.getElementById("browseCatFilter");if(el)el.value=cat}
  if(rg){const el=document.getElementById("browseRatioFilter");if(el)el.value=rg}
  if(mm){const el=document.getElementById("browseMissingMeta");if(el)el.checked=true}
  if(na){const el=document.getElementById("browseNoAlbum");if(el)el.checked=true}
  const btn=document.getElementById("fixMissingBtn");
  if(btn)btn.style.display=mm?"":"none";
};

// ─── 批量删除 ───
window.doBatchDelete=async function(){
  const n=state.selectedIds.size;
  if(!n)return;
  if(!confirm("确认删除选中的 "+n+" 张图片？"))return;
  await apiPost("/admin/images/batch-delete",{ids:[...state.selectedIds]});
  state.selectedIds=new Set();state.selectAllMode=false;
  toast("已批量删除 "+n+" 张");
  loadImages(state.page);
};

// ─── 批量绑定图册 ───
window.doBatchBindAlbums=function(){
  const n=state.selectedIds.size;
  if(!n)return toast("请先选择图片","info");
  let el=document.getElementById("batchAlbumModal");
  if(!el){el=document.createElement("div");el.id="batchAlbumModal";document.body.appendChild(el)}
  const opts=state.albums.map(a=>'<label style="display:flex;align-items:center;gap:6px;cursor:pointer;padding:4px 0"><input type="checkbox" class="batchAlbumCb" value="'+a.id+'"> '+a.name+'</label>').join("");
  el.innerHTML=\`
<div class="modal-overlay" onclick="if(event.target===this)this.remove()">
  <div class="modal-card">
    <h3>批量绑定图册 — \${n} 张</h3>
    <p style="color:#94a3b8;font-size:13px;margin-bottom:8px">选中的图片将替换为以下图册的关联（已有关联将被清除）</p>
    <div style="max-height:300px;overflow-y:auto;margin-bottom:12px">\${opts}</div>
    <div class="modal-actions">
      <button class="btn" onclick="this.closest('.modal-overlay').remove()">取消</button>
      <button class="btn btn-primary" onclick="doBatchBindConfirm()">确认绑定</button>
    </div>
  </div>
</div>\`;
};
window.doBatchBindConfirm=async function(){
  const ids=[...state.selectedIds];
  const albumIds=[...document.querySelectorAll(".batchAlbumCb:checked")].map(cb=>parseInt(cb.value,10));
  const modal=document.getElementById("batchAlbumModal");
  if(modal)modal.remove();
  await apiPost("/admin/images/batch-albums",{ids,album_ids:albumIds});
  state.selectedIds=new Set();state.selectAllMode=false;
  toast("已为 "+ids.length+" 张图片绑定图册");
  loadAlbums();
  loadImages(state.page);
};

// ─── 切换公开/私有 ───
window.doTogglePublic=async function(id,cur){
  const v=cur?0:1;
  await api("PUT","/admin/albums/"+id,{is_public:v});
  toast(v?"已设为公开":"已设为私有");
  loadAlbums().then(render);
};
// ─── 图册编辑 ───
window.doEditAlbum=async function(id){
  const cur=state.albums.find(a=>a.id===id);
  if(!cur)return;
  const overlay=document.createElement("div");
  overlay.className="modal-overlay";
  overlay.onclick=function(e){if(e.target===this)this.remove()};
  overlay.innerHTML='<div class="modal-card"><h3>编辑图册</h3>'
    +'<label>名称</label>'
    +'<input class="inp" id="ea_name" value="'+cur.name.replace(/"/g,'&quot;')+'" style="width:100%;margin-bottom:8px;box-sizing:border-box">'
    +'<label>别名（用于 URL 调用）</label>'
    +'<input class="inp" id="ea_alias" value="'+(cur.alias||'').replace(/"/g,'&quot;')+'" style="width:100%;margin-bottom:8px;box-sizing:border-box">'
    +'<label>描述</label>'
    +'<textarea class="inp" id="ea_desc" rows="3" style="width:100%;margin-bottom:8px;box-sizing:border-box;resize:vertical">'+(cur.description||'').replace(/"/g,'&quot;')+'</textarea>'
    +'<label style="display:flex;align-items:center;gap:8px;margin-bottom:12px;cursor:pointer">'
    +'<input type="checkbox" id="ea_public"'+(cur.is_public?' checked':'')+'>'
    +'<span id="ea_public_label">'+(cur.is_public?'\uD83C\uDF10 公开':' \uD83D\uDD12 私有')+'</span></label>'
    +'<div class="modal-actions">'
    +'<button class="btn" onclick="this.closest(\\'.modal-overlay\\').remove()">取消</button>'
    +'<button class="btn btn-primary" id="ea_save">保存</button></div></div>';
  document.body.appendChild(overlay);
  document.getElementById("ea_public").addEventListener("change",function(){
    document.getElementById("ea_public_label").textContent=this.checked?'\uD83C\uDF10 公开':'\uD83D\uDD12 私有';
  });
  document.getElementById("ea_save").addEventListener("click",async function(){
    const body={name:document.getElementById("ea_name").value.trim()};
    const alias=document.getElementById("ea_alias").value.trim();
    const desc=document.getElementById("ea_desc").value.trim();
    if(alias)body.alias=alias;
    if(desc)body.description=desc;
    body.is_public=document.getElementById("ea_public").checked;
    await api("PUT","/admin/albums/"+id,body);
    toast("已保存");
    overlay.remove();
    loadAlbums().then(render);
  });
};

// ─── 图片预览 Lightbox ───
window.openLightbox=function(idx){
  if(!state.images.length)return;
  lb.images=state.images;lb.index=idx;lb.zoom=1;lb.rot=0;lb.open=true;
  renderLightbox();
};
window.closeLightbox=function(){lb.open=false;const el=document.getElementById("lb");if(el)el.remove()};
window.lbPrev=function(){if(lb.index>0){lb.index--;lb.zoom=1;lb.rot=0;updateLightbox()}};
window.lbNext=function(){if(lb.index<lb.images.length-1){lb.index++;lb.zoom=1;lb.rot=0;updateLightbox()}};
window.lbZoomIn=function(){lb.zoom=Math.min(5,lb.zoom+0.25);lb.dx=0;lb.dy=0;updateLightbox()};
window.lbZoomOut=function(){lb.zoom=Math.max(0.25,lb.zoom-0.25);lb.dx=0;lb.dy=0;updateLightbox()};
window.lbRotate=function(){lb.rot=(lb.rot+90)%360;updateLightbox()};
window.lbReset=function(){lb.zoom=1;lb.rot=0;lb.dx=0;lb.dy=0;updateLightbox()};

function renderLightbox(){
  let el=document.getElementById("lb");
  if(!el){el=document.createElement("div");el.id="lb";document.body.appendChild(el)}
  updateLightbox();
}
function updateLightbox(){
  const el=document.getElementById("lb");
  if(!el)return;
  if(!lb.open||!lb.images.length){el.style.display="none";return}
  el.style.display="";
  const img=lb.images[lb.index];
  const src="/proxy?url="+encodeURIComponent(img.url);
  el.innerHTML=\`
<div class="lb-overlay" onclick="if(event.target===this)closeLightbox()">
  <button class="lb-close" onclick="closeLightbox()">×</button>
  \${lb.index>0?'<button class="lb-nav prev" onclick="lbPrev()">‹</button>':''}
  \${lb.index<lb.images.length-1?'<button class="lb-nav next" onclick="lbNext()">›</button>':''}
  <img class="lb-img" id="lbImg" src="\${src}" style="transform:translate(\${lb.dx}px,\${lb.dy}px) scale(\${lb.zoom}) rotate(\${lb.rot}deg)">
  <div class="lb-controls">
    <button onclick="lbZoomOut()">🔍−</button>
    <span style="color:#94a3b8;font-size:12px">\${Math.round(lb.zoom*100)}%</span>
    <button onclick="lbZoomIn()">🔍+</button>
    <button onclick="lbRotate()">↻</button>
    <button onclick="lbReset()">⟲</button>
    <span class="lb-counter">\${lb.index+1}/\${lb.images.length} \${img.width?'| '+img.width+'\u00d7'+img.height:''}</span>
  </div>
</div>\`;
  const lbImg=document.getElementById("lbImg");
  if(lbImg){
    lbImg.addEventListener("mousedown",function(e){_lbDragging=true;_lbStartX=e.clientX-lb.dx;_lbStartY=e.clientY-lb.dy;this.classList.add("dragging");e.preventDefault()});
    lbImg.addEventListener("touchstart",function(e){if(e.touches.length===1){_lbDragging=true;_lbStartX=e.touches[0].clientX-lb.dx;_lbStartY=e.touches[0].clientY-lb.dy;this.classList.add("dragging")}},{passive:true});
  }
}
document.addEventListener("mousemove",function(e){if(!_lbDragging)return;lb.dx=e.clientX-_lbStartX;lb.dy=e.clientY-_lbStartY;const img=document.getElementById("lbImg");if(img)img.style.transform="translate("+lb.dx+"px,"+lb.dy+"px) scale("+lb.zoom+") rotate("+lb.rot+"deg)"});
document.addEventListener("mouseup",function(){if(_lbDragging){_lbDragging=false;const img=document.getElementById("lbImg");if(img)img.classList.remove("dragging")}});
document.addEventListener("touchmove",function(e){if(!_lbDragging||e.touches.length!==1)return;lb.dx=e.touches[0].clientX-_lbStartX;lb.dy=e.touches[0].clientY-_lbStartY;const img=document.getElementById("lbImg");if(img)img.style.transform="translate("+lb.dx+"px,"+lb.dy+"px) scale("+lb.zoom+") rotate("+lb.rot+"deg)"},{passive:true});
document.addEventListener("touchend",function(){if(_lbDragging){_lbDragging=false;const img=document.getElementById("lbImg");if(img)img.classList.remove("dragging")}});

// ─── 图片编辑模态框 ───
window.openEditModal=async function(imgId){
  const r=await api("GET","/admin/images/"+imgId);
  if(r.error)return toast(r.error,"error");
  window._editImg=r;
  let el=document.getElementById("editModal");
  if(!el){el=document.createElement("div");el.id="editModal";document.body.appendChild(el)}
  const a=window._editImg;
  const src="/proxy?url="+encodeURIComponent(a.thumbnail||a.url);
  const albumOpts=state.albums.map(alb=>{
    const checked=(a.albums||[]).some(ma=>ma.id===alb.id);
    return '<option value="'+alb.id+'"'+(checked?' selected':'')+'>'+alb.name+'</option>'
  }).join("");
  el.innerHTML=\`
<div class="modal-overlay" onclick="if(event.target===this)closeEditModal()">
  <div class="modal-card">
    <h3>编辑图片 #\${a.id}</h3>
    <img class="modal-img" src="\${src}">
    <label>分类</label>
    <div class="radio-group">
      <label><input type="radio" name="editCat" value="pc"\${a.category==="pc"?" checked":""}> PC / 横屏</label>
      <label><input type="radio" name="editCat" value="mobile"\${a.category==="mobile"?" checked":""}> 移动 / 竖屏</label>
    </div>
    <label>宽度</label>
    <input type="number" id="editWidth" value="\${a.width||""}" placeholder="自动">
    <label>高度</label>
    <input type="number" id="editHeight" value="\${a.height||""}" placeholder="自动">
    <label>纯净度</label>
    <select id="editPurity">
      <option value="sfw"\${a.purity==="sfw"?" selected":""}>SFW</option>
      <option value="sketchy"\${a.purity==="sketchy"?" selected":""}>Sketchy</option>
      <option value="nsfw"\${a.purity==="nsfw"?" selected":""}>NSFW</option>
    </select>
    <label>所属图册 (按住 Ctrl 多选)</label>
    <select multiple id="editAlbums" size="6" style="width:100%;background:#0f172a;border:1px solid #334155;border-radius:6px;color:#e2e8f0;padding:4px">\${albumOpts}</select>
    <div class="modal-actions">
      <button class="btn" style="background:#334155;color:#e2e8f0" onclick="closeEditModal()">取消</button>
      <button class="btn btn-primary" onclick="saveEditModal()">保存</button>
    </div>
  </div>
</div>\`;
};
window.closeEditModal=function(){const el=document.getElementById("editModal");if(el)el.remove()};
window.saveEditModal=async function(){
  const a=window._editImg;
  if(!a)return;
  const body={};
  const cat=document.querySelector('input[name="editCat"]:checked');
  if(cat)body.category=cat.value;
  const w=parseInt(document.getElementById("editWidth")?.value);
  const h=parseInt(document.getElementById("editHeight")?.value);
  if(!isNaN(w))body.width=w;
  if(!isNaN(h))body.height=h;
  const p=document.getElementById("editPurity")?.value;
  if(p)body.purity=p;
  const sel=document.getElementById("editAlbums");
  body.album_ids=sel?Array.from(sel.selectedOptions).map(o=>parseInt(o.value)):[];
  const r=await api("PATCH","/admin/images/"+a.id,body);
  if(r.success){toast("已保存");closeEditModal();loadImages(state.page)}
  else toast(r.error,"error");
};

window.doRefreshMeta=async function(){
  const a=window._editImg;
  if(!a||!a.wh_id)return toast("无 wh_id，无法刷新","error");
  const r=await apiPost("/admin/images/"+a.id+"/refresh-meta");
  if(r.success){
    toast("已刷新: "+r.width+"×"+r.height+" · "+r.purity);
    closeEditModal();
    openEditModal(a.id);
  } else {
    toast(r.error||"刷新失败","error");
  }
};

window.doQuickRefreshMeta=async function(imgId){
  const r=await apiPost("/admin/images/"+imgId+"/refresh-meta");
  if(r.success){
    toast("已刷新: "+r.width+"×"+r.height);
    loadImages(state.page);
  } else {
    toast(r.error||"刷新失败","error");
  }
};
window.doFixMissingMeta=async function(){
  const btn=document.getElementById("fixMissingBtn");
  if(!btn)return;
  btn.disabled=true;btn.textContent="启动中...";
  const r=await apiPost("/admin/images/fix-missing");
  btn.disabled=false;btn.textContent="补元";
  if(r.error)return toast(r.error,"error");
  if(r.total===0)return toast("没有需要补元的图片");
  toast("开始补元，共 "+r.total+" 张");
  // 开始轮询
  const poll=setInterval(async()=>{
    const s=await api("GET","/admin/images/fix-missing/status");
    if(s.status==="running"){
      const bar=showScanBar('<span class="spin">\u27F3</span> 扫描中: '+s.done+"/"+s.total+(s.failed?", 失败 "+s.failed:"")+(s.remaining?" [剩余 "+s.remaining+" 张]":""));
      btn.textContent="补元中...";
    } else if(s.status==="done"||s.status==="stale"){
      clearInterval(poll);
      btn.textContent="补元";
      const e=showScanBar("&#9989; 补元完成: "+s.done+"/"+s.total+(s.failed?", 失败 "+s.failed:""));
      e.className="scan-status done";
      setTimeout(()=>{if(e&&e.parentNode)e.remove()},30000);
      loadImages(state.page);
    } else if(s.status==="no_task"){
      clearInterval(poll);
      btn.textContent="补元";
      toast("任务异常","error");
    }
  },2000);
};

window.doListCollections=async function(){
  const div=document.getElementById("syncCollectionsList");
  div.innerHTML='<div class="loading">加载中...</div>';
  const r=await api("POST","/admin/sync/favorites");
  if(r.collections){
    if(!r.collections.length){div.innerHTML='<div class="empty">无收藏，或 WALLHAVEN_API_KEY 配置有误</div>';return}
    div.innerHTML='<div style="display:grid;gap:8px">'+r.collections.map(c=>'<div class="album-item"><div><div class="name">'+c.label+'</div><div class="count">'+c.count+' 张'+(c.public?' · 公开':' · 私密')+'</div></div><div class="actions"><button class="btn btn-sm btn-primary" onclick="doSyncPage('+c.id+',1)">同步第1页</button><button class="btn btn-sm outline ml-4" onclick="doSyncAll('+c.id+')">同步全部</button></div></div>').join("")+'</div>';
    state.syncCollections=r.collections;
  } else {
    div.innerHTML='<div style="color:#ef4444">'+(r.error||"获取失败")+'</div>';
  }
};

window.doSyncPage=async function(collId,page){
  const div=document.getElementById("syncProgress");
  const info=document.getElementById("syncProgressInfo");
  div.style.display="block";
  info.innerHTML='<span class="loading">同步第 '+page+' 页...</span>';
  const r=await apiPost("/admin/sync/favorites?collection_id="+collId+"&page="+page);
  info.innerHTML='<div class="sync-info">页面: '+r.page+'/'+r.total_pages+' | 新增: '+r.added+' | 跳过: '+r.skipped+' | 错误: '+(r.errors?.length||0)+'</div>';
  if(r.success&&r.album)toast('已同步到图册 "'+r.album+'"');
  else toast(r.error||"同步失败","error");
  loadAlbums();
  if(r.page&&r.total_pages&&r.page<r.total_pages){
    info.innerHTML+='<button class="btn btn-sm btn-primary mt-12" onclick="doSyncPage('+collId+','+(r.page+1)+')">继续同步第 '+(r.page+1)+' 页</button>';
  }
};

window.doSyncAll=async function(collId){
  const div=document.getElementById("syncProgress");
  const info=document.getElementById("syncProgressInfo");
  div.style.display="block";
  info.innerHTML='<span class="loading">正在同步全部...</span>';
  let page=1,lastPage=1,addedTotal=0,skippedTotal=0;
  for(;;){
    info.innerHTML='<span class="loading">同步中... 第 '+page+' 页</span>';
    const r=await apiPost("/admin/sync/favorites?collection_id="+collId+"&page="+page);
    addedTotal+=r.added||0;skippedTotal+=r.skipped||0;
    lastPage=r.total_pages||1;
    info.innerHTML='<div class="sync-info">进度: '+page+'/'+lastPage+' 页 | 新增: '+addedTotal+' | 跳过: '+skippedTotal+'</div>';
    if(!r.success) break;
    if(page>=lastPage) break;
    page++;
  }
  info.innerHTML='<div class="sync-info">同步完成: '+lastPage+' 页 | 新增: '+addedTotal+' | 跳过: '+skippedTotal+'</div>';
  toast('同步完成，共新增 '+addedTotal+' 张');
  loadAlbums();
};

window.jumpPage=function(el){
  const v=parseInt(el.value);
  const max=Math.ceil(state.totalImages/state.perPage);
  if(v>0&&v<=max&&v!==state.page)loadImages(v);
  else el.value=state.page;
};

// ─── 设置管理 ───
window.loadSettings=async function(){
  const div=document.getElementById("settingsStatus");
  if(!div)return;
  div.textContent="加载中...";
  const r=await api("GET","/admin/settings");
  if(r.error)return div.textContent="加载失败: "+r.error;
  const elApi=document.getElementById("setApiKey");
  const elUser=document.getElementById("setUsername");
  const elCookie=document.getElementById("setCookie");
  const elSecret=document.getElementById("setAdminSecret");
  const elHosts=document.getElementById("setAllowedHosts");
  const elOrigins=document.getElementById("setAllowedOrigins");
  const elDisable=document.getElementById("setDisableOriginCheck");
  if(elApi)elApi.value=r.wallhaven_api_key||"";
  if(elUser)elUser.value=r.wallhaven_username||"";
  if(elSecret)elSecret.placeholder="当前: "+(r.admin_secret||"未设置");
  if(elCookie)elCookie.value=r.wallhaven_cookie||"";
  if(elHosts)elHosts.value=r.allowed_hosts||"";
  if(elOrigins)elOrigins.value=r.allowed_origins||"";
  if(elDisable)elDisable.checked=r.disable_origin_check==="true";
  div.innerHTML='当前: API Key <b>'+(r.wallhaven_api_key?'<span style="color:#22c55e">✅</span>':'<span style="color:#ef4444">未设置</span>')+'</b> · 用户名 <b>'+(r.wallhaven_username||'<span style="color:#ef4444">未设置</span>')+'</b> · Cookie <b>'+(r._has_cookie?'<span style="color:#22c55e">✅</span>':'<span style="color:#ef4444">❌</span>')+'</b>';
};
window.doSaveSettings=async function(){
  const body={};
  const vSecret=document.getElementById("setAdminSecret")?.value;
  const vApi=document.getElementById("setApiKey")?.value;
  const vUser=document.getElementById("setUsername")?.value;
  const vCookie=document.getElementById("setCookie")?.value;
  const vHosts=document.getElementById("setAllowedHosts")?.value;
  const vOrigins=document.getElementById("setAllowedOrigins")?.value;
  const vDisable=document.getElementById("setDisableOriginCheck");
  if(vSecret)body.admin_secret=vSecret;
  if(vApi)body.wallhaven_api_key=vApi;
  if(vUser)body.wallhaven_username=vUser;
  if(vCookie)body.wallhaven_cookie=vCookie;
  if(vHosts)body.allowed_hosts=vHosts;
  if(vOrigins)body.allowed_origins=vOrigins;
  if(vDisable)body.disable_origin_check=vDisable.checked?"true":"false";
  if(!Object.keys(body).length)return toast("没有要保存的内容","error");
  const r=await api("POST","/admin/settings",body);
  if(r.success){toast("设置已保存，部分配置需要重新登录或刷新");loadSettings();document.querySelectorAll("#settingsTab input[type=text],#settingsTab input[type=password],#settingsTab textarea").forEach(e=>e.value="")}
  else toast(r.error||"保存失败","error");
};

// ─── Init ───
(async function init(){ await loadAlbums(); applyHash(); })();
window.onhashchange=applyHash;

// keyboard shortcuts for lightbox
document.addEventListener("keydown",function(e){
  if(!lb.open)return;
  if(e.key==="Escape")closeLightbox();
  if(e.key==="ArrowLeft")lbPrev();
  if(e.key==="ArrowRight")lbNext();
  if(e.key==="+"||e.key==="=")lbZoomIn();
  if(e.key==="-")lbZoomOut();
  if(e.key==="r"||e.key==="R")lbRotate();
  if(e.key==="0")lbReset();
});
<\/script>
</body>
</html>`;
}
