// 只使用合成数据，不读取浏览器存储或个人财务 JSON。
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';

const source = fs.readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
function inlineScript(id) {
  const scripts = [...source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([, attrs]) => /\bid=["']([^"']+)["']/.exec(attrs)?.[1] === id);
  assert.equal(scripts.length, 1, `应有唯一的内联脚本 ${id}`);
  return scripts[0][2];
}
// 用页面内同版本 Babel 在编译 JSX 时索引声明，避免依赖相邻代码的顺序、缩进和注释。
const appSource = inlineScript('appScript');

// 按所在脚本查找声明。调用点、同名前缀、注释和图表文字都不能代替实现。
function countSymbol(counts, name) {
  if (name) counts.set(name, (counts.get(name) || 0) + 1);
}
function declarationVisitor(counts) {
  return () => ({ visitor: {
    'FunctionDeclaration|VariableDeclarator'({ node }) { countSymbol(counts, node.id?.name); },
  } });
}
function checkArchitectureFlows(Babel, appSymbols) {
  const sources = new Map([['appScript', appSymbols]]);
  function indexScript(location, code) {
    const counts = new Map();
    Babel.transform(code, {
      filename: location, code: false, parserOpts: { plugins: ['jsx'] },
      plugins: [declarationVisitor(counts)],
    });
    sources.set(location, counts);
  }
  for (const id of ['appLoader', 'financeCore', 'financeStorage']) indexScript(id, inlineScript(id));
  for (const file of ['check-finance', 'serve-acceptance', 'check-version', 'check-browser-flows', 'app-version']) {
    indexScript(`scripts/${file}.mjs`, fs.readFileSync(new URL(`./${file}.mjs`, import.meta.url), 'utf8'));
  }
  const roadmap = fs.readFileSync(new URL('../ROADMAP.md', import.meta.url), 'utf8');
  const htmlNames = new Map(), headings = new Map();
  const markup = source.replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, '$1');
  for (const [, name] of markup.matchAll(/<(?:script\b[^>]*\bid|meta\b[^>]*\bname|link\b[^>]*\brel)=["']([^"']+)["']/gi)) countSymbol(htmlNames, name);
  for (const [, name] of roadmap.matchAll(/^## (.+)$/gm)) countSymbol(headings, name);
  sources.set('docs/index.html', htmlNames);
  sources.set('ROADMAP.md', headings);

  function checkPage({ title, group, rows }) {
    assert.ok(group && title && rows.length, '架构图缺少分组、标题或内容');
    const names = new Set();
    for (const [i, row] of rows.entries()) {
      assert.ok(row.length > 0 && row.length <= 3, title + ' 每行应有一至三个节点');
      for (const [j, { name, from, symbol, source: location, art, cue, rule }] of row.entries()) {
        const label = `${title} · ${name}`;
        assert.ok([name, symbol, art, cue, rule].every(value => typeof value === 'string' && value.trim()), label + ' 缺少节点说明');
        assert.ok(!names.has(name), label + ' 节点重名');
        names.add(name);
        assert.equal(sources.get(location)?.get(symbol), 1, `${label} 需要唯一声明 ${location} · ${symbol}`);
        if (from === '') continue;
        if (from === '>') assert.ok(j > 0, label + ' 缺少左侧节点');
        else {
          assert.match(from, /^\??[1-3]+$/, label);
          const digits = from.replace('?', '');
          assert.equal(new Set(digits).size, digits.length, label + ' 重复连线');
          for (const digit of digits) assert.ok(rows[i - 1]?.[Number(digit) - 1], label + ' 缺少上游节点 ' + digit);
        }
      }
    }
  }
  const pages = JSON.parse(inlineScript('architectureFlows'));
  assert.equal(new Set(pages.map(page => page.title)).size, pages.length, '架构图标题应唯一');
  pages.forEach(checkPage);
  const sample = { ...pages[0].rows[0][0], source: 'appScript', symbol: 'drawArchitectureFlow' };
  const probe = changes => checkPage({ ...pages[0], rows: [[{ ...sample, ...changes }]] });
  assert.throws(() => probe({ symbol: 'drawArchitecture' }), /需要唯一声明/);
  assert.throws(() => probe({ symbol: 'verifyFinancialWrite' }), /需要唯一声明/);
  assert.throws(() => probe({ from: '?1' }), /缺少上游节点/);
  assert.throws(() => probe({ from: '>' }), /缺少左侧节点/);
}

const declarations = new Map();
function indexDeclaration(path) {
  const { node } = path;
  const name = node.id?.name ?? (node.declarations?.length === 1 && node.declarations[0].id.name);
  if (!name || node.start == null) return;
  const owner = path.findParent(parent => parent.isFunctionDeclaration())?.node.id.name || '';
  const key = owner + '.' + name;
  if (!declarations.has(key)) declarations.set(key, []);
  declarations.get(key).push(appSource.slice(node.start, node.end));
}
function appDeclarations(owner, ...names) {
  return names.map(name => {
    const entries = declarations.get(owner + '.' + name);
    assert.equal(entries?.length, 1, '需要唯一声明 ' + owner + '.' + name);
    return entries[0] + '\n';
  }).join('');
}
const libraries = ['tailwind', 'React', 'ReactDOM', 'PropTypes', 'Recharts', 'Babel'];
const vendors = JSON.parse(inlineScript('appVendors'));
const vendorNotices = JSON.parse(inlineScript('appVendorNotices'));
assert.deepEqual(Object.keys(vendors), libraries);
assert.deepEqual(Object.keys(vendorNotices), libraries);
for (const [i, name] of libraries.entries()) {
  const bytes = gunzipSync(Buffer.from(vendors[name], 'base64'));
  const info = vendorNotices[name];
  assert.ok(info.url.includes(info.version));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), info.sha256);
  assert.match(info.notice, /permission is hereby granted/i);
  const vendor = new vm.Script(bytes.toString('utf8'), { filename: info.name + '.js' });
  if (name === 'Babel') {
    // 使用页面同一份编译器及预设检查整段 JSX，不执行应用或访问浏览器存储。
    const sandbox = {};
    vendor.runInNewContext(sandbox);
    const appSymbols = new Map();
    const app = sandbox.Babel.transform(appSource, {
      filename: 'appScript.jsx', presets: ['react'],
      plugins: [declarationVisitor(appSymbols), () => ({ visitor: { FunctionDeclaration: indexDeclaration, VariableDeclaration: indexDeclaration } })],
    });
    checkArchitectureFlows(sandbox.Babel, appSymbols);
    new vm.Script(app.code, { filename: 'appScript.js' });
  }
}
const displayDeclarations = appDeclarations('', 'fmtWan', 'smallChange', 'wanSign', 'pctSign', 'yuanSign', 'progressText', 'coverageText');
const core = new vm.Script(inlineScript('financeCore'), { filename: 'financeCore.js' });
const storage = new vm.Script(inlineScript('financeStorage'), { filename: 'financeStorage.js' });
const context = vm.createContext({ localStorage: { getItem: () => null } });
core.runInContext(context);
storage.runInContext(context);
const run = (code) => vm.runInContext(code, context);

// 从原始账本起算，避免用预制的月度结果掩盖净资产、提取率和年度基线的错误。
const syntheticBook = context.normalizeImportedData({
  accounts: ['asset', 'asset', 'liability', 'income', 'expense'].map((type, i) => ({
    id: 'a' + i, type, member: '共同', name: '合成账户' + i, ...(i === 1 ? { category: 'investment' } : {}),
  })),
  records: {
    '2026-02': { a0: 10000, a1: 50000, a2: 12000, a3: 4000, a4: 3000 },
    '2025-12': { a0: -100, a1: '40000', a2: 20000, a3: 0, a4: 1000 },
  },
});
const monthly = context.buildMonthlySeries(syntheticBook.accounts, syntheticBook.records, syntheticBook.monthMeta);
assert.equal(monthly[0].nw, 19900);
assert.equal(monthly[0].netChange, null);
assert.equal(monthly[1].nw, 48000, '净资产应扣除负债');
assert.equal(monthly[1].saved, 1000);
assert.equal(monthly[1].nonCashChange, 27100);
assert.equal(context.buildAnnualSummary(monthly)[1].growth, 28100);
const fireTotals = context.calculateFire(monthly, syntheticBook.withdrawalRate);
assert.equal(fireTotals.annualExp, 24000);
assert.equal(fireTotals.target, 600000);
assert.equal(fireTotals.passive, 2000, '估算年可提取金额按投资资产和提取率计算');
assert.equal(context.calculateFire(monthly, 6).passive, 3000);
assert.equal(context.calculateFire([], 4).years, null);
for (const invest of [-200000, 0, 120000]) {
  const fire = context.calculateFire([{ month: '2026-12', invest, saved: 10000, exp: 10000 }], 4);
  assert.equal(fire.remaining, 3000000 - invest);
  assert.equal(fire.years, invest < 0 ? null : invest ? 24 : 25);
  assert.equal(fire.coverageMonths, invest < 0 ? null : invest ? 0.48 : 0);
  assert.equal(fire.targetMonth, invest < 0 ? null : invest ? '2050-12' : '2051-12');
}
assert.equal(context.buildMonthlySeries([], {}, {}).length, 0);
{
  const accounts = ['asset', 'asset', 'liability', 'income', 'expense'].map((type, i) =>
    ({ id: 'p' + i, name: '精度' + i, member: '共同', type, ...(i < 2 ? { category: 'cash' } : {}) }));
  const record = { p0: 0.1, p1: 0.2, p2: 0.3, p3: 0.301, p4: 0.3 };
  const rows = context.buildMonthlySeries(accounts, { '2026-01': record, '2026-02': { ...record, p1: 0.201 } }, {});
  assert.equal(rows[0].cash, 0.3);
  assert.equal(rows[0].nw, 0);
  assert.equal(rows[1].saved, 0.001);
  assert.equal(rows[1].drivers[0].contribution, 0.001);
  assert.equal(rows[1].nonCashChange, 0);
  assert.equal(context.buildAnnualSummary(rows)[0].saved, 0.002);
  for (const [status, meta, included] of [['closed', {}, true], ['draft', {}, false], ['closed', { reviewRequired: true }, false],
    ['closed', { reopenedAt: '2026-02-01' }, false]]) {
    const args = [accounts, { '2026-01': record }, { '2026-01': status }, { '2026-01': meta }];
    assert.equal(!!context.buildOfficialSeries(...args).length, included);
    assert.equal(context.closedCash(...args, '2026-01').amount != null, included);
  }
}
{
  const accounts = ['a', 'b', 'c'].map(id => ({ id, name: id, member: '共同', type: 'asset', category: 'investment' }));
  accounts.push({ id: 'expense', name: '生活', type: 'expense', member: '共同' }, { id: 'income', name: '工资', type: 'income', member: '共同' });
  const month = '2026-01';
  const summary = (a, b, c, hold = 0) => {
    const rec = { a, b, c, income: 20000, expense: 10000 };
    const series = context.buildOfficialSeries(accounts, { [month]: rec }, { [month]: 'closed' }, {});
    return hold ? context.fireAfterGoals(series, 4, accounts, [{ linkedAccountIds: ['b'], allocations: { b: hold } }], rec)
      : context.calculateFire(series, 4);
  };
  assert.equal(summary(0.1, 0.7, -0.8).invest, 0, '投资余额精确抵消时不得误报负本金');
  assert.equal(summary(0.1, 0.7, -0.8).years, 25);
  assert.equal(summary(0.1, 0.7, -0.1, 0.7).targetMonth, '2051-01');
  assert.equal(summary(0.1, 0.7, -0.11, 0.7).invest, -0.01);
  assert.equal(summary(0.1, 0.7, -0.1001, 0.7).coverageMonths, null, '旧余额的真实负数仍暂停推演');
  assert.equal(summary(1e-7, 0.7, -0.7).invest, 1e-7);
}

// 旧余额可以细于分。余额、净投入和损益按相同精度勾稽，显示时才舍入。
{
  const accounts = Array.from({ length: 100 }, (_, i) => ({
    id: 'fund' + i, name: '投资' + i, member: '共同', type: 'asset', category: 'investment',
  }));
  const balances = value => Object.fromEntries(accounts.map(account => [account.id, value]));
  const records = { '2025-12': balances(1.004), '2026-01': balances(1.006), '2026-02': balances(1.007) };
  const monthStatus = Object.fromEntries(Object.keys(records).map(month => [month, 'closed']));
  const monthMeta = { '2026-01': { investmentFlows: balances(0) }, '2026-02': { investmentFlows: balances(0.01) } };
  const imported = context.normalizeImportedData({ accounts, records, monthStatus, monthMeta });
  const series = context.buildOfficialSeries(imported.accounts, imported.records, monthStatus, monthMeta);
  assert.equal(series[1].investment.rows[0].change, 0.002);
  assert.equal(series[1].investment.gain, 0.2, '每户先取分会将 0.20 元误算为 1 元');
  assert.equal(series[2].investment.gain, -0.9);
  const year = context.investmentHistory(series, monthMeta).ytd;
  assert.equal(year.gain, -0.7);
  assert.equal(context.sumAmounts([series[2].invest, -series[0].invest, -year.flow]), year.gain);
  const [fund, other] = accounts;
  const goal = { linkedAccountIds: [fund.id] };
  const after = (balance, otherBalance = 0, source = goal) => {
    const rec = { [fund.id]: balance, [other.id]: otherBalance, cost: 50 };
    const list = [fund, other, { id: 'cost', member: '共同', name: '支出', type: 'expense' }];
    const months = context.buildOfficialSeries(list, { '2026-01': rec }, monthStatus, {});
    return context.fireAfterGoals(months, 4, list, [source], rec);
  };
  for (const amount of [100.004, 100.006, 100.01]) {
    const scenario = after(amount);
    assert.equal(scenario.reserved, amount);
    assert.equal(scenario.invest, 0, '整户扣除后无虚假余额');
    assert.equal(scenario.coverageMonths, 0);
  }
  assert.equal(after(100.006, -0.001).coverageMonths, null, '真实负本金不能归零');
  assert.equal(after(100.006, 0, { ...goal, allocations: { [fund.id]: 100.01 } }), null, '余额不足一分同样是超额');
  assert.equal(after(100.006, 0, { ...goal, allocations: { [fund.id]: 100 } }).invest, 0.006);
  assert.equal(after(Number.MAX_VALUE), null, '超范围的专项占用暂停判断');
}

// 正式序列须先选定有效月份再计算变化，避免草稿成为下一次比较的基线。
{
  const accounts = syntheticBook.accounts;
  const record = { a0: 40000, a1: 2000000, a2: 0, a3: 30000, a4: 10000 };
  const records = { '2026-11': record, '2026-12': { ...record, a4: 0 } };
  const closed = { '2026-11': 'closed', '2026-12': 'closed' };
  const official = (status, meta = {}) => context.buildOfficialSeries(accounts, records, status, meta);
  assert.equal(official({}).length, 0, '旧账本没有结账凭证时不推断为已结账');
  for (const [status, meta] of [
    [{ ...closed, '2026-12': 'draft' }, {}],
    [closed, { '2026-12': { reviewRequired: true } }],
    [closed, { '2026-12': { reopenedAt: '2026-12-17' } }],
  ]) {
    const series = official(status, meta);
    assert.deepEqual(Array.from(series, row => row.month), ['2026-11']);
    assert.equal(context.calculateFire(series, 4).progress, 2 / 3);
    assert.equal(series[0].cash / series[0].exp, 4);
    assert.equal(series[0].saved, 20000);
  }
  assert.equal(context.calculateFire(official(closed), 4).progress, 4 / 3, '已核实的零支出是有效数据');
  const onlyDecember = official(closed, { '2026-11': { reviewRequired: true } });
  assert.equal(onlyDecember[0].netChange, null);
  assert.equal(context.calculateFire(onlyDecember, 4).annualExp, 0);
}

