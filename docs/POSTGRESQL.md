# PostgreSQL 边界与部署说明

本文只描述 0.3 当前仓库中已经存在的 PostgreSQL 基础，不把尚未实现的能力写成可用功能。

## 当前真实状态

当前有两个可切换的运行驱动：

- `STORAGE_DRIVER=file`（开发默认）创建本地 `LifeStore`；生产环境除非显式设置 `ALLOW_UNSAFE_FILE_STORAGE=true`，否则拒绝启动；
- `STORAGE_DRIVER=postgres` 创建 `PostgresLifeStore`；
- `LifeStore` 把快照、事件、记忆、操作回执和 outbox 写入 `DATA_DIR`；
- `LifeStorage` 已抽象出事务、检索、事件和 outbox 接口；
- PostgreSQL 驱动在同一个连接和事务内写状态、事件、记忆、请求摘要、操作回执和 outbox；
- 仓库已有 PostgreSQL 连接配置、迁移执行器、启动迁移清单校验、`0001_life_core.sql` 和带租约的 outbox worker；
- **尚无 JSON/JSONL 导入器、PostgreSQL 兼容导出器和 pgvector 检索**。

新的空环境可以在迁移 schema 后直接使用 PostgreSQL。已有文件数据的环境不能只改 `STORAGE_DRIVER`：当前没有历史导入器，这样会创建一位默认苏晚，而不是搬走旧人格与记忆。

Docker 运行镜像已包含迁移 SQL 和编译后的迁移入口。PostgreSQL 18 Compose 叠加配置会用 `suwan_admin` 初始化数据库，由一次性 `suwan-migrate` 服务执行迁移和精确授权，之后才以 `suwan_app` 启动应用；运行账号不拥有 DDL 权限。这个初始化脚本只在全新数据库卷首次启动时执行。

## 已有数据库结构

`apps/server/migrations/0001_life_core.sql` 当前创建：

- `life_state`：单个生命实例的 JSONB 状态快照和 revision；
- `life_operations`：幂等操作回执；
- `life_events`：属于某次操作的事件；
- `life_memories`：事件、事实、反思记忆及事实替代关系；
- `life_outbox`：待投递的 `state.changed` 和 `event.created`；
- `life_schema_migrations`：由迁移执行器创建并记录版本、名称和 SHA-256；
- 约束、索引和统一维护 `updated_at` 的触发器。

数据库用唯一部分索引保证同一 `life_id + fact_key` 最多只有一条 `active` 事实。旧事实通过 `supersedes_id` 与新事实连接，内容不会被新值直接覆盖。

这份 schema 已被 `PostgresLifeStore` 使用，但还没有经过真实历史数据导入和真实 PostgreSQL 故障注入验收。单元测试使用模拟连接，不能替代真实数据库的并发、断连和恢复验证。

## 迁移执行器

当前迁移执行器具备以下行为：

1. 在一个数据库会话和一个事务中运行全部待应用迁移；
2. 使用事务级 advisory lock，避免两个迁移进程同时修改 schema；
3. 对迁移 SQL 计算 SHA-256；
4. 已应用迁移的名称或校验和与代码不一致时直接失败；
5. 数据库出现代码不认识的迁移版本时直接失败；
6. SQL 或记录迁移版本失败时回滚整个事务。

完整源码工作区执行：

```bash
npm run db:migrate
```

根脚本会自动加载仓库根目录 `.env`。迁移完成后，应用启动还会只读核对已应用迁移的版本、名称和 SHA-256；缺失版本、未知版本或漂移都会拒绝启动。

开发环境也可以直接运行入口：

```bash
npm run db:migrate -w @suwan/server
```

命令当前只建表和索引，**不会导入 `data/`，不会切换应用驱动，也不会验证业务数据一致性**。执行前仍需单独备份；步骤见 [RECOVERY.md](RECOVERY.md)。

已经发布的迁移文件不得原地修改。后续变更必须新增严格递增的 `0002_*.sql`，并加入迁移清单；否则校验和保护会拒绝继续。

## 连接配置

迁移入口支持两种连接方式。

首选密钥文件：

```bash
DATABASE_URL_FILE=/run/secrets/suwan_database_url
DATABASE_SSL_MODE=verify-full
PGSSLROOTCERT_FILE=/run/secrets/postgres_ca.pem
```

或者标准 PostgreSQL 环境变量：

