# 随时随地CS · 工程手册

[项目首页](../../README.md) · [全部文档](../README.md) · [更新记录](../../CHANGELOG.md)

第一次接手时，先按[本地使用说明](../../本地使用说明.md)打开九图大厅。要验证多人房间，再按[联机说明](../../ONLINE.md)用第二台设备加入。

## 按功能定位源码

| 功能 | 主要入口 | 配套说明 |
| --- | --- | --- |
| 安装与启动 | [安装器](../../local/install.mjs) · [启动器](../../local/start.mjs) | [本地使用说明](../../本地使用说明.md) |
| 地图选择、大厅和弹窗 | [大厅页面](../../scripts/maps/mode-ui/index.html) · [大厅交互](../../scripts/maps/mode-ui/screen.js) · [弹窗入口](../../client/lobby-hub.js) | [系统设计](DESIGN.md) |
| 对局与人机 | [客户端主循环](../../client/main.js) · [本地人机](../../client/local-bot-server.js) · [房间规则](../../server/game.js) | [对局协议](../../server/PROTOCOL.md) |
| 成长、库存、邮件 | [成长规则](../../shared/progression.js) · [奖励](../../shared/rewards.js) · [云同步](../../client/toy-cloud-progress.js) | [玩家存档与邮箱](STORAGE-AND-MAIL.md) |
| 视频活动 | [Toy SDK 校验](../../scripts/maps/mode-ui/toy-identity.js) · [领取与云同步](../../client/toy-cloud-progress.js) | [视频三连活动运维](VIDEO-ACTIVITIES.md) |
| 网关与房间服务 | [九图网关](../../server/performance-maps.js) · [单图服务](../../server/index.js) | [运维说明](OPERATIONS.md) |
| 测试与交付 | [命令清单](../../package.json) · [回归测试](../../tests/) · [静态打包](../../scripts/build-toy-and-cdn.mjs) | [开发与构建](DEVELOPMENT.md) |

## 文档维护约定

- 项目首页只保留快速开始、常用入口和署名。安装步骤、构建参数、存档约束和运维流程分别在对应手册维护，其他页面链接到原文。
- 新增专题时在[文档索引](../README.md)登记。架构方案标明适用模块，历史验收记录保留日期、版本和测试条件。
- 玩家可见的改动与实际验证结果写入[更新记录](../../CHANGELOG.md)。区分本地验证、已提审和已上线，避免把包版本号当作发布证明。
- 生产主机、连接参数、凭证和真实玩家名单保存在私密运维记录中。仓库使用脱敏示例。

历史方案的取舍、故障原因和对应回归项见[演进与复盘](HISTORY.md)。
