# 视频三连活动运维手册

[工程手册](README.md) · [网关运维](OPERATIONS.md) · [玩家存档](STORAGE-AND-MAIL.md)

## 选择活动方式

默认使用 `verification: "toy"`，省略此字段也会执行下方的 SDK 核验流程。核验失败时不会自动切换成自行确认。

**玩家自行确认**仅适用于明确标注的支持活动。参考[原作者视频草稿](../../ops/video-activities.original-author.draft.json)。将单条配置合并到完整活动列表，保留 `verification: "self"`。玩家点击「我已三连，领取」后按自报发奖，允许未实际互动的玩家领取。不会查询或写入平台三连状态，也不能当作互动统计。每个 BV 共用一条领取记录，不能通过修改模式重复领取。

先升级所有网关及客户端，再启用该条。新网关仅在 `/perf/activities.json?self=1` 返回自报活动，历史列表追加 `&history=1`。检查旧请求中没有该活动，确认新端能打开对应视频、领取并同步云存档。旧网关会忽略模式，不能提前投放。无需给第三方视频挂入口。

## 在线调整活动文案

网关与客户端均支持文案配置后，在活动文件中找到目标 BV，保留原有领取方式、奖励和时间，只调整该条的 `title` 或 `copy`。示例见[原作者活动](../../ops/video-activities.original-author.draft.json)。配置使用纯文本，修改后按下文预检并同步各网关，重新打开福利中心即可读取。不要用草稿覆盖完整活动文件。

| 字段 | 作用 | 字符上限 |
| --- | --- | --- |
| `copy.label` | 卡片标签，空字符串隐藏，第三方默认隐藏 | 12 |
| `copy.lobbyLabel` | 大厅推荐位小标题，空字符串隐藏，保留红点 | 12 |
| `copy.description` | 卡片奖励下的说明，默认不显示 | 48 |
| `copy.go`、`copy.claim`、`copy.auth` | 前往、领取、授权按钮，空白使用默认文字 | 各 12 |
| `copy.afterVisit` | 成功跳转后的提示，空字符串不提示 | 48 |

超长、换行或类型不正确的字段会单独回退。按钮用语应与实际操作一致。活动结束、已领取和错误提示由客户端按真实状态显示。更改文案不会重置已读或已领取记录。

## SDK 核验活动发布前先确认三件事

1. **平台绑定**。给视频挂上《随时随地CS》的 Toy 入口。定时稿件绑定成功后，仍要等视频公开才能完成普通玩家验收。
2. **活动上架**。九图网关按活动文件和服务器时间决定玩家能看到、能领取哪些任务。仅绑定视频不会自动创建活动。
3. **三连验收**。领取时必须由 Toy SDK 核验当前账号对指定 BV 的互动。打开过视频、看过活动、其他视频已三连都不能作为领取凭据。

首次发布前，确认玩家正在使用的 Toy 版本已包含[活动界面](../../client/video-activities.js)和[领取逻辑](../../client/toy-cloud-progress.js)，各网关已提供活动接口。只有这些功能均已上线后，后续新增同类活动才可以只更新配置。

## 一、核对 Toy 和视频

在已登录作者账号的终端执行以下只读命令。先核对作品名称和 ID，再查目标 BV。

```sh
toy mylist --json
toy video list 60036873452544 --json
```

