// 只使用合成数据，不读取浏览器存储或个人财务 JSON。
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const source = fs.readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
const between = (start, end) => {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, `找不到验证区段：${start}`);
  return source.slice(a, b);
};
const context = vm.createContext({
  MEMBERS: ['老公', '老婆', '共同'], CATS: { cash: '现金', investment: '投资', fixed: '固定资产' },
  ACTION_METRICS: { none: '', saved: '', cash: '', liability: '' },
  localStorage: { getItem: () => null },
});
vm.runInContext(between('const STORAGE_KEY =', '// ---------- 演示数据 ----------'), context);
vm.runInContext(between('const isActive =', 'const missingMonthsBetween ='), context);
vm.runInContext(between('function resolveGoalCurrentAmount(', 'function getGoalProgress('), context);
const run = (code) => vm.runInContext(code, context);
// 收付按自然月排期，保留原始扣款日，月末截短不能改变后续月份。
vm.runInContext(between('function nextMonth(', 'function resolveGoalCurrentAmount('), context);
const makePlan = (start, amount, interval, opts = {}) => ({
  start, amount, interval, end: '', debtId: '', changes: [], extras: [], reminderDays: 7, ...opts,
});
const flows = [
  { id: 'mortgage', name: '房贷月供', type: 'expense', plan: makePlan('2026-12-05', 8000, 1, { debtId: 'loan' }) },
  { id: 'loan', name: '房贷', type: 'liability' },
  { id: 'rent', name: '季度交租', type: 'expense', plan: makePlan('2026-10-08', 12000, 3) },
  { id: 'let', name: '季度收租', type: 'income', plan: makePlan('2027-01-25', 15000, 3, { end: '2027-04-25' }) },
  { id: 'interest', name: '短借', type: 'expense', plan: makePlan('2027-01-10', 600, 1, {
    changes: [{ month: '2027-03', scope: 'once', amount: 0 }, { month: '2027-02', scope: 'future', amount: 420.25 }],
    extras: [{ date: '2027-01-18', amount: 30000, label: '还本' }],
  }) },
].map(a => ({ member: '共同', ...a }));
const planBook = { accounts: flows, records: { '2026-12': { loan: 100000, mortgage: 8000 } } };
context.planBook = planBook;
const monthlyPlans = (accounts, key) => {
  context.flowAccounts = accounts;
  context.flowMonth = key;
  return run('planMonth(flowAccounts, flowMonth)');
};
const january = monthlyPlans(run('normalizeImportedData(planBook).accounts'), '2027-01');
assert.equal(january.expense, 50600);
assert.equal(january.income, 15000);
assert.equal(january.peak, 50600, '晚收租金不能抵扣月初备款需求');
assert.equal(january.peakDate, '2027-01-18');
assert.equal(january.items.length, 5);
assert.equal(monthlyPlans(flows, '2027-02').expense, 8420.25);
assert.equal(monthlyPlans(flows, '2027-03').expense, 8000, '仅跳过本期');
assert.equal(monthlyPlans(flows, '2027-04').expense, 20420.25);
assert.equal(monthlyPlans(flows, '2027-04').income, 15000, '结束日包含在内');
assert.equal(monthlyPlans(flows, '2027-07').income, 0);
assert.deepEqual(planBook.records, { '2026-12': { loan: 100000, mortgage: 8000 } });
const monthEnd = [{ ...flows[0], plan: makePlan('2027-12-31', 0.1, 1) }];
assert.equal(monthlyPlans(monthEnd, '2028-02').items[0].date, '2028-02-29');
assert.equal(monthlyPlans(monthEnd, '2028-03').items[0].date, '2028-03-31');
assert.equal(monthlyPlans(monthEnd, '2029-02').items[0].date, '2029-02-28');
const single = { ...flows[3], plan: makePlan('2028-02-29', 1, 0) };
assert.equal(monthlyPlans([single], '2028-03').income, 0);
assert.equal(monthlyPlans([single, ...monthEnd], '2028-02').peak, 0.1, '同一天先扣后收');
// 出账只调整还款日的本期金额。月中已过的工资仍在整月合计，跨年提醒不提前入账。
const bills = [
  { id: 'salary', type: 'income', plan: makePlan('2026-10-15', 12000, 1) },
  { id: 'card', type: 'expense', plan: makePlan('2026-10-20', 3000, 1, {
    changes: [{ month: '2026-12', scope: 'once', amount: 14500 }],
  }) },
  { id: 'fixed', type: 'expense', plan: makePlan('2026-12-27', 1200, 1) },
  { id: 'jan', type: 'expense', plan: makePlan('2027-01-02', 6400, 3) },
];
const decemberBills = monthlyPlans(bills, '2026-12');
const januaryBills = monthlyPlans(bills, '2027-01');
const highlightsOn = day => Array.from(context.planHighlights(decemberBills, januaryBills, day),
  ({ item, urgent, count }) => [item.accountId, urgent, count]);
assert.deepEqual(highlightsOn('2026-12-02'), [['salary', false, 1], ['card', false, 1]]);
assert.deepEqual(highlightsOn('2026-12-15'), [['salary', true, 1], ['card', true, 1]]);
assert.deepEqual(highlightsOn('2026-12-16'), [['card', true, 1]]);
assert.deepEqual(highlightsOn('2026-12-27'), [['fixed', true, 1], ['jan', true, 1]]);
assert.deepEqual(highlightsOn('2026-12-31'), [['jan', true, 1]]);
assert.deepEqual([decemberBills.income, decemberBills.expense, decemberBills.peak], [12000, 15700, 3700]);
assert.equal(januaryBills.expense, 10600, '仅调本月不影响下月常规金额');
const legacyExpense = { id: 'fixed', type: 'expense', isFixed: true, fixedAmount: '0.20' };
const legacyMonth = monthlyPlans([legacyExpense, ...monthEnd], '2028-02');
assert.equal(legacyMonth.expense, 0.3);
assert.equal(legacyMonth.peak, null, '缺少日期时不猜备款时间');
assert.equal(legacyMonth.items.at(-1).date, '');
assert.equal(context.planHighlights(legacyMonth, { items: [] }, '2028-02-01').length, 1, '无日期的固定支出只计合计，不当作近期提醒');
assert.equal(monthlyPlans([{ ...legacyExpense, active: false }, { ...flows[0], active: false }], '2028-02').expense, 0);
for (const fixedAmount of [null, '', 0, -1, 1e15]) assert.equal(monthlyPlans([{ ...legacyExpense, fixedAmount }], '2027-01').items.length, 0);
const fixedCoverage = between('  const cashflow = useMemo(() => {', '  }, [series, accounts, today]);')
  .replace('  const cashflow = useMemo(() => {', '');
context.coverageAccounts = [
  { ...legacyExpense, fixedAmount: 5000 },
  ...[-1000, 0, null, '', 0.001].map(fixedAmount => ({ ...legacyExpense, fixedAmount })),
  { ...legacyExpense, active: false, fixedAmount: 100 },
  { ...flows[0], plan: makePlan('2027-01-05', 12.34, 1, { extras: [{ date: '2027-01-15', amount: 200, label: '' }] }) },
  flows[2], // 季度支出只进日历
];
const coverage = run(`(() => {
  const accounts = coverageAccounts, series = [{ inc: 4500 }], today = '2026-12-01';
  ${fixedCoverage}
})()`);
assert.equal(coverage.fixedExp, 5012.34, '只计有效固定项和按月常规款');
assert.equal(coverage.invalidFixed, 5);
assert.ok(Math.abs(coverage.disposable + 512.34) < 1e-8);
const originalDraft = { initialFlowIds: ['let'], reviewedFlowIds: ['let', 'rent'], pendingAmountDrafts: { rent: '-' } };
context.beforeConversion = { '2027-01': originalDraft, '2026-12': { reviewRequired: true } };
const converted = run('reviewConvertedFixed(beforeConversion, "2027-01", "rent", planBook.accounts)');
assert.deepEqual(Array.from(converted['2027-01'].initialFlowIds), ['let', 'rent'], '重新核对旧默认值');
assert.deepEqual(Array.from(converted['2027-01'].reviewedFlowIds), ['let']);
assert.equal(converted['2027-01'].pendingAmountDrafts.rent, '-');
assert.equal(converted['2026-12'], context.beforeConversion['2026-12']);
assert.deepEqual(originalDraft.initialFlowIds, ['let']);
for (const patch of [
  ...[null, '', -1, 0, 1.001, '20', NaN].map(amount => ({ amount })),
  { interval: -1 }, { interval: 1.5 }, { interval: 121 }, { start: '2027-02-29' }, { end: '2025-01-01' },
  { debtId: 'rent' }, { debtId: 'missing' }, { changes: [null] }, { extras: [{}] }, { reminderDays: -1 },
  { changes: [{ month: '2027-01', scope: 'future', amount: 0 }] },
  { changes: [{ month: '2027-01', scope: 'once', amount: 20 }, { month: '2027-01', scope: 'future', amount: 40 }] },
  { start: '2027-01-31', interval: 3, changes: [{ month: '2027-02', scope: 'once', amount: 80 }] },
  { extras: [{ date: '2026-12-02', label: '还本', amount: 20 }] },
  { amount: 5e13, extras: [{ date: '2027-01-18', label: '还本', amount: 5e13 }] },
]) {
  context.badPlan = { ...planBook, accounts: [{ ...flows[0], plan: { ...flows[0].plan, ...patch } }, ...flows.slice(1)] };
  assert.throws(() => run('normalizeImportedData(badPlan)'), /收付计划/);
}
context.duplicateDebt = { ...planBook, accounts: [...flows, { ...flows[0], id: 'another' }] };
assert.throws(() => run('normalizeImportedData(duplicateDebt)'), /同一负债/);
context.double = { ...planBook, accounts: [{ ...flows[0], isFixed: true }, ...flows.slice(1)] };
assert.throws(() => run('normalizeImportedData(double)'), /收付计划/);
for (const planAmounts of [{ missing: 1 }, { mortgage: 'x' }, { mortgage: -1 }, { interest: 2 }]) {
  context.badMeta = { ...planBook, monthMeta: { '2026-12': { planAmounts } } };
  assert.throws(() => run('normalizeImportedData(badMeta)'), /计划核对/);
}
assert.equal(run('cleanAccountMeta({"2027-01":{planAmounts:{rent:12000}}},"rent")["2027-01"].planAmounts.rent'), undefined);


// 下月初现金只衔接一次。本月未结账时，不把草稿余额与整月计划叠加。
const cashAccount = { id: 'cash', type: 'asset', name: '现金', category: 'cash', member: '共同' };
const basisAccounts = [cashAccount, { ...cashAccount, id: 'other', active: false }, { ...cashAccount, id: 'stock', category: 'investment' }];
const basisOf = (records, status, meta = {}, accounts = basisAccounts) => {
  context.basisArgs = [accounts, records, status, meta, { month: '2027-01', income: 800, expense: 400 }];
  return run('cashBasis(...basisArgs)');
};
const actualCash = { cash: 0, stock: 90000, other: 5000 };
const balances = { '2026-12': { cash: -200 }, '2027-01': actualCash, '2027-02': { cash: 1000000 } };
const closedNow = { '2027-01': 'closed' };
assert.equal(basisOf(balances, closedNow).amount, 0);
assert.equal(basisOf(balances, { '2026-12': 'closed', '2027-01': 'draft' }).amount, 200);
assert.equal(basisOf({ '2027-01': { cash: -80.13 } }, closedNow).amount, -80.13);
assert.equal(basisOf({ '2026-10': { cash: 200 } }, { '2026-10': 'closed' }).amount, null);
assert.equal(basisOf({ '2027-02': { cash: 200 } }, { '2027-02': 'closed' }).amount, null);
assert.equal(basisOf(balances, closedNow, {}, []).amount, null);
for (const cash of [undefined, '', null]) assert.equal(basisOf({ '2027-01': { cash } }, closedNow).amount, null);
for (const check of [{ reviewRequired: true }, { reopenedAt: '2027-02-01' }, { pendingAmountDrafts: { cash: '-' } }, { inheritedBalanceIds: ['cash'] }]) {
  assert.equal(basisOf(balances, closedNow, { '2027-01': check }).amount, null);
  assert.equal(basisOf(balances, { ...closedNow, '2026-12': 'closed' }, { '2027-01': check }).amount, null,
    '已结账但待核对的本月不能回退至上月估算');
}
const cashYear = (accounts, opening, cost = 0) => {
  context.outlookArgs = [Array.from({ length: 12 }, (_, i) => monthlyPlans(accounts, '2027-' + String(i + 1).padStart(2, '0'))), opening, cost];
  return run('cashForecast(...outlookArgs)');
};
const planOnce = (account, start, amount) => ({ ...account, plan: makePlan(start, amount, 0) });

