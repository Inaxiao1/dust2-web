# 新模式接入

## 选择改动范围

| 需求 | 入口 | 保持共用的部分 |
|---|---|---|
| 为现有模式加一张专用地图 | 在对应玩法的地图目录中登记资源、出生点、碰撞和导航，再为本地地图池增加一条绑定 | 大厅选项、密码、创建、加入、匹配 |
| 调整已有玩法的目标档位 | 修改 shared/match-modes.js 中的目标和分钟数，检查胜负规则 | 大厅文案、快速匹配默认值、服务端目标校验和时限 |
| 增加新玩法 | 先实现规则与对局适配，再注册模式和地图 | 已有的大厅、通用输入、武器、音效与 HUD 组件 |

## 注册和验证

1. 在 shared/match-modes.js 增加标识、中文名称和简介。默认单独匹配，只有允许相互补位的模式才共用 pool。standard 表示原有常规地图进程已支持该模式。只有实际实现本地人机流程才启用 offline。
2. 自动组队模式设置 autoRoster 和 capacity。按分数结算的模式提供 targets，每组填目标数和分钟数，第一组用于快速创建。原爆破 13 胜只兼容旧房间。自建房主武器清单由地图提供，未配置时不发送 primary。
3. 在 server/local-mode-maps.js 为专用地图登记模式、启用标记、必要文件、进程入口及环境变量。每个地图 ID 当前对应一个进程类型，重复 ID 会报错。进程必须实现地图池要求的启动通知、目录、资源和联机接口。新的地图文件格式或资源路由需要额外适配。
4. 运行 node --test tests/match-modes.mjs tests/infection-gateway.mjs tests/quick-join-flow.mjs 和 node scripts/qa-infection-lobby.mjs。再验证实际玩法的开局、结算、重连、换局和资源释放。

测试用 practice 仅在单元测试和浏览器测试中注入。浏览器截获创建请求验证参数，不启动第四个玩法进程。服务端测试另行验证开关、资源缺失、地图注册及匹配隔离。专用进程目前限本地联调，公网控制面、授权和结算需单独接入。

## 快速加入与换房

- `matchModes.quickCreate` 按可用地图和模式生成建房参数，沿用注册的快速目标。指定同图时，已加载地图必须支持请求的玩法。仅选择「任意」时可按当前地图选择默认玩法，创建新房不能改成同组其他模式。
- `canJoinQuickRoom` 判断公开房能否加入，目录和接收推荐的客户端共同使用。只有同组玩法可以互相补位。`SameMapSearch` 给本次进房流程共用，记录失败的房号，最多查询五次。传入本次 `MatchSession` 的取消信号。收到不合法推荐、明确满员或取消时不创建其他房间。
- 房间密码、既有席位和指定节点的进房凭证只用于原请求。不同游戏入口仍按各自条件决定是否允许自动换房，生化只对快速加入启用。普通地图保留推荐服务无响应时在原图创建房间的行为。
- 运行 `node --test tests/room-search.mjs tests/quick-join-flow.mjs tests/infection-gateway.mjs`。在空的本地预览服务上运行 `PERF_PORT=39759 node scripts/qa-room-search.mjs`，验证房号失效时的建房、补位、保持地图与取消连接。

## 对局会话

每个页面使用一个 `client/match-session.js` 的 MatchSession，由页面负责网络通道和界面操作。

1. 玩家开始一次新的进房流程时调用 begin，保存返回的取消信号。异步加载、房间推荐和密码窗口都要在继续前检查这个信号。更换传输线路、重试握手和自动重连沿用当前会话。
2. 向同一房间重连时通过 ticket 获取凭证。收到服务端欢迎包调用 welcome，收到可用快照后调用 synchronized。仅握手成功不会重置失败次数。每次重试检查原始保留时间，切后台不会延长重试窗口。
3. 给页面绑定 bindMatchPage。切后台和进入浏览器历史缓存时保留进度。刷新时先保留席位再释放页面资源。主动退出调用 end、关闭连接并返回大厅。退出与取消都要阻止延迟回调重新连接。

