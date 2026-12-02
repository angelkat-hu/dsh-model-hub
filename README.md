# dsh-model-hub

给小白用的 DSH 插件：**装完就有一个能用的模型，不用自己填 Base URL / API Key / 模型名。**
所有配置（模型通道、密钥、模型清单、默认模型、额度、套餐）都从你的配置服务端下发；
侧边栏多一个「模型额度」面板，数据全部来自服务端。

## 安装（两种都行）

**A. 在 DSH 里粘链接（推荐）**

1. DSH → 侧栏 **插件** → **添加插件**
2. 输入：`github:angelkat-hu/dsh-model-hub`
3. 安装 → **立即启用** → 重启 DSH（Host 改动需要重启才生效）
4. 侧栏出现「模型额度」图标 → 打开 → 填授权码 → **保存并应用**

**B. 命令行**

```bash
dsh plugin add github:angelkat-hu/dsh-model-hub
```

> 装完**不需要**填服务端地址（已内置 `http://124.223.180.54:8790`），
> 只需要一枚授权码。升级方式：卸载后重新安装（插件管理器会提示）。

```
dsh-model-hub/
├─ index.js           Host 半边：拉取配置 → 写通道/密钥/默认模型 → 注册 /dsh-model-hub/api/*
├─ client.js          Client 半边：侧边栏图标 + 额度面板页 + 输入框额度小挂件 + 首装触发器
├─ cordis.patch.yml   装载补丁（服务端地址等配置在这里）
├─ locale/{zh,en}.json 插件管理器里显示的标题与描述
├─ icon.svg           插件图标
└─ package.json       包清单（bundle + dsh.client 声明）
```

## 开发时怎么装

```powershell
# 本地目录会以 link 方式装进 profile（改代码刷新页面即可，Host 改动需重启 DSH）
dsh plugin add file:"E:\path\to\dsh-model-hub"
```

装好后面板出现在左侧边栏（图标是一个仪表盘，在「插件」和「日程」之间）。

## 它到底做了什么

**前提：`serverBaseUrl` 必须有值。** 出厂补丁里填的是正式地址 `http://124.223.180.54:8790`；
把它置空时插件什么都不做——不联网、不写配置、不显示额度，面板停在「待激活」，一个请求都不会发出去。

1. 配好地址后，启动 2.5s 向 `serverBaseUrl` 拉 `GET /api/v1/client/bootstrap`；
   服务端起得晚就按 `startupRetries × startupRetryDelayMs`（默认 6 × 5s）重试，
   保证"打开 DSH 就自动拿到模型"，不需要用户点任何按钮。
2. 把服务端下发的通道整体写进 `@deepseek-ai/dsh-llm-pi-ai` 的 `providers`（**追加或覆盖同名通道**，
   不动你已有的其它通道）。服务端改了模型清单，下次同步就整体替换——**模型配置只认服务端**。
3. 把下发的 API Key 写进 DSH 的 credentials（配置里只留引用名 `DSH_MODEL_HUB_API_KEY`，不落明文）。
4. 模型能力默认全开：服务端没声明 `input` 就按 `["text","image"]`（能直接粘图），
   没声明 `reasoningEfforts` 就给 `off/low/medium/high/max` 五档思考深度；
   服务端显式声明 `input: ["text"]` 或 `reasoningEfforts: false` 时照办。
5. 默认模型：`switchDefaultModel: auto`（默认）时，只有当前默认模型没凭证、且新通道 `/models`
   探测通过才切；`always` 时服务端说了算（仍要求探测通过）；`false` 完全不碰。
6. 面板每 30s 拉一次 `GET /api/v1/client/quota`。
7. 每次同步成功都写一份本地缓存（默认 `$DSH_HOME/model-hub/cache.json`）。服务端没起来时用这份缓存撑住面板和挂件，
   并标注「离线 / 缓存于 xx」——不会因为连不上就整块消失。

写配置走的是 DSH 官方的 `configEditor`，所以是"正常的热更新"，不需要重启：
模型会直接出现在输入框的模型选择器里。

### 面板长什么样

**装好但还没激活（默认）**：一条中性提示「尚未绑定配置服务端，当前为待激活状态」+ 额度卡里的
「待激活」说明与「填入授权码」按钮；没有任何数字，也没有红字报错——这不是故障。

**激活之后**才有下面这些卡片：