// 金额、投资结果、分类和目标预留都从合成正式账本起算。
{
  const format = vm.runInContext('(() => { ' + displayDeclarations
    + 'return { fmtWan, wanSign, yuanSign, pctSign, progressText }; })()', context);
  assert.equal(format.fmtWan(1136500), '113.65万');
  assert.equal(format.wanSign(-450), '-¥450');
  assert.equal(format.pctSign(-450 / 100000), '-0.45%');
  assert.equal(format.yuanSign(-0.01), '-¥0.01');
  assert.equal(format.yuanSign(-0.004), '减少不足 ¥0.01');
  assert.equal(format.wanSign(0.003), '增加不足 ¥0.01');
  assert.equal(format.fmtWan(1000 / 3), '¥333.33');
  assert.equal(format.progressText(99999 / 100000), '99.9%');
  assert.equal(format.progressText(1), '100.0%');
  const accounts = ['a', 'b'].map((id, i) => ({ id, name: id, member: '共同', type: 'asset',
    category: 'investment', investmentClass: i ? 'index' : 'stock' }));
  const records = { '2025-12': { a: 80000, b: 20000 }, '2026-01': { a: 100000, b: -450 } };
  const monthStatus = { '2025-12': 'closed', '2026-01': 'closed' };
  const month = '2026-01';
  const classes = context.snapshotInvestmentClasses(accounts, month);
  const meta = { investmentFlows: { a: 19000, b: -20000 }, investmentClasses: classes };
  const series = (info, amounts = records, status = monthStatus, list = accounts) =>
    context.buildOfficialSeries(list, amounts, status, { [month]: info });
  const actual = series(meta);
  const { investment, concentration } = actual[1];
  assert.equal(concentration, 1, '负余额不放大最大账户占比');
  assert.equal(investment.gain, 550);
  assert.equal(investment.flow, -1000);
  assert.equal(investment.rows[1].gain, -450, '转出与分红转出为负');
  assert.equal(context.getOverviewTrends(actual).trend[1].变化金额, -450);
  assert.equal(context.getOverviewTrends(actual).trend[1].净资产, 9.955);
  assert.equal(series({ investmentFlows: { a: 0, b: 0 } })[1].investment.gain, -450, '明确填零才视为没有投入');
  assert.equal(series({ investmentFlows: { a: 0 } })[1].investment.gain, null);
  assert.equal(series({ investmentFlows: { a: 0 } })[1].investment.flow, null, '缺一户净投入时不以部分数据作合计');
  assert.equal(series({ investmentFlows: { a: 0, b: 0 } })[1].investment.flow, 0);
  const added = series({ investmentFlows: { a: 10000, b: 50000 } },
    { '2025-12': { a: 100000 }, [month]: { a: 110000, b: 50000 } })[1].investment;
  assert.equal(added.gain, null);
  assert.equal(added.flow, 60000, '新户缺期初不妨碍合计各户已知净投入');
  assert.equal(series({})[1].investment.rows[0].change, 20000);
  assert.equal(series({})[1].investment.gain, null);
  assert.equal(series(meta, { ...records, '2025-12': { a: 80000 } })[1].investment.gain, null);
  assert.equal(series(meta, records, { ...monthStatus, '2025-12': 'draft' })[0].investment.gain, null);
  const gap = { '2025-11': records['2025-12'], [month]: records[month] };
  assert.equal(series(meta, gap, { ...monthStatus, '2025-11': 'closed' })[1].investment.gain, null);
  const reclass = { ...accounts[0], classificationHistory: { [month]: { category: 'cash', member: '共同' } } };
  assert.equal(series(meta, records, monthStatus, [reclass, accounts[1]])[1].investment.gain, null);
  const moved = { ...accounts[0], category: 'cash', investmentClass: undefined,
    classificationHistory: { [month]: { member: '共同', category: 'investment' } } };
  const afterMove = [moved, accounts[1]];
  const pendingFlow = series(meta, records, monthStatus, afterMove)[1].investment;
  assert.equal(pendingFlow.flow, null, '改为现金后必须先复核原有净投入');
  assert.equal(pendingFlow.rows[0].previousFlow, 19000);
  const resolvedMeta = { ...meta, excludedInvestmentFlowIds: ['a'] };
  const resolved = series(resolvedMeta, records, monthStatus, afterMove)[1].investment;
  assert.equal(resolved.flow, -20000, '排除只影响改类账户的净投入');
  assert.equal(resolved.gain, null, '期末少了一个投资账户，不能恢复合计损益');
  const scoped = { records, accounts: afterMove, monthStatus, monthMeta: { [month]: resolvedMeta } };
  const restored = context.normalizeImportedData(JSON.parse(JSON.stringify(scoped)));
  assert.deepEqual(restored.monthMeta[month].excludedInvestmentFlowIds, ['a']);
  assert.equal(restored.monthMeta[month].investmentFlows.a, 19000);
  assert.equal(context.getImportRecordComparison(records, records, {}, scoped.monthMeta).amountChanges.length, 2);
  assert.equal(context.getImportRecordComparison(records, records, { [month]: meta }, scoped.monthMeta).amountChanges[0].scopeChange, '改类净投入将排除');
  assert.equal(context.cleanAccountMeta(scoped.monthMeta, 'a')[month].excludedInvestmentFlowIds.length, 0);
  for (const ids of [['b'], ['a', 'a'], ['missing'], 'a']) {
    assert.throws(() => context.normalizeImportedData({ ...scoped, monthMeta: { [month]: { ...meta, excludedInvestmentFlowIds: ids } } }), /复核信息无效/);
  }
  const targets = { stock: 60, index: 40 };
  const allocation = context.investmentBreakdown(investment.rows, classes, targets);
  assert.equal(allocation.groups[0].deviation, 0.4);
  assert.equal(allocation.groups[0].targetAmount, 60000);
  assert.equal(allocation.groups[0].difference, 40000);
  assert.equal(allocation.groups[1].difference, -40000);
  const tiny = context.investmentBreakdown([{ id: 'a', end: 0.29 }], classes, { stock: 50, index: 50 });
  assert.equal(tiny.groups[0].targetAmount, 0.15);
  assert.equal(tiny.groups[0].difference, 0.14);
  const precise = context.investmentBreakdown([{ id: 'a', end: 100.004 }, { id: 'b', end: 100.004 }],
    { a: 'stock', b: 'stock' }, { stock: 100 });
  assert.equal(precise.positive, 200.008);
  assert.equal(precise.groups[0].targetAmount, 200.01, '正余额合计乘比例后才取整到分');
  const partial = context.investmentBreakdown([{ id: 'a', end: 100 }, { id: 'unknown', end: 0.004 }], classes, targets);
  assert.equal(partial.groups.at(-1).amount, 0.004);
  assert.equal(partial.groups[0].deviation, null, '旧账不足半分的未分类正余额仍要暂停判断');
  assert.equal(partial.groups[0].targetAmount, null);
  assert.equal(allocation.negative[0].end, -450);
  const unknown = context.investmentBreakdown(investment.rows, undefined, targets);
  assert.equal(unknown.groups.at(-1).amount, 100000);
  assert.equal(unknown.groups[0].deviation, null, '缺分类不回填，不计算偏离');
  assert.equal(unknown.groups[0].difference, null, '未分类时也不能展示偏离金额');
  assert.equal(context.investmentBreakdown([{ id: 'a', end: 0 }], classes, targets).groups[0].weight, null);
  const book = { accounts, records, monthStatus, monthMeta: { [month]: meta }, investmentTargets: targets };
  const imported = context.normalizeImportedData(JSON.parse(JSON.stringify(book)));
  assert.deepEqual(imported.monthMeta[month].investmentFlows, meta.investmentFlows);
  const compare = context.getImportRecordComparison(records, records, book.monthMeta, { [month]: { investmentFlows: { a: 0 } } });
  assert.equal(compare.amountChanges.length, 2, '同月余额一致也要列出净投入变化');
  assert.equal(compare.amountChanges[0].investmentFlow, true);
  assert.equal(compare.amountChanges[0].delta, -19000);
  assert.equal(compare.amountChanges[1].amountLabel, '-¥20,000 → 缺失');
  const cleaned = context.cleanAccountMeta(book.monthMeta, 'a')[month];
  assert.equal(cleaned.investmentClasses.a, undefined);
  assert.equal(cleaned.investmentFlows.a, undefined);
  assert.equal(meta.investmentFlows.a, 19000);
  for (const invalid of [{ stock: 101, bond: -1 }, { stock: 50 }, { index: '100' }, { missing: 100 }, { bond: 0.001, stock: 99.999 }]) {
    assert.throws(() => context.normalizeImportedData({ ...book, investmentTargets: invalid }), /目标比例/);
  }
  for (const invalid of [{ investmentFlows: { a: '' } }, { investmentFlows: { a: 1.001 } }, { investmentFlows: { ghost: 0 } },
    { investmentClasses: { a: 'invalid' } }, { pendingInvestmentDrafts: { a: '-' } }]) {
    assert.throws(() => context.normalizeImportedData({ ...book, monthMeta: { [month]: invalid } }), /投资信息|草稿/);
  }
  assert.throws(() => context.normalizeImportedData({ ...book, accounts: [{ ...accounts[0], investmentClass: 'invalid' }, accounts[1]] }), /投资分类/);
  const draft = { pendingInvestmentDrafts: { a: '-' } };
  assert.equal(context.getClosingReview(accounts, records[month], draft, false).closeBlockers[0].investmentFlow, true);
  assert.equal(context.cleanAccountMeta({ [month]: draft }, 'a')[month].pendingInvestmentDrafts.a, undefined);
  const source = [...accounts, { id: 'cash', type: 'asset', category: 'cash' }];
  const months = [{ month, invest: 3000000, exp: 10000, saved: 10000 }];
  const reserved = { linkedAccountIds: ['a'], allocations: { a: 1000000 } };
  const scenario = goals => context.fireAfterGoals(months, 4, source, goals, { a: 3000000, cash: 20000 });
  assert.equal(context.calculateFire(months, 4).progress, 1);
  assert.equal(scenario([reserved, { linkedAccountIds: ['cash'] }]).progress, 2 / 3);
  assert.equal(scenario([{ linkedAccountIds: ['a'] }]).invest, 0, '整户预留');
  assert.equal(scenario([reserved, { linkedAccountIds: ['a'] }]), null);
  assert.equal(scenario([{ linkedAccountIds: ['b'] }]), null, '来源缺失余额暂停情景');
  assert.equal(months[0].invest, 3000000);
  for (const [kind, size] of [['investor', 7], ['family', 10]]) {
    const starter = context.normalizeImportedData(context.buildStarter(kind, 3.5));
    assert.equal(starter.accounts.length, size);
    assert.equal(starter.withdrawalRate, 3.5);
    assert.equal(Object.keys(starter.records).length, 0);
  }
  assert.throws(() => context.buildStarter('unknown'), /模板/);
  const sample = context.buildDemo(new Date(2027, 0, 1));
  assert.equal(Object.keys(sample.records).at(-1), '2026-12');
  assert.equal(Object.keys(sample.records).length, 30);
}

// 截至所选正式月，用连续自然月检查投入与损益的完整性，不能用更早记录补缺月。
{
  const accounts = [{ id: 'i', member: '共同', name: '投资', type: 'asset', category: 'investment', investmentClass: 'stock' }];
  const records = {}, status = {}, meta = {};
  let month = '2025-02';
  for (let i = 0; i <= 12; i++, month = context.nextMonth(month)) {
    records[month] = { i: (10000 + 10 * i) / 100 };
    status[month] = 'closed';
    meta[month] = { investmentFlows: { i: 0 }, investmentClasses: { i: 'stock' } };
  }
  meta['2025-03'].investmentFlows.i = -0.02;
  meta['2026-01'] = { investmentFlows: { i: -0.01 }, investmentClasses: { i: 'bond' } };
  meta['2026-02'] = { investmentFlows: { i: 0.02 } };
  const targets = { stock: 60, bond: 40 };
  const official = () => context.buildOfficialSeries(accounts, records, status, meta);
  const history = (series = official(), weights = targets) => context.investmentHistory(series, meta, weights);
  const strict = result => JSON.parse(JSON.stringify(result));
  const all = history();
  assert.equal(all.months.length, 12);
  assert.equal(all.months[0].month, '2025-03');
  assert.equal(all.months.at(-1).month, '2026-02');
  assert.deepEqual(strict(all.ytd), { count: 2, gainCount: 2, flowCount: 2, gain: 0.19, flow: 0.01 });
  assert.deepEqual(strict(all.rolling), { count: 12, gainCount: 12, flowCount: 12, gain: 1.21, flow: -0.01 });
  const january = history(official().slice(0, -1));
  assert.deepEqual(strict(january.ytd), { count: 1, gainCount: 1, flowCount: 1, gain: 0.11, flow: -0.01 });
  assert.equal(january.rolling.gain, null, '窗口首月缺期初不得累计损益');
  assert.equal(january.rolling.flowCount, 12);
  assert.equal(january.rolling.flow, -0.03, '首月明确填零仍可计入净投入');
  const stock = row => row.groups.find(group => group.key === 'stock');
  assert.equal(stock(all.months.at(-3)).deviation, 0.4);
  assert.equal(stock(all.months.at(-2)).deviation, -0.6, '历史分类按当月快照');
  assert.equal(stock(history(official(), { stock: 50, bond: 50 }).months.at(-2)).deviation, -0.5, '对比使用当前目标比例');
  assert.equal(stock(all.months.at(-1)).deviation, null, '无快照的旧月不回填现有分类');
  assert.equal(all.months.at(-1).groups.at(-1).amount, 101.2);
  meta['2026-01'].reviewRequired = true;
  const gap = history();
  assert.deepEqual(strict(gap.months.at(-2)), { month: '2026-01', gain: null, flow: null, groups: [] });
  assert.deepEqual(strict(gap.ytd), { count: 2, gainCount: 0, flowCount: 1, gain: null, flow: null });
  assert.equal(gap.rolling.gainCount, 10, '缺月和紧邻下一月都无完整损益');
  assert.equal(gap.rolling.flowCount, 11);
  assert.equal(gap.rolling.flow, null);
  meta['2026-01'] = {};
  assert.deepEqual(strict(history().ytd), { count: 2, gainCount: 1, flowCount: 1, gain: null, flow: null });
  meta['2026-01'].investmentFlows = { i: -0.02 };
  records['2026-02'].i = 99;
  assert.deepEqual(strict(history().ytd), { count: 2, gainCount: 2, flowCount: 2, gain: -2, flow: 0 });
  assert.deepEqual(strict(history([]).rolling), { count: 0, gainCount: 0, flowCount: 0, gain: null, flow: null });
}

// 总览与月结共用待处理集合，旧版缺少 initialFlowIds 时不把重开月当新月。
const flowReview = (meta, amount = 0, closed = false) => {
  const account = syntheticBook.accounts[3];
  const rec = { a3: amount };
  return context.getClosingReview([account], rec, meta, closed);
};
assert.deepEqual([...flowReview({ inheritedBalanceIds: [] }).pendingIds], ['a3']);
assert.equal(flowReview({ inheritedBalanceIds: ['a0'], reopenedAt: '2026-11-02' }).pendingIds.size, 0);
assert.equal(flowReview({ inheritedBalanceIds: [] }, 0, true).pendingIds.size, 0);
assert.equal(flowReview({ inheritedBalanceIds: [], initialFlowIds: [] }).pendingIds.size, 0);
assert.equal(flowReview({ initialFlowIds: ['a3'], reviewedFlowIds: ['a3'] }).pendingIds.size, 0);
const missingAmount = flowReview({ initialFlowIds: ['a3'], pendingAmountDrafts: { a3: '-' } }, '');
assert.equal(missingAmount.pendingIds.size, 1, '草稿和未核对项去重');
assert.equal(missingAmount.closeBlockers.length, 1);
assert.equal(flowReview({}, null).closeBlockers.length, 1);

// 收付按自然月排期，保留原始扣款日，月末截短不能改变后续月份。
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
{
  const second = makePlan('2027-01-03', 125.25, 1, { reminderDays: 3 });
  const multi = { ...flows[0], additionalPlans: [second] };
  const normalized = context.normalizeImportedData({ ...planBook, accounts: [multi, flows[1]] });
  const month = monthlyPlans(normalized.accounts, '2027-01');
  assert.equal(month.expense, 8125.25);
  assert.equal(month.items[0].planIndex, 1);
  assert.equal(month.items[0].reminderDays, 3);
  assert.equal(month.items[0].debtName, '');
  assert.equal(month.items[1].debtName, '房贷');
  const rows = context.getClosingPlanRows([multi], { mortgage: 8100 }, '2027-01', {}, false, true, {});
  assert.equal(rows.length, 1, '每个账户按计划合计核对一次');
  assert.equal(context.orderPlanChecks(rows)[0].difference, -25.25);
  assert.equal(context.withPlans(multi, [second]).plan.amount, 125.25);
  assert.equal(context.withPlans(multi, [second]).additionalPlans, undefined);
  assert.equal(context.withPlans(multi, []).plan, undefined);
  for (const invalid of [{}, [null], [{ ...second, amount: -1 }], [{ ...second, debtId: 'loan' }]]) {
    assert.throws(() => context.normalizeImportedData({ ...planBook, accounts: [{ ...multi, additionalPlans: invalid }, flows[1]] }), /计划/);
  }
}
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
// 明确为零的固定支出没有付款，不能拦住另一笔已知付款的备款提醒。
const dueToday = { ...flows[0], plan: makePlan('2026-12-17', 5000, 1) };
const fixedFunding = fixedAmount => {
  const accounts = [dueToday, { ...legacyExpense, fixedAmount }];
  const month = monthlyPlans(accounts, '2026-12');
  const { invalidFixed } = context.estimateCashflow([], accounts, '2026-12-17');
  return context.fundingEstimate([month], '2026-12-17', '2026-12-31', invalidFixed);
};
for (const fixedAmount of [0, '0', '0.00']) {
  const estimate = fixedFunding(fixedAmount);
  assert.equal(estimate.issue, '', '零元固定项不阻断试算');
  assert.equal(estimate.rows.length, 1, '零元固定项不作为待补日期的付款');
  assert.equal(estimate.plan.needed, 5000);
  const advice = context.fundingAdvice(estimate, '2026-12-17');
  assert.equal(advice.tone, 'muted');
  assert.match(advice.title, /今天计划支付.*5,000.*缺口待核对/);
  assert.equal(advice.calibrate, true);
  assert.doesNotMatch(advice.title, /需备/);
}
for (const fixedAmount of [null, undefined, '', ' ', 'abc', -1, 0.001, 1e15]) {
  const estimate = fixedFunding(fixedAmount);
  assert.equal(estimate.plan, null);
  assert.match(estimate.issue, /固定金额无效/);
}
assert.match(fixedFunding(50).issue, /待补日期/);
context.coverageAccounts = [
  { ...legacyExpense, fixedAmount: 5000 },
  ...[-1000, 0, null, '', 0.001].map(fixedAmount => ({ ...legacyExpense, fixedAmount })),
  { ...legacyExpense, active: false, fixedAmount: 100 },
  { ...flows[0], plan: makePlan('2027-01-05', 12.34, 1, { extras: [{ date: '2027-01-15', amount: 200, label: '' }] }) },
  flows[2], // 季度支出只进日历
];
const coverage = context.estimateCashflow([{ inc: 4500 }], context.coverageAccounts, '2026-12-01');
assert.equal(coverage.fixedExp, 5012.34, '只计有效固定项和按月常规款');
assert.equal(coverage.invalidFixed, 4, '负数、空值、空串与超出分位精度的金额均待核对，零元除外');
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
const reservedGoals = [{ id: 'target', linkedAccountIds: ['cash', 'stock', 'other'] }, { id: 'manual', currentAmount: 1200 }];
const reservationOf = (rec, goals = reservedGoals) => context.reservedCash(basisAccounts, goals, rec);
assert.equal(reservationOf({ ...actualCash, cash: 100.12 }), 100.12, '目标预留不重复扣手填目标金额、停用现金或投资');
assert.equal(reservationOf(actualCash), 0);
assert.equal(reservationOf({ ...actualCash, cash: -12 }), 0, '负现金不能抵减预留额');
assert.equal(reservationOf({}), null, '缺余额不能擅自按零估算预留');
assert.equal(reservationOf({ cash: 5000 }, [...reservedGoals, { id: 'other', linkedAccountIds: ['cash'] }]), null, '冲突待处理时不提供扣除情景');
const balances = { '2026-12': { cash: -200 }, '2027-01': actualCash, '2027-02': { cash: 1000000 } };
const closedNow = { '2027-01': 'closed' };
assert.equal(basisOf(balances, closedNow).amount, 0);
assert.equal(basisOf(balances, closedNow).sourceMonth, '2027-01', '账面现金和预留情景均不能使用未来记录');
assert.equal(basisOf(balances, { '2026-12': 'closed', '2027-01': 'draft' }).amount, 200);
assert.equal(basisOf(balances, { '2026-12': 'closed', '2027-01': 'draft' }).sourceMonth, '2026-12');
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

// 近期备款和未结账时的远期预测都只衔接紧邻上月的可靠结账现金。
const closedBoth = { '2026-12': 'closed', ...closedNow };
const openingOf = (records, status = closedBoth, meta = {}, accounts = basisAccounts) =>
  context.monthOpening(accounts, records, status, { '2026-12': meta }, '2027-01').amount;
assert.equal(openingOf(balances), -200, '跨年保留上月负余额，不取本月或未来月份余额');
assert.equal(openingOf({ '2026-12': actualCash }), 0, '停用现金和投资不计入期初，零余额有效');
assert.equal(openingOf({ '2026-12': { cash: 0.1, second: 0.2 } }, closedBoth,
  { inheritedBalanceIds: ['cash'], reviewedBalanceIds: ['cash'] }, [...basisAccounts, { ...cashAccount, id: 'second' }]), 0.3);
{
  const accounts = [cashAccount, { ...cashAccount, id: 'second' }];
  const goal = { linkedAccountIds: ['cash', 'second'] };
  const rec = { cash: 0.006, second: 0.006 };
  assert.equal(context.resolveGoalCurrentAmount(goal, rec, accounts), 0.012);
  assert.equal(openingOf({ '2026-12': rec }, closedBoth, {}, accounts), 0.01, '期初先合计再转分');
  assert.equal(context.reservedCash(accounts, [goal], rec), 0.01, '现金整户预留与期初同精度');
  assert.equal(context.reservedCash(accounts, [goal], { cash: 5e13, second: 5e13 }), null);
  assert.equal(openingOf({ '2026-12': { cash: 5e13, second: -1e14 } }, closedBoth, {}, accounts), null);
}
assert.equal(openingOf({ '2026-11': { cash: 500 } }, { '2026-11': 'closed' }), null, '不跨缺失月份沿用余额');
assert.equal(openingOf(balances, { ...closedNow, '2026-12': 'draft' }), null);
assert.equal(openingOf({ '2026-12': {} }), null);
assert.equal(openingOf(balances, closedBoth, {}, []), null);
for (const meta of [{ reviewRequired: true }, { inheritedBalanceIds: ['cash'] }, { pendingAmountDrafts: { cash: '-' } }]) {
  assert.equal(openingOf(balances, closedBoth, meta), null, '上月待复核或现金未核对时不推算期初');
}