// 未来 12 个月预测仍需衔接紧邻上月的结账现金。独立资金安排不读取账本余额。
const closedBoth = { '2026-12': 'closed', ...closedNow };
const openingOf = (records, status = closedBoth, meta = {}, accounts = basisAccounts) =>
  context.monthOpening(accounts, records, status, { '2026-12': meta }, '2027-01').amount;
assert.equal(openingOf(balances), -200, '跨年保留上月负余额，不取本月或未来月份余额');
assert.equal(openingOf({ '2026-12': actualCash }), 0, '停用现金和投资不计入期初，零余额有效');
assert.equal(openingOf({ '2026-12': { cash: 0.1, second: 0.2 } }, closedBoth,
  { inheritedBalanceIds: ['cash'], reviewedBalanceIds: ['cash'] }, [...basisAccounts, { ...cashAccount, id: 'second' }]), 0.3);
assert.equal(openingOf({ '2026-11': { cash: 500 } }, { '2026-11': 'closed' }), null, '不跨缺失月份沿用余额');
assert.equal(openingOf(balances, { ...closedNow, '2026-12': 'draft' }), null);
assert.equal(openingOf({ '2026-12': {} }), null);
assert.equal(openingOf(balances, closedBoth, {}, []), null);
for (const meta of [{ reviewRequired: true }, { inheritedBalanceIds: ['cash'] }, { pendingAmountDrafts: { cash: '-' } }]) {
  assert.equal(openingOf(balances, closedBoth, meta), null, '上月待复核或现金未核对时不推算期初');
}

// 资金安排从选定首日开始，未填可用现金时只计算排期本身所需的资金。
const { fundingSchedule, fundingProjection } = context;
const fundingSteps = result => Array.from(result.steps, step => [step.date, step.amount]);
const fundingGaps = result => Array.from(result.gaps, gap => [gap.start, gap.recovery, gap.days]);
const billCycle = monthlyPlans([...bills.slice(0, 2), planOnce(flows[3], '2026-12-30', 3000)], '2026-12');
const payday = fundingProjection('2026-12-15', billCycle.items);
assert.deepEqual([payday.safe, payday.low, payday.lowDate, payday.end, payday.needed], [true, -2500, '2026-12-20', 500, 2500]);
assert.deepEqual(fundingSteps(payday), [['2026-12-20', 2500]]);
assert.deepEqual(fundingGaps(payday), [['2026-12-20', '2026-12-30', 10]], '15 日工资不足以覆盖 20 日还款，30 日到账才恢复');
const exactCover = fundingProjection('2026-12-15', billCycle.items, 2500);
assert.deepEqual([exactCover.low, exactCover.needed, exactCover.steps.length, exactCover.gaps.length], [0, 0, 0, 0]);

// 同日两笔先扣后收，第二次短缺比第一次浅，第三次只需增补超出首次的部分。
const repeatedDips = monthlyPlans([
  planOnce(flows[3], '2027-01-03', 0.3), planOnce(flows[0], '2027-01-03', 0.1), planOnce(flows[2], '2027-01-03', 0.2),
  planOnce(flows[2], '2027-01-10', 0.2), planOnce(flows[3], '2027-01-13', 0.2), planOnce(flows[0], '2027-01-20', 0.45),
].map((row, i) => ({ ...row, id: 'dip' + i })), '2027-01');
const dips = fundingProjection('2027-01-03', repeatedDips.items, 0);
assert.deepEqual(fundingSteps(dips), [['2027-01-03', 0.3], ['2027-01-20', 0.15]]);
assert.deepEqual(fundingGaps(dips), [['2027-01-03', '2027-01-03', 0], ['2027-01-10', '2027-01-13', 3], ['2027-01-20', '', null]]);
assert.deepEqual([dips.needed, dips.low, dips.end], [0.45, -0.45, -0.45], '分次补款只作建议，不改写原始余额');
const negativeStart = fundingProjection('2027-01-01', [], -0.01);
assert.deepEqual(fundingSteps(negativeStart), [['2027-01-01', 0.01]]);
assert.deepEqual(fundingGaps(negativeStart), [['2027-01-01', '', null]]);
for (const opening of [null, NaN, 1e15, -1e15, 0.001, '100']) assert.equal(fundingProjection('2026-12-15', billCycle.items, opening), null);
for (const amount of [null, NaN, 1e15, 0, -1, 0.001, '100']) {
  assert.equal(fundingProjection('2026-12-15', [{ ...billCycle.items[0], amount }]), null);
}
assert.equal(fundingProjection('2026-02-29', []), null, '不接受无效日期');
assert.equal(fundingProjection('2026-12-16', billCycle.items), null, '不接受包含过去交易的待办队列');
assert.equal(fundingProjection('2028-02-01', legacyMonth.items, 1000), null, '固定支出缺日期时不猜缺口时间');
assert.equal(fundingProjection('2027-01-03', monthlyPlans([planOnce(flows[0], '2027-01-03', 5e13)], '2027-01').items, -5e13), null,
  '期初与扣款单笔合法，合计超出安全范围也不推算');

const staged = monthlyPlans([
  planOnce(flows[3], '2027-01-15', 20000), planOnce(flows[0], '2027-01-20', 30000),
  planOnce(flows[2], '2027-01-25', 5000), planOnce(flows[3], '2027-01-30', 20000),
], '2027-01');
const remaining = (day, cash, done) => {
  const start = '2027-01-' + day;
  const { items } = fundingSchedule([staged], start, '2027-01-31', [], done);
  return fundingProjection(start, items, cash);
};
assert.deepEqual(fundingSteps(remaining(15)), [['2027-01-20', 10000], ['2027-01-25', 5000]]);
assert.deepEqual(fundingSteps(remaining(15, 6000)), [['2027-01-20', 4000], ['2027-01-25', 5000]]);
assert.equal(remaining(15, 15000).needed, 0);
assert.equal(remaining(16).needed, 35000, '不把已过日期的工资当作今天仍可用的现金');
assert.deepEqual(fundingSteps(remaining(20, 6000)), [['2027-01-20', 24000], ['2027-01-25', 5000]]);
const paidToday = fundingSchedule([staged], '2027-01-15', '2027-01-20').items[1].key;
assert.deepEqual(fundingSteps(remaining(20, 0, new Set([paidToday]))), [['2027-01-25', 5000]], '缩短区间后仍正确跳过已付的那笔');
assert.equal(remaining(26).needed, 0);
const emptyProjection = remaining(31);
assert.equal(emptyProjection.events.length, 1);
assert.deepEqual([emptyProjection.lowDate, emptyProjection.low, emptyProjection.needed], ['2027-01-31', 0, 0]);

// 未来 30 天含首尾，跨年后仍按新月份的真实排期计算。
const crossYear = fundingSchedule([decemberBills, januaryBills], '2026-12-27', '2027-01-25');
assert.deepEqual(Array.from(crossYear.items, i => i.date), ['2026-12-27', '2027-01-02', '2027-01-15', '2027-01-20']);
const across = fundingProjection('2026-12-27', crossYear.items);
assert.deepEqual(fundingSteps(across), [['2026-12-27', 1200], ['2027-01-02', 6400]]);
assert.deepEqual(fundingGaps(across), [['2026-12-27', '2027-01-15', 19]]);
assert.equal(across.end, 1400);

// 单日试算保留每笔同额收付。临时行与计划共用排序，勾选一笔不影响其他行及原始排期。
const leapDay = '2028-02-29';
const leapMonth = monthlyPlans([{ ...single, plan: makePlan(leapDay, 1, 0, {
  extras: [{ date: leapDay, amount: 1, label: '' }, { date: leapDay, amount: 1, label: '' }],
}) }, ...monthEnd], '2028-02');
const temporary = ['2028-02-28', leapDay, '2028-03-01'].map((date, i) => ({
  key: 'temp-' + i, temporary: true, name: '临时支出', type: 'expense', amount: 2, date,
}));
const originalSchedule = JSON.stringify([leapMonth, temporary]);
const oneDay = fundingSchedule([leapMonth], leapDay, leapDay, temporary);
assert.deepEqual(Array.from(oneDay.items, i => i.amount), [0.1, 2, 1, 1, 1], '同日临时支出优先于收入');
assert.equal(new Set(oneDay.rows.map(row => row.key)).size, 5);
assert.deepEqual(fundingSteps(fundingProjection(leapDay, oneDay.items)), [[leapDay, 2.1]]);
const marked = fundingSchedule([leapMonth], leapDay, leapDay, temporary, new Set(['temp-1', oneDay.items[3].key]));
assert.deepEqual(Array.from(marked.rows, row => row.done), [false, true, false, true, false]);
assert.deepEqual(Array.from(marked.items, row => row.amount), [0.1, 1, 1]);
assert.equal(fundingProjection(leapDay, marked.items).end, 1.9);
assert.equal(fundingSchedule([leapMonth], leapDay, leapDay).rows.length, 4, '移除临时收付不改原排期');
assert.equal(JSON.stringify([leapMonth, temporary]), originalSchedule);

const fixedMonths = [legacyMonth, monthlyPlans([legacyExpense], '2028-03')];
const pendingFixed = fundingSchedule(fixedMonths, leapDay, '2028-03-01');
assert.deepEqual(Array.from(pendingFixed.undated, row => row.month), ['2028-02', '2028-03']);
assert.equal(pendingFixed.items.length, 1);
const settledFixed = fundingSchedule(fixedMonths, leapDay, leapDay, [], new Set([pendingFixed.undated[0].key]));
assert.equal(settledFixed.rows.length, 2);
assert.equal(settledFixed.undated.length, 0, '仅在对应月份的无日期项目已勾选时解除该项阻断');

vm.runInContext(between('const cashValue =', 'function FundingChart('), context);
assert.equal(run("fundMonthEnd('2028-02')"), leapDay);
assert.equal(run("fundDateAt('2026-12-27', 29)"), '2027-01-25');
const adviceOn = day => {
  const today = '2027-01-' + day;
  return context.fundingAdvice(context.fundingEstimate([staged], today, '2027-01-31', 0), today);
};
assert.equal(adviceOn(15).tone, 'warn');
assert.match(adviceOn(15).title, /20 日前需备.*10,000.*追加/);
assert.equal(adviceOn(19).tone, 'urgent');
assert.match(adviceOn(20).title, /今天.*30,000/);
assert.match(adviceOn(24).title, /明天.*5,000/);
assert.equal(adviceOn(26).tone, 'ok', '过去的缺口不继续催款');
assert.equal(adviceOn(31).tone, 'muted', '无计划时保留试算入口');
const unknownDate = context.fundingEstimate(fixedMonths, leapDay, leapDay, 0);
assert.equal(unknownDate.plan, null);
assert.match(unknownDate.issue, /待补日期/);
assert.equal(context.fundingAdvice(unknownDate, leapDay).tone, 'muted');
assert.ok(context.fundingEstimate(fixedMonths, leapDay, leapDay, 0, [], new Set([pendingFixed.undated[0].key])).plan);
assert.equal(context.fundingEstimate([staged], '2027-01-15', '2027-01-31', 1).plan, null, '无效固定金额不显示精确备款');