```bash
PGHOST=/var/run/postgresql
PGPORT=5432
PGDATABASE=suwan
PGUSER=suwan_migrator
PGPASSWORD_FILE=/run/secrets/suwan_migrator_password
DATABASE_SSL_MODE=disable
```

读取优先级为：

1. `DATABASE_URL_FILE`；
2. `DATABASE_URL`；
3. `PGHOST`、`PGPORT`、`PGDATABASE`、`PGUSER`，密码优先读取 `PGPASSWORD_FILE`，其次读取 `PGPASSWORD`。

`DATABASE_URL`/`DATABASE_URL_FILE` 的查询串只允许至多一个、精确小写的 `host` 参数（用于 Unix socket）。TLS、`options`、`statement_timeout`、`application_name`、连接超时及其他查询参数都会被拒绝，避免连接串覆盖代码中的证书校验和有界会话策略。TLS 必须统一通过 `DATABASE_SSL_MODE` 和 `PGSSL*_FILE` 配置。

可调整的连接参数为 `PGPOOL_MAX`、`PG_CONNECT_TIMEOUT_MS`、`PG_IDLE_TIMEOUT_MS` 和 `PG_STATEMENT_TIMEOUT_MS`。当前默认连接池上限是 8，不能用增加连接数代替查询和事务优化。

## TLS 与秘密管理

代码只接受两种 TLS 模式：

- `disable`：自动只允许 Unix socket、`localhost` 和合法的 `127.0.0.0/8` 回环地址；受隔离容器网络必须把精确主机名加入 `INSECURE_POSTGRES_ALLOWED_HOSTS`；
- `verify-full`：远程数据库的强制方式，必须提供 `PGSSLROOTCERT_FILE`，并验证服务端证书。可选用 `PGSSLCERT_FILE` 和 `PGSSLKEY_FILE` 配置客户端证书。

没有 `require` 或“跳过证书校验”模式，防止连接静默降级。

生产环境应遵守：

- 优先使用 `*_FILE`，不要把数据库 URL 和密码提交到 `.env`、Git、镜像层或命令历史；
- URL、密码、客户端私钥和 CA 文件只授予服务账户读取权限；
- 数据库 URL 不写入日志、错误响应或健康检查；
- 应用账号与迁移账号分离；
- 轮换密钥时先验证新连接，再撤销旧凭据。

## 最小权限

迁移 SQL 需要创建表、索引、函数和触发器，因此迁移角色需要目标 schema 的 DDL 权限。运行时应用角色不需要这些权限。

Compose 已自动创建独立 `suwan_admin` 与 `suwan_app`。外部数据库也应采用同样的角色拆分；角色密码应通过安全管理渠道设置，不要直接写入脚本。迁移角色负责对象所有权和 DDL，运行角色只需连接数据库和使用目标 schema。

当前迁移入口在设置 `POSTGRES_RUNTIME_ROLE=suwan_app` 时，会在迁移后对当前 schema 应用以下精确权限：

```sql
GRANT USAGE ON SCHEMA public TO suwan_app;
GRANT SELECT, INSERT, UPDATE ON public.life_state TO suwan_app;
GRANT SELECT, INSERT, DELETE ON public.life_operations TO suwan_app;
GRANT SELECT, INSERT ON public.life_events TO suwan_app;
GRANT SELECT, INSERT, UPDATE ON public.life_memories TO suwan_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.life_outbox TO suwan_app;
GRANT SELECT ON public.life_schema_migrations TO suwan_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO suwan_app;
```

`life_operations.DELETE` 只用于清理没有事件、记忆和待投递 outbox 的 Tick 空回执；`life_outbox.DELETE` 用于确认后删除已投递行；迁移表只读用于应用启动时校验 manifest。序列权限用于 outbox identity。每次新增迁移都应显式审查并授予新对象权限，而不是用永久的全 schema 默认写权限。运行时角色不授予 `CREATE`、`DROP`、`TRUNCATE`、角色管理或数据库所有者权限。

## 事务与幂等边界

文件驱动与 PostgreSQL 驱动都保存操作回执和 SHA-256 请求摘要：同一个幂等键和相同摘要在回执存在时返回首次结果；同键但不同摘要会返回冲突。PostgreSQL 使用 `life_operations.operation_id` 唯一约束，并让事件、记忆和 outbox 关联同一次操作，因此整个保证位于同一事务。文件驱动在状态/日志已经写入但回执尚未落盘的崩溃窗口中仍可能重复，不能宣称数据库级幂等。

