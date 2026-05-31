/**
 * Cloudflare Workers 图片访问代理
 * 支持缓存、白名单、CORS、Wallhaven Cookie 自动续期
 *
 * ─── 环境变量配置 ───
 * Workers & Pages → 你的 Worker → Settings → Variables and Secrets
 *
 * ┌──────────────────────┬────────┬──────────────────────────────────────────────────────┐
 * │ 变量名                │ 类型   │ 说明                                                  │
 * ├──────────────────────┼────────┼──────────────────────────────────────────────────────┤
 * │ WALLHAVEN_API_KEY    │ Secret │ Wallhaven API Key，用于 /api/v1/ 接口                  │
 * │ ADMIN_SECRET         │ Secret │ 管理接口鉴权密钥，用于写入初始 Cookie                   │
 * │ ALLOWED_HOSTS        │ 文本   │ 允许代理的域名，逗号分隔；留空不限制                     │
 * │ ALLOWED_ORIGINS      │ 文本   │ 允许调用的来源，逗号分隔；支持通配符；留空不限制          │
 * │ DISABLE_ORIGIN_CHECK │ 文本   │ "true" 跳过来源校验                                    │
 * └──────────────────────┴────────┴──────────────────────────────────────────────────────┘
 *
 * ─── KV 绑定 ───
 * Workers & Pages → 你的 Worker → Settings → Bindings → Add → KV Namespace
 * Variable name: KV，绑定到你创建的 KV namespace
 *
 * ─── 初始化 Cookie（只需做一次）───
 * GET /admin/set-cookie?secret=<ADMIN_SECRET>&cookie=<从浏览器复制的完整Cookie>
 *
 * ─── Cookie 自动续期原理 ───
 * 每次请求图片时，Worker 检查响应头里的 Set-Cookie，
 * 若 wallhaven 下发了新 Cookie，自动合并更新到 KV，实现滚动续期。
 * 只要定期有请求，Cookie 就不会过期。
 *
 * ─── 使用方法 ───
 * https://your-worker.workers.dev/proxy?url=https://w.wallhaven.cc/full/xx/wallhaven-xxxx.jpg
 *
 * ─── 调试 ───
 * 响应头 X-Cache: HIT  → 来自缓存
 * 响应头 X-Cache: MISS → 回源拉取
 */

const CACHE_MAX_AGE = 86400;
const KV_COOKIE_KEY = "wallhaven_cookie";

// ─────────────────────────────────────────────
// 配置解析
// ─────────────────────────────────────────────

function parseList(str) {
  if (!str || !str.trim()) return [];
  return str.split(",").map((s) => s.trim()).filter(Boolean);
}

function loadConfig(env) {
  return {
    wallhavenApiKey:    env.WALLHAVEN_API_KEY     || "",
    adminSecret:        env.ADMIN_SECRET           || "",
    allowedHosts:       parseList(env.ALLOWED_HOSTS),
    allowedOrigins:     parseList(env.ALLOWED_ORIGINS),
    disableOriginCheck: (env.DISABLE_ORIGIN_CHECK || "").trim().toLowerCase() === "true",
  };
}

// ─────────────────────────────────────────────
// Cookie 管理（读写 KV）
// ─────────────────────────────────────────────

/** 从 KV 读取当前 Cookie */
async function getCookie(env) {
  if (!env.KV) return "";
  return (await env.KV.get(KV_COOKIE_KEY)) || "";
}

/** 将新 Cookie 写入 KV */
async function saveCookie(env, cookie) {
  if (!env.KV || !cookie) return;
  await env.KV.put(KV_COOKIE_KEY, cookie);
}

/**
 * 解析 Set-Cookie 响应头，将新值合并进现有 Cookie 字符串。
 * wallhaven 用 remember_token + laravel_session 两个 key，
 * 服务器滚动刷新时只会更新其中一个，需要合并而非完全替换。
 */
function mergeCookies(existing, setCookieHeaders) {
  // 把现有 cookie 字符串解析成 Map
  const cookieMap = new Map();
  for (const pair of existing.split(";")) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k) cookieMap.set(k, v);
  }

  // 用 Set-Cookie 头里的新值覆盖对应 key
  for (const header of setCookieHeaders) {
    // Set-Cookie 格式: name=value; Path=/; HttpOnly; ...
    const firstPair = header.split(";")[0].trim();
    const idx = firstPair.indexOf("=");
    if (idx === -1) continue;
    const k = firstPair.slice(0, idx).trim();
    const v = firstPair.slice(idx + 1).trim();
    if (k) cookieMap.set(k, v);
  }

  return Array.from(cookieMap.entries()).map(([k, v]) => `${k}=${v}`).join("; ");
}

