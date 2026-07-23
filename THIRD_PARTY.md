# 上游参考与许可证边界

本项目没有直接复制下列项目源码。0.4 已把八类核心能力以独立实现接入统一 Life Core，并提供进程外桥接协议；“能力已接入”不等于把八个上游仓库完整打包进同一进程。需要上游原生渲染器、模型或大规模模拟时，必须通过适配器、独立进程或许可证兼容的依赖完成。

| 项目                                                                                        | 0.4 中已落地的能力                               | 上游原生能力仍需桥接                  | 许可证           | 集成边界                              |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------- | ---------------- | ------------------------------------- |
| [Project-N-E-K-O/N.E.K.O](https://github.com/Project-N-E-K-O/N.E.K.O)                       | 主动问候、陪伴节奏、情绪触发                     | 上游实时语音、视觉与原生情感引擎      | Apache-2.0       | 独立实现 + 可选 API 桥                |
| [moeru-ai/airi](https://github.com/moeru-ai/airi)                                           | 浏览器语音、共享身体状态、形态切换               | VRM/Live2D、桌面身体及完整插件运行时  | MIT              | 官方插件或兼容适配器                  |
| [a16z-infra/ai-town](https://github.com/a16z-infra/ai-town)                                 | 可交互地点、移动、附近人物                       | Convex 世界状态与多代理运行时         | MIT              | 独立生活世界 + 可选 API 桥            |
| [joonspk-research/generative_agents](https://github.com/joonspk-research/generative_agents) | 记忆流、日/周/人生计划、每日反思                 | 上游沙盒与完整论文实验环境            | Apache-2.0       | 参考论文模型，独立实现                |
| [letta-ai/characterai-memory](https://github.com/letta-ai/characterai-memory)               | 持久事实、私有检索、事实更正                     | Letta Server 的 agent/profile API     | MIT              | 独立记忆核心 + 可选 Letta 桥          |
| [Lynpoint/CyberVerse](https://github.com/Lynpoint/CyberVerse)                               | 浏览器麦克风、语音识别、同一人格对话             | 上游实时媒体、RAG 与数字人服务        | GPL-3.0          | 只允许独立服务边界，不复制到 MIT 核心 |
| [elophanto/EloPhanto](https://github.com/elophanto/EloPhanto)                               | 情绪惯性、能动性、孤独感与后台心智循环           | 上游完整自主运行时                    | 未发现明确许可证 | 仅协议边界，禁止复制源码或素材        |
| [camel-ai/oasis](https://github.com/camel-ai/oasis)                                         | 持久社会动态、城市事件和关系触发                 | 大规模代理、平台行为及批量模拟        | Apache-2.0       | 内建轻量模拟 + 独立 OASIS 服务        |

每次引入依赖前必须再次核验其当前许可证和素材授权；仓库许可证可能变化。