- **额度**（主卡）：大号剩余量 + 额度进度条 + 环形仪表（已用百分比）+ 已用/今日消耗/总量/重置；
  右上角有「刷新额度」按钮；已用 ≥80% 转琥珀、≥95% 转红，一眼能看出快用完了；
- **使用记录**：单独一张卡，按时间倒序列出每次消耗（时间 / 本次消耗 / 累计已用）；
  数据来自 Host 的本地采样（后端只有 `quota.used` 累计值，没有客户端用量明细接口）；
  采样与事件按**账号 id** 存进 `~/.dsh/model-hub/usage-history.json`，
  **重启 DSH、退出登录再登录同一张卡，历史都还在**（换账号看到的是那个账号自己的历史）；
- **公告**：单独一张卡，逐条列出服务端下发的 `notices`（≤5 条，随每次刷新更新）；
- **账号**：头像、昵称、ID、套餐、状态、到期；
- **授权码**：粘卡密 → 保存并应用（可点小眼睛显隐），下面标明凭证引用名与「清除授权码（退出登录）」；
- **充值**：单独一张卡，输入充值码 → 「立即充值」；下方列出充值记录。
  授权码留在 Host，随请求以 `licenseCode` 提交给服务端，页面不接触它；重复提交由服务端保证不重复到账；
- 一行安静的页脚：激活/连通状态、服务端地址、更新时间、额度更新时间、当前模型，需要时给「恢复上次模型」。

> 使用记录、公告、充值**各自独立成卡**，不合并、不塞进额度卡。

模型通道、可用模型、自动配置详情都不在面板上——它们由服务端决定，用户不需要看。
激活后输入框下方还有一个同量级的小挂件（`● 剩余 181.7万 tokens ▬▬ 已用 9%`），点一下直接打开面板；
没有额度数据时挂件整块不渲染。

激活状态由 Host 的 `activation` 字段给出，四种取值：
`unconfigured`（没配地址，待激活）/ `pending`（配了但一次都没连通）/ `active`（正常）/ `stale`（用缓存撑着）。

额度单位跟随服务端：契约 1.1.0 起 `quota.unit` 是 **`CNY`**（人民币元，后端按微元计费），
面板按金额显示并**固定 6 位小数**（与后端微元精度一致：`0.000392 → ¥0.000392`、`50 → ¥50.000000`），不做「万/亿」压缩；
百分比按实际比例显示（`0.0008%` 不会变成 `0%`，环形仪表对非零用量至少画一小段弧）；
`unit` 是 `tokens` 这类数量时仍走「200万」压缩；不认识的单位原样显示。
连不上时按错误码分诊：401 说"授权码被拒绝"、403 说"设备数超限"、503 说"服务端还没准备好"，只有真连不上才说"连不上"。

**点「保存并应用」一定有回执**（不会点了没反应）：Host 在 `/api/token` 里返回结构化 `tokenResult`
（`saved` / `verified` / `reason` / `cleared`），面板据此在卡片里用一行字说明：

| 情况 | `reason` | 回执与后果 |
| --- | --- | --- |
| 服务端认了这枚授权码 | `activated` | 绿色「授权码已保存并生效，额度已刷新」 |
| 服务端明确拒绝（401） | `rejected` | 红色「服务端拒绝了这个授权码…」；**同时清空本机"已登录"状态、离线缓存，并摘除模型通道 + 删除网关密钥**（否则还能用残留通道继续发消息） |
| 存了，但还没绑定服务端 | `unconfigured` | 琥珀「已保存到本机，但还没绑定配置服务端…」 |
| 存了，但服务端连不上 | `unreachable` | 琥珀「已保存到本机，服务端暂时连不上…」 |
| 存不进去（如缺 credentials 服务） | — | 红色「保存失败」，不附原始错误 |
| 点「清除授权码（退出登录）」 | `cleared` | 琥珀「授权码已清除，已回到试用 / 待激活状态」，随后自动掉回匿名试用 |

## 界面不显示任何技术细节

面板是给客户看的，**任何原始错误都不上屏**。原始错误里通常带 HTTP 状态码和接口路径
（`GET /api/v1/client/quota → HTTP 401`、`unknown route /api/recharge` 这种），一律只写 Host 日志。