const inOut = [planOnce(flows[2], '2027-01-03', 8000), planOnce(flows[3], '2027-01-25', 12000)];
const recovered = cashYear(inOut, 5000);
assert.equal(recovered.rows[0].end, 9000);
assert.equal(recovered.rows[0].low, -3000);
assert.equal(recovered.first.date, '2027-01-03');
assert.equal(recovered.topUps[0].amount, 3000);
assert.equal(recovered.required, 8000);
assert.equal(cashYear(inOut, 8000).first, null, '余额恰好为零不报警');
const staggered = cashYear([planOnce(flows[2], '2027-01-02', 20), planOnce(flows[2], '2027-03-06', 90)], 10);
assert.equal(staggered.rows[1].start, -10);
assert.equal(staggered.worst.month, '2027-03');
assert.deepEqual(Array.from(staggered.topUps, item => item.amount), [10, 90], '已覆盖的缺口不重复补入');
assert.equal(staggered.topUps[1].date, '2027-03-06');
const twoDips = cashYear([...inOut, planOnce(flows[2], '2027-01-17', 4000), planOnce(flows[2], '2027-04-15', 12000)], 5000);
assert.equal(twoDips.topUps.length, 1, '一个月有多次扣款，按首次出现缺口的时间备足该月所需');
assert.equal(twoDips.first.date, '2027-01-03');
assert.equal(twoDips.first.amount, 7000);
assert.equal(cashYear(inOut, 10000, 800).rows[11].end, 4400);
const unknownDates = cashYear([...inOut, legacyExpense], 6000);
assert.equal(unknownDates.partial, true);
assert.equal(unknownDates.rows[0].low, null);
assert.equal(unknownDates.rows[0].end, 9999.8);
assert.equal(unknownDates.worst.floor, -2000, '未定日的支出不应掩盖已知日期的缺口');
assert.equal(cashYear([legacyExpense], 0).first.date, '');
assert.equal(cashYear([], -15).first.date, '2027-01-01');
assert.equal(cashYear([], 0).worst.floor, 0);
assert.equal(cashYear([], 1e15).safe, false);
const debtSchedule = [{ ...flows[0], plan: { ...flows[0].plan, end: '2027-03-05', extras: [{date:'2027-02-19',amount:50000,label:'还本'}] } }, flows[1], flows[2]];
const debtYear = cashYear(debtSchedule, 100000);
assert.equal(debtYear.peakDebt, 58000, '不含未关联的房租，也不重复扣除贷款余额');
assert.equal(debtYear.rows[1].end, 22000);
context.endArgs = [debtSchedule, debtYear.rows];
const lastPayment = run('repaymentEnds(...endArgs)');
assert.equal(lastPayment[0].loans[0].debt.id, 'loan');
assert.equal(lastPayment[0].index, 2);
const secondLoan = { ...flows[1], id: 'loan2' };
const sameMonth = { ...flows[0], id: 'second', plan: makePlan('2027-03-01', 100, 0, { debtId: 'loan2' }) };
context.endArgs = [[...debtSchedule, secondLoan, sameMonth], debtYear.rows];
assert.deepEqual(Array.from(run('repaymentEnds(...endArgs)')[0].loans, item => item.debt.id), ['loan2', 'loan'], '同名负债也按账户分别统计，同月按到期日排序');
assert.equal(run('trialCents("-0.01", true)'), -1);
for (const input of ['-1', '1e3', '.001', '1.999', 'a', ' ', '']) {
  context.costInput = input;
  assert.equal(run('trialCents(costInput, false)'), null);
}

const base = { accounts: [{ id: 'cash', name: '现金', type: 'asset', member: '共同' }], records: { '2026-01': { cash: 0 }, '2026-02': { cash: -10 } } };
context.data = base;
assert.equal(run('normalizeImportedData(data).records["2026-02"].cash'), -10);
for (const invalid of [
  { ...base, goals: [null] },
  { ...base, records: { '2026-01': { cash: true } } },
  { ...base, records: { '2026-01': { cash: [] } } },
  { ...base, withdrawalRate: [4] },
  { ...base, records: { '2026-13': { cash: 1 } } },
  { ...base, monthStatus: { '2026-01': 'unexpected' } },
  { ...base, monthMeta: { '2026-01': { actions: [null] } } },
  { ...base, monthMeta: { '2026-01': { pendingAmountDrafts: { ghost: '-' } } } },
  { ...base, goalHistory: { '2026-01': { goal: null } } },
]) {
  context.data = invalid;
  assert.throws(() => run('normalizeImportedData(data)'));
}
context.data = { ...base, monthMeta: { '2026-01': { pendingAmountDrafts: { cash: '-' }, pendingAmountOriginals: { cash: 0 } } } };
assert.equal(run('normalizeImportedData(data).monthMeta["2026-01"].pendingAmountDrafts.cash'), '-');
const closedBook = { ...base, monthStatus: { '2026-01': 'closed' } };
for (const cash of ['', null]) {
  context.data = { ...closedBook, records: { '2026-01': { cash } } };
  assert.throws(() => run('normalizeImportedData(data)'), /2026-01 已结账.*金额不能为空/);
  context.data.monthStatus = { '2026-01': 'draft' };
  assert.equal(run('normalizeImportedData(data).records["2026-01"].cash'), cash);
}
context.data = { ...closedBook, accounts: [...base.accounts, { ...base.accounts[0], id: 'later' }] };
assert.equal(run('normalizeImportedData(data).records["2026-01"].cash'), 0, '历史账户可为零，后来新增的账户不要求补录');
context.data = { ...closedBook, monthMeta: { '2026-01': { pendingAmountDrafts: { cash: '0' } } } };
assert.throws(() => run('normalizeImportedData(data)'), /未确认的金额草稿/);
const repeatedSource = { id: 'trip', name: '旅行', targetDate: '2030-01', targetAmount: 15000, linkedAccountIds: ['cash', 'cash'] };
context.data = { ...base, goals: [repeatedSource] };
assert.throws(() => run('normalizeImportedData(data)'), /旅行.*重复账户/);
assert.equal(run('resolveGoalCurrentAmount(data.goals[0], { cash: 10000 }, data.accounts)'), 10000);
context.data = { ...base, goalHistory: { '2026-01': { trip: repeatedSource } } };
assert.throws(() => run('normalizeImportedData(data)'), /2026-01.*重复账户/);
context.localStorage.getItem = () => '{broken-json';
assert.equal(run('loadSaved().raw'), '{broken-json');
assert.ok(run('loadSaved().error'));
context.localStorage.getItem = () => null;
assert.equal(run('loadSaved().error'), null);
context.localStorage.getItem = () => { throw new Error('storage unavailable'); };
assert.equal(run('loadSaved().error'), 'storage unavailable');
assert.equal(run('markLaterMonthsForReview({}, "2026-01", {"2026-01":{},"2026-02":{},"2026-03":{}}, {"2026-02":"closed","2026-03":"draft"})["2026-02"].reviewRequired'), true);
assert.equal(run('markLaterMonthsForReview({}, "2026-01", {"2026-03":{}}, {"2026-03":"draft"})["2026-03"]'), undefined);
assert.equal(run('cleanAccountMeta({"2026-01":{pendingAmountDrafts:{cash:"-"},reviewedBalanceIds:["cash"],changeReasons:{cash:"其他"}}}, "cash")["2026-01"].reviewedBalanceIds.length'), 0);
assert.equal(run('cleanAccountMeta({"2026-01":{pendingAmountDrafts:{cash:"-"},reviewedBalanceIds:["cash"]}}, "cash", true)["2026-01"].reviewedBalanceIds.length'), 1);

context.currentImportRecords = { '2026-03': { cash: 0 }, '2026-01': { cash: 100 }, '2026-04': { cash: -10 } };
context.incomingImportRecords = { '2026-02': { cash: 100 }, '2026-01': { cash: 90 } };
let importComparison = run('getImportRecordComparison(currentImportRecords, incomingImportRecords)');
assert.equal(importComparison.currentReadable, true);
assert.equal(importComparison.currentLatestMonth, '2026-04');
assert.equal(importComparison.importedLatestMonth, '2026-02');
assert.deepEqual(Array.from(importComparison.removedMonths), ['2026-03', '2026-04'], '预览列出当前存在但备份没有的月份，包括零值和负值记录');
assert.equal(importComparison.currentMonthCount, 3);
context.incomingImportRecords['2026-05'] = {};
importComparison = run('getImportRecordComparison(currentImportRecords, incomingImportRecords)');
assert.equal(importComparison.importedLatestMonth, '2026-05');
assert.equal(importComparison.removedMonths.length, 2, '备份截至月份较新也应提示中间缺失月份');
context.currentImportRecords['2026-06'] = {};
importComparison = run('getImportRecordComparison(currentImportRecords, incomingImportRecords)');
assert.equal(importComparison.currentLatestMonth, '2026-06', '比较调用读取当前最新记录而非文件选择时快照');
assert.equal(importComparison.removedMonths.length, 3);
assert.equal(run('getImportRecordComparison({}, incomingImportRecords).currentLatestMonth'), null);
assert.equal(run('getImportRecordComparison({}, incomingImportRecords).currentMonthCount'), 0);
assert.equal(run('getImportRecordComparison(currentImportRecords, {}).importedLatestMonth'), null);
assert.equal(run('getImportRecordComparison(currentImportRecords, {}).removedMonths.length'), 4);
importComparison = run('getImportRecordComparison(null, incomingImportRecords)');
assert.equal(importComparison.currentReadable, false, '恢复损坏数据时明确不可比较，不使用演示记录');
assert.equal(importComparison.currentMonthCount, null);
assert.equal(importComparison.currentLatestMonth, null);
assert.equal(importComparison.removedMonths.length, 0);
assert.equal(importComparison.importedLatestMonth, '2026-05');
assert.equal(run('getImportRecordComparison(incomingImportRecords, incomingImportRecords).removedMonths.length'), 0);

const stored = { raw: null, reads: 0, writes: 0, mode: 'normal' };
context.localStorage = {
  getItem() {
    stored.reads += 1;
    if (stored.mode === 'read-error' || (stored.mode === 'verify-error' && stored.reads > 1)) throw new Error('读取失败');
    return stored.raw;
  },
  setItem(key, value) {
    stored.writes += 1;
    if (stored.mode === 'write-error') throw new Error('写入失败');
    if (stored.mode === 'silent') return;
    stored.raw = stored.mode === 'overwritten' ? '另一页面的新数据' : value;
  },
};
const save = (payload, expected) => {
  context.savePayload = payload;
  context.saveExpected = expected;
  return run('saveFinancialData(savePayload, saveExpected)');
};
const initialRaw = JSON.stringify(base);
const updatedRaw = JSON.stringify({ ...base, records: { '2026-01': { cash: 200 } } });
let saveResult = save(initialRaw, null);
assert.equal(saveResult.status, 'saved');
assert.equal(saveResult.raw, initialRaw);
assert.equal(stored.reads, 2, '写入后必须读回校验');
assert.equal(stored.writes, 1);
stored.writes = 0;
assert.equal(save(updatedRaw, null).status, 'conflict');
assert.equal(stored.writes, 0, '旧页面发现版本冲突后不能覆盖本机数据');
assert.equal(stored.raw, initialRaw);
assert.equal(save(initialRaw, initialRaw).status, 'saved');
assert.equal(stored.writes, 0, '未改变的内容无需重复写入');
for (const mode of ['read-error', 'write-error', 'silent']) {
  stored.raw = initialRaw;
  stored.mode = mode;
  assert.equal(save(updatedRaw, initialRaw).status, 'error', `${mode} 必须保留未保存状态`);
  assert.equal(stored.raw, initialRaw);
  stored.mode = 'normal';
  assert.equal(save(updatedRaw, initialRaw).status, 'saved', `${mode} 恢复后可以重试`);
  assert.equal(stored.raw, updatedRaw);
}
stored.raw = initialRaw;
stored.mode = 'overwritten';
assert.equal(save(updatedRaw, initialRaw).status, 'conflict');
assert.equal(stored.raw, '另一页面的新数据', '写后校验发现第三份数据时不能回滚覆盖它');
Object.assign(stored, { raw: initialRaw, reads: 0, writes: 0, mode: 'verify-error' });
assert.equal(save(updatedRaw, initialRaw).status, 'unverified', '写入返回后读回失败须保留待确认状态');
const verifyWrite = run('verifyFinancialWrite');
assert.equal(stored.raw, updatedRaw);
assert.equal(verifyWrite(updatedRaw, initialRaw).status, 'unverified', '持续无法读取时不得假定写入失败');
stored.mode = 'normal';
assert.equal(verifyWrite(updatedRaw, initialRaw).status, 'saved');
stored.raw = '其他页面的变更';
assert.equal(verifyWrite(updatedRaw, initialRaw).status, 'conflict');
stored.raw = initialRaw;
assert.equal(verifyWrite(updatedRaw, initialRaw).status, 'error');
assert.equal(stored.writes, 1, '校验只读取，不重复写入或回滚');
const tabA = vm.createContext({ localStorage: context.localStorage, payload: updatedRaw, expectedRaw: initialRaw });
const tabB = vm.createContext({ localStorage: context.localStorage, expectedRaw: initialRaw,
  payload: JSON.stringify({ ...base, lastExportAt: '2026-10-04T00:00:00.000Z' }) });
