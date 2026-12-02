# 值观架构约束

产品方向以 PRODUCT.md 1.0.1 为准，见 [RFC-0002](docs/product/rfc/RFC-0002-purchase-council.md)。[ADR-0009](docs/adr/ADR-0009-llm-purchase-discussion.md) 允许购买讨论在全文预览并确认后向模型发送收入绝对值。该路径已由 Hono 服务接入。

首页是「讨论这笔购买」，收入看板位于资料页。讨论载荷与一句话解析均限于用户主动发起的操作。

## 当前实现

- React + TypeScript + Vite 单页应用，入口为 `IncomeApp`：先进入讨论这笔购买，收入看板在收入资料页，购买计算和收藏仍可打开。讨论与一句话解析由 `server/` 里的 Hono 服务转发。Bun 管理依赖并运行开发、检查和构建工具。工具版本与配置以 `package.json`、`bunfig.toml` 和 `bun.lock` 为准，命令见 `README.md`。
- 收入基础资料及用户主动收藏保存在浏览器 `localStorage` 的版本化文档中；读写使用 revision 与 Web Locks 检查并发，支持手动备份、恢复、删除和清空。收入看板与本地操作不自动调用外部服务；不引入账户、云端同步或行为上报。
- 收入计算按选定时区、周作息和特殊日期计算当月计划工作秒数；今日、本月与每秒速率均为 `estimated`，不代表实际出勤、到账或资产增长。日历购买快照使用 @2 格式；旧 @1 文件保持原含义，不自动转换或导入。
- 未完成的购买讨论和旧购买草稿只存在浏览器内存；刷新后可以消失，页面会说明。完成后的讨论写入单独的本地存储键。用户确认后，浏览器把这一次载荷发给本机 Hono 服务，由它转发到 DeepSeek；服务不记录正文，密钥只在服务端环境变量。
- 购买金额按 CNY 精确分与有理数计算。收入看板进入购买时默认使用当月日历工作时间；用户可主动选择原平均作息或直接月工时作为单次覆盖，作息推导保持 `estimated`。购买工作台以工作时间等价为主要结果，每小时收入为补充；开启余量后才收集相应信息，可计算的未来余量结果为 `forecast`。
- 输入变化使购买结果和导出失效，并清除旧决定、理由和 `reviewCondition`；价值期待独立保留。用户主动下载 @2 或收藏结果；收藏保留当时输入和计算口径，不按后续资料改写。购买影响只在导出中保留，不重复计算固定支出。

## 模块与依赖

箭头表示模块间的主要调用或导入。逐文件依赖图由 `bun scripts/check-architecture.mjs --graph` 从源码语法树生成，包含类型引用、重导出和字面量动态导入。

```mermaid
flowchart TD
    Root["main.tsx → IncomeApp"] --> Pages["讨论、收入资料、手动购买与收藏"]
    Pages --> UI["components/ui · app.css"]
    Pages --> Income["income · calculation · work-schedule"]
    Pages --> Facts["fact-card · personas · categories"]
    Facts --> Income
    Pages --> Rounds["use-discussion-rounds"]
    Rounds --> Payload["discussion-payload · model-output · speech-check"]
    Payload --> Facts
    Rounds --> Client["discussion-client"]
    Client -->|同源 HTTP| API["server/app"]
    Client --> Payload
    API --> Payload
    Provider --> Payload
    API --> Provider["server/deepseek"]
    Provider -->|按需请求| Remote["模型服务商"]
    Pages --> Backup["portable-backup"]
    Backup --> Stores["local-data · discussion-store"]
    Pages --> Stores
    Stores --> Lock["local-storage · Web Locks 和版本检查"]
    Stores --> Snapshot["purchase-snapshot 或冻结的事实卡"]
    Snapshot --> Income
```

### 修改一个概念从哪里开始

