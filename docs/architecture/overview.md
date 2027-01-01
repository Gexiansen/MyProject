# 家庭财务技术架构

[应用源码](../index.html)可作为单个 HTML 独立运行。定位实现时在文件内搜索下表中的符号。用户可见的计算口径见[使用说明](../../README.md)，操作与确认规则见 [UX 交互文档](../product/UX_INTERACTION.md)。

iPhone 主屏幕名称取自 `apple-mobile-web-app-title`，图标由页头的 `link[rel="apple-touch-icon"]` 通过相对路径引用同目录的 [apple-touch-icon.png](../apple-touch-icon.png)。它沿用 `BrandMark` 的图形，尺寸为 180 × 180 像素，背景不透明。页面标签仍使用内嵌 SVG。PNG 不属于 `appLoader` 的运行依赖，缺失不影响启动或账本。

## 当前架构流程图

解锁[家庭财务](../index.html)后，打开「更多 → 架构流程图」。总图和 21 张分图按主题分组，图下的「源码与处理规则」按节点列出脚本 ID 或文件路径、源码符号与异常分支。另存的 [v1.0.7 历史快照](family-finance-architecture-v1.0.7.html)仅对应提交 `d0e388b`，保留当时的行号。

`FamilyFinance` 管理弹窗开关，打开时 `ArchitectureDialog` 才解析内嵌的 `architectureFlows`。切图及宽度变化时，`drawArchitectureFlow` 按可用宽度重排当前 SVG。图面窄于 460px 时，横向连续步骤改为纵向。分支和汇合使用独立连接点，横向范围重叠的折线分层绘制。图表只使用静态说明和应用版本，不接收账本，不依赖外部图表文件。

维护时在 `architectureFlows` 中按 `group` 和 `title` 找到受影响的图。`rows` 从上到下排列，每行节点从左到右。节点的 `from` 留空表示起点，`>` 接左侧节点，数字从 1 起标识上一行的列号，如 `12` 表示第一、二列汇合，`?2` 表示来自第二列的条件分支。

`cue` 是图中短说明，`rule` 是展开后的处理规则。`source` 和 `symbol` 指向实现所在的脚本或文件及唯一声明，HTML 用脚本 ID、元数据名称或链接的 `rel` 值，进度文档用二级标题。浏览器验收通过 `data-flow-node`、`data-from` 和 `data-to` 对照可见节点及连线。改动流程时按[项目规范](../../AGENTS.md)核对总图、分图和说明，人工复查单位、条件顺序与例外分支。

## 从界面找到实现

单文件内有四个可执行脚本区，末尾另有三个 JSON 数据块，分别存放架构图、运行依赖和许可声明。`appLoader` 管理启动依赖，`financeCore` 集中计算和校验，`financeStorage` 负责浏览器存储读写，`appScript` 包含 React 状态和界面。计算和存储脚本使用普通 JavaScript，Node 可在合成环境中直接执行。

支持 gzip 流式解压的浏览器先从 `appVendors` 读取六个固定版本依赖。DOM 解析结束后，`loadAll` 和 `loadOne` 逐一解压并执行，检测样式和各库是否就绪。解压失败或超时才切换对应的 CDN 地址。不支持解压的浏览器会预载首选地址并按需回退到镜像。`start` 最后触发 Babel 编译。React 从 `PasswordGate` 启动，解锁后挂载 `FamilyFinance`。页面锁独立于账本，只限制本机页面访问。

不需要构建。维护依赖时，核对首选地址与对应包的发行文件、许可证和版本，将原始字节用 gzip 压缩后转为 Base64 放入 `appVendors`，同步更新 `appVendorNotices` 中的原始文件 SHA-256、下载地址、版本及完整许可声明。检查脚本会逐项解压核对，再用隔离服务验证断网启动。页面内嵌只解决运行依赖，使用线上地址仍需先取得 HTML。

应用版本只在 HTML 的 `<meta name="app-version">` 中声明。解锁页、顶栏、架构图和标签页标题共用 `APP_VERSION`，不读写账本或备份。仓库使用 [版本脚本](../../scripts/app-version.mjs) 在提交时更新这一行，在推送前校验提交中的版本。启用和验证步骤见[回归验证约定](../../scripts/README.md)。

