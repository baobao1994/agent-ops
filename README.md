# AgentOps

本地优先的 AI Agent 可观测性、跨工具会话考古、五端 Skills 治理与知识沉淀控制台。面向多 Agent 协作开发者，基于 **Node 22 原生 `node:sqlite` + Fastify 5 + React 19 + Vite 6** 构建，零 native C++ 编译依赖。

## 界面预览

> 截图在隔离演示数据环境中生成，不包含本机真实会话或配置。

| 总览封面 / Cover & Setup | Token 账本 / Token Ledger |
| :---: | :---: |
| ![总览封面](docs/screenshots/01-cover.png) | ![Token 账本](docs/screenshots/02-token-ledger.png) |
| 工具 Token 份额 / Tool Share | 90 天脉冲热力图 / 90-Day Pulse |
| ![工具 Token 份额](docs/screenshots/03-tool-share.png) | ![90 天脉冲热力图](docs/screenshots/04-heatmap.png) |
| 算力消耗排行 / Models & Providers | 项目投入榜 / Top Projects |
| ![算力消耗排行](docs/screenshots/05-models.png) | ![项目投入榜](docs/screenshots/06-projects.png) |
| 工具调用与错率 / Tool Telemetry | 会话考古 / Session Archaeology |
| ![工具调用与错率](docs/screenshots/07-tools.png) | ![会话考古](docs/screenshots/08-archaeology.png) |
| 会话回放 / Session Replay | Skills 漂移矩阵 / Skills Matrix |
| ![会话回放](docs/screenshots/09-session-replay.png) | ![Skills 漂移矩阵](docs/screenshots/10-skills-matrix.png) |
| MCP 配置体检 / MCP Inspector | Rules Token 预算 / Rules Budget |
| ![MCP 配置体检](docs/screenshots/11-mcp-inspector.png) | ![Rules Token 预算](docs/screenshots/12-rules-budget.png) |
| 经验库 / Knowledge Vault | 资产健康总览 / Asset Health |
| ![经验库](docs/screenshots/13-vault.png) | ![资产健康总览](docs/screenshots/14-asset-health.png) |

## 五大核心能力

1. **驾驶舱真实账本（Command Cockpit）**
   - 汇总全部本地 AI 工具的会话数、消息/步骤、工具调用与错误率、精确 Token 构成（Input / Cache Read / Cache Write / Output / Reasoning）及 Prompt Cache 命中率。
   - 提供 90 天活跃度热力图（支持 Sessions / Tokens 切换与点击下钻）、Model/Provider 消耗排行、项目工作区投入排行、Top 工具错误率榜与资产健康摘要。
   - Paseo 编排会话自身 Token 记 `0` 并关联原生会话账单，杜绝跨层双算。

2. **CJK FTS5 跨工具会话考古（Session Archaeology）**
   - 基于 SQLite FTS5 + `unicode61` 与确定性中文单字分词预处理，同时解决中文短词/子串检索与英文标识符前缀匹配问题。
   - 支持按来源、模型、项目、日期区间、`hasThinking`、`hasToolError`、收藏状态筛选与毫秒级检索。
   - 右侧回放工作台集成完整时间线（含可折叠 Thinking、Tool Call 入参/输出与退出码）、触达文件清单、Shell 命令清单、Paseo/OpenCode 父子 Subagent 编排树，支持导出 Markdown 或 Skill 草稿。

3. **五端 Skills 漂移矩阵与自动备份回滚（5-Root Skill Matrix）**
   - 统一扫描 `agents`（`~/.agents/skills`）、`gemini`（`~/.gemini/config/skills`）、`claude`（`~/.claude/skills`）、`opencode`（`~/.config/opencode/skills`）、`dsh`（`~/.dsh/skills`）五套目录。
   - 计算规范化内容 SHA-256，判定 `synced` / `drifted` / `symlink` / `orphan` / `broken` / `missing` 六种状态。
   - 内置纯 TS Myers 行级 Diff（并排/行内视图）、一键同步（`copy` 或 `symlink`）、在线编辑与新建向导；所有变更写入前自动备份至 `<AGENT_OPS_DATA_DIR>/backups/<backupId>/`，支持一键回滚。

