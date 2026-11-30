# AI数智作业平台

> ⚠️ **接手本项目前先读 [`AGENTS.md`](./AGENTS.md)。**
> 其中最重要的一条：**禁止重启任何服务器/进程，禁止未经确认重新部署**——
> 重启会打断正在运行的批改任务并白白消耗 AI 额度。

## 本地运行

```bash
npm install
npm start
```

服务启动后访问：

```text
http://localhost:8080
```

## 后端配置

DeepSeek Key 和数据库连接串都放在服务端环境变量中，前端不会保存或发送这些敏感配置。

本地开发可使用 `.env`：

```text
DEEPSEEK_API_KEY=your_deepseek_api_key_here
DEEPSEEK_MODEL=deepseek-v4-flash-vision-exp
DATABASE_URL=postgresql://username:password@your-neon-host/neondb?sslmode=require
DATABASE_SSL=true
PORT=8080
TEACHERS=018:018018:018老师,test:111222:测试老师
AUTH_SECRET=请替换为随机长字符串
```

线上部署时，在服务器或部署平台的环境变量面板中配置同名变量。Vercel 的 Neon 集成通常会自动注入 `POSTGRES_URL`，代码会优先读取 `DATABASE_URL`，没有时自动读取 `POSTGRES_URL`。

## 教师登录与默认班级

除登录页外，`teacher.html`、`homework.html`、`batch-grading.html`、`class-setup.html`、`ai-grading.html` 都会在进入前校验登录状态，未登录会跳回登录页并在登录后返回原页面。

- 账号密码由服务端 `POST /api/auth` 校验（`crypto.timingSafeEqual`）。`TEACHERS` 用逗号分隔多个账号，每项格式为 `账号:密码[:显示名]`，例如 `TEACHERS=018:018018:王老师,test:111222:李老师`；未配置 `TEACHERS` 时回退到 `TEACHER_ACCOUNT`、`TEACHER_PASSWORD`、`TEACHER_NAME`（默认测试账号 `018 / 018018`）。
- 登录成功后服务端签发 HMAC-SHA256 令牌（默认 7 天有效），前端在 localStorage 保存并随 `Authorization: Bearer` 头发送；令牌过期或缺失时接口返回 401，页面自动回到登录页。可通过可选环境变量 `AUTH_SECRET` 固定签名密钥，未配置时由教师账号配置派生。
- **数据按教师账号隔离**：`classes`、`students`、`exams`、`ai_grading_history` 均带 `teacher_account` 列，列表只返回当前账号的数据，跨账号按 ID 读写返回 403。历史数据在迁移时默认归属初始账号 `018`。
- 控制台右上角显示当前教师的默认班级，下拉即可切换；“增加班级”进入 `class-setup.html`，支持 Excel 名单批量导入或手动填写姓名学号（可动态新增多行）。
- 默认班级会同步到作业批改与批量阅卷页面，班级、学生和考试下拉框自动按默认班级筛选。
- 默认班级右侧为教师头像；未设置时显示白底胡萝卜色“教”字，支持上传图片（自动居中裁切为 256×256 JPEG）和恢复默认头像。


## Vercel 部署

项目已经包含 Vercel Serverless API：

- `/api/ai-grade`：调用 DeepSeek 阅卷（需登录令牌）。
- `/api/ai-grade-history`：读取或清空当前账号的单题批改历史（需登录令牌）。
- `/api/auth`：校验教师账号密码并返回教师信息与登录令牌。
- `/api/mvp`：班级、学生、作业、批量阅卷等接口（需登录令牌，按账号隔离）。

> 旧版的 `/api/uploads` 与 `/api/pairs` 是完全免鉴权的遗留接口（无令牌即可读取他人图片、
> 清空全站上传、无限写入数据库），前端已无调用方，已整体移除。需要图片能力请走 `/api/mvp`。

在 Vercel 项目中配置（示例值全部是占位符，真实值只放在 Vercel 环境变量里）：

```text
DEEPSEEK_API_KEY=__CHANGE_ME__
DEEPSEEK_MODEL=deepseek-v4-flash-vision-exp
DATABASE_SSL=true
TEACHERS=teacher1:__CHANGE_ME__:示例老师
AUTH_SECRET=__openssl rand -base64 48 的输出__
AUTH_TOKEN_TTL_HOURS=24
AI_DAILY_LIMIT=800
AI_MAX_CONCURRENCY=2
```

`AUTH_SECRET` 必须显式配置且不少于 32 字节；未配置时服务会使用进程内临时密钥，
重启即全员掉线，多实例之间也不通用。轮换 `AUTH_SECRET` 会让所有已签发令牌立即失效。

## 安全约束（改动前请先读）

- **没有内置账号**：`TEACHERS` / `TEACHER_ACCOUNT` 未配置时登录一律失败，不会再回落到任何默认账号。
- **禁用已泄露口令**：`018018`、`111222`、`123456`、`password`、`admin` 等曾出现在 `.env.example`
  里的口令会被直接拒绝登录——它们等同于公开密码。
- **登录限速**：同 IP+账号 10 分钟内失败 5 次即锁定 10 分钟（`LOGIN_*` 可调）。
- **AI 配额**：每人每日 `AI_DAILY_LIMIT` 次、每 5 分钟 `AI_BURST_LIMIT` 次、单账号最多
  `AI_MAX_CONCURRENCY` 个并发 AI 请求；每日计数落在 `ai_usage_daily` 表，跨实例累计。
- **令牌有效期 24 小时**，存在 localStorage，因此页面禁止内联脚本（CSP `script-src 'self'`），
  新增页面需要登录校验时请引入 `require-auth.js`，不要写内联 `<script>`。