本地预览服务开启三个模式后，运行 `PERF_PORT=39759 node scripts/qa-match-session.mjs`。脚本会在本机浏览器测试页面模拟连接中断、刷新、重复失败、重连期间退出和加载期间取消。需要 Chromium 和 Playwright，可通过 CHROME_BIN、INFECTION_PLAYWRIGHT 指定。

## 服务端席位与空房

`server/room-lifecycle.js` 只管理保留记录、有效期和空房到期时间。由房间决定存储可恢复的玩家状态还是继续保留正在模拟的角色。每个房间使用独立实例，时钟以毫秒为单位。

- 加入成功才调用 joined 消费对应保留记录并解除空房计时，不能在校验失败时提前释放。自动恢复携带 resumeOnly，原席位失效时提示重新加入。玩家从大厅重新选房仍走正常加入流程。
- 连接断开时先检查是否仍属于当前玩家。主动退出不保留本人记录。掉线时对允许恢复的席位调用 reserve。旧客户端可以在仍有其他玩家时恢复，只有启用重连的连接可以单独保留空房。
- 最后一条连接离开时调用 vacant，按现有保留记录的剩余时间决定回收时间。通过 retireVacantRoom 回收，避免旧房间的回调删除同房号新房间。常规空房暂停运行，生化继续模拟，准备期到期的空位交还机器人。

## 复用房间和战斗逻辑

团队、爆破和生化已共用下列模块。增加一种以枪战为主的模式时，优先沿用现有房间和客户端，在玩法层处理角色、胜负和结算差异。

| 模块 | 共用的行为 | 玩法或宿主提供的内容 |
|---|---|---|
| `server/room-loop.js` | 按固定步长推进房间、定期下发状态，逐房间捕获异常 | 房间集合、有效性检查、推进和发送函数、异常与延迟处理。现有模式每秒模拟 30 次、下发 15 次 |
| `server/snapshot-stream.js` 和 `shared/snapshot-delta.js` | 为每个连接保留已确认的快照，处理乱序、缺帧和重同步 | 先过滤阵营可见性与私人信息，再编码。只在同一帧、同一可见视图内复用差量。事件需要另行保证投递与去重 |
| `server/gunfire.js` | 统一开火原点、散布、弹丸、穿透、免伤与基础伤害 | 提供射手姿态和回溯后的目标，按需查询当前目标。用 onHit 汇总命中，等所有弹丸处理完再结算护甲、士气、击退和淘汰 |

客户端按连接创建或重置 SnapshotReceiver。用 accept 还原状态，返回空值时跳过整个更新，包括随帧的个人信息。用 attach 将确认号随输入或心跳发出。服务端每条连接使用独立的 SnapshotSender，换局清空历史时延续序号，防止上局迟到的确认选中新局状态。

运行 `node --test tests/mode-runtime.mjs tests/infection-play.mjs tests/snapshot-delta.mjs tests/rtc-gateway.mjs`，再用浏览器验证创建和加入房间、开火、切枪、断线、换局及退出。新模式若有独立地图进程，仍需实现进程启动、房间协议及生命周期。

## 投掷物

- 使用 `server/grenades.js` 的 `GrenadeSimulation` 管理初始化、碰撞、速度、引信与事件。时钟使用毫秒，`tick` 接收秒。模式负责检查持有量和释放条件，抛出成功后再扣库存。伤害规则挂在 `onExplosion`，身份可变的玩法需要核对 `ownerLife`。投掷者的生命序号只保留在服务端。
- 客户端把状态转换成带有稳定编号、武器名、位置和速度的 `grenades`。只需要飞行及爆炸时直接用 `ProjectileEffects`。烟雾、燃烧和闪光由 `UtilityEffects` 在同一套飞行效果上扩展。每次快照调用 `sync`，逐帧调用 `update`，换局 `clear`，退房 `dispose`。
- 在本地地图池运行 `PERF_PORT=39759 node scripts/qa-match-projectiles.mjs`，检查团队和爆破的购买、投掷与消耗。生化的快速投掷与中途切枪在 `scripts/qa-infection.mjs` 验证。

## 远端角色与射击位置