// 把已过日期的计划移入预计余额，不能只从待收付中删掉它们。
const { fundingSchedule, fundingProjection } = context;
const fundingSteps = result => Array.from(result.steps, step => [step.date, step.amount]);
const fundingGaps = result => Array.from(result.gaps, gap => [gap.start, gap.recovery, gap.days]);
{
  const accounts = [cashAccount, planOnce(flows[3], '2027-01-15', 40000), planOnce(flows[2], '2027-01-20', 60000)];
  const month = monthlyPlans(accounts, '2027-01');
  const opening = context.monthOpening(accounts, { '2026-12': { cash: 10000 }, '2027-01': { cash: 123 } }, closedBoth, {}, month.month);
  const positionOn = (day, review, source = opening, plan = month) =>
    context.fundingPosition(plan, '2027-01-' + day, source, review);
  const estimate = (position, start = position.today, temporary, done) =>
    context.fundingEstimate([month], start, '2027-01-31', 0, temporary, done, position);
  for (const day of [14, 15, 16, 18, 20]) {
    const position = positionOn(day);
    assert.equal(position.amount, day <= 15 ? 10000 : 50000);
    const result = estimate(position);
    assert.deepEqual(fundingSteps(result.plan), [['2027-01-20', 10000]], '跨过发薪日不丢失收入');
    assert.equal(result.plan.end, -10000);
    assert.match(context.fundingAdvice(result, position.today).title, /需备 ¥10,000/);
  }
  const [pay, bill] = positionOn(18).rows.map(row => row.key);
  {
    const change = (ledger, command) => context.applyLedgerChange(ledger, context.changeFundingReview, { month: month.month, ...command });
    const book = context.createLedger({ accounts, extension: '保留未知字段' });
    const lateBook = change(book, { type: 'status', key: pay, value: 'delayed' });
    const calibratedBook = change(lateBook, { type: 'calibrate', date: '2027-01-18', amount: 0 });
    const receivedBook = change(calibratedBook, { type: 'status', key: pay, value: 'confirmed' });
    assert.equal(book.fundingReview, undefined);
    assert.equal(receivedBook.fundingReview.balance.states[pay], 'delayed', '校准只保存当时的收付状态');
    assert.equal(positionOn(18, receivedBook.fundingReview).amount, 40000, '校准后确认一笔原本延期的收入');
    const reset = change(receivedBook, { type: 'clear' });
    assert.equal(reset.fundingReview.balance, undefined);
    assert.equal(reset.fundingReview.states[pay], 'confirmed', '撤销校准保留已核对状态');
    assert.equal(reset.extension, book.extension);
    const original = change(reset, { type: 'status', key: pay, value: '' });
    assert.equal(Object.hasOwn(original.fundingReview.states, pay), false);
    const clean = change(original, { type: 'calibrate', date: '2027-01-18', amount: 50000 });
    const invalid = [
      { type: 'status', key: pay, value: 'delayed' }, { type: 'status', key: bill, value: 'invalid' },
      { type: 'status', key: 'gone', value: 'confirmed' }, { type: 'calibrate', date: '2027-01-18', amount: 1.001 },
      { type: 'calibrate', date: '2027-02-01', amount: -1 }, { type: 'clear', month: '2027-13' },
    ];
    for (const command of invalid) assert.equal(context.changeFundingReview(clean, { month: month.month, ...command }), null);
    const stale = { ...clean, fundingReview: { ...clean.fundingReview, needsReview: true } };
    const checked = change(stale, { type: 'status', key: pay, value: 'delayed' });
    assert.equal(checked.fundingReview.needsReview, true, '逐笔核对不能代替重新校准或撤销');
    assert.equal(change(checked, { type: 'clear' }).fundingReview.needsReview, undefined);
    const repaired = change(checked, { type: 'calibrate', date: '2027-01-18', amount: -10.05 });
    assert.equal(repaired.fundingReview.needsReview, undefined);
    assert.equal(context.normalizeImportedData(JSON.parse(JSON.stringify(repaired))).fundingReview.balance.amount, -10.05);
    assert.equal(change(repaired, { type: 'calibrate', month: '2027-02', date: '2027-02-01', amount: 10 }).fundingReview.states[pay], undefined,
      '跨月核对不继承上月的延期标记');
  }
  const review = (states, balance) => ({ month: month.month, states, balance });
  const late = review({ [pay]: 'delayed' });
  const received = review({ [pay]: 'confirmed' });
  assert.equal(estimate(positionOn(18, late)).plan.needed, 50000);
  assert.equal(estimate(positionOn(18, received)).plan.needed, 10000, '到账不重复计算');
  assert.equal(positionOn(14, received).amount, 50000, '提前到账即刻可用');
  assert.equal(estimate(positionOn(14, received)).items.length, 1);
  const overdue = estimate(positionOn(21, review({ [bill]: 'delayed' })));
  assert.equal(overdue.opening, 50000);
  assert.deepEqual(fundingSteps(overdue.plan), [['2027-01-21', 10000]], '逾期未付仍要备款');
  const paid = estimate(positionOn(18, review({ [bill]: 'confirmed' })));
  assert.equal(paid.items.length, 0);
  assert.equal(paid.opening, -10000);
  assert.match(context.fundingAdvice(paid, '2027-01-18').title, /今天需备 ¥10,000/);
  assert.equal(estimate(positionOn(18, undefined, { amount: null })).plan.needed, 60000, '无可靠起点退回排期');
  assert.equal(estimate(positionOn(18, undefined, { amount: 0 })).plan.needed, 20000, '零起点有效');
  const future = estimate(positionOn(14), '2027-01-20');
  assert.equal(future.opening, 50000);
  assert.equal(future.plan.needed, 10000, '未来起始日衔接中间的计划');
  const wageKey = estimate(positionOn(14)).items[0].key;
  const temporary = [{ key: 'tmp', type: 'income', date: '2027-01-16', amount: 15000 }];
  assert.equal(estimate(positionOn(14), '2027-01-20', temporary, new Set([wageKey])).plan.needed, 35000);

  const balance = { date: '2027-01-18', amount: 48000.25, states: {} };
  const calibrated = review({}, balance);
  assert.deepEqual(fundingSteps(estimate(positionOn(18, calibrated, { amount: null })).plan), [['2027-01-20', 11999.75]]);
  assert.equal(positionOn(18, calibrated).rows[0].included, true, '校准时默认含昨天及之前的计划');
  assert.equal(positionOn(21, calibrated).amount, -11999.75, '校准后继续滚入新的已过支出');
  const awaiting = { ...balance, amount: 8000, states: late.states };
  assert.equal(positionOn(18, review(late.states, awaiting)).amount, 8000);
  const later = review(received.states, awaiting);
  assert.equal(positionOn(19, later).amount, 48000, '校准后实际到账的延期收入只加一次');
  const sameDay = { ...balance, date: '2027-01-15', amount: 0 };
  assert.equal(estimate(positionOn(15, review({}, sameDay))).plan.needed, 20000);
  assert.equal(positionOn(16, review({}, sameDay)).amount, 40000, '当日尚未确认的收付在次日进入预计现金');
  assert.equal(positionOn(15, review(received.states, { ...sameDay, states: received.states })).amount, 0, '校准时已到账不再加');
  assert.equal(positionOn(15, review(received.states, sameDay)).amount, 40000, '同日校准后才到账仍要加');
  assert.equal(positionOn(18, review({}, { ...balance, amount: -0.01 })).amount, -0.01);
  assert.equal(positionOn(18, { ...calibrated, month: '2026-12' }).amount, 50000, '不将上个月的校准带入本月');
  const next = monthlyPlans(accounts, '2027-02');
  assert.equal(context.fundingEstimate([month, next], '2027-02-01', '2027-02-28', 0, [], new Set(), positionOn(14)).opening, -10000);
  const huge = monthlyPlans([planOnce(flows[3], '2027-01-02', 5e13)], month.month);
  assert.match(positionOn(18, undefined, { amount: 5e13 }, huge).issue, /超出计算范围/);

  const restore = fundingReview => context.normalizeImportedData({ accounts, records: {}, fundingReview });
  for (const valid of [later, calibrated, received, late]) {
    const copy = restore(JSON.parse(JSON.stringify(valid)));
    assert.equal(positionOn(19, copy.fundingReview).amount, positionOn(19, valid).amount);
    assert.equal(JSON.stringify(copy.fundingReview), JSON.stringify(valid), '收付状态与校准随备份往返');
  }
  for (const invalid of [null, [], {}, { ...late, month: '2027-13' }, review({ stale: 'delayed' }),
    review({ [pay]: 'invalid' }), { ...late, needsReview: 1 }, review([], balance), review({}, null),
    ...[0.001, null, '0', 1e14].map(amount => review({}, { ...balance, amount })),
    review({}, { ...balance, states: { unknown: 'confirmed' } }), review({}, { ...balance, date: '2026-12-15' }),
    review({}, { ...balance, date: '2027-01-32' }), review(late.states, { ...balance, states: received.states })]) {
    assert.throws(() => restore(invalid), /备款/);
  }
  assert.equal(context.createLedger().fundingReview, undefined);
  assert.equal(context.reconcileFunding(later, accounts.map(a => ({ ...a, active: false })), accounts), later, '停用再启用保留标记');
  const edited = [accounts[0], planOnce(flows[3], '2027-01-15', 39999), accounts[2]];
  const stale = context.reconcileFunding(later, edited, accounts);
  assert.equal(Object.keys(stale.states).length + Object.keys(stale.balance.states).length, 0);
  assert.equal(estimate(positionOn(19, stale, opening, monthlyPlans(edited, month.month))).plan, null, '延期金额变更需核对，不能直接视为已含在余额里');

  // 校准已含 15 日工资，即使没有单独点过到账，也不能在改期后再次计入。
  const implicit = restore(review({}, { ...balance, amount: 50000 })).fundingReview;
  assert.equal(estimate(positionOn(18, implicit)).plan.needed, 10000);
  const rescheduled = [accounts[0], planOnce(flows[3], '2027-01-19', 40000), accounts[2]];
  const extraBill = date => [...accounts, planOnce({ ...flows[2], id: 'extra' }, date, 100)];
  const suspended = [accounts[0], { ...accounts[1], active: false }, accounts[2]];
  for (const updated of [rescheduled, edited, [accounts[0], accounts[2]], extraBill('2027-01-16'), suspended]) {
    const changed = context.reconcileFunding(implicit, updated, accounts);
    assert.equal(changed.needsReview, true, '已含的收付集合改变，暂停备款推演');
    assert.equal(changed.balance.amount, 50000, '保留原校准供重新核对');
    const copy = context.normalizeImportedData(JSON.parse(JSON.stringify({ accounts: updated, records: {}, fundingReview: changed })));
    const position = positionOn(18, copy.fundingReview, opening, monthlyPlans(updated, month.month));
    assert.equal(position.amount, null);
    assert.equal(estimate(position).plan, null);
    assert.match(position.issue, /重新核对/);
    assert.equal(context.reconcileFunding(changed, accounts, updated).needsReview, true, '恢复原排期不能静默解除复核');
  }
  for (const updated of [[...accounts].reverse(), extraBill('2027-01-18'), extraBill('2027-01-19'),
    [accounts[0], { ...accounts[1], name: '改名' }, planOnce(flows[2], '2027-01-22', 70000)]]) {
    assert.equal(context.reconcileFunding(implicit, updated, accounts), implicit, '不改变校准已含的项目时继续使用校准');
  }
  assert.equal(context.reconcileFunding(implicit, accounts, suspended).needsReview, true, '校准后启用已过日期的计划也要核对');
  assert.equal(context.reconcileFunding(late, extraBill('2027-01-16'), accounts), late, '没有校准时新增计划不改变其他核对状态');
  assert.equal(implicit.needsReview, undefined, '原校准未被修改');
  const repeated = [accounts[0], { ...accounts[2], additionalPlans: [accounts[2].plan] }];
  const duplicateRows = positionOn(18, undefined, opening, monthlyPlans(repeated, month.month)).rows;
  assert.notEqual(duplicateRows[0].key, duplicateRows[1].key);
  assert.equal(context.reconcileFunding(review({ [duplicateRows[0].key]: 'confirmed' }), accounts, repeated).needsReview, true);
  const loanPlan = debtId => ({ ...accounts[2].plan, debtId });
  const loans = [{ ...accounts[2], plan: loanPlan('A'), additionalPlans: [loanPlan('B')] }];
  const [a, b] = positionOn(18, undefined, opening, monthlyPlans(loans, month.month)).rows;
  const onlyB = [{ ...accounts[2], plan: loanPlan('B') }];
  const after = context.reconcileFunding(review({ [a.key]: 'confirmed' }), onlyB, loans);
  const pending = positionOn(18, after, opening, monthlyPlans(onlyB, month.month));
  assert.equal(pending.remaining[0].key, b.key, '同额不同负债独立核对，删除 A 不会使 B 继承已付');
  assert.equal(pending.rows[0].status, '');
}

// 保留目标资金时，另算首次不足和余量。不能改写主备款或重复扣减校准余额。
{
  const today = '2027-01-18';
  const month = monthlyPlans([cashAccount, planOnce(flows[3], '2027-01-15', 40000), planOnce(flows[2], '2027-01-20', 60000)], '2027-01');
  const position = (reserved, review, amount = 40000) => context.fundingPosition(month, today, { amount }, review, reserved);
  const estimate = (p, start = today, temporary = [], done = new Set()) =>
    context.fundingEstimate([month], start, '2027-01-31', 0, temporary, done, p);
  const result = estimate(position(35000));
  assert.equal(result.opening, 80000);
  assert.equal(result.assumed, 1);
  assert.equal(result.plan.needed, 0);
  assert.equal(result.available, 45000);
  assert.deepEqual(fundingSteps(result.protectedPlan), [['2027-01-20', 15000]]);
  const advice = context.fundingAdvice(result, today);
  assert.equal(advice.tone, 'warn');
  assert.match(advice.title, /保留目标资金.*20 日前需备 ¥15,000/);
  assert.equal(advice.protect, true);
  assert.match(advice.detail, /60,000.*80,000.*未确认.*35,000.*45,000/);
  const [income] = position(35000).rows;
  const review = status => ({ month: month.month, states: { [income.key]: status } });
  const confirmed = estimate(position(35000, review('confirmed')));
  assert.equal(confirmed.assumed, 0);
  assert.equal(confirmed.protectedPlan.needed, 15000);
  const delayed = estimate(position(35000, review('delayed')));
  assert.deepEqual([delayed.plan.needed, delayed.protectedPlan.needed], [20000, 55000]);
  const calibrated = estimate(position(35000, { month: month.month, states: {}, balance: { date: today, amount: 45000, states: {} } }));
  assert.equal(calibrated.plan.needed, 15000);
  assert.equal(calibrated.protectedPlan, null);
  assert.match(context.fundingReserveNote(calibrated), /不再扣除/);
  assert.equal(estimate(position(0)).protectedPlan.low, result.plan.low);
  assert.equal(estimate(position(35000, undefined, null)).protectedPlan, null);
  for (const invalid of [null, -10, 0.001, 1e15]) {
    const pending = estimate(position(invalid));
    assert.equal(pending.plan.needed, 0);
    assert.equal(pending.protectedPlan, null);
    assert.match(context.fundingAdvice(pending, today).title, /预留待核对/);
  }
  const extra = [{ key: 'tmp', type: 'expense', date: '2027-01-19', amount: 0.01 }];
  const future = estimate(position(35000), '2027-01-20', extra);
  assert.equal(future.protectedPlan.needed, 15000.01, '先衔接临时收付，再扣预留');
  assert.equal(estimate(position(35000), today, [], new Set([result.items[0].key])).protectedPlan.needed, 0);
}

// 底层区间推演仍可独立使用，未指定起点时只计算排期本身所需的资金。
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
assert.deepEqual(fundingSteps({ steps: context.monthlyFundingSteps(dips.steps) }), [['2027-01-03', 0.45]]);
assert.deepEqual(fundingSteps(dips), [['2027-01-03', 0.3], ['2027-01-20', 0.15]], '按月汇总不改写逐日建议');
assert.equal(context.monthlyFundingSteps(exactCover.steps).length, 0);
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

assert.equal(run("fundMonthEnd('2028-02')"), leapDay);
assert.equal(run("fundDateAt('2026-12-27', 29)"), '2027-01-25');
const adviceOn = day => {
  const today = '2027-01-' + day;
  const { items } = fundingSchedule([staged], today, '2027-01-31');
  const position = { today, remaining: items, amount: 0, reserved: 0 };
  return context.fundingAdvice(context.fundingEstimate([staged], today, '2027-01-31', 0, [], new Set(), position), today);
};
assert.equal(adviceOn(15).tone, 'warn');
assert.match(adviceOn(15).title, /20 日前需备.*10,000.*追加/);
assert.equal(adviceOn(19).tone, 'urgent');
assert.match(adviceOn(20).title, /今天.*30,000/);
assert.match(adviceOn(24).title, /明天.*5,000/);
assert.equal(adviceOn(26).tone, 'ok', '过去的缺口不继续催款');
assert.equal(adviceOn(31).tone, 'muted', '无计划时保留试算入口');
{
  const day = '2027-01-18';
  const month = monthlyPlans([planOnce(flows[0], '2027-01-20', 3000), planOnce(flows[2], '2027-01-20', 5000),
    planOnce(flows[0], '2027-01-28', 3000)], '2027-01');
  const pos = context.fundingPosition(month, day, { amount: 10000 }, null, 9000);
  const advice = context.fundingAdvice(context.fundingEstimate([month], day, '2027-01-31', 0, [], new Set(), pos), day);
  assert.match(advice.title, /保留目标资金.*20 日前需备 ¥7,000/);
  assert.match(advice.detail, /2 笔需支付 ¥8,000.*28 日前也需备 ¥1,000/, '先说明同日合计和最早的预留缺口，再提示账面缺口');
}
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
for (const forecast of [twoDips, staggered, recovered, cashYear(inOut, -15), cashYear(inOut, 100000)]) {
  const { items } = fundingSchedule(forecast.rows, '2027-01-01', '2027-12-31');
  const daily = fundingProjection('2027-01-01', items, forecast.rows[0].start);
  const monthlySteps = context.monthlyFundingSteps(daily.steps);
  assert.deepEqual(fundingSteps({ steps: monthlySteps }), fundingSteps({ steps: forecast.topUps }),
    '同范围、同起点、同计划下，按月一次备足与年度预测的日期和追加额一致');
  const totalCents = monthlySteps.reduce((sum, step) => sum + Math.round(step.amount * 100), 0);
  assert.equal(totalCents / 100, daily.needed, '两种节奏的累计备款需求相同');
}
assert.equal(cashYear(inOut, 10000, 800).rows[11].end, 4400);
// 将每月试算调整显式还原到月初，先调整再收付。首月按调整后的起点计算，避免重复备款。
{
  const plans = [planOnce(flows[3], '2027-01-01', 250.25), planOnce(flows[2], '2027-01-01', 500.5),
    planOnce(flows[2], '2027-01-31', 200), planOnce(flows[3], '2027-02-01', 1200),
    planOnce(flows[2], '2027-03-01', 2300.1)];
  for (const opening of [-100, 0, 500.5, 5000]) for (const cost of [-125.25, 0, 200.5]) {
    const forecast = cashYear(plans, opening, cost);
    const rows = forecast.rows.flatMap((row, index) => !index || !cost ? row.items : [
      { date: row.month + '-01', type: cost > 0 ? 'expense' : 'income', amount: Math.abs(cost) }, ...row.items,
    ]);
    const daily = fundingProjection('2027-01-01', rows, opening - cost);
    assert.equal(forecast.safe, true);
    assert.equal(forecast.rows.at(-1).end, daily.end, '年度调整与逐笔调整的期末一致');
    assert.equal(forecast.worst.floor, daily.low, '同日先付后收，按月汇总保留最低点');
    assert.deepEqual(fundingSteps({ steps: forecast.topUps }), fundingSteps({ steps: context.monthlyFundingSteps(daily.steps) }),
      '月初先应用正负调整，再按首次新增缺口日期备足当月所需');
  }
}
const unknownDates = cashYear([...inOut, legacyExpense], 6000);
assert.equal(unknownDates.partial, true);
assert.equal(unknownDates.rows[0].low, null);
assert.equal(unknownDates.rows[0].end, 9999.8);
assert.equal(unknownDates.worst.floor, -2000, '未定日的支出不应掩盖已知日期的缺口');
assert.equal(cashYear([legacyExpense], 0).first.date, '');
assert.equal(cashYear([], -15).first.date, '2027-01-01');
assert.equal(cashYear([], 0).worst.floor, 0);
assert.equal(cashYear([], 1e15).safe, false);