本期示例为 [BV17zyPzMEiy](https://www.bilibili.com/video/BV17zyPzMEiy/)，已回查到绑定记录。以后换视频时，若确认未绑定且要挂入口，替换下方 BV 后执行。绑定会立即改变平台关联，遇到已绑定其他作品的提示先核对归属。

```sh
toy video bind BV17zyPzMEiy --toy 60036873452544 --json
toy video list 60036873452544 --json
```

定时发布以创作中心显示的完整年月日、时间和时区为准。不要从上传时间或绑定列表的时间字段推算公开时间。视频延迟发布时，应同步推迟活动或先停用。

## 二、准备完整配置

从网关当前生效的完整文件复制候选版本。首次配置可从[停用示例](../../ops/video-activities.example.json)开始。下方是本期单条草稿，将对象加入现有 `activities` 数组，保留其他活动。创作中心定时发布为北京时间 2026 年 12 月 13 日 07:30。草稿保持停用，待网关和客户端就绪后再开启。**开始时间为 0 时一旦启用就会立即开放。**

```json
{
  "enabled": false,
  "bvid": "BV17zyPzMEiy",
  "title": "开箱工坊上线 · 三连领 6 箱",
  "pinned": true,
  "priority": 0,
  "coverURL": "",
  "startsAt": 1797118200000,
  "expiresAt": 0,
  "rewards": [
    { "type": "case", "caseId": "case_pioneer_sport", "quantity": 3 },
    { "type": "case", "caseId": "case_tactical_spec", "quantity": 3 },
    { "type": "xp", "amount": 500 }
  ]
}
```

| 字段 | 规则 |
| --- | --- |
| `bvid`、`title` | BV 号区分大小写，全文件唯一，含停用条目。标题 1 至 80 个字符，建议用短标题 |
| `enabled` | 仅布尔值 `true` 上架。写成字符串会导致活动不可见 |
| `startsAt`、`expiresAt` | Unix 毫秒时间戳。开始时刻可领，截止时刻起不可领。0 表示该端不限时 |
| `pinned`、`priority` | 先置顶，再按整数优先级和开始时间从高到低排序，同序按数组顺序。未置顶时优先主推未读活动 |
| `coverURL` | 可公开访问的 HTTPS 图片，不含用户名或密码。留空或加载失败使用默认背景 |
| `rewards` | 1 至 8 项。武器箱填 [caseId](../../shared/cases.js) 和数量 1 至 999，经验填 amount 1 至 500000，皮肤填 [skinId](../../shared/skins.js)。使用整数，已有皮肤去重 |

北京时间转换示例仅演示格式。先替换成创作中心确认的日期，再将输出毫秒数填入 `startsAt`。长期有效用 `expiresAt: 0`。确认无误后将候选文件中的目标条目设为 `enabled: true`。

```sh
node -e "console.log(Date.parse('2030-01-01T07:30:00+08:00'))"
```

## 三、离线预检

在项目根目录运行。将第一行路径换成**合并后的完整候选文件**，第二行换成目标 BV。下例默认检查仓库内的停用示例。脚本只读，模拟到点和截止，不改变机器时钟。

```sh
export ACTIVITY_FILE=ops/video-activities.example.json
export ACTIVITY_BVID=BV1ia1KzyEXy
node --input-type=module <<'JS'
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { readVideoActivities } from './server/video-activities.js';
const { ACTIVITY_FILE: file, ACTIVITY_BVID: id } = process.env;
const { activities } = JSON.parse(fs.readFileSync(file, 'utf8'));
const task = activities.find(a => a.bvid === id);
assert.ok(task, '候选文件缺少目标 BV');
for (const a of activities) assert.equal(typeof a.enabled, 'boolean', a.bvid);
const visible = time => readVideoActivities(file, time).some(a => a.bvid === id);
const start = task.startsAt ?? 0;
if (start) assert.equal(visible(start - 1), false);
assert.equal(visible(start), task.enabled);
if (task.expiresAt) assert.equal(visible(task.expiresAt), false);
const bj = t => new Date(t).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai'});
console.log({id, enabled:task.enabled, visibleNow:visible(Date.now()),
  start:start ? bj(start) : '启用即开放',
  end:task.expiresAt ? bj(task.expiresAt) : '长期', rewards:task.rewards});
JS
```

预检成功后仍要人工核对启用状态、日期和奖励。停用草稿也能通过格式检查。修改校验或发奖代码时，另跑以下回归测试。

```sh
node --test tests/video-activities.mjs tests/toy-progression.mjs
```

## 四、发布到网关

### 独立活动服务

若 Nginx 将 `/perf/activities.json` 精确转至[独立活动服务](../../ops/activity-gateway.mjs)，应核对实际处理请求的服务进程及其 `PERF_ACTIVITY_CONFIG`。多个入口可能共用一个进程。更新前备份原文件，原子替换时确保服务账号可读。只更新配置文件无需重启。回滚时先核对代理配置差异，避免覆盖后续修改；切回对战网关前确认它已支持活动接口。

### 发布步骤

1. 逐台确认九图网关进程的 `PERF_ACTIVITY_CONFIG` 指向哪个绝对路径。未设置时接口返回空列表。首次添加或改变环境变量时，按[运维说明](OPERATIONS.md)使进程加载新环境。
2. 备份各节点原文件并核对差异。若各节点内容不同，先查清最新版本。将通过预检的完整候选文件放在目标文件同一目录，确认服务账号可读，再原子重命名替换。逐台核对文件校验和。路径不变时，网关每次请求重新读取文件，无需重启。
3. 对玩家入口和每个可能接收请求的网关分别执行下方请求。将示例域名换成实际网关地址。检查 HTTP 状态、`ok`、`now`、目标 BV、奖励和其他在办活动。若返回异常，停止继续分发并回滚已改节点。

```sh
GATEWAY=https://gateway.example.com
curl -fsS "$GATEWAY/perf/activities.json"
curl -fsS "$GATEWAY/perf/activities.json?history=1"
```

| 目标活动状态 | 默认接口 | 含历史接口 |
| --- | --- | --- |
| 停用或尚未开始 | 无 | 无 |
| 已启用且在有效期内 | 有 | 有 |
| 已启用且到期 | 无 | 有 |

大厅启动、回到前台和每分钟检查新活动，进入福利中心也会重新加载。首页最多展示三条未领活动。新 BV 触发红点，浏览记录按账号保存在本机，已领活动不计未读。红点消失只表示已浏览或已领，不能据此判断是否发奖。

## 五、Toy SDK 校验与真机验收

玩家在 B 站 Toy 内登录授权，点「前往三连」后回到福利页点「验证并领取」。[身份模块](../../scripts/maps/mode-ui/toy-identity.js)按活动 BV 调用 SDK。

```js
// 活动领取入口
identity.checkAuthorTriple({ bvid: task.bvid, allowAuthor: false })
// 身份模块内部实际查询
sdk.getVideoUserActions({ videos: [{ bvid: targetBvid }] })
```

领取代码要求校验成功、返回 BV 完全匹配，且 SDK 明确标记已三连或同一条记录的点赞、投币、收藏全部成立。活动关闭作者自测豁免。即使常驻礼包已解锁，仍要逐个视频校验。

用非作者测试账号逐项记录结果。真实成功领取会占用该账号本期资格。

| 操作 | 预期 |
| --- | --- |
| 未授权、容器不支持或视频尚不可访问 | 提示授权或核验失败，不发奖 |
| 只完成其他视频的三连 | 目标活动不可领取 |
| 指定视频只点赞、收藏 | 提示缺投币，库存不变 |
| 完成指定视频三连再领取 | 本期两种箱子各增加 3 个，发放 500 经验。若触发升级，另核对升级赠箱 |
| 连点领取、退出重进、云同步后换设备 | 同一账号同一 BV 显示已领取，不重复发放 |
| 验证中切换账号、活动过期或奖励变动 | 中止领取，重新加载后核对 |

领取前会读取云存档、重新请求默认活动列表、比较奖励并复核账号。领取后写入 `claimedVideoIds` 并同步云端。当前最多保存 500 条，修改标题、下架重开同一 BV 都不会重置资格。当前发奖在客户端完成，跨设备同时领取没有服务端事务保证。

## 六、排障和回滚

| 现象 | 操作 |
| --- | --- |
| 503 或整批活动消失 | 检查路径、读权限、JSON、重复 BV 和奖励 ID。停用条目也参与校验，任一条无效都可能影响全表 |
| 429 或请求失败 | 等待后重试，核对网关限流和网络，避免高频刷新 |
| 接口正常但看不到入口 | 核对客户端版本、账号已领记录、网关时间、各节点文件和活动开关 |
| SDK 核验失败 | 确认视频已公开、绑定正确、账号已授权、容器支持接口。用非作者账号重试，不要绕过验证直接发奖 |
| 提示已在本机领取 | 保留本地存档，在原设备同步后复核云端状态，避免重复补发 |
| 需要紧急撤下 | 仅将目标条目设为 false，预检后同步所有网关。正常结束且要留历史时保留启用并设置有效截止时间 |
| 更新导致其他活动异常 | 恢复各节点备份，复查两个接口。回滚配置不会撤销已发奖励，也不会解除平台绑定 |

发布记录保留 BV、北京时间起止、奖励、配置校验和、各网关结果、Toy 版本、真机验收结果及备份位置。不要记录登录凭据或完整玩家存档。
