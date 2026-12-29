# 随时随地CS · 运维说明

[工程手册](README.md) · [开发与构建](DEVELOPMENT.md) · [玩家存档与邮箱](STORAGE-AND-MAIL.md)

本页适用于[九图网关](../../server/performance-maps.js)。节点、端口、证书、容量和切换目标以受控的部署记录为准。仓库只放配置模板，示例中的节点和邮件均为演示数据。

## 配置与检查入口

| 项目 | 配置来源 | 生效后检查 |
| --- | --- | --- |
| 集群、容量和 CDN | `PERF_CLUSTER_CONFIG` 指向的文件，参见[集群模板](../../ops/cluster-config.example.json) | `/perf/config.json` 中的节点状态和配置版本，实际新房的去向 |
| 反作弊保护 IP 与盐值 | `cluster-config.json` 的 `protectedInfraIps` / `PERF_PROTECTED_IPS`、`PERF_CLUSTER_BAN_SALT` | 节点或中转 IP 不被写入 IP 封禁；跨节点 `/perf/internal/ac-bans-sync` 正常同步无 `403` |
| 公告与奖励 | `PERF_MAIL_CONFIG` 指向的文件，参见[邮件模板](../../ops/mail-announcements.example.json) | `/perf/mail.json` 的邮件版本、受众过滤和生效时间 |
| 本机服务 | `/perf/health?local=1` | `ready`、`draining`、`node.humans`、`workers` 和 `maps` |
| 集群整体 | `/perf/health` | 已配置集群时核对 `cluster` 汇总与各节点情况，检查 `config.error` |

## 更新配置和邮件

1. 保存上一版配置，检查 JSON 格式、版本、节点标识和容量。维护期间如需暂停分配新房，设置 `acceptNewRooms` 为 `false`，并跟踪已有房间。
2. 将同一版配置同步到相关节点。等待热加载，或从节点本机通过 `POST /perf/internal/reload-config` 或 `POST /perf/internal/reload-mail` 触发相应重载。
3. 逐节点核对加载结果和版本，确认新房路由或邮件展示符合预期。异常时恢复上一版文件，重新加载并复查。

新邮件使用独立的 `id`。定向邮件用测试账号分别验证目标和非目标视图，检查公开响应不包含 `targetUids`。线上正文和真实名单保留在私密运营配置中。

## 反作弊保护 IP 与封禁盐值（线上升级提醒）

> **升级 `a97e63b` 及之后版本前必查**：代码库已移除 [ban-store.js](../../server/ban-store.js) 中硬编码的真实服务器公网 IP，改为运行时注入。直接升级但未补齐私有配置时，可能影响代理/中转场景下的防误封保护。

### 1. 受保护基础设施 IP（`protectedInfraIps` / `PERF_PROTECTED_IPS`）

- **默认范围**：源码仅内置回环（`127.0.0.1`、`::1`、`0.0.0.0`）和私网/链路本地段（`10.x`、`172.16–31.x`、`192.168.x`、`169.254.x`、`fe80:`、`fc`/`fd`）。
- **自动提取**：[九图网关](../../server/performance-maps.js)启动及热重载 `cluster-config.json` 时，会自动收集各节点 `origin` / `publicWsOrigin` 中直接写成**纯 IP** 的主机地址，并与配置文件的 `protectedInfraIps`（或 `security.protectedInfraIps`）数组及环境变量 `PERF_PROTECTED_IPS`（逗号或空白分隔）合并保护。
- **域名与中转节点必须显式填写**：若节点入口使用**域名**（如 `https://ws.example.com`），或前面有独立中转机/反向代理，网关无法从 URL 反推其公网 IP。升级前必须在服务器本地私有的 `cluster-config.json` 中填写：
  ```json
  "protectedInfraIps": ["<节点或中转公网IP1>", "<节点或中转公网IP2>"]
  ```
  或在服务环境变量中设置 `PERF_PROTECTED_IPS`（切勿提交到公开 Git 仓库）。否则当代理头（`X-Real-IP` / `X-Forwarded-For`）意外丢失时，可能将节点或中转公网 IP 写入封禁列表，导致该入口下的正常玩家被连带拦截。