当前 PostgreSQL 驱动在同一事务中完成：

1. 锁定并读取 `life_state`；
2. 检查操作回执；
3. 写入新状态和 revision；
4. 写入事件、记忆修订及 operation 回执；
5. 写入 outbox；
6. 提交事务。

模型、SSE 和其他网络调用都在事务外执行，避免持锁等待外部服务。聊天会先查询持久回执，并在单实例进程内合并正在执行的同键同请求，避免常规重试重复调用模型；多实例仍需要分布式工作租约。

## Outbox 是至少一次投递

现有文件 outbox 和数据库表都采用租约、重试次数、下次可用时间以及投递确认模型。发布成功但确认失败、进程在确认前退出或租约过期时，同一消息可能再次投递，因此语义是 **at-least-once（至少一次）**，不是 exactly-once。

消费者必须按稳定标识去重：

- 事件消息使用 `event.id`；
- 状态消息使用 revision；
- 外部动作使用操作幂等键，不能只依赖 outbox 行号。

当前发布目标只是本进程 SSE。PostgreSQL 已实现 `FOR UPDATE SKIP LOCKED` 的 claim、租约、ack 和 retry；ack 会删除已完成行，避免投递历史无限增长。没有领域事件、记忆或待投递消息的 Tick 空回执也会被清理。SSE 客户端每次连接/重连都会补拉最近 200 条事件并合并去重，但仍没有跨实例消息总线；LISTEN/NOTIFY 也不能替代持久 outbox。

## 记忆检索容量边界

PostgreSQL 0.5 使用 `tsvector`/GIN 全文索引和 `pg_trgm` 中文模糊匹配生成数据库候选分数，再在 Node 中结合重要性、置信度、新近度与记忆层级进行重排。候选内容最多取 4,096 字符，最终只为前 32 条读取完整内容。单条记忆数据库约束上限为 64 KiB。

这避免了随总记录数线性占用 Node 内存，也改善了中文同形、错别字和标签召回。当前仍没有向量语义嵌入；向量模型、嵌入回填、语义重排和索引重建属于下一阶段。

## 单实例限制

0.3 当前仍只支持一个应用实例：

- 文件驱动只有进程内写队列，没有跨进程文件锁；
- 真实 Tick 检查点已经持久化，行锁会避免丢失更新，但每个进程仍会启动调度器，尚无领导者租约；
- SSE 客户端保存在本机内存，其他实例无法广播给这些连接；
- outbox dispatcher 也是进程内工作器；
- 迁移 advisory lock 只保护 schema 迁移，不提供运行时主节点选举。

即使数据库表已经创建，也不能先水平扩容。至少要完成调度器领导者租约、跨实例通知和多实例 outbox 验证后，才能改变这一边界。

## 尚待完成

- 当前 JSON/JSONL 到 PostgreSQL 的可重复导入器；
- PostgreSQL 到兼容文件格式的回滚导出器；
- PostgreSQL 集成测试和真实数据库故障注入；
- 可选向量生成、语义召回和索引重建；
- 外部数据库的角色/TLS 配置和真实 PostgreSQL 部署、备份恢复验收；
- 多实例调度、通知和 outbox 消费。

## Compose 快速启动与旧卷边界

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

Compose 本地模式保留 secret 源文件的宿主机权限。`.secrets` 目录必须保持仅管理员可进入，但文件本身需要对容器中的非 root PostgreSQL/Node 用户可读；secret 只挂载给声明它的服务，不要把整个目录挂载到容器。

`suwan-migrate` 成功是应用启动条件。容器网络内的精确主机 `postgres` 是当前唯一明文例外，宿主机不公开数据库端口。不要用基础 Compose 单独启动生产文件模式，除非已显式接受风险并设置 `ALLOW_UNSAFE_FILE_STORAGE=true`。

`docker/postgres/init` 只在空的 `suwan-postgres` 卷首次初始化时执行。已有卷不会自动创建 `suwan_app`；应先备份，再由 DBA 建立等价运行角色，然后用管理员连接运行带 `POSTGRES_RUNTIME_ROLE=suwan_app` 的迁移入口以校验 schema 并补授权。不要为了触发初始化脚本直接删除仍有价值的数据库卷。