`FamilyFinance` 负责页面装配，`useMoreMenu` 管理菜单键盘与焦点，`LedgerNotices` 呈现保存结果与恢复警示，`ImportDialog` 负责替换确认。`useLedgerStorage` 协调读写、备份、冲突及重试。`useFinanceSummary` 缓存计算结果，供各页面使用。导航入口在 `primaryTabs`，页面标题和全局月份提示在 `PageHeading`。

`useLedger` 持有账本。组件用 `transact(operation, ...args)` 提交操作，`applyLedgerChange` 把最新账本传给纯函数。业务操作返回变更字段，拒绝时返回空结果，原账本引用不变。变更账户时在同一次更新内比较新旧收付排期。普通字段更新走 `updateLedgerField`。整本导入、恢复和重置由存储层先写入并读回，再切换界面。

| 修改对象 | 界面入口 | 关联代码 |
| --- | --- | --- |
| 月度指标与趋势 | `Overview`、`Analysis`、`NetWorthTrendPanel`、`AssetAllocationPanel` | `buildMonthlySeries`、`buildOfficialSeries`、`getOverviewTrends` |
| 核对、财务自由与固定支出覆盖 | `OverviewReview`、`OverviewAnalysis`、`FirePlan` | `calculateFire`、`fireAfterGoals`、`projectFireScenario`、`estimateCashflow` |
| 投资损益与配置 | `InvestmentFlowInput`、`InvestmentPanel`、`InvestmentTargets`、`PortfolioTrend` | `investmentAttribution`、`investmentTotal`、`investmentHistory`、`snapshotInvestmentClasses`、`investmentBreakdown`、`validInvestmentTargets` |
| 年度汇总、增长拆解 | `Annual`、`GrowthLabel`、`GrowthTooltip` | `buildAnnualSummary`、`growthGapStart` |
| 账户资料、停用与删除 | `Accounts`、`ActiveAccountSections`、`InactiveAccountList`、`AccountModal`、`ConfirmModal` | `saveAccount`、`removeAccount`、`cleanAccountMeta` |
| 收付计划与日历 | `CashPage`、`PlanEditor`、`PlanPreview`、`PlanCalendar` | `accountPlans`、`withPlans`、`planError`、`applyPlan`、`changePaymentPlan`、`planItems`、`planMonth` |
| 资金安排 | `FundingReview`、`FundingEntry`、`FundingDialog`、`FundingChart` | `changeFundingReview`、`reconcileFunding`、`fundingPosition`、`fundingSchedule`、`fundingProjection`、`fundingEstimate`、`fundingAdvice` |
| 现金流预测与还款 | `ForecastEntry`、`CashOutlook`、`RepaymentView` | `closedCash`、`monthOpening`、`cashBasis`、`runCashPeriod`、`cashForecast`、`repaymentEnds` |
| 月度录入与结账 | `Closing`、`ClosingMonthControls`、`ClosingSaveStatus`、`ClosingChanges`、`ClosingCheckDialog` | `useClosingAmounts`、`getClosingReview`、`getClosingPlanRows`、`confirmZeroFlows`、`closeLedgerMonth` |
| 简报、行动与历史 | `MonthlyReview`、`ClosingHistory` | `monthlyBrief`、`updateActions`、`chooseMonth`、`createMonth`、`removeMonth`、`reopenLedgerMonth`、`backfillMonth` |
| 家庭目标与历史快照 | `Goals`、`GoalCard`、`GoalProgressBar`、`GoalProgressHistory` | `saveLedgerGoal`、`deleteLedgerGoal`、`resolveGoalCurrentAmount`、`historicalGoalBalance`、`getGoalProgress`、`buildGoalSnapshots` |
| 资金分配与情景 | `GoalSourcePicker`、`GoalSourceChoice`、`GoalAllocationSummary`、`GoalScenario`、`GoalCashGap` | `goalAllocationState`、`reservedCash`、`goalScenarioBase`、`projectGoalScenario` |

