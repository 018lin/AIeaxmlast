const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");
const db = require("./db");
const { authenticate, getRequestAccount } = require("./lib/auth");
const { clientIp, guardAiRequest, sendTooManyRequests } = require("./lib/rate-limit");
const { gradeImages } = require("./lib/ai-grader");
const { handleMvpRequest } = require("./lib/mvp-handler");
const { createWholePaperWorker } = require("./lib/whole-paper-worker");
const wholePaperWorker = createWholePaperWorker({ db });

const ROOT_DIR = __dirname;

loadEnvFile(path.join(ROOT_DIR, ".env"));

const PORT = Number(process.env.PORT || 8080);
const MAX_BODY_BYTES = 25 * 1024 * 1024;

// 令牌存在 localStorage 里，一旦出现 XSS 就等于账号被接管，因此脚本只允许同源加载，
// 页面内不留任何内联 <script>。
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
].join("; ");

const SECURITY_HEADERS = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

function applySecurityHeaders(response) {
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => response.setHeader(key, value));
}


const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);

  lines.forEach((line) => {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      return;
    }

    const separatorIndex = trimmed.indexOf("=");

    if (separatorIndex === -1) {
      return;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    let value = trimmed.slice(separatorIndex + 1).trim();

    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    if (!process.env[key]) {
      process.env[key] = value;
    }
  });
}

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  response.end(body);
}

function sendServiceError(response, error) {
  const isDatabaseConfigError = error.message && (error.message.includes("DATABASE_URL") || error.message.includes("POSTGRES_URL"));
  sendJson(response, isDatabaseConfigError ? 503 : 500, {
    message: isDatabaseConfigError ? "服务端未配置数据库连接。" : "数据库服务暂时不可用。",
  });
}

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    request.on("data", (chunk) => {
      size += chunk.length;

      if (size > MAX_BODY_BYTES) {
        reject(new Error("请求内容过大，请压缩图片后重试。"));
        request.destroy();
        return;
      }

      chunks.push(chunk);
    });

    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function validateGradeRequest(payload) {
  const maxScore = Number(payload.maxScore);

  if (!payload.questionImage || !payload.answerImage) {
    return "请上传题目图片和学生作答图片。";
  }

  if (!Number.isFinite(maxScore) || maxScore <= 0) {
    return "满分必须大于 0。";
  }

  if (!String(payload.questionImage).startsWith("data:image/") || !String(payload.answerImage).startsWith("data:image/")) {
    return "图片格式不正确，请上传 PNG、JPG 或 JPEG 图片。";
  }

  return "";
}

async function handleAuth(request, response) {
  let payload;

  try {
    payload = await readJsonPayload(request);
  } catch (error) {
    sendJson(response, 400, { message: "请求数据格式不正确。" });
    return;
  }

  const result = authenticate(payload, { ip: clientIp(request) });

  if (result.retryAfter) {
    response.setHeader("Retry-After", String(result.retryAfter));
  }

  sendJson(response, result.statusCode, result.payload);
}

async function handleAiGrade(request, response) {
  const account = getRequestAccount(request);

  if (!account) {
    sendJson(response, 401, { message: "登录已过期，请重新登录。" });
    return;
  }

  let payload;

  try {
    payload = JSON.parse(await readRequestBody(request));
  } catch (error) {
    sendJson(response, 400, { message: error.message || "请求数据格式不正确。" });
    return;
  }

  const validationMessage = validateGradeRequest(payload);

  if (validationMessage) {
    sendJson(response, 400, { message: validationMessage });
    return;
  }

  const maxScore = Number(payload.maxScore);
  const rubric = String(payload.rubric || "").trim();
  const guard = await guardAiRequest({ db, account, request });

  if (!guard.ok) {
    sendTooManyRequests(response, guard);
    return;
  }

  try {
    const grade = await gradeImages({
      questionImage: payload.questionImage,
      questionName: payload.questionName,
      answerImage: payload.answerImage,
      answerName: payload.answerName,
      maxScore,
      rubric,
    });
    let history = null;
    let historyError = "";

    try {
      history = await db.createAiGradingHistory({
        questionImageId: payload.questionImageId,
        answerImageId: payload.answerImageId,
        questionKind: payload.questionKind,
        questionImage: payload.questionImage,
        questionName: payload.questionName,
        answerImage: payload.answerImage,
        answerName: payload.answerName,
        maxScore,
        rubric,
        model: grade.model,
        result: grade.result,
        rawContent: grade.rawContent,
      }, account);
    } catch (error) {
      historyError = error.message || "AI 阅卷历史保存失败。";
    }

    sendJson(response, 200, {
      model: grade.model,
      result: grade.result,
      rawContent: grade.rawContent,
      history,
      historyError,
    });
  } catch (error) {
    sendJson(response, error.statusCode || 500, {
      message: error.message || "AI 阅卷服务暂时不可用。",
    });
  } finally {
    guard.release();
  }
}