for (const tab of [tabA, tabB]) vm.runInContext(between('const STORAGE_KEY =', '// ---------- 演示数据 ----------'), tab);
assert.equal(vm.runInContext('saveFinancialData(payload, expectedRaw).status', tabA), 'saved');
stored.writes = 0;
assert.equal(vm.runInContext('saveFinancialData(payload, expectedRaw).status', tabB), 'conflict', '旧标签页仅更新导出时间也必须检测到冲突');
assert.equal(stored.writes, 0);
assert.equal(stored.raw, updatedRaw);

const sourceGoal = { id: 'source-goal', name: '目标', goalType: 'standard', targetAmount: '200000', currentAmount: '800', targetDate: '2030-12', linkedAccountIds: ['cash'] };
const goalDraftContext = vm.createContext({
  draft: { ...sourceGoal, linkedAccountIds: [...sourceGoal.linkedAccountIds] }, emptyDraft: { currentAmount: '', linkedAccountIds: [] },
  accounts: [{ id: 'cash', type: 'asset', category: 'cash' }, { id: 'other', type: 'asset', category: 'cash' }],
  latestRec: { cash: 100000, other: 30000 }, changeGoalDraftSource: run('changeGoalDraftSource'),
  isActive: run('isActive'), isGoalSource: run('isGoalSource'), validMonth: run('validMonth'),
  clearFieldError: () => {}, setEditingId: () => {}, setError: () => {}, setFormOpen: () => {},
  manualAmountNotice: false, goals: [sourceGoal], editingId: 'source-goal', coverageMonthsTarget: 6,
  requestAnimationFrame: (callback) => callback(), document: { getElementById: () => ({ focus() {} }) },
  setGoals: () => { throw new Error('切换来源、取消或非法金额不能改写正式目标'); },
});
goalDraftContext.assetAccounts = goalDraftContext.accounts;
goalDraftContext.setDraft = (draft) => { goalDraftContext.draft = draft; };
goalDraftContext.setManualAmountNotice = (notice) => { goalDraftContext.manualAmountNotice = notice; };
goalDraftContext.setFieldErrors = (errors) => { goalDraftContext.fieldErrors = errors; };
vm.runInContext(between('  const changeSource =', '  const saveGoal =').replace('const changeSource', 'this.changeSource'), goalDraftContext);
vm.runInContext(between('  const cancelEdit =', '  const confirmDelete =').replace('const cancelEdit', 'this.cancelEdit'), goalDraftContext);
const sourceGoalBefore = JSON.stringify(sourceGoal);
vm.runInContext('changeSource("cash", false)', goalDraftContext);
assert.equal(goalDraftContext.draft.currentAmount, '100000', '最后一个正常来源解除时保留当前可见汇总额，而非旧手动金额');
assert.equal(goalDraftContext.manualAmountNotice, true);
vm.runInContext('cancelEdit()', goalDraftContext);
assert.equal(goalDraftContext.manualAmountNotice, false, '取消清除模式切换提示');
assert.equal(goalDraftContext.draft.currentAmount, '');
assert.equal(JSON.stringify(sourceGoal), sourceGoalBefore, '取消来源修改保留正式目标');
goalDraftContext.draft = { ...sourceGoal, linkedAccountIds: ['cash', 'other'] };
vm.runInContext('changeSource("cash", false)', goalDraftContext);
assert.deepEqual(Array.from(goalDraftContext.draft.linkedAccountIds), ['other']);
assert.equal(goalDraftContext.draft.currentAmount, '800', '仍有来源时不改手动草稿，继续自动汇总');
assert.equal(goalDraftContext.manualAmountNotice, false);
vm.runInContext('changeSource("other", false)', goalDraftContext);
assert.equal(goalDraftContext.draft.currentAmount, '30000', '最后解除时使用最后剩余来源当时的余额');
goalDraftContext.draft = { ...sourceGoal, linkedAccountIds: ['cash'] };
goalDraftContext.latestRec.cash = 0;
vm.runInContext('changeSource("cash", false)', goalDraftContext);
assert.equal(goalDraftContext.draft.currentAmount, '0', '零余额明确带入0，不回退旧值或空值');
goalDraftContext.draft = { ...sourceGoal, linkedAccountIds: ['deleted'] };
vm.runInContext('changeSource("deleted", false)', goalDraftContext);
assert.equal(goalDraftContext.draft.currentAmount, '0', '失效来源解除同样保留切换前显示的零汇总');
assert.equal(goalDraftContext.manualAmountNotice, true);
goalDraftContext.draft = { ...sourceGoal, linkedAccountIds: ['cash'] };
goalDraftContext.latestRec.cash = -100;
vm.runInContext('changeSource("cash", false)', goalDraftContext);
assert.equal(goalDraftContext.draft.currentAmount, '-100', '负余额原样带入草稿，由原有提交校验处理');
vm.runInContext(between('  const saveGoal =', '  const editGoal =').replace('const saveGoal', 'this.saveGoal'), goalDraftContext);
vm.runInContext('saveGoal()', goalDraftContext);
assert.equal(goalDraftContext.fieldErrors.currentAmount, '当前已准备金额不能为负数');
let relinkedGoal;
goalDraftContext.setGoals = (update) => { relinkedGoal = update(goalDraftContext.goals)[0]; };
vm.runInContext('changeSource("other", true); saveGoal()', goalDraftContext);
assert.ok(relinkedGoal, '重新关联正余额来源后不被已隐藏的负数手动草稿阻止保存');
assert.deepEqual(Array.from(relinkedGoal.linkedAccountIds), ['other']);
assert.equal(goalDraftContext.fieldErrors.currentAmount, undefined);
assert.equal(goalDraftContext.manualAmountNotice, false, '恢复自动汇总并保存后清除手动切换提示');
assert.equal(run('resolveGoalCurrentAmount')(relinkedGoal, goalDraftContext.latestRec, goalDraftContext.accounts), 30000);

let submittedGoals;
goalDraftContext.setGoals = (update) => { submittedGoals = update(goalDraftContext.goals); };
for (const targetDate of ['20270-03', '2030-00', '2030-13', '']) {
  goalDraftContext.draft = { ...sourceGoal, targetDate };
  vm.runInContext('saveGoal()', goalDraftContext);
  assert.equal(submittedGoals, undefined, '不能将无效目标日期写入账本：' + targetDate);
  assert.ok(goalDraftContext.fieldErrors.targetDate, '错误应定位到目标日期');
  context.data = { ...base, goals: [{ ...sourceGoal, targetDate }] };
  assert.throws(() => run('normalizeImportedData(data)'), /目标日期/);
}
goalDraftContext.draft = { ...sourceGoal, targetDate: '2030-03' };
vm.runInContext('saveGoal()', goalDraftContext);
assert.ok(submittedGoals, '修正月份后应允许保存目标');
assert.equal(save(JSON.stringify({ ...base, goals: submittedGoals }), stored.raw).status, 'saved');
assert.equal(run('loadSaved().data.goals[0].targetDate'), '2030-03', '目标保存后的真实载入校验应通过');
goalDraftContext.accounts = [...goalDraftContext.assetAccounts,
  { id: 'legacy', type: 'liability', name: '旧来源' }, { id: 'disabled', type: 'asset', active: false },
  { id: 'stock', type: 'asset', category: 'investment' }, { id: 'home', type: 'asset', category: 'fixed' }];
goalDraftContext.assetAccounts = goalDraftContext.accounts.filter(account => account.type === 'asset');
goalDraftContext.latestRec.legacy = 70000;
goalDraftContext.draft = { ...sourceGoal, goalType: 'emergency', linkedAccountIds: ['legacy', 'gone', 'stock'] };
const sourceChoices = vm.runInContext(`(() => {
  ${between('  const visibleAssetAccounts =', '  const sortedGoals =')}
  return { visible: visibleAssetAccounts.map(account => account.id), unavailableSourceIds };
})()`, goalDraftContext);
assert.deepEqual(Array.from(sourceChoices.visible), ['cash', 'other', 'stock'], '已关联的投资可取消，不能新选停用或固定资产');
assert.deepEqual(Array.from(sourceChoices.unavailableSourceIds), ['legacy', 'gone'], '非资产账户和已删除账户都必须有解除入口');
submittedGoals = undefined;
vm.runInContext('changeSource("stock", false); changeSource("gone", false); saveGoal()', goalDraftContext);
assert.equal(submittedGoals, undefined, '编辑目标时不能把非资产账户当成现金来源');
vm.runInContext('changeSource("legacy", false); saveGoal()', goalDraftContext);
assert.deepEqual(Array.from(submittedGoals[0].linkedAccountIds), []);
assert.equal(submittedGoals[0].currentAmount, 0, '解除最后一个非资产来源时转为手动金额，不计入负债余额');

context.goalAccounts = [
  { id: 'cash', type: 'asset', category: 'cash', active: false },
  { id: 'new-cash', type: 'asset', category: 'cash' },
];
context.currentGoals = [
  { id: 'manual', name: '今天的手动目标', targetAmount: 200000, currentAmount: 30000, targetDate: '2030-12', goalType: 'standard' },
  { id: 'linked', name: '今天的应急目标', targetAmount: 120000, targetDate: '2030-11', goalType: 'emergency', coverageMonthsTarget: 12, linkedAccountIds: ['new-cash'] },
  { id: 'new-goal', name: '后来新增目标', targetAmount: 50000, currentAmount: 500, targetDate: '2031-12' },
];
context.oldSnapshots = {
  manual: { name: '旧手动目标', targetAmount: 100000, currentAmount: 10000, targetDate: '2028-01', goalType: 'standard', linkedAccountIds: [] },
  linked: { name: '旧应急目标', targetAmount: 60000, currentAmount: 20000, targetDate: '2028-02', goalType: 'emergency', coverageMonthsTarget: 6, linkedAccountIds: ['cash'] },
  removed: { name: '后来已删除目标', targetAmount: 30000, currentAmount: 1000, targetDate: '2028-03', linkedAccountIds: [] },
};
context.goalRecord = { cash: 25000, 'new-cash': 90000 };
const oldSnapshotCopy = JSON.stringify(context.oldSnapshots);
const revisedSnapshots = run('buildGoalSnapshots(currentGoals, goalRecord, goalAccounts, oldSnapshots)');
assert.deepEqual(JSON.parse(JSON.stringify(revisedSnapshots.manual)), context.oldSnapshots.manual, '重新结账保留当时手动金额、计划与日期');
assert.deepEqual(JSON.parse(JSON.stringify(revisedSnapshots.linked)), { ...context.oldSnapshots.linked, currentAmount: 25000 }, '只按旧资金来源修正关联余额');
assert.equal(revisedSnapshots['new-goal'], undefined, '后来新增目标不进入旧月份');
assert.equal(revisedSnapshots.removed.name, '后来已删除目标');
assert.equal(JSON.stringify(context.oldSnapshots), oldSnapshotCopy, '重算不修改原快照对象');
assert.equal(Object.keys(run('buildGoalSnapshots(currentGoals, goalRecord, goalAccounts, {})')).length, 0, '原先没有目标的旧月份继续保持空快照');
const firstSnapshots = run('buildGoalSnapshots(currentGoals, goalRecord, goalAccounts)');
assert.equal(firstSnapshots.manual.currentAmount, 30000);
assert.equal(firstSnapshots.manual.targetAmount, 200000);
assert.equal(firstSnapshots.linked.currentAmount, 90000);
assert.equal(firstSnapshots.linked.coverageMonthsTarget, 12);
assert.equal(firstSnapshots['new-goal'].targetDate, '2031-12');
const deleteGoalContext = vm.createContext({
  goals: context.currentGoals, goalHistory: { '2026-01': context.oldSnapshots, '2026-02': firstSnapshots },
  deleteId: 'linked', editingId: null, setDeleteId: () => {},
});
deleteGoalContext.setGoals = (update) => { deleteGoalContext.goals = update(deleteGoalContext.goals); };
deleteGoalContext.setGoalHistory = (update) => { deleteGoalContext.goalHistory = update(deleteGoalContext.goalHistory); };
const historyBeforeDeletion = JSON.stringify(deleteGoalContext.goalHistory);
vm.runInContext(between('  const confirmDelete = () => {', '\n\n  return (') + 'confirmDelete()', deleteGoalContext);
assert.deepEqual(deleteGoalContext.goals.map(goal => goal.id), ['manual', 'new-goal']);
assert.equal(JSON.stringify(deleteGoalContext.goalHistory), historyBeforeDeletion, '删除当前目标不清除任何月份的目标快照');
const buildSnapshots = run('buildGoalSnapshots');
assert.equal(buildSnapshots(deleteGoalContext.goals, context.goalRecord, context.goalAccounts).linked, undefined, '新月份不再记录删除的目标');
assert.equal(buildSnapshots(deleteGoalContext.goals, context.goalRecord, context.goalAccounts, deleteGoalContext.goalHistory['2026-01']).linked.currentAmount, 25000, '重结仍按删除前原来源更新目标余额');
const reclassify = vm.createContext({
  accounts: [{ id: 'cash', type: 'asset', category: 'cash' }], goals: [],
  recordAmount: run('recordAmount'), isGoalSource: run('isGoalSource'), getAssetCategory: run('getAssetCategory'),
  records: { '2026-01': { cash: 20000 }, '2026-02': { cash: 20000 }, '2026-03': { cash: -100 },
    '2026-04': { cash: 0 }, '2026-05': { cash: 500 }, '2026-06': { cash: 20000 }, '2026-07': { cash: 20000 } },
  goalHistory: { '2026-01': context.oldSnapshots, '2026-02': { normal: { ...context.oldSnapshots.linked, goalType: 'standard' } },
    '2026-03': { linked: { ...context.oldSnapshots.linked, currentAmount: -100 } },
    '2026-04': { linked: { ...context.oldSnapshots.linked, currentAmount: 0 } },
    '2026-05': { manual: context.oldSnapshots.manual }, '2026-07': context.oldSnapshots },
  monthMeta: { '2026-01': { planAmounts: {} }, '2026-07': { reopenedAt: '2026-10-04' } }, setModal: () => {},
});
reclassify.monthStatus = Object.fromEntries(Object.keys(reclassify.records).map(month => [month, month === '2026-07' ? 'draft' : 'closed']));
reclassify.setAccounts = update => { reclassify.accounts = update(reclassify.accounts); };
reclassify.setMonthMeta = update => { reclassify.monthMeta = update(reclassify.monthMeta); };
vm.runInContext(between('  const save = (acc) => {', '  const sections =').replace('const save', 'this.saveAccount'), reclassify);
const flaggedMonths = () => Object.keys(reclassify.monthMeta).filter(month => reclassify.monthMeta[month].reviewRequired).sort();
const beforeCategoryChange = JSON.stringify(reclassify.goalHistory);
reclassify.saveAccount({ ...reclassify.accounts[0], member: '共同' });
assert.deepEqual(flaggedMonths(), [], '仅改成员不影响快照计入口径');
reclassify.saveAccount({ ...reclassify.accounts[0], category: 'investment' });
assert.deepEqual(flaggedMonths(), ['2026-01', '2026-03'], '现金改投资只复核有非零余额的已结账应急快照，包括已删除目标');
assert.ok(reclassify.monthMeta['2026-01'].planAmounts);
assert.equal(buildSnapshots([], reclassify.records['2026-01'], reclassify.accounts, context.oldSnapshots).linked.currentAmount, 0);
reclassify.monthMeta['2026-01'].reviewReason = '历史修正';
reclassify.saveAccount({ ...reclassify.accounts[0], category: 'fixed' });
assert.deepEqual(flaggedMonths(), ['2026-01', '2026-02', '2026-03'], '投资改固定资产还影响普通目标');
reclassify.saveAccount({ ...reclassify.accounts[0], category: 'cash' });
assert.equal(reclassify.monthMeta['2026-01'].reviewReason, '历史修正', '保留已有复核原因');
assert.equal(JSON.stringify(reclassify.goalHistory), beforeCategoryChange, '调整分类不改写快照原文');
context.goalRecord.cash = 0;
assert.equal(run('buildGoalSnapshots(currentGoals, goalRecord, goalAccounts, oldSnapshots).linked.currentAmount'), 0);
context.goalRecord.cash = -100;
assert.equal(run('buildGoalSnapshots(currentGoals, goalRecord, goalAccounts, oldSnapshots).linked.currentAmount'), -100);

