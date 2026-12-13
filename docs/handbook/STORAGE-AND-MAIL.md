# 随时随地CS · 玩家存档与邮箱

[工程手册](README.md) · [系统设计](DESIGN.md) · [运维说明](OPERATIONS.md)

## 数据放在哪里

| 位置 | 数据与用途 | 相关实现 |
| --- | --- | --- |
| Toy 云存档 | 登录玩家的成长、已解锁外观、库存、邮件状态、装备和个人设置，支持跨设备同步 | [同步管理](../../client/toy-cloud-progress.js) |
| `localStorage` | 本机进度、偏好、装备和邮件正文缓存。由偏好模块写入的键另有 `.backup` 备份 | [偏好模块](../../client/persistence.js) · [邮箱界面](../../client/mail-menu.js) |
| `sessionStorage` | 当前标签页的加入票据、房间密码和短期重连信息 | [大厅交互](../../scripts/maps/mode-ui/screen.js) |
| 浏览器 Cache API | 下载过的地图资源，便于下次复用 | [地图下载](../../client/private-map-download.js) |
| 服务端邮件配置 | 正文、时间窗口、受众和附件定义 | [邮件存储](../../server/mail-store.js) · [配置示例](../../ops/mail-announcements.example.json) |

## 云存档键与容量

[编解码器](../../shared/toy-cloud-codec.js)当前按 128 个键、每个值最多 1,024 个 UTF-8 字节校验。自动分片以 960 字节为目标，留出编码空间。实际占用可用 `measureToyCloudUsage()` 检查。以下 `*` 表示同类键的后缀。

| 键名 | 对应内容 |
| --- | --- |
| `cs2_core`、`cs2_wk_*` | 生涯统计、奖励经验、互动标记和专精进度 |
| `cs2_gs_*`、`cs2_ga_*`、`cs2_glv` | 已获皮肤、探员和手套 |
| `cs2_econ`、`cs2_hist` | 军需点、武器箱库存和近期掉落记录 |
| `cs2_mr_*`、`cs2_mc_*`、`cs2_ci_*` | 已读、已领和自定义物品 |
| `cs2_lo_meta`、`cs2_lo_s*` | 携带方案和皮肤选择 |
| `cs2_cfg_*` | 画面、音频、键位、触屏参数和多指布局 |

## 跨设备同步

1. `loadFromCloud()` 读取玩家快照，兼容旧键 `cs_prog_v1` 和 `cs_loadout_v1`。非 Toy 环境或缺少云存档接口时使用本地进度。
2. [mergeProgress](../../shared/progression.js)合并成长数据。累计统计取较大值，已解锁物品和邮件记录去重合并。装备与设置依据各自的更新时间恢复。
3. 军需点和武器箱会被消耗。合并时根据累计开箱、消费和获得点数选择主记录，评分相同时比较更新时间。仅在累计开箱数和消费点数都相同时，逐类保留较大的箱子数量。
4. `flushCloud()` 比较上一次快照，只写有变化的键。写入成功后再清理废弃分片和已迁移的旧键。收到 `307044` 时进入冷却并退避重试。

## 邮件与奖励

[邮件服务](../../server/mail-store.js)按受众和时间窗口筛选邮件。客户端从 `/perf/mail.json` 读取正文，使用 `cs.mail.cache.v1` 缓存。定向名单 `targetUids` 留在服务端。

- 纯公告在阅读后消除红点。含附件的邮件在领取后消除红点，领取状态按 `mail.id` 去重。重新发放一批奖励时使用新的邮件 ID。
- 邮件下架会改变可见列表。已领取的奖励由玩家存档单独保存，排查时分别核对邮件状态和库存。
- 新奖励类型要同步检查[奖励校验与发放](../../shared/rewards.js)、[界面展示](../../client/mail-menu.js)及存档往返结果。

相关回归包括[容量与迁移](../../tests/toy-cloud-quota.mjs)、[成长与同步](../../tests/toy-progression.mjs)和[邮件与密码房](../../tests/mail-and-password.mjs)。
