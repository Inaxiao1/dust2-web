# 随时随地CS

浏览器里的 5v5 战术对战游戏，支持桌面键鼠和移动端触控。可以从九张地图中选择一张，进入联机大厅、自建密码房，或在本机进行人机练习。在线模式包括竞技爆破和团队死斗。

## 快速开始

准备 Node.js 22.12.0 或更高版本、npm、curl 和 tar。在项目根目录运行以下命令。首次安装约需下载 1.2 GB，之后只需运行第二行。

```sh
npm run setup:local
npm run play
```

打开[本机大厅](http://127.0.0.1:3240/perf/)。在启动服务的终端按 `Ctrl+C` 停止。macOS 也可以直接双击 [启动网页CS.command](启动网页CS.command)。

## 按任务查找文档

| 想做什么 | 从这里开始 |
| --- | --- |
| 安装、换端口、排查启动问题 | [本地使用说明](本地使用说明.md) |
| 和朋友加入同一局 | [联机说明](ONLINE.md) |
| 修改大厅、对局、存档或邮箱 | [工程手册](docs/handbook/README.md) |
| 构建、测试或维护线上服务 | [开发与构建](docs/handbook/DEVELOPMENT.md) · [运维说明](docs/handbook/OPERATIONS.md) |
| 查找专题、旧版截图和验证报告 | [文档索引](docs/README.md) · [更新记录](CHANGELOG.md) |

## 来源与许可

本项目基于 [ETO-ze/dust2-web](https://github.com/ETO-ze/dust2-web) 的 `online-v1.4.0-perf.6.2`（`f4a2634`）派生。触控、离线运行和部分人机设计参考了 [dust2-offline](https://github.com/henhaogame/dust2-offline)。本项目与 Valve 无隶属关系。

原创代码和文档采用 [MIT 许可证](LICENSE.md)。第三方组件、地图、模型和音乐的来源与使用条件见[第三方声明](THIRD-PARTY-NOTICES.md)和[素材说明](docs/ASSETS.md)。