context.closingFixture = [
  { id: 'old-disabled', type: 'asset', active: false },
  { id: 'old-empty', type: 'income', active: false },
  { id: 'old-null', type: 'expense' },
  { id: 'later-enabled', type: 'asset' },
  { id: 'unused-disabled', type: 'asset', active: false },
];
context.closingRecord = { 'old-disabled': 0, 'old-empty': '', 'old-null': null };
assert.deepEqual(Array.from(run('getClosingAccounts(closingFixture, closingRecord, true).map((account) => account.id)')),
  ['old-disabled', 'old-empty', 'old-null'], '历史包含该月停用和空值账户，排除后增账户');
assert.equal(run('hasRecordValue(closingRecord, "old-empty")'), false, '保留空字段供结账完整性检查阻断');
assert.equal(run('hasRecordValue(closingRecord, "old-null")'), false);
assert.deepEqual(Array.from(run('getClosingAccounts(closingFixture, closingRecord, false).map((account) => account.id)')),
  ['old-disabled', 'old-empty', 'old-null', 'later-enabled'], '当前月包含启用账户及当月已有停用账户');
assert.equal(run('getClosingAccounts(closingFixture, {}, true).length'), 0);

const preserveAccountsBody = between('  const isHistorical = sel < latestMonth;', '  const closingAccounts =');
const snapshotCall = source.match(/setGoalHistory\(\(prev\) => \(\{ \.\.\.prev, \[sel\]: (buildGoalSnapshots[^\n]+) \}\)\);/)?.[1];
assert.ok(snapshotCall, '找不到结账快照调用');
const latestSnapshots = (reopenedAt) => {
  context.latestMonthMeta = reopenedAt ? { reopenedAt } : {};
  return run(`(() => {
    const sel = '2026-09', latestMonth = sel;
    const monthStatus = { [sel]: 'draft' }, monthMeta = { [sel]: latestMonthMeta };
    const prev = {}, goals = currentGoals, rec = goalRecord, accounts = goalAccounts;
    ${preserveAccountsBody}
    return ${snapshotCall};
  })()`);
};
assert.equal(Object.keys(latestSnapshots('2026-10-04')).length, 0, '旧版最新月份重新编辑且没有快照时，不用今天目标补写历史');
assert.equal(Object.keys(latestSnapshots(null)).length, context.currentGoals.length, '最新月份首次结账仍记录当前目标');

let calendarParts = [2026, 9, 4, 12];
class ScenarioDate extends Date {
  constructor(...args) { super(...(args.length ? args : calendarParts)); }
}
const monthlyContext = vm.createContext({ Date: ScenarioDate, latest: null, accounts: base.accounts, monthStatus: {} });
vm.runInContext(between('function nextMonth(', 'function resolveGoalCurrentAmount('), monthlyContext);
const monthlyActionBody = between('  const currentDate = new Date();', '  const exportData =');
const monthlyState = (month, status = 'closed') => {
  monthlyContext.latest = month ? { month } : null;
  monthlyContext.monthStatus = month ? { [month]: status } : {};
  return vm.runInContext(`(() => {${monthlyActionBody}\nreturn { currentMonth, lastCompletedMonth, dataIsStale, monthlyAction }; })()`, monthlyContext);
};
let reminder = monthlyState('2026-09');
assert.equal(reminder.currentMonth, '2026-10');
assert.equal(reminder.lastCompletedMonth, '2026-09');
assert.equal(reminder.monthlyAction, null, '十月四日九月已结账时不催促录入未结束的十月');
assert.equal(reminder.dataIsStale, false);
reminder = monthlyState('2026-08');
assert.equal(reminder.monthlyAction.button, '补充月度记录');
assert.match(reminder.monthlyAction.detail, /从 2026-09 按顺序补充记录/);
assert.equal(reminder.dataIsStale, true);
reminder = monthlyState('2026-09', 'draft');
assert.equal(reminder.monthlyAction.button, '继续结账');
assert.match(reminder.monthlyAction.detail, /2026-09 仍在录入中/);
calendarParts = [2027, 0, 4, 12];
reminder = monthlyState('2026-12');
assert.equal(reminder.lastCompletedMonth, '2026-12');
assert.equal(reminder.monthlyAction, null, '跨年一月仍以上年十二月是否完成为准');
reminder = monthlyState('2026-11');
assert.equal(reminder.monthlyAction.button, '补充月度记录');
assert.match(reminder.monthlyAction.detail, /从 2026-12 按顺序补充记录/);
reminder = monthlyState(null);
assert.equal(reminder.monthlyAction.title, '建立首个月份');
assert.equal(reminder.monthlyAction.button, '开始月度结账');
monthlyContext.accounts = [];
assert.equal(monthlyState(null).monthlyAction, null, '无账户时不提前显示结账入口');

const fireEstimateContext = vm.createContext({ withdrawalRate: 4, fire: {} });
const fireDisplayBody = between('  const hasFireExpenseData =', '  const fireScenarios =');
const fireDisplay = (annualExp, invest = 0, years = 0) => {
  fireEstimateContext.fire = { annualExp, invest, years, annualSaved: 12000 };
  return vm.runInContext(`(() => {${fireDisplayBody} return { hasFireExpenseData, yearsText, scenario: projectFireScenario(0.04, 0.02) }; })()`, fireEstimateContext);
};
for (const invalidExpense of [undefined, null, 0, -1200, NaN]) {
  const display = fireDisplay(invalidExpense);
  assert.equal(display.hasFireExpenseData, false);
  assert.match(display.yearsText, /缺少有效支出数据/);
  assert.equal(display.scenario, null, '无有效支出时情景推演不能宣告已覆盖目标');
}
assert.match(fireDisplay(12000, 300000, 0).yearsText, /已达成/);
assert.equal(fireDisplay(12000, 300000, 0).scenario.months, 0);
assert.match(fireDisplay(12000, 100000, 10).yearsText, /约 10.0 年/);
assert.ok(fireDisplay(12000, 100000, 10).scenario.months > 0);
assert.match(fireDisplay(12000, 0, null).yearsText, /按当前储蓄速度暂难达成/);