// 目标月需与排期现金分别估算，临时调整不能写回分配和原有计划。
{
  const accounts = [cashAccount, planOnce(flows[2], '2027-01-03', 40000), flows[3]];
  const goals = [
    { id: 'reserve', name: '应急', targetAmount: 132000, goalType: 'emergency', linkedAccountIds: ['cash'], allocations: { cash: 120000 }, targetDate: '2027-12' },
    { id: 'study', name: '教育', targetAmount: 62000, linkedAccountIds: ['cash'], allocations: { cash: 50000 }, targetDate: '2027-12' },
    { id: 'later', name: '旅行', priority: 'low', targetAmount: 60000, targetDate: '2027-12' },
  ];
  const records = {
    '2026-10': { cash: 1, let: 90000 }, '2026-11': { cash: 1, let: 100000 },
    '2026-12': { cash: 200000, let: 13000, rent: 10000 }, '2027-01': { cash: 500000, let: 12000 },
  };
  const scenario = {
    today: '2026-12-17', goals, accounts, records, series: context.buildMonthlySeries(accounts, records, {}),
    monthStatus: { '2026-10': 'draft', '2026-11': 'closed', '2026-12': 'closed', '2027-01': 'closed' },
    monthMeta: { '2026-11': { reviewRequired: true } },
  };
  const before = JSON.stringify(scenario);
  const inputs = context.goalScenarioBase(scenario);
  const simulate = context.projectGoalScenario;
  assert.deepEqual([inputs.count, inputs.saved, inputs.reserved], [1, 3000, 170000], '不计草稿、待复核和未来记录');
  const original = simulate(inputs);
  assert.deepEqual([original.need, original.surplus, original.low, original.availableLow], [2000, 1000, 160000, -10000]);
  assert.deepEqual([original.firstGap.date, original.firstGap.amount], ['2027-01-03', 10000], '账面足够时也检查扣预留后的首日缺口');
  const gapDates = (plans, opening = 10000, reserved = 0, changes = {}) => simulate({
    ...inputs, basis: { amount: opening }, reserved, months: inputs.months.map(m => monthlyPlans(plans, m.month)),
  }, changes);
  const bills = [planOnce(flows[2], '2027-01-05', 12000), planOnce(flows[2], '2027-01-20', 8000)];
  const gap = gapDates(bills);
  assert.deepEqual([gap.firstGap.date, gap.firstGap.amount, gap.lowDate, gap.availableLow],
    ['2027-01-05', 2000, '2027-01-20', -10000], '首次需备当天的金额，不能用全月缺口替代');
  const shifted = gapDates(bills, 10000, 0, { income: '+2000' });
  assert.deepEqual([shifted.firstGap.date, shifted.firstGap.amount], ['2027-01-20', 8000], '月初调整后首次缺口随之更新');
  const sameDay = gapDates([...bills, planOnce(flows[2], '2027-01-05', 400), planOnce(flows[3], '2027-01-05', 12000)]);
  assert.deepEqual([sameDay.firstGap.amount, sameDay.availableLow], [2400, -2400], '同日多笔合计，先支出后收入');
  const next = gapDates([planOnce(flows[2], '2027-02-10', 9100)], 10000, 500, { repayment: '300' });
  assert.deepEqual([next.firstGap.date, next.firstGap.amount], ['2027-02-10', 200], '跨月衔接调整后的余额，仅扣一次预留');
  const negative = gapDates([], -0.01);
  assert.deepEqual([negative.firstGap.date, negative.firstGap.amount], ['2027-01-01', 0.01], '负期初即为首次缺口');
  assert.equal(gapDates(bills, 20000).firstGap, null, '最低可用余额为零不提示缺口');
  assert.equal(original.large.amount, 40000);
  assert.deepEqual(Array.from(original.rows, row => row.finish), ['2027-08', '2027-08']);
  const changed = simulate(inputs, { income: '+500', expense: '100', repayment: '200' }, { study: '2027-06' });
  assert.deepEqual([changed.need, changed.surplus, changed.low, changed.availableLow], [3000, 200, 160200, -9800]);
  assert.equal(changed.firstGap.amount, 9800);
  assert.deepEqual(Array.from(changed.rows, row => row.finish), ['2027-12', '2027-06']);
  assert.equal(simulate(inputs, { repayment: '-100' }).budget, 3100);
  assert.equal(simulate(inputs, { expense: '3000' }).rows[0].finish, undefined, '没有正结余时不推断完成时间');
  const exactDate = targetAmount => simulate({ ...inputs, saved: 10000,
    active: [{ goal: { id: 'test', targetAmount, targetDate: '2027-12' }, amount: 0 }] });
  const justEnough = exactDate(120000);
  assert.equal(justEnough.onTime, true);
  assert.equal(justEnough.surplus, 0);
  assert.equal(justEnough.rows[0].finish, '2027-12');
  const delayed = exactDate(120000.05);
  assert.ok(delayed.surplus < 0 && delayed.surplus > -0.005);
  assert.equal(delayed.onTime, false, '月均不足半分仍要提示目标延期');
  assert.equal(delayed.rows[0].finish, '2028-01');
  const recurring = simulate({ ...inputs, saved: 1, active: [1, 2].map(targetAmount => ({
    goal: { id: String(targetAmount), targetAmount, targetDate: '2027-03' }, amount: 0,
  })) });
  assert.equal(recurring.surplus, 0, '按期判定消除周期小数相加的尾差');
  assert.equal(recurring.onTime, true);
  assert.ok(recurring.rows.every(row => row.finish === row.targetDate));
  assert.match(simulate(inputs, {}, { study: '2026-12' }).issue, /已到期/);
  assert.match(simulate(inputs, {}, { study: '2027-13' }).error, /年月/);
  for (const income of ['x', '1.001', '1e3', '+-1']) assert.match(simulate(inputs, { income }).error, /变化额/);
  const unknown = patch => simulate(context.goalScenarioBase({ ...scenario, ...patch }));
  assert.equal(unknown({ accounts: [...accounts, legacyExpense] }).low, null, '缺日期不估算最低现金');
  assert.equal(unknown({ accounts: [...accounts, legacyExpense] }).firstGap, null, '缺日期不推断首次缺口');
  assert.equal(unknown({ monthStatus: {} }).firstGap, null, '期初未知不显示确定缺口');
  assert.equal(unknown({ monthStatus: {} }).need, null);
  const over = unknown({ records: { ...records, '2026-12': { cash: 100000 } } });
  assert.equal(over.need, null);
  assert.equal(over.availableLow, null, '超额安排不能重复扣除');
  assert.equal(over.firstGap, null);
  assert.equal(JSON.stringify(scenario), before);
}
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
const legacy = context.normalizeImportedData(base);
assert.equal(legacy.withdrawalRate, 4);
assert.equal(legacy.accounts[0].active, true);
assert.equal(Object.keys(legacy).length, 9);
assert.equal(legacy.fundingReview, undefined, '未核对的旧账本不补写备款字段');
const extension = { nested: [1, false, null] };
const extendedBook = context.normalizeImportedData({ ...base, extraData: extension, withdrawalRate: '5' });
assert.equal(extendedBook.withdrawalRate, 5);
assert.deepEqual(JSON.parse(JSON.stringify(extendedBook)).extraData, extension);
{
  const copy = value => JSON.parse(JSON.stringify(value));
  const marker = { format: 'family-finance/backup', version: 1 };
  const file = copy(context.createLedgerBackup(extendedBook));
  assert.deepEqual(file.familyFinanceBackup, marker);
  assert.equal(Object.hasOwn(extendedBook, 'familyFinanceBackup'), false, '版本标记只属于下载文件');
  assert.deepEqual(copy(context.normalizeBackupData(file)), copy(extendedBook), '新备份恢复后账本不含文件元数据');
  assert.deepEqual(file.familyFinanceBackup, marker, '校验不能修改输入文件');
  assert.deepEqual(copy(context.normalizeBackupData(base)), copy(legacy), '旧备份继续按原规则读取');
  const custom = { ...extendedBook, version: 50, familyFinanceBackup: { format: 'other', version: 100 },
    familyFinanceBackup2: null, other: { ...marker, version: 10 } };
  const nested = copy(context.createLedgerBackup(custom));
  assert.deepEqual(nested.familyFinanceBackup, custom.familyFinanceBackup, '同名自定义字段不能被覆盖');
  assert.equal(nested.familyFinanceBackup2, null);
  assert.deepEqual(nested.familyFinanceBackup3, marker);
  assert.deepEqual(copy(context.normalizeBackupData(nested)), copy(custom), '仅识别指定命名空间和产品格式');
  assert.deepEqual(copy(context.createLedgerBackup(context.normalizeBackupData(nested))), nested, '重复导入导出不累积版本标记');
  for (const [backup, expected] of [[file, extendedBook], [nested, custom]]) {
    const retained = context.normalizeImportedData(backup);
    const reexported = copy(context.createLedgerBackup(retained));
    assert.deepEqual(reexported, backup, '旧应用保留在本地的版本标记再次导出时复用');
    assert.deepEqual(copy(context.normalizeBackupData(reexported)), copy(expected), '经旧应用再导出的备份可恢复');
  }
  for (const version of [null, undefined, 0, -1, 1.5, '1', true]) {
    assert.throws(() => context.normalizeBackupData({ ...file, familyFinanceBackup: { ...marker, version } }), /备份版本无效/);
  }
  const future = { ...nested, familyFinanceBackup3: { ...marker, version: 2 } };
  assert.throws(() => context.normalizeBackupData(future), /更新版本.*升级应用/);
  assert.deepEqual(copy(context.normalizeImportedData(future)), future, '本地账本的自定义扩展不触发文件版本处理');
  assert.deepEqual(copy(context.createLedgerBackup(future)), future, '旧应用保留的未来版本标记不降级');
  assert.throws(() => context.normalizeBackupData({ ...file, familyFinanceBackup2: marker }), /多个.*版本标记/);
  assert.throws(() => context.normalizeBackupData({ ...file, records: { '2027-01': { unknown: 1 } } }), /无法匹配账户/);
  for (const invalid of [null, [], 'invalid']) assert.throws(() => context.normalizeBackupData(invalid), /无效|不是有效/);
}
{
  // 多期投资记录复用同一账户索引，末月最后一户的错误也必须被发现。
  const accounts = Array.from({ length: 50 }, (_, i) => ({ ...cashAccount, id: 'fund' + i, category: 'investment', active: true }));
  const values = value => Object.fromEntries(accounts.map(a => [a.id, value]));
  const records = {}, monthMeta = {};
  for (let i = 0; i < 240; i++) {
    const key = context.monthKeyAt(2000 * 12 + i);
    records[key] = values(1000 + i);
    monthMeta[key] = { investmentFlows: values(0), investmentClasses: values('index') };
  }
  const large = context.createLedger({ accounts, records, monthMeta });
  const file = JSON.parse(JSON.stringify(context.createLedgerBackup(large)));
  assert.deepEqual(JSON.parse(JSON.stringify(context.normalizeBackupData(file))), JSON.parse(JSON.stringify(large)), '大账本备份往返');
  file.monthMeta['2019-12'].investmentFlows.fund49 = 1.001;
  assert.throws(() => context.normalizeBackupData(file), /2019-12.*fund49.*投资信息无效/);
  assert.throws(() => context.normalizeImportedData({ ...large, accounts: [...accounts, accounts.at(-1)] }), /fund49.*重复/);
}
const clearBook = context.createLedger({ withdrawalRate: extendedBook.withdrawalRate });
assert.equal(clearBook.withdrawalRate, 5);
assert.equal(clearBook.extraData, undefined, '清空全部不应残留上一份账本的扩展数据');
assert.equal(clearBook.accounts.length, 0);
const demoBook = context.buildDemo();
assert.equal(demoBook.isDemoData, true);
assert.equal(demoBook.withdrawalRate, 4);
assert.equal(JSON.stringify(context.normalizeImportedData(demoBook)), JSON.stringify(demoBook));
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
const compared = context.getImportRecordComparison(
  { '2026-03': { cash: 10000, loan: -10, bonus: 0, same: '120.00', empty: '' } },
  { '2026-03': { cash: 100, loan: 0, same: 120, empty: 0, added: 5 } });
assert.deepEqual(Array.from(compared.amountChanges, row => [row.month, row.id, row.before, row.after, row.delta]), [
  ['2026-03', 'cash', 10000, 100, -9900], ['2026-03', 'loan', -10, 0, 10],
  ['2026-03', 'bonus', 0, undefined, null], ['2026-03', 'empty', null, 0, null], ['2026-03', 'added', undefined, 5, null],
], '按账户和月份比对，区分缺失、空白与零，数值相等的旧字符串不报差异');
assert.equal(importComparison.amountChanges.length, 0, '损坏账本不猜测实录差异');
assert.deepEqual(Array.from(compared.amountChanges, row => [row.amountLabel, row.deltaLabel]), [
  ['¥10,000 → ¥100', '-¥9,900'], ['-¥10 → ¥0', '+¥10'],
  ['¥0 → 缺失', ''], ['未填写 → ¥0', ''], ['缺失 → ¥5', ''],
], '预览缺失或未填写金额时不显示差额，零元仍按实录比较');
const preciseComparison = context.getImportRecordComparison(
  { '2026-03': { small: 3.001, tiny: 1e-7, old: '10000.0000000000001', same: '.5000', blank: null, credit: '-.015' } },
  { '2026-03': { small: 3.002, tiny: 0, old: '10000.0000000000002', same: 0.5, added: '', credit: '0.1' } });
assert.deepEqual(Array.from(preciseComparison.amountChanges, row => [row.id, row.amountLabel, row.deltaLabel]), [
  ['small', '¥3.001 → ¥3.002', '+¥0.001'], ['tiny', '¥0.0000001 → ¥0', '-¥0.0000001'],
  ['old', '¥10,000.0000000000001 → ¥10,000.0000000000002', '+¥0.0000000000001'],
  ['blank', '未填写 → 缺失', ''], ['credit', '-¥0.015 → ¥0.1', '+¥0.115'], ['added', '缺失 → 未填写', ''],
], '超过分位的实录按原精度比较，数字和旧版十进制文本均不引入浮点尾差');
{
  const before = { name: '旧卡', member: '共同', classificationHistory: { '2026-05': { member: '老公' } } };
  const after = { name: '新卡', member: '共同', classificationHistory: { '2026-03': { member: '老婆' } } };
  assert.equal(context.importAccountLabel('2026-02', before, after), '老公 · 旧卡 → 老婆 · 新卡');
  assert.equal(context.importAccountLabel('2026-03', before, after), '老公 · 旧卡 → 共同 · 新卡');
  assert.equal(context.importAccountLabel('2026-05', before, after), '共同 · 旧卡 → 共同 · 新卡');
  assert.equal(context.importAccountLabel('2026-02', before, before), '老公 · 旧卡');
  assert.equal(context.importAccountLabel('2026-02', undefined, after), '老婆 · 新卡');
  assert.equal(context.importAccountLabel('2026-02', before, undefined), '老公 · 旧卡');
}

{
  const month = '2026-01';
  const book = context.normalizeImportedData({
    accounts: [
      { id: 'a', type: 'asset', category: 'investment', name: '基金', member: '共同' },
      { id: 'b', type: 'expense', name: '租金', member: '共同', plan: makePlan('2026-01-02', 80, 1),
        additionalPlans: [makePlan('2026-01-16', 20, 1)] },
      { id: 'c', type: 'expense', name: '月费', member: '共同', isFixed: true, fixedAmount: 0 },
    ],
    records: { [month]: { a: 100, b: 100 }, '2026-02': { a: 90 }, '2026-03': { a: 120 }, '2026-04': { a: 110 } },
    monthStatus: { [month]: 'closed', '2026-02': 'closed', '2026-03': 'closed', '2026-04': 'draft' },
    monthMeta: { [month]: { investmentClasses: { a: 'stock' }, planAmounts: { b: 100 } } },
    goals: [{ id: 'g', name: '购车', targetDate: '2028-09', targetAmount: 500, linkedAccountIds: ['a'], allocations: { a: 40 } }],
    goalHistory: { [month]: { g: { currentAmount: 40 } } }, investmentTargets: { stock: 60, bond: 40 },
  });
  const clone = structuredClone(book);
  clone.investmentTargets = { bond: 40, stock: 60 };
  clone.accounts.reverse();
  clone.lastExportAt = '2026-04-01';
  assert.equal(context.getImportComparison(book, clone).groups.length, 0, '不因导出时间、字段或账户顺序误报');
  const withDraft = meta => context.normalizeImportedData({
    ...book, monthMeta: { ...book.monthMeta, '2026-04': meta },
  });
  const draftFields = { pendingAmountDrafts: { a: '' }, pendingInvestmentDrafts: { a: '-' }, pendingAmountOriginals: { a: 0 } };
  const drafted = withDraft(draftFields);
  const draftImpact = context.getImportComparison(drafted, book);
  assert.equal(draftImpact.amountChanges.length, 0);
  assert.equal(draftImpact.statusChanges.length, 0);
  assert.deepEqual(Array.from(draftImpact.groups, group => [group.label, ...group.items]), [
    ['月结草稿', '2026-04 · 金额草稿、净投入草稿、草稿原金额'],
  ], '实录和状态相同也要显示即将被覆盖的草稿和原值');
  for (const [field, label, value] of [['pendingAmountDrafts', '金额草稿', '0'], ['pendingInvestmentDrafts', '净投入草稿', ''], ['pendingAmountOriginals', '草稿原金额', -5]]) {
    const changed = withDraft({ ...draftFields, [field]: { a: value } });
    assert.deepEqual(Array.from(context.getImportComparison(drafted, changed).groups[0].items), ['2026-04 · ' + label]);
  }
  assert.equal(context.getImportComparison(book, withDraft({
    pendingAmountDrafts: {}, pendingInvestmentDrafts: {}, pendingAmountOriginals: {},
  })).groups.length, 0, '空草稿集合与旧备份缺省值等价');
  clone.monthMeta[month] = { reviewRequired: true };
  clone.monthMeta['2026-02'] = { reopenedAt: '2026-04-01' };
  clone.monthStatus['2026-03'] = 'draft';
  clone.monthStatus['2026-04'] = 'closed';
  clone.accounts[0].fixedAmount = 30;
  clone.accounts[1].additionalPlans[0].amount = 40;
  clone.goals[0].allocations.a = 60;
  clone.goalHistory[month].g.currentAmount = 60;
  delete clone.investmentTargets;
  const impact = context.getImportComparison(book, context.normalizeImportedData(clone));
  assert.equal(impact.amountChanges.length, 0);
  assert.equal(impact.removedMonths.length, 0);
  assert.deepEqual(Array.from(impact.statusChanges, row => [row.month, row.before, row.after]), [
    ['2026-04', 'draft', 'official'], ['2026-03', 'official', 'draft'],
    ['2026-02', 'official', 'reopened'], [month, 'official', 'review'],
  ], '金额和月份都未改变也要揭示正式指标的变化');
  assert.deepEqual(Array.from(impact.groups, group => [group.label, ...group.items]), [
    ['收付计划与固定项', '共同 · 租金 · 调整', '共同 · 月费 · 调整'], ['目标与分配', '购车 · 调整'],
    ['历史快照', '2026-01 · 目标、计划、投资分类'], ['设置与核对', '投资配置目标 · 移除'],
  ], '计划总数、目标名称不变时仍识别附加计划、零元固定项和资金分配变化');
  const legacy = { accounts: [], records: {} };
  const removal = context.getImportComparison(book, legacy);
  assert.equal(removal.statusChanges.filter(row => row.before === 'official' && row.after === 'missing').length, 3);
  assert.equal(context.getImportComparison(legacy, book).statusChanges.length, 4);
  const unreadable = context.getImportComparison(null, book);
  assert.equal(unreadable.currentReadable, false);
  assert.equal(unreadable.groups, undefined, '本机损坏时不以空账本或演示数据推断覆盖影响');
}

const previousKey = run('PREVIOUS_KEY');
const guardKey = previousKey + ':guard';
const stored = { raw: null, previous: null, reads: 0, writes: 0, checkpoints: 0, mode: 'normal' };
context.localStorage = {
  getItem(key) {
    if (key === guardKey) return stored.guard ?? null;
    if (key === previousKey) {
      if (stored.mode === 'previous-mismatch' && stored.checkpoints === 1) return '其他恢复点';
      if (stored.mode === 'previous-read-error' && stored.checkpoints === 1) throw new Error('上一版本无法读回');
      return stored.previous;
    }
    stored.reads += 1;
    if (stored.mode === 'read-error' || (stored.mode === 'verify-error' && stored.writes > 0)) throw new Error('读取失败');
    return stored.raw;
  },
  setItem(key, value) {
    if (key === guardKey) {
      if (stored.mode === 'guard-full') throw new Error('空间不足');
      if (stored.mode !== 'guard-silent') stored.guard = value;
      return;
    }
    if (key === previousKey) {
      stored.checkpoints++;
      if (stored.mode === 'previous-full') throw new Error('空间不足');
      if (stored.mode !== 'previous-silent') stored.previous = value;
      if (stored.mode === 'changed-after-previous') stored.raw = '另一页的新版本';
      return;
    }
    stored.writes += 1;
    if (stored.mode === 'write-error') throw new Error('写入失败');
    if (stored.mode === 'silent') return;
    stored.raw = stored.mode === 'overwritten' ? '另一页面的新数据' : value;
  },
  removeItem(key) {
    if (key === guardKey) { if (stored.mode !== 'guard-remove-silent') stored.guard = null; return; }
    assert.equal(key, previousKey);
    stored.previous = null;
  },
};
const save = (payload, expected) => {
  context.savePayload = payload;
  context.saveExpected = expected;
  return run('saveFinancialData(savePayload, saveExpected)');
};
const extensionRaw = JSON.stringify(extendedBook);
stored.raw = extensionRaw;
const openedBook = context.loadSaved().data;
assert.equal(save(JSON.stringify(openedBook), extensionRaw).status, 'saved');
assert.equal(stored.writes, 0, '打开规范扩展账本时无需重写');
const editedRaw = JSON.stringify({ ...openedBook, withdrawalRate: 4 });
assert.equal(save(editedRaw, extensionRaw).status, 'saved');
assert.deepEqual(JSON.parse(stored.raw).extraData, extension);
Object.assign(stored, { raw: null, reads: 0, writes: 0 });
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
{
  const month = '2026-01';
  const account = { id: 'new', type: 'asset', category: 'investment', member: '共同', name: '新投资' };
  const model = vm.createContext({
    account, sel: month, latestMonth: month, isClosed: false, amountDrafts: {},
    isInvestment: run('isInvestment'), undoAmounts: { new: { original: undefined } },
    setInputReviewed() {}, setUndoAmounts() {},
  });
  model.setRecords = update => { model.records = update(model.records); };
  vm.runInContext(appDeclarations('Closing', 'undoAmountEdit'), model);
  for (const meta of [{ investmentFlows: { new: 100 } }, { investmentFlows: { new: 0 } },
    { pendingInvestmentDrafts: { new: '-' } }]) {
    model.records = { [month]: { new: 5000 } };
    vm.runInContext('undoAmountEdit(account)', model);
    assert.equal(model.records[month].new, '', '撤销新账户余额后应保留待录占位，不推断为 0');
    const draft = { accounts: [account], records: model.records, monthStatus: { [month]: 'draft' }, monthMeta: { [month]: meta } };
    const raw = JSON.stringify(draft);
    assert.equal(save(raw, stored.raw).status, 'saved');
    const reopened = context.loadSaved();
    assert.equal(reopened.error, null);
    assert.equal(JSON.stringify(reopened.data.monthMeta[month]), JSON.stringify(meta), '刷新后保留净投入或未确认草稿');
    assert.equal(context.getClosingReview([account], reopened.data.records[month], meta, false).closeBlockers.length, 1);
    const writes = stored.writes;
    const invalid = JSON.stringify({ ...draft, records: { [month]: {} } });
    assert.equal(save(invalid, raw).status, 'error', '无当月账户键的投资信息不能覆盖可读版本');
    assert.equal(stored.raw, raw);
    assert.equal(stored.writes, writes);
  }
  Object.assign(stored, { raw: initialRaw, reads: 0, writes: 0 });
}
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
for (const tab of [tabA, tabB]) {
  core.runInContext(tab);
  storage.runInContext(tab);
}
assert.equal(vm.runInContext('saveFinancialData(payload, expectedRaw).status', tabA), 'saved');
stored.writes = 0;
assert.equal(vm.runInContext('saveFinancialData(payload, expectedRaw).status', tabB), 'conflict', '旧标签页仅更新导出时间也必须检测到冲突');
assert.equal(stored.writes, 0);
assert.equal(stored.raw, updatedRaw);