4. **MCP 脱敏体检与 Rules Token 预算（MCP & Rules Inspector）**
   - 只读聚合 10 端 MCP 配置：`claude`（`~/.claude.json`）、`gemini`（`~/.gemini/config/mcp_config.json`）、`opencode`（`~/.config/opencode/opencode.json`）、`paseo`（`~/.paseo/config.json`）、`dsh`（`~/.dsh/profiles/*/cordis.patch.yml` 中的 `@deepseek-ai/dsh-mcp-client` 条目，注释掉的条目自动忽略）、`codex`（`~/.codex/config.toml` 的 `[mcp_servers.*]`）、`cursor`（`~/.cursor/mcp.json`）、`trae`（`~/Library/Application Support/Trae CN|Trae/User/mcp.json`）、`workbuddy`（`~/.workbuddy/mcp.json`）、`doubao`（插件工程根目录 `mcp.json`，扫描豆包工作区下同时含 `plugin.json` 的工程，可用 `AGENT_OPS_DOUBAO_PLUGIN_DIRS` 追加目录）。
   - 自动检测非法键名（`INVALID_KEY`）、缺失可执行文件或脚本（`MISSING_COMMAND`）、空配置（`EMPTY_CONFIG`）、跨工具漂移（`CROSS_TOOL_DRIFT`）与禁用状态（`DISABLED`）。
   - 自动发现全局、工作区、工具与插件级 `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `rules/*.md` 文件，按 CJK/ASCII 混合公式估算 Token 占用与 200K 上下文预算占比，支持任意两份 Rules 并排 Diff。

5. **Knowledge Vault（经验库与收藏夹）**
   - 支持会话收藏置顶与备注、结构化经验卡 CRUD（Markdown 正文、标签、关联会话、关键命令与触达文件清单），支持导出 `.md` 文件。
   - 顶部 `⌘K` 全局命令面板并行检索会话、Skills、经验卡与 MCP 服务。

## 支持的 10 大工具源

| 工具源 (`source`) | 默认路径 / 数据格式 | 关键解析机制 |
| :--- | :--- | :--- |
| `dsh` | `~/.dsh/sessions/<encoded-cwd>/<id>/session.v4.jsonl.zstd` | 纯 Node 多帧 Zstd 分帧解压（避免单帧截断），丢弃 `data.stream` 降内存，优先采用会话内精确 `cwd` |
| `antigravity` | `~/.gemini` 与 Paseo profile 下 `antigravity-cli/` | `brain/` 与 `config/` 按 `realpath` 去重防双算，`conversation_metadata.json` 跨 profile 按时间合并 |
| `opencode` | `~/.local/share/opencode/opencode.db` | 只读模式打开 SQLite，严格表名白名单（`session`/`message`/`part`/`project`） |
| `paseo` | `~/.paseo/agents/*/*.json` + `paseo.db` | 增量水位扫描，索引期跳过 42 万行 `timeline_text`，回放期按需直查；自身 Token 记 `0` 防双算 |
| `claude` | `~/.claude/projects/<encoded-cwd>/*.jsonl` | 零依赖 JSONL 解析器，提取消息、thinking、工具调用与 token usage |
| `codex` | `~/.codex/sessions/**/*.jsonl` | 零依赖 JSONL 解析器，解析 `session_meta`、`response_item` 与 `token_count` |
| `workbuddy` | `~/.workbuddy/projects/<encoded-cwd>/<sessionId>.jsonl` | 解析 `message` / `reasoning` / `function_call` / `function_call_result` 与 `ai-title`；Token 来自 `message.usage`（snake_case）或 `providerData.usage`（camelCase），按「input 含缓存」口径换算为 `Input(未命中缓存) + CacheRead + Output + Reasoning`，避免双算 |
| `trae` | `<User>/workspaceStorage/*/state.vscdb`（Trae CN / Trae / `~/.trae`） | 只读打开 SQLite `ItemTable`，读取 `memento/icube-ai-agent-storage`；解析会话标题/时间、消息、`agentTaskContent.guideline.planItems` 中的思考与工具计划；`tokenUsage` 有真实值时入账；无真实用量的会话按文本字符写入**估算 Token**（`est_tokens_input/output`），不混入精确账本（本地仅缓存最近会话，空占位自动跳过） |
| `doubao` | `~/Library/Application Support/Doubao/Default/.doubao/agent_mode/workspace/.sessions/<sid>/agents/<aid>/system/trajectory.jsonl` | 读取 OpenAI 风格 `trajectory.jsonl` 与 `assignment.md`（角色/创建时间/需求）；主 Agent 为会话主体，Organizer/Subagent 作为子会话挂父子树；本地无 timestamp 与 token 字段，精确 Token 记 `0`，另按消息文本字符写入**估算 Token**（`est_tokens_input/output`），仍统计消息/工具/思考与全文检索 |
| `cursor` | `~/.cursor/projects/<project>/agent-transcripts/**/*.jsonl` | best-effort 容错解析（Claude 风格 `message.content` 块 / AI SDK `tool-call` 风格 / 顶层 `tool_calls`）；本地通常不保存 token，有 `usage` 字段才累加，否则记 `0` |

> Token 统计口径：统一为 `Input`（未命中缓存的输入）+ `Cache Read` + `Cache Write` + `Output` + `Reasoning` 五项相加；各工具原始字段口径不同（如 WorkBuddy/OpenAI 的 `input_tokens` 与 `output_tokens` 分别包含缓存输入与推理输出），解析层会先做拆解再入账。
>
> **估算 Token（非账单）**：Trae / 豆包本地常拿不到官方 usage，解析时按与 Rules Token 预算一致的字符公式（CJK 字符 ÷ 1.45 + 其余字符 ÷ 4，向上取整）累计用户消息/工具结果（输入侧）与助手文本/思考/工具参数（输出侧），独立存放在 `sessions.est_tokens_input` / `est_tokens_output`，仅当会话精确 Token 合计为 0 时生效。API 通过 `estimatedTokens: { input, output, total }` 单独返回，驾驶舱来源条、会话列表与回放抽屉以 `≈` 和「估算 / 非账单」标注，**不会混入精确 Token 账本或命中率**。旧库（schema v1）升级时会自动补列，并清掉 Trae/豆包水位触发一次估算回填。

## 安全与只读边界

- **SQLite 表名白名单**：读取外部数据库（OpenCode / Paseo / Trae）一律使用 `{ readOnly: true }` 并严格限定表名白名单（轨迹类 DB 仅读 `ItemTable` 的 `memento/icube-ai-agent-storage`），硬编码禁止触碰 `account`、`account_state`、`control_account`、`credential`、`session_share`、`mcp_server_credentials`、`mcp_server_oauth_keys` 等凭据表。
- **MCP 强脱敏**：在解析层彻底剥离 `env` / `environment` / `headers` 的全部 value（仅保留排序后的键名），移除 URL 中的账号密码与敏感 query 参数，并将 `args` 中匹配的密钥/Token 替换为 `***`。
- **路径隔离与防穿越**：所有文件读写均经白名单根目录与 slug 校验，禁止路径穿越；写操作仅限 Skills 治理与 `<AGENT_OPS_DATA_DIR>` 自身索引/备份/经验库数据。
- **默认回环监听**：本地运行与 Docker Compose 默认仅绑定 `127.0.0.1:47400`，避免未鉴权暴露到局域网。
- **变更前自动备份**：Skills 的同步、编辑、删除与回滚均先记录快照到 `<AGENT_OPS_DATA_DIR>/backups/`。

## 环境变量

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1`（容器内 `0.0.0.0`） | HTTP 服务监听地址 |
| `PORT` | `47400` | HTTP 服务监听端口 |
| `AGENT_OPS_HOME` | 自动解析真实宿主机 HOME（剥离 Paseo Antigravity profile 路径） | 覆盖数据源根目录，用于隔离测试或容器挂载 `/host-home` |
| `AGENT_OPS_DATA_DIR` | `<realHome>/.agent-ops`（容器内 `/data`） | AgentOps 自身索引库 `agent-ops.db` 与 Skill 备份目录 `backups/` 的存储位置 |
| `WEB_DIST_DIR` | `../web/dist`（容器内 `/app/web/dist`） | 生产模式下静态前端产物目录 |
| `AGENT_OPS_DOUBAO_PLUGIN_DIRS` | 空（默认扫描豆包工作区下的插件工程） | 追加豆包插件工程目录（或工程父目录），多个路径用系统路径分隔符（macOS/Linux 为 `:`）连接 |