首页将异常目标 ID 通过 `goalSourceTarget` 传给 `Goals`，切页时聚焦对应卡片。目标编辑器用 `initialDraft` 判断切换目标前是否需要确认。未提交的目标表单只在 `FamilyFinance` 的 `goalForm` 留存，切换页面可继续编辑。刷新或更换账本后清除。首页和目标页共用 `GoalProgressBar`，应急目标使用保障月数，其他目标使用金额完成比例。

`FamilyFinance` 检查所有账户及 `classificationHistory` 的归属，仅当账户非空且成员全部为「共同」时，通过 `PersonalLedger` 精简重复标签和成员摘要。此判断仅供展示，不新增账本偏好，也不改账户名称。

## 账本结构

`localStorage` 中的 `family-finance-v1` 保存一个 JSON 对象。下表按 `normalizeImportedData` 的返回值和自动保存的 `payload` 排列。月份键采用 `YYYY-MM`，跨表关联使用 ID，金额以元保存。

| 顶层字段 | 含义与关联 | 旧备份缺省处理 |
| --- | --- | --- |
| `accounts` | 账户数组。成员在 `member`，首份计划在 `plan`，其余在 `additionalPlans`，还款计划的 `debtId` 引用负债账户 | 必须提供，缺少 `active` 的账户按启用处理 |
| `records` | 月份 → 账户 ID → 实录金额。资产、负债为月末余额，收入、支出为当月发生额 | 必须提供，可为空对象 |
| `withdrawalRate` | 提取率以百分数存储，取值为 3 至 6 | `4` |
| `monthStatus` | 月份 → `draft` 或 `closed` | 空对象，未注明结账的月份按录入中处理 |
| `goals` | 目标数组，`linkedAccountIds` 关联来源，可选 `allocations` 按账户 ID 记录占用金额 | 空数组 |
| `monthMeta` | 月份 → 核对标记、草稿、净投入、投资分类快照、变化原因、行动、计划金额和复核状态 | 空对象 |
| `investmentTargets` | 投资分类 → 目标百分比，非负、最多两位小数，合计 100 | 不填充，不推算目标 |
| `goalHistory` | 月份 → 目标 ID → 结账时的目标快照 | 空对象 |
| `fundingReview` | 备款核对的 `month`、逐笔 `states`、可选的校准 `balance` 和计划变更标记 `needsReview` | 首次核对时写入，仅匹配本月时使用 |
| `lastExportAt` | 最近导出时间，副本导出不更新本机账本 | `null` |
| `isDemoData` | 演示账本标识 | 仅显式 `true` 时启用。继续体验只收起 `demoTab`，不改标识。模板确认仍走账本替换和上一版本保护 |

投资账户的 `investmentClass` 可省略，取值由 `INVESTMENT_CLASSES` 定义。每月 `monthMeta` 中有三组按账户 ID 索引的投资映射。`investmentFlows` 存带符号的净投入，明确 0 与缺失不同。`pendingInvestmentDrafts` 存尚未确认的原始字符串，结账时必须处理，已结账月份导入时拒绝未完成草稿。`investmentClasses` 存首次结账时的分类快照，重开、历史补录及导入不补写。

可选的 `excludedInvestmentFlowIds` 是当月已确认不计入净投入的账户 ID 数组，缺省表示没有确认排除项。`normalizeImportedData` 要求 ID 唯一、当月已有对应的 `investmentFlows` 数值，且按 `accountAtMonth` 读取时属于非投资账户。排除不删除原金额。`getImportRecordComparison` 通过 `scopeChange` 标记导入前后的排除差异，即使金额未变也展示。删除账户时 `cleanAccountMeta` 清理投资映射和排除标记。

## 保存、备份与恢复

`PasswordGate` 保留已挂载的账本，遮挡和锁定期间隐藏正文并暂时隔离焦点。后台锁定以页面可见性和离开时长判断。`family-finance-away-lock` 与 `finance-display-unit` 仅存本机偏好，不属于财务 JSON。`FamilyFinance` 持有目标和分析视图、截止月与返回位置，更换账本时清除旧视图。`Analysis` 按所选月截取正式记录，先按月匹配账户归属，再生成相应图表。年度视图独立选年。