const sourceGoal = { id: 'source-goal', name: '目标', goalType: 'standard', targetAmount: '200000', currentAmount: '800', targetDate: '2030-12', linkedAccountIds: ['cash'] };
{
  const ledger = context.createLedger({ accounts: [cashAccount], records: { '2027-01': { cash: 1000 }, '2027-02': { cash: 2000 } },
    monthStatus: { '2027-01': 'closed', '2027-02': 'closed' }, monthMeta: { '2027-02': { reviewRequired: true } } });
  const draft = context.changeGoalDraftAllocation(sourceGoal, 'cash', '1000');
  const added = context.applyLedgerChange(ledger, context.saveLedgerGoal, draft, null, 'g1');
  assert.equal(added.goals[0].allocations.cash, 1000, '使用最新正式月份的可分配余额');
  assert.equal(added.goals[0].id, 'g1');
  assert.equal(ledger.goals.length, 0);
  assert.equal(sourceGoal.allocations, undefined, '编辑分配不改原始目标');
  const over = context.changeGoalDraftAllocation(draft, 'cash', '1000.01');
  assert.equal(context.saveLedgerGoal(added, over, 'g1'), null, '待复核大额余额不参与新增分配');
  assert.equal(context.saveLedgerGoal(added, draft, 'missing'), null);
  assert.equal(context.saveLedgerGoal(added, draft, null, 'g1'), null);
  assert.equal(context.saveLedgerGoal(added, { ...draft, linkedAccountIds: ['cash', 'cash'] }, 'g1'), null);
  const whole = context.changeGoalDraftAllocation(draft, 'cash', undefined);
  assert.equal(context.saveLedgerGoal(added, whole, 'g1').goals[0].allocations, undefined, '改为整户时删除金额分配');
}
const goalDraftContext = vm.createContext({
  draft: { ...sourceGoal, linkedAccountIds: [...sourceGoal.linkedAccountIds] }, emptyDraft: { currentAmount: '', linkedAccountIds: [] },
  accounts: [{ id: 'cash', type: 'asset', category: 'cash' }, { id: 'other', type: 'asset', category: 'cash' }],
  latestRec: { cash: 100000, other: 30000 }, changeGoalDraftSource: run('changeGoalDraftSource'),
  validateGoalDraft: context.validateGoalDraft, saveLedgerGoal: context.saveLedgerGoal,
  clearFieldError: () => {}, setEditingId: () => {}, setError: () => {}, setFormOpen: () => {},
  manualAmountNotice: false, goals: [sourceGoal], editingId: 'source-goal',
  requestAnimationFrame: (callback) => callback(), document: { getElementById: () => ({ focus() {} }) },
  transact: () => { throw new Error('切换来源、取消或非法金额不能改写正式目标'); },
});
goalDraftContext.setDraft = (draft) => { goalDraftContext.draft = draft; };
goalDraftContext.setManualAmountNotice = (notice) => { goalDraftContext.manualAmountNotice = notice; };
goalDraftContext.setFieldErrors = (errors) => { goalDraftContext.fieldErrors = errors; };
vm.runInContext(appDeclarations('Goals', 'changeSource', 'saveGoal', 'cancelEdit'), goalDraftContext);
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
vm.runInContext('saveGoal()', goalDraftContext);
assert.equal(goalDraftContext.fieldErrors.currentAmount, '当前已准备金额不能为负数');
let submittedGoals;
goalDraftContext.transact = (operation, ...args) => {
  const { goals, accounts, latestRec } = goalDraftContext;
  const ledger = context.createLedger({ goals, accounts, records: { '2027-01': latestRec }, monthStatus: { '2027-01': 'closed' } });
  const next = context.applyLedgerChange(ledger, operation, ...args);
  assert.notEqual(next.goals, goals, '表单确认提交必须由真实业务操作生成目标列表');
  submittedGoals = next.goals;
};
vm.runInContext('changeSource("other", true); saveGoal()', goalDraftContext);
const relinkedGoal = submittedGoals?.[0];
assert.ok(relinkedGoal, '重新关联正余额来源后不被已隐藏的负数手动草稿阻止保存');
assert.deepEqual(Array.from(relinkedGoal.linkedAccountIds), ['other']);
assert.equal(goalDraftContext.fieldErrors.currentAmount, undefined);
assert.equal(goalDraftContext.manualAmountNotice, false, '恢复自动汇总并保存后清除手动切换提示');
assert.equal(run('resolveGoalCurrentAmount')(relinkedGoal, goalDraftContext.latestRec, goalDraftContext.accounts), 30000);

submittedGoals = undefined;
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
goalDraftContext.accounts = [...goalDraftContext.accounts,
  { id: 'legacy', type: 'liability', name: '旧来源' }, { id: 'disabled', type: 'asset', active: false },
  { id: 'stock', type: 'asset', category: 'investment' }, { id: 'home', type: 'asset', category: 'fixed' }];
goalDraftContext.latestRec.legacy = 70000;
goalDraftContext.draft = { ...sourceGoal, goalType: 'emergency', linkedAccountIds: ['legacy', 'gone', 'stock'] };
const sourceChoices = context.goalSourceChoices(goalDraftContext.accounts, goalDraftContext.draft);
assert.deepEqual(Array.from(sourceChoices.visibleAssetAccounts, account => account.id), ['cash', 'other', 'stock'], '已关联的投资可取消，不能新选停用或固定资产');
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
const beforeGoalDeletion = context.createLedger({
  goals: context.currentGoals, goalHistory: { '2026-01': context.oldSnapshots, '2026-02': firstSnapshots },
});
const historyBeforeDeletion = JSON.stringify(beforeGoalDeletion.goalHistory);
const deleteGoalContext = context.applyLedgerChange(beforeGoalDeletion, context.deleteLedgerGoal, 'linked');
assert.equal(beforeGoalDeletion.goals.length, 3, '原目标列表保持不变');
assert.equal(context.deleteLedgerGoal(deleteGoalContext, 'linked'), null, '不存在的目标不能再次删除');
assert.deepEqual(deleteGoalContext.goals.map(goal => goal.id), ['manual', 'new-goal']);
assert.equal(JSON.stringify(deleteGoalContext.goalHistory), historyBeforeDeletion, '删除当前目标不清除任何月份的目标快照');
const buildSnapshots = run('buildGoalSnapshots');
assert.equal(buildSnapshots(deleteGoalContext.goals, context.goalRecord, context.goalAccounts).linked, undefined, '新月份不再记录删除的目标');
assert.equal(buildSnapshots(deleteGoalContext.goals, context.goalRecord, context.goalAccounts, deleteGoalContext.goalHistory['2026-01']).linked.currentAmount, 25000, '重结仍按删除前原来源更新目标余额');
let reclassify = context.createLedger({
  accounts: [{ id: 'cash', type: 'asset', category: 'cash' }], goals: [],
  records: { '2026-01': { cash: 20000 }, '2026-02': { cash: 20000 }, '2026-03': { cash: -100 },
    '2026-04': { cash: 0 }, '2026-05': { cash: 500 }, '2026-06': { cash: 20000 }, '2026-07': { cash: 20000 } },
  goalHistory: { '2026-01': context.oldSnapshots, '2026-02': { normal: { ...context.oldSnapshots.linked, goalType: 'standard' } },
    '2026-03': { linked: { ...context.oldSnapshots.linked, currentAmount: -100 } },
    '2026-04': { linked: { ...context.oldSnapshots.linked, currentAmount: 0 } },
    '2026-05': { manual: context.oldSnapshots.manual }, '2026-07': context.oldSnapshots },
  monthMeta: { '2026-01': { planAmounts: {} }, '2026-07': { reopenedAt: '2026-10-04' } },
});
reclassify.monthStatus = Object.fromEntries(Object.keys(reclassify.records).map(month => [month, month === '2026-07' ? 'draft' : 'closed']));
const changeClassification = account => { reclassify = context.applyLedgerChange(reclassify, context.saveAccount, account); };
const flaggedMonths = () => Object.keys(reclassify.monthMeta).filter(month => reclassify.monthMeta[month].reviewRequired).sort();
const beforeCategoryChange = JSON.stringify(reclassify.goalHistory);
changeClassification({ ...reclassify.accounts[0], member: '共同' });
assert.deepEqual(flaggedMonths(), [], '仅改成员不影响快照计入口径');
changeClassification({ ...reclassify.accounts[0], category: 'investment' });
assert.deepEqual(flaggedMonths(), ['2026-01', '2026-03'], '现金改投资只复核有非零余额的已结账应急快照，包括已删除目标');
assert.ok(reclassify.monthMeta['2026-01'].planAmounts);
assert.equal(buildSnapshots([], reclassify.records['2026-01'], reclassify.accounts, context.oldSnapshots).linked.currentAmount, 20000,
  '应急来源改为投资后重结，原资金仍留在历史快照，不能重算为零');
{
  const snapshot = { ...context.oldSnapshots.linked, linkedAccountIds: ['cash', 'new-cash'], currentAmount: 21000 };
  const rec = { cash: 20000, 'new-cash': 1000 };
  const close = (accounts, record = rec, original = snapshot) =>
    context.closingSnapshots([], record, accounts, { g: original }, true).g;
  for (const accounts of [context.goalAccounts.slice(1), [...reclassify.accounts, context.goalAccounts[1]]]) {
    const result = close(accounts);
    assert.deepEqual(result, snapshot, '删除或改类一个来源不能用剩余账户小计改写历史');
    const history = context.reviewGoalHistory({ '2026-01': { g: result } }, accounts,
      { '2026-01': rec }, [{ month: '2026-01' }], {});
    assert.match(history.get('g')[0].issue, /来源/);
  }
  assert.equal(close(context.goalAccounts, { ...rec, cash: 0 }).currentAmount, 1000, '确认余额为零时允许重算');
  assert.equal(close(context.goalAccounts, { 'new-cash': 1000 }).currentAmount, 21000);
  const original = { '2026-01': { g: snapshot } };
  const legacy = { ...snapshot, currentAmount: 100.1 + 200.2, targetAmount: 400, targetDate: '2026-06' };
  const reviewLegacy = saved => context.reviewGoalHistory({ '2026-01': { g: saved } }, context.goalAccounts,
    { '2026-01': { cash: 100.1, 'new-cash': 200.2 } }, [{ month: '2026-01' }], {}).get('g')[0];
  assert.equal(reviewLegacy(legacy).issue, '', '旧版逐户相加产生的尾差不应阻断历史比较');
  assert.equal(reviewLegacy(legacy).currentAmount, 300.3);
  assert.notEqual(legacy.currentAmount, 300.3, '复核不得改写旧快照原值');
  assert.match(reviewLegacy({ ...legacy, currentAmount: 300.30000000000007 }).issue, /不一致/,
    '仅容许旧版算法能复现的浮点尾差');
  const records = { '2026-01': { ...rec, cash: 20000.001 } };
  assert.match(context.reviewGoalHistory(original, context.goalAccounts, records, [{ month: '2026-01' }], {}).get('g')[0].issue,
    /不一致/, '快照与原始余额相差不到一分也不能视为相同');
  const missing = { ...snapshot };
  delete missing.currentAmount;
  assert.deepEqual(close(context.goalAccounts, rec, missing), missing, '旧快照未记余额时不倒填');
}
reclassify.monthMeta['2026-01'].reviewReason = '历史修正';
changeClassification({ ...reclassify.accounts[0], category: 'fixed' });
assert.deepEqual(flaggedMonths(), ['2026-01', '2026-02', '2026-03'], '投资改固定资产还影响普通目标');
changeClassification({ ...reclassify.accounts[0], category: 'cash' });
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
{
  const meta = { pendingAmountDrafts: { 'unused-disabled': '-' } };
  const rows = context.getClosingAccounts(context.closingFixture, {}, false, meta);
  const review = context.getClosingReview(rows, {}, meta, false);
  assert.ok(review.closeBlockers.some(item => item.id === 'unused-disabled'), '建月后新增再停用的账户不丢失首笔无效草稿');
  assert.equal(context.getClosingAccounts(context.closingFixture, {}, false, {}).some(row => row.id === 'unused-disabled'), false);
}

const latestSnapshots = reopenedAt => context.closingSnapshots(
  context.currentGoals, context.goalRecord, context.goalAccounts, undefined,
  context.preserveRecordedAccounts(false, 'draft', { reopenedAt }),
);
assert.equal(context.preserveRecordedAccounts(true, 'draft'), true);
assert.equal(context.preserveRecordedAccounts(false, 'closed'), true);
assert.equal(Object.keys(latestSnapshots('2026-10-04')).length, 0, '旧版最新月份重新编辑且没有快照时，不用今天目标补写历史');
assert.equal(Object.keys(latestSnapshots(null)).length, context.currentGoals.length, '最新月份首次结账仍记录当前目标');

let calendarParts = [2026, 9, 4, 12];
const monthlyContext = { accounts: base.accounts };
const monthlyState = (month, status = 'closed') => context.getMonthlyReminder(
  month ? { month } : null, monthlyContext.accounts, month ? { [month]: status } : {}, new Date(...calendarParts),
);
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
const fireDisplayBody = appDeclarations('FirePlan', 'hasFireExpenseData', 'paused', 'monthlySaving', 'yearsText', 'projectFireScenario');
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

// 用真实公式的结果贯穿进度、覆盖月数、线性时间与情景推演，避免各自判断临界值。
{
  const format = vm.runInContext('(() => { ' + displayDeclarations
    + 'return { progressText, coverageText }; })()', context);
  const estimate = (invest, exp = 5000.02, count = 1) => context.calculateFire(
    Array.from({ length: count }, (_, i) => ({ month: '2026-' + String(i + 1).padStart(2, '0'), exp, saved: 5000, invest })), 4);
  const unrounded = [{ month: '2026-12', exp: 5000.02, saved: 5000, invest: 1500005.999 }];
  assert.equal(context.fireAfterGoals(unrounded, 4, [], [], {}).progress, estimate(1500005.999).progress,
    '扣除零元不得把未达标的旧余额舍入到达标');
  for (const count of [1, 12]) {
    const atTarget = estimate(1500006, 5000.02, count);
    assert.equal(format.progressText(atTarget.progress), '100.0%');
    assert.equal(format.coverageText(atTarget.coverageMonths, 12), '12.0');
    assert.equal(atTarget.remaining, 0);
    assert.equal(atTarget.passiveGap, 0);
    assert.equal(atTarget.years, 0);
    assert.equal(fireDisplay(atTarget.annualExp, atTarget.invest, atTarget.years).scenario.months, 0);
    const short = estimate(1500005.99, 5000.02, count);
    assert.equal(format.progressText(short.progress), '99.9%');
    assert.equal(format.coverageText(short.coverageMonths, 12), '不足 12');
    assert.equal(short.remaining.toFixed(2), '0.01');
    assert.ok(short.passiveGap > 0 && short.years > 0);
    const display = fireDisplay(short.annualExp, short.invest, short.years);
    assert.doesNotMatch(display.yearsText, /已达成|0\.0 年/);
    assert.equal(display.scenario.months, 1);
  }
  for (const exp of [0, -1]) {
    assert.equal(estimate(1500006, exp).years, null);
    assert.equal(estimate(1500006, exp).targetMonth, null);
  }
}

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
core.runInContext(overviewContext);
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
{
  const progress = (currentAmount, targetAmount = 1000.01, targetDate = '2026-02', month = '2026-02') =>
    context.compareGoalSnapshots({ month: '2026-01', targetAmount, targetDate, currentAmount: 1000 }, { month, currentAmount });
  assert.equal(progress(1000.01).actualIncrease, 0.01);
  assert.equal(progress(1000.01).meetsReference, true, '到期补足最后一分须达到参考值');
  assert.equal(progress(1000.00999).meetsReference, false, '不足一分的真实缺口不能抹平');
  assert.equal(progress(1000.3, 1000.4, '2026-05', '2026-04').meetsReference, true,
    '四个月需补 0.4 元，第三个月已补 0.3 元，避开 0.1 × 3 的尾差');
}
{
  const accounts = [{ id: 'a', type: 'asset', category: 'investment',
    classificationHistory: { '2026-03': { member: '共同', category: 'cash' } } }];
  const goals = [70000, 20000].map((amount, i) => ({
    id: 'g' + i, goalType: 'emergency', linkedAccountIds: ['a'], allocations: { a: amount },
    targetAmount: amount, targetDate: '2026-03',
  }));
  const records = { '2026-01': { a: 90000 }, '2026-02': { a: 90000 } };
  const status = { '2026-01': 'closed', '2026-02': 'closed' };
  const snapshots = context.closingSnapshots(goals, records['2026-01'], context.accountsAtMonth(accounts, '2026-01'));
  const history = { '2026-01': snapshots, '2026-02': snapshots };
  const review = (meta = {}) => context.reviewGoalHistory(history, accounts, records,
    context.buildOfficialSeries(accounts, records, status, meta), meta).get('g0');
  const compare = rows => context.compareGoalSnapshots(...rows).actualIncrease;
  assert.equal(compare(review()), 0, '按快照月份归类，后续转为投资不影响当时的现金来源');
  for (const meta of [{ '2026-02': { reopenedAt: '2026-03-01' } }, { '2026-01': { reviewRequired: true } }]) {
    assert.equal(compare(review(meta)), undefined, '前后任一期未复核都暂停历史比较');
  }
  status['2026-02'] = 'draft';
  assert.match(review()[1].issue, /结账/);
  status['2026-02'] = 'closed';
  records['2026-02'].a = 80000;
  history['2026-02'] = context.closingSnapshots([], records['2026-02'], context.accountsAtMonth(accounts, '2026-02'), snapshots, true);
  const unchanged = JSON.stringify(history);
  assert.equal(review()[1].currentAmount, 70000);
  assert.match(review()[1].issue, /超额/, '本目标单独未超额，也要检查当期其他目标的分配');
  assert.equal(compare(review()), undefined, '更正历史余额后不能用旧快照判定进度达标');
  assert.equal(JSON.stringify(history), unchanged, '复核不改写快照');
  records['2026-02'].a = 20000;
  assert.match(review()[1].issue, /超额/);
  records['2026-02'] = {};
  assert.match(review()[1].issue, /余额/);
  records['2026-02'].a = 90000;
  history['2026-02'] = { g0: { ...snapshots.g0, currentAmount: 60000 } };
  assert.match(review()[1].issue, /不一致/);
  history['2026-02'] = { g0: { currentAmount: 123, targetAmount: 1000, targetDate: '2026-03' } };
  assert.match(review()[1].issue, /来源/, '缺少来源信息的旧快照不按现在的目标反推');
  assert.equal(review()[1].currentAmount, 123);
  history['2026-02'].g0.linkedAccountIds = [];
  assert.equal(compare(review()), 123 - 70000, '明确手动记录的金额保留历史变化');
}
const overviewGoalBody = appDeclarations('OverviewReview', 'goalConflicts', 'goalNow', 'goalCurrentMonthIndex', 'goalPlans',
  'activeGoalPlans', 'completedGoalCount', 'coverageReviewCount', 'fundedGoalPlans', 'totalMonthlyNeed', 'recentAvgSaved', 'goalMonthlyBalance');
