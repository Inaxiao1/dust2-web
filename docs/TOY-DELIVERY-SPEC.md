# Toy 轻量客户端交付方案

> **方案快照**　本文对应[架构演进规划](../SPEC.md)中的 `client-next/` 方案。九图客户端的打包和验收步骤见[开发与构建](handbook/DEVELOPMENT.md)。以下参数及命令保留为该阶段的设计记录。

## 1. Toy 运行拓扑与流量分离

Toy 页面运行在 B站托管的版本化 iframe 内（如 `https://www.bilibilitoy.com/toy/<slug>/<version>/index.html`），正式对外分享入口为 `https://www.bilibili.com/toy/<slug>/index.html`。

为兼顾 **Toy 包体轻量秒开、跨版本缓存命中** 以及 **2.67 GB 九图/皮肤/音乐资产的高并发分发**，线上采用四链路彻底分离：

```text
1. Toy 托管壳 (https://www.bilibilitoy.com/toy/<slug>/<version>/)
   └── 仅上传 client-next/dist/（~1 MB 级：index.html + vendor-three/solid + app chunk + client-config.json）

2. 独立静态资产 CDN (https://downloads.example.com/releases/<id>/)
   └── 托管九图 GLTF/BIN/贴图、physics.f32、216款皮肤、10探员、13套音乐盒（CORS 精确允许 https://www.bilibilitoy.com）

3. Go 控制面 (https://lobby.example.com)
   └── 无状态 REST API（/api/v1/rooms、JoinToken 签发），CA 受信任 HTTPS + CORS 精确允许 https://www.bilibilitoy.com

4. 纯逻辑 Battle Worker 集群 (wss://node-XX.example.com/ws)
   └── 30Hz 权威模拟、无静态文件下载、CA 受信任 WSS + DUST2_ALLOWED_ORIGINS 包含 https://www.bilibilitoy.com
```

---

## 2. Toy 平台硬约束与自动化防坑规范

基于 `toy` skill 的 `references/content-checklist.md` 与 `toy_doctor.py` 检查口径，`client-next/` 工程须始终满足以下硬要求：

1. **相对路径与无根跳转（防白屏 / 404）**
   - `vite.config.ts` 固定 `base: './'`。
   - HTML / CSS / JS 中禁止使用 `/assets/...`、`/perf/...` 等站点根绝对路径；运行时配置以 `./client-config.json` 相对路径加载。
   - 严禁使用 `history.pushState('/route')` 类无对应 HTML 的 history 路由（当前使用 SolidJS 内存状态视图，若后续引入路由必须用 hash 模式）。
2. **入口 `index.html` 体积红线（< 1 MB 解压后）**
   - `client-next/dist/index.html` 仅保留轻壳骨架（实测 `< 1 KB`），绝不内联大图、音频或巨型 JSON。
3. **跨版本缓存复用（Contenthash + Vendor 拆包）**
   - Vite 默认对 JS/CSS 产出 contenthash；同时在 `vite.config.ts` 中通过 Rolldown `codeSplitting.groups` 将 `three` / `three-mesh-bvh`（`vendor-three`）与 `solid-js`（`vendor-solid`）独立拆包。
   - 这样每次只改游戏逻辑或 UI 重新发布 Toy 时，核心 3D 引擎包哈希不变，B站 Toy 平台可直接跨版本复用缓存，访客只需下载几十 KB 业务变更。
4. **仅上传干净构建产物**
   - 发布目录只能是 `client-next/dist`（严禁上传源码 `src/`、`node_modules`、`server/`、`control-plane/`、`.git` 或旧 `toy.yaml`）。
   - 发布前必须运行本机 `toy_doctor.py`：出现任何 `ERROR` 必须修复后再传；出现任何 `WARN` 必须逐条向创作者说明。

---

## 3. 官方 Toy JS SDK 集成规约（`src/platform/toy-sdk.ts`）

- **加载边界**：仅在检测到处于 Toy 宿主环境（`location.hostname.endsWith('bilibilitoy.com')` 或存在 `globalThis.toy` / 显式 Toy 上下文）时，按需加载官方 SDK：`https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js`；本地开发与独立站点完全跳过，不阻塞离线或局域网调试。
- **身份边界**：
  - 通过 `getUserProfile()` 读取官方昵称与稳定 OpenID（`toyOpenId` / `openId`）。
  - **严禁伪造或手填假 SDK UID**；作者预览环境若返回缺少作品上下文错误，如实记录并退回游客/预览提示。
- **云存储与排行榜频率保护（Checklist §7）**：
  - **只存关键节点，不当内存**：战斗中每杀只在内存计数，仅在**回合结束、离开对局、`pagehide` 或玩家手动点击同步**时执行批量落盘。
  - **批量代替循环**：一次 `setCloudStorage` / `getCloudStorage` 合并多个键，绝不在 `for` 循环或 `setInterval` 中轮询云档与排行榜。
  - **限流 `307044` 指数退避**：捕获 `{ type: 'http_error', code: 307044 }` 时进入指数退避冷却并提示用户，**绝不在代码或文档中硬编码所谓官方 QPS 阈值**。

---

### 玩家输入内容检测

大厅举报的补充说明是玩家自由文本。提交前，`scripts/maps/mode-ui/screen.js` 通过已有的 `loadToySDK()` 加载 [Toy SDK](https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js)，调用 `toy.checkInputSafety({text, scene: 'report_note'})`。仅当结果同时满足 `status === 'ok'` 和 `passed === true` 时，才允许把已检测的同一份文本发送给举报节点或备用节点。拒绝、超时、SDK 不可用或响应异常时保留当前输入，允许修改或清空后重试。

仅选择预设举报原因时不传自由文本。局内聊天使用固定短语，Toy 昵称只读。房间密码不得送往文本检测。新增可对外提交的自由文本时，逐一检查提交路径和备用路径。

[官方 SDK 文档](https://www.bilibili.com/toy/publish/sdk#api-checkinputsafety)说明所有 Toy 均可调用，玩家需登录。对要展示给其他玩家的输入，在提交时检测，同一次提交的多项文字合并检测，避免每次按键调用。限流码 `307044` 需提示稍后再试。2026-12-16 作者预览实测 `isSupport` 为真，但宿主报 `toy id not available on host`，未获得检测判定。需在可提供 Toy ID 的宿主用受控账号和测试目标复验，不得凭能力探测结果放行，也不要给真实玩家生成测试举报。

#### 2026-12-23 输入控件核查

创作后台显示已发布版本 `v137735`，水印配置为关闭。核查时[公开入口](https://www.bilibili.com/toy/anytime-cs/index.html)嵌入的资源目录为 `v135924`。以下发布代码结论按实际入口记录。检查了两份 HTML、29 份 JS、8 份 CSS，后两类文件全部与本地对应留存包一致。平台如何触发访问者水印仍需平台确认，后台开关和 SDK 调用数都不能单独证明实际展示结果。

本地源码和公开资源均有 **44 处 `input`、2 处 `textarea` 声明**。表中数量按静态标签和动态模板声明位置计，隐藏、只读控件也计入。循环生成的滑块等会出现多个实例。隔离浏览器里大厅初始有 4 个控件，打开设置并切到准星工坊后有 49 个，含未显示的控件。

| 位置或用途 | 声明数 | 检测与数据去向 |
| --- | ---: | --- |
| 举报说明 `#reportNoteInput` | 1 | 非空时提交前调用 `checkInputSafety`，场景为 `report_note`。只选预设原因不调用。 |
| 举报列表搜索 `#reportSearchInput` | 1 | 未调用。只筛选本机的最近玩家列表，关键词不随举报发送。 |
| 皮肤库搜索 `.skin-toolbar input` | 1 | 未调用。`client/skin-menu.js` 创建后隐藏，仍在页面结构中。 |
| 准星分享码 `#crosshair-code`、触控布局 `#touch-layout-editor textarea` | 2 | 未调用。分别校验分享码和解析布局 JSON，设置可按结构化字段同步到个人云档。 |
| 玩家昵称 `#nickname` | 1 | 未调用。Toy 打包时设为只读，正常进房时隐藏，取 Toy 身份或游客代号。 |
| 房间码 `#room-code` | 1 | 未调用。正常进房时隐藏，直接加载无地图参数的 `play.html` 时仍可编辑。服务端限制为 4–12 位字母数字。 |
| 建房、加房、局内密码重试 | 3 | 未调用。`#customRoomPassword`、`#roomPasswordInput` 和 `client/main.js` 的密码弹窗均可切换明文，仅用于房间校验。 |
| 设置备份 `#preferences-file` | 1 | 未调用。隐藏的文件选择器，只读取备份中允许恢复的设置键。 |
| 滑块、复选框、数值框、颜色选择器 | 35 | 未调用。分别为 16、12、6、1 处，属于参数设置。 |

对局聊天界面只有 6 条固定短语。另需单独审查服务端边界，`server/team-social.js` 仍接受客户端传来的自定义聊天文字，`server/report-store.js` 也不会独立验证客户端检测结果。页面检查无法保证其他客户端也按相同流程提交。

#### 复验方法

运行 `node --test tests/toy-input-*.test.mjs` 检查源码。对可信的本地 Toy 解包目录，可用下面的命令再核对成品。将目录替换为本次实际待发布的版本。

```sh
bundle=artifacts/deploy/toy-growth
TOY_INPUT_DIR="$bundle" TOY_SCREEN="$(find "$bundle/ui" -name 'screen-*.js' -print -quit)" \
  node --test tests/toy-input-*.test.mjs
```

清单测试覆盖当前模板和常见动态创建方式，不执行游戏。行为测试模拟 SDK 判定、超时、限流、加载失败和主备节点。还需在浏览器检查动态页面，尤其是新增控件的可编辑性、输入的实际去向以及异常入口。非 Toy 的独立首页、原型、素材工具和运营后台不计入游戏包。

## 4. 标准发布操作流（两段式闸门，严禁跳过确认）

每次发布或更新到 B站 Toy 必须严格执行：

1. **构建与本地自检**：
   ```bash
   cd client-next
   npm run build
   python3 ~/.codex/skills/toy/scripts/toy_doctor.py dist --slug <your-slug> --json
   ```
2. **检查 CLI 能力与账号（AI 一律带 `--json`）**：
   ```bash
   toy --help-json
   toy whoami --json
   toy mylist --json
   ```
3. **仅生成预览（严禁带 `--yes`）**：
   - 首发：`toy create client-next/dist --slug <slug> --json ...`
   - 更新：`toy update <toy-id> client-next/dist --json`（保留原 slug，绝不删旧重建）
4. **人工浏览器真机检查 `preview_url`**（验证资源加载、CORS、WSS 直连、移动端触控与 SDK 行为）。
5. **获得创作者明确回复“提交”后**，以完全相同的参数加上 `--yes` 提交审核，并核对返回 `id` 与 `status`。

> 后端部署（Go 控制面、Battle Worker 与 CDN 资产发布）与 Toy 前端审核彼此独立，前端发版不会自动更新后端进程，上线前须先完成后端与 CDN 验收。
