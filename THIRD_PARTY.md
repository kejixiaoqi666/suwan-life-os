# 上游参考与许可证边界

本项目首版为独立实现，没有复制下列项目源码。后续集成必须通过适配器、独立进程或许可证兼容的依赖完成。

| 项目 | 用途 | 许可证 | 集成策略 |
|---|---|---|---|
| [moeru-ai/airi](https://github.com/moeru-ai/airi) | VRM/Live2D、实时语音、桌面数字人、插件系统 | MIT | 优先实现官方插件或兼容适配器 |
| [a16z-infra/ai-town](https://github.com/a16z-infra/ai-town) | 像素世界、地点与代理互动 | MIT | 参考交互模型，首版为独立实现 |
| [joonspk-research/generative_agents](https://github.com/joonspk-research/generative_agents) | 记忆流、反思、计划 | Apache-2.0 | 参考论文模型，独立实现数据结构 |
| [letta-ai/characterai-memory](https://github.com/letta-ai/characterai-memory) | 长期人物记忆 | MIT | 可选 Letta 记忆适配器 |
| [camel-ai/oasis](https://github.com/camel-ai/oasis) | 大规模社会关系和平台模拟 | Apache-2.0 | 独立服务，通过 API 交换事件 |
| [Lynpoint/CyberVerse](https://github.com/Lynpoint/CyberVerse) | 实时数字人/视频交互参考 | GPL-3.0 | 只允许独立服务边界，不复制到 MIT 核心 |
| [elophanto/EloPhanto](https://github.com/elophanto/EloPhanto) | 数字生命概念参考 | 未发现明确许可证 | 仅参考公开概念，禁止复制源码或素材 |

每次引入依赖前必须再次核验其当前许可证和素材授权；仓库许可证可能变化。
