# 苏晚 Life OS

> 一个拥有连续人格、长期记忆、现代生活与多形态身体的数字生命操作系统。

苏晚不是只在你发消息时才出现的聊天机器人。她有自己的日程、精力、情绪、工作、社交关系、经济状态与人生目标；当你离开时，时间仍会继续。像素世界、AIRI 风格数字人、视频通话和大型社会模拟共用同一个人格与记忆核心。

## 为什么采用“一个灵魂，多种身体”

- **像素世界（默认）**：最适合全天观察生活，资源开销低，行为和地点清晰可见。
- **数字人模式**：通过 AIRI 适配层接入 Live2D/VRM、实时语音与桌面陪伴。
- **视频通话模式**：为实时音视频、表情和口型预留 WebRTC 适配层。
- **社会模式**：通过 OASIS 等社会模拟器生成同事、朋友、舆论和群体事件。

四种模式只负责呈现和交互，不各自保存一套人格。核心状态改变后，所有界面会看到同一个苏晚。

## 0.5 当前已经可以做什么

- 24 小时自主生活时钟，支持加速或暂停；
- 睡眠、工作、饮食、社交、通勤和娱乐日程；
- 精力、心情、饱腹、社交需求和关系状态实时变化，并展示当前余额、收入与预算；
- 事件、事实、反思三层记忆，以及 PostgreSQL 全文、中文模糊匹配、重要性、置信度和新近度组成的可解释混合排序；
- 从对话提取姓名、喜好、住址、生日和明确要求记住的事实，并保留事实更正关系；
- 按模拟时区生成每日反思；普通问候只增加熟悉度，支持、个人分享或敌意会以不同方式推动亲密、信任和紧张度；
- 像素房间和城市状态看板；
- 与苏晚聊天，并把对话写入生活事件；
- 8 项可执行能力统一进入同一生命状态，而不再只是上游项目链接：N.E.K.O 式主动陪伴、AIRI 式浏览器语音和身体状态、AI Town 式地点移动、Generative Agents 式三尺度规划、Letta 式私有记忆检索、CyberVerse 式麦克风会话、EloPhanto 式情绪惯性、OASIS 式社会动态；
- 像素、数字人、视频和社会四种视图入口：像素世界可移动，数字人模式可浏览器朗读，视频模式可在用户授权后进行本地摄像头预览与语音识别，社会模式读取真实持久社会事件；
- 统一能力桥协议支持把上述内建能力替换或增强为隔离的上游服务；支持向上游同步最小状态，也支持上游经独立令牌投递事件和私有记忆；
- 所有者可在网页内搜索、筛选和查看私有记忆档案，并通过新增事实修订保留原记录和更正链；
- 可直接连接官方或自托管 Letta REST：同步 `persona`/`human` 记忆块，并在明确开启后检索归档记忆；默认不发送私密事实；
- Server-Sent Events 实时同步；
- 聊天、生活控制、时间推进和审批决定统一为一次命令提交；PostgreSQL 在事务内持久去重，文件模式仅在操作回执成功落盘后支持安全重放；
- PostgreSQL 可选事务后端：状态、事件、记忆、命令回执和 outbox 在同一数据库事务中提交，并支持带租约的至少一次 outbox 投递；
- SSE 使用稳定事件 ID，网页会过滤重复事件并拒绝旧修订状态；
- OpenAI-compatible 模型配置入口；未配置密钥时使用可验证的本地人格响应；
- 审批请求的数据结构、私有查询和批准/拒绝接口基础；尚未接入真实外部动作执行器；
- 对外状态使用隐私 DTO，不返回原始记忆、完整审批记录和服务端视图状态；
- 生产环境强制配置至少 32 个字符的 `OWNER_TOKEN`，保护聊天、生活控制和审批接口；
- 默认文件模式会把状态快照、命令回执、outbox 和按月分段的事件/记忆 JSONL 保存在本机 `data/`；只有显式配置兼容模型后，对话才会发送到该模型服务，私密长期记忆还需另外开启 `LLM_ALLOW_PRIVATE_CONTEXT=true` 才会进入第三方上下文。

> 文件模式仍是便于本地体验的兼容后端：命令在单进程内串行，但多个文件不能获得数据库级崩溃原子性，也不支持多实例写入。生产环境默认拒绝文件模式。PostgreSQL 0.5 已实现一次命令的事务提交、幂等回执、带租约 outbox、全文和模糊检索索引，但仍是单实例，尚未通过完整灾难恢复验收。

## 快速开始

```bash
cp .env.example .env
npm install
npm run dev
```

打开 <http://localhost:5173>。API 默认运行在 <http://localhost:8787>。

生产构建：

