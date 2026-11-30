const crypto = require("crypto");
const { checkLoginAllowed, clearLoginFailures, recordLoginFailure } = require("./rate-limit");

// 登录态有效期：默认 24 小时。令牌无法在服务端单独吊销，轮换 AUTH_SECRET
// 会让所有已签发令牌立即失效，因此 TTL 不宜过长。
const DEFAULT_TOKEN_TTL_HOURS = 24;
const MIN_SECRET_LENGTH = 32;
const PLACEHOLDER_SECRETS = new Set([
  "please-change-to-a-long-random-string",
  "changeme",
  "secret",
  "your-secret",
]);

// 这些口令曾在公开仓库的 .env.example 里出现，等同于全互联网可见。
// 保留它们在环境变量里就等于没有密码，因此直接拒绝登录，直到管理员更换。
const LEAKED_PASSWORDS = new Set(["018018", "111222", "123456", "password", "admin", "12345678"]);

let warnedSecret = false;
let ephemeralSecret = "";

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function getTokenTtlMs() {
  const hours = Number(process.env.AUTH_TOKEN_TTL_HOURS);
  const safeHours = Number.isFinite(hours) && hours > 0 ? Math.min(hours, 24 * 30) : DEFAULT_TOKEN_TTL_HOURS;
  return Math.round(safeHours * 60 * 60 * 1000);
}

// 签名密钥只从 AUTH_SECRET 读取。没有配置时宁可让令牌在一次进程内有效，
// 也不能由教师账号口令派生——口令一旦泄露，派生出来的密钥就等同于公开。
function getTokenSecret() {
  const explicit = String(process.env.AUTH_SECRET || "").trim();

  if (explicit) {
    if (!warnedSecret && (explicit.length < MIN_SECRET_LENGTH || PLACEHOLDER_SECRETS.has(explicit.toLowerCase()))) {
      warnedSecret = true;
      console.warn(
        "[security] AUTH_SECRET 过短或仍是示例值，请改用 32 字节以上的随机串（例如 openssl rand -base64 48）。"
      );
    }

    return explicit;
  }

  if (!ephemeralSecret) {
    ephemeralSecret = crypto.randomBytes(48).toString("base64url");
    console.warn(
      "[security] 未配置 AUTH_SECRET：本次进程使用临时随机密钥，服务重启后所有登录态失效，且多实例之间不通用。"
    );
  }

  return ephemeralSecret;
}

function signToken(account, ttlMs = getTokenTtlMs()) {
  const issuedAt = Date.now();
  const expiresAt = issuedAt + ttlMs;
  const payload = Buffer.from(JSON.stringify({ account, issuedAt, expiresAt })).toString("base64url");
  const signature = crypto.createHmac("sha256", getTokenSecret()).update(payload).digest("base64url");

  return { token: `${payload}.${signature}`, expiresAt };
}

function verifyToken(token) {
  const [payload, signature] = String(token || "").split(".");

  if (!payload || !signature) {
    return null;
  }

  const expected = crypto.createHmac("sha256", getTokenSecret()).update(payload).digest("base64url");

  if (!safeEqual(signature, expected)) {
    return null;
  }

  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));

    if (!data?.account || !data?.expiresAt || Number(data.expiresAt) <= Date.now()) {
      return null;
    }

    return { account: String(data.account), expiresAt: Number(data.expiresAt) };
  } catch (error) {
    return null;
  }
}

function getRequestAccount(request) {
  const header = request?.headers?.authorization || request?.headers?.Authorization || "";
  const [scheme, token] = String(header).split(" ");

  if (scheme?.toLowerCase() !== "bearer" || !token) {
    return "";
  }

  return verifyToken(token)?.account || "";
}

function parseTeachers(raw) {
  return String(raw || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [account = "", password = "", ...nameParts] = entry.split(":");
      return {
        account: account.trim(),
        password,
        name: nameParts.join(":").trim(),
      };
    })
    .filter((entry) => entry.account && entry.password);
}

// 不再内置任何默认账号：没有配置就是没有账号，登录一律失败。
function listTeachers() {
  const configured = parseTeachers(process.env.TEACHERS);

  if (configured.length) {
    return configured;
  }

  const account = String(process.env.TEACHER_ACCOUNT || "").trim();
  const password = String(process.env.TEACHER_PASSWORD || "");

  if (account && password) {
    return [
      {
        account,
        password,
        name: String(process.env.TEACHER_NAME || "").trim(),
      },
    ];
  }

  return [];
}

function authenticate(payload, options = {}) {
  const account = String(payload?.account || "").trim();
  const password = String(payload?.password || "");
  const ip = String(options.ip || "unknown");

  if (!account || !password) {
    return {
      statusCode: 400,
      payload: { message: "请输入账号和密码。" },
    };
  }

  const locked = checkLoginAllowed(ip, account);

  if (locked) {
    return {
      statusCode: 429,
      payload: { message: `登录尝试过于频繁，请 ${Math.ceil(locked.retryAfter / 60)} 分钟后再试。` },
      retryAfter: locked.retryAfter,
    };
  }

  const teachers = listTeachers();

  if (!teachers.length) {
    // 配置缺失属于服务端问题，不泄漏“账号不存在”这类可枚举信息。
    return {
      statusCode: 503,
      payload: { message: "服务端尚未配置教师账号，请联系管理员。" },
    };
  }

  const teacher = teachers.find((entry) => entry.account === account);

  if (teacher && LEAKED_PASSWORDS.has(String(teacher.password))) {
    console.error(`[security] 账号 ${teacher.account} 仍在使用已公开的初始口令，已拒绝其登录，请立即更换。`);
    return {
      statusCode: 503,
      payload: { message: "该账号仍在使用已公开的初始口令，已被系统禁用，请联系管理员更换密码。" },
    };
  }

  if (!teacher || !safeEqual(password, teacher.password)) {
    recordLoginFailure(ip, account);
    return {
      statusCode: 401,
      payload: { message: "账号或密码不正确。" },
    };
  }

  clearLoginFailures(ip, account);
  const session = signToken(teacher.account);

  return {
    statusCode: 200,
    payload: {
      ok: true,
      teacher: {
        account: teacher.account,
        name: teacher.name || `${teacher.account}老师`,
      },
      token: session.token,
      expiresAt: session.expiresAt,
    },
  };
}

module.exports = {
  authenticate,
  getRequestAccount,
  getTokenTtlMs,
  listTeachers,
  signToken,
  verifyToken,
};