| 概念 | 权威入口与状态所有者 | 主要调用方与验证 |
| --- | --- | --- |
| 金额、证据、五项购买计算 | `calculation.ts` 解析精确分与有理数，`calculateDecision` 给出依据和不足原因。手工确认逐字段保留约数的规则在 `purchase-evidence.ts` | 手动工作台、快照重放和事实卡。见 calculation、purchase-evidence、purchase-snapshot 测试 |
| 作息和收入日历 | `work-schedule.ts` 定义作息形状和时段；`income.ts` 校验资料、计算指定时区的计划工作时间。月区间缓存仅存在内存，按作息与月份复用，工资和当前时点仍逐次计算 | 看板、按月试算、快照校验和事实卡。见 income、income-motion 测试 |
| 资料、草稿与时钟 | `IncomeApp` 管理页面、已读版本和未保存的临时资料。资料编辑草稿由设置页使用，`IncomeProfileForm` 呈现作息与局部设置；`useIncomeClock` 更新时点，`IncomeDashboard` 持有暂停帧与动效状态 | 首次设置、资料保存、冲突重载和收藏再试算。见 income-session、income-app 测试 |
| 用户决定、购买快照 | `purchase-decision.ts` 定义五种决定及其文案。`purchase-snapshot.ts` 负责序列化、重放及校验两个版本共用的购买字段，只有 @2 带日历上下文 | 手动购买、讨论和收藏；不同页面的“尚未选择”为空态文案 |
| 事实卡与模型措辞 | `fact-card.ts` 根据已确认输入生成事实与引用清单；`FACT_FIELDS` 定义字段的顺序与必选性。`speech-check.ts` 标出不可引用的句子，`model-output.ts` 校验供应商结果 | 讨论页展示、正向外发投影、服务输入校验和历史详情。见 purchase-discussion、discussion-server 测试 |
| 人物、讨论与重试 | `personas.ts` 管人物契约，`categories.ts` 管类别建议；`DiscussionPage` 持有购买与人物草稿。`useDiscussionRounds` 持有已确认轮次、回应来源和取消信号，`discussion-payload.ts` 构造预览与消息 | 首发、重试、改输入、页面离开与返回；自动保存调度及删除闸门见 discussion-autosave、discussion-page-save 测试 |
| 本地数据和备份 | `local-data.ts` 拥有收入及收藏键，`discussion-store.ts` 拥有人物及讨论键。`portable-backup.ts` 协调跨键导出、恢复及清空；单键写入与跨键操作共用 `local-storage.ts` 的锁名、版本与损坏原文检查 | 页面以操作结果呈现冲突、不可用、配额或回滚失败。@1 只替换资料，@2 可恢复两份文档。见 local-data 测试 |
| UI、主题与下载 | `components/ui` 提供项目控件，`src/styles/app.css` 定义 token 和 Tailwind 映射；使用约定见 DESIGN.md。`download.ts` 负责浏览器下载，不解释业务数据 | 讨论表单与收入、购买页面共用；保留系统日期/时间与下拉交互 |
| HTTP、运行配置与错误 | `server/main.ts` 绑定地址、读取环境并提供静态资源。`server/app.ts` 校验 Host、Origin、请求体和路由；`server/deepseek.ts` 负责服务商配置、超时、模型校验和无正文的失败分类 | `discussion-client.ts` 连接本机接口。配置名称及启动方式见 README。应用无账号、会话鉴权、数据库或遥测 |
| 构建与实验 | Bun 锁文件、Vite、TypeScript、Vitest 管生产应用。Vite preview 与本机服务共用 `server/static-headers.ts`；Python 的依赖锁、Jev 样例和离线自检服务于历史实验 | CI 对应用执行 `bun run check`，另行运行 Python 单测与样例自检；Docker 从 Bun 构建产物提供静态页面 |

### 自动约束

`bun run check:architecture` 先用无 DOM、无 Node 全局声明的 TypeScript 配置检查领域计算与契约，再校验源码的依赖方向和循环。四个实际使用浏览器存储、文件或 Web Locks 的适配器在 `tsconfig.core.json` 显式列出。服务可以复用纯领域契约；浏览器通过同源 HTTP 调用服务。共享控件只依赖控件、样式或通用 UI 基础设施。新增模块沿用这些方向即可与其他功能独立开发。

行为兼容由真实入口测试约束。存储格式、确定性计算和外发投影分别有契约用例；浏览器故障路径使用合成数据，服务测试注入模拟传输。治理批次、决策取舍和待确认事项见[进度与任务池](docs/engineering/architecture-progress.md)。

## 收入看板实现边界