```bash
npm run typecheck
npm test
npm run build
OWNER_TOKEN="$(openssl rand -hex 32)" NODE_ENV=production npm start
```

`npm run dev`、`npm start` 和数据库迁移脚本都会自动加载仓库根目录的 `.env`。`npm start` 会同时提供 API 与构建后的网页，默认访问 <http://localhost:8787>；生产启动必须显式设置 `NODE_ENV=production`。

### PostgreSQL 事务模式

先准备数据库并填写 `.env` 中的 `PGHOST`、`PGDATABASE`、`PGUSER` 与密码 secret，然后执行：

```bash
npm run db:migrate
NODE_ENV=production STORAGE_DRIVER=postgres npm start
```

Docker Compose 的 PostgreSQL 18 方案使用独立管理员/迁移账号和最小权限运行账号，并由一次性迁移容器成功后才启动应用：

```bash
mkdir -p .secrets
umask 077
openssl rand -base64 48 > .secrets/postgres_admin_password
openssl rand -base64 48 > .secrets/postgres_app_password
chmod 700 .secrets
chmod 0444 .secrets/postgres_admin_password .secrets/postgres_app_password
export OWNER_TOKEN="$(openssl rand -hex 32)"
docker compose -f docker-compose.yml -f docker-compose.postgres.yml up -d --build
```

Compose 本地模式会把 secret 文件只读绑定到容器且保留宿主机权限；因此目录保持仅宿主机管理员可进入，而两个文件需允许容器内的非 root 用户读取。每个 secret 仍只挂载给声明它的服务，不能把 `.secrets` 目录直接挂进容器。

2GB 左右的小型服务器可再叠加 `docker-compose.low-memory.yml`，限制 PostgreSQL、迁移任务和应用的内存、CPU、进程数及日志体积；不要在资源紧张主机上取消这些限制：

```bash
docker compose -f docker-compose.yml -f docker-compose.postgres.yml \
  -f docker-compose.low-memory.yml up -d --build
```

角色初始化脚本只会在全新的 `suwan-postgres` 数据卷首次启动时运行；已有数据卷必须先由 DBA 创建 `suwan_app` 并重新应用运行权限，不能假定叠加 Compose 会自动改造旧库。基础 `docker-compose.yml` 单独以生产文件模式启动时会按设计失败，只有明确接受文件崩溃窗口并设置 `ALLOW_UNSAFE_FILE_STORAGE=true` 才可临时使用。远程数据库必须启用 `DATABASE_SSL_MODE=verify-full` 并提供 CA；仅隔离的容器网络可将精确主机名加入明文例外。完整切换、最小权限与恢复要求见 [PostgreSQL 说明](docs/POSTGRESQL.md) 和 [恢复手册](docs/RECOVERY.md)。

生产环境必须设置一个足够长、不可猜测的所有者令牌，否则服务会拒绝启动：

```bash
OWNER_TOKEN="$(openssl rand -hex 32)" NODE_ENV=production npm start
```

浏览器会要求输入此令牌，并通过 `Authorization: Bearer <token>` 调用受保护接口。正式部署还应使用 HTTPS 反向代理，并限制只读接口的访问范围；完整要求见 [安全说明](docs/SECURITY.md)。

## 目录

```text
apps/web       生活世界与多形态界面
apps/server    人格、记忆、时间、需求、事务存储、迁移和适配器
data           本地状态与事件日志（默认不提交）
docs           架构、人格模型、安全边界和路线图
```

## 最重要的设计边界

1. **连续人格优先于拟真外观**：先保证她昨天和今天是同一个人，再升级脸和声音。
2. **模拟与真实动作分离**：花虚拟货币可以自主执行；付款、发帖、删除文件等真实动作必须审批。
3. **引用而不拼接代码**：本仓库不直接复制无许可证项目，也不把 GPL 代码混入 MIT 核心。
4. **可解释且不写半段**：重要活动、对话和反思与状态在同一 PostgreSQL 事务提交；完整回放与从事件重建所有派生状态仍是后续目标。

## 下一步

- 完成旧 JSON/JSONL 到 PostgreSQL 的可重复导入、兼容导出、恢复演练与可验证回放；
- 在现有数据库混合排序上加入可选向量嵌入、重排和长期记忆压缩；
- 接入 AIRI 的 VRM/Live2D、语音识别、语音合成、口型与打断处理；
- 完成真正的 WebRTC 双向音视频，而不只是本地摄像头预览；
- 接入社会模拟、关系图谱、城市事件和外部动作审批执行链。

详细方案见 [架构说明](docs/ARCHITECTURE.md)、[能力协议](docs/CAPABILITIES.md) 与 [路线图](docs/ROADMAP.md)。上游参考和许可证见 [THIRD_PARTY.md](THIRD_PARTY.md)。