| 操作 | 执行顺序与失败处理 |
| --- | --- |
| 打开 | `loadSaved` 读取原文，经 `normalizeImportedData` 校验。没有账本时使用 `buildDemo`。读取或校验失败时进入恢复页，`loadError` 阻止自动保存。 |
| 自动保存 | 状态变化生成 `payload`。`persistPayload` 跳过排队期间已过时的版本，调用 `saveFinancialData` 比对 `savedRawRef` 记录的原文。原文不符时优先报冲突，即使本机内容已与待保存内容相同。通过比对后用 `normalizeImportedData` 检查能否重读，按需整理恢复点。内容相同时跳过主账本写入，发生写入时再次读回核对。成功后才更新已保存标记。 |
| 冲突与错误 | `storage` 事件或写前比对发现其他页面修改时，`writeBlockedRef` 阻止覆盖。冲突时可导出本页副本并重新加载，普通写入错误可重试。 |
| 导出 | `exportData` 调用 `createLedgerBackup` 在文件副本标注格式版本。发起下载后，正常导出需保存成功才会更新本机导出时间。浏览器生成文件内容与系统下载落盘需分别确认。 |
| 导入 | `prepareImport` 解析文件，`normalizeBackupData` 校验版本后复用账本校验。`getImportComparison` 比较正式统计范围、账户、计划、目标分配、快照和设置。`ImportImpactSummary` 展开详情。`getImportRecordComparison` 逐月比较缺失项、同月实录和投资净投入，`compareImportAmounts` 对齐十进制精度，按两份账本的当月归属显示差额。用户确认后，`confirmImport` 先保存并读回，成功才替换页面状态。失败保留原页和预览。 |

**版本恢复。** `preparePrevious` 读取 `STORAGE_KEY + ':previous'`，复用导入预览。`replaceFinancialData` 在锁内核对当前原文、恢复来源是否仍匹配，再写并读回覆盖前的可读版本，最后复核并写主账本。替换旧恢复点前暂存 `:previous:guard`，主账本未变而恢复点读回持续失败时，`previousRaw` 仍能找回之前的副本。`finishReplacement` 在主账确认后收尾，遇到中断则在后续写入前核对。空间不足停止覆盖。正常自动保存与导出不轮换恢复点，损坏原文要先单独下载。

**备份格式。** 新 JSON 保持平铺结构，使用 `familyFinanceBackup` 标注 `format: "family-finance/backup"` 和 `version: 1`。同名自定义字段保留，标记顺延数字后缀。无标记文件按旧格式读取，重复、非法或未来版本标记在预览前拦截。识别出的标记不进入恢复后的本机账本。未识别的顶层字段继续透传，应用版本与备份版本独立。

**恢复点异常。** `readRecoveryGuard` 区分缺失、可解析与损坏的保护记录。格式损坏时，主账本仍可校验和自动保存，恢复与覆盖暂停。用户下载损坏原文并确认后，`RecoveryWarning` 在可用的写锁内调用 `releaseDamagedGuard`，比对主账本与异常原文，仅读回核实保护记录的移除结果，不改主账本及上一版本。存储权限故障仍走保存失败流程。

**多个页面同时操作。** 自动保存、导入和更新导出时间共用以 `STORAGE_KEY` 命名的 Web Locks 独占锁。版本比对、写入、读回在锁内执行。请求锁失败时提示重试。没有锁接口时沿用原文比对和跨页监听，提示仅用一页编辑。旧版本页面不参与锁协调。

**写后无法读取。** `pendingWriteRef` 暂存待确认的版本和操作类型，`verifyFinancialWrite` 区分目标版本、原有版本和第三个版本。重试时先核对，已写入的内容无需重写。导入结果不明时保留原页，禁用直接取消，提供重新核对、重新加载和原页可读时的副本导出。

**读入校验。** 同一目标或同一快照内的来源 ID 不得重复。已结账的月份不接受显式空金额或未完成的金额草稿，不要求后来新增的账户出现在旧月份。校验失败保留本机原文或拒绝导入。 `normalizeImportedData` 在校验账户时建立 ID 索引，跨月校验净投入与投资分类时重复使用。