// ─────────────────────────────────────────────
// 主逻辑
// ─────────────────────────────────────────────

export default {
  async fetch(request, env, ctx) {
    const cfg = loadConfig(env);

    if (request.method === "OPTIONS") return handleCors(request, cfg);
    if (request.method !== "GET") return errorResponse(405, "Method Not Allowed");

    const url = new URL(request.url);

    // 健康检查
    if (url.pathname === "/" || url.pathname === "") {
      return new Response(
        JSON.stringify({ status: "ok", message: "Image Proxy is running." }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // ── 管理接口：写入初始 Cookie ──
    if (url.pathname === "/admin/set-cookie") {
      return handleSetCookie(url, env, cfg);
    }

    // ── 管理接口：查看 Cookie 是否存在（不显示内容）──
    if (url.pathname === "/admin/cookie-status") {
      return handleCookieStatus(url, env, cfg);
    }

    if (url.pathname !== "/proxy") {
      return errorResponse(404, "Not Found. Use /proxy?url=<image_url>");
    }

    // ── 来源校验 ──
    if (!cfg.disableOriginCheck && cfg.allowedOrigins.length > 0) {
      const origin = request.headers.get("Origin") || "";
      if (!isOriginAllowed(origin, cfg.allowedOrigins)) {
        return errorResponse(403, `Origin not allowed: ${origin}`);
      }
    }

    // ── 参数校验 ──
    const targetUrl = url.searchParams.get("url");
    if (!targetUrl) return errorResponse(400, 'Missing required parameter: "url"');

    let parsedTarget;
    try {
      parsedTarget = new URL(targetUrl);
    } catch {
      return errorResponse(400, `Invalid URL: ${targetUrl}`);
    }

    if (parsedTarget.protocol !== "https:") {
      return errorResponse(403, "Only HTTPS target URLs are allowed");
    }

    if (isPrivateHost(parsedTarget.hostname)) {
      return errorResponse(403, "Private/internal addresses are not allowed");
    }

    if (cfg.allowedHosts.length > 0 && !cfg.allowedHosts.includes(parsedTarget.hostname)) {
      return errorResponse(403, `Host not in allowlist: ${parsedTarget.hostname}`);
    }

    // ── 缓存查询 ──
    const cache = caches.default;
    const cacheKey = new Request(targetUrl);
    const requestOrigin = request.headers.get("Origin") || "";

    const cachedResponse = await cache.match(cacheKey);
    if (cachedResponse) {
      return addCorsHeaders(
        new Response(cachedResponse.body, {
          status: cachedResponse.status,
          headers: buildHeaders(
            cachedResponse.headers.get("Content-Type"),
            cachedResponse.headers.get("Content-Length"),
            "HIT"
          ),
        }),
        requestOrigin, cfg
      );
    }

    // ── 回源请求 ──
    const isWallhaven = parsedTarget.hostname.endsWith("wallhaven.cc");
    const isApiEndpoint = parsedTarget.pathname.startsWith("/api/");

    const fetchHeaders = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      Referer: isWallhaven ? `${parsedTarget.protocol}//wallhaven.cc/` : `${parsedTarget.protocol}//${parsedTarget.hostname}/`,
      Accept: "image/webp,image/apng,image/*,*/*;q=0.8",
      "Accept-Encoding": "gzip, deflate, br",
    };

    if (isWallhaven) {
      if (isApiEndpoint && cfg.wallhavenApiKey) {
        // API 接口用 API Key
        fetchHeaders["X-API-Key"] = cfg.wallhavenApiKey;
      } else if (!isApiEndpoint) {
        // 图片直链用 Cookie（从 KV 读取）
        const cookie = await getCookie(env);
        if (cookie) fetchHeaders["Cookie"] = cookie;
      }
    }

    let originResponse;
    try {
      originResponse = await fetch(new Request(targetUrl, {
        method: "GET",
        headers: fetchHeaders,
        redirect: "follow",
      }));
    } catch (err) {
      return errorResponse(502, `Failed to fetch origin: ${err.message}`);
    }

    if (!originResponse.ok) {
      return errorResponse(originResponse.status, {
        error: `Origin returned ${originResponse.status}: ${originResponse.statusText}`,
        target: targetUrl,
        hint: originResponse.status === 403
          ? "源站拒绝访问，可能原因：1) Cookie 未初始化或已彻底过期，请重新调用 /admin/set-cookie  2) 源站封禁了 Cloudflare 出口 IP"
          : originResponse.status === 404
          ? "图片不存在或已被删除"
          : undefined,
      });
    }

    // ── 自动续期：检查 Set-Cookie 并更新 KV ──
    if (isWallhaven && !isApiEndpoint) {
      const setCookieHeaders = originResponse.headers.getAll
        ? originResponse.headers.getAll("Set-Cookie")   // Cloudflare Workers 支持 getAll
        : [originResponse.headers.get("Set-Cookie")].filter(Boolean);

      if (setCookieHeaders.length > 0) {
        ctx.waitUntil((async () => {
          const existing = await getCookie(env);
          const merged = mergeCookies(existing, setCookieHeaders);
          await saveCookie(env, merged);
        })());
      }
    }

    // ── 校验必须是图片 ──
    const contentType = originResponse.headers.get("Content-Type") || "";
    if (!contentType.startsWith("image/")) {
      return errorResponse(415, `Target is not an image (Content-Type: ${contentType})`);
    }

    const contentLength = originResponse.headers.get("Content-Length");

    const baseResponse = new Response(originResponse.body, {
      status: 200,
      headers: buildHeaders(contentType, contentLength, "MISS"),
    });

    const responseToCache = baseResponse.clone();
    const responseToReturn = addCorsHeaders(baseResponse, requestOrigin, cfg);

    ctx.waitUntil(cache.put(cacheKey, responseToCache));

    return responseToReturn;
  },
};

// ─────────────────────────────────────────────
// 管理接口处理
// ─────────────────────────────────────────────

/** GET /admin/set-cookie?secret=xxx&cookie=yyy — 写入初始 Cookie */
async function handleSetCookie(url, env, cfg) {
  if (!cfg.adminSecret) {
    return errorResponse(503, "ADMIN_SECRET not configured");
  }
  if (url.searchParams.get("secret") !== cfg.adminSecret) {
    return errorResponse(401, "Invalid secret");
  }
  if (!env.KV) {
    return errorResponse(503, "KV binding not configured. Please bind a KV namespace named 'KV' in Worker settings.");
  }

  const cookie = url.searchParams.get("cookie");
  if (!cookie) return errorResponse(400, 'Missing "cookie" parameter');

  await saveCookie(env, cookie);
  return new Response(
    JSON.stringify({ success: true, message: "Cookie saved successfully." }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

/** GET /admin/cookie-status?secret=xxx — 查看 Cookie 是否存在 */
async function handleCookieStatus(url, env, cfg) {
  if (!cfg.adminSecret) return errorResponse(503, "ADMIN_SECRET not configured");
  if (url.searchParams.get("secret") !== cfg.adminSecret) {
    return errorResponse(401, "Invalid secret");
  }
  if (!env.KV) return errorResponse(503, "KV binding not configured");

  const cookie = await getCookie(env);
  return new Response(
    JSON.stringify({
      has_cookie: !!cookie,
      // 只显示前 20 个字符，避免泄露
      preview: cookie ? cookie.slice(0, 20) + "..." : null,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

// ─────────────────────────────────────────────
// 工具函数
// ─────────────────────────────────────────────

function isPrivateHost(hostname) {
  const privatePatterns = [
    /^localhost$/i, /^127\./, /^10\./, /^172\.(1[6-9]|2\d|3[01])\./,
    /^192\.168\./, /^169\.254\./, /^0\.0\.0\.0$/, /^::1$/,
    /^fc00:/i, /^fe80:/i, /\.internal$/i, /\.local$/i,
  ];
  return privatePatterns.some((p) => p.test(hostname));
}

function isOriginAllowed(origin, allowedList) {
  if (!origin) return false;
  for (const pattern of allowedList) {
    if (pattern === origin) return true;
    if (pattern.includes("*")) {
      const regexStr = "^" +
        pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^.]+") +
        "$";
      if (new RegExp(regexStr).test(origin)) return true;
    }
  }
  return false;
}

function buildHeaders(contentType, contentLength, cacheStatus) {
  const headers = new Headers({
    "Content-Type": contentType || "image/jpeg",
    "Cache-Control": `public, max-age=${CACHE_MAX_AGE}`,
    "X-Cache": cacheStatus,
    "X-Proxied-By": "CF-Worker",
  });
  if (contentLength) headers.set("Content-Length", contentLength);
  return headers;
}

function addCorsHeaders(response, origin, cfg) {
  const headers = new Headers(response.headers);
  const useWhitelist = !cfg.disableOriginCheck && cfg.allowedOrigins.length > 0;
  const allowOrigin = useWhitelist && origin ? origin : "*";
  headers.set("Access-Control-Allow-Origin", allowOrigin);
  headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type");
  if (useWhitelist) headers.set("Vary", "Origin");
  return new Response(response.body, { status: response.status, headers });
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

function errorResponse(status, message) {
  const body = typeof message === "object"
    ? JSON.stringify(message)
    : JSON.stringify({ error: message });
  return new Response(body, {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
}