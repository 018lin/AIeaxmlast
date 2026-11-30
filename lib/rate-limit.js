// 进程内限流与配额工具。
//
// 说明：这里是“单实例”限流。Vercel 每个函数实例各有一份内存，冷启动会清零，
// 因此它挡得住单实例上的暴力破解与瞬时并发，但不能作为唯一账本；
// 每日 AI 配额另有一份落库计数（db.consumeAiQuota），跨实例累计。

const DEFAULT_LOGIN_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_LOGIN_MAX_FAILURES = 5;
const DEFAULT_IP_MAX_FAILURES = 30;
const DEFAULT_LOCK_MS = 10 * 60 * 1000;
const DEFAULT_AI_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_AI_BURST = 30;
const DEFAULT_AI_CONCURRENCY = 2;
const MAX_TRACKED_KEYS = 5000;

function readPositiveInt(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : fallback;
}

function aiDailyLimit() {
  return readPositiveInt(process.env.AI_DAILY_LIMIT, 800);
}

// 客户端 IP 只作为限流维度，不用于鉴权。部署在反向代理后面时取 XFF 首段。
function clientIp(request) {
  const forwarded = request?.headers?.["x-forwarded-for"] || request?.headers?.["X-Forwarded-For"] || "";
  const first = String(forwarded).split(",")[0].trim();

  if (first) {
    return first.slice(0, 64);
  }

  const realIp = request?.headers?.["x-real-ip"] || request?.headers?.["X-Real-IP"] || "";
  if (realIp) {
    return String(realIp).trim().slice(0, 64);
  }

  return String(request?.socket?.remoteAddress || request?.connection?.remoteAddress || "unknown").slice(0, 64);
}

function pruneMap(map) {
  if (map.size <= MAX_TRACKED_KEYS) {
    return;
  }

  const now = Date.now();
  for (const [key, value] of map) {
    const lastSeen = Array.isArray(value) ? value[value.length - 1] : value?.lastSeen;
    if (!lastSeen || now - lastSeen > 60 * 60 * 1000) {
      map.delete(key);
    }
  }

  // 极端情况下仍然超限时，丢掉最早插入的键，避免内存无界增长。
  while (map.size > MAX_TRACKED_KEYS) {
    map.delete(map.keys().next().value);
  }
}

const loginFailures = new Map();

function loginKey(ip, account) {
  return `login:${ip}|${String(account || "").toLowerCase()}`;
}

function failureState(key) {
  const now = Date.now();
  const windowMs = readPositiveInt(process.env.LOGIN_WINDOW_MS, DEFAULT_LOGIN_WINDOW_MS);
  const state = loginFailures.get(key);

  if (!state) {
    return null;
  }

  if (state.blockedUntil && state.blockedUntil > now) {
    return state;
  }

  if (now - state.firstFailureAt > windowMs) {
    loginFailures.delete(key);
    return null;
  }

  return state;
}

// 返回 null 表示放行；返回 { retryAfter } 表示该维度已被锁定。
function checkLoginAllowed(ip, account) {
  const state = failureState(loginKey(ip, account));

  if (state?.blockedUntil && state.blockedUntil > Date.now()) {
    return { retryAfter: Math.ceil((state.blockedUntil - Date.now()) / 1000) };
  }

  const ipState = failureState(`login-ip:${ip}`);

  if (ipState?.blockedUntil && ipState.blockedUntil > Date.now()) {
    return { retryAfter: Math.ceil((ipState.blockedUntil - Date.now()) / 1000) };
  }

  return null;
}

function bumpFailure(key, maxFailures) {
  const now = Date.now();
  const windowMs = readPositiveInt(process.env.LOGIN_WINDOW_MS, DEFAULT_LOGIN_WINDOW_MS);
  const lockMs = readPositiveInt(process.env.LOGIN_LOCK_MS, DEFAULT_LOCK_MS);
  const state = loginFailures.get(key);

  if (!state || now - state.firstFailureAt > windowMs) {
    loginFailures.set(key, { count: 1, firstFailureAt: now, lastSeen: now, blockedUntil: 0 });
  } else {
    state.count += 1;
    state.lastSeen = now;

    if (state.count >= maxFailures) {
      state.blockedUntil = now + lockMs;
    }
  }

  pruneMap(loginFailures);
}

function recordLoginFailure(ip, account) {
  bumpFailure(loginKey(ip, account), readPositiveInt(process.env.LOGIN_MAX_FAILURES, DEFAULT_LOGIN_MAX_FAILURES));
  bumpFailure(`login-ip:${ip}`, readPositiveInt(process.env.LOGIN_MAX_IP_FAILURES, DEFAULT_IP_MAX_FAILURES));
}

function clearLoginFailures(ip, account) {
  loginFailures.delete(loginKey(ip, account));
}

const aiBuckets = new Map();
const aiInflight = new Map();

// 固定窗口计数即可：目的是挡住脚本循环，不需要毫秒级精度。
function takeAiBurst(account) {
  const now = Date.now();
  const windowMs = readPositiveInt(process.env.AI_BURST_WINDOW_MS, DEFAULT_AI_WINDOW_MS);
  const limit = readPositiveInt(process.env.AI_BURST_LIMIT, DEFAULT_AI_BURST);
  const key = `ai:${account}`;
  const recent = (aiBuckets.get(key) || []).filter((timestamp) => now - timestamp < windowMs);

  if (recent.length >= limit) {
    aiBuckets.set(key, recent);
    return { ok: false, retryAfter: Math.ceil((windowMs - (now - recent[0])) / 1000) };
  }

  recent.push(now);
  aiBuckets.set(key, recent);
  pruneMap(aiBuckets);
  return { ok: true, retryAfter: 0 };
}

// 返回 release 函数；返回 null 表示该账号已有并发 AI 请求在跑。
function acquireAiSlot(account) {
  const key = `ai-inflight:${account}`;
  const limit = readPositiveInt(process.env.AI_MAX_CONCURRENCY, DEFAULT_AI_CONCURRENCY);
  const active = aiInflight.get(key) || 0;

  if (active >= limit) {
    return null;
  }

  aiInflight.set(key, active + 1);
  let released = false;

  return () => {
    if (released) {
      return;
    }

    released = true;
    const remaining = (aiInflight.get(key) || 1) - 1;

    if (remaining <= 0) {
      aiInflight.delete(key);
    } else {
      aiInflight.set(key, remaining);
    }
  };
}

// 进入 AI 接口前的统一闸门：先看并发，再看频率，最后看当日落库配额。
async function guardAiRequest({ db, account, request }) {
  const release = acquireAiSlot(account);

  if (!release) {
    return {
      ok: false,
      statusCode: 429,
      retryAfter: 30,
      message: "该账号有正在进行中的 AI 请求，请等待当前批改完成后再试。",
    };
  }

  try {
    const burst = takeAiBurst(account);

    if (!burst.ok) {
      release();
      return {
        ok: false,
        statusCode: 429,
        retryAfter: burst.retryAfter,
        message: "AI 请求过于频繁，请稍后再试。",
      };
    }

    const limit = aiDailyLimit();

    if (typeof db?.consumeAiQuota === "function") {
      const quota = await db.consumeAiQuota(account, limit);

      if (!quota.ok) {
        release();
        return {
          ok: false,
          statusCode: 429,
          retryAfter: 3600,
          message: `今日 AI 调用已达上限（${quota.limit} 次），请明日再试或联系管理员调整额度。`,
        };
      }
    }
  } catch (error) {
    release();
    throw error;
  }

  return { ok: true, release, ip: clientIp(request) };
}

function sendTooManyRequests(response, guard, extraHeaders = {}) {
  const body = JSON.stringify({ message: guard.message || "请求过于频繁，请稍后重试。" });
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Retry-After": String(guard.retryAfter || 60),
    ...extraHeaders,
  };

  if (typeof response.writeHead === "function") {
    response.writeHead(guard.statusCode || 429, headers);
    response.end(body);
    return;
  }

  response.statusCode = guard.statusCode || 429;
  Object.entries(headers).forEach(([key, value]) => response.setHeader(key, value));
  response.end(body);
}

module.exports = {
  acquireAiSlot,
  aiDailyLimit,
  checkLoginAllowed,
  clearLoginFailures,
  clientIp,
  guardAiRequest,
  recordLoginFailure,
  sendTooManyRequests,
  takeAiBurst,
};