**增改字段时**，在 `createLedger` 核对默认值，在 `normalizeImportedData` 补充输入校验，需编辑的字段在 `useLedger` 提供更新入口。`payload` 直接序列化整本账，正常导出仅将 `lastExportAt` 回写本机，导入读回成功后调用 `setLedger` 整本替换。未识别的顶层 JSON 字段随账本保留，不参与计算。临时试算、页面锁和界面状态始终放在账本之外。

`resetLedger` 复用覆盖与读回流程。`buildDemo` 按本机日期生成截至上月的 30 个月样本，净投入与模拟转账同步。`buildStarter` 仅从演示入口创建空记录个人或家庭模板，沿用当前提取率。恢复演示时提取率恢复为 4%，清空时只保留当前提取率。两个入口都清除旧提示与扩展字段。需要用旧版缺字段、非法引用、扩展字段往返和重置隔离四类合成数据检查兼容性。

## 月结与历史保护

`accounts[].classificationHistory` 以生效月份为键，保存生效前的成员和资产大类。顶层字段保留最后一次调整的值。按月读取使用 `accountAtMonth`，找到晚于查询月份的最近边界就用该边界前的值。没有历史字段的账户继续使用顶层归属。`changeAccountClassification` 只改选定范围和字段，`classificationImpact` 比较每月实际变化，列出受影响的目标快照、净投入和草稿。转出投资大类前须处理未确认的净投入草稿。转回投资时清除对应月份的排除标记，重新计入原净投入。

1. **建月。** 月份控件与 `createMonth` 共用 `monthCreation`，与读取校验共用 `validMonth`。此前最近一条记录必须已结账。新月份带入启用账户的资产和负债余额，预填普通固定支出，其余收支从零开始。收付计划需核对后才记入实录。
2. **录入。** `setAmountValue` 把文本及原值存入 `monthMeta` 的 `pendingAmountDrafts` 和 `pendingAmountOriginals`。最新月份同步更新实录预览，历史月份只保存草稿。`finishAmountEdit` 核对有效金额后调用 `commitAmount` 更新实录，再同步适用的固定默认值。顶栏按 `Closing` 回传的当前月份判断是否仍有草稿。普通固定支出默认金额须为非负数且精确到分，零元不生成付款，负数和超出分位精度的实录只记当月。账户页改默认值时拒绝无效输入，覆盖已有实录或草稿前要求确认。
3. **结账。** 余额、收支、变化和结账四步定位对应区域。计划核对按待处理状态与金额差异排序，月报核对前期行动、主要变化和保存结果，跨月缺口单列。 `useClosingAmounts` 直接读取 `monthMeta` 的草稿和原值，组件只保存输入错误提示。`getClosingReview` 为全局提示和月结进度提供相同的待处理账户集合。`getInitialFlowIds` 对缺少初始收支清单的旧账本，只在有余额初始化信息且未重开的草稿月推断收支。未确认草稿即使是有效数字也会阻止结账。`closeMonth` 提交 `closeLedgerMonth`，从当前账本重新核对阻塞项后调用 `finalizeMonthMeta` 清理草稿、原值和复核标记，保存适用的计划金额，并通过 `closingSnapshots` 处理目标快照。保存状态另行显示，读回失败显示待确认。
4. **重开。** `preserveMonthAccounts` 覆盖历史、已结账和重开的月份。`getClosingAccounts` 保留当月已有账户及只有未确认金额草稿的账户。补录选择和金额暂存于组件，先预告影响月份，确认后 `addHistoricalAccount` 才调用 `backfillMonth` 写入实录并标记后续复核。取消不写账。重结沿用计划核对金额和原目标集合，仅重算原关联账户余额，缺失快照不按当前设置补写。
5. **复核。** `commitAmount` 按数值比较历史实录、编辑前原值与确认金额。三者相等时不新增复核，兼容实录已包含预览值的旧草稿。历史金额改变、插入或删除旧月份时，`markLaterMonthsForReview` 标记后续已结账月份，保留已有复核原因，金额保持锁定。删除账户还会清理关联元数据，并从最早受影响的已结账记录开始复核。
6. **目标。** 删除当前目标保留 `goalHistory`。仍关联目标的账户锁定类型，导入的失效来源可解除。`isGoalSource` 统一判定来源资格。资产大类变化时，仅标记原来源资格改变且涉及非零余额的已结账快照所在月份，重结时由 `historicalGoalBalance` 核对全部原来源。缺失、失效或冲突时保留该目标的整份快照并暂停比较。

快速盘点仅过滤可见录入行，汇总和结账检查仍用完整账户集合。投资连续录入按余额、同户净投入、下一可见账户移动焦点。`ClosingNumber` 仅在失焦时叠加千分位显示。`InvestmentClosingCheck` 提示选填缺项，未填不阻断结账。勾选后须明确确认，`confirmZeroFlows` 仅为已有余额且无已填净投入或草稿的选中账户写 0。

## 容易混淆的计算边界

- **记录月份与自然月。** `series` 供月结预览。首页、分析、目标及长期指标取 `buildOfficialSeries`，由 `monthStanding` 与 `isOfficialMonth` 先排除未结账、重开和待复核月份，再重算比较基线。`chartData` 的最近 12 条正式记录允许跨月。`fire` 使用最近至多 12 条记录，显示结论前还需核对有效正支出。
- **月结续编。** 显式跳转月份优先，其次为最早重开的月份、待复核月、最新月。分析传入的 `requestedFlow` 仅用于预选确认框和定位净投入。确认重开后按当月成员定位。首次撤销投资余额保留空值和账户键，避免孤立的净投入或草稿引用。重开后不复用上一次撤销记录。
- **投资损益。** `buildOfficialSeries` 过滤后才按相邻自然月计算。期末减期初再减本月净投入，转出和分红转出为负。不跨月补值，缺流量或两期投资范围不一致时保留可计算的分户结果，暂停损益合计。净投入独立求和，部分已填金额只用于提示，不进入累计统计。
- **改类净投入。** `investmentAttribution` 将非投资账户的原净投入保留为 `previousFlow`，复核前暂停当月净投入合计。`InvestmentPanel` 的 `reviewScope` 可按月确认排除或撤销。若该账户仍有投资期初余额，排除该笔净投入也不能恢复当月合计损益。
- **看板区间。** `investmentHistory` 从选定截止月倒排 12 个自然月，以当月分类快照和当前目标比例复算偏离。年内和近 12 个月分别检查各列的有效月数，缺月或缺值返回空。`PortfolioTrend` 使用 `ui.trendMonth` 联动缺项与账户贡献，保留分析截止月。其他趋势图用 `monthlyPlotRows` 在每段缺月处插入一个无数值的绘图断点，汇总仍用原正式记录。
- **配置。** 最大投资账户占比、投资分类权重使用正余额分母，负余额仍进入投资合计。当期快照缺失时列为未分类，未分类正余额或无正余额时暂停偏离判断。最近正式月允许临时预览当前分类。`investmentBreakdown` 列出百分点偏离。各类目标金额由正余额合计乘当前目标比例后分别四舍五入到分，差额为实际金额减目标金额。月度投资本金、正余额、专项扣减和导入比较共用 `alignAmounts` 按原有小数位对齐计算，避免逐户舍入和误判负本金。
- **专项投资情景。** `fireAfterGoals` 按现有目标分配与最近正式月的投资账户余额扣减，整户扣正余额，不扣现金或手填金额。来源冲突或投资余额缺失时返回空。对替换最后一期投资本金的副本调用 `calculateFire`，保留原本金精度。达成状态统一按目标本金判断。`FirePlan` 切换本金仅影响本页。所选本金为负时保留实际余额与有效的本金缺口，暂停覆盖月数、达成时间和三种长期推演。零本金沿用原公式。
- **增长。** 月度和年度的增长拆解都排除整本账中 `netChange` 为空的首月，首月收支仍计入汇总。比较期净资产非正时只列变化金额。`buildMonthlySeries` 在截取区间前保留 `previousMonth`。`growthGapStart` 识别跨年或区间首条记录之前的缺月，增长图用 `gapStart` 标明真实基线。年度 `gapChange` 单列其中跨期未拆分的差额，不重复计入总增长。
- **金额精度。** `monthTotals`、`sumAmounts` 和 `alignAmounts` 按原值的十进制位数对齐后汇总。余额、投资损益、整户预留及本金比较保留原精度，避免逐户舍入或抵消尾差。手填分配、净投入和收付仍按分校验。
- **目标分配。** 按账户 ID 汇总各目标占用，手填分配按分汇总。没有金额的旧关联占用整户。冲突或超额时保留原分配，相关目标暂停达成判断，不将重复资金写进新快照。应急目标只接受现金类资产。
- **情景试算。** 按截至当前自然月最多 12 条正式记录的平均结余，依各项月需占比分配正结余，不计收益和完成后的再分配。未来 12 个月已登记收付单独推演，月初加一次临时收支净变化。`projectGoalScenario` 用 `cashForecast` 找出扣预留后的最低值及首次不足月份，再用 `fundingProjection` 计算该月首次缺口 `firstGap` 的日期与当日需备金额。目标预留冲突、现金起点或日期缺失时暂停缺口判断。临时参数只存在弹窗中。 预计完成月份、状态与汇总按同一未舍入缺口和剩余期限判断。
- **目标历史。** `reviewGoalHistory` 按快照原分配及当月正式记录复查，未结、待复核、超额或快照余额不一致时暂停比较。仅当 `matchesLegacyGoalSum` 能按原算法重现浮点尾差时，使用精确合计参与比较，不改原快照。`compareGoalSnapshots` 以之前的缺口为上限，到期前以交叉相乘比较实际与计划进度。跨过到期月又缺该月快照时，不推断是否按期完成。
- **固定支出与计划。** 普通固定支出默认值与适用的最新未结账月份双向同步。转计划后由 `applyPlan` 提交 `changePaymentPlan` 取消固定默认值，保留当月实录和草稿。月结按账户汇总所有计划，仅对应一条实录和一个计划金额快照。每笔负债最多关联一份还款计划。移除第一份计划时下一份顺延。月结的 `planRows` 区分当前排期与已保存的计划金额，`usePlannedAmount` 仅填入允许确认的待处理项。
- **本月收付。** `PlanPreview` 按设备本地日期展开本月和未来 12 个月的计划。资金页合计与日历默认取 `months[0]` 的全月计划。`planHighlights` 只从今天起选取近期明细，跨月提醒单独列出。`PlanPreview` 根据 `fundingAdvice` 将唯一的备款入口放在净资产卡前或本月收付内。
- **单期调整。** `PlanCalendar` 将选中月份和明细通过含 `planIndex` 的 `planTarget.calendarItem` 传给 `PlanEditor`。从账户页进入时沿用本月。快捷调整使用 `plan.changes` 的 `once`，不改后续常规金额或已结账快照。`describeReplacement` 对比原计划和草稿，按实际生效金额展示变化。
- **备款起点。** `FamilyFinance` 按设备日期生成 `fundingPosition`，首页和资金页共用。自动起点取 `monthOpening` 的紧邻上月结账现金，含目标预留，不读取本月草稿。已过日期的计划和已确认的收付各计一次，后续只推演待收付。延期收入不抵扣，逾期未付的支出挪至今天待付。缺少余额时只算剩余排期，并提示校准。
- **预留对照。** `fundingPosition` 取月初现金同一来源月的预留。自动起点在 `fundingEstimate` 另算 `protectedPlan`。保留预留时更早出现缺口，`fundingAdvice` 通过 `protect` 指定弹窗初始口径。切换口径时摘要、曲线与分次安排共用同一结果。手动校准或手填试算不重复扣减。缺少现金起点时只提示计划付款与待核对，`requestCalibration` 导向校准输入框，不直接写账。
- **备款核对。** `FundingReview` 通过 `setFundingReview` 保存本月确认或延期状态。校准时在 `balance` 保存日期、金额及当时的状态快照。按 `countedInCash` 锁定已含的项目，防止提前到账、延后付款或同日收付重复加减。进入新月份不沿用旧校准和状态，不回填历史。
- **排期变化。** `fundingRows` 根据账户、方向、日期、金额、关联负债、额外收付说明、重复笔数及序号区分每笔。停用保留标记。账户或计划变更时，`reconcileFunding` 比较校准日已包含的启用收付集合，包含未手动标记但按日期计入的项目。集合改变或显式状态失配时保留原校准金额、移除失配标记并设 `needsReview`，核对后再估算。旧校准首次变更前按原计划推算集合。导入校验月份、项目引用、状态和校准快照，旧账本无此字段仍可直接使用。
- **资金安排的范围。** `fundingSchedule(months, start, end, temporary, done)` 读取日历的排期并合并临时收付，按起止日期筛选。默认从今天至月底。勾选「本次排除」的项目保留在列表但不再推演。`fundingEstimate` 供首页、资金和弹窗共用，区间涉及的月份有未排除且缺日期的固定支出或无效固定金额时，暂停精确估算。
- **资金安排的计算。** `fundingProjection(start, items, opening = 0)` 从区间起点按分逐笔推演，同日先付后收。默认从预计可用现金起算。起始日晚于今天时，先计入截至起始日前一天的待收付，包括临时收付和排除操作。仅在缺少可靠起点时用零估算纯排期需求。`FundingDialog` 在排期可算且手填金额有效时，用同一组 `items` 和手填的区间起点单独调用 `fundingProjection`，摘要、曲线和分次安排共用 `result`。仅追加超出此前最大缺口的部分，同日合并。从负数恢复到非负时结束一段缺口，周转天数取日期差。曲线不计入建议补款。
- **金额单位。** `fundingProjection` 和 `cashForecast` 接收以元为单位的期初余额。传给 `runCashPeriod` 的期初余额 `opening` 与已覆盖缺口 `covered` 均为分，收付明细 `item.amount` 仍为元，逐笔通过 `planCents` 转为分。回调收到的前后余额和新增缺口均为分。
- **临时调整。** `FundingDialog` 只在起始日不变时沿用手填现金。更换起始日清空金额并重新衔接此前收付。临时收付及排除标记跨区间保留，关闭、跨日或刷新后丢弃。试算不回写计划，不进入 `useLedgerStorage` 的 `payload` 或导出备份。
- **近期缺口。** 首页把距今天不超过 7 天的首次缺口前置。本月没有缺口且提醒期跨月时，另查未来 30 天的排期并打开对应试算。`PlanPreview` 在资金页共用同一份排期展示 `FundingReview`、30 天摘要和本月收付。摘要与试算按 `fundingAdvice` 选择初始口径，保留预留后的缺口更早时先提示，同日优先显示账面缺口。资金页比较本月核对后的预计期末与 `cashBasis` 的下月期初，显示差额和延期、校准或结账依据，两条推演仍独立计算。
- **固定支出覆盖。** `cashflow` 使用最近至多 3 条收入记录估算下月固定支出覆盖，和日历共用 `fixedExpenseAmount` 排除无效固定金额。
- **未来预测的期初。** `closedCash` 读取指定结账月已核对的启用现金账户，保留零值和负数，不自动扣除目标预留款。`cashBasis` 优先取本月结账现金。只有本月未结账时，才通过 `monthOpening` 取紧邻上月的结账现金，加上本月完整计划净额。已结账但待复核时缺少可靠期初，不沿用上月余额或当作零。
- **未来备款与试算。** `cashForecast` 从下月起按分累计，缺日期时缺口只给下限。还款按支出全额计一次，负债余额另录。分次备款建议不回填曲线，未来 12 个月试算只保存在 `CashOutlook` 内，与「资金安排」相互独立。`CashOutlook` 的还款视图调用 `cashForecast(months, 0)`，只按排期计算，不带入手填现金或每月开销。`fundingProjection` 和 `cashForecast` 共用 `runCashPeriod` 处理逐笔收付、最低余额与缺口，两者仍分别确定期初余额和区间。

## 验证入口

参照[回归验证约定](../../scripts/README.md)选择合成场景。核心脚本按 ID 完整加载，`appDeclarations` 用内嵌 Babel 编译时建立的声明索引定位事件处理函数。修改存储键或 HTML 注入位置时，复查验收服务的替换逻辑及双标签页隔离。页面文案、控件角色或可访问名称变化时，对照浏览器脚本中的定位与断言。