常规房间使用 `new RemotePlayers()`，沿用毫秒时间戳。按固定模拟步发送快照的玩法传入 `{ tickRate, snapshotTicks }`，两项必须同时设置。坐标、角度、生命标识、阵营和存活状态通过对局的公共视图提供。收到有效帧调用 `push`，渲染时用 `samplePoses` 得到对手姿态，瞄准辅助也用同一批位置。人物模型无需额外平滑。仅当前画面绘制完成后保存 `reference`，发给服务端。

服务器在每个席位记录近期已发帧，用 `sentViewTime` 检查前后两帧归属。`viewMix` 表示从 `viewTick` 向前一帧回退的比例，取 1 至 254 后除以 255。只有一帧时省略它。无效引用沿用当前姿态，合法引用也要由 `rewindShotTargets` 复核时间上限、阵营及生命。回归用例见 `tests/snapshot-view.mjs` 和 `tests/infection-play.mjs`。

## 对局界面与操作

- 模式提供一份面向界面的快照和本机视角。时间统一用毫秒，弹药、背包只放在本机视角里。可参考 `client/infection/presentation.js`。公用的 `HUD.updateFrame` 负责房号、连线信息、比分、阵营、血量和装备。回合目标、交互提示和身份技能由具体模式提供。常规模式仍通过 `HUD.update` 调用这条路径。
- 用 `HUD.radarFrame` 传入当前镜头的位置和角度。专用地图可以传入自己的底图和投影参数，以及可见的补给位置。观战时焦点跟随正在观看的玩家，玩家可见性规则仍由玩法和服务器决定。
- `TouchControls.update` 的 `actions` 按输入动作名传递临时显示文字、辅助标签、样式和隐藏、禁用状态。模式只能额外禁用按键。临时必需的按键用 `required` 标记，隐藏的原键在技能结束后自动恢复。模式代码无需查找触摸按钮或修改保存布局。布局在恢复、转屏、修改设置或必需键变化时更新。
- 运行 `node --test tests/match-presentation.mjs tests/hud-events.test.mjs tests/infection-play.mjs`。本地大厅启动后运行 `PERF_PORT=39759 node scripts/qa-match-touch.mjs` 检查三个模式的按键、布局重测次数与暂停恢复。用 `node scripts/qa-infection.mjs` 单独检查变身、预先隐藏检视键、旋转屏幕、淘汰和观战。

## 发布前检查

普通本地大厅通过 /shared/match-modes.js 读取定义。Toy 构建时将该文件改写为包内带哈希的模块。发布前确认房间目录引用该模块、关闭本地玩法时入口消失、保存的旧偏好可回退。修改规则后重新验证团队和爆破。

## 同一角色的两种视角

- 模式的角色表通过 `model` 引用资源键。`server/role-models.js` 的 `registerRoleModels` 接收文件表、角色表和读取函数。读取函数只从已登记的本地路径返回 GLB，多个身份使用同一个键时只读取一对。`third` 是全身，`first` 是手臂。两份的材质、纹理参数、顶点属性和每张内嵌图片完全一致时，服务端才额外提供 `rig` 和解压后的 `rigBytes`。有其他材质、扩展或缺少文件时保留可用的原文件。
- 每次进房创建一个 `client/role-models.js` 的 `RoleModels`，传入上述描述表、模型解析函数和 `MatchSession` 的取消信号。解析函数接受角色键、视角、二进制和可选借用材质，返回带有 `dispose()` 的资源。第三人称可用 `sharedMaterial` 提供共用材质，第一人称只借用材质，独立持有骨架和混合器。跨回合复用同一份资源，退房先移除角色实例，再释放手臂和全身源文件。异步解析在退出后才完成时立即释放。
- `request` 合并同一视角的并发请求。`prewarm` 放在收到首个有效快照之后，按角色表顺序逐个准备最多两份精简模型，合计不超过 2 MiB。省流量、3G 及更慢的网络不预取。预取失败时不主动下载完整模型，真正切换视角时再回退。限流或超时时避免立即请求更大的文件。
- 运行 `node --test tests/role-models.mjs tests/infection-motion.mjs tests/resource-lifecycle.mjs`。有本机角色包时额外校验顶点、蒙皮、动作、贴图一致性与释放顺序。