const overviewGoals = () => vm.runInContext(`(() => {${overviewGoalBody} return { goalPlans, activeGoalPlans, completedGoalCount, coverageReviewCount, totalMonthlyNeed, goalMonthlyBalance }; })()`, overviewContext);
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
const cashTrendState = context.getOverviewTrends([
  { month: '2026-01', label: '1月', inc: 0, exp: 10000, saved: -10000 },
  { month: '2026-03', label: '3月', inc: 10000, exp: 20000, saved: -10000 },
]).cashTrend;
assert.equal(cashTrendState[0].储蓄率, null, '最近一期摘要遇到零收入不显示虚假储蓄率');
assert.equal(cashTrendState[1].储蓄率, -1);
assert.equal(cashTrendState[1].结余, -1);
assert.equal(cashTrendState[1].比较口径, '较上次记录');
{
  const rows = ['2025-12', '2026-01', '2026-03', '2026-06'].map((month, i) => ({
    month, label: month.slice(2), cash: 100, invest: 200, fixed: 0, nw: 300, liab: 0,
    inc: 20, exp: 10, saved: 10, netChange: i ? 0 : null, nonCashChange: -10,
  }));
  const trends = context.getOverviewTrends(rows);
  for (const data of [trends.trend, trends.cashTrend, trends.assetTrend]) {
    const plot = context.monthlyPlotRows(data);
    assert.deepEqual(Array.from(plot, point => point.month), ['25-12', '26-01', '…', '26-03', '…', '26-06']);
    assert.deepEqual(Array.from(plot.filter(point => !point.gap)), Array.from(data), '跨年连续，断点两侧的真实记录均保留');
    for (const point of plot.filter(point => point.gap)) {
      assert.deepEqual(Object.keys(point), ['month', 'gap'], '断点不生成金额、比例或月份实录');
    }
  }
  assert.equal(trends.cashMonthCount, 4);
  assert.equal(trends.cashTotals.saved, 40);
  assert.equal(trends.growthTrend.length, 3);
  assert.deepEqual(Array.from(trends.growthTrend, row => row.gapStart), [null, '2026-01', '2026-03'], '跨年连续正常拆解，中断后按实际基线标记');
  assert.deepEqual(Array.from(trends.missingChartMonths), ['2026-02', '2026-04', '2026-05']);
  const sparse = context.getOverviewTrends([{ ...rows[0], month: '0001-12' }, { ...rows[1], month: '9999-12' }]);
  assert.deepEqual(Array.from(sparse.missingChartMonths), ['0002-01 至 9999-11']);
  assert.equal(context.monthlyPlotRows(sparse.trend).length, 3, '相距多年仍只占用一个断点');
  assert.equal(context.monthlyPlotRows([]).length, 0);
  assert.equal(context.monthlyPlotRows(trends.cashTrend.slice(-1)).length, 1);
}
{
  const accounts = [
    { id: 'cash', type: 'asset', category: 'cash', name: '现金', member: '共同' },
    { id: 'income', type: 'income', name: '收入', member: '共同' },
  ];
  const records = {
    '2026-01': { cash: 100000, income: 10000 }, '2026-02': { cash: 110000, income: 10000 },
    '2026-03': { cash: 120000, income: 10000 }, '2026-04': { cash: 128000, income: 10000 },
  };
  const statuses = Object.fromEntries(Object.keys(records).map(month => [month, 'closed']));
  const unverified = context.buildOfficialSeries(accounts, records, statuses, { '2026-02': { reviewRequired: true } });
  const trends = context.getOverviewTrends(unverified.slice(1));
  assert.equal(trends.trend[0].比较口径, '较上次记录', '显示区间第一条不能丢失此前实际比较月份');
  assert.deepEqual(Array.from(trends.growthTrend, row => [row.fullMonth, row.gapStart, row.结余金额, row.非收支变化金额]),
    [['2026-03', '2026-01', 10000, 10000], ['2026-04', null, 10000, -2000]], '断月差额单独标注，连续记录恢复正常归因');
  const annual = context.buildAnnualSummary(unverified)[0];
  assert.deepEqual([annual.gapChange, annual.nonCashChange, annual.growthSaved, annual.growth], [10000, 8000, 20000, 28000],
    '年度仅标记未拆分部分，净资产变化与原收支汇总保持一致');
  const verified = context.buildOfficialSeries(accounts, records, statuses, {});
  assert.equal(context.buildAnnualSummary(verified)[0].gapChange, null, '完成复核后清除跨期标记');
  assert.equal(context.buildAnnualSummary(verified)[0].growth, 28000);
}
for (const count of [1, 3, 12, 15]) {
  const data = Array.from({ length: count }, () => monthly[1]);
  assert.equal(context.getOverviewTrends(data).monthlyChartMinWidth, count * 64, '少量记录不再强制占用640px');
}

context.series = [];
assert.equal(context.buildAnnualSummary(context.series).length, 0);
context.series = [
  { month: '2026-01', nw: 100, saved: 10, inc: 10, exp: 0, nonCashChange: 0, netChange: null, liab: 0 },
  { month: '2026-03', nw: 110, saved: 15, inc: 15, exp: 0, nonCashChange: -5, netChange: 10, liab: 0 },
];
const annual = context.buildAnnualSummary(context.series)[0];
assert.equal(annual.saved, 25);
assert.equal(annual.growth, 10);
assert.equal(annual.growthSaved, 15);
assert.equal(annual.gapChange, -5);
assert.equal(annual.missingMonths[0], '2026-02');
assert.equal(annual.savingsRate, 1);
context.series = [{ month: '2026-01', nw: 0, saved: -10, inc: 0, exp: 10, nonCashChange: 0, netChange: null, liab: 0 }];
const first = context.buildAnnualSummary(context.series)[0];
assert.equal(first.growth, 0);
assert.equal(first.saved, -10);
assert.equal(first.savingsRate, null);
context.series.push({ month: '2027-01', nw: -20, saved: -10, inc: 0, exp: 10, nonCashChange: -10, netChange: -20, liab: 20 });
const secondYear = context.buildAnnualSummary(context.series)[1];
assert.equal(secondYear.growth, -20);
assert.equal(secondYear.yoyAbs, -20);
assert.equal(secondYear.yoyPct, null);
assert.equal(secondYear.comparisonYear, '2026');
assert.equal(secondYear.comparisonMonth, '2026-01', '年度比较标注此前实际记录月份');
assert.equal(secondYear.gapChange, -10, '即便当年首末月份间无缺月，也须核对上一统计期末到年初是否连续');
assert.equal(secondYear.savingsRate, null);
for (const start of [-100000, 0, 100000]) {
  context.series = [
    { month: '2025-12', nw: start, saved: 12000, inc: 20000, exp: 8000, nonCashChange: 0, netChange: null, liab: 0 },
    { month: '2026-01', nw: start + 50000, saved: 10000, inc: 20000, exp: 10000, nonCashChange: 40000, netChange: 50000, liab: 0 },
  ];
  const annualChange = context.buildAnnualSummary(context.series)[1];
  assert.equal(annualChange.gapChange, null, '12 月至下年 1 月为连续记录');
  const expectedRate = start > 0 ? 0.5 : null;
  assert.equal(annualChange.yoyPct, expectedRate);
  assert.equal(annualChange.yoyAbs, 50000);
  const monthlyChange = context.getOverviewTrends(context.series).trend[1];
  assert.equal(monthlyChange.环比比例, expectedRate);
  assert.equal(monthlyChange.环比金额, 5);
  for (const records of [context.series, context.series.slice(1)]) {
    const trend = context.getOverviewTrends(records).growthTrend;
    assert.deepEqual(Array.from(trend, r => r.fullMonth), ['2026-01'], '不画整本首月，保留显示区间第一条有基线的记录');
    assert.equal(trend[0].结余金额 + trend[0].非收支变化金额, annualChange.growth);
  }
}

{
  const empty = context.createLedger({ accounts: base.accounts, extension: { keep: true } });
  const op = context.applyLedgerChange;
  const month = '2026-01';
  for (const value of ['', '2026-00', '2026-13', '10000-01']) {
    assert.equal(context.monthCreation(empty.records, empty.monthStatus, value).valid, false);
    assert.equal(op(empty, context.createMonth, value), empty, '非法月份不写入任何字段');
  }
  const draft = op(empty, context.createMonth, month);
  assert.deepEqual(Object.keys(empty.records), []);
  assert.equal(draft.monthMeta[month].inheritedBalanceIds[0], 'cash');
  assert.equal(draft.records[month].cash, 0);
  assert.equal(op(draft, context.createMonth, month), draft, '不能重复建月');
  assert.equal(op(draft, context.createMonth, '2026-02'), draft, '前一月未结账时不新增');
  const invalid = { ...draft, monthMeta: { [month]: { pendingAmountDrafts: { cash: '-' } } } };
  assert.equal(op(invalid, context.closeLedgerMonth, month), invalid, '提交时重新校验最新草稿');
  const closed = op(draft, context.closeLedgerMonth, month);
  assert.equal(closed.monthStatus[month], 'closed');
  assert.equal(closed.monthMeta[month].reviewedBalanceIds[0], 'cash');
  assert.deepEqual(Object.keys(closed.goalHistory[month]), []);
  const later = op(op(closed, context.createMonth, '2026-02'), context.closeLedgerMonth, '2026-02');
  const reopened = op(later, context.reopenLedgerMonth, month, '2026-03-01');
  assert.equal(reopened.monthStatus[month], 'draft');
  assert.equal(context.buildOfficialSeries(reopened.accounts, reopened.records, reopened.monthStatus, reopened.monthMeta).length, 1);
  const removed = op(reopened, context.removeMonth, month);
  for (const key of ['records', 'monthStatus', 'monthMeta', 'goalHistory']) assert.equal(Object.hasOwn(removed[key], month), false);
  assert.equal(removed.monthMeta['2026-02'].reviewRequired, true);
  for (const stage of [draft, closed, later, reopened, removed]) {
    const copy = context.normalizeImportedData(JSON.parse(JSON.stringify(stage)));
    assert.equal(copy.extension.keep, true, '每个操作结果可直接重读，未知顶层字段保留');
  }
}

let accountContext = context.createLedger({
  accounts: [{ id: 'oldFixed', name: '房租', member: '共同', type: 'expense', isFixed: true, fixedAmount: '1500.00' }],
  records: { '2026-08': { oldFixed: 900 }, '2026-09': { oldFixed: 1000 } },
  monthStatus: { '2026-08': 'closed', '2026-09': 'draft' }, monthMeta: { '2026-09': { reopenedAt: '2026-10-04', pendingAmountDrafts: { oldFixed: '-' }, pendingAmountOriginals: { oldFixed: 1000 } } },
});
let fixedPrompt, fixedError, confirmFixed = false;
const applyFixed = account => {
  const preview = context.previewAccountChange(accountContext, account);
  if (preview?.prompt) fixedPrompt = preview.prompt;
  accountContext = context.applyLedgerChange(accountContext, context.saveAccount, account, confirmFixed ? preview?.prompt : undefined);
};
for (const change of [{ name: '租金', fixedAmount: 1500 }, { member: '老婆' }]) {
  applyFixed({ ...accountContext.accounts[0], ...change });
  assert.equal(accountContext.records['2026-09'].oldFixed, 1000, '只改名称或成员、默认额数值未变时，保留重开月份的金额');
  assert.equal(accountContext.monthMeta['2026-09'].pendingAmountDrafts?.oldFixed, '-', '账户资料变更不能清除金额草稿');
  assert.equal(accountContext.monthMeta['2026-09'].pendingAmountOriginals?.oldFixed, 1000, '保留草稿编辑前原值');
}
assert.equal(accountContext.accounts[0].name, '租金');
assert.equal(accountContext.accounts[0].member, '老婆');
applyFixed({ id: 'newFixed', type: 'expense', name: '水电', member: '共同', isFixed: true, fixedAmount: 999 });
assert.equal(Object.hasOwn(accountContext.records['2026-09'], 'newFixed'), false, '后来新增的固定支出不能写回已结账后重开的月份');
const fixedBefore = () => JSON.stringify([accountContext.accounts, accountContext.records, accountContext.monthMeta]);
const beforeChange = fixedBefore();
const submitFixed = fixedAmount => vm.runInNewContext(appDeclarations('AccountModal', 'submit') + 'submit()', {
  fixedExpenseAmount: context.fixedExpenseAmount,
  isInvestment: run('isInvestment'),
  account: accountContext.accounts[0], form: { ...accountContext.accounts[0], fixedAmount }, historyMonthCount: 2,
  setFixedAmountError: message => { fixedError = message; }, document: { getElementById: () => null }, onSave: applyFixed,
});
for (const value of ['', ' ', null, 'abc', '1e999', '-5.25', '0.001', '1000000000000000']) {
  fixedError = '';
  submitFixed(value);
  assert.match(fixedError, /默认金额/);
  assert.equal(fixedPrompt, undefined);
  assert.equal(fixedBefore(), beforeChange, '空白或非法默认值不会清零实录或清除草稿');
  applyFixed({ ...accountContext.accounts[0], fixedAmount: value });
  assert.equal(fixedPrompt, undefined, '无效默认金额不可进入覆盖确认');
  assert.equal(fixedBefore(), beforeChange);
}
submitFixed('0');
assert.match(fixedPrompt, /0 元[\s\S]*2026-09[\s\S]*1000 元[\s\S]*草稿「-」/);
assert.equal(fixedBefore(), beforeChange, '取消覆盖保留默认值、实录、草稿与原值');
const laterRecord = { ...accountContext, records: { ...accountContext.records, '2026-09': { oldFixed: 1001 } },
  monthMeta: { '2026-09': { reopenedAt: '2026-10-04' } } };
assert.equal(context.saveAccount(laterRecord, { ...laterRecord.accounts[0], fixedAmount: 0 }, fixedPrompt), null,
  '确认后原实录或草稿变化时不能按旧提示覆盖');
confirmFixed = true;
submitFixed('0');
assert.equal(accountContext.records['2026-09'].oldFixed, 0, '重开月份原有固定支出仍同步最新默认值，支持零值');
assert.equal(accountContext.monthMeta['2026-09'].pendingAmountDrafts?.oldFixed, undefined, '原有账户同步时清除旧草稿');
assert.equal(accountContext.monthMeta['2026-09'].pendingAmountOriginals?.oldFixed, undefined);
assert.equal(accountContext.records['2026-08'].oldFixed, 900, '修改默认金额不会改动更早月份');
accountContext.monthMeta = {};
applyFixed({ id: 'draftFixed', name: '物业', member: '共同', type: 'expense', isFixed: true, fixedAmount: 999 });
assert.equal(accountContext.records['2026-09'].draftFixed, 999, '从未结账的最新草稿仍接纳新固定支出');
accountContext.accounts.push({ id: 'wasVariable', type: 'expense', isFixed: false, fixedAmount: 90 });
accountContext.records['2026-09'].wasVariable = 47;
confirmFixed = false;
applyFixed({ ...accountContext.accounts.at(-1), isFixed: true });
assert.match(fixedPrompt, /47 元/);
assert.equal(accountContext.records['2026-09'].wasVariable, 47, '转为固定支出时也要确认覆盖已有实录');
assert.equal(accountContext.accounts.at(-1).isFixed, false);
confirmFixed = true;
applyFixed({ ...accountContext.accounts.at(-1), isFixed: true, fixedAmount: 90 });
assert.equal(accountContext.records['2026-09'].wasVariable, 90, '从浮动转为固定时，即使默认数值相同也要同步');
accountContext.monthStatus['2026-09'] = 'closed';
applyFixed({ ...accountContext.accounts[0], isFixed: true, fixedAmount: 300 });
assert.equal(accountContext.records['2026-09'].oldFixed, 0, '已结账锁定月份不被固定默认值更新');

// 联动只提交一份新账本。账户、计划和校准变更走页面使用的同一入口，再经备份校验。
{
  const loan = { id: 'loan', type: 'liability', name: '贷款', member: '共同' };
  const rent = { id: 'rent', type: 'expense', name: '房租', member: '共同', isFixed: true, fixedAmount: 800 };
  const pay = { id: 'pay', type: 'income', name: '工资', member: '共同', plan: makePlan('2027-01-15', 40000, 1) };
  const records = { '2026-11': { rent: 800 }, '2026-12': { rent: 800, loan: 30000 },
    '2027-01': { rent: 800, loan: 29000 }, '2027-02': { rent: 800 } };
  const book = context.createLedger({
    accounts: [loan, rent, pay], records,
    monthStatus: { '2026-11': 'closed', '2026-12': 'closed', '2027-01': 'closed', '2027-02': 'draft' },
    monthMeta: { '2026-12': { changeReasons: { loan: '偿还' } }, '2027-01': { inheritedBalanceIds: ['loan'], reviewedBalanceIds: ['loan'] } },
    fundingReview: { month: '2027-01', states: {}, balance: { date: '2027-01-18', amount: 50000, states: {} } },
    extension: { keep: true },
  });
  const before = JSON.stringify(book);
  const change = (ledger, operation, ...args) => {
    const next = context.applyLedgerChange(ledger, operation, ...args);
    context.normalizeImportedData(JSON.parse(JSON.stringify(next)));
    assert.equal(next.extension.keep, true);
    return next;
  };
  const update = (ledger, accountId, plan, index) => change(ledger, context.changePaymentPlan, { accountId, plan, index });
  const repayment = makePlan('2027-02-04', 600, 1, { debtId: 'loan' });
  const linked = update(book, 'rent', repayment, 0);
  assert.equal(linked.accounts[1].isFixed, false);
  assert.equal(linked.records['2027-02'].rent, 800, '固定支出转计划只提示核对，不覆盖已预填的实录');
  assert.ok(linked.monthMeta['2027-02'].initialFlowIds.includes('rent'));
  assert.ok(!linked.fundingReview.needsReview, '校准后新增未来计划不影响旧现金');
  const added = update(linked, 'rent', makePlan('2027-02-08', 100, 1));
  assert.equal(added.accounts[1].additionalPlans[0].amount, 100);
  const edited = update(added, 'rent', makePlan('2027-02-09', 150, 1), 1);
  assert.equal(edited.accounts[1].additionalPlans[0].amount, 150);
  const removed = update(edited, 'rent', null, 0);
  assert.equal(removed.accounts[1].plan.amount, 150, '删除首份计划后其余计划前移');
  assert.equal(removed.accounts[1].additionalPlans, undefined);
  assert.equal(update(removed, 'rent', null, 0).accounts[1].plan, undefined);
  assert.equal(update(removed, 'rent', null, 1), removed, '越界删除不改账本');
  assert.equal(update(removed, 'rent', { ...repayment, amount: 0 }, 0), removed, '无效计划不覆盖原排期');
  const created = change(book, context.changePaymentPlan, { newId: 'payment', name: '月供', debtId: 'loan', plan: repayment });
  assert.equal(created.accounts.at(-1).member, loan.member);
  assert.equal(created.accounts.at(-1).plan.debtId, loan.id);
  const revised = { ...repayment, amount: 650 };
  assert.equal(update(created, 'rent', revised, 0), created, '已有支出不能重复关联其他支出已绑定的负债');
  assert.equal(update(linked, 'rent', revised), linked, '同一支出追加计划不能重复关联负债');
  assert.equal(update(added, 'rent', revised, 1), added, '编辑另一份计划不能占用首份计划的负债');
  assert.equal(change(linked, context.changePaymentPlan, { newId: 'payment', name: '月供', debtId: 'loan', plan: revised }),
    linked, '新建支出不能重复关联负债');
  assert.equal(update(added, 'rent', revised, 0).accounts[1].plan.amount, 650, '原还款计划可保留负债关联并调整金额');
  const withoutDebt = change(edited, context.removeAccount, 'loan');
  assert.equal(withoutDebt.accounts[0].plan.debtId, '', '删负债只解除绑定，保留支出计划');
  assert.equal(withoutDebt.accounts[0].additionalPlans[0].amount, 150);
  assert.ok(Object.values(withoutDebt.records).every(record => !Object.hasOwn(record, 'loan')));
  assert.equal(withoutDebt.monthMeta['2026-12'].changeReasons.loan, undefined);
  assert.equal(withoutDebt.monthMeta['2027-01'].inheritedBalanceIds.length, 0);
  assert.deepEqual(Object.keys(withoutDebt.monthMeta).filter(m => withoutDebt.monthMeta[m].reviewRequired).sort(), ['2026-12', '2027-01']);
  assert.equal(change(withoutDebt, context.removeAccount, 'loan'), withoutDebt);
  assert.equal(update(book, 'pay', makePlan('2027-01-19', 40000, 1), 0).fundingReview.needsReview, true);
  const paused = change(book, context.setAccountActive, 'pay', false);
  assert.equal(paused.fundingReview.needsReview, true);
  assert.equal(paused.accounts[2].active, false);
  assert.equal(change(paused, context.setAccountActive, 'pay', true).accounts[2].active, true);
  assert.equal(JSON.stringify(book), before, '账户与计划操作不改写旧账本');
}

// 计划核对先看手动核对项和已知差异。未确认金额不参与比较，已确认的零值参与比较。
const planChecks = [
  { id: 'same', amount: 0.3, actual: 0.1 + 0.2 },
  { id: 'unconfirmed', amount: 200, actual: 0, pending: true, canUse: true },
  { id: 'extra', amount: 20, actual: 30.15 },
  { id: 'draft', amount: 300, actual: 12, pending: true, canUse: false },
  { id: 'deferred', amount: 90, actual: 0 },
  { id: 'refund', amount: 10, actual: -3.2 },
];
const checksByDifference = context.orderPlanChecks(planChecks);
assert.deepEqual(Array.from(checksByDifference, row => [row.id, row.difference]), [
  ['draft', null], ['deferred', -90], ['refund', -13.2], ['extra', 10.15], ['unconfirmed', null], ['same', 0],
]);
assert.equal(planChecks[0].id, 'same', '展示顺序不能改变原始核对顺序');
assert.equal(Object.hasOwn(planChecks[0], 'difference'), false);