- **热重载生效边界**：热重载 `cluster-config.json` 后，网关自身的 `banStore.hashIp()` 立即使用新保护列表，并通过 `X-CS2-Ban-Ip-Hash` 透传给对局进程；新拉起的子进程也会自动继承最新 `PERF_PROTECTED_IPS`。**已经在运行中的旧子进程不会自动更新自身的环境变量**，如需子进程兜底校验同步生效，等待旧 worker 空闲退出或按双槽位流程切换。

### 2. 集群封禁哈希盐值（`PERF_CLUSTER_BAN_SALT`）

- **生产建议**：源码保留默认盐值仅用于旧节点兼容。生产环境建议为全集群统一配置强随机环境变量 `PERF_CLUSTER_BAN_SALT`（放在主机私有服务环境文件内，权限 `600`，不入库）。
- **必须全集群一致**：`PERF_CLUSTER_BAN_SALT` 同时用于计算 `clusterIpHash` 与跨节点封禁同步鉴权头 `X-CS2-Ban-Sync`。**禁止只修改部分节点**——若新旧节点盐值不一致，跨节点封禁拉取（`/perf/internal/ac-bans-sync`）会返回 `403 FORBIDDEN`，且各节点对同一玩家 IP 算出的哈希无法互相识别。
- **更换盐值的影响**：更换 `PERF_CLUSTER_BAN_SALT` 后，此前已落盘的旧 **IP 封禁哈希**将不再匹配新连接（已有 **UID 封禁**不受影响）。如需从默认盐迁移或轮换盐值，应选择低峰期全集群同步切换并重启网关与子进程。

## CDN 节点池

游戏入口的 `/perf/download-config.json` 从节点池选出一套素材和地图地址。玩家从选中的 CDN 直接下载。`/perf/cdn-health.json` 显示当前入口看到的池版本、节点健康和最后探测时间，下载配置响应的 `X-CS2-CDN-Node` 显示选中的节点。

节点池服务只监听本机 `127.0.0.1:3259`，每个游戏入口独立探测。每轮请求一个素材文件和一个地图文件，检查跨域响应头、长度和 SHA-256。连续两轮失败后摘除节点，恢复后连续通过两轮再接流量。健康节点中 `priority` 数字最小的组优先，同组按 `weight` 分配，`enabled: false` 立即停用。路由器不可用或所有节点均不健康时，Nginx 使用原有的 `/perf/download-config-1.3.0.json` 路由，返回游戏集群配置中的默认 CDN。

1. 加节点前同步发布目录，校验文件清单和摘要，并从玩家侧实测 HTTPS、跨域响应和分段下载。节点可承受的出网带宽决定它的优先级和权重。
2. 按[节点池模板](../../ops/cdn-pool.example.json)编辑同一份配置，递增 `version`。素材或地图探测文件变动时，同步更新 `probes` 里的文件长度和 SHA-256。
3. 将配置原子替换到每个游戏入口的 `/opt/cs2-cdn-router/pool.json`。用新版本恢复旧参数即可回滚。逐入口检查健康接口的版本和节点状态，再检查下载配置和实际文件。

新游戏入口可使用[路由服务](../../ops/cdn-router.mjs)、[服务单元](../../ops/cdn-router.service)和 [Nginx 接入片段](../../ops/cdn-router.nginx.conf)。镜像与游戏同机时可按[限速示例](../../ops/cdn-mirror.nginx.conf)配置 CDN 的独立连接数和单连接速率。节点选择在客户端请求下载配置时发生。已经打开的页面会继续使用当时拿到的地址，重新进局会请求新的配置。

### CDN 下载调度（本地候选版）

以下说明对应仓库中的新版本。生产是否启用需以实际服务版本和探测结果为准。各镜像独立排队，按可写的 HTTP 响应调度，不采集玩家身份或 IP。一个旧客户端可能同时占用多个位置。

| 镜像响应体总额 | CDN_BYTES_PER_SECOND | 默认优先位置 |
| --- | ---: | ---: |
| 5 Mbps | 625000 | 2 |
| 10 Mbps | 1250000 | 4 |

- `CDN_PRIORITY_SLOTS` 可覆盖默认优先位置数，范围 1 至 32。并发较高时，每五轮中四轮分给最早到达且可写的请求，一轮分给其余请求，各组内轮转。分块最大 8 KiB，队列较长时缩小分块。实际字节占比随文件大小和回压变化。连接断开后移出队列。网络协议开销另计。
- 仅在镜像本机读取 `http://127.0.0.1:13259/status`。检查 active、ready、waiting、completed、cancelled 及 bytes 增量。计数随服务重启归零，completed 表示向本机代理写完响应体，客户端校验是否成功请查看游戏的本机运行诊断。无需给 /status 添加公网代理。
- 路由器复用 `assets/sky/source.json` 和 `maps/de_train/compiled/map.json` 的正常文件探测。仅在校验成功时采纳 `X-CS2-CDN-Load`（活跃响应数 / 优先位置数）。当前最高可用优先级组全员支持时，权重除以限制在 1 至 8 之间的负载比。任意同组节点缺少有效数据就沿用原权重。客户端配置格式不变，已分配的连接保持原地址。
- Toy 进房只预热包内武器、可用的原厂替代和包内角色外观。包外皮肤、探员、手套和音乐按需加载。单页缓存下载通道共 3 个位置，其中外部可选资源最多占 1 个，优先选择正在手持的武器。局内按需武器连续 8 秒无进展就取消，有进展时总时限 45 秒。客户端运行诊断的 `cdn` 提供当前排队、活跃数、最长等待毫秒数和完成、失败、超时、取消计数，不上传玩家信息。

#### 本地复测与后续切换

在项目根目录运行 `node --test tests/cdn-budget.test.mjs tests/cdn-router.test.mjs tests/download-queue.test.mjs`。有本地模型时可运行 `node scripts/cdn/benchmark-budget.mjs 5 20`，两个数字分别代表 Mbps 和并发客户端数。追加 `--legacy-timeout` 对比相同新调度下原有 20 秒期限。脚本只监听回环地址，使用独立的客户端队列，校验每个完成文件，耗时分位数只统计成功请求。详见[本地验证记录](../validation/cdn-queue.md)。

后续分批启用时先记录节点池版本与各机现行限速值，备份限速程序、路由程序和服务配置。每次仅从全部路由入口摘除一个镜像，确认其余节点容量充足并等待旧下载排空。首次升级可检查本机 13259 的已建立连接数。替换该镜像的 `cdn-budget.mjs` 后保留原带宽配置，只重启限速服务。复核状态、Range、ETag、CORS、探测文件和带宽，再用更高版本号恢复分配。镜像稳定后逐入口更新 `cdn-router.mjs` 并确认健康状态和负载。异常时先摘除问题镜像，恢复备份和旧限速值，验收后再接流量。无需重启对战进程。客户端变更单独走 Toy 预览和审核。

### CDN 文件压缩与缓存（本地候选版）

1. 同一次构建保留 `artifacts/deploy/cdn-bundle/`、`cdn-cache.conf` 和对应 Toy 包。每台镜像使用新的独立目录，核对可用空间。保留旧目录供回退。完整同步原件、同名 `.gz`、`assets/optimized/` 和每张图的 `render/map.p8b`、`render/map.mgp`。在镜像目录调用 [verifyCdnMap](../../scripts/cdn/delivery.mjs) 逐图核对清单。不要原地覆盖旧目录或只同步差异文件中的原件，过期的 gzip 副本会导致校验失败。
2. 按上节逐台摘除并排空。确认 Nginx 支持 `http_gzip_static_module`。将同批 `cdn-cache.conf` 放在站点外，在 `http` 中引入一次。如果原配置已设置 `map_hash_bucket_size` 或 `map_hash_max_size`，合并全局数值以避免重复声明。本地 2541 条资源规则用 512 和 8192。只对本批路径与内容版本匹配的请求使用一年强缓存。未带版本、版本不符、探测文件及目录清单继续校验。
3. 共享限速镜像同时更新 [回源配置](../../ops/cdn-nb-origin.nginx.conf)、[限速服务](../../ops/cdn-budget.mjs) 和 [对外入口](../../ops/cdn-nb.nginx.conf)。单连接限速的镜像使用 [直接读取文件的模板](../../ops/cdn-mirror.nginx.conf)。替换 `__CDN_ROOT__` 为新目录的真实绝对路径。两种入口默认处理 `/cs2-cdn/`。只有独立 CDN 域名使用根路径时才在该域名的 `server` 中额外引入 [根路径别名](../../ops/cdn-root.nginx.conf)，防止占用游戏站点的静态资源路径。保留原有带宽预算。
4. 先执行 `nginx -t`，通过后加载配置。用两张包外地图实测 gzip、原件、带版本及错版本请求，检查响应头 `Vary: Accept-Encoding`、跨域可读的 `Content-Encoding`、ETag 和 304。范围请求应返回原件的 206 字节区间。下载并解压后与原件核对 SHA-256。确认两项探测、限速、旧枪模与新版压缩枪模都正常再恢复分流。全部镜像验收后，客户端另走预览和审核。
5. 若出现错误，重新摘除该镜像，成套恢复上版目录、缓存规则、Nginx 和限速程序，复验后再接入。新客户端遇到旧镜像缺少优化枪模会回退原路径。已发出的长期缓存不能靠服务端回滚清掉，修正内容必须更换内容版本。

实测收益、缓存被清理后的差异及复测方式见[本地验证记录](../validation/cdn-delivery.md)。

### 宁波 CDN 镜像

宁波的 HTTPS 入口只将 `/cs2-cdn/` 下的资源交给[共享限速服务](../../ops/cdn-budget.mjs)。单实例 `cs2-cdn-budget.service` 监听本机 13259，向仅监听本机 13260 的 [Nginx 静态站点](../../ops/cdn-nb-origin.nginx.conf)取文件。[服务单元](../../ops/cdn-budget.service)中的 `CDN_BYTES_PER_SECOND=1250000` 限制所有响应体合计约 10 Mbps，协议开销另计。不要增加限速进程副本，避免叠加额度。[公网入口](../../ops/cdn-nb.nginx.conf)关闭代理缓冲以减少突发发送。游戏连接走独立路由。

变更前检查磁盘、端口、主机指纹和现有 Nginx 配置。镜像节点的游戏域名（占位符 `<mirror-game-domain>`）与主机连接信息保存在受控运维记录中，避免依赖可能指向退役主机的旧别名。资源换版先在新目录核对 SHA-256，再切换静态站点路径。检查 HTTPS、Range、CORS、两项探测和并发速率后再启用节点池。回退时先用递增版本的节点池停止分配新请求，保留服务供既有客户端结束下载。

## 双槽位切换与回滚

适用于已配置新旧两套服务、反向代理和排空信号的部署。按节点依次执行。

1. 核对代理当前指向和两个槽位的本机健康信息。确认备用槽位无人且没有活动连接，再更新该槽位。无法读取健康信息时，先查清进程状态。
2. 启动新版本，确认服务就绪、地图数量符合预期，实测建房、加入和资源加载。保留旧版本和代理配置。
3. 检查代理配置后切换新连接。确认新版本能够正常接房，已有对局保持连接。若验证失败，在旧槽位仍可接房时切回。
4. 验收通过后，对旧网关发送 `SIGUSR2` 并检查 `draining` 变为 `true`，等 `node.humans` 和活动连接归零再停止旧进程。**注意**：若旧网关仍有活跃的生化对抗（`de_pyramid`）对局，**不要**发送 `SIGUSR2`——网关会把 `SIGUSR2` 转发给所有子进程，但 [server/infection/host.js](../../server/infection/host.js) 未注册该信号处理器，发送 `SIGUSR2` 会导致生化子进程直接退出并踢出正在游玩的玩家；此时只切走代理入口，保持旧槽位自然排空（`node.humans` 归零）后再停止旧服务。
5. 如旧槽位已进入排空状态，先在空闲槽位恢复已知可用版本并验证 `ready`，再切回流量。记录切换时间、版本和验证结果。

## 常见故障

| 现象 | 优先检查 |
| --- | --- |
| 网页可打开，但进不了房间 | 代理是否转发 WebSocket 升级请求，目标节点是否就绪，外观预检和加入是否到达同一节点 |
| 新房分配异常 | 对照各节点的 `enabled`、`acceptNewRooms`、容量、负载和权重，检查配置是否同步 |
| 地图或外观加载失败 | 检查本次构建的 CDN 基址、文件清单、跨域响应头和缓存。仅对内容随路径版本化的文件启用长期不可变缓存 |
| 正常玩家突然集体报被 IP 封禁 | 检查 Nginx 是否透传真实客户端 IP，以及私有 `cluster-config.json` 的 `protectedInfraIps` / `PERF_PROTECTED_IPS` 是否包含所有域名节点与中转公网 IP |
| 跨节点封禁不同步（日志或拉取出现 `403`） | 核对全集群所有节点的 `PERF_CLUSTER_BAN_SALT` 是否完全一致 |
| 证书或入口异常 | 检查续期任务、代理配置和默认站点，确认变更没有影响同机其他服务 |

## 视频三连活动

新增活动请按[视频三连活动运维手册](VIDEO-ACTIVITIES.md)执行绑定、定时预检、Toy SDK 真机验收和回滚。

首次部署时给九图网关设置 `PERF_ACTIVITY_CONFIG`，指向该节点的活动 JSON 文件。未配置时活动列表为空。使用[示例文件](../../ops/video-activities.example.json)复制出自己的配置。示例默认停用。

1. 每期在 `activities` 数组增加一项，同优先级且开始时间相同时按数组顺序展示。填写 `title` 和视频的完整 `bvid`，确认该视频可通过本作品的 Toy SDK 查询互动状态。每个 BV 号只对应一次领取，修改标题或下架重开同一视频不会重置领取记录。
2. 在 `rewards` 组合 1 至 8 项奖励。皮肤用 `skinId`，经验用 `amount`，武器箱用 `caseId` 和 `quantity`。ID 取自[皮肤表](../../shared/skins.js)和[武器箱表](../../shared/cases.js)。玩家已有的皮肤按现有奖励系统去重。
3. `startsAt` 和 `expiresAt` 是毫秒时间戳，0 表示该端不限时。开始时刻生效，截止时刻停止领取。将 `enabled` 设为 true 上架，改为 false 下架。将同一份配置原子替换到各网关，逐个核对 `/perf/activities.json`。每次读取都会应用当前配置，大厅每分钟和回到前台时检查新活动，进入福利中心也会重新加载。未读活动在福利入口显示红色数字，按账号在本机记录浏览状态。已领取的活动不计入未读，常驻礼包保留原有小红点。
4. 用非作者账号实测「福利 → 前往三连 → 验证并领取」，确认缺项提示、奖励入库以及重进后的领取状态。活动校验没有作者自测豁免。领取记录按 BV 号存入账号进度，随 Toy 云存档同步，当前支持 500 条历史记录。该方案沿用客户端发奖模式，跨设备同时操作没有服务端事务保证。

### 多活动展示

- 首页仅展示未领取的有效活动，最多一张主推和两条任务。左右滑动主推图或点击箭头切换。全部领完后只保留列表入口。
- `pinned: true` 置顶，组内按 `priority` 整数从大到小、再按 `startsAt` 从新到旧排序。没有置顶时优先主推未读活动。长期活动可填实际发布时间并设置 `expiresAt: 0`。
- `coverURL` 填可公开加载的 HTTPS 图片地址。留空或加载失败时主推位使用默认地图背景。
- 「全部」仅统计有效活动，分为未完成和已领取。保留已过期条目并保持启用，玩家即可在「已结束」查看。用 `/perf/activities.json?history=1` 核对含历史的列表。停用和未开始的活动均不可见。