- 收入资料页提供收入动态看板。首次默认双休、工作日 09:00–12:00 与 13:00–18:00；用户填写到手月收入并主动保存后，同一浏览器可恢复基础资料。默认作息及其派生结果始终是 estimated。首页是讨论这笔购买。
- 看板按所选时区将当月收入分摊到当月计划工作区间，今日/本月累计在访问或恢复时按当前时间重算；不累计实际出勤、资产或到账，也不依赖逐秒写入持久化数据。
- 按 ADR-0008 保存在单个本地资料文档中的范围仍是基础资料和主动收藏。讨论记录另用存储键。导出使用 `zhiguan-local-backup@2` 外壳，内含原来的资料文档；旧 `@1` 备份仍可导入。清空资料时讨论记录一并删除。讨论页单独的全部清除不删除收入资料。
- 从看板进入购买时，默认继承当月日历工作时间。用户可以明确选择将原有平均作息或直接月工时仅作为该次购买比较的覆盖口径；展示并快照所选依据，不改写长期资料，不静默切换口径。
- 新日历购买快照为 `zhiguan-purchase-decision@2`；旧 `zhiguan-purchase-decision@1` 继续保留原含义，不推断日历资料、不自动转换或导入。新功能不增加账户、跨设备同步或行为上报。

收入看板、本地资料、备份恢复与购买快照已接入代码，自动检查和合成数据下的浏览器主路径均已通过。真实用户体验、回滚演练及正式发布仍待验证。

## 必须保持

- 输入不完整、冲突或无效时局部降级为 insufficient-data，不填零、旧值或猜测。
- 保留 actual、user-confirmed、estimated、forecast 和 insufficient-data 的产品语义；直接填写或对话识别的输入在摘要经用户整体确认前不得视作已确认；约数依据与字段绑定，整体确认、切换入口或统一估算选项不得将其提升为精确值。由作息换算的工时始终为 estimated。可计算的未来结果使用 forecast，无法计算时使用 insufficient-data；每个结果能回到输入、口径、公式、假设和限制。导出仍按每个数字字段保留 evidence 结构，不包含对话原文。
- 用户自己决定购买、等待、调整、不购买或暂不决定；产品不评分、不排名、不催促。
- Decide 保留可选的价值期待、五种决定和用户依据；当前不采集复盘条件或日期，也不提供提醒或研究记录。
- 键盘、窄屏、辅助技术和减少动态路径仍可完成核心流程。
- 外部模型路径有两条，都经过本机 Hono，密钥不进浏览器：已确认的购买讨论可以发送 ADR-0009 允许的事实卡和这一轮发言；一句话解析只发送这句话。收入资料页、基础资料、备份和收藏不会整份发送。讨论记录用新的本地存储键，并随 `@2` 备份导出。ADR-0008 的收入资料和 `@1` 字段保持原义。账户、云端同步、自动行为上报以及超出 ADR-0008 与 ADR-0009 的公开格式仍不在授权范围。

## 当前架构决策

- ADR-0001：原始范围为单次购买工作台的浏览器内存态 React/Vite 交付；收入看板流程中的本地持久化按 ADR-0008 有限替代。
- ADR-0002：CNY 精确分、确定性计算、证据状态和数据不足降级。
- ADR-0003：当前购买决策快照的一次性 JSON 导出。
- ADR-0005：明确作息估算、证据状态与增量导出依据。
- ADR-0006：已被 ADR-0007 替代，保留首版三字段辅助填写及实验记录。
- ADR-0007：原多轮填表的最少上下文仍然约束一句话解析：不发送完整收入资料，不生成购买建议。讨论功能接入后，解析范围以 PRD-0004 为准。
- ADR-0008：批准的收入看板、同浏览器基础资料、主动收藏、本地备份恢复、当月日历分摊及新 `@2` 快照已接入代码并通过自动检查；合成数据下的浏览器主路径已通过。真实用户体验、回滚演练及正式发布仍待验证。它仅在收入看板与由其进入的新购买流程中替代 ADR-0001 的内存态范围、ADR-0002/0005 的默认 52/12 平均工时口径及 ADR-0003 的 `@1` 导出/不持久化限制。原规则和 @1 历史文件含义继续保留。
- ADR-0009：购买讨论可在全文预览并确认后发送收入绝对值。Hono 服务已接入这条路径，不记录正文。

除上述不可逆边界外，优先用现有代码和浏览器能力完成用户功能。外部模型只经过本机 Hono 转发到 DeepSeek。公开部署和多人服务仍不在已实现范围内。