// 重开月份的原实录与当前默认额可以不同，编辑中途不应把草稿带入未来月份。
const editMonth = '2026-09';
const draftContext = vm.createContext({
  snapshotInvestmentClasses: context.snapshotInvestmentClasses, trialCents: context.trialCents, useRef: current => ({ current }),
  fixedExpenseAmount: context.fixedExpenseAmount,
  sel: editMonth, months: [editMonth], monthStatus: { [editMonth]: 'draft' }, monthMeta: { [editMonth]: { reopenedAt: '2026-10-04' } },
  records: { [editMonth]: { rent: 10500 } }, accounts: [{ id: 'rent', type: 'expense', isFixed: true, fixedAmount: 12000, member: '共同', name: '租金' }],
  amountErrors: {}, goals: [], goalHistory: {},
  preserveMonthAccounts: true, closingMembers: ['共同'], previousRec: {}, previousMonth: null, setCloseCheckOpen: () => {},
  getClosingReview: context.getClosingReview, getInitialFlowIds: context.getInitialFlowIds, draftMessage: run('draftMessage'),
  isTrackedFlowAccount: run('isTrackedFlowAccount'), isValidAmountText: run('isValidAmountText'),
  markLaterMonthsForReview: context.markLaterMonthsForReview, closingSnapshots: context.closingSnapshots,
  getClosingPlanRows: context.getClosingPlanRows, finalizeMonthMeta: context.finalizeMonthMeta,
  useState: () => [draftContext.amountErrors, draftContext.setAmountErrors], useEffect: () => {},
});
for (const key of ['records', 'accounts', 'monthMeta', 'monthStatus', 'amountErrors', 'goalHistory']) {
  draftContext['set' + key[0].toUpperCase() + key.slice(1)] = update => {
    draftContext[key] = typeof update === 'function' ? update(draftContext[key]) : update;
  };
}
vm.runInContext(appDeclarations('', 'useClosingAmounts'), draftContext);
draftContext.closeLedgerMonth = context.closeLedgerMonth;
draftContext.transact = (operation, ...args) => {
  const b = context.applyLedgerChange(draftContext, operation, ...args);
  for (const key of ['monthMeta', 'monthStatus', 'goalHistory']) draftContext[key] = b[key];
};
const editFixed = action => vm.runInContext(`(() => {
  const rec = records[sel], closingAccounts = accounts, isClosed = monthStatus[sel] === 'closed';
  const latestMonth = months[months.length - 1];
  const { amountDrafts, amountOriginals, setAmountValue, finishAmountEdit, restoreAmountValue } = useClosingAmounts({
    sel, latestMonth, rec, records, isClosed, closingAccounts, monthMeta, monthStatus, setAccounts, setMonthMeta, setRecords,
  });
  const review = getClosingReview(accounts, rec, monthMeta[sel], isClosed, amountErrors);
  const closeBlockers = review.closeBlockers;
  const planRows = getClosingPlanRows(accounts, rec, sel, monthMeta[sel], preserveMonthAccounts, isClosed, review);
  ${appDeclarations('Closing', 'closeMonth')}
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
for (const [value, expectedDefault] of [['0', 0], ['850.25', 850.25], ['-5.25', 850.25], ['0.001', 850.25], ['1000000000000000', 850.25], ['1450', 1450]]) {
  editFixed(`setAmountValue(accounts[0], "${value}")`);
  editFixed(`finishAmountEdit(accounts[0], "${value}")`);
  assert.equal(draftContext.records[editMonth].rent, Number(value), '实录保留实际确认的金额，包括负值');
  assert.equal(draftContext.accounts[0].fixedAmount, expectedDefault, '只有满足固定支出条件的实录才更新默认金额');
  assert.equal(draftContext.monthMeta[editMonth].pendingAmountDrafts, undefined);
  assert.equal(draftContext.monthMeta[editMonth].pendingAmountOriginals, undefined);
}
editFixed('closeMonth()');
assert.equal(draftContext.monthStatus[editMonth], 'closed');
assert.equal(editFixed('return Object.keys(amountDrafts).length + Object.keys(amountOriginals).length'), 0);
assert.equal(draftContext.monthMeta[editMonth].pendingAmountOriginals, undefined);
assert.equal(draftContext.monthMeta[editMonth].pendingAmountDrafts, undefined);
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
  Object.assign(draftContext, restored, { amountErrors: {} });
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

// 用完整启动脚本检验预载、依赖顺序、镜像回退和超时，不发出真实网络请求。
const loaderSource = inlineScript('appLoader');
// 页面锁读失败不等于第一次使用。仅在合成上下文测试读取分支。
{
  const gate = { PASSWORD_KEY: 'test-lock', DEFAULT_PASSWORD: 'first-use', localStorage: {}, password: '', passwordInputRef: { current: null } };
  gate.setError = value => { gate.error = value; };
  gate.setUnlocked = value => { gate.open = value; };
  vm.runInNewContext(appDeclarations('PasswordGate', 'getPassword', 'unlock') + 'Object.assign(this, { getPassword, unlock })', gate);
  gate.localStorage.getItem = () => { throw new Error('暂时不可用'); };
  gate.unlock();
  assert.match(gate.error, /无法读取本机页面锁/);
  assert.equal(gate.getPassword(), null);
  assert.ok(!gate.open);
  gate.localStorage.getItem = () => null;
  assert.equal(gate.getPassword(), gate.DEFAULT_PASSWORD);
  gate.localStorage.getItem = () => 'existing-lock';
  assert.equal(gate.getPassword(), 'existing-lock');
}
function startLoader(initial = {}, embedded = null) {
  const links = [], scripts = [], mutations = [], timers = new Map();
  const elements = {
    root: {}, loadmsg: {},
    styleprobe: { classList: { add: name => mutations.push(name) }, remove() {} },
  };
  const page = { links, scripts, mutations, timers, root: elements.root, compiled: 0, styled: false };
  const window = { ...initial, getComputedStyle: () => ({ display: page.styled ? 'none' : 'inline' }) };
  if (embedded) {
    Object.assign(window, { Blob, DecompressionStream });
    elements.appVendors = { textContent: JSON.stringify(embedded) };
  }
  const document = {
    getElementById: id => elements[id],
    createElement: tag => ({ tag, remove() {} }),
    head: { appendChild(node) {
      (node.tag === 'link' ? links : scripts).push(node);
      // DOM 替身不执行脚本文本。模拟已通过完整性校验的内嵌编译器注册。
      if (node.text && createHash('sha256').update(node.text).digest('hex') === vendorNotices.Babel.sha256) {
        window.Babel = { transformScriptTags() { page.compiled++; } };
      }
    } },
    addEventListener(event, callback) {
      assert.equal(event, 'DOMContentLoaded');
      page.ready = callback;
    },
  };
  let timerId = 0;
  vm.runInNewContext(loaderSource, {
    window, document, Blob, DecompressionStream, Response, atob,
    setTimeout(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  });
  page.tick = delay => [...timers.values()].find(timer => timer.delay === delay).fn();
  page.load = name => {
    window[name] = name === 'Babel' ? { transformScriptTags() { page.compiled++; } } : {};
    scripts.at(-1).onload();
  };
  return page;
}

const cold = startLoader();
libraries.forEach((name, i) => assert.equal(vendorNotices[name].url, cold.links[i].href));
assert.match(vendorNotices.Recharts.additionalNotice, /react-is/);
assert.equal(cold.scripts.length, 0, '解析完应用代码前仅预载，不执行依赖');
assert.equal(cold.links.length, libraries.length);
assert.equal(new Set(cold.links.map(link => link.href)).size, libraries.length);
cold.ready();
for (const [i, name] of libraries.entries()) {
  assert.equal(cold.scripts.length, i + 1, '上一个依赖就绪后才执行下一个');
  const link = cold.links[i];
  assert.equal(link.rel, 'preload');
  assert.equal(link.as, 'script');
  assert.equal(link.href, cold.scripts[i].src, '预载地址须与首选脚本一致');
  assert.equal(link.crossOrigin, cold.scripts[i].crossOrigin);
  assert.equal(cold.compiled, 0);
  cold.load(name);
  if (name === 'tailwind') {
    assert.deepEqual(cold.mutations, ['opacity-0'], '样式加载后只触发一次 DOM 变化');
    assert.equal(cold.scripts.length, 1, 'CSS 尚未生成时不能继续');
    cold.styled = true;
    cold.tick(50);
    assert.deepEqual(cold.mutations, ['opacity-0']);
  }
}
assert.equal(cold.compiled, 1);
assert.equal(cold.timers.size, 0);

// 所有回退地址和内嵌依赖必须保持同版。依次模拟各镜像失败，不实际联网。
for (const [i, name] of libraries.entries()) {
  const failed = startLoader();
  failed.styled = true;
  failed.ready();
  libraries.slice(0, i).forEach(failed.load);
  const seen = new Set();
  while (!failed.root.innerHTML) {
    const script = failed.scripts.at(-1);
    assert.ok(!seen.has(script.src), name + ' 回退地址重复');
    seen.add(script.src);
    const versions = script.src.match(/\d+\.\d+\.\d+/g);
    assert.deepEqual(versions, [vendorNotices[name].version], name + ' 回退镜像不应更换版本');
    script.onerror();
  }
  assert.ok(seen.size >= (name === 'tailwind' ? 1 : 2));
  assert.equal(failed.compiled, 0);
  assert.equal(failed.timers.size, 0);
}

// 模拟只有图表压缩块损坏，前置库已就绪。只允许该库回退，随后继续使用内嵌内容。
{
  const prior = { tailwind: {}, React: {}, ReactDOM: {}, PropTypes: {} };
  const damaged = startLoader(prior, { ...vendors, Recharts: 'invalid!' });
  damaged.styled = true;
  damaged.ready();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(damaged.links.length, 0);
  assert.deepEqual(damaged.scripts.map(s => s.src), [vendorNotices.Recharts.url]);
  damaged.load('Recharts');
  const deadline = Date.now() + 5000;
  while (damaged.scripts.length === 1 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(damaged.scripts.length, 2);
  assert.equal(damaged.scripts[1].src, undefined);
  assert.equal(damaged.compiled, 1);
  assert.equal(damaged.timers.size, 0);
}

const warm = startLoader({ React: {} });
warm.styled = true;
warm.ready();
warm.load('tailwind');
assert.equal(warm.links.length, libraries.length - 1);
assert.equal(warm.scripts[1].src, cold.scripts[2].src, '已就绪的 React 不重复预载或执行');
assert.ok(!warm.links.some(link => link.href === cold.links[1].href));

const fallback = startLoader();
fallback.ready();
fallback.styled = true;
fallback.load('tailwind');
const lateOnload = fallback.scripts.at(-1).onload;
fallback.tick(12000);
assert.equal(fallback.scripts.length, 3);
assert.ok(!fallback.links.some(link => link.href === fallback.scripts.at(-1).src), '备用镜像仅在失败后请求');
fallback.load('React');
lateOnload();
assert.equal(fallback.scripts.length, 4, '超时后迟到的响应不能重复推进依赖');
assert.equal(fallback.scripts.at(-1).src, cold.scripts[2].src);
fallback.scripts.at(-1).onerror();
fallback.scripts.at(-1).onload(); // 脚本已下载但未注册 ReactDOM，继续回退
fallback.scripts.at(-1).onerror();
assert.match(fallback.root.innerHTML, /无法加载「ReactDOM」/);
assert.equal(fallback.compiled, 0);
assert.equal(fallback.timers.size, 0);

for (const loaded of [true, false]) {
  const stalled = startLoader();
  stalled.ready();
  const lateStyle = stalled.scripts[0].onload;
  if (loaded) stalled.load('tailwind');
  stalled.tick(12000);
  lateStyle();
  assert.equal(stalled.mutations.length, loaded ? 1 : 0, '超时后的迟到响应不能重新触发样式编译');
  assert.match(stalled.root.innerHTML, /无法加载「页面样式」/);
  assert.equal(stalled.scripts.length, 1);
  assert.equal(stalled.compiled, 0);
  assert.equal(stalled.timers.size, 0);
}
assert.doesNotMatch(source, /<script src="https:\/\/cdn\.tailwindcss\.com(?:\/[^"]*)?"><\/script>/);
assert.match(source, /if \(loadError\) return;/);
assert.match(source, /const inheritedBalanceIds = activeAccounts\.filter/);
const backfillContext = vm.createContext({
  sel: '2026-01', isClosed: false, preserveMonthAccounts: true, backfillAccountId: 'oldInactive',
  accounts: [{ id: 'cash', name: '现金', type: 'asset', member: '共同', active: true }, { id: 'oldInactive', name: '停用账户', type: 'asset', member: '老婆', active: false }, { id: 'lateFlow', name: '旧收入', type: 'income', member: '老公', active: true }],
  records: { '2026-01': { cash: 10 }, '2026-02': { cash: 20 }, '2026-03': { cash: 30 } },
  monthStatus: { '2026-01': 'draft', '2026-02': 'closed', '2026-03': 'draft' },
  meta: { '2026-01': { actions: [{ id: 'action', text: '保留行动', done: false }] } },
  markLaterMonthsForReview: run('markLaterMonthsForReview'), getClosingAccounts: run('getClosingAccounts'),
  cancelBackfill: () => {}, isValidAmountText: run('isValidAmountText'),
});
backfillContext.rec = backfillContext.records['2026-01'];
backfillContext.backfillMonth = context.backfillMonth;
backfillContext.transact = (operation, ...args) => {
  const b = context.applyLedgerChange({ ...backfillContext, monthMeta: backfillContext.meta }, operation, ...args);
  backfillContext.records = b.records;
  backfillContext.rec = b.records[backfillContext.sel];
  backfillContext.meta = b.monthMeta;
};
backfillContext.locateClosingAccount = (id) => { backfillContext.located = id; };
vm.runInContext(appDeclarations('Closing', 'addHistoricalAccount') + 'this.addHistoricalAccount = addHistoricalAccount;', backfillContext);
const beforeAmount = JSON.stringify({ records: backfillContext.records, meta: backfillContext.meta });
for (const raw of ['', '-', '1e5', '4,000', 'abc']) {
  backfillContext.backfillAmount = raw;
  vm.runInContext('addHistoricalAccount()', backfillContext);
  assert.equal(JSON.stringify({ records: backfillContext.records, meta: backfillContext.meta }), beforeAmount, '空值或无效金额不能创建补录草稿或触发复核');
}
backfillContext.backfillAmount = '-123.45';
vm.runInContext('addHistoricalAccount()', backfillContext);
assert.equal(backfillContext.records['2026-01'].oldInactive, -123.45, '确认后才保存补录实录，负数保留');
assert.equal(backfillContext.meta['2026-01'].pendingAmountDrafts, undefined);
assert.equal(backfillContext.meta['2026-01'].actions[0].text, '保留行动');
assert.equal(backfillContext.meta['2026-02'].reviewRequired, true);
assert.equal(backfillContext.meta['2026-03'], undefined, '后续草稿月份不新增复核状态');
assert.equal(backfillContext.records['2026-02'].cash, 20);
assert.equal(Object.hasOwn(backfillContext.records['2026-02'], 'oldInactive'), false, '补录不写入其他月份');
assert.equal(backfillContext.accounts[1].active, false, '补录不能重新启用停用账户');
assert.equal(backfillContext.located, 'oldInactive');
assert.ok(vm.runInContext('getClosingAccounts(accounts, rec, true).some(account => account.id === "oldInactive")', backfillContext));
let backfillBefore = JSON.stringify({ records: backfillContext.records, meta: backfillContext.meta });
backfillContext.backfillAmount = '0';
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
assert.equal(run('normalizeImportedData(data).records["2026-01"].oldInactive'), -123.45, '确认后补录金额可重新导入');
const oldBackfill = structuredClone(context.data);
oldBackfill.records['2026-01'].oldInactive = '';
oldBackfill.monthMeta['2026-01'].pendingAmountDrafts = { oldInactive: '' };
oldBackfill.monthMeta['2026-01'].pendingAmountOriginals = { oldInactive: '' };
assert.equal(context.normalizeImportedData(oldBackfill).records['2026-01'].oldInactive, '', '旧版空值与待填草稿仍可导入');

const storagePage = (raw) => {
  const page = vm.createContext({
    savedRawRef: { current: raw }, writeBlockedRef: { current: false }, pendingWriteRef: { current: null },
    importBusyRef: { current: false }, skipUnloadWarningRef: { current: false }, currentPayloadRef: { current: raw },
    persistedPayload: raw, payload: raw, loadError: null, storageIssue: null,
    localStorage: context.localStorage, STORAGE_KEY: 'synthetic', navigator: {},
  });
  page.setLedger = ledger => { page.ledger = ledger; };
  page.onImported = () => { page.tab = 'overview'; };
  for (const key of ['PersistedPayload', 'SaveStatus', 'StorageIssue', 'SinglePageOnly', 'LastExportAt',
    'LoadError', 'ImportResult', 'ImportPreview', 'ImportSaving']) {
    page['set' + key] = (value) => { page[key[0].toLowerCase() + key.slice(1)] = value; };
  }
  for (const name of ['verifyFinancialWrite', 'saveFinancialData', 'finishReplacement', 'replaceFinancialData',
    'previousLedgerPreview', 'ledgerPreview', 'createLedger', 'buildDemo']) page[name] = context[name];
  vm.runInContext(appDeclarations('useLedgerStorage', 'cancelImport', 'recordWriteResult', 'persistPayload',
    'handleStorage', 'warnBeforeLeaving', 'preparePrevious', 'confirmImport', 'resetLedger')
    + 'Object.assign(this, { persistPayload, confirmImport, cancelImport, resetLedger, preparePrevious, handleStorage, warnBeforeLeaving });', page);
  page.edit = (value) => {
    page.currentPayloadRef.current = page.payload = value;
    return page.persistPayload(value);
  };
  return page;
};
const versionRaw = version => JSON.stringify({ ...base, version });
Object.assign(stored, { raw: initialRaw, reads: 0, writes: 0, mode: 'write-error' });
const savePage = storagePage(stored.raw);
await savePage.edit(versionRaw('closed-month'));
assert.equal(savePage.persistedPayload, initialRaw, '失败不能提前标记结账结果已持久化');
stored.mode = 'normal';
await savePage.edit(versionRaw('closed-month'));
assert.equal(savePage.persistedPayload, versionRaw('closed-month'));
await savePage.edit(versionRaw('closed-month-with-action'));
assert.equal(savePage.persistedPayload, versionRaw('closed-month-with-action'), '连续保存的短暂saveStatus相同也必须更新持久化快照');
assert.equal(savePage.singlePageOnly, true, '不支持 Web Locks 时保留保存并提示单页编辑');
Object.assign(stored, { reads: 0, writes: 0, mode: 'verify-error' });
await savePage.edit(versionRaw('first'));
assert.equal(savePage.storageIssue.status, 'unverified');
assert.equal((await savePage.edit(versionRaw('second'))).status, 'unverified');
stored.mode = 'normal';
assert.equal((await savePage.edit(versionRaw('second'))).status, 'saved');
assert.equal(stored.raw, versionRaw('second'), '先核对未读回的版本，再写入最新修改');
assert.equal(stored.writes, 2);

Object.assign(stored, { raw: initialRaw, reads: 0, writes: 0, mode: 'verify-error' });
const importPage = storagePage(initialRaw);
importPage.importPreview = { data: JSON.parse(updatedRaw), summary: { accountCount: 1, monthCount: 1 } };
await importPage.confirmImport();
assert.equal(importPage.storageIssue.status, 'unverified');
assert.equal(importPage.persistedPayload, initialRaw);
assert.equal(importPage.ledger, undefined, '核对前不能将原页替换为导入数据');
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
assert.equal(importPage.ledger.records['2026-01'].cash, 200);
assert.equal(JSON.stringify(importPage.ledger), updatedRaw);
assert.equal(importPage.tab, 'overview');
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
  assert.equal(page.ledger, undefined);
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
const staleEdit = queuedA.edit(versionRaw('stale'));
const latestEdit = queuedA.edit(versionRaw('latest'));
const concurrentEdit = queuedB.edit(versionRaw('competing'));
assert.equal(stored.reads, 0, '拿到同名互斥锁后才允许读取与写入');
assert.equal(queuedWrites.length, 3);
queuedWrites.shift()();
assert.equal((await staleEdit).status, 'stale');
queuedWrites.shift()();
assert.equal((await latestEdit).status, 'saved');
queuedWrites.shift()();
assert.equal((await concurrentEdit).status, 'conflict');
assert.equal(stored.raw, versionRaw('latest'));
assert.equal(stored.writes, 1, '同页只保存最后一次修改，其他页面等待后不得覆盖');
const queuedImport = storagePage(stored.raw);
queuedImport.navigator.locks = delayedLocks;
queuedImport.importPreview = { data: JSON.parse(updatedRaw), summary: { accountCount: 1, monthCount: 1 } };
const editBeforeImport = queuedImport.edit(extensionRaw);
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
assert.equal(stored.previous, extensionRaw, '导入保留本页排队中的最新草稿与扩展字段');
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

// 覆盖、重置和恢复共用比较、写恢复点、再次比对主账本、写后核对的流程。
{
  const setup = (mode = 'normal', raw = extensionRaw, previous = updatedRaw) => {
    Object.assign(stored, { raw, previous, guard: null, reads: 0, writes: 0, checkpoints: 0, mode });
    const page = storagePage(raw);
    page.ledger = JSON.parse(raw);
    return page;
  };
  const invalidGuards = ['{', '', 'null', '{}', '{"previous":42}', JSON.stringify({ previous: initialRaw, expected: false }),
    ...['{', '{}', '{"accounts":[],"records":{"2026-01":{"lost":0}}}'].map(previous => JSON.stringify({ previous, expected: extensionRaw }))];
  for (const damaged of invalidGuards) {
    const page = setup();
    stored.guard = damaged;
    assert.equal(context.readRecoveryGuard().damaged, damaged);
    assert.equal((await page.edit(initialRaw)).status, 'saved', '损坏的保护记录不得阻塞主账本正常保存');
    assert.equal(stored.guard, damaged);
    assert.equal(stored.previous, updatedRaw);
    assert.throws(() => context.previousLedgerPreview(), /保护记录异常/);
    await page.resetLedger('clear');
    assert.match(page.importResult.message, /保护记录异常/);
    assert.equal(page.storageIssue, null, '覆盖中止不能误报主账本保存失败');
    assert.equal(stored.raw, initialRaw);
    assert.throws(() => context.releaseDamagedGuard(damaged, extensionRaw), /已变化/);
    assert.throws(() => context.releaseDamagedGuard(damaged + 'x', initialRaw), /已变化/);
    stored.mode = 'guard-remove-silent';
    assert.throws(() => context.releaseDamagedGuard(damaged, initialRaw), /未能确认/);
    assert.equal(stored.guard, damaged);
    stored.mode = 'normal';
    context.releaseDamagedGuard(damaged, initialRaw);
    assert.equal(stored.guard, null);
    assert.equal(stored.raw, initialRaw);
    assert.equal(context.previousLedgerPreview().restoreRaw, updatedRaw);
  }
  setup();
  stored.guard = JSON.stringify({ previous: initialRaw });
  assert.throws(() => context.releaseDamagedGuard(stored.guard, extensionRaw), /已变化/, '有效保护记录不能被当作损坏记录移除');
  setup('normal', updatedRaw, updatedRaw);
  stored.guard = JSON.stringify({ previous: initialRaw });
  assert.equal(context.previousLedgerPreview().restoreRaw, initialRaw, '旧账本无版本标记和月份状态仍可预览恢复');
  assert.equal(stored.previous, updatedRaw, '预览不修改恢复点');
  assert.equal(save(updatedRaw, updatedRaw).status, 'saved');
  assert.equal(stored.previous, initialRaw, '恢复有效旧账本时保留原文，不写入规范化后的默认字段');
  assert.equal(stored.guard, null);
  for (const mode of ['previous-read-error', 'previous-mismatch', 'guard-full', 'guard-silent']) {
    const page = setup(mode);
    page.preparePrevious();
    await page.confirmImport();
    assert.equal(stored.raw, extensionRaw, '恢复点未确认不能写主账本');
    stored.mode = 'normal';
    const reopened = storagePage(stored.raw);
    reopened.preparePrevious();
    assert.equal(reopened.importPreview.restoreRaw, updatedRaw, mode + ' 重新打开后原恢复点必须仍可用');
    await reopened.confirmImport();
    assert.equal(stored.raw, JSON.stringify(context.normalizeImportedData(JSON.parse(updatedRaw))), '重试能恢复上一个版本，旧版缺省字段按导入规则补齐');
    assert.equal(stored.previous, extensionRaw);
    assert.equal(stored.guard, null);
  }
  for (const mode of ['previous-full', 'previous-silent', 'previous-mismatch', 'previous-read-error', 'write-error', 'silent']) {
    const page = setup(mode);
    await page.resetLedger('clear');
    assert.equal(page.importResult.type, 'error');
    assert.ok(page.importPreview, mode + ' 重置失败后预览可重试');
    assert.equal(stored.raw, extensionRaw, mode + ' 原账本应保留');
    assert.equal(JSON.stringify(page.ledger), extensionRaw);
    if (mode.startsWith('previous-')) assert.equal(stored.writes, 0, '上一版本未确认前不能写主账本');
    if (['previous-full', 'previous-silent', 'write-error', 'silent'].includes(mode)) assert.equal(stored.previous, updatedRaw);
  }
  for (const action of ['clear', 'demo']) {
    const page = setup('verify-error');
    await page.resetLedger(action);
    assert.equal(page.storageIssue.status, 'unverified');
    assert.equal(stored.previous, extensionRaw);
    assert.equal(JSON.stringify(page.ledger), extensionRaw, '重置待核对时保留原页');
    page.cancelImport();
    assert.equal(page.importPreview.action, action);
    stored.mode = 'normal';
    await page.confirmImport();
    assert.equal(page.importResult.type, 'success');
    assert.equal(page.ledger.isDemoData, action === 'demo');
    assert.equal(page.ledger.withdrawalRate, action === 'clear' ? extendedBook.withdrawalRate : 4);
    assert.equal(stored.writes, 1);
    assert.equal(stored.checkpoints, 1, '只核对，不重复覆盖恢复点');
    const resetRaw = stored.raw;
    page.preparePrevious();
    assert.equal(page.importPreview.action, 'restore');
    page.cancelImport();
    assert.equal(stored.raw, resetRaw);
    assert.equal(stored.previous, extensionRaw);
    page.preparePrevious();
    await page.confirmImport();
    assert.equal(stored.raw, extensionRaw, '上一版本可恢复账户、记录、设置及扩展字段');
    assert.equal(stored.previous, resetRaw, '恢复后可回到恢复操作之前的版本');
  }
  const invalid = setup('normal', extensionRaw, '{broken-json');
  invalid.preparePrevious();
  assert.equal(invalid.importPreview, null);
  assert.equal(invalid.importResult.type, 'error');
  assert.equal(context.replaceFinancialData('{bad', extensionRaw, extensionRaw).status, 'error');
  assert.equal(stored.raw, extensionRaw);
  assert.equal(stored.previous, '{broken-json');
  const changed = setup();
  changed.preparePrevious();
  stored.previous = initialRaw;
  await changed.confirmImport();
  assert.equal(changed.importResult.type, 'error', '预览后恢复点已变化，不能按过期预览继续');
  assert.equal(stored.raw, extensionRaw);
  assert.equal(stored.previous, initialRaw);
  const conflict = setup('changed-after-previous');
  await conflict.resetLedger('clear');
  assert.equal(conflict.storageIssue.status, 'conflict');
  assert.equal(stored.raw, '另一页的新版本');
  assert.equal(stored.writes, 0);
  const restored = setup('verify-error');
  restored.preparePrevious();
  await restored.confirmImport();
  assert.equal(restored.storageIssue.status, 'unverified');
  assert.equal(restored.importResult.type, 'error');
  stored.mode = 'normal';
  await restored.confirmImport();
  assert.equal(restored.importResult.type, 'success');
  assert.equal(stored.writes, 1);
  assert.equal(stored.checkpoints, 1);
  assert.equal(stored.previous, extensionRaw);
  assert.equal(restored.ledger.records['2026-01'].cash, 200);
  stored.raw = '{bad';
  assert.equal(context.replaceFinancialData(updatedRaw, '{bad', null).status, 'saved');
  assert.equal(stored.previous, extensionRaw, '读入损坏时不让演示占位或损坏内容覆盖有效恢复点');
}
const closedLabel = (persisted, issue) => context.getClosingStatus(true, persisted, issue).closingStatusLabel;
assert.equal(closedLabel(false, null), '已结账 · 保存中');
assert.equal(closedLabel(false, { status: 'error' }), '已结账 · 修改未保存');
assert.equal(closedLabel(false, { status: 'unverified' }), '已结账 · 保存待确认');
assert.equal(closedLabel(true, { status: 'conflict' }), '已结账 · 修改未保存', '旧页历史保存过的内容发生冲突后也不能宣称当前已保存');
assert.equal(closedLabel(true, null), '已结账并保存');

// 旧账本允许跨目标保留同一账户的关联，但不能把一笔钱同时计作两个已完成的目标。
{
  const shared = ['教育', '旅行'].map(id => ({
    id, name: id, targetAmount: 10000, currentAmount: 9000, targetDate: '2026-12', linkedAccountIds: ['cash'],
  }));
  const history = Object.fromEntries(shared.map(goal => [goal.id, { ...goal, currentAmount: 6000 }]));
  const input = {
    ...closedBook, records: { '2026-01': { cash: 10000 } }, goals: shared, goalHistory: { '2026-01': history },
  };
  const before = JSON.stringify(input);
  const book = context.normalizeImportedData(input);
  const rec = book.records['2026-01'];
  Object.assign(overviewContext, { accounts: book.accounts, rec, goals: book.goals });
  assert.equal(overviewGoals().completedGoalCount, 0, '同一万元不能使两个万元目标同时达成');
  assert.deepEqual(Object.keys(context.buildGoalSnapshots(book.goals, rec, book.accounts)), [], '冲突未解决时不生成新快照');
  const reclosed = context.buildGoalSnapshots(book.goals, rec, book.accounts, book.goalHistory['2026-01']);
  assert.deepEqual(JSON.parse(JSON.stringify(reclosed)), history, '旧快照自身存在重复来源时原样保留');
  const normal = { id: 'other', name: '独立目标', targetAmount: 11000, targetDate: '2026-12' };
  overviewContext.goals = [normal, ...book.goals.map(goal => ({ ...goal, targetAmount: 21000 }))];
  assert.equal(overviewGoals().totalMonthlyNeed, 1000, '只汇总可确定的目标，重复来源不抬高月度需求');
  assert.deepEqual(Object.keys(context.buildGoalSnapshots(overviewContext.goals, rec, book.accounts)), ['other']);
  Object.assign(goalDraftContext, {
    accounts: book.accounts, latestRec: rec,
    goals: book.goals, editingId: shared[1].id, draft: { ...shared[1] },
  });
  submittedGoals = undefined;
  vm.runInContext('changeSource("cash", false); saveGoal()', goalDraftContext);
  assert.equal(submittedGoals[1].currentAmount, 0, '最后解除的账户仍被其他目标占用，不能把它复制成手动金额');
  overviewContext.goals = submittedGoals;
  assert.equal(overviewGoals().completedGoalCount, 1, '冲突解决后仅保留关联的目标达成');
  overviewContext.goals = [submittedGoals[0]];
  overviewContext.rec = {};
  assert.equal(overviewGoals().totalMonthlyNeed, 0, '缺少可靠的关联余额时暂不估算目标月度需求');
  overviewContext.rec = { cash: 0 };
  assert.equal(overviewGoals().totalMonthlyNeed, 10000 / 11, '已核对的零元余额正常计算缺口');
  assert.equal(JSON.stringify(input), before, '恢复、结账和解除关联均不原地改写旧账本及历史快照');
}
// 同一账户可以按金额分配。整户、明确分配与缺余额三种情况不能混算。
{
  const rec = { cash: 200000 };
  const shared = ['应急金', '教育'].map((id, i) => ({
    id, name: id, goalType: i ? 'standard' : 'emergency', targetAmount: i ? 50000 : 120000, targetDate: '2027-12',
    linkedAccountIds: ['cash'], allocations: { cash: i ? 50000 : 120000 },
  }));
  const book = { ...closedBook, records: { '2026-01': rec }, goals: shared };
  const input = JSON.stringify(book);
  const loaded = context.normalizeImportedData(book);
  const conflicts = context.goalSourceConflicts(loaded.goals, rec);
  assert.equal(conflicts.size, 0, '不同目标可按明确金额共享同一账户');
  assert.equal(reservationOf(rec, shared), 170000, '两笔预留只占用 17 万元');
  assert.equal(context.goalAllocationState(shared, rec).get('cash').remaining, 30000);
  const snapshots = context.buildGoalSnapshots(shared, rec, [cashAccount]);
  for (const goal of shared) {
    assert.equal(context.resolveGoalCurrentAmount(goal, rec, [cashAccount], conflicts), goal.targetAmount);
    assert.equal(snapshots[goal.id].currentAmount, goal.targetAmount);
    assert.equal(snapshots[goal.id].allocations.cash, goal.targetAmount);
  }
  const reclosed = context.buildGoalSnapshots([], { cash: 300000 }, [cashAccount], snapshots);
  assert.deepEqual(JSON.parse(JSON.stringify(reclosed)), JSON.parse(JSON.stringify(snapshots)), '重结不把原分配重算成整户');
  assert.equal(JSON.stringify(book), input, '分配计算和快照均不回写来源');
  const short = { cash: 169999.99 };
  const over = context.goalSourceConflicts(shared, short);
  assert.equal(over.get('cash').length, 2, '余额少一分时两个目标都需要调整');
  assert.equal(context.resolveGoalCurrentAmount(shared[0], short, [cashAccount], over), null);
  assert.equal(reservationOf(short, shared), null, '超额不生成扣除情景');
  assert.deepEqual(Object.keys(context.buildGoalSnapshots(shared, short, [cashAccount])), []);
  Object.assign(overviewContext, { accounts: [cashAccount], goals: shared, rec: short });
  assert.equal(overviewGoals().completedGoalCount, 0);
  assert.equal(overviewGoals().totalMonthlyNeed, 0);
  assert.equal(context.normalizeImportedData({ ...book, records: { '2026-01': short } }).goals[1].allocations.cash, 50000, '超额的原安排需保留');
  for (const allocations of [[], null, { missing: 1 }, { cash: 0 }, { cash: -1 }, { cash: 1.001 }, { cash: '12' }, { cash: Number.MAX_VALUE }]) {
    const bad = { ...shared[0], allocations };
    assert.throws(() => context.normalizeImportedData({ ...book, goals: [bad] }), /分配/);
    assert.throws(() => context.normalizeImportedData({ ...book, goalHistory: { '2026-01': { saved: bad } } }), /分配/);
  }
  const cents = shared.map((goal, i) => ({ ...goal, allocations: { cash: i ? 0.2 : 0.1 } }));
  assert.equal(reservationOf({ cash: 0.3 }, cents), 0.3, '按分比较不产生浮点误差');
  const mixed = { ...cents[0], linkedAccountIds: ['cash', 'second'] };
  assert.equal(context.resolveGoalCurrentAmount(mixed, { cash: 1, second: 0.7 }), 0.8, '整户余额与分配金额相加不留下小数尾差');
  assert.equal(context.resolveGoalCurrentAmount(mixed, { cash: 1, second: 0.701 }), 0.801);
  const shortByFraction = { cash: 0.299 };
  assert.equal(context.goalSourceConflicts(cents, shortByFraction).size, 1);
  assert.equal(context.goalAllocationState(cents, shortByFraction).get('cash').excess, 0.001);
  assert.equal(context.goalAllocationState(cents, { cash: 0.301 }).get('cash').remaining, 0.001);
  assert.equal(context.resolveGoalCurrentAmount(cents[0], { cash: 0.099 }), null);
  assert.notEqual(context.goalSourceKey(shared[0]), context.goalSourceKey(cents[0]), '分配调整后历史不推断原计划的投入进度');
  assert.equal(context.goalSourceKey(mixed), context.goalSourceKey({ ...mixed, linkedAccountIds: ['second', 'cash'] }));
  assert.equal(reservationOf({}, shared), null);
  const saveDraft = (goals, index, allocations, latestRec = rec) => {
    submittedGoals = undefined;
    Object.assign(goalDraftContext, {
      goals, editingId: goals[index].id, latestRec, draft: { ...goals[index], allocations },
      accounts: [cashAccount],
    });
    vm.runInContext('saveGoal()', goalDraftContext);
    return submittedGoals;
  };
  for (const amount of ['80000.01', '0', '-1', '1.001', '1e3', '', '  ']) {
    assert.equal(saveDraft(shared, 1, { cash: amount }), undefined, '不得保存超额或非法分配：' + amount);
  }
  assert.equal(saveDraft(shared, 1, { cash: '80000' }, {}), undefined, '未结账时不能增加分配');
  assert.equal(saveDraft(shared, 1, { cash: '80000' })[1].allocations.cash, 80000, '恰好用尽余额可保存');
  const legacy = shared.map(({ allocations, ...goal }) => goal);
  const first = saveDraft(legacy, 0, { cash: '120000' });
  assert.equal(first[0].allocations.cash, 120000, '旧整户可分步拆分');
  assert.equal(context.goalSourceConflicts(first, rec).size, 1, '另一目标仍为整户时继续提示');
  assert.equal(saveDraft(first, 0, { cash: '150000' }), undefined, '另一目标仍为整户时，不能额外增加已明确的分配');
  const second = saveDraft(first, 1, { cash: '50000' });
  assert.equal(reservationOf(rec, second), 170000);
  assert.equal(saveDraft(second, 1, {}), undefined, '不能把共享中的部分分配改回整户');
  const restored = saveDraft([shared[0]], 0, {});
  assert.equal(restored[0].allocations, undefined, '取消金额模式后移除旧分配');
  assert.equal(reservationOf(rec, restored), 200000, '独占账户切回整户时跟随余额');
  const detached = context.changeGoalDraftSource(shared[1], 'cash', false, rec, [cashAccount], shared);
  assert.equal(detached.allocations?.cash, undefined);
  assert.equal(detached.currentAmount, '0', '共享账户断开不复制为手动金额');
}
// 分月归类按生效月切换，未建账的旧月份以后补录也沿用原归属。
{
  const asset = { ...cashAccount, member: '老公' };
  const changed = context.changeAccountClassification(asset, { ...asset, member: '老婆', category: 'investment' }, '2026-03');
  const at = (item, month) => context.accountAtMonth(item, month);
  assert.equal(at(changed, '2026-02').member, '老公');
  assert.equal(at(changed, '2026-03').member, '老婆');
  assert.equal(at(changed, '2025-01').category, 'cash');
  assert.equal(at(changed, '2026-04').category, 'investment');
  assert.equal(asset.classificationHistory, undefined, '生成变更预览不写入原账户');
  assert.equal(context.changeAccountClassification(asset, changed, '2026-13'), null);
  const later = context.changeAccountClassification(changed, { ...changed, member: '共同' }, '2026-06');
  const corrected = context.changeAccountClassification(later, { ...later, category: 'fixed' }, null);
  assert.equal(at(corrected, '2026-01').category, 'fixed');
  assert.equal(at(corrected, '2026-01').member, '老公', '纠正分类不能覆盖成员历史');
  assert.equal(at(corrected, '2026-04').member, '老婆');
  assert.equal(at(corrected, '2026-06').member, '共同');
  const earlier = context.changeAccountClassification(later, { ...later, category: 'fixed' }, '2026-02');
  assert.equal(at(earlier, '2026-01').category, 'cash');
  assert.equal(at(earlier, '2026-02').category, 'fixed');
  assert.equal(at(earlier, '2026-04').member, '老婆');
  assert.equal(at(earlier, '2026-06').member, '共同');
  const records = { '2025-12': { cash: 1 }, '2026-01': { cash: 100 }, '2026-03': { cash: 150 } };
  const monthStatus = Object.fromEntries(Object.keys(records).map(month => [month, 'closed']));
  const book = { accounts: [changed], records, monthStatus, otherData: { preserved: true } };
  const copy = context.normalizeImportedData(JSON.parse(JSON.stringify(book)));
  assert.deepEqual(JSON.parse(JSON.stringify(copy.accounts[0].classificationHistory)), JSON.parse(JSON.stringify(changed.classificationHistory)));
  assert.equal(copy.otherData.preserved, true);
  const rows = context.buildMonthlySeries(copy.accounts, records, {});
  assert.equal(rows[1].cash, 100);
  assert.equal(rows[1].invest, 0);
  assert.match(rows[1].drivers[0].name, /^老公/);
  assert.equal(rows[2].invest, 150);
  assert.equal(rows[2].cash, 0);
  assert.match(rows[2].drivers[0].name, /^老婆/);
  assert.equal(context.closedCash(copy.accounts, records, monthStatus, {}, '2026-01').amount, 100);
  assert.equal(context.closedCash(copy.accounts, records, monthStatus, {}, '2026-03').amount, null);
  const emergency = { id: 'goal', name: '应急金', goalType: 'emergency', linkedAccountIds: ['cash'], targetAmount: 100, targetDate: '2027-01' };
  const historical = context.accountsAtMonth(copy.accounts, '2026-01');
  assert.equal(context.reservedCash(historical, [emergency], records['2026-01']), 100);
  assert.equal(context.closingSnapshots([emergency], records['2026-01'], historical, undefined, false).goal.currentAmount, 100);
  const flow = { type: 'income', id: 'salary', member: '老公', name: '工资', plan: makePlan('2026-01-01', 100, 1), additionalPlans: [makePlan('2026-01-15', 5, 1)] };
  const moved = context.changeAccountClassification(flow, { ...flow, member: '老婆' }, '2026-02');
  assert.deepEqual(Array.from(context.planItems(moved, '2026-01'), item => item.member), ['老公', '老公']);
  assert.deepEqual(Array.from(context.planItems(moved, '2026-02'), item => item.member), ['老婆', '老婆']);
  for (const classificationHistory of [null, [], { '2026-13': { member: '共同', category: 'cash' } }, { '2026-02': null },
    { '2026-02': { member: '未知', category: 'cash' } }, { '2026-02': { member: '共同', category: 'unknown' } },
    { '2026-02': { member: '共同', category: ['cash'] } },
    { '2026-02': { member: '共同', category: 'cash', type: 'income' } }]) {
    assert.throws(() => context.normalizeImportedData({ ...book, accounts: [{ ...asset, classificationHistory }] }), /归类/);
  }
  reclassify.accounts = [asset];
  reclassify.monthMeta = { '2026-07': { reopenedAt: '2026-10-04' } };
  changeClassification(changed);
  assert.deepEqual(flaggedMonths(), ['2026-03'], '仅复核生效月起实际改变来源资格且余额非零的原快照');
  changeClassification(context.changeAccountClassification(changed, { ...changed, category: 'fixed' }, null));
  assert.deepEqual(flaggedMonths(), ['2026-01', '2026-02', '2026-03'], '历史纠正按各月原归类逐月比较，保留已有复核');
}
console.log('财务回归检查通过：投资损益与分类、目标权重、专项预留、金额精度与模板、账本到净资产和提取金额、旧月待处理集合、跨日备款与收付核对、校准与失配保护、资金安排区间、临时试算、分次备款与缺口恢复、现金流预测、还款集中月份、收付计划、跨月排期与备款、读取与保存保护、多页冲突、导入校验、历史快照与账户、草稿清理、历史复核、月度提醒节奏、首月核对、年度基线、样式加载、历史账户补录与结账持久化状态、总览应急保障与图表摘要边界。');