async function readJsonPayload(request) {
  return JSON.parse(await readRequestBody(request));
}

let databaseInitialization;
function ensureLocalDatabase() {
  if (!databaseInitialization) {
    databaseInitialization = db.initDatabase().catch((error) => {
      databaseInitialization = null;
      throw error;
    });
  }
  return databaseInitialization;
}

async function handleListAiGradeHistory(request, response) {
  const account = getRequestAccount(request);

  if (!account) {
    sendJson(response, 401, { message: "登录已过期，请重新登录。" });
    return;
  }

  try {
    const history = await db.listAiGradingHistory(account);
    sendJson(response, 200, { history });
  } catch (error) {
    sendServiceError(response, error);
  }
}

async function handleDeleteAiGradeHistory(request, response) {
  const account = getRequestAccount(request);

  if (!account) {
    sendJson(response, 401, { message: "登录已过期，请重新登录。" });
    return;
  }

  try {
    await db.deleteAiGradingHistory(account);
    sendJson(response, 200, { ok: true });
  } catch (error) {
    sendServiceError(response, error);
  }
}

function serveStatic(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(requestUrl.pathname);
  const normalizedPath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.resolve(ROOT_DIR, `.${normalizedPath}`);

  // Only root-level frontend assets and the /assets image folder are public,
  // never backend source, env files or tests.
  const extension = path.extname(filePath).toLowerCase();
  const relativeDir = path.relative(ROOT_DIR, path.dirname(filePath));
  const publicImageDir = relativeDir === "assets" && [".png", ".jpg", ".jpeg", ".svg", ".ico", ".webp"].includes(extension);
  if ((relativeDir !== "" && !publicImageDir) || !MIME_TYPES[extension] || extension === ".json" ||
      ["db.js", "server.js"].includes(path.basename(filePath).toLowerCase())) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }

    const extension = path.extname(filePath).toLowerCase();
    response.writeHead(200, {
      "Content-Type": MIME_TYPES[extension] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    fs.createReadStream(filePath).pipe(response);
  });
}

const server = http.createServer((request, response) => {
  applySecurityHeaders(response);

  // 路由按精确路径匹配：startsWith 会让 /api/ai-grade-anything 这类路径
  // 意外命中 /api/ai-grade 的处理逻辑。
  const pathname = String(request.url || "").split("?")[0].replace(/\/+$/, "") || "/";

  if (request.method === "POST" && pathname === "/api/auth") {
    handleAuth(request, response);
    return;
  }

  if (request.method === "POST" && pathname === "/api/ai-grade") {
    handleAiGrade(request, response);
    return;
  }

  if (request.method === "GET" && pathname === "/api/ai-grade-history") {
    handleListAiGradeHistory(request, response);
    return;
  }

  if (request.method === "DELETE" && pathname === "/api/ai-grade-history") {
    handleDeleteAiGradeHistory(request, response);
    return;
  }

  if (pathname === "/api/mvp") {
    handleMvpRequest({
      db,
      ensureDatabase: ensureLocalDatabase,
      readJsonBody: readJsonPayload,
      request,
      response,
      workerAvailable: () => wholePaperWorker.isAvailable(),
    });
    return;
  }

  if (pathname.startsWith("/api/")) {
    sendJson(response, 404, { message: "接口不存在。" });
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    sendJson(response, 405, { message: "Method not allowed" });
    return;
  }

  serveStatic(request, response);
});

ensureLocalDatabase()
  .then(() => {
    wholePaperWorker.start();
    server.listen(PORT, () => {
      console.log(`AI grading server running at http://localhost:${PORT}`);
    });
  })
  .catch((error) => {
    console.error("Failed to initialize database:", error);
    process.exit(1);
  });

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    wholePaperWorker.stop();
    server.close();
  });
}