const overviewContext = vm.createContext({
  accounts: [{ id: 'emergency-cash', type: 'asset', category: 'cash' }], rec: { 'emergency-cash': 60000 },
  goals: [
    { id: 'emergency', goalType: 'emergency', targetAmount: 60000, targetDate: '2026-12', linkedAccountIds: ['emergency-cash'], coverageMonthsTarget: 6, priority: 'high' },
    { id: 'second', targetAmount: 110000, currentAmount: 0, targetDate: '2026-12', priority: 'medium' },
    { id: 'third', targetAmount: 33000, currentAmount: 0, targetDate: '2026-12', priority: 'medium' },
    { id: 'later', targetAmount: 1100000, currentAmount: 0, targetDate: '2026-12', priority: 'low' },
  ],
  goalPriorityOrder: { high: 0, medium: 1, low: 2 }, recentAvgExp: 20000,
  recentMonths: [{ saved: 20000 }], resolveGoalCurrentAmount: run('resolveGoalCurrentAmount'),
  Date: class extends Date { constructor(...args) { super(...(args.length ? args : [2026, 0, 1])); } },
});
vm.runInContext(between('function getGoalProgress(', 'function actionMetricChange('), overviewContext);
vm.runInContext(between('function getGoalProgress(', 'function actionMetricChange('), context);
context.goalBaseline = { month: '2026-01', currentAmount: 1000, targetAmount: 10000, targetDate: '2026-04' };
const compareAt = (month, currentAmount) => {
  context.nextSnapshot = { month, currentAmount };
  return run('compareGoalSnapshots(goalBaseline, nextSnapshot)');
};
assert.equal(compareAt('2026-02', 5000).plannedIncrease, 3000);
assert.equal(compareAt('2026-04', 10000).plannedIncrease, 9000);
assert.equal(compareAt('2026-04', 10000).skippedDeadline, false);
const afterDeadline = compareAt('2026-06', 11000);
assert.equal(afterDeadline.plannedIncrease, 9000, '跨过到期日也不超过原缺口');
assert.equal(afterDeadline.actualIncrease, 10000, '不截断真实余额变化');
assert.equal(afterDeadline.skippedDeadline, true);
context.goalBaseline.targetDate = '2025-12';
assert.equal(compareAt('2026-02', 0).plannedIncrease, null, '上次记录已经到期');
context.goalBaseline.currentAmount = 10000;
assert.equal(compareAt('2026-02', 0).plannedIncrease, 0, '已完成目标保留零缺口');
const overviewGoalBody = between('  const goalNow =', '  const missingLatestAccounts =');
const overviewGoals = () => vm.runInContext(`(() => {${overviewGoalBody} return { goalPlans, activeGoalPlans, coverageReviewCount, totalMonthlyNeed, goalMonthlyBalance }; })()`, overviewContext);
let overviewGoalState = overviewGoals();
assert.equal(overviewGoalState.goalPlans[0].progress, 1, '应急资金金额已达标');
assert.equal(overviewGoalState.goalPlans[0].coverageMonths, 3, '保障程度仍按当前平均支出计算');
assert.equal(overviewGoalState.goalPlans[0].coverageShortfall, true);
assert.equal(overviewGoalState.coverageReviewCount, 1);
assert.equal(overviewGoalState.totalMonthlyNeed, 13000, '首页只显示两项目标，但投入汇总仍包含全部优先与正常目标');
assert.equal(overviewGoalState.goalMonthlyBalance, 7000);
overviewContext.rec['emergency-cash'] = -1000;
overviewGoalState = overviewGoals();
assert.equal(overviewGoalState.goalPlans[0].coverageMonths, 0, '负资金余额沿用原目标计算口径，不产生负进度');
overviewContext.rec['emergency-cash'] = 60000;
for (const expense of [0, -100]) {
  overviewContext.recentAvgExp = expense;
  overviewGoalState = overviewGoals();
  assert.equal(overviewGoalState.goalPlans[0].coverageMonths, null);
  assert.ok(overviewGoalState.activeGoalPlans.some(goal => goal.id === 'emergency'), '没有有效支出时应急保障仍需核对，不能仅凭金额完成判定全部完成');
  assert.equal(overviewGoalState.coverageReviewCount, 1);
}
const cashTrendBody = between('  const cashTrend =', '  const cashTotals =');
const cashTrendState = vm.runInNewContext(`(() => {${cashTrendBody} return cashTrend; })()`, {
  nextMonth: month => month === '2026-01' ? '2026-02' : '2026-04',
  chartData: [
    { month: '2026-01', label: '1月', inc: 0, exp: 10000, saved: -10000 },
    { month: '2026-03', label: '3月', inc: 10000, exp: 20000, saved: -10000 },
  ],
});
assert.equal(cashTrendState[0].储蓄率, null, '最近一期摘要遇到零收入不显示虚假储蓄率');
assert.equal(cashTrendState[1].储蓄率, -1);
assert.equal(cashTrendState[1].结余, -1);
assert.equal(cashTrendState[1].比较口径, '较上次记录');
const chartWidthBody = between('  const monthlyChartMinWidth =', '  const assetTrend =');
for (const count of [1, 3, 12, 15]) {
  assert.equal(vm.runInNewContext(`(() => {${chartWidthBody} return monthlyChartMinWidth; })()`, { chartData: Array(count) }), count * 64, '少量记录不再强制占用640px');
}

const annualBody = between('  const annual = useMemo(() => {', '  }, [series]);').replace('  const annual = useMemo(() => {', '');
context.series = [];
assert.equal(run(`(() => {${annualBody}})()`).length, 0);
context.series = [
  { month: '2026-01', nw: 100, saved: 10, inc: 10, exp: 0, nonCashChange: 0, netChange: null, liab: 0 },
  { month: '2026-03', nw: 110, saved: 15, inc: 15, exp: 0, nonCashChange: -5, netChange: 10, liab: 0 },
];
const annual = run(`(() => {${annualBody}})()`)[0];
assert.equal(annual.saved, 25);
assert.equal(annual.growth, 10);
assert.equal(annual.growthSaved, 15);
assert.equal(annual.missingMonths[0], '2026-02');
assert.equal(annual.savingsRate, 1);
context.series = [{ month: '2026-01', nw: 0, saved: -10, inc: 0, exp: 10, nonCashChange: 0, netChange: null, liab: 0 }];
const first = run(`(() => {${annualBody}})()`)[0];
assert.equal(first.growth, 0);
assert.equal(first.saved, -10);
assert.equal(first.savingsRate, null);
context.series.push({ month: '2027-01', nw: -20, saved: -10, inc: 0, exp: 10, nonCashChange: -10, netChange: -20, liab: 20 });
const secondYear = run(`(() => {${annualBody}})()`)[1];
assert.equal(secondYear.growth, -20);
assert.equal(secondYear.yoyAbs, -20);
assert.equal(secondYear.yoyPct, null);
assert.equal(secondYear.comparisonYear, '2026');
assert.equal(secondYear.comparisonMonth, '2026-01', '年度比较标注此前实际记录月份');
assert.equal(secondYear.savingsRate, null);
const trendBody = between('  const trend = chartData.map', '  const cashTrend =');
const growthBody = between('  const growthTrend =', '  const monthlyChartMinWidth =');
for (const start of [-100000, 0, 100000]) {
  context.series = [
    { month: '2025-12', nw: start, saved: 12000, inc: 20000, exp: 8000, nonCashChange: 0, netChange: null, liab: 0 },
    { month: '2026-01', nw: start + 50000, saved: 10000, inc: 20000, exp: 10000, nonCashChange: 40000, netChange: 50000, liab: 0 },
  ];
  const annualChange = run(`(() => {${annualBody}})()`)[1];
  const expectedRate = start > 0 ? 0.5 : null;
  assert.equal(annualChange.yoyPct, expectedRate);
  assert.equal(annualChange.yoyAbs, 50000);
  const monthlyChange = run(`(() => {const chartData = series; ${trendBody} return trend[1];})()`);
  assert.equal(monthlyChange.环比比例, expectedRate);
  assert.equal(monthlyChange.环比金额, 5);
  for (const records of ['series', 'series.slice(1)']) {
    const trend = run(`(() => {const chartData = ${records}; ${growthBody} return growthTrend;})()`);
    assert.deepEqual(Array.from(trend, r => r.fullMonth), ['2026-01'], '不画整本首月，保留显示区间第一条有基线的记录');
    assert.equal(trend[0].结余金额 + trend[0].非收支变化金额, annualChange.growth);
  }
}

context.months = [];
context.records = {};
context.monthStatus = {};
context.accounts = base.accounts;
context.nextMonth = () => '2026-02';
context.setRecords = (update) => { context.records = update(context.records); };
context.setMonthStatus = (update) => { context.monthStatus = update(context.monthStatus); };
context.meta = {};
context.setMonthMeta = (update) => { context.meta = update(context.meta); };
context.setSel = () => {};
context.setNewMonth = () => {};
run(between('  const addMonth = () => {', '  const delMonth =').replace('const addMonth', 'this.addMonth'));
for (context.newMonth of ['', '2026-00', '2026-13', '10000-01']) {
  assert.equal(run(`(() => {${between('  const newMonthIsValid =', '  const newMonthExists =')} return newMonthIsValid; })()`), false);
  run('addMonth()');
  assert.equal(Object.keys(context.records).length, 0, '非法月份不写入记录');
  assert.equal(Object.keys(context.monthStatus).length, 0);
  assert.equal(Object.keys(context.meta).length, 0);
}
context.newMonth = '2026-01';
run('addMonth()');
assert.equal(context.meta['2026-01'].inheritedBalanceIds[0], 'cash');
assert.equal(context.records['2026-01'].cash, 0);

const accountContext = vm.createContext({
  accounts: [{ id: 'oldFixed', name: '房租', member: '共同', type: 'expense', isFixed: true, fixedAmount: '1500.00' }],
  records: { '2026-08': { oldFixed: 900 }, '2026-09': { oldFixed: 1000 } }, latest: { month: '2026-09' },
  monthStatus: { '2026-08': 'closed', '2026-09': 'draft' }, monthMeta: { '2026-09': { reopenedAt: '2026-10-04', pendingAmountDrafts: { oldFixed: '-' }, pendingAmountOriginals: { oldFixed: 1000 } } },
  cleanAccountMeta: run('cleanAccountMeta'), hasRecordValue: run('hasRecordValue'), setModal: () => {},
});
accountContext.setAccounts = (update) => { accountContext.accounts = update(accountContext.accounts); };
accountContext.setRecords = (update) => { accountContext.records = update(accountContext.records); };
accountContext.setMonthMeta = (update) => { accountContext.monthMeta = update(accountContext.monthMeta); };
vm.runInContext(between('  const save = (acc) => {', '  const sections =').replace('const save', 'this.saveAccount'), accountContext);
for (const change of [{ name: '租金', fixedAmount: 1500 }, { member: '老婆' }]) {
  accountContext.saveAccount({ ...accountContext.accounts[0], ...change });
  assert.equal(accountContext.records['2026-09'].oldFixed, 1000, '只改名称或成员、默认额数值未变时，保留重开月份的金额');
  assert.equal(accountContext.monthMeta['2026-09'].pendingAmountDrafts?.oldFixed, '-', '账户资料变更不能清除金额草稿');
  assert.equal(accountContext.monthMeta['2026-09'].pendingAmountOriginals?.oldFixed, 1000, '保留草稿编辑前原值');
}
assert.equal(accountContext.accounts[0].name, '租金');
assert.equal(accountContext.accounts[0].member, '老婆');
vm.runInContext('saveAccount({ id: "newFixed", type: "expense", isFixed: true, fixedAmount: 999 })', accountContext);
assert.equal(Object.hasOwn(accountContext.records['2026-09'], 'newFixed'), false, '后来新增的固定支出不能写回已结账后重开的月份');
const fixedBefore = () => JSON.stringify([accountContext.accounts, accountContext.records, accountContext.monthMeta]);
const beforeChange = fixedBefore();
let fixedPrompt, fixedError;
accountContext.window = { confirm: message => { fixedPrompt = message; return false; } };
const submitFixed = fixedAmount => vm.runInNewContext(between('  const submit = () => {', '  const memberChanged = pendingSave') + 'submit()', {
  account: accountContext.accounts[0], form: { ...accountContext.accounts[0], fixedAmount }, historyMonthCount: 2,
  setFixedAmountError: message => { fixedError = message; }, document: { getElementById: () => null }, onSave: accountContext.saveAccount,
});
for (const value of ['', ' ', null, 'abc', '1e999']) {
  fixedError = '';
  submitFixed(value);
  assert.match(fixedError, /默认金额/);
  assert.equal(fixedPrompt, undefined);
  assert.equal(fixedBefore(), beforeChange, '空白或非法默认值不会清零实录或清除草稿');
}
submitFixed('0');
assert.match(fixedPrompt, /0 元[\s\S]*2026-09[\s\S]*1000 元[\s\S]*草稿「-」/);
assert.equal(fixedBefore(), beforeChange, '取消覆盖保留默认值、实录、草稿与原值');
accountContext.window.confirm = () => true;
submitFixed('0');
assert.equal(accountContext.records['2026-09'].oldFixed, 0, '重开月份原有固定支出仍同步最新默认值，支持零值');
assert.equal(accountContext.monthMeta['2026-09'].pendingAmountDrafts?.oldFixed, undefined, '原有账户同步时清除旧草稿');
assert.equal(accountContext.monthMeta['2026-09'].pendingAmountOriginals?.oldFixed, undefined);
assert.equal(accountContext.records['2026-08'].oldFixed, 900, '修改默认金额不会改动更早月份');
accountContext.monthMeta = {};
vm.runInContext('saveAccount({ id: "draftFixed", type: "expense", isFixed: true, fixedAmount: 999 })', accountContext);
assert.equal(accountContext.records['2026-09'].draftFixed, 999, '从未结账的最新草稿仍接纳新固定支出');
accountContext.accounts.push({ id: 'wasVariable', type: 'expense', isFixed: false, fixedAmount: 90 });
accountContext.records['2026-09'].wasVariable = 47;
accountContext.window.confirm = message => { fixedPrompt = message; return false; };
accountContext.saveAccount({ ...accountContext.accounts.at(-1), isFixed: true });
assert.match(fixedPrompt, /47 元/);
assert.equal(accountContext.records['2026-09'].wasVariable, 47, '转为固定支出时也要确认覆盖已有实录');
assert.equal(accountContext.accounts.at(-1).isFixed, false);
accountContext.window.confirm = () => true;
vm.runInContext('saveAccount({ id: "wasVariable", type: "expense", isFixed: true, fixedAmount: 90 })', accountContext);
assert.equal(accountContext.records['2026-09'].wasVariable, 90, '从浮动转为固定时，即使默认数值相同也要同步');
accountContext.monthStatus['2026-09'] = 'closed';
vm.runInContext('saveAccount({ id: "oldFixed", type: "expense", isFixed: true, fixedAmount: 300 })', accountContext);
assert.equal(accountContext.records['2026-09'].oldFixed, 0, '已结账锁定月份不被固定默认值更新');