| 服务端情况 | 归类 | 客户看到 |
| --- | --- | --- |
| 401 / 授权码无效 | `unauthorized` | 授权码已失效，请重新填写 |
| 403 / 设备数超限 | `deviceLimit` | 可登录的设备数已满，请联系客服调整 |
| 402 / 额度不足 | `quota` | 额度已经用完，充值后再试 |
| 429 / 限流 | `rateLimit` | 操作太频繁，稍等一下再试 |
| 404 / 405 / 501 / 未实现的接口 | `unsupported` | 这个功能服务端暂未开放，请稍后再试 |
| 5xx / 网络失败 / 超时 | `notReady` / `unreachable` | 暂时连不上服务端，请稍后再试 |
| 其它 | — | 这次没成功，请稍后再试 |

配套实现：
- Host 快照里**只输出类型码** `server.failure`（`unauthorized` / `deviceLimit` / `notReady` / `unreachable` …），
  不再输出 `lastError` 原文——连浏览器调试面板里也捞不到接口路径；
- 界面侧 `friendlyError()` 再把任何漏网的原始串归类成上面几句话（客户端兜底，旧 Host 也不会漏）；
- Host 与界面版本不一致只在控制台 `console.warn`，界面不出现「重启 DSH」这类字眼。

退出登录是**两段式**（点一次变成「再点一次确认清除」），避免手滑清掉卡密。

深浅色都跟随宿主主题（颜色全部取自 `--dsw-alias-*` 设计令牌），视觉预览见
`dev/preview.png` / `dev/preview-dark.png`（由 `node dev/preview.mjs` 用真实组件渲染）。

### 关于"HMR 事务"

插件刚被装上/刚被热重载的那一刻，DSH 正处在 HMR 事务里，此时写 profile 补丁会被拒绝
（`HMR transactions cannot be nested`）。插件对此的处理是：

- 先重试 2 次；
- 仍失败就把自动配置标为"挂起"，等界面那半边（浏览器发起的同源请求，不在事务里）调用
  `POST /dsh-model-hub/api/apply` 补写一次；
- 面板里点「重新应用配置」也会立即补写。

所以正常流程是：装完 → 页面刷新 → 几秒内模型就位。装错服务端地址也不会崩，只会在面板上红字提示。

## 配置（cordis.patch.yml）

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `serverBaseUrl` | `http://124.223.180.54:8790` | 配置服务端地址（出厂值）。换部署改这一行即可。**置空 = 未绑定 → 面板「待激活」，插件不联网** |
| `allowTrial` | `false` | 是否允许**匿名**（无授权码）向服务端要试用。默认关：没有授权码就一个请求都不发，面板显示「未启用试用」，不会替用户创建试用账号 |
| `autoApply` | `true` | 拉到配置后是否自动写入本机 |
| `switchDefaultModel` | `auto` | `auto` / `always` / `false`，见上 |
| `providerId` | `modelhub` | 写进 llm-pi-ai 的通道名 |
| `apiKeyRef` | `DSH_MODEL_HUB_API_KEY` | 密钥在 credentials 里的引用名 |
| `tokenRef` | `DSH_MODEL_HUB_TOKEN` | 用户授权码在 credentials 里的引用名 |
| `routePrefix` | `/dsh-model-hub` | 面板数据接口挂载前缀 |
| `httpTimeoutMs` | `8000` | 访问服务端超时 |
| `initialSyncDelayMs` | `2500` | 启动后多久开始拉配置 |
| `startupRetries` | `6` | 启动阶段拉不到配置时的重试次数 |
| `startupRetryDelayMs` | `5000` | 每次重试的间隔 |
| `pollQuotaMs` | `0` | >0 时 Host 侧也定时刷额度（面板本身已每 30s 刷） |
| `cachePath` | `$DSH_HOME/model-hub/cache.json` | 上次同步结果的本地缓存（离线兜底） |

## 面板数据接口（Host 半边，同源，无需 CORS）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/dsh-model-hub/api/state` | 面板首屏：激活阶段 `activation`、账号 / 额度 / 通道 / 模型 / 自动配置状态（含 `server.configured`、`server.stale`、`server.cachedAt`、`activeModel`、`previousDefault`） |
| POST | `/dsh-model-hub/api/refresh` | 重新拉 bootstrap 并应用 |
| POST | `/dsh-model-hub/api/apply` | 只应用上次拉到的配置（首装补写用） |
| POST | `/dsh-model-hub/api/quota` | 只刷额度 |
| POST | `/dsh-model-hub/api/token` | `{token}` 保存授权码；`{token:""}` = 退出登录（清授权码 + 清本地登录状态 + 摘除模型通道 + 删网关密钥）。返回 `tokenResult: {saved, verified, reason, cleared}` |
| POST | `/dsh-model-hub/api/recharge` | `{rechargeCode}` 充值；Host 用本机授权码组成 `{licenseCode, rechargeCode}` 调服务端，返回 `recharge: {amount, duplicated, message}`，并立即刷新额度 |
| GET | `/dsh-model-hub/api/recharges` | 读自己的充值记录（Host 带 `Authorization: Bearer <授权码>`）；返回 `{ok, records: [...]}` |
| POST | `/dsh-model-hub/api/select` | `{provider, model}` 切换默认模型（面板「恢复上次模型」用；恢复成功后清空 `previousDefault`） |

