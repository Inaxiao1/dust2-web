# 随时随地CS · 系统设计

[工程手册](README.md) · [开发与构建](DEVELOPMENT.md) · [玩家存档与邮箱](STORAGE-AND-MAIL.md)

## 从大厅到对局

本地九图入口为 `/perf/`。Toy 静态包使用 `index.html` 作为大厅，`play.html` 作为战局页。两种入口复用大厅交互和客户端逻辑。

| 模块 | 职责 | 源码 |
| --- | --- | --- |
| 大厅 | 选图、查看房间、自建房间、快速加入、举报最近遇到的真人玩家 | [页面](../../scripts/maps/mode-ui/index.html) · [交互](../../scripts/maps/mode-ui/screen.js) |
| 大厅内页 | 顶部导航切换装备、开箱、福利、邮箱和设置。沙金竞技样式只在大厅加载 | [页面切换](../../client/lobby-hub.js) · [内页样式](../../client/lobby-arena.css) |
| 战局 | 加载当前地图，初始化画面、输入与对局连接 | [战局入口](../../client/private-main.js) · [主循环](../../client/main.js) |
| 在线服务 | 网关维护房间目录并选择节点，房间服务推进对局 | [九图网关](../../server/performance-maps.js) · [房间服务](../../server/index.js) · [对局规则](../../server/game.js) |

## 画面与触控

- **画质与视觉风格**　可用地图资源决定画质选项。[视觉预设](../../client/arena-look-presets.js)控制影院写实和竞技清透等风格。修改地图后分别检查贴图、共面闪烁和风格切换。
- **地图预览**　大厅在 `backdropA` 与 `backdropB` 两层背景间切换，等待新图加载和解码后显示。修改[大厅样式](../../scripts/maps/mode-ui/screen.css)时检查连续切图和窄屏布局。
- **移动端**　使用实际视口比例，旋转屏幕后重新计算画布和触控区域。检查[触控事件](../../client/touch-controls.js)、[布局编辑器](../../client/touch-layout-editor.js)和[移动端样式](../../client/mobile-layout.css)是否一致。
- **自定义布局**　大厅设置使用 `previewOnly` 预览，局内设置直接作用于当前界面。两处都支持双指、三指和四指预设，以及按键位置、大小、显隐和透明度调整。

## 成长、装备与邮件

[成长模块](../../shared/progression.js)通过 `evaluateRequirement()` 统一判断初始解锁、专精与生涯进度、Toy 互动、开箱和活动直赠。界面展示解锁状态时也要考虑已赠送的皮肤、探员与手套。修改规则后核对大厅、装备库和局内菜单的显示。

[奖励模块](../../shared/rewards.js)负责标准化附件、生成展示信息和发放奖励。邮件、成长和开箱提示分别依据各自的待处理状态更新。

| 奖励类型 | 常用字段 | 结果 |
| --- | --- | --- |
| `skin`、`agent`、`glove` | `skinId`、`agentId`、`gloveId` | 解锁对应外观 |
| `case`、`points` | `caseId` 与 `quantity`、`amount` | 增加武器箱库存或军需点 |
| `xp` | `amount` | 增加生涯奖励经验 |
| `item` | `itemId`、`title`、`quantity` | 记录自定义物品 |
| `bundle` | `items` | 展开组合奖励并按各自类型处理 |

已读与已领状态、可消耗库存的合并方式及分片键名见[玩家存档与邮箱](STORAGE-AND-MAIL.md)。

## 在线房间与本地练习

在线对局通过 WebSocket 通信，支持 `ackDelta` 差分快照。关于早期 WebRTC 方案的取舍见[演进与复盘](HISTORY.md)。

### 1v1 密码房

房间目录只显示加密标记。大厅在当前标签页临时传递密码，快速加入跳过加密房间。跨节点加入时，外观预检和正式加入需要到达同一个房间服务。

```mermaid
sequenceDiagram
    participant Host as 房主客户端
    participant Lobby as 联机大厅 / 网关
    participant Node as 目标战区节点
    participant Guest as 受邀玩家

    Host->>Host: 自建房间(0名·1v1单挑 + 密码) 存入 sessionStorage
    Host->>Node: WS join { bots: 0, password: "***" }
    Node-->>Host: welcome { room: "ABCD", locked: true, resumeToken }
    Node-->>Lobby: 目录同步 { code: "ABCD", locked: true } (不含密码)
    Note over Lobby: /perf/quick-join.json 自动过滤 locked:true 房间
    Guest->>Lobby: 点击加密房「输入密码」→ 存入 sessionStorage
    Guest->>Node: 直连目标节点 roomCosmetics 预检 → WS join { room, password }
    alt 密码错误或未填（如直接点链接）
        Node-->>Guest: error { code: "WRONG_PASSWORD" / "PASSWORD_REQUIRED" }
        Guest->>Guest: 就地弹出输密重试框（无需重载地图资源）
        Guest->>Node: 重新发送 WS join { room, password }
    end
    Node-->>Guest: welcome { room: "ABCD", locked: true } → 同房 1v1
```

### 人机练习

[本地对局模块](../../client/local-bot-server.js)在浏览器中运行 `GameRoom` 和人机逻辑，通过本地消息通道复用战局界面。练习房间不会加入在线目录。第一次进入或缓存缺失时可能仍需下载素材，离线可用范围取决于[地图清单](../../server/offline-map-manifests.js)与本机已有资源。

## Toy 静态包与按需下载

[打包脚本](../../scripts/build-toy-and-cdn.mjs)把界面、核心资源和选中的地图写入主包，同时生成 CDN 资源镜像。内置地图和可选外观随本次预算及压缩工具而变化。[运行时](../../shared/static-runtime.js)读取生成的配置，定位内置文件或向 CDN 请求缺失资源。

检查特定构建时，以输出的 `bundledMaps`、`breakdownMB` 和 `hashedShellFiles` 为准。构建参数、体积单位与验收步骤见[开发与构建](DEVELOPMENT.md)。