// 重开月份的原实录与当前默认额可以不同，编辑中途不应把草稿带入未来月份。
const editMonth = '2026-09';
const draftContext = vm.createContext({
  sel: editMonth, months: [editMonth], monthStatus: { [editMonth]: 'draft' }, monthMeta: { [editMonth]: { reopenedAt: '2026-10-04' } },
  records: { [editMonth]: { rent: 10500 } }, accounts: [{ id: 'rent', type: 'expense', isFixed: true, fixedAmount: 12000, member: '共同', name: '租金' }],
  amountDrafts: {}, amountOriginals: {}, amountErrors: {}, goals: [], goalHistory: {},
  preserveMonthAccounts: true, closingMembers: ['共同'], previousRec: {}, previousMonth: null, setCloseCheckOpen: () => {},
  isTrackedFlowAccount: run('isTrackedFlowAccount'), isValidAmountText: run('isValidAmountText'),
  markLaterMonthsForReview: run('markLaterMonthsForReview'), buildGoalSnapshots: run('buildGoalSnapshots'),
});
for (const key of ['records', 'accounts', 'monthMeta', 'monthStatus', 'amountDrafts', 'amountOriginals', 'amountErrors', 'goalHistory']) {
  draftContext['set' + key[0].toUpperCase() + key.slice(1)] = update => {
    draftContext[key] = typeof update === 'function' ? update(draftContext[key]) : update;
  };
}
const editFixed = action => vm.runInContext(`(() => {
  const rec = records[sel], closingAccounts = accounts, entryOrder = accounts, isClosed = monthStatus[sel] === 'closed';
  const latestMonth = months[months.length - 1];
  ${between('  const isHistorical = sel <', '  const preserveMonthAccounts =')}
  ${between('  const markInputReviewed =', '  const addMonth =')}
  ${between('  let inc = 0, exp = 0;', '  const reopenMonth =')}
  ${action}
})()`, draftContext);
for (const raw of ['1050', '1', '', '-']) {
  editFixed(`setAmountValue(accounts[0], ${JSON.stringify(raw)})`);
  if (raw !== '-') assert.equal(draftContext.records[editMonth].rent, raw === '' ? '' : Number(raw), '最新月份继续实时预览');
  assert.equal(draftContext.accounts[0].fixedAmount, 12000, '逐键输入和删除均不更新默认金额');
  assert.equal(draftContext.monthMeta[editMonth].pendingAmountOriginals.rent, 10500);
  assert.equal(editFixed('return closeBlockers.length'), 1, '合法但未确认的草稿也阻断结账');
  editFixed('closeMonth()');
  assert.equal(draftContext.monthStatus[editMonth], 'draft');
}
editFixed('finishAmountEdit(accounts[0], "-")');
assert.ok(draftContext.amountErrors.rent);
editFixed('restoreAmountValue(accounts[0])');
assert.equal(draftContext.records[editMonth].rent, 10500);
assert.equal(draftContext.accounts[0].fixedAmount, 12000, '恢复原值不回写不同的默认金额');
assert.equal(draftContext.monthMeta[editMonth].pendingAmountDrafts, undefined);
for (const value of ['0', '-5.25', '1450']) {
  editFixed(`setAmountValue(accounts[0], "${value}")`);
  editFixed(`finishAmountEdit(accounts[0], "${value}")`);
  assert.equal(draftContext.accounts[0].fixedAmount, Number(value));
  assert.equal(draftContext.monthMeta[editMonth].pendingAmountOriginals, undefined);
}
editFixed('closeMonth()');
assert.equal(draftContext.monthStatus[editMonth], 'closed');
assert.equal(Object.keys(draftContext.amountDrafts).length + Object.keys(draftContext.amountOriginals).length, 0);
draftContext.monthStatus[editMonth] = 'draft';
draftContext.months.push('2026-10', '2026-11');
draftContext.records['2026-10'] = { rent: 1450 };
draftContext.records['2026-11'] = { rent: 1450 };
draftContext.monthStatus['2026-10'] = 'closed';
draftContext.monthStatus['2026-11'] = 'closed';
draftContext.monthMeta['2026-11'] = { reviewRequired: true, reviewReason: '已有复核原因' };
const reloadRentDraft = () => {
  const { accounts, records, monthMeta, monthStatus } = draftContext;
  const backup = JSON.parse(JSON.stringify({ accounts, records, monthMeta, monthStatus }));
  const restored = run('normalizeImportedData')(backup);
  const meta = restored.monthMeta[editMonth];
  Object.assign(draftContext, restored, {
    amountDrafts: { ...meta.pendingAmountDrafts }, amountOriginals: { ...meta.pendingAmountOriginals }, amountErrors: {},
  });
};
for (const raw of ['', '1', '14', '145', '1450', '1450.', '1450.00']) {
  editFixed(`setAmountValue(accounts[0], "${raw}")`);
  assert.equal(draftContext.records[editMonth].rent, 1450, '历史月中间输入不能改写实录');
  assert.equal(draftContext.monthMeta['2026-10']?.reviewRequired, undefined);
}
reloadRentDraft();
editFixed('finishAmountEdit(accounts[0], amountDrafts.rent)');
assert.equal(draftContext.monthMeta['2026-10']?.reviewRequired, undefined, '等值金额不触发复核');
for (const raw of ['', '-']) {
  editFixed(`setAmountValue(accounts[0], "${raw}")`);
  editFixed('finishAmountEdit(accounts[0], amountDrafts.rent)');
  reloadRentDraft();
  assert.equal(editFixed('return closeBlockers.length'), 1);
  editFixed('restoreAmountValue(accounts[0])');
  assert.equal(draftContext.records[editMonth].rent, 1450);
  assert.equal(draftContext.monthMeta['2026-10']?.reviewRequired, undefined, '恢复原值不触发复核');
}
editFixed('setAmountValue(accounts[0], "2000")');
reloadRentDraft();
assert.equal(draftContext.monthMeta[editMonth].pendingAmountOriginals.rent, 1450, '重开后使用上次结账值作为新的原值');
editFixed('finishAmountEdit(accounts[0], amountDrafts.rent)');
assert.equal(draftContext.records[editMonth].rent, 2000);
assert.equal(draftContext.monthMeta['2026-10'].reviewRequired, true, '历史金额确认后标记后续已结账月');
assert.equal(draftContext.monthMeta['2026-11'].reviewReason, '已有复核原因');
assert.equal(draftContext.accounts[0].fixedAmount, 1450, '更早月份的有效修改不影响默认值');
// 旧版备份的实录可与未确认的预览相同。确认或恢复都不能遗漏对后续月份的保护。
for (const restore of [false, true]) {
  draftContext.monthMeta['2026-10'] = {};
  draftContext.records[editMonth].rent = 0;
  draftContext.monthMeta[editMonth] = { pendingAmountDrafts: { rent: '0' }, pendingAmountOriginals: { rent: -5.25 } };
  reloadRentDraft();
  editFixed(restore ? 'restoreAmountValue(accounts[0])' : 'finishAmountEdit(accounts[0], amountDrafts.rent)');
  assert.equal(draftContext.records[editMonth].rent, restore ? -5.25 : 0);
  assert.equal(draftContext.monthMeta['2026-10'].reviewRequired, true);
}

const scripts = [];
let timeout;
const loader = vm.createContext({ window: {}, document: { createElement: () => ({ remove() {} }), head: { appendChild: (script) => scripts.push(script) } }, setTimeout: (fn) => { timeout = fn; return 1; }, clearTimeout: () => {} });
vm.runInContext(between('  function loadOne(', '  function loadAll('), loader);
loader.lib = { global: 'React', urls: ['one', 'two'] };
let completed = 0;
loader.done = () => { completed += 1; };
vm.runInContext('loadOne(lib, 0, done)', loader);
const lateOnload = scripts[0].onload;
timeout();
assert.equal(scripts.length, 2);
loader.window.React = {};
scripts[1].onload();
lateOnload();
assert.equal(completed, 1);
const styleScripts = [];
const styleTimers = new Map();
let timerId = 0;
let cssReady = false;
let styleResult;
const styleMutations = [];
const styleLoader = vm.createContext({
  window: { getComputedStyle: () => ({ display: cssReady ? 'none' : 'inline' }) },
  styleProbe: { classList: { add: (className) => styleMutations.push(className) } },
  document: { createElement: () => ({ remove() {} }), head: { appendChild: (script) => styleScripts.push(script) } },
  setTimeout: (fn, delay) => { const id = ++timerId; styleTimers.set(id, { fn, delay }); return id; },
  clearTimeout: (id) => styleTimers.delete(id),
  done: (error) => { styleResult = error || 'ready'; },
});
vm.runInContext(between('  var libs = [', '  function loadOne('), styleLoader);
vm.runInContext('this.lib = libs[0]', styleLoader);
vm.runInContext(between('  function loadOne(', '  function loadAll('), styleLoader);
vm.runInContext('loadOne(lib, 0, done)', styleLoader);
styleScripts[0].onload();
assert.deepEqual(styleMutations, ['opacity-0'], '动态样式加载后触发一次 DOM 变化以启动编译');
assert.equal(styleResult, undefined, '样式脚本已加载但 CSS 尚未生成时不能启动页面');
cssReady = true;
[...styleTimers.values()].find((timer) => timer.delay === 50).fn();
assert.equal(styleResult, 'ready');
assert.equal(styleMutations.length, 1, '异步等待样式就绪不重复触发加载 hook');
assert.equal(styleTimers.size, 0);
cssReady = false;
styleResult = undefined;
vm.runInContext('loadOne(lib, 0, done)', styleLoader);
const timedOutStyleOnload = styleScripts[1].onload;
timedOutStyleOnload();
assert.equal(styleMutations.length, 2);
[...styleTimers.values()].find((timer) => timer.delay === 12000).fn();
assert.equal(styleResult.message, '页面样式');
assert.equal(styleTimers.size, 0);
timedOutStyleOnload();
assert.equal(styleMutations.length, 2, '超时后的迟到 onload 不再执行 hook');
styleResult = undefined;
vm.runInContext('loadOne(lib, 0, done)', styleLoader);
const neverLoadedStyleOnload = styleScripts[2].onload;
[...styleTimers.values()].find((timer) => timer.delay === 12000).fn();
neverLoadedStyleOnload();
assert.equal(styleMutations.length, 2, '加载前已超时的脚本随后返回也不触发样式编译');
assert.equal(styleResult.message, '页面样式');
assert.equal(styleTimers.size, 0);
assert.doesNotMatch(source, /<script src="https:\/\/cdn\.tailwindcss\.com(?:\/[^\"]*)?"><\/script>/);
assert.match(source, /if \(loadError\) return;/);
assert.match(source, /const inheritedBalanceIds = activeAccounts\.filter/);
const backfillContext = vm.createContext({
  sel: '2026-01', isClosed: false, preserveMonthAccounts: true, backfillAccountId: 'oldInactive',
  accounts: [{ id: 'cash', name: '现金', type: 'asset', member: '共同', active: true }, { id: 'oldInactive', name: '停用账户', type: 'asset', member: '老婆', active: false }, { id: 'lateFlow', name: '旧收入', type: 'income', member: '老公', active: true }],
  records: { '2026-01': { cash: 10 }, '2026-02': { cash: 20 }, '2026-03': { cash: 30 } },
  monthStatus: { '2026-01': 'draft', '2026-02': 'closed', '2026-03': 'draft' },
  meta: { '2026-01': { actions: [{ id: 'action', text: '保留行动', done: false }] } }, drafts: {}, errors: {},
  markLaterMonthsForReview: run('markLaterMonthsForReview'), getClosingAccounts: run('getClosingAccounts'),
  setBackfillAccountId: () => {}, setBackfillOpen: () => {},
});
backfillContext.rec = backfillContext.records['2026-01'];
backfillContext.setRecords = (update) => { backfillContext.records = update(backfillContext.records); backfillContext.rec = backfillContext.records[backfillContext.sel]; };
backfillContext.setMonthMeta = (update) => { backfillContext.meta = update(backfillContext.meta); };
backfillContext.setAmountDrafts = (update) => { backfillContext.drafts = update(backfillContext.drafts); };
backfillContext.setAmountOriginals = (update) => { backfillContext.originals = update(backfillContext.originals || {}); };
backfillContext.setAmountErrors = (update) => { backfillContext.errors = update(backfillContext.errors); };
backfillContext.locateClosingAccount = (id) => { backfillContext.located = id; };
vm.runInContext(between('  const addHistoricalAccount = () => {', '  const returnToFirstBlocker =').replace('const addHistoricalAccount', 'this.addHistoricalAccount'), backfillContext);
vm.runInContext('addHistoricalAccount()', backfillContext);
assert.equal(backfillContext.records['2026-01'].oldInactive, '', '补录必须从空值开始，不能用0冒充已核对');
assert.equal(backfillContext.meta['2026-01'].pendingAmountDrafts.oldInactive, '');
assert.equal(backfillContext.meta['2026-01'].actions[0].text, '保留行动');
assert.equal(backfillContext.meta['2026-02'].reviewRequired, true);
assert.equal(backfillContext.meta['2026-03'], undefined, '后续草稿月份不新增复核状态');
assert.equal(backfillContext.records['2026-02'].cash, 20);
assert.equal(Object.hasOwn(backfillContext.records['2026-02'], 'oldInactive'), false, '补录不写入其他月份');
assert.equal(backfillContext.accounts[1].active, false, '补录不能重新启用停用账户');
assert.equal(backfillContext.located, 'oldInactive');
assert.ok(vm.runInContext('getClosingAccounts(accounts, rec, true).some(account => account.id === "oldInactive")', backfillContext));
let backfillBefore = JSON.stringify({ records: backfillContext.records, meta: backfillContext.meta });
vm.runInContext('addHistoricalAccount()', backfillContext);
assert.equal(JSON.stringify({ records: backfillContext.records, meta: backfillContext.meta }), backfillBefore, '重复加入不能覆盖已有字段');
backfillContext.backfillAccountId = 'lateFlow';
backfillContext.isClosed = true;
vm.runInContext('addHistoricalAccount()', backfillContext);
assert.equal(JSON.stringify({ records: backfillContext.records, meta: backfillContext.meta }), backfillBefore, '已结账时不能补录');
backfillContext.isClosed = false;
backfillContext.preserveMonthAccounts = false;
vm.runInContext('addHistoricalAccount()', backfillContext);
assert.equal(JSON.stringify({ records: backfillContext.records, meta: backfillContext.meta }), backfillBefore, '普通新月份不走历史补录入口');
backfillContext.preserveMonthAccounts = true;
backfillContext.backfillAccountId = 'missing';
vm.runInContext('addHistoricalAccount()', backfillContext);
assert.equal(JSON.stringify({ records: backfillContext.records, meta: backfillContext.meta }), backfillBefore, '不能补录不存在的账户');
context.data = { accounts: backfillContext.accounts, records: backfillContext.records, monthMeta: backfillContext.meta };
assert.equal(run('normalizeImportedData(data).records["2026-01"].oldInactive'), '', '空值与待填草稿兼容现有导入结构');

