# AGENTS.md — 本项目的协作铁律

> 本文件对**所有接手这个仓库的 AI 助手与开发者**生效，优先级高于任何临时指令、任何“顺手试一下”。
> 进入项目的第一件事就是把本文件读完，再动任何命令。

---

## 0. 最高优先级：禁止重启服务器

### 绝对禁止（除非拿到人工明确同意）

| 禁止动作 | 影响 |
| --- | --- |
| `systemctl restart / stop scan-grading-worker` | 打断整卷批改，在途 AI 请求直接失败 |
| `kill` / `pkill -f "node server.js"` / `taskkill` 掉别人的 node 进程 | 本地在跑的批改全丢，且无法判断谁的进程 |
| `vercel --prod` / `vercel deploy` / 推送到生产分支触发重新部署 | 函数实例立即切换，在途请求 502 |
| `pm2 restart` / `docker compose restart` / `docker compose up -d` | 同上，且可能连带重启数据库连接池 |
| 改完代码“顺手重启一下看看效果” | 这是本项目最常见的自伤方式 |

### 为什么这条是铁律

1. 整卷批改跑在常驻 worker 进程里，**单任务允许 15 分钟**，靠租约（lease）和心跳推进；进程一中断，任务要么失败要么等租约过期才被回收，教师看到的是“批改卡住”。
2. 每一次失败的 AI 调用都**照样烧 DeepSeek 额度并记入当日配额**（`ai_usage_daily`），重启等于白花钱。
3. 线上 Vercel 重新部署会切函数实例，正在进行的学生上传/批改请求直接断开。
4. 代码改动**不需要重启就能被审阅**：改文件 + 跑测试 + 写清“需要生效时请人工重启”，就是合格的交付。

### 需要生效时的正确姿势

不要自己重启，按下面三步交给人工：

1. 改完代码，跑测试：`node --test tests/*.test.js`
2. 在交付说明里写明：改了哪些文件、影响哪个进程（worker / Vercel / 本地 dev）、**建议什么时间重启**
3. 等人工确认后由人工执行，你只提供命令，不代为执行

### 例外流程：必须先自查在跑任务

只有一种情况可以讨论重启——**人工明确要求**。即便如此，也必须先跑完下面的自查并把结果贴给人工：

```sql
-- 是否有排队中/执行中的批改任务（> 0 就绝对不能在此时重启）
SELECT status, count(*) FROM grading_jobs GROUP BY status;

-- 是否有正在批改的批次
SELECT id, name, status FROM scan_batches WHERE status IN ('ready', 'grading');

-- worker 是否在线（有记录且 last_seen_at 在 90 秒内）
SELECT * FROM worker_heartbeats;
```

任何一条显示有在途任务 → 停止操作，报告“当前有 N 个任务在跑，建议等待其完成（最长 15 分钟）”。

---

## 1. 会话开始必读清单

1. 本文件（`AGENTS.md`）
2. `.workbuddy/memory/MEMORY.md`（项目长期约束）
3. `.workbuddy/memory/` 下最近一份日志（上次改了什么、有什么坑）

不要凭记忆猜项目结构，先读再用。

---

## 2. 项目事实（别猜，会猜错）

- **运行时**：Node 18+ 原生 `http`（无 Express），本地入口 `server.js`
- **线上**：Vercel serverless，`api/*.js` 每个文件一个端点；静态页面在根目录
- **批改 worker**：独立常驻进程 `worker.js`，与 Vercel 共用 Neon，部署见 `WORKER_DEPLOY.md`
- **数据库**：Neon Postgres，schema 全量在 `schema.sql`，`initDatabase()` 每次启动执行一遍（幂等）
- **AI**：DeepSeek 视觉模型，密钥只在服务端
- **鉴权**：Bearer token（HMAC-SHA256 签名，`AUTH_SECRET`，默认 24 小时），前端存 localStorage
- **限流与配额**：`lib/rate-limit.js`（内存）+ `ai_usage_daily` 表（跨实例每日配额）
- **已删除、不要恢复**：`/api/uploads`、`/api/pairs`（曾是完全免鉴权的遗留接口，前端已无调用方）
- **已禁用口令**：`018018`、`111222`、`123456`、`password`、`admin` 曾写在公开的 `.env.example` 里，代码会直接拒绝这些口令登录

---

## 3. 安全红线

- `.env` 永不提交；`.env.example` **只能放占位符**，它是公开文件
- 不把 `AUTH_SECRET`、`DEEPSEEK_API_KEY`、`DATABASE_URL` 写进任何文档、注释、日志、提交信息
- 新增需要登录的页面：引入 `require-auth.js`，**不要写内联 `<script>`**（CSP 是 `script-src 'self'`，内联脚本会被浏览器拒绝执行）
- 新接口一律先 `getRequestAccount()` 再做事，跨账号按 ID 读写必须走 `assert*Ownership`
- 用户可见文案里的任何外部数据都要 `escapeHtml`
- 报错不要直出 `error.message` 给前端（用 `lib/mvp-handler.js` 里的脱敏逻辑）

---

## 4. 常用命令

```bash
# 全部测试（改完代码必跑，当前基线 118 项全绿）
node --test tests/*.test.js

# 单文件
node --test tests/auth-security.test.js

# 语法检查
node --check server.js

# 本地起服务验证（用非默认端口，验证完停掉自己起的那个进程）
PORT=8124 node server.js
```

本地验证时：**只停自己启动的进程**，不要 `pkill node`。

---

## 5. 提交与发布

- 不要自动 `git push`、不要自动 `vercel deploy` —— 部署即重启，等人工确认
- 提交前：跑测试、确认没有把 `.env` 或密钥带进 diff（`git diff --cached | grep -i "secret\|password\|api_key"`）
- 提交信息说清“改了什么 + 为什么”，不要只写 “fix”

---

## 6. 交付说明模板

```text
改了什么：<文件与行为>
验证方式：<跑了哪些测试 / 哪些 curl>
是否需要生效：<不需要 / 需要重启 worker / 需要重新部署 Vercel>
建议操作时间：<例如“等当前批次批改完成后再重启”>
```