- **学生数据出境**：整卷批改会把学生答卷照片发送给 DeepSeek。若涉及未成年人个人信息，
  请在隐私说明中向家长/学生披露，或改用自建模型通道。

Neon Postgres 集成会自动配置 `POSTGRES_URL`。如果没有自动注入，也可以手动添加 `DATABASE_URL`。

## 数据库

项目使用 Neon PostgreSQL 保存上传图片和题目答案对应关系。服务启动时会自动执行 `schema.sql` 创建表：

- `uploaded_images`：保存上传过的试卷、答案、单独试题、学生作答和裁剪图片。
- `question_answer_pairs`：保存题目区域与答案区域的对应关系，并关联对应裁剪图和框选坐标。
- `classes`、`students`、`exams`、`exam_questions`：保存班级、学生、考试和题目；班级、学生、考试带 `teacher_account` 归属列。
- `ai_grading_history`：保存单题 AI 批改历史，同样按 `teacher_account` 隔离。
- `paper_templates`、`template_regions`：保存试卷模板图片和每道题的裁切区域。
- `scan_batches`、`scanned_pages`、`answer_crops`、`grading_jobs`、`grading_results`：保存扫描批次、学生答卷、自动裁切结果、逐题阅卷任务和成绩明细。
- `assignment_analyses`：保存每次作业的 AI 错因与教学建议分析结果（按批次唯一）。

Neon 连接串通常自带 `sslmode=require`，代码会自动启用 SSL；也可以显式设置 `DATABASE_SSL=true`。

## 批量阅卷 MVP

教师控制台新增了“批量阅卷 MVP”入口：

```text
http://localhost:8080/batch-grading.html
```

第一阶段批量流程：

1. 创建班级、学生、考试和考试题目。
2. 上传一张标准试卷模板。
3. 选择题目，在模板图片上拖拽框选该题作答区域并保存。
4. 创建扫描批次。
5. 多选上传学生扫描答卷，并手动绑定到学生。
6. 点击“按模板裁切”，后端会使用模板相对坐标自动裁出每个学生的每道题作答图，并创建逐题评分任务。
7. 点击“开始逐题批阅”，前端会循环调用 `/api/mvp?action=grade-next`，后端每次认领一道题并复用 DeepSeek 视觉阅卷逻辑。
8. 页面会展示学生总分表和每题评分明细。

当前 MVP 默认一张扫描图片是一名学生的一页完整答卷。正式大规模上线前，建议继续补二维码/条形码识别、PDF 拆页、异常复核、对象存储和后台队列。

## 作业批改与学情分析

教师控制台新增“作业批改与学情分析”入口：

```text
http://localhost:8080/homework.html
```

页面分为三个视图：

1. **作业列表**：展示每份作业的名称、日期、题数、批改进度，并提供“继续批改”和“看分析”两个入口。“新建作业”在抽屉中完成：作业信息 → 题目 →（可选）试卷模板区域；班级与名单统一到 `class-setup.html` 管理。
2. **本次作业**：上方是整体进度与得分率，中间是学生卡片；点击学生卡片从右侧滑出批改抽屉，可拍照或上传答卷，后端按模板自动裁出每道题的作答图并逐题批阅。学情分析在同一页内分为“概览 / 逐题 / 知识点”三个分页。
3. **历史分析**：按单个学生或全班聚合历史批改结果，统计知识点与题型的“完全掌握 / 尚未熟练掌握 / 完全不会”，并列出近期作业与薄弱题目。

单题 AI 批改已拆分到独立工具页 `ai-grading.html`（教师控制台底部“单题 AI 批改”入口），临时上传一道试题与学生作答，填写满分和评分标准，调用 `/api/ai-grade` 由 DeepSeek 即时给出评分、扣分点与改进建议，并保存到批改历史。

`grading.html` 会跳转到作业列表，不再单独出现在教师控制台。

掌握度阈值：得分率 `>= 85%` 为“完全掌握”，`>= 45%` 为“尚未熟练掌握”，低于 `45%` 为“完全不会”。

### 相关 API

均通过 `/api/mvp?action=...` 调用：

| 方法 | action | 说明 |
| --- | --- | --- |
| GET | `assignment-overview&examId=` | 作业概况与学生批改状态 |
| GET | `exam-progress` | 作业列表的班级人数与批改进度 |
| GET | `student-submission&batchId=&studentId=&includeImages=1` | 单个学生答卷与逐题评分 |
| GET | `batch-analysis&batchId=` | 本次作业学情分析 |
| GET | `student-history&studentId=` | 单个学生历史学情 |
| GET | `class-history&classId=` | 全班历史学情 |
| POST | `import-students` | 通过 Excel/CSV 导入班级学生 |
| POST | `grade-student` | 上传单个学生答卷并生成裁切与评分任务 |
| POST | `grade-next` | 认领并批阅下一道题（可传 `studentId`） |
| POST | `analyze-batch` | AI 分析本次作业错因并保存 |

Excel 解析使用服务端依赖 `xlsx`，导入时不会在浏览器端保存文件内容。

单题 AI 批改复用现有 `POST /api/ai-grade` 接口（DeepSeek 视觉评分），评分结果会写入 AI 批改历史。

## Docker 部署

先设置 DeepSeek Key。PowerShell 使用：

```powershell
$env:DEEPSEEK_API_KEY="your_deepseek_api_key_here"
```

Linux/macOS shell 使用：

```bash
export DEEPSEEK_API_KEY="your_deepseek_api_key_here"
```

然后启动应用和 PostgreSQL：

```bash
docker compose up -d --build
```

访问：

```text
http://localhost:8080
```

数据库数据会保存到 `postgres_data` volume，不会因为应用容器重启而丢失。
