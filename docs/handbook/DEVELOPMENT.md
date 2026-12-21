# 随时随地CS · 开发与构建

[工程手册](README.md) · [本地使用说明](../../本地使用说明.md) · [更新记录](../../CHANGELOG.md)

## 开发与测试

在项目根目录运行命令。首次安装和素材准备见[本地使用说明](../../本地使用说明.md)。完整的命令定义见 [package.json](../../package.json)。

| 目的 | 命令 | 检查结果 |
| --- | --- | --- |
| 联调九图大厅与房间 | `npm run play` | 打开 [九图大厅](http://127.0.0.1:3240/perf/)，检查选图、建房和加入 |
| 单独调试前端 | `npm run dev` | Vite 使用端口 `5178`，九图网关需单独启动 |
| 更新网页构建 | `npm run build` | 生成素材清单和 `dist/`，确认存在 `dist/private.html` |
| 运行单项回归 | `node --test tests/mail-and-password.mjs` | 按需替换测试文件，查看失败断言 |
| 运行主项目测试 | `npm test` | 分别记录通过、失败和跳过数，检查跳过原因 |
| 检查逻辑服资源边界 | `npm run logic:check` | 查看服务端运行集是否混入客户端资源 |

## 修改前先看这些约定

- **大厅弹窗**　[弹窗入口](../../client/lobby-hub.js)按需加载模块。新增样式沿用 `?inline` 导入，并加入 `#lobbyHubInlineStyles`。在大厅和局内分别打开一次，检查样式是否都生效。
- **房间目录**　未加密房间省略 `locked`，加密房间返回 `locked: true`。跨节点加入时同时检查外观预检 `roomCosmetics` 和 `join`。房间密码只在当前会话临时保存，避免写入邀请链接。参见[大厅测试](../../tests/global-room-directory.mjs)与[网关测试](../../tests/performance-room-directory.mjs)。
- **成长和奖励**　让界面共用 [evaluateRequirement](../../shared/progression.js)。回归时同时检查领取、装备、刷新和跨设备合并，具体字段见[玩家存档与邮箱](STORAGE-AND-MAIL.md)。
- **本地偏好**　[持久化模块](../../client/persistence.js)会维护 `.backup`。在测试账号中模拟首次使用时，用模块的删除方法同时清除主键和备份键。

## Toy 静态包与 CDN

[构建脚本](../../scripts/build-toy-and-cdn.mjs)读取 `dist/`、`public/assets/` 和九图资源。每次执行会重建下表中的两个输出目录。用实际环境地址替换示例域名后构建。

```sh
npm run build
node scripts/build-toy-and-cdn.mjs \
  --game-origin=https://game.example.com \
  --cdn-base=https://cdn.example.com \
  --toy-limit-mb=148
```

| 输出目录 | 内容与检查方法 |
| --- | --- |
| `artifacts/deploy/toy-package/` | 大厅、战局、带哈希的配置文件和内置素材。查看输出的 `toyPackage.bundledMaps` 和 `hashedShellFiles`。 |
| `artifacts/deploy/cdn-bundle/` | 地图、媒体原件、按需枪模与预压缩副本。`UPLOAD-GUIDE.md` 记录本次构建体积和检查步骤。 |
| `artifacts/deploy/cdn-cache.conf` | 同批生成的 Nginx 缓存规则，保留在站点目录外。每次更新资源时同步替换。 |

`--growth` 和 `--balanced` 的 Zstd 构建会给包外枪模生成独立地址，`cdnBundle.delivery` 记录文件数、原始与优化体积。Toy 配置中 `cdnGunMeta` 按模型原路径记录压缩后的长度与 SHA-256。每次尝试加入皮肤时都重算该索引的 ZIP 占用。所有模式都校验九张地图的 `.mgp`、`.p8b` 和 `.vidx`，生成地图及旧枪模的 gzip 副本。打包完成后按[镜像部署步骤](OPERATIONS.md)检查文件和 HTTP 响应。

[发行声明生成脚本](../../scripts/release-notices.mjs)从项目许可证、第三方声明、依赖包和本地许可原文生成 `dist/NOTICE.txt`。网页构建还会保留独立的 `LICENSE.md` 和 `THIRD-PARTY-NOTICES.md`。Toy 和 CDN 构建会在清理旧目录前校验三份文件，并分别复制到包根目录。更换库、字体或素材时同步核对版权人和许可版本，更新 [第三方声明](../../THIRD-PARTY-NOTICES.md) 及脚本的条目。验收时在「设置 → 版权与许可」展开 MIT 和第三方说明，确认手机上可以滚动查看全文。

`--game-origins` 可指定按优先级排列的多个入口，使用逗号分隔。地址和资源映射在打包时写入带哈希的配置文件，修改参数后重新构建。

**标准模式的目录体积上限为 148,000,000 字节。** 以打包报告的 `toyPackage.sizeBytes` 为准。可以通过 `--toy-limit-mb` 降低预算。脚本先打包成长系统的全部原厂枪、双方默认刀、配套动画、装备和默认角色，再选择地图及可选外观。缺少必需文件或最终清单超出预算时构建失败。更新武器后运行 `node --test tests/toy-required.test.mjs`，并在禁用外部下载的环境中验证模型加载。

**皮肤优先模式** 在上面的构建命令中添加 `--max-skins`，使用支持 Zstd 的 Node 和 gltfpack。上传文件为 `artifacts/deploy/toy-skins.zip`，请直接使用生成的 ZIP，重新压缩可能改变大小。目录 `toy-skins/` 用于本地验收，保留原有标准包 `toy-package/`，两种模式均会重建 CDN 镜像目录。

此模式用 `toyPackage.zipBytes` 检查 146,500,000 字节的 ZIP 预算。该值是依据预览上传记录选择的本地目标。解压后的 `sizeBytes` 单独记录。`--toy-limit-mb` 控制基础资源和地图的选材，推荐保留默认值。优先保留基础装备、手套和七张热门地图，可选角色与音乐由 CDN 提供。枪械皮肤按 ZIP 增量从小到大选取，每轮重新核算清单及 HTML 的压缩体积。在不减少数量的情况下优先选入野牛和原有优先队列里的皮肤。

**角色与音乐均衡模式** 使用 `--balanced`，生成 `artifacts/deploy/toy-balanced.zip`。依赖标准打包工具、macOS 的 afconvert 和开发依赖 sharp。启用后，枪械和角色 GLB 内较大的 WebP 在打包时按最长边 768、质量 78 重新编码，仅采用更小的结果。几何和动画字节保留，原始素材与 CDN 镜像不使用该降采样。近距离检查枪身文字、袖口和角色面部时需留意细节变化。

脚本保留 `scripts/toy-balanced-skins.json` 的 59 款皮肤，先加入所有角色和手臂、每套音乐盒的 MVP 和行动开始以及两套常用音乐盒的额外对局片段，再选择更多皮肤。按 146,500,000 字节的 ZIP 预算验收。发布前需要用真机检查音乐播放、切换角色和检视武器。

**成长优先模式** 使用 `--growth`，生成 `artifacts/deploy/toy-growth.zip`。沿用均衡模式的地图、角色、音乐和 ZIP 预算，枪械内嵌大贴图最长边改为 576。按实际解锁表选择前两档武器成长、关注和三连的枪皮、前五级奖励箱的军规级枪皮和野牛全系列。剩余空间优先选择较早发放的箱子中的低稀有度皮肤，同档参考前五级累计开出概率。此估算只计升级赠箱，不包含商店、局后掉落与限时活动。原均衡包的 59 款锁定清单只适用于 `--balanced`。验证时运行 `node --test tests/toy-growth.test.mjs`，并在真机检视原厂枪和成长皮肤的纹理。

成长优先包还会预留关注和三连奖励刀具的模型与配套动画。若最后一款可选箱子枪皮的空间加上余量足够容纳两款同档小皮肤，打包时会优先保留这两款，并重新计算清单和网页的压缩体积。移出包的枪皮仍由 CDN 按需提供。

## 验收与记录

完成一批改动就验证并提交，打包前核对 `git status --short --branch` 和 `git rev-parse HEAD`。切换提交后重新构建网页。Toy 打包输出的 `packagingCheckout` 记录**打包时**的提交号、是否有本地修改、领先本机跟踪分支的提交数；不会自动提交或推送，也不能证明已有的 `dist/` 对应该提交。同步后用 `git ls-remote origin refs/heads/main` 核对远端主线，并在提审记录中关联 Toy 版本号和提交号。

1. 运行相关测试并构建。桌面和移动端各检查一次大厅加载、在线建房、本地练习、触控布局和邮箱领取。使用第二个客户端验证密码房及错误密码重试。
2. 在预览环境检查内置资源和 CDN 资源，确认地图、外观和音频都能加载。前端、静态资源和服务端分别记录版本，见[运维说明](OPERATIONS.md)。
3. 在[更新记录](../../CHANGELOG.md)写明玩家能看到的变化、受影响的入口和实际验证结果。预览、提审和上线分开记录。

[回归工作流](../../.github/workflows/gameplay-regressions.yml)会检查指定源码和资源路径发生变化时是否同步修改了 `CHANGELOG.md`，并查找以 `## <package.json 中的版本号>` 开头的二级标题。保留已有版本的测试结果和发布日期。