## 快速启停

环境要求：Node.js `>= 22.0.0`、pnpm `10`。

### 本地开发

```bash
# 并发启动后端 (47400) 与前端 Vite (5175，/api 代理至 47400)
pnpm dev

# 分别启动
pnpm dev:server
pnpm dev:web
```

### 构建、测试与生产启动

```bash
# 类型检查与单元测试（使用临时目录 Fixture，零污染宿主机数据）
pnpm typecheck
pnpm test

# 构建后端与前端产物
pnpm build

# 启动生产服务（默认 http://127.0.0.1:47400）
pnpm start
```

### 隔离沙箱运行（演练 Skill 写操作）

```bash
AGENT_OPS_HOME=/tmp/agent-ops-qa-home \
AGENT_OPS_DATA_DIR=/tmp/agent-ops-qa-data \
PORT=47499 \
pnpm start
```

### Docker Compose

```bash
# 构建并启动（默认映射 127.0.0.1:47400:47400，数据持久化至命名卷 /data）
docker compose up -d --build

# 查看健康状态与日志
docker compose ps
docker compose logs -f agent-ops

# 停止并保留数据卷
docker compose down
```

如需在容器中读取宿主机历史会话与配置，参考 `docker-compose.yml` 中的注释示例，设置 `AGENT_OPS_HOME=/host-home` 并以 `:ro` 只读挂载 `~/.gemini`、`~/.paseo`、`~/.dsh`、`~/.local/share/opencode` 等目录。

## 目录结构

```text
agent-ops/
├── package.json              # 根编排脚本（dev/build/start/typecheck/test）
├── docker-compose.yml        # 本地容器编排与只读挂载示例
├── .gitignore
├── .dockerignore
├── README.md
├── deploy/
│   └── Dockerfile            # node:22-slim 多阶段构建（非 root node 用户）
├── docs/
│   └── screenshots/          # README 界面截图（隔离演示数据生成）
├── server/                   # Fastify 5 + node:sqlite 后端服务与隔离测试
└── web/                      # React 19 + Vite 6 + Tailwind 3 前端控制台
```