`activeModel` 是 Host 从本机 `agent-default-model` 配置行现读的**当前实际默认模型**，
不是服务端字段——服务端下发的 `defaultModel` 只是"建议值"（`switchDefaultModel: auto` 时可能不会生效）。

浏览器不会直接连配置服务端：密钥只存在于 Host 进程里，页面只拿到额度、账号、模型名这些展示数据。

## 联调 / 自测

**这个仓库里没有后端，也不带"能连上的假后端"。** 插件默认 `serverBaseUrl: ''`，装好就是「待激活」：
不联网、不写配置、不显示任何额度。等正式服务端就绪后，把地址填进补丁配置才会开始工作。

```powershell
# 1. 跑插件自测（18 个用例：自动配置、幂等、HMR 冲突重试、离线降级、探测门禁、
#    保留用户模型、能力默认值、离线缓存、待激活）
#    夹具服务由 dev/fixture-server.mjs 在**本进程内**起在随机端口，跑完即关，不需要另开终端
node dev/plugin-harness.mjs

# 2. 跑前端渲染自测（13 个用例：槽位注册、图标、主面板四种数据形态、告警态、
#    离线缓存态、待激活态、挂件、首装触发器）
node dev/client-render-check.mjs

# 3. 出前端视觉预览（真实组件渲染成静态 HTML，亮/暗各一份，浏览器直接打开）
node dev/preview.mjs                     # dev/preview.html
$env:ONLY='light'; node dev/preview.mjs  # dev/preview-light.html
$env:ONLY='dark';  node dev/preview.mjs  # dev/preview-dark.html
```

`dev/plugin-harness.mjs` 用一个假 ctx 直接 `plugin.apply()`，不依赖 DSH 宿主；
`dev/client-render-check.mjs` 用假 React 展开组件树，不依赖浏览器；
`dev/preview.mjs` 用假 React + 序列化器把真实组件树输出成 HTML（连设计令牌都按宿主当前版本抄了一份）。
改哪半边就先跑哪个。

> ⚠️ 自测会写缓存。`dev/plugin-harness.mjs` 已把 `cachePath` 指到临时目录，
> 不会动你 `$DSH_HOME/model-hub/cache.json` 里的真实面板数据；自己写脚本调 `plugin.apply()` 时请照做。

## 改前端

看仓库根目录的 `前端修改指南.md`：文件地图、设计令牌表、数据 JSON 样例、四种典型改法、硬约束、预览步骤。
一句话原则：**只动 `client.js`，颜色只用 `--dsw-alias-*`，每个可见组件自己渲染 `<Styles/>`。**

## 服务端（由其他同学实现，不在本仓库）

- 接口契约：`server/接口契约.md`
- 交给对方搭服务端用的系统提示词：`server/服务端搭建系统提示词.md`
- 自测夹具（**不是实现**，只是让自测有个应答对象）：`dev/fixture-server.mjs`

## 已知边界

- 需要 profile 里挂载 `@deepseek-ai/dsh-llm-pi-ai`（默认组合自带）与 `configEditor`；缺任何一个只会在面板上提示，不会崩。
- 服务端的 `/v1/chat/completions` 必须支持 SSE 流式，否则对话会失败（插件只负责把通道配对，不代理请求）。
- 面板里的额度单位由服务端给（`tokens` / `次` / `积分`），插件只做展示。

## 国内下载站（免 GitHub）

小白用户不必翻墙装 GitHub，直接粘这个链接：

`
http://124.223.180.54:18790/releases/dsh-model-hub-latest.tar.gz
`

或 Git 方式：

`
git+http://124.223.180.54:18790/dsh-model-hub.git#main
`

下载首页（含说明）：<http://124.223.180.54:18790/>
发布新版本：pwsh dev/deploy.ps1 -Target root@124.223.180.54（见仓库 dev/deploy.ps1）