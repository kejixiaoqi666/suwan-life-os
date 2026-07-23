# 统一能力协议

0.4 的目标是让八个上游方向真正影响同一个苏晚，而不是在页面放八个仓库链接。轻量、可验证的能力由 Life Core 内建；需要专用模型、GPU、原生数字人或大规模代理时，通过隔离服务桥接。

## 能力目录

| ID | 内建执行路径 | 可选上游桥 |
| --- | --- | --- |
| `neko` | 主动陪伴、情绪触发、私有事件记忆 | N.E.K.O 实时语音/视觉 |
| `airi` | 浏览器语音合成、共享身体状态 | AIRI 插件、VRM/Live2D |
| `ai-town` | 地点移动、附近人物、持久世界位置 | AI Town 多代理世界 |
| `generative-agents` | 日/周/人生计划与每日反思 | 无，核心内建 |
| `letta` | 持久事实、私有检索、事实修订 | Letta Server |
| `cyberverse` | 用户授权的麦克风、语音识别、同一对话链 | CyberVerse 实时媒体服务 |
| `elophanto` | 情绪惯性、孤独感、能动性和后台循环 | EloPhanto 独立运行时 |
| `oasis` | 低资源社会动态与关系事件 | OASIS 批量社会模拟 |

## 公共接口

`GET /api/capabilities` 返回八项能力的状态、运行模式、最近运行时间、世界地点、计划、社会动态和身体状态。响应不会返回桥接 URL、桥接令牌或原始长期记忆。

`POST /api/world/move` 使用所有者令牌和幂等键移动到允许列表中的地点：

```http
Authorization: Bearer <OWNER_TOKEN>
Idempotency-Key: world:<unique-id>
Content-Type: application/json

{"placeId":"city-library"}
```

`GET /api/private/memories?q=<query>&limit=20` 使用所有者令牌检索私有长期记忆。

## 进程外桥

为需要的能力配置固定环境变量：

```dotenv
CAPABILITY_BRIDGE_TOKEN=<至少32字符随机值>
NEKO_BRIDGE_URL=https://neko.internal.example
AIRI_BRIDGE_URL=https://airi.internal.example
AI_TOWN_BRIDGE_URL=https://town.internal.example
LETTA_BRIDGE_URL=https://letta.internal.example
CYBERVERSE_BRIDGE_URL=https://media.internal.example
ELOPHANTO_BRIDGE_URL=https://mind.internal.example
OASIS_BRIDGE_URL=https://oasis.internal.example
```

### Life Core 到上游

所有者调用 `POST /api/private/integrations/:id/sync` 后，Life Core 向对应服务的 `POST /api/suwan/sync` 发送：

```json
{
  "version": 1,
  "capability": "airi",
  "state": {
    "identity": {},
    "simulatedAt": "ISO-8601",
    "activity": "working",
    "location": "白潮设计工作室",
    "needs": {},
    "affect": {},
    "world": {}
  }
}
```

请求带 `Authorization: Bearer <CAPABILITY_BRIDGE_TOKEN>`。不会发送原始记忆、审批记录、所有者令牌或数据库信息。

### 上游到 Life Core

上游服务调用 `POST /api/private/integrations/:id/events`：

```http
Authorization: Bearer <CAPABILITY_BRIDGE_TOKEN>
Idempotency-Key: capability:<unique-id>
Content-Type: application/json

{"summary":"苏晚完成了一次城市散步。","remember":true}
```

能力 ID 必须来自固定目录，`summary` 最长 500 字符。`remember=true` 会生成一条私有事件记忆；同一幂等键和同一请求只提交一次，同键不同内容返回冲突。

## 许可证与部署

- MIT/Apache 项目可在再次核验版本许可证后采用兼容依赖；
- CyberVerse 的 GPL 运行时保持独立进程和网络协议边界；
- EloPhanto 当前未发现明确许可证，因此只允许协议交互，禁止复制代码或素材；
- 浏览器语音、摄像头和麦克风必须由用户点击并授权，能力桥不能越过浏览器权限；
- 任一外部桥不可用时，Life Core 继续使用内建能力，状态标记为 `degraded` 或 `offline`，不会拖垮生活时钟。