const storagePage = (raw) => {
  const page = vm.createContext({
    savedRawRef: { current: raw }, writeBlockedRef: { current: false }, pendingWriteRef: { current: null },
    importBusyRef: { current: false }, skipUnloadWarningRef: { current: false }, currentPayloadRef: { current: raw },
    persistedPayload: raw, payload: raw, loadError: null, storageIssue: null,
    localStorage: context.localStorage, STORAGE_KEY: 'synthetic', navigator: {},
  });
  for (const key of ['PersistedPayload', 'SaveStatus', 'StorageIssue', 'SinglePageOnly', 'Accounts', 'Records', 'WithdrawalRate', 'MonthStatus',
    'Goals', 'MonthMeta', 'GoalHistory', 'LastExportAt', 'IsDemoData', 'LoadError', 'ImportResult', 'ImportPreview', 'ImportSaving', 'Tab']) {
    page['set' + key] = (value) => { page[key[0].toLowerCase() + key.slice(1)] = value; };
  }
  vm.runInContext(between('function verifyFinancialWrite(', 'function markLaterMonthsForReview(')
    + between('  const cancelImport =', '  const importDialogRef =')
    + between('  const recordWriteResult =', '\n  useEffect(() => {')
    + between('    const handleStorage =', "    window.addEventListener('storage'")
    + between('  const confirmImport =', '  const importComparison =')
    + 'Object.assign(this, { persistPayload, confirmImport, cancelImport, handleStorage, warnBeforeLeaving });', page);
  page.edit = (value) => {
    page.currentPayloadRef.current = page.payload = value;
    return page.persistPayload(value);
  };
  return page;
};
Object.assign(stored, { raw: 'old', reads: 0, writes: 0, mode: 'write-error' });
const savePage = storagePage(stored.raw);
await savePage.edit('closed-month');
assert.equal(savePage.persistedPayload, 'old', '失败不能提前标记结账结果已持久化');
stored.mode = 'normal';
await savePage.edit('closed-month');
assert.equal(savePage.persistedPayload, 'closed-month');
await savePage.edit('closed-month-with-action');
assert.equal(savePage.persistedPayload, 'closed-month-with-action', '连续保存的短暂saveStatus相同也必须更新持久化快照');
assert.equal(savePage.singlePageOnly, true, '不支持 Web Locks 时保留保存并提示单页编辑');
Object.assign(stored, { reads: 0, writes: 0, mode: 'verify-error' });
await savePage.edit('first');
assert.equal(savePage.storageIssue.status, 'unverified');
assert.equal((await savePage.edit('second')).status, 'unverified');
stored.mode = 'normal';
assert.equal((await savePage.edit('second')).status, 'saved');
assert.equal(stored.raw, 'second', '先核对未读回的版本，再写入最新修改');
assert.equal(stored.writes, 2);

Object.assign(stored, { raw: initialRaw, reads: 0, writes: 0, mode: 'verify-error' });
const importPage = storagePage(initialRaw);
importPage.importPreview = { data: JSON.parse(updatedRaw), summary: { accountCount: 1, monthCount: 1 } };
await importPage.confirmImport();
assert.equal(importPage.storageIssue.status, 'unverified');
assert.equal(importPage.persistedPayload, initialRaw);
assert.equal(importPage.records, undefined, '核对前不能将原页替换为导入数据');
assert.equal(stored.raw, updatedRaw);
importPage.cancelImport();
assert.ok(importPage.importPreview, '写入结果不明时不可误取消导入');
let warned = false;
importPage.warnBeforeLeaving({ preventDefault() { warned = true; } });
assert.equal(warned, true, '原页没有修改也须保护待核对的导入');
stored.mode = 'normal';
importPage.handleStorage({ key: 'synthetic' });
assert.equal(importPage.writeBlockedRef.current, false);
assert.equal((await importPage.persistPayload(initialRaw)).status, 'stale');
await importPage.confirmImport();
assert.equal(importPage.importPreview, null);
assert.equal(importPage.records['2026-01'].cash, 200);
assert.equal(stored.writes, 1, '核对成功后应用导入状态，不再次覆盖');
assert.equal((await importPage.persistPayload(initialRaw)).status, 'stale', '导入前的保存请求不能回写旧数据');
assert.equal(stored.raw, updatedRaw);
for (const replacement of [initialRaw, 'another-page']) {
  Object.assign(stored, { raw: initialRaw, reads: 0, writes: 0, mode: 'verify-error' });
  const page = storagePage(initialRaw);
  page.importPreview = { data: JSON.parse(updatedRaw), summary: { accountCount: 1, monthCount: 1 } };
  await page.confirmImport();
  Object.assign(stored, { raw: replacement, mode: 'normal' });
  await page.confirmImport();
  assert.equal(page.storageIssue.status, replacement === initialRaw ? 'error' : 'conflict');
  assert.equal(stored.writes, 1, '核对未匹配导入文件时不得自动重写');
  assert.equal(page.records, undefined);
  page.cancelImport();
  assert.equal(page.importPreview, null, '确认未采用导入版本后可安全关闭');
}
Object.assign(stored, { raw: initialRaw, reads: 0, writes: 0, mode: 'verify-error' });
const exportPage = storagePage(initialRaw);
const exportedAt = '2026-12-01T10:00:00.000Z';
const exportRaw = JSON.stringify({ ...base, lastExportAt: exportedAt });
await exportPage.persistPayload(exportRaw, 'export');
assert.equal(exportPage.lastExportAt, undefined);
stored.mode = 'normal';
await exportPage.edit(initialRaw);
assert.equal(stored.writes, 1);
assert.equal(exportPage.lastExportAt, exportedAt, '重试确认导出版本后才同步备份时间');
assert.equal(stored.raw, exportRaw);
const queuedWrites = [];
const delayedLocks = { request(key, operation) {
  assert.equal(key, 'synthetic');
  return new Promise(resolve => queuedWrites.push(() => resolve(operation())));
} };
Object.assign(stored, { raw: initialRaw, reads: 0, writes: 0, mode: 'normal' });
const queuedA = storagePage(initialRaw);
const queuedB = storagePage(initialRaw);
queuedA.navigator.locks = queuedB.navigator.locks = delayedLocks;
const staleEdit = queuedA.edit('stale');
const latestEdit = queuedA.edit('latest');
const concurrentEdit = queuedB.edit('competing');
assert.equal(stored.reads, 0, '拿到同名互斥锁后才允许读取与写入');
assert.equal(queuedWrites.length, 3);
queuedWrites.shift()();
assert.equal((await staleEdit).status, 'stale');
queuedWrites.shift()();
assert.equal((await latestEdit).status, 'saved');
queuedWrites.shift()();
assert.equal((await concurrentEdit).status, 'conflict');
assert.equal(stored.raw, 'latest');
assert.equal(stored.writes, 1, '同页只保存最后一次修改，其他页面等待后不得覆盖');
const queuedImport = storagePage(stored.raw);
queuedImport.navigator.locks = delayedLocks;
queuedImport.importPreview = { data: JSON.parse(updatedRaw), summary: { accountCount: 1, monthCount: 1 } };
const editBeforeImport = queuedImport.edit('old-draft');
const firstImport = queuedImport.confirmImport();
await queuedImport.confirmImport();
queuedImport.cancelImport();
assert.ok(queuedImport.importSaving && queuedImport.importPreview);
assert.equal(queuedWrites.length, 2, '导入等待锁时不允许重复确认');
queuedWrites.shift()();
assert.equal((await editBeforeImport).status, 'stale');
queuedWrites.shift()();
await firstImport;
assert.equal(stored.raw, updatedRaw);
assert.equal(stored.writes, 2, '导入过程中旧输入不能再次写回');
const queuedExport = storagePage(updatedRaw);
queuedExport.navigator.locks = delayedLocks;
const oldExport = queuedExport.persistPayload(exportRaw, 'export');
queuedExport.currentPayloadRef.current = 'newer';
queuedWrites.shift()();
assert.equal((await oldExport).status, 'stale');
assert.equal(stored.raw, updatedRaw, '排队时本页已变化，不能为更新导出时间写回旧副本');
const lockDenied = storagePage(updatedRaw);
lockDenied.navigator.locks = { request: () => Promise.reject(new Error('拒绝锁请求')) };
assert.equal((await lockDenied.edit('rejected')).status, 'error');
assert.equal(stored.raw, updatedRaw, '锁请求失败时不得绕过锁直接覆盖数据');
assert.ok(!lockDenied.singlePageOnly);
const noLocks = storagePage(initialRaw);
assert.equal((await noLocks.edit('stale-data')).status, 'conflict', '无锁降级仍要阻止旧页面覆盖');
assert.equal(stored.raw, updatedRaw);
const closedLabel = (persisted, issue) => vm.runInNewContext(`(() => {${between("  const closingSaveState =", '  const backfillAccounts =')} return closingStatusLabel; })()`, { isClosed: true, isDataPersisted: persisted, storageIssue: issue });
assert.equal(closedLabel(false, null), '已结账 · 保存中');
assert.equal(closedLabel(false, { status: 'error' }), '已结账 · 修改未保存');
assert.equal(closedLabel(false, { status: 'unverified' }), '已结账 · 保存待确认');
assert.equal(closedLabel(true, { status: 'conflict' }), '已结账 · 修改未保存', '旧页历史保存过的内容发生冲突后也不能宣称当前已保存');
assert.equal(closedLabel(true, null), '已结账并保存');
console.log('财务回归检查通过：资金安排区间、临时试算、分次备款与缺口恢复、现金流预测、还款集中月份、收付计划、跨月排期与备款、读取与保存保护、多页冲突、导入校验、历史快照与账户、草稿清理、历史复核、月度提醒节奏、首月核对、年度基线、样式加载、历史账户补录与结账持久化状态、总览应急保障与图表摘要边界。');
