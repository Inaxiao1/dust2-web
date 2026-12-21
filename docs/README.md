# 随时随地CS · 文档索引

[项目首页](../README.md) · [本地使用说明](../本地使用说明.md) · [联机说明](../ONLINE.md) · [更新记录](../CHANGELOG.md)

## 日常维护

| 任务 | 文档 |
| --- | --- |
| 第一次接手项目，定位源码 | [工程手册](handbook/README.md) |
| 理解大厅、移动端、房间和资源加载 | [系统设计](handbook/DESIGN.md) |
| 调试、测试、构建 Toy 和 CDN 资源 | [开发与构建](handbook/DEVELOPMENT.md) |
| 排查跨设备同步或邮件领取问题 | [玩家存档与邮箱](handbook/STORAGE-AND-MAIL.md) |
| 新增视频活动、校验三连、下架回滚 | [视频三连活动运维](handbook/VIDEO-ACTIVITIES.md) |
| 调整集群配置、切换版本或回滚 | [运维说明](handbook/OPERATIONS.md) |
| 处理外挂举报、复核自动检测或管理封禁 | [反作弊审核后台](handbook/MODERATION.md) |
| 了解历史技术决策与故障原因 | [演进与复盘](handbook/HISTORY.md) |
| 查阅素材授权和来源 | [MIT 许可证](../LICENSE.md) · [第三方声明](../THIRD-PARTY-NOTICES.md) · [素材说明](ASSETS.md) |

## 专题参考

下列专题按功能归类，部分记录的是早期实现。涉及具体版本时，先看文章的日期、目标模块和验证环境。

| 主题 | 参考文档 |
| --- | --- |
| 输入与反馈 | [弹道与输入](BALLISTICS-AND-INPUT.md) · [射击确认修复](FIRING-FIX.md) · [战斗反馈](COMBAT-FEEDBACK.md) · [瞄准镜与性能](SCOPES-AND-PERFORMANCE.md) |
| 对局与装备 | [房间与回合](ROOM-RELOAD-C4.md) · [战术与经济](ROUND-TACTICS-ECONOMY.md) · [大厅功能](LOBBY-TACTICS-EXTRAS.md) · [装备系统](EQUIPMENT.md) |
| 人机 | [战术更新](BOT-UPDATE.md) · [战术重构](BOT-TACTICS-REWORK.md) · [团队沟通](BOT-TEAMPLAY-CHAT.md) · [视角与地图](BOT-ANGLES-MAP.md) |
| 移动端 | [人机控制](BOT-CONTROL-MOBILE.md) · [人机平衡](MOBILE-BOT-BALANCE.md) · [画面清晰度](MOBILE-CLARITY.md) |
| 地图与美术 | [移动与天空](MOVEMENT-AND-SKY.md) · [表面材质](FLAT-SURFACES.md) · [界面来源](CS2-UI-SOURCES.md) · [皮肤来源](assets-sources/cs2-skins.md) |
| 资源工具 | [角色](../scripts/character-assets/README.md) · [装备](../scripts/weapon-assets/README.md) · [梯子](../scripts/maps/source-ladders/README.md) |
| 静态资源分发 | [下载服务](ASSET-DOWNLOAD-HOST.md) · [CDN 自动化](CDN-AUTOMATION.md) · [Pages 网关](../scripts/cdn/pages-gateway/README.md) |

## 架构方案与实验

[架构演进规划](../SPEC.md)记录分阶段目标和当时的验证结果。日常九图联调使用[本地启动器](../本地使用说明.md)。需要复现实验时，再按对应方案准备环境。

| 范围 | 参考文档 |
| --- | --- |
| 客户端 | [迁移方案](WEB-CLIENT-MIGRATION-SPEC.md) · [client-next](../client-next/README.md) · [Toy 轻量客户端交付方案](TOY-DELIVERY-SPEC.md) |
| 服务端 | [高可用架构](HA-ARCHITECTURE.md) · [控制面](CONTROL-PLANE-SPEC.md) · [本地集群](LOCAL-CLUSTER-RUNBOOK.md) · [压测报告](BENCHMARK-CLUSTER.md) |
| 通信协议 | [对局协议](../server/PROTOCOL.md) · [二进制协议 v2](PROTOCOL-V2-SPEC.md) |

## 旧版发行与验收记录

这里保留原版本的截图、命令、域名和测试结果。启动当前项目请用[本地使用说明](../本地使用说明.md)。

| 范围 | 历史记录 |
| --- | --- |
| 联机发行版 | [1.1](ONLINE-1.1.md) · [1.2](ONLINE-1.2.md) · [1.3](ONLINE-1.3.0.md) · [九图与外观](NINE-MAPS-216.md) · [九图大厅发行包](NINE-MAPS-LOBBY.md) |
| 旧客户端与部署 | [双图地图池](PUBLIC-MAP-POOL.md) · [Android](ANDROID.md) · [Windows 便携版](PORTABLE.md) · [上游单机部署](../deploy/NEW_SERVER.md) |
| 截图与稳定性 | [实机截图](SHOWCASE.md) · [稳定性验收](STABILITY.md) · [截图清单](screenshots/manifest.json) |
| 专项验证 | [联机 1.1](validation/online-v1.1.0.md) · [联机 1.2](validation/online-v1.2.0.md) · [地图池](validation/public-map-pool.md) · [队友情报](validation/team-intel-rotation.md) · [全部验证文件](validation/) |
| 排查记录 | [内存占用排查记录（2026-12-19）](handbook/MEMORY-2026-12-19.md) |
