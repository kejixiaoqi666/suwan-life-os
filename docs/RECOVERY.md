# 迁移、备份与恢复手册

本文把当前可执行步骤和待完成步骤分开。0.3 已有文件存储、PostgreSQL 业务驱动、schema、迁移执行器和事务 outbox，但 **JSON/JSONL 导入器及兼容回滚导出器尚未实现**。新的空环境可以直接选择 PostgreSQL；已有文件人格在导入/导出完成前不能安全切换。

## 恢复目标与事实来源

当前文件驱动的数据包括：

- `life-state.json`：当前快照；
- `events-*.jsonl`：事件；
- `memories-*.jsonl`：记忆及事实修订；
- `operations.jsonl`：幂等操作回执；
- `outbox.jsonl`：outbox 状态历史。

文件驱动只在单进程内串行写入，以上文件之间没有文件系统事务。因此一致备份必须先停止应用写入，不能在服务运行时简单复制目录并假定它是同一个恢复点。

PostgreSQL schema 包含状态、操作、事件、记忆和 outbox 表；`STORAGE_DRIVER=postgres` 时它们是唯一写入源。

## 一、迁移前文件备份与 SHA-256

### 1. 停止写入

先停止应用或容器，并确认没有遗留 Node 进程仍在写 `DATA_DIR`。不要只暂停模拟时钟；聊天、控制和审批仍可能写文件。

### 2. 创建只读备份

以下示例适用于 Linux，路径应替换为真实 `DATA_DIR`：

```bash
umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup_root="/srv/backups/suwan/${stamp}"

mkdir -p "${backup_root}/files"
rsync -a --numeric-ids /srv/suwan/data/ "${backup_root}/files/"

(
  cd "${backup_root}/files"
  find . -type f -print0 | sort -z | xargs -0 sha256sum
) > "${backup_root}/SHA256SUMS"

tar -C "${backup_root}" -czf "${backup_root}/suwan-files.tar.gz" files SHA256SUMS
sha256sum "${backup_root}/suwan-files.tar.gz" > "${backup_root}/suwan-files.tar.gz.sha256"
```

macOS 可将 `sha256sum` 替换为 `shasum -a 256`。Docker 部署需要从 `suwan-data` 命名卷导出同一份 `/app/data` 内容，并在导出期间保持容器停止。

### 3. 验证备份

```bash
cd "${backup_root}/files"
sha256sum -c ../SHA256SUMS
gzip -t ../suwan-files.tar.gz
```

至少把归档复制到另一台主机或对象存储。异地副本应加密，并把解密密钥与备份分开保存。原始数据目录和迁移前归档在观察期内都保持只读，不原地转换。

## 二、当前可执行的 PostgreSQL schema 初始化

当前迁移入口只创建 schema，不搬运业务数据：

```bash
npm run db:migrate
```

迁移前应先为目标数据库配置连接和 TLS；详见 [POSTGRESQL.md](POSTGRESQL.md)。迁移成功后检查：

```sql
SELECT version, name, checksum, applied_at
FROM life_schema_migrations
ORDER BY version;

SELECT to_regclass('life_state'),
       to_regclass('life_operations'),
       to_regclass('life_events'),
       to_regclass('life_memories'),
       to_regclass('life_outbox');
```

新安装可以在此后设置 `STORAGE_DRIVER=postgres` 启动。已有 `DATA_DIR` 的迁移当前阶段到此为止：不要切换驱动、不要删除文件数据，也不要把空数据库当作已完成历史迁移。

## 三、正式切换门槛

以下能力全部完成并通过测试前，禁止正式切换：

- [x] PostgreSQL `LifeStorage` 实现；
- [ ] 可重复、可校验的 JSON/JSONL 导入器；
- [ ] PostgreSQL 到当前文件格式的兼容导出器；
- [x] 同一幂等键和请求摘要不会重复改变状态、写事件或发送动作；
- [x] 状态、事件、记忆、操作回执和 outbox 在同一数据库事务提交；
- [ ] 事实替代链和唯一活动事实经过历史数据验证；
- [ ] PostgreSQL 备份恢复演练成功；
- [ ] 文件与 PostgreSQL 的数据对账报告通过；
- [ ] 单实例运行边界仍被保留。

pgvector 不是切换前置条件，当前也尚未实现。先保持词法检索结果一致，再单独迁移向量能力。

## 四、正式切换步骤（导入器完成后）

本节是已定义的切换边界，当前因导入器和兼容导出器缺失而不可执行。

1. 用生产文件备份的副本完成一次全流程演练；
2. 保存导入器版本、应用提交、迁移版本和源文件 SHA-256；
3. 停止旧应用，确认没有文件写入；
4. 再生成一次最终文件备份和 manifest；
5. 在空数据库执行 schema 迁移；
6. 运行导入器，禁止直接用临时 SQL 拼接修改生产表；
7. 对账状态 revision、关系、记忆、活动事实、事件、操作回执和未投递 outbox；
8. 新应用先只开放 GET/SSE，由反向代理临时阻断聊天、控制和审批等写接口；当前应用没有内建 `READ_ONLY` 模式；
9. 验证 API、页面、词法召回、每日反思边界和幂等重放；
10. 开放写入，并记录 PostgreSQL 成为唯一事实来源的精确 UTC 时间；
11. 旧 `DATA_DIR` 改为只读，保留整个回滚观察期；
12. 观察期内不启用旧文件格式无法表达的新功能。

不能让文件驱动和 PostgreSQL 驱动同时接受独立写入。没有明确冲突协议的“双写”会产生两个事实来源。

## 五、兼容回滚

### 只创建了 schema

应用仍使用文件驱动时，回滚只需停止使用目标数据库；原文件数据没有发生切换。不要为了回滚执行危险的生产库清空命令，保留数据库作为诊断证据即可。

### 已进入外部阻断写入的验收，但尚无 PostgreSQL 新写入

停止新应用，恢复旧应用指向原只读 `DATA_DIR`，核对 SHA-256 后重新开放服务。

### PostgreSQL 已产生新写入

只有兼容导出器已经实现并通过恢复测试时，才能无损退回文件驱动：

1. 停止所有写入和 outbox worker；
2. 立即执行 PostgreSQL 逻辑备份；
3. 导出到一个全新的目录，不覆盖旧 `DATA_DIR`；
4. 生成导出目录 SHA-256；
5. 用文件驱动离线加载并验证状态、关系、记忆、事实链、事件和幂等回执；
6. 原子切换 `DATA_DIR` 后再启动旧版本；
7. 保留 PostgreSQL 数据库和备份用于差异审计。

**兼容导出器当前尚未实现。** 因此在 PostgreSQL 产生新写入后，现阶段不能承诺无损回退文件后端；正确恢复方向是恢复 PostgreSQL 备份。

## 六、PostgreSQL 逻辑备份

应用自定义的 `PGPASSWORD_FILE` **不会**被 `pg_dump`、`pg_restore` 或 libpq 自动读取。备份工具应使用权限为 `0600` 的 `PGPASSFILE`/`.pgpass`，或 DBA 管理的 `PGSERVICE`；不要把密码写进命令行。

标准 PG 环境变量示例：

```bash
umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup_root="/srv/backups/suwan-postgres/${stamp}"

mkdir -p "${backup_root}"
export PGHOST="db.example"
export PGPORT="5432"
export PGDATABASE="suwan"
export PGUSER="suwan_backup"
export PGPASSFILE="/run/secrets/suwan_pgpass"
pg_dump --format=custom --no-owner --no-acl \
  --file="${backup_root}/suwan.dump" \
  --dbname="${PGDATABASE}"

# 由具备读取全局角色定义权限的 DBA/托管平台备份任务执行
pg_dumpall --globals-only > "${backup_root}/globals.sql"
sha256sum "${backup_root}/suwan.dump" "${backup_root}/globals.sql" \
  > "${backup_root}/SHA256SUMS"
pg_restore --list "${backup_root}/suwan.dump" > "${backup_root}/restore.list"
```

使用 `PGSERVICE` 时不要再传一个可能为空的 `PGDATABASE`：

```bash
export PGSERVICE="suwan_backup"
export PGSERVICEFILE="/run/secrets/pg_service.conf"
export PGPASSFILE="/run/secrets/suwan_pgpass"
pg_dump --format=custom --no-owner --no-acl \
  --file="${backup_root}/suwan.dump" \
  --dbname="service=${PGSERVICE}"
```

`PGPASSFILE` 每行使用 `host:port:database:user:password`，文件权限必须是 `0600`。备份中使用 `--no-acl`，所以恢复后不会自动得到应用运行权限；需要由迁移/对象所有者重新执行当前版本的授权步骤。

最小权限应用账号通常不能执行完整的 `pg_dumpall --globals-only`；该步骤应由 DBA 或托管数据库平台完成。若平台负责角色和实例配置，应另外导出其权限配置，不能因数据库 dump 成功就忽略角色、TLS 与参数恢复。

备份任务必须检查命令退出码、文件非空、SHA-256 和告警投递。只生成 dump 而从未恢复验证，不算完成备份。

逻辑备份建议至少保留日、周、月三个周期，并根据数据敏感度加密保存到独立故障域。

## 七、PITR

应用当前不会自动配置 PostgreSQL 物理备份或 WAL 归档。生产数据库平台需要额外提供：

- 定期 base backup；
- 连续 WAL 归档；
- 归档完整性和延迟告警；
- 明确的保留周期；
- 恢复到独立实例的操作手册；
- 数据库备份与应用文件/版本的对应关系。

PITR 目标时间应选择在错误写入之前，并先恢复到隔离实例。禁止在唯一生产实例上直接试恢复。恢复后还要处理 outbox：已向外部发布但在目标时间点仍显示未确认的消息可能被再次投递，消费者必须按事件 ID 和操作幂等键去重。

## 八、月度恢复演练

每月至少执行一次：

1. 随机选择一份逻辑备份，校验 SHA-256；
2. 创建隔离的恢复数据库和临时凭据；
3. 将 `PGDATABASE` 设为已经创建的隔离目标库，使用 `pg_restore --exit-on-error --no-owner --dbname="${PGDATABASE}"` 恢复；
4. 使用迁移管理员运行 `POSTGRES_RUNTIME_ROLE=suwan_app npm run db:migrate`，确认 migration 名称/checksum 没有漂移并重新应用运行权限；
5. 完成下方数据验收；
6. 启动匹配版本应用，但由隔离网络或反向代理只开放 GET/SSE，阻断所有写接口后进行 API 验收；
7. 记录实际恢复时长、数据恢复点、错误和人工步骤；
8. 演练完成后撤销临时凭据并安全销毁恢复实例。

在历史导入器完成前，月度演练可以验证新 PostgreSQL 安装的业务数据、schema 和迁移记录，但不能声称完成旧文件生产人格的迁移恢复。

## 九、恢复验收清单

### 文件备份

- [ ] 应用在复制期间停止写入；
- [ ] `SHA256SUMS` 全部通过；
- [ ] `life-state.json` 是有效 JSON；
- [ ] JSONL 最后一行没有截断；
- [ ] 原始目录、归档和异地副本都存在；
- [ ] 恢复副本能够被文件驱动离线初始化；
- [ ] 未误把 `.env`、密钥或数据库证书放进普通备份包。

### PostgreSQL schema

- [ ] `life_schema_migrations` 版本、名称、checksum 与代码一致；
- [ ] 五张核心表、索引、外键、唯一约束和更新时间触发器存在；
- [ ] 应用角色无 DDL、角色管理和数据库所有者权限；
- [ ] 远程连接启用 `verify-full`，证书验证没有被关闭；
- [ ] dump 能恢复到一个全新数据库。

### 业务数据（导入器完成后）

- [ ] `life_state.revision`、模拟时间、暂停状态和需求值一致；
- [ ] 关系数量与关键指标一致；
- [ ] 记忆 ID、状态、事实替代链和活动事实唯一；
- [ ] 事件数量与源文件去重结果一致；
- [ ] 操作回执数量一致，同一幂等键重放不产生新 revision；
- [ ] pending outbox 数量一致，已确认消息不会被正常流程主动重发；
- [ ] 固定问题集的词法记忆召回结果符合基线；
- [ ] 每日反思不会因恢复重复生成；
- [ ] 公共 DTO 不泄露原始记忆和审批详情；
- [ ] 一次测试写入能够原子产生状态、事件、回执和 outbox。

## 十、故障时优先顺序

1. 先停止写入，避免扩大损坏；
2. 保存日志、数据库状态、损坏文件和时间线，不先清理证据；
3. 对当前数据和备份分别计算 SHA-256；
4. 在隔离环境恢复并验证；
5. 明确恢复点会丢失哪些写入；
6. 验收通过后才切换流量；
7. 保留故障前后两份数据，完成差异审计后再决定清理。
