import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export async function runFinanceFlows(browser, { baseUrl, password, width }) {
  const url = new URL(baseUrl);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.protocol === 'http:', '只允许独立本机验收服务');
  assert.ok([390, 1280].includes(width), '验收宽度必须为 390 或 1280');
  const run = `${Date.now()}-${width}`;
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'finance-acceptance-'));
  const tab = await browser.tabs.new();
  const viewport = await browser.capabilities.get('viewport');
  const p = tab.playwright;
  const button = (name) => p.getByRole('button', { name, exact: true });
  let lastSnapshot = '';
  const observe = async () => { lastSnapshot = await p.domSnapshot(); return lastSnapshot; };
  const stored = () => p.evaluate(() => {
    if (document.documentElement.dataset.acceptancePage !== 'synthetic-only') throw new Error('不是合成数据验收页面');
    return document.documentElement.dataset.acceptanceStored;
  });
  const data = async () => JSON.parse(await stored());
  const savedData = async () => {
    await observe();
    await p.locator('.save-label .saved-text').waitFor({ state: 'attached', timeoutMs: 10000 });
    return data();
  };
  const unlock = async () => {
    await stored();
    const deadline = Date.now() + 60000;
    while (!(await tab.ax.get()).includes('6位数字密码')) {
      assert.ok(Date.now() < deadline, '应用未在一分钟内显示解锁界面');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    await observe();
    await p.getByRole('textbox', { name: '6位数字密码', exact: true }).fill(password);
    await button('打开').click();
    await observe();
  };
  const openMenu = async (name) => {
    await button('更多').click(); await observe();
    await p.getByRole('menuitem', { name, exact: true }).click(); await observe();
  };
  const selectMonth = async (month) => { await p.getByLabel('查看已有月份').selectOption(month); await observe(); };
  const editAmount = async (name, value) => {
    const input = p.getByRole('textbox', { name: new RegExp(`^共同 ${name}( 待处理)?$`) });
    await input.fill(''); await observe();
    await input.fill(String(value)); await observe();
    await p.getByRole('textbox', { name: new RegExp(`^共同 ${name}( 待处理)?$`) }).press('Tab'); await observe();
  };
  const closeMonth = async () => {
    await button('完成本月结账').click(); await observe();
    await p.getByRole('button', { name: /^(确认结账|确认以上数值并结账)$/ }).click(); await observe();
  };
  const reopen = async () => {
    await button('重新编辑').click(); await observe();
    await button('确认重新编辑').click(); await observe();
  };
  const createMonth = async () => {
    const month = await p.getByLabel('新建月份').evaluate((input) => input.value);
    assert.match(month, /^\d{4}-(0[1-9]|1[0-2])$/);
    await button('新建月份').click(); await observe();
    return month;
  };
  const upload = async (file, recovering = false) => {
    const chooser = p.waitForEvent('filechooser', { timeoutMs: 10000 });
    if (recovering) await button('导入备份恢复').press('Enter');
    else await openMenu('导入数据');
    await (await chooser).setFiles(file);
    await observe();
  };
  const download = async (action) => {
    await action();
    await p.locator('#acceptance-download').waitFor({ state: 'visible', timeoutMs: 10000 });
    const text = await p.evaluate(() => document.documentElement.dataset.acceptanceDownload);
    assert.equal(typeof text, 'string', '未捕获应用生成的导出内容');
    const file = path.join(output, `export-${Date.now()}.json`);
    await fs.writeFile(file, text);
    return file;
  };
  const layout = async () => {
    const size = await p.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
    assert.equal(size.width, width);
    assert.ok(size.scroll <= size.width, '页面存在横向溢出');
  };
  try {
    await viewport.set({ width, height: 900 });
    // 先建月再增户，撤销余额时没有旧记录可恢复，净投入仍须能独立重读。
    await tab.goto(`${baseUrl}/?run=${run}-undo-balance`);
    await unlock();
    await button('月结').click(); await observe();
    const undoMonth = await createMonth();
    await openMenu('账户管理');
    await p.locator('.account-head .account-icon.asset ~ button').click(); await observe();
    await p.locator('#account-name').fill('新增投资');
    await p.locator('#account-category').selectOption('investment');
    await button('保存').click();
    const undoId = (await savedData()).accounts.find(account => account.name === '新增投资').id;
    await button('月结').click(); await observe();
    await editAmount('新增投资', 5000);
    const undoFlow = p.locator(`#closing-investment-${undoId}`);
    await undoFlow.fill('100'); await undoFlow.press('Tab');
    const beforeUndo = await savedData();
    assert.equal(beforeUndo.records[undoMonth][undoId], 5000);
    assert.equal(beforeUndo.monthMeta[undoMonth].investmentFlows[undoId], 100);
    await button('撤销 共同 新增投资 金额修改').click();
    const afterUndo = await savedData();
    assert.equal(afterUndo.records[undoMonth][undoId], '');
    assert.equal(afterUndo.monthMeta[undoMonth].investmentFlows[undoId], 100);
    await tab.reload(); await unlock();
    await button('月结').click(); await observe();
    assert.equal(await p.locator(`#closing-amount-${undoId}`).evaluate(input => input.value), '');
    assert.equal(await undoFlow.evaluate(input => input.value), '100');
    await undoFlow.fill('0'); await undoFlow.press('Tab');
    assert.equal((await savedData()).monthMeta[undoMonth].investmentFlows[undoId], 0);
    await layout();

    await tab.goto(`${baseUrl}/?run=${run}`);
    await unlock();
    assert.equal(Object.keys((await data()).records).length, 0);
    assert.equal(await button('查看资金安排').count(), 1, '未建月、无计划也能独立使用资金安排');
    await button('查看资金安排').click(); await observe();
    assert.equal(await button('临时添加').isEnabled(), true);
    await button('添加收付 ↓').click(); await observe();
    assert.equal(await p.getByLabel('临时收付名称').isVisible(), true);
    await button('取消添加').click(); await observe();
    await button('关闭资金安排').click(); await observe();
    await button('开始月度结账').click(); await observe();
    const firstMonth = await createMonth();
    assert.equal((await data()).monthMeta[firstMonth].inheritedBalanceIds.length, 2);
    if (width === 390) {
      assert.equal(await p.getByLabel('新建月份', { exact: true }).isVisible(), false);
      await button('展开新建月份').click(); await observe();
    }
    assert.equal(await button('新建月份').isEnabled(), false);
    if (width === 390) await button('收起新建月份').click();
    await button('首页').click(); await observe();
    assert.match(lastSnapshot, /暂无可用的正式月结，长期指标待核对/);
    assert.doesNotMatch(lastSnapshot, /已覆盖目标|已达成 🎉/);
    await openMenu('月度结账');
    if (width === 390 && await p.locator('[aria-label="切换录入成员"]').count()) { await p.getByRole('button', { name: /^共同/ }).click(); await observe(); }
    for (const [name, value] of [['验收现金', 100000], ['验收负债', 20000], ['验收收入', 10000], ['验收支出', 5000]]) await editAmount(name, value);
    await closeMonth();
    assert.equal((await data()).monthStatus[firstMonth], 'closed');
    assert.equal((await data()).goalHistory[firstMonth].goal.currentAmount, 100000);
    assert.match(await p.locator('#monthly-report pre').innerText(), /净资产 ¥80,000/);
    assert.equal(await button('新建月份').isEnabled(), true);
    const firstBackup = await download(() => openMenu('导出数据'));
    await tab.reload(); await unlock(); await openMenu('月度结账');
    assert.equal((await data()).records[firstMonth].cash, 100000);
    assert.equal((await data()).monthStatus[firstMonth], 'closed');
    const secondMonth = await createMonth();
    if (width === 390 && await p.locator('[aria-label="切换录入成员"]').count()) { await p.getByRole('button', { name: /^共同/ }).click(); await observe(); }
    for (const [name, value] of [['验收现金', 98000], ['验收负债', 19000], ['验收收入', 0], ['验收支出', 2000]]) await editAmount(name, value);
    await closeMonth(); await layout();
    const beforeOlderImport = await stored();
    await upload(firstBackup);
    assert.match(await observe(), /导入文件缺少当前的 1 个月度记录/);
    assert.match(await observe(), /退出正式统计 1 个/);
    assert.ok(lastSnapshot.includes(`当前页面记录截至：`) && lastSnapshot.includes(secondMonth) && lastSnapshot.includes(firstMonth));
    await viewport.set({ width, height: 400 });
    const confirmRect = await button('确认覆盖并导入').evaluate(element => {
      const rect = element.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom, height: innerHeight };
    });
    assert.ok(confirmRect.top >= 0 && confirmRect.bottom <= confirmRect.height, '短视口导入确认按钮不可达');
    await button('取消').click(); await observe();
    assert.equal(await stored(), beforeOlderImport, '取消旧备份导入不能丢失新月份');
    await viewport.set({ width, height: 900 });

    await selectMonth(firstMonth); await reopen();
    await editAmount('验收现金', '100000.00');
    assert.equal((await savedData()).monthMeta[secondMonth].reviewRequired, undefined, '历史金额等值重输不应增加后续复核');
    await editAmount('验收现金', 90000); await closeMonth();
    assert.equal((await data()).monthMeta[secondMonth].reviewRequired, true);
    assert.equal((await data()).monthStatus[secondMonth], 'closed');
    await selectMonth(secondMonth);
    assert.ok((await observe()).includes('需要复核'));
    await reopen(); await closeMonth();
    assert.equal((await data()).monthMeta[secondMonth].reviewRequired, undefined);
    assert.equal((await data()).goalHistory[firstMonth].goal.currentAmount, 90000);
    assert.equal((await data()).goalHistory[secondMonth].goal.currentAmount, 98000);

    const backup = await download(() => openMenu('导出数据'));
    const exported = JSON.parse(await fs.readFile(backup, 'utf8'));
    assert.deepEqual(exported.familyFinanceBackup, { format: 'family-finance/backup', version: 1 });
    assert.equal((await data()).familyFinanceBackup, undefined, '备份标记不写入本机账本');
    assert.deepEqual(exported.records, (await data()).records);
    assert.deepEqual(exported.goalHistory, (await data()).goalHistory);
    assert.equal(exported.monthStatus[secondMonth], 'closed');
    await reopen(); await editAmount('验收现金', 97000); await closeMonth();
    await upload(backup);
    assert.ok((await observe()).includes('确认覆盖并导入'));
    await button('取消').click({ timeoutMs: 10000 }); await observe();
    assert.equal((await data()).records[secondMonth].cash, 97000);
    await upload(backup); await button('确认覆盖并导入').click(); await observe();
    assert.deepEqual((await data()).records, exported.records);
    assert.deepEqual((await data()).goalHistory, exported.goalHistory);
    await tab.reload(); await unlock();
    assert.equal((await data()).records[secondMonth].cash, 98000);

    await button('目标').click(); await observe();
    await button('编辑 验收目标').click(); await observe();
    const goalDate = p.getByLabel('目标日期');
    const beforeInvalidDate = await stored();
    // 通过原生月份控件编辑并提交变更，覆盖只在刷新时才暴露的错误。
    await goalDate.fill('20270-03'); await goalDate.press('ArrowUp');
    await button('更新目标').click(); await observe();
    assert.equal(await goalDate.evaluate(input => input.getAttribute('aria-invalid')), 'true');
    assert.equal(await stored(), beforeInvalidDate, '异常年份不能改写账本');
    await layout();
    await goalDate.fill('2031-03'); await goalDate.press('ArrowUp');
    await button('更新目标').click(); await observe();
    await tab.reload(); await unlock();
    assert.equal((await data()).goals[0].targetDate, '2031-04');
    assert.doesNotMatch(await observe(), /本机数据读取失败/);

    await button('目标').click(); await observe();
    await button('删除 验收目标').click(); await observe();
    assert.match(lastSnapshot, /已有目标快照都会保留/);
    await button('确认删除').click();
    const afterDeletion = await savedData();
    assert.deepEqual(afterDeletion.goals, []);
    assert.deepEqual(afterDeletion.goalHistory, exported.goalHistory, '删除目标保留两个月的原快照');
    assert.deepEqual(afterDeletion.records, exported.records);

    await openMenu('账户管理'); await button('编辑 验收支出').click(); await observe();
    await p.getByRole('checkbox', { name: /这是固定支出/ }).check(); await observe();
    await p.getByLabel('每月默认金额').fill('1500'); await button('保存').click(); await observe();
    assert.equal((await data()).records[secondMonth].expense, 2000, '已结账月份不能被新默认额覆盖');
    await openMenu('月度结账'); await selectMonth(secondMonth); await reopen();
    if (width === 390 && await p.locator('[aria-label="切换录入成员"]').count()) { await p.getByRole('button', { name: /^共同/ }).click(); await observe(); }
    const expenseField = p.locator('[data-closing-account-id="expense"]');
    await expenseField.fill('-'); await expenseField.press('Tab'); await observe();
    const beforeRename = await savedData();
    assert.equal(beforeRename.monthMeta[secondMonth].pendingAmountDrafts.expense, '-');
    await openMenu('账户管理'); await button('编辑 验收支出').click(); await observe();
    await p.getByLabel('名称', { exact: true }).fill('验收房租'); await button('保存').click(); await observe();
    const renamed = await savedData();
    assert.equal(renamed.accounts.find(account => account.id === 'expense').name, '验收房租');
    assert.deepEqual(renamed.records, beforeRename.records, '仅更名不能覆盖实录金额');
    assert.deepEqual(renamed.monthMeta, beforeRename.monthMeta, '仅更名不能清除金额草稿或原值');
    await button('编辑 验收房租').click(); await observe();
    const fixedDefault = p.getByLabel('每月默认金额');
    for (const invalidDefault of ['', '-5.25', '0.001']) {
      await fixedDefault.fill(invalidDefault); await button('保存').click(); await observe();
      assert.match(lastSnapshot, /请输入有效的每月默认金额/);
      assert.equal(await fixedDefault.evaluate(input => input.getAttribute('aria-invalid')), 'true');
      assert.deepEqual(await savedData(), renamed, '清空默认额或输入无效金额不能把实录归零或丢弃草稿');
    }
    await button('取消').click(); await observe();

    const checkExpense = async (actual, fixedAmount, draft, original) => {
      const book = await savedData();
      assert.equal(book.records[secondMonth].expense, actual);
      assert.equal(book.accounts.find(account => account.id === 'expense').fixedAmount, fixedAmount);
      assert.equal(book.monthMeta[secondMonth].pendingAmountDrafts?.expense, draft);
      assert.equal(book.monthMeta[secondMonth].pendingAmountOriginals?.expense, original);
      return book;
    };
    const resumeExpense = async () => {
      await tab.reload(); await unlock(); await openMenu('月度结账');
      assert.equal(await p.getByLabel('查看已有月份').evaluate(input => input.value), secondMonth);
      if (width === 390 && await p.locator('[aria-label="切换录入成员"]').count()) { await p.getByRole('button', { name: /^共同/ }).click(); await observe(); }
    };
    await openMenu('月度结账');
    await button('恢复原值').click();
    await checkExpense(2000, 1500);
    // 每次退格均产生有效中间值，直到最后一次删空。失焦前不应修改未来默认额。
    // 键盘直接聚焦时浏览器可能把光标放在首位，先移到末尾。
    for (let i = 0; i < 4; i++) await expenseField.press('ArrowRight');
    assert.equal(await expenseField.evaluate(input => input.selectionStart), 4);
    for (const draft of ['200', '20', '2', '']) {
      await expenseField.press('Backspace');
      await checkExpense(draft === '' ? '' : Number(draft), 1500, draft, 2000);
    }
    await resumeExpense();
    await checkExpense('', 1500, '', 2000);
    await button('恢复原值').click();
    await checkExpense(2000, 1500);
    assert.equal(await expenseField.evaluate(input => input.value), '2000');

    await expenseField.fill('1750');
    await checkExpense(1750, 1500, '1750', 2000);
    await resumeExpense();
    assert.match(lastSnapshot, /草稿待确认/);
    await button('结账检查').click(); await observe();
    assert.match(lastSnapshot, /验收房租」金额草稿尚未确认/);
    assert.equal(await button('确认结账').isEnabled(), false);
    assert.equal((await checkExpense(1750, 1500, '1750', 2000)).monthStatus[secondMonth], 'draft');
    await button('返回并定位').click(); await observe();
    await expenseField.press('Enter');
    await checkExpense(1750, 1750);
    await closeMonth();
    const reclosed = await checkExpense(1750, 1750);
    assert.equal(reclosed.monthStatus[secondMonth], 'closed');
    assert.deepEqual(reclosed.goals, []);
    assert.deepEqual(reclosed.goalHistory, exported.goalHistory, '再次结账仍保留已删除目标的原计划和快照');
    await reopen();
    await expenseField.fill('-'); await expenseField.press('Tab');
    await checkExpense(1750, 1750, '-', 1750);
    await button('恢复原值').click();
    await checkExpense(1750, 1750);
    assert.equal(await expenseField.evaluate(input => input.value), '1750', '重开后的恢复以最近一次结账为准');
    await expenseField.fill('-5.25'); await expenseField.press('Tab');
    await checkExpense(-5.25, 1750);
    await expenseField.fill('1750'); await expenseField.press('Tab');
    await checkExpense(1750, 1750);
    await layout();

    const invalid = path.join(output, 'invalid.json');
    await fs.writeFile(invalid, JSON.stringify({ accounts: [], records: {}, goals: [null] }));
    const beforeInvalid = await stored();
    await upload(invalid);
    assert.ok((await observe()).includes('导入失败'));
    assert.equal(await stored(), beforeInvalid);

    await tab.goto(`${baseUrl}/?run=${run}&case=corrupt`); await unlock();
    assert.ok((await observe()).includes('已暂停自动保存'));
    assert.equal(await stored(), '{broken-json');
    const raw = await download(() => button('下载原始数据').click());
    assert.equal(await fs.readFile(raw, 'utf8'), '{broken-json');
    await upload(backup, true);
    assert.match(await observe(), /备份中的收付计划共/);
    assert.doesNotMatch(await observe(), /收付计划将从/, '主账本无法读取时不能拿演示计划对比');
    await button('取消').click({ timeoutMs: 10000 }); await observe();
    assert.equal(await stored(), '{broken-json');
    await upload(invalid, true);
    assert.ok((await observe()).includes('导入失败'));
    assert.equal(await stored(), '{broken-json');
    await upload(backup, true); await button('确认覆盖并导入').click(); await observe();
    assert.deepEqual((await data()).records, exported.records);
    await tab.reload(); await unlock();
    assert.deepEqual((await data()).records, exported.records);
    await layout();

    // 旧月没有 initialFlowIds。总览数字与月结进度必须使用同一待处理集合。
    await tab.goto(`${baseUrl}/?run=${run}-legacy`); await unlock();
    const oldBook = {
      accounts: [{ id: 'flow', type: 'income', member: '共同', name: '合成收入' }],
      records: { '2026-11': { flow: 0 } }, monthMeta: { '2026-11': { inheritedBalanceIds: [] } },
      withdrawalRate: 5.5, extraData: { nested: [null, 0, true] },
    };
    for (const expected of [1, 0]) {
      if (!expected) {
        oldBook.accounts.push({ id: 'cash', type: 'asset', name: '合成现金', member: '共同' });
        oldBook.records['2026-11'].cash = 100;
        oldBook.monthMeta['2026-11'] = { inheritedBalanceIds: ['cash'], reviewedBalanceIds: ['cash'], reopenedAt: '2026-12-10' };
      }
      const file = path.join(output, `legacy-${expected}.json`);
      await fs.writeFile(file, JSON.stringify(oldBook));
      await upload(file); await button('确认覆盖并导入').click(); await observe();
      await p.getByText(/^导入完成：/).waitFor({ state: 'visible', timeoutMs: 10000 });
      const heading = await p.locator('.page-note').innerText();
      assert.match(heading, /录入中/);
      assert.equal(Number(heading.match(/(\d+) 项待处理/)?.[1] || 0), expected);
      await button('继续结账').click(); await observe();
      const pending = await p.getByRole('progressbar', { name: '金额录入进度' }).evaluate(el =>
        Number(el.getAttribute('aria-valuemax')) - Number(el.getAttribute('aria-valuenow')));
      assert.equal(pending, expected);
      if (expected) {
        await editAmount('合成收入', 321.2);
        assert.deepEqual((await savedData()).extraData, oldBook.extraData);
        const copy = JSON.parse(await fs.readFile(await download(() => openMenu('导出数据')), 'utf8'));
        assert.deepEqual(copy.extraData, oldBook.extraData);
        assert.equal(copy.records['2026-11'].flow, 321.2);
      }
      await openMenu('重置数据');
      await button(expected ? '清空全部，从零开始' : '恢复为演示数据').click();
      const reset = await savedData();
      assert.equal(reset.isDemoData, !expected);
      assert.equal(reset.withdrawalRate, expected ? 5.5 : 4);
      assert.ok(!Object.hasOwn(reset, 'extraData'));
      assert.doesNotMatch(lastSnapshot, /导入完成：|数据已导出：/);
      if (reset.isDemoData) {
        await button('演示数据').click(); await observe();
        await button('继续体验演示账本').click(); await observe();
        assert.equal(await button('演示数据').evaluate(el => el.getAttribute('aria-expanded')), 'false');
        assert.deepEqual(await data(), reset, '继续体验只收起提示');
        await button('演示数据').click(); await observe();
        const starter = p.getByRole('button', { name: /^个人投资者/ });
        await starter.click(); await observe();
        assert.match(await p.getByRole('dialog').innerText(), /替换本机演示账本[\s\S]*演示期间的改动/);
        await button('取消').click(); await observe();
        assert.deepEqual(await data(), reset, '取消建账必须保留完整演示账本');
        await starter.click(); await observe();
        await button('确认覆盖并建账').click();
        await p.getByRole('button', { name: '开始月度结账', exact: true }).waitFor({ state: 'visible' });
        const personal = await savedData();
        assert.equal(personal.isDemoData, false);
        assert.equal(personal.accounts.length, 7);
        assert.deepEqual(personal.records, {});
        assert.equal(personal.withdrawalRate, reset.withdrawalRate);
        assert.equal(await button('演示数据').count(), 0);
        assert.match(lastSnapshot, /已建立 7 个空白账户/);
        await button('开始月度结账').click();
        assert.doesNotMatch(await observe(), /已建立 7 个空白账户/);
      }
      await layout();
    }

    // 独立空账本，从现有负债绑定支出，覆盖季收、额外还本与计划核对。
    await tab.goto(`${baseUrl}/?run=${run}-plans`); await unlock();
    const [yearNum, monthNum] = firstMonth.split('-').map(Number);
    const target = monthNum === 12 ? `${yearNum + 1}-01` : `${yearNum}-${String(monthNum + 1).padStart(2, '0')}`;
    await openMenu('账户管理'); await observe();
    await button('还款计划 共同 验收负债').click(); await observe();
    await p.getByLabel('还款支出账户').selectOption('expense');
    await p.locator('#plan-amount').fill('-1');
    await button('应用计划').click(); await observe();
    assert.match(lastSnapshot, /每期金额须大于 0/);
    assert.ok(!(await data()).accounts.find(a => a.id === 'expense').plan);
    await p.locator('#plan-amount').fill('600');
    await p.locator('#plan-start').fill(target + '-05');
    await button('添加额外收付').click(); await observe();
    await p.getByLabel('额外日期 1').fill(target + '-18');
    await p.getByLabel('额外金额 1').fill('30000');
    await layout();
    await button('应用计划').click(); await observe();
    await button('收付计划 共同 验收收入').click(); await observe();
    await p.locator('#plan-amount').fill('15000');
    await p.locator('#plan-cycle').selectOption('3');
    await p.locator('#plan-start').fill(target + '-25');
    await button('应用计划').click(); await observe();
    await tab.reload(); await unlock();
    await button('资金').click(); await observe();
    const planTotals = selector => p.locator(selector).evaluate(el => Array.from(el.querySelectorAll('dd'), d => d.textContent));
    assert.match(lastSnapshot, /本月暂无计划收付/);
    assert.deepEqual(await planTotals('.plan-row'), ['¥0', '¥0', '¥0'], '下月的收付不计入本月');
    await button('查看收付日历').click(); await observe();
    assert.equal(await button('本月').evaluate(el => el.getAttribute('aria-pressed')), 'true');
    assert.match(await p.locator('.pc-month').evaluate(el => el.innerText), /0 笔/);
    await button('下月').click(); await observe();
    assert.deepEqual(await planTotals('.pc-overview'), ['¥30,600', '¥15,000', '¥15,600']);
    assert.match(lastSnapshot, /30,600/);
    assert.match(lastSnapshot, /15,600/);
    assert.match(lastSnapshot, /18 日前累计需备/);
    await button('未来 12 个月').click(); await observe();
    assert.equal(await p.locator('.pc-bars button').count(), 12);
    await layout();
    await button('关闭收付日历').click(); await observe();
    const beforeForecast = await stored();
    await button('现金流预测').click(); await observe();
    assert.match(lastSnapshot, /缺少可用的结账余额/);
    assert.equal(await p.locator('.ct-targets button').count(), 0, '缺期初现金不能按 0 自动推演');
    const cashInput = p.getByLabel('下月初可用现金（元）');
    const extraCost = p.getByLabel('每月计划外支出（元）');
    await cashInput.fill('20000'); await observe();
    assert.match(lastSnapshot, /最大缺口 ¥10,600/);
    assert.match(lastSnapshot, /18 日首次出现缺口/);
    assert.equal(await p.locator('.ct-targets button').count(), 12);
    assert.match(await p.locator('.cf-info').evaluate(el => el.innerText), /4,400/);
    await p.locator('.ct-targets button').first().press('ArrowRight'); await observe();
    assert.equal(await p.locator('.ct-targets button').nth(1).evaluate(el => el.getAttribute('aria-pressed')), 'true');
    await extraCost.fill('-1'); await observe();
    assert.match(lastSnapshot, /计划外支出不能为负/);
    assert.equal(await p.locator('.ct-targets button').count(), 0);
    await extraCost.fill('300.15'); await observe();
    assert.match(lastSnapshot, /10,900\.15/);
    await button('备款与还款').click(); await observe();
    assert.equal(await p.locator('.cf-debt-bars button').count(), 12);
    assert.match(await p.locator('.cf-info').evaluate(el => el.innerText), /还款 ¥30,600/);
    await layout();
    await button('查看当月全部收付').click(); await observe();
    assert.match(await p.locator('.pc-month').evaluate(el => el.innerText), new RegExp(Number(target.slice(-2)) + ' 月'));
    await button('关闭收付日历').click(); await observe();
    await button('现金流预测').click(); await observe();
    assert.equal(await cashInput.evaluate(el => el.value), '', '关闭后清空临时假设');
    await button('关闭现金流预测').click(); await observe();
    assert.equal(await stored(), beforeForecast, '预测、试算和按月查看不应改写账本');
    assert.deepEqual((await data()).records, {}, '收入和还款计划均不能提前产生实录');
    await button('月结').click(); await observe();
    await p.getByLabel('新建月份').fill(target);
    assert.equal(await createMonth(), target);
    assert.equal((await data()).records[target].expense, 0);
    assert.equal((await data()).records[target].income, 0);
    assert.equal(await p.locator('details.plan-check').count(), 1, '切换到新月份后只能有一个计划核对区');
    await p.locator('details.plan-check summary').click(); await observe();
    await button('确认实收实付 共同 验收支出').click(); await observe();
    await button('确认实收实付 共同 验收收入').click(); await observe();
    assert.equal((await data()).records[target].expense, 30600);
    assert.equal((await data()).records[target].income, 15000);
    assert.equal((await data()).records[target].debt, 0, '还款核对不能改写负债余额');
    await editAmount('验收支出', 30580);
    await closeMonth();
    const reconciled = await data();
    assert.equal(reconciled.accounts.find(a => a.id === 'expense').plan.amount, 600);
    assert.equal(reconciled.monthMeta[target].planAmounts.expense, 30600);
    assert.equal(reconciled.records[target].expense, 30580);
    const planFile = await download(() => openMenu('导出数据'));
    await openMenu('账户管理'); await observe();
    await button('还款计划 共同 验收负债').click(); await observe();
    await button('删除计划').click(); await observe();
    await button('确认删除').click(); await observe();
    assert.ok(!(await data()).accounts.find(a => a.id === 'expense').plan);
    assert.equal((await data()).monthMeta[target].planAmounts.expense, 30600);
    await upload(planFile); await button('确认覆盖并导入').click(); await observe();
    assert.deepEqual((await data()).accounts, reconciled.accounts);
    assert.deepEqual((await data()).monthMeta, reconciled.monthMeta);
    await layout();

    // 即使账本最新记录在下月，收付卡片仍按本地自然月统计。仅改本期不动月结实录或后续金额。
    const regular = (day, amount) => ({ start: firstMonth + '-' + day, end: '', interval: 1, amount,
      debtId: '', changes: [], extras: [], reminderDays: 7 });
    const billBook = { ...reconciled, accounts: reconciled.accounts.map(a => {
      if (a.id === 'expense') return { ...a, plan: { ...regular('20', 3000), debtId: 'debt' } };
      if (a.id === 'income') return { ...a, plan: regular('15', 12000) };
      return a;
    }) };
    const billFile = path.join(output, 'monthly-bill.json');
    await fs.writeFile(billFile, JSON.stringify(billBook));
    await upload(billFile); await button('确认覆盖并导入').click(); await observe();
    await button('进入资金').click(); await observe();
    assert.equal(await p.locator('#plan-preview-heading').evaluate(el => el.innerText), '本月收付');
    assert.ok((await p.locator('.plan-heading p').evaluate(el => el.innerText)).includes(`${yearNum} 年 ${monthNum} 月`));
    assert.deepEqual(await planTotals('.plan-row'), ['¥3,000', '¥12,000', '¥9,000']);
    await button('查看收付日历').click(); await observe();
    assert.deepEqual(await planTotals('.pc-overview'), ['¥3,000', '¥12,000', '¥9,000']);
    await p.getByRole('button', { name: /验收支出.*常规还款/ }).click(); await observe();
    await button('仅调本月').click(); await observe();
    assert.equal(await p.getByLabel('调整月份 1').evaluate(el => el.value), firstMonth);
    assert.equal(await p.getByLabel('调整范围 1').evaluate(el => el.value), 'once');
    assert.equal(await button('仅调本月').count(), 0);
    await p.getByLabel('调整金额 1').fill('-1');
    await button('应用计划').click(); await observe();
    assert.match(lastSnapshot, /调整金额须大于 0/);
    await p.getByLabel('调整金额 1').fill('14500');
    await button('应用计划').click(); await observe();
    await button('确认替换').click(); await observe();
    const updated = await savedData();
    assert.deepEqual(updated.records, billBook.records);
    assert.deepEqual(updated.monthMeta, billBook.monthMeta);
    assert.deepEqual(await planTotals('.plan-row'), ['¥14,500', '¥12,000', '¥2,500']);
    assert.match(await p.locator('.plan-row').evaluate(el => el.innerText), /计划净流出/);
    await button('查看收付日历').click(); await observe();
    assert.deepEqual(await planTotals('.pc-overview'), ['¥14,500', '¥12,000', '¥2,500']);
    assert.match(await p.locator('.pc-peak').evaluate(el => el.innerText), /20 日.*¥2,500/);
    await button('下月').click(); await observe();
    assert.deepEqual(await planTotals('.pc-overview'), ['¥3,000', '¥12,000', '¥9,000']);
    await p.getByRole('button', { name: /验收支出.*常规还款/ }).click(); await observe();
    await button(`仅调 ${target.slice(0, 4)} 年 ${Number(target.slice(-2))} 月`).click(); await observe();
    assert.equal(await p.getByLabel('调整月份 2').evaluate(el => el.value), target);
    assert.equal(await p.getByLabel('调整范围 2').evaluate(el => el.value), 'once');
    await p.getByLabel('调整金额 2').fill('4200');
    await button('应用计划').click(); await observe();
    assert.ok((await p.locator('#plan-confirm-text').innerText()).includes(target + '-20 · 仅本期 · ¥3,000 → ¥4,200'));
    await button('返回修改').click(); await button('取消').click(); await observe();
    assert.deepEqual(await data(), updated, '取消下月调整不得修改本月、下月或历史实录');
    await layout();

    // 用浏览器本地日期构造一次性收付。跨月、月底运行时仍覆盖相同的窗口边界。
    const previousMonth = new Date(Date.UTC(yearNum, monthNum - 2, 1)).toISOString().slice(0, 7);
    const today = await p.evaluate(() => new Date().getDate());
    const dateAfter = days => new Date(Date.UTC(yearNum, monthNum - 1, today + days)).toISOString().slice(0, 10);
    const once = (id, name, type, days, amount) => ({ id, name, member: '共同', type, active: true,
      plan: { ...regular('01', amount), start: dateAfter(days), interval: 0 } });
    const fundText = selector => p.locator(selector).evaluate(el => el.innerText.replace(/\s+/g, ' '));
    const expectAvailable = async amount => {
      const entry = await fundText('.fund-entry');
      assert.ok(entry.includes('预计可用 ¥' + amount.toLocaleString('zh-CN')), '备款入口未按已发生的收付衔接余额：' + entry);
    };
    const mixedFile = path.join(output, 'mixed-goals.json');
    await fs.writeFile(mixedFile, JSON.stringify({
      accounts: [
        { id: 'cash', type: 'asset', name: '现金', category: 'cash', member: '共同' },
        { id: 'fund', type: 'asset', name: '投资', category: 'investment', member: '共同' },
        { id: 'zero', type: 'expense', name: '零元', isFixed: true, fixedAmount: 0, member: '共同' },
        once('bill', '今日还款', 'expense', 0, 5000),
      ],
      goals: ['教育', '旅行'].map(id => ({ id, name: id, targetAmount: 10000, targetDate: target, linkedAccountIds: ['cash'] })),
      records: { [previousMonth]: { cash: 10000, fund: 2000000, bill: 10000, zero: 0 } },
      monthStatus: { [previousMonth]: 'closed' },
    }));
    await upload(mixedFile); await button('确认覆盖并导入').click(); await savedData();
    await openMenu('月度结账'); await createMonth();
    await button('首页').click(); await observe();
    assert.match(lastSnapshot, /待分配/);
    assert.doesNotMatch(lastSnapshot, /所有(?:家庭)?目标均已完成|2 个已完成/);
    assert.match(await fundText('.fund-entry'), /按计划无需额外备款/);
    await expectAvailable(10000); // 目标来源冲突、未结月份和零元固定项都不应扣减上月已核对现金。
    await button('目标').click(); await observe();
    assert.match(lastSnapshot, /资金待分配/);
    await button('财务自由').click(); await observe();
    assert.match(lastSnapshot, /已暂停此情景/);
    assert.match(lastSnapshot, /66\.7%/);
    assert.doesNotMatch(lastSnapshot, /133\.3%/);
    const fundingState = async () => ({ book: await stored(),
      writes: await p.evaluate(() => Number(document.documentElement.dataset.acceptanceWrites || 0)) });
    const loadFunding = async (name, previous, plans) => {
      const file = path.join(output, name);
      const accounts = [...billBook.accounts.filter(a => a.type === 'asset' || a.type === 'liability'), ...plans];
      const book = { accounts, records: { [previousMonth]: previous }, monthStatus: { [previousMonth]: 'closed' }, goals: [] };
      await fs.writeFile(file, JSON.stringify(book));
      await upload(file); await button('确认覆盖并导入').click();
      const saved = await savedData();
      assert.deepEqual(saved.records, book.records);
      assert.deepEqual(saved.monthStatus, book.monthStatus);
      return fundingState();
    };
    const fundClick = async name => { await button(name).click(); await observe(); };
    const fundInput = p.getByLabel('当前可用现金（元）');
    const trial = async amount => { await fundInput.fill(amount); await observe(); };
    const addTemporary = async (type, name, date, amount) => {
      await fundClick('临时添加');
      await p.getByLabel('临时收付类型').selectOption(type);
      await p.getByLabel('临时收付名称').fill(name);
      await p.getByLabel('临时收付日期').fill(date);
      await p.getByLabel('临时收付金额（元）').fill(amount);
      await fundClick('加入试算');
    };
    const todayPlans = [
      once('past', '昨日已排收入', 'income', -1, 5000),
      once('income', '验收工资', 'income', 0, 20000),
      once('expense', '验收还款', 'expense', 0, 10000),
    ];
    const highCash = await loadFunding('fund-high-cash.json', { cash: 100000, debt: 100000 }, todayPlans);
    const originalBookState = JSON.parse(highCash.book);
    const opening = today === 1 ? 100000 : 105000;
    assert.equal(await button('查看资金安排').count(), 1);
    assert.match(await fundText('.fund-entry'), /按计划无需额外备款/);
    await expectAvailable(opening);
    await fundClick('核对本月收付');
    const quick = p.getByLabel('验收工资 收付状态', { exact: true });
    await quick.selectOption('confirmed'); await savedData(); await expectAvailable(opening + 20000);
    await quick.selectOption(''); await savedData(); await expectAvailable(opening);
    await fundClick('资金');
    await expectAvailable(opening);
    assert.match(await fundText('[aria-labelledby="cash-overview-title"]'), /今天 · 现金概况[\s\S]*未来 30 天[\s\S]*无需额外备款[\s\S]*最低余额/);
    await fundClick('查看 30 天资金安排');
    assert.equal(await button('未来 30 天').evaluate(el => el.getAttribute('aria-pressed')), 'true');
    await fundClick('关闭资金安排');
    await fs.writeFile(path.join(output, `funding-${width}.jpg`), await tab.screenshot({ fullPage: false }));
    await fundClick('核对收付与余额');
    assert.equal(await p.locator('.fund-review').isVisible(), true);
    const wageStatus = p.getByLabel('验收工资 收付状态', { exact: true });
    const repaymentStatus = p.getByLabel('验收还款 收付状态', { exact: true });
    const changeStatus = async (field, status, amount) => {
      await field.selectOption(status);
      const saved = await savedData();
      assert.equal(await field.evaluate(el => el.value), status);
      await expectAvailable(amount);
      assert.deepEqual(saved.records, originalBookState.records, '核对收付不能提前写入月结实录');
      assert.deepEqual(saved.accounts, originalBookState.accounts, '核对收付不能修改计划');
    };
    await changeStatus(wageStatus, 'confirmed', opening + 20000);
    await changeStatus(wageStatus, 'delayed', opening);
    await fundClick('查看资金安排');
    assert.doesNotMatch(await fundText('.fund-list'), /验收工资/, '延期收入不抵扣待发生的付款');
    assert.match(await fundText('.fund-list'), /验收还款/);
    await fundClick('关闭资金安排');
    await changeStatus(wageStatus, '', opening);
    await changeStatus(repaymentStatus, 'confirmed', opening - 10000);
    await fundClick('查看资金安排');
    assert.doesNotMatch(await fundText('.fund-list'), /验收还款/, '已支付的还款不能重复扣除');
    assert.match(await fundText('.fund-list'), /验收工资/);
    await fundClick('关闭资金安排');
    await changeStatus(repaymentStatus, 'delayed', opening);
    await fundClick('查看资金安排');
    assert.match(await fundText('.fund-list'), /验收还款/, '延期付款仍须备款');
    await fundClick('关闭资金安排');
    await changeStatus(repaymentStatus, '', opening);
    await changeStatus(wageStatus, 'confirmed', opening + 20000);
    const calibration = p.getByLabel('校准可用现金（元）', { exact: true });
    const beforeCalibration = await fundingState();
    await calibration.fill('12.345'); await observe();
    assert.equal(await button('确认校准').isEnabled(), false);
    assert.deepEqual(await fundingState(), beforeCalibration, '超出分位精度的校准金额不能写入账本');
    await calibration.fill('6000'); await fundClick('确认校准');
    const calibrated = await savedData();
    assert.equal(calibrated.fundingReview.balance.amount, 6000);
    assert.deepEqual(calibrated.records, originalBookState.records);
    assert.deepEqual(calibrated.monthStatus, originalBookState.monthStatus);
    assert.deepEqual(calibrated.monthMeta, originalBookState.monthMeta);
    assert.equal(await wageStatus.isEnabled(), false, '校准余额内的收付不可再次变更');
    assert.equal(await repaymentStatus.isEnabled(), true, '未确认的同日收付仍可核对');
    assert.match(await fundText('.fund-entry'), /¥4,000/, '已到账工资包含在校准余额内，不可重复计入');
    await layout();
    await tab.reload(); await unlock();
    assert.match(await fundText('.fund-entry'), /¥4,000/, '刷新后仍按校准余额计算同日待付缺口');
    const beforeCalibratedTrial = await fundingState();
    await fundClick('查看资金安排');
    assert.match(await fundText('.fund-steps'), /¥4,000/);
    assert.match(await fundText('.fund-list'), /验收还款/);
    assert.doesNotMatch(await fundText('.fund-list'), /验收工资|昨日已排收入/);
    await fundClick('关闭资金安排');
    assert.deepEqual(await fundingState(), beforeCalibratedTrial, '查看已有校准的试算不写入账本');
    await fundClick('资金');
    await fundClick('核对收付与余额');
    await fundClick('撤销校准'); await fundClick('确认撤销');
    assert.equal((await savedData()).fundingReview?.balance == null, true);
    assert.equal(await wageStatus.isEnabled(), true);
    await expectAvailable(opening + 20000);
    await changeStatus(wageStatus, '', opening);

    // 缺少上月现金时，只按今天起尚未发生的收付计算，保持原有独立试算和零写入边界。
    const beforeFunding = await loadFunding('fund-missing-cash.json', { debt: 100000 }, todayPlans);
    assert.equal(await button('查看资金安排').count(), 1);
    assert.match(await fundText('.fund-entry'), /¥10,000/, '缺少上月现金时，昨天的收入不抵扣今天的备款');
    assert.match(await fundText('.fund-entry'), /计划支付.*缺口待核对[\s\S]*未扣除当前可用现金/);
    assert.doesNotMatch(await fundText('.fund-entry'), /需备/);
    assert.equal(await p.evaluate(() => {
      const alert = document.querySelector('.fund-entry.fund-muted')?.getBoundingClientRect();
      return !!alert && alert.top >= document.querySelector('.app-header').getBoundingClientRect().bottom
        && alert.bottom <= document.querySelector('.wealth').getBoundingClientRect().top && alert.bottom < innerHeight;
    }), true, '现金未知时，近期付款与待核对提示应在净资产前完整显示');
    await fundClick('立即校准现金');
    assert.equal(await calibration.evaluate(input => document.activeElement === input), true);
    assert.deepEqual(await fundingState(), beforeFunding, '仅打开校准不得写账');
    await fundClick('核对收付与余额');
    assert.deepEqual(await planTotals('.plan-row'), today === 1
      ? ['¥10,000', '¥20,000', '¥10,000'] : ['¥10,000', '¥25,000', '¥15,000']);
    assert.match(await fundText('.plan-row'), /计划净流入/);
    await fundClick('查看资金安排');
    assert.equal(await fundInput.evaluate(input => input.value), '');
    assert.match(await fundText('.fund-dialog'), /未扣除当前可用现金/);
    assert.doesNotMatch(await fundText('.fund-list'), /昨日已排收入/);
    assert.match(await fundText('.fund-steps'), /¥10,000/);
    assert.match(await fundText('.fund-dialog'), /当天/);
    assert.equal(await p.locator('.fund-chart').count(), 1);
    await layout();
    await trial('12.345');
    assert.equal(await p.locator('.fund-chart').count(), 0, '非法现金不能沿用旧试算曲线');
    assert.equal(await p.locator('.fund-dialog [role="alert"]').count(), 1);
    await trial('6000');
    assert.equal(await p.locator('.fund-chart').count(), 1);
    assert.match(await fundText('.fund-steps'), /¥4,000/);
    assert.match(await fundText('.fund-dialog'), /还需额外准备/);
    await trial('');
    assert.match(await fundText('.fund-steps'), /¥10,000/, '清空现金后回到计划需求');
    await trial('10000');
    assert.match(await fundText('.fund-dialog'), /可覆盖/);
    await trial('0');
    const repayment = p.getByRole('checkbox', { name: '本次排除 验收还款 ' + dateAfter(0), exact: true });
    await repayment.click(); await observe();
    assert.equal(await p.locator('.fund-steps').count(), 0, '今天已完成的支出不再参与推演');
    await repayment.click(); await observe();
    assert.match(await fundText('.fund-steps'), /¥10,000/);
    await addTemporary('expense', '临时车费', dateAfter(0), '0');
    assert.equal(await p.locator('.fund-dialog [role="alert"]').count(), 1);
    assert.equal(await button('移除临时收付 临时车费').count(), 0);
    await p.getByLabel('临时收付金额（元）').fill('500');
    await fundClick('加入试算');
    assert.match(await fundText('.fund-steps'), /¥10,500/);
    assert.match(await fundText('.fund-result'), /¥10,500/);
    await p.locator('.fund-result').click(); await observe();
    assert.ok(await p.evaluate(() => document.activeElement === document.querySelector('.fund-summary')));
    await fundClick('移除临时收付 临时车费');
    assert.match(await fundText('.fund-steps'), /¥10,000/);
    await repayment.click(); await observe();
    await addTemporary('expense', '临时住宿', dateAfter(0), '300');
    await trial('100');
    assert.match(await fundText('.fund-steps'), /¥200/);
    await fundClick('关闭资金安排');
    await fundClick('查看资金安排');
    assert.equal(await fundInput.evaluate(input => input.value), '', '关闭再打开不保留手填金额');
    assert.equal(await repayment.evaluate(el => el.checked), false);
    assert.doesNotMatch(await fundText('.fund-list'), /临时住宿/);
    assert.match(await fundText('.fund-steps'), /¥10,000/);
    await fundClick('关闭资金安排');
    assert.deepEqual(await fundingState(), beforeFunding, '试算、勾选、临时增删和关闭均不得写入账本');

    const beforeManual = await loadFunding('fund-no-cash.json', { debt: 100000 }, [
      once('income', '验收工资', 'income', 1, 20000),
      once('expense', '验收还款', 'expense', 29, 30000),
      once('rent', '验收收租', 'income', 30, 20000),
    ]);
    assert.equal(await p.locator('.plan-preview .fund-entry').count(), 1, '普通入口仍在本月收付');
    await fundClick('查看资金安排');
    await trial('10000');
    await fundClick('未来 12 个月');
    assert.equal(await p.getByLabel('期初可用现金（元）').isVisible(), true);
    assert.equal(await p.locator('#fund-opening').evaluate(input => input.value), '', '下月期初不得沿用今天手填的余额');
    await fundClick('未来 30 天');
    assert.match(await fundText('.fund-list'), /验收还款/);
    assert.doesNotMatch(await fundText('.fund-list'), /验收收租/, '未来 30 天含今天，不含第 31 天');
    assert.equal(await p.locator('.fund-chart').count(), 1, '未录上月余额也能推演');
    assert.match(await fundText('.fund-steps'), /¥10,000/);
    await fundClick('按月一次备足');
    assert.match(await fundText('.fund-steps'), /¥10,000/);
    await fundClick('按日追加');
    await trial('6000');
    assert.match(await fundText('.fund-steps'), /¥4,000/);
    await trial('');
    await addTemporary('income', '临时回款', dateAfter(2), '2500');
    assert.match(await fundText('.fund-steps'), /¥7,500/);
    await fundClick('自定义'); await fundClick('未来 30 天');
    assert.match(await fundText('.fund-steps'), /¥7,500/, '切换范围后保留本次临时调整');
    await fundClick('移除临时收付 临时回款');
    await trial('10000');
    await fundClick('自定义');
    const startDate = p.getByLabel('开始日期', { exact: true });
    const endDate = p.getByLabel('结束日期', { exact: true });
    await endDate.fill(dateAfter(30)); await observe();
    assert.equal(await fundInput.evaluate(input => input.value), '10000', '起始日相同，切换区间或修改结束日均保留余额');
    await startDate.fill(dateAfter(1)); await observe();
    assert.equal(await p.locator('#fund-opening').evaluate(input => input.value), '', '修改自定义起始日应清除手填余额');
    await startDate.fill(dateAfter(0)); await observe();
    assert.match(await fundText('.fund-list'), /验收收租/);
    assert.match(await fundText('.fund-dialog'), /恢复.*1 天|1 天.*恢复/);
    await startDate.fill(dateAfter(31)); await observe();
    assert.equal(await p.locator('.fund-dialog [role="alert"]').count(), 1);
    assert.equal(await p.locator('.fund-chart').count(), 0, '起止倒置时停止试算');
    await startDate.fill(dateAfter(29)); await endDate.fill(dateAfter(29)); await observe();
    assert.doesNotMatch(await fundText('.fund-list'), /验收工资|验收收租/);
    assert.match(await fundText('.fund-steps'), /¥30,000/, '单日只计当日收付');
    assert.ok(await p.locator('.fund-dialog .ui-dialog-body').evaluate(el => el.scrollWidth <= el.clientWidth));
    await layout();
    await fundClick('本月剩余');
    await fundClick('关闭资金安排');
    assert.deepEqual(await fundingState(), beforeManual, '切换区间和试算不补写上月现金，也不改动计划');
    // 两个旧整户目标逐个拆分，不把整户余额转成手填金额，也不向历史快照倒填。
    const allocationBook = {
      accounts: [
        { id: 'cash', member: '共同', name: '合成现金', type: 'asset', category: 'cash' },
        { id: 'in', member: '共同', name: '合成工资', type: 'income' },
        { id: 'out', member: '共同', name: '合成支出', type: 'expense', plan: regular('12', 5000) },
      ],
      records: { [firstMonth]: { cash: 200000, in: 30000, out: 20000 } },
      monthStatus: { [firstMonth]: 'closed' },
      goals: ['应急储备', '教育准备'].map((name, i) => ({
        id: 'g' + i, name, goalType: i ? 'standard' : 'emergency', priority: 'medium', coverageMonthsTarget: 6,
        targetAmount: i ? 110000 : 120000, currentAmount: 0, targetDate: (yearNum + 1) + '-12', linkedAccountIds: ['cash'],
      })),
    };
    const allocationFile = path.join(output, 'allocation.json');
    await fs.writeFile(allocationFile, JSON.stringify(allocationBook));
    await upload(allocationFile); await fundClick('确认覆盖并导入');
    await p.getByText(/^导入完成/).waitFor({ state: 'visible', timeoutMs: 10000 });
    await fundClick('目标');
    const allocated = p.getByLabel('分配金额 共同 · 合成现金', { exact: true });
    for (const [name, amount] of [['应急储备', 120000], ['教育准备', 50000]]) {
      await fundClick('编辑 ' + name);
      await fundClick('按金额分配 共同 · 合成现金');
      if (amount === 50000) {
        const before = await fundingState();
        await allocated.fill('80000.01'); await fundClick('更新目标');
        assert.match(lastSnapshot, /分配总额超出账户余额/);
        assert.deepEqual(await fundingState(), before);
      }
      await allocated.fill(String(amount)); await fundClick('更新目标');
      await savedData();
    }
    await fundClick('资金分配');
    assert.match(await fundText('[aria-labelledby="goal-allocations"]'), /未分配 ¥30,000/);
    const beforeScenario = await fundingState();
    await fundClick('调整情景');
    const scenarioIncome = p.getByLabel('每月收入变化（元）');
    await scenarioIncome.fill('20.001'); await observe();
    assert.match(lastSnapshot, /请输入有效的每月变化额/);
    await scenarioIncome.fill('2000');
    await p.getByLabel('每月还款变化（元）').fill('1000');
    await p.getByLabel('每月支出变化（元）').fill('3000');
    await p.getByLabel('试算目标日期 教育准备').fill((yearNum + 2) + '-12'); await observe();
    const compared = await p.locator('[aria-labelledby="scenario-title"] tbody').evaluate(el =>
      Array.from(el.rows, row => Array.from(row.querySelectorAll('td'), cell => cell.textContent)));
    assert.notEqual(compared[2][0], compared[2][1], '账面最低现金随情景变化');
    assert.notEqual(compared[4][0], compared[4][1], '预计完成月份随结余变化');
    await layout();
    await fundClick('关闭情景试算'); await fundClick('调整情景');
    assert.equal(await scenarioIncome.evaluate(el => el.value), '');
    await fundClick('关闭情景试算');
    assert.deepEqual(await fundingState(), beforeScenario, '情景试算不能改写账本');
    await openMenu('账户管理'); await fundClick('新增计划 共同 合成支出');
    await p.locator('#plan-amount').fill('250.25'); await fundClick('应用计划');
    const withExtra = (await savedData()).accounts.find(a => a.id === 'out');
    assert.equal(withExtra.plan.amount, 5000);
    assert.equal(withExtra.additionalPlans[0].amount, 250.25);
    await fundClick('资金'); await fundClick('查看收付日历');
    assert.equal(await p.locator('.pc-item').count(), 2);
    await p.getByRole('button', { name: /合成支出.*250\.25/ }).click(); await observe();
    assert.equal(await p.locator('#plan-amount').evaluate(el => el.value), '250.25');
    await fundClick('删除计划'); await fundClick('确认删除');
    assert.deepEqual((await savedData()).accounts.find(a => a.id === 'out').plan, withExtra.plan);
    assert.deepEqual((await data()).records, allocationBook.records);
    await layout();
    const historicalGoal = { id: 'test', name: '合成目标', goalType: 'standard', priority: 'medium',
      targetDate: target, targetAmount: 20000, linkedAccountIds: ['cash'], allocations: { cash: 20000 }, currentAmount: 20000 };
    const originalBook = {
      accounts: [allocationBook.accounts[0]],
      records: { [previousMonth]: { cash: 10000 }, [firstMonth]: { cash: 15000 } },
      monthStatus: { [previousMonth]: 'closed', [firstMonth]: 'closed' }, goals: [historicalGoal],
      goalHistory: { [previousMonth]: { test: historicalGoal }, [firstMonth]: { test: historicalGoal } },
    };
    const originalFile = path.join(output, 'before-restore.json');
    const changedFile = path.join(output, 'changed.json');
    await fs.writeFile(originalFile, JSON.stringify(originalBook));
    await fs.writeFile(changedFile, JSON.stringify({ ...originalBook, records: { ...originalBook.records, [previousMonth]: { cash: 100 } } }));
    await upload(originalFile); await fundClick('确认覆盖并导入');
    await p.getByText(/^导入完成/).waitFor({ state: 'visible', timeoutMs: 10000 });
    const beforeOverwrite = await fundingState();
    await upload(changedFile); await button('确认覆盖并导入').waitFor({ state: 'visible', timeoutMs: 10000 }); await observe();
    assert.match(lastSnapshot, /¥10,000\s*→\s*¥100/);
    assert.match(lastSnapshot, /差额\s*-¥9,900/);
    await layout();
    await fundClick('取消');
    assert.deepEqual(await fundingState(), beforeOverwrite);
    await upload(changedFile); await fundClick('确认覆盖并导入');
    await p.getByText(/^导入完成/).waitFor({ state: 'visible', timeoutMs: 10000 });
    assert.equal((await data()).records[previousMonth].cash, 100);
    await tab.reload(); await unlock();
    await openMenu('恢复上一版本'); await observe();
    assert.match(lastSnapshot, /¥100\s*→\s*¥10,000/);
    await fundClick('确认覆盖并恢复');
    await p.getByText(/^恢复完成/).waitFor({ state: 'visible', timeoutMs: 10000 });
    assert.deepEqual((await data()).records, originalBook.records);
    await fundClick('目标');
    assert.match(lastSnapshot, /暂停比较，原快照保留供核对/);
    assert.match(lastSnapshot, /当月分配超额或重复占用账户/);
    assert.doesNotMatch(lastSnapshot, /余额进度对比/);
    await fundClick('财务自由');
    assert.match(lastSnapshot, /缺少有效支出数据，暂无法估算/);
    assert.doesNotMatch(lastSnapshot, /已达成 🎉|余额进度对比/);

    await openMenu('账户管理'); await fundClick('编辑 合成现金');
    await p.locator('#account-category').selectOption('investment');
    await p.locator('#account-member').selectOption('老公');
    await fundClick('保存');
    const effective = p.getByLabel('生效月份', { exact: true });
    await effective.fill('');
    assert.equal(await button('确认并保存').isEnabled(), false);
    await effective.fill(firstMonth); await observe();
    await layout();
    await fundClick('确认并保存');
    const scoped = (await savedData()).accounts[0];
    assert.equal(scoped.member, '老公');
    assert.deepEqual(scoped.classificationHistory[firstMonth], { member: '共同', category: 'cash' });
    await fundClick('月结'); await selectMonth(previousMonth);
    const cashLabel = () => p.locator('#closing-amount-cash').evaluate(el => el.getAttribute('aria-label'));
    assert.match(await cashLabel(), /共同/);
    await selectMonth(firstMonth);
    assert.match(await cashLabel(), /老公/);
    await openMenu('账户管理'); await fundClick('编辑 合成现金');
    await p.locator('#account-member').selectOption('老婆'); await fundClick('保存');
    await p.getByLabel('纠正历史').click(); await observe();
    assert.ok(lastSnapshot.includes(previousMonth) && lastSnapshot.includes(firstMonth));
    await fundClick('确认并保存');
    const corrected = await savedData();
    assert.equal(corrected.accounts[0].classificationHistory[firstMonth].member, '老婆');
    assert.equal(corrected.accounts[0].classificationHistory[firstMonth].category, 'cash');
    assert.deepEqual(corrected.records, originalBook.records);
    await layout();
    const errors = await tab.dev.logs({ levels: ['error'], limit: 100 });
    assert.equal(errors.length, 0, JSON.stringify(errors));
    const screenshot = path.join(output, `finance-${width}.jpg`);
    await fs.writeFile(screenshot, await tab.screenshot({ fullPage: false }));
    return { width, passed: ['新增投资账户撤销余额后重读、净投入保留与明确零值', '录入结账与刷新恢复', '零支出不判断财务自由达成', '历史复核与目标快照', '旧备份差异预览与短视口确认', '导出导入与取消保护', '非法导入保护', '损坏原文保留与备份恢复', '目标日期校验与刷新',
      '删除目标与重结保留快照', '固定支出更名保留重开月金额和草稿', '固定支出默认金额留空拒绝保存', '逐位删空、刷新与恢复不改默认金额', '有效草稿刷新阻断、确认结账与重开恢复',
      '旧账本普通月与重开月的待处理数量一致', '扩展字段保存导出与重置隔离', '演示身份保留、模板预览取消及确认建账',
      '周期收租、额外还本、日期顺序和日历', '计划核对、实录差异、删除与备份恢复', '月内缺口、试算校验与逐月选择', '还款集中月份、收付明细跳转与账本不变',
      '本月空态与下月隔离', '本月工资与还款、单期调额和次月恢复', '下月调额上下文、变更摘要与取消', '无计划入口、紧急备款首屏可见与普通入口位置',
      '上月现金衔接已过计划、不重复扣减目标预留', '当日收付确认、延期与回退', '校准金额校验、刷新防重算和撤销',
      '缺上月现金时排除已过收入、同日先付后收', '当前现金校验、清空和覆盖', '本次排除、临时增删、关闭复位且不写账本', '目标冲突、空白月和零元固定项',
      '无上月金额试算、未来 30 天边界', '自定义区间、单日、日期倒置和恢复天数',
      '同户分配、超额保护、情景清空与零写入', '同账户新增计划、日历单独编辑和删除不影响实录',
      '同月差额、取消和刷新后恢复上一版本', '按月份生效和单独纠正成员历史'], screenshot };
  } catch (error) {
    try { await observe(); } catch {}
    throw new Error(`${error.message}\n验收页面状态：\n${lastSnapshot}`, { cause: error });
  } finally {
    await viewport.reset();
    await tab.close();
  }
}

export async function runAuditFlows(browser, { baseUrl, password, width }) {
  const url = new URL(baseUrl);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.protocol === 'http:', '只允许独立本机验收服务');
  assert.ok([390, 1280].includes(width), '验收宽度必须为 390 或 1280');
  const run = `audit-${Date.now()}-${width}`;
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'finance-audit-'));
  const viewport = await browser.capabilities.get('viewport');
  const tabs = [];
  const passed = [];
  let lastSnapshot = '';
  const session = async (kind) => {
    const tab = await browser.tabs.new(); tabs.push(tab);
    await viewport.set({ width, height: 900 });
    const p = tab.playwright;
    const observe = async () => { lastSnapshot = await p.domSnapshot(); return lastSnapshot; };
    const stored = () => p.evaluate(() => {
      if (document.documentElement.dataset.acceptancePage !== 'synthetic-only') throw new Error('不是合成数据验收页面');
      return document.documentElement.dataset.acceptanceStored;
    });
    const data = async () => JSON.parse(await stored());
    const button = (name) => p.getByRole('button', { name, exact: typeof name === 'string' });
    const click = async (name) => { await observe(); await button(name).click(); await observe(); };
    const fill = async (selector, value) => { await observe(); await p.locator(selector).fill(String(value)); await observe(); };
    const menu = async (name) => { await click('更多'); await p.getByRole('menuitem', { name, exact: true }).click(); await observe(); };
    const unlock = async () => {
      const deadline = Date.now() + 60000;
      while (!(await tab.ax.get()).includes('6位数字密码')) {
        assert.ok(Date.now() < deadline, '应用未在一分钟内显示解锁界面');
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      await stored(); await observe();
      await p.getByRole('textbox', { name: '6位数字密码', exact: true }).fill(password);
      await click('打开');
    };
    await tab.goto(`${baseUrl}/?run=${run}&case=${kind}`);
    await unlock();
    return { tab, p, observe, stored, data, button, click, fill, menu, unlock };
  };
  const checkLayout = async (view) => {
    const size = await view.p.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
    assert.equal(size.width, width);
    assert.ok(size.scroll <= size.width, '页面存在横向溢出');
  };
  const editGoalAmount = async (view, value) => {
    await view.click('编辑 验收目标');
    await view.fill('#goal-targetAmount', value);
    await view.click('更新目标');
  };
  try {
    await viewport.set({ width, height: 900 });
    const review = await session('review');
    assert.match(await review.observe(), /2 个月份待复核/);
    await review.click('去复核结账');
    assert.equal(await review.p.getByLabel('查看已有月份').evaluate(input => input.value), '2026-02');
    const oldSnapshots = (await review.data()).goalHistory['2026-02'];
    await review.click('重新编辑'); await review.click('确认重新编辑');
    if (width === 390 && await review.p.locator('[aria-label="切换录入成员"]').count()) await review.click(/^共同/);
    assert.equal(await review.p.locator('[data-closing-account-id="review_inactive"]').isEnabled(), true);
    assert.equal(await review.p.evaluate(() => document.querySelector('[data-closing-account-id="review_new"]') === null), true);
    await review.fill('[data-closing-account-id="review_inactive"]', 46000);
    await review.p.locator('[data-closing-account-id="review_inactive"]').press('Tab'); await review.observe();
    await review.fill('[data-closing-account-id="review_fund"]', 32000);
    await review.p.locator('[data-closing-account-id="review_fund"]').press('Tab'); await review.observe();
    await review.click(/^展开其余/);
    const reasonLabels = await review.p.evaluate(() => Array.from(document.querySelectorAll('select[aria-label$="变化原因"]')).map(item => item.getAttribute('aria-label')));
    assert.ok(reasonLabels.length >= 4, '未展示第四个变化原因入口');
    await review.p.getByRole('combobox', { name: reasonLabels[3], exact: true }).selectOption('其他'); await review.observe();
    await review.click('完成本月结账'); await review.click(/^(确认结账|确认以上数值并结账)$/);
    const revised = await review.data();
    assert.equal(revised.records['2026-02'].review_inactive, 46000);
    assert.equal(revised.accounts.find(item => item.id === 'review_inactive').active, false);
    assert.deepEqual(revised.goalHistory['2026-02'].review_manual_goal, oldSnapshots.review_manual_goal);
    assert.deepEqual(revised.goalHistory['2026-02'].review_linked_goal, { ...oldSnapshots.review_linked_goal, currentAmount: 32000 });
    assert.equal(revised.goalHistory['2026-02'].review_new_goal, undefined);
    assert.equal(revised.monthMeta['2026-02'].reviewRequired, undefined);
    assert.equal(revised.monthMeta['2026-03'].reviewRequired, true);
    await review.click('历史记录 · 3 个月');
    await review.button('2026-01').press('Enter'); await review.observe();
    assert.equal(await review.p.getByLabel('查看已有月份').evaluate(input => input.value), '2026-01');
    assert.equal(await review.p.evaluate(() => window.scrollY), 0);
    assert.equal(await review.p.evaluate(() => document.activeElement.getAttribute('aria-label')), '查看已有月份');
    await review.click('首页');
    assert.match(await review.observe(), /1 个月份待复核.*2026-03/);
    assert.equal(await review.p.evaluate(() => window.scrollY), 0);
    passed.push('历史账户修正、完整变化原因与历史目标快照保留', '最早待复核入口、剩余复核提醒与导航回顶');

    await review.click('目标');
    assert.match(await review.observe(), /保障月数不足/);
    assert.match(lastSnapshot, /2026-03 · 当月待复核/);
    const emergency = review.p.getByRole('progressbar', { name: '验收六个月备用金保障进度', exact: true });
    assert.equal(await emergency.evaluate(el => el.getAttribute('aria-valuenow')), String(2.5 / 6 * 100), '3 月待复核，使用 2 月的 5 万元现金，保障 2.5／6 个月');
    const linkedGoalBefore = (await review.data()).goals.find(goal => goal.id === 'review_linked_goal');
    await review.click('编辑 验收关联目标当前计划');
    assert.equal(await review.p.locator('#goal-currentAmount').evaluate(input => input.value), '32000');
    await review.p.getByRole('checkbox', { name: /^验收基金/ }).uncheck(); await review.observe();
    assert.equal(await review.p.locator('#goal-currentAmount').evaluate(input => input.value), '32000');
    assert.equal(await review.p.locator('#goal-currentAmount').isEnabled(), true);
    assert.match(await review.observe(), /已转为手动金额，请核对/);
    await review.click('取消');
    assert.deepEqual((await review.data()).goals.find(goal => goal.id === 'review_linked_goal'), linkedGoalBefore);
    await review.click('编辑 验收关联目标当前计划');
    await review.p.getByRole('checkbox', { name: /^验收基金/ }).uncheck(); await review.observe();
    await review.click('更新目标');
    assert.equal((await review.data()).goals.find(goal => goal.id === 'review_linked_goal').currentAmount, 32000);
    await review.click('复核保障金额');
    assert.equal(await review.p.locator('#goal-targetAmount').evaluate(input => input.value), '60000');
    await review.click('使用建议金额');
    assert.equal(await review.p.locator('#goal-targetAmount').evaluate(input => input.value), '120000');
    await review.click('取消');
    assert.equal((await review.data()).goals.find(goal => goal.id === 'review_emergency_goal').targetAmount, 60000);
    await review.click('编辑 验收失效来源目标');
    assert.equal(await review.p.locator('#goal-currentAmount').isEnabled(), false);
    await review.click('解除已删除资金来源 review_deleted_source');
    assert.equal(await review.p.locator('#goal-currentAmount').isEnabled(), true);
    assert.equal(await review.p.locator('#goal-currentAmount').evaluate(input => input.value), '0');
    await review.fill('#goal-currentAmount', 5000); await review.click('更新目标');
    const repairedGoal = (await review.data()).goals.find(goal => goal.id === 'review_missing_goal');
    assert.deepEqual(repairedGoal.linkedAccountIds, []); assert.equal(repairedGoal.currentAmount, 5000);
    await checkLayout(review);
    passed.push('目标转手动保留可见余额与取消保护', '失效资金来源解除与备用金保障不足表达');
    const screenshot = path.join(output, `audit-${width}.jpg`);
    await fs.writeFile(screenshot, await review.tab.screenshot({ fullPage: false }));
    await review.menu('导出数据');
    await review.p.locator('#acceptance-download').waitFor({ state: 'visible', timeoutMs: 10000 });
    const backup = path.join(output, 'review-backup.json');
    await fs.writeFile(backup, await review.p.evaluate(() => document.documentElement.dataset.acceptanceDownload));

    await review.menu('月度结账');
    await review.p.getByLabel('查看已有月份').selectOption('2026-03'); await review.observe();
    await review.click('补录当月账户');
    assert.match(await review.observe(), /请先「重新编辑」再补录遗漏账户/);
    await review.click('重新编辑'); await review.click('确认重新编辑');
    await review.p.locator('.saved-text').waitFor({ state: 'attached', timeoutMs: 10000 });
    const beforeBackfill = await review.data();
    await review.click('补录当月账户');
    await review.p.getByLabel('选择补录账户').selectOption('review_inactive'); await review.observe();
    const backfillAmount = review.p.getByLabel('补录金额（元）');
    assert.equal(await backfillAmount.evaluate(input => input.value), '');
    assert.equal(await review.button('确认加入本月').isEnabled(), false);
    await backfillAmount.fill('-'); await review.observe();
    assert.equal(await review.button('确认加入本月').isEnabled(), false);
    await backfillAmount.fill('42000'); await review.observe();
    await review.click('取消补录');
    assert.deepEqual(await review.data(), beforeBackfill, '取消时不加入账户、不修改后续复核状态');
    await review.click('补录当月账户');
    await review.p.getByLabel('选择补录账户').selectOption('review_inactive'); await review.observe();
    assert.equal(await backfillAmount.evaluate(input => input.value), '');
    await backfillAmount.fill('42000'); await review.click('确认加入本月');
    assert.equal(await review.p.locator('[data-closing-account-id="review_inactive"]').evaluate(input => input.value), '42000');
    assert.equal(await review.p.evaluate(() => document.activeElement.getAttribute('data-closing-account-id')), 'review_inactive');
    await review.fill('[data-closing-account-id="review_inactive"]', '');
    await review.click('完成本月结账');
    assert.equal(await review.button(/^(确认结账|确认以上数值并结账)$/).isEnabled(), false);
    await review.click('返回并定位');
    await review.fill('[data-closing-account-id="review_inactive"]', 42000);
    await review.p.locator('[data-closing-account-id="review_inactive"]').press('Tab'); await review.observe();
    await review.click('完成本月结账'); await review.click(/^(确认结账|确认以上数值并结账)$/);
    const afterBackfill = await review.data();
    assert.equal(afterBackfill.records['2026-03'].review_inactive, 42000);
    assert.equal(afterBackfill.accounts.find(account => account.id === 'review_inactive').active, false);
    assert.deepEqual(afterBackfill.records['2026-02'], beforeBackfill.records['2026-02']);
    await review.p.getByLabel('查看已有月份').selectOption('2026-02'); await review.observe();
    await review.click('重新编辑'); await review.click('确认重新编辑');
    await review.click('补录当月账户');
    await review.p.getByLabel('选择补录账户').selectOption('review_new'); await review.observe();
    assert.match(await review.observe(), /后续 1 个已结账月份需复核.*2026-03/);
    await backfillAmount.fill('0'); await review.observe();
    assert.equal((await review.data()).monthMeta['2026-03'].reviewRequired, undefined);
    await review.click('确认加入本月');
    await review.p.locator('.saved-text').waitFor({ state: 'attached', timeoutMs: 10000 });
    assert.equal((await review.data()).monthMeta['2026-03'].reviewRequired, true);
    await review.click('完成本月结账'); await review.click(/^(确认结账|确认以上数值并结账)$/);
    assert.equal((await review.data()).records['2026-02'].review_new, 0);
    assert.equal((await review.data()).monthMeta['2026-03'].reviewRequired, true);
    await checkLayout(review);
    passed.push('历史补录取消、空值阻断、零值保存及后续复核预告');

    const investment = await session('investor');
    await investment.click('月结');
    await investment.click('重新编辑'); await investment.click('确认重新编辑');
    await investment.p.getByLabel('投资连续录入').click(); await investment.observe();
    await investment.click('快速盘点');
    await investment.fill('#closing-amount-stock', 1800450);
    await investment.p.locator('#closing-amount-stock').press('Enter'); await investment.observe();
    assert.equal(await investment.p.evaluate(() => document.activeElement.id), 'closing-investment-stock', '金额改回上月原值，快速盘点不得提前隐藏正在录入的账户');
    await investment.p.locator('#closing-investment-stock').press('Enter'); await investment.observe();
    assert.equal(await investment.p.evaluate(() => document.activeElement.id), 'closing-amount-bond');
    assert.equal(await investment.p.locator('#closing-amount-stock').count(), 0, '离开账户后才隐藏已核对且无变化的行');
    await investment.p.getByLabel('查看已有月份').selectOption('2026-11'); await investment.observe();
    await investment.click('重新编辑'); await investment.click('确认重新编辑');
    await investment.click('快速盘点');
    await investment.click('结账检查');
    assert.match(await investment.observe(), /净投入已填 0\/2 户/);
    assert.doesNotMatch(await investment.observe(), /未发现异常提醒/);
    assert.equal(await investment.button('确认结账').isEnabled(), true);
    await investment.p.getByLabel('无净投入 共同 合成股票').click(); await investment.observe();
    assert.equal((await investment.data()).monthMeta['2026-11'].investmentFlows, undefined);
    await investment.click('确认所选 1 户为 0');
    await investment.p.locator('.saved-text').waitFor({ state: 'attached', timeoutMs: 10000 });
    assert.deepEqual((await investment.data()).monthMeta['2026-11'].investmentFlows, { stock: 0 });
    await investment.click('去填 共同 合成债券 净投入');
    assert.equal(await investment.p.evaluate(() => document.activeElement.id), 'closing-investment-bond');
    await checkLayout(investment);
    passed.push('投资连续录入、选填缺项、显式选户填零与逐户定位');

    const failure = await session('write-error');
    await failure.click('目标');
    const beforeFailure = await failure.stored();
    await failure.click('启用验收写入故障');
    await editGoalAmount(failure, 230000);
    assert.equal(await failure.stored(), beforeFailure);
    assert.match(await failure.observe(), /本机保存未成功/);
    const chooser = failure.p.waitForEvent('filechooser', { timeoutMs: 10000 });
    await failure.menu('导入数据');
    await (await chooser).setFiles(backup); await failure.observe();
    await failure.click('确认覆盖并导入');
    assert.match(await failure.observe(), /导入未完成/);
    assert.equal(await failure.button('确认覆盖并导入').isVisible(), true);
    assert.equal(await failure.stored(), beforeFailure, '导入保存失败不得切换或覆盖原数据');
    await failure.click('取消');
    await failure.click('解除验收写入故障'); await failure.click('重试保存');
    assert.equal((await failure.data()).goals[0].targetAmount, 230000);
    assert.doesNotMatch(await failure.observe(), /本机保存未成功/);
    await checkLayout(failure);
    passed.push('保存失败重试、导入失败保留原页及确认窗口');

    await failure.menu('月度结账');
    const failureMonth = await failure.p.getByLabel('新建月份').evaluate(input => input.value);
    await failure.click('新建月份');
    await failure.click('启用验收写入故障');
    await failure.click('完成本月结账'); await failure.click(/^(确认结账|确认以上数值并结账)$/);
    assert.notEqual((await failure.data()).monthStatus[failureMonth], 'closed');
    assert.match(await failure.observe(), /本月显示为已结账，本页当前修改尚未保存/);
    assert.doesNotMatch(lastSnapshot, /本月已结账并保存到本机/);
    assert.equal(await failure.button('重试保存结账结果').isVisible(), true);
    await failure.click('解除验收写入故障'); await failure.click('重试保存结账结果');
    assert.equal((await failure.data()).monthStatus[failureMonth], 'closed');
    assert.match(await failure.observe(), /本月已结账并保存到本机/);
    await checkLayout(failure);
    passed.push('结账结果未持久化时不报成功、就近重试恢复');

    const writeCount = () => failure.p.evaluate(() => Number(document.documentElement.dataset.acceptanceWrites || 0));
    await failure.click('重新编辑'); await failure.click('确认重新编辑');
    await failure.p.locator('.save-label .saved-text').waitFor({ state: 'attached', timeoutMs: 10000 });
    const beforeClose = await writeCount();
    await failure.click('下次写入后读回失败');
    await failure.click('完成本月结账'); await failure.click(/^(确认结账|确认以上数值并结账)$/);
    assert.match(await failure.observe(), /本月显示为已结账，保存结果待确认/);
    assert.doesNotMatch(lastSnapshot, /本月已结账并保存到本机|本页当前修改尚未保存/);
    assert.equal((await failure.data()).monthStatus[failureMonth], 'closed');
    await failure.click('重试保存结账结果');
    assert.match(await failure.observe(), /本月已结账并保存到本机/);
    assert.equal(await writeCount(), beforeClose + 1, '读回失败后核对已有结账结果，不重复写入');
    passed.push('结账读回失败区分待确认与写入失败，重试核对已存版本');

    const beforeReadback = await writeCount();
    await failure.click('下次写入后读回失败');
    const retryChooser = failure.p.waitForEvent('filechooser', { timeoutMs: 10000 });
    await failure.menu('导入数据');
    await (await retryChooser).setFiles(backup); await failure.observe();
    await failure.click('确认覆盖并导入');
    assert.match(await failure.observe(), /备份可能已写入本机/);
    assert.equal(await writeCount(), beforeReadback + 1);
    assert.equal(await failure.button('关闭导入确认').isEnabled(), false);
    await failure.button('重新核对').press('Escape');
    assert.ok(await failure.button('导出原页副本').isVisible(), '读回前不能误取消导入');
    await checkLayout(failure);
    await failure.click('重新核对');
    assert.match(await failure.observe(), /导入完成/);
    assert.equal(await writeCount(), beforeReadback + 1, '只核对写入结果，不重复覆盖');
    assert.deepEqual((await failure.data()).records, JSON.parse(await fs.readFile(backup, 'utf8')).records);
    passed.push('导入写后读回故障、保留原页与仅核对不重复写入');

    const guard = await session('guard-error');
    const warning = guard.p.getByRole('heading', { name: '恢复点保护记录异常', exact: true });
    const release = '已保存，解除异常保护';
    await warning.waitFor({ state: 'visible', timeoutMs: 10000 });
    await guard.click('目标');
    await editGoalAmount(guard, 250000);
    await guard.p.locator('.save-label .saved-text').waitFor({ state: 'attached', timeoutMs: 10000 });
    const edited = await guard.data();
    assert.equal(edited.goals[0].targetAmount, 250000, '损坏的保护记录不能阻断主账本保存');
    assert.ok(await warning.isVisible(), '普通保存不能静默移除异常保护');
    assert.equal(await guard.button(release).isVisible(), false, '下载保护记录前不能解除');
    await guard.click('下载保护记录');
    await guard.p.locator('#acceptance-download').waitFor({ state: 'visible', timeoutMs: 10000 });
    assert.equal(await guard.p.evaluate(() => document.documentElement.dataset.acceptanceDownload), '{');
    assert.ok(await warning.isVisible(), '下载后仍需明确确认解除');
    await checkLayout(guard);
    await guard.click(release);
    await warning.waitFor({ state: 'hidden', timeoutMs: 10000 });
    await guard.tab.reload(); await guard.unlock();
    assert.equal(await warning.isVisible(), false, '刷新后保护记录异常不应再现');
    assert.deepEqual(await guard.data(), edited, '解除异常保护不得替换主账本');
    await guard.menu('恢复上一版本');
    assert.ok(await guard.button('确认覆盖并恢复').isVisible());
    assert.match(await guard.observe(), /2026-11 至 2026-12/, '原恢复点应保留两个投资月份');
    await guard.click('取消');
    assert.deepEqual(await guard.data(), edited, '取消恢复应保留主账本');
    passed.push('恢复点保护记录损坏不阻断保存、下载并确认解除、刷新及原恢复点预览');

    const first = await session('shared');
    const second = await session('shared');
    await first.click('目标'); await second.click('目标');
    await editGoalAmount(first, 220000);
    await second.observe();
    assert.match(await second.observe(), /本页暂停保存/);
    const newest = await first.stored();
    await editGoalAmount(second, 240000);
    assert.equal(await second.stored(), newest);
    await second.click('导出本页副本');
    await second.p.locator('#acceptance-download').waitFor({ state: 'visible', timeoutMs: 10000 });
    const exported = await second.p.evaluate(() => document.documentElement.dataset.acceptanceDownload);
    assert.equal(JSON.parse(exported).goals[0].targetAmount, 240000);
    assert.equal(await second.stored(), newest); assert.equal(await first.stored(), newest);
    await checkLayout(second);
    passed.push('双标签冲突暂停写入与导出副本不覆盖新数据');
    for (const tab of tabs) {
      const errors = await tab.dev.logs({ levels: ['error'], limit: 100 });
      assert.equal(errors.length, 0, JSON.stringify(errors));
    }
    return { width, passed, screenshot };
  } catch (error) {
    throw new Error(`${error.message}\n验收页面状态：\n${lastSnapshot}`, { cause: error });
  } finally {
    await viewport.reset();
    for (const tab of tabs.reverse()) await tab.close();
  }
}

// 只核对实际绘出的文字、插图和箭头。SVG 的 desc 仅供读屏使用。
function inspectArchitectureDrawing(dialog) {
  const graph = dialog.querySelector('.architecture-sheet svg[role="img"]');
  const body = dialog.querySelector('.ui-dialog-body');
  const visible = element => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    if (!rect.width && !rect.height) return false;
    for (let el = element; el && el !== dialog; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) === 0) return false;
    }
    return true;
  };
  const bounds = graph.getBoundingClientRect();
  const labels = Array.from(graph.querySelectorAll('text'));
  const nodes = Array.from(graph.querySelectorAll('[data-flow-node]'), group => {
    const parts = Array.from(group.querySelectorAll('text'));
    const drawing = group.querySelector('g[transform]');
    return [group.dataset.flowNode, parts.map(part => part.textContent).join('').replace(/\s/g, ''),
      visible(drawing) && parts.length > 0 && parts.every(visible)];
  });
  const links = Array.from(graph.querySelectorAll('path[data-from][data-to]'), path => {
    const style = getComputedStyle(path);
    return [path.dataset.from, path.dataset.to, style.strokeDasharray !== 'none',
      visible(path) && style.stroke !== 'none' && parseFloat(style.strokeWidth) > 0
        && style.markerEnd.includes('#architecture-arrow') && !!graph.querySelector('marker#architecture-arrow path[d]')];
  });
  const rules = Array.from(dialog.querySelectorAll('dl > div'), rule =>
    [rule.querySelector('strong').textContent, rule.querySelector('code').textContent, rule.querySelector('dd').textContent]);
  const boxes = labels.map(label => label.getBoundingClientRect());
  const clipped = boxes.some(r => r.left < bounds.left - 1 || r.right > bounds.right + 1
    || r.top < bounds.top - 1 || r.bottom > bounds.bottom + 1);
  const overlap = boxes.some((r, i) => boxes.slice(i + 1).some(other =>
    Math.min(r.right, other.right) - Math.max(r.left, other.left) > 1 &&
    Math.min(r.bottom, other.bottom) - Math.max(r.top, other.top) > 2));
  return { title: graph.getAttribute('aria-label'), nodes, links, rules, clipped, overlap,
    overflow: Math.max(body.scrollWidth - body.clientWidth, dialog.scrollWidth - dialog.clientWidth) };
}

async function checkArchitectureDialog(view, width, output) {
  const { p, tab, observe, button, click, stored } = view;
  const writes = () => p.evaluate(() => document.documentElement.dataset.acceptanceWrites);
  const before = await stored(), beforeWrites = await writes();
  const dialog = p.getByRole('dialog', { name: '架构流程图', exact: true });
  const select = p.getByRole('combobox', { name: '架构视图', exact: true });
  const focused = el => document.activeElement === el;
  const open = async () => {
    await click('更多');
    await p.getByRole('menuitem', { name: '架构流程图', exact: true }).click();
    await observe();
    assert.equal(await select.evaluate(focused), true, '打开后应聚焦架构视图');
    assert.equal(await select.evaluate(el => el.selectedIndex), 0);
  };
  const closed = async () => {
    await observe();
    assert.equal(await dialog.count(), 0);
    assert.equal(await button('更多').evaluate(focused), true);
  };
  await open();
  const source = await fs.readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  const pages = JSON.parse(source.match(/<script\b[^>]*\bid="architectureFlows"[^>]*>([\s\S]*?)<\/script>/)[1]);
  const views = await select.evaluate(el => Array.from(el.options, option => [option.value, option.text]));
  assert.match(views[0][1], /^总图/);
  assert.ok(views.length >= 22 && new Set(views.map(([, title]) => title)).size === views.length);
  assert.deepEqual(views.map(([, title]) => title), pages.map(page => page.title));
  assert.equal(await p.locator('.architecture-heading small').innerText(), await p.locator('.app-brand .app-version').innerText());
  for (const [value, title] of views) {
    await select.selectOption(value);
    await observe();
    const state = await dialog.evaluate(inspectArchitectureDrawing);
    const { rows } = pages[Number(value)];
    const nodes = rows.flat();
    const edges = rows.flatMap((row, i) => row.flatMap(({ name, from }, j) => {
      if (from === '>') return [[row[j - 1].name, name, false, true]];
      return Array.from(from.replace('?', ''), digit => [rows[i - 1][Number(digit) - 1].name, name, from.startsWith('?'), true]);
    }));
    assert.equal(state.title, title);
    assert.deepEqual(state.nodes, nodes.map(node => [node.name, (node.name + node.cue).replace(/\s/g, ''), true]), title + ' 的可见节点');
    assert.deepEqual(state.links, edges, title + ' 的连线、条件分支和箭头');
    assert.deepEqual(state.rules, nodes.map(node => [node.name, node.source + ' · ' + node.symbol, node.rule]), title + ' 的源码与规则');
    assert.ok(!state.clipped && !state.overlap && state.overflow <= 1, title + ' 文字重叠、裁切或横向溢出');
    if (value === '0') await fs.writeFile(path.join(output, `architecture-${width}.jpg`), await tab.screenshot({ fullPage: false }));
  }
  await p.locator('.architecture-dialog summary').click();
  await observe();
  assert.equal(await dialog.evaluate(el => el.querySelector('details').open && el.querySelector('dd').getBoundingClientRect().height > 0), true);
  await click('关闭架构流程图');
  await closed();

  // 先检查实际焦点，再向当前获得焦点的控件发键，避免测试主动重新定位。
  for (const [index, direction, target] of [[1, '上一张图', 0], [views.length - 2, '下一张图', views.length - 1]]) {
    await open();
    await select.selectOption(views[index][0]);
    await observe();
    await button(direction).press('Enter');
    await observe();
    assert.equal(await select.evaluate(el => el.selectedIndex), target);
    assert.equal(await button(direction).evaluate(el => el.disabled), true);
    assert.equal(await select.evaluate(focused), true, '翻到边界后仍须聚焦弹窗内的选择框');
    await p.locator(':focus').press('Escape');
    await closed();
  }
  assert.equal(await writes(), beforeWrites, '查看架构流程图不应触发自动保存');
  assert.equal(await stored(), before);
}

export async function runOverviewFlows(browser, { baseUrl, password, width }) {
  const url = new URL(baseUrl);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.protocol === 'http:', '只允许独立本机验收服务');
  assert.ok([390, 1280].includes(width), '验收宽度必须为 390 或 1280');
  const run = `overview-${Date.now()}-${width}`;
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'finance-overview-'));
  const viewport = await browser.capabilities.get('viewport');
  const tabs = [];
  const passed = [];
  let lastSnapshot = '';
  const session = async (kind, suffix = '') => {
    const tab = await browser.tabs.new(); tabs.push(tab);
    await viewport.set({ width, height: 900 });
    const p = tab.playwright;
    const observe = async () => { lastSnapshot = await p.domSnapshot(); return lastSnapshot; };
    const stored = () => p.evaluate(() => {
      if (document.documentElement.dataset.acceptancePage !== 'synthetic-only') throw new Error('不是合成数据验收页面');
      return document.documentElement.dataset.acceptanceStored;
    });
    const button = name => p.getByRole('button', { name, exact: true });
    const click = async name => { await button(name).click(); await observe(); };
    const text = id => p.locator(`section[aria-labelledby="${id}"]`).evaluate(element => element.innerText);
    await tab.goto(`${baseUrl}/?run=${run}${suffix}&case=${kind}`);
    const deadline = Date.now() + 60000;
    while (!(await tab.ax.get()).includes('6位数字密码')) {
      assert.ok(Date.now() < deadline, '应用未在一分钟内显示解锁界面');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    await stored(); await observe();
    const version = await p.evaluate(() => 'v' + document.querySelector('meta[name="app-version"]').content);
    assert.match(version, /^v\d+\.\d+\.\d+$/);
    assert.equal(await p.evaluate(() => document.title), '家庭财务 ' + version);
    assert.equal(await p.locator('.unlock .app-version').innerText(), version);
    await p.getByRole('textbox', { name: '6位数字密码', exact: true }).fill(password);
    await click('打开');
    assert.equal(await p.locator('.app-brand .app-version').innerText(), version);
    return { tab, p, observe, stored, button, click, text };
  };
  const layout = async view => {
    const size = await view.p.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
    assert.equal(size.width, width);
    assert.ok(size.scroll <= width, '总览页面存在横向溢出');
  };
  const chartLayout = async (view, expectMobileScroll, firstOnly = false) => {
    if (firstOnly) {
      assert.equal(await view.p.getByRole('region', { name: '净资产增长来源图' }).count(), 0, '只有期初基线时没有增长');
      assert.match(await view.observe(), /首月收支只计入收支统计/);
    }
    const metrics = await view.p.evaluate(single => (single ? ['现金流趋势图'] : ['现金流趋势图', '净资产增长来源图']).map(label => {
      const region = document.querySelector(`[role="region"][aria-label="${label}"]`);
      const hint = region.closest('section').querySelector('[data-chart-scroll-hint]');
      const legend = region.closest('section').querySelector('.monthly-legend');
      return { label, scroll: region.scrollWidth, width: region.clientWidth, left: region.scrollLeft,
        fixedLegend: !!legend && !region.contains(legend) && legend.scrollWidth <= region.clientWidth,
        hint: getComputedStyle(hint).display !== 'none' };
    }), firstOnly);
    for (const metric of metrics) {
      assert.equal(metric.hint, metric.scroll > metric.width, `${metric.label}滑动提示必须与实际横向空间一致`);
      assert.equal(metric.fixedLegend, true, `${metric.label}的图例须完整显示在横滑区外`);
      assert.ok(Math.abs(metric.scroll - metric.width - metric.left) < 1, `${metric.label}初次展示或切换范围后应露出最新月份`);
      if (width === 390) assert.equal(metric.scroll > metric.width, expectMobileScroll, `${metric.label}手机横向布局不符合记录数量`);
      if (!expectMobileScroll) assert.ok(metric.scroll <= metric.width, `${metric.label}少量记录不应产生横向滚动`);
    }
  };
  const openDeep = async (view, personal = false) => {
    const before = await view.button('展开深度分析').evaluate(element => element.getBoundingClientRect().top + scrollY);
    assert.equal(await view.p.evaluate(() => document.querySelector('#overview-withdrawal-rate') === null), true);
    await view.click('展开深度分析');
    const position = await view.button('收起深度分析').evaluate(element => {
      const button = element.getBoundingClientRect();
      const details = document.querySelector('#overview-deep-analysis').getBoundingClientRect();
      return { buttonTop: button.top + scrollY, buttonBottom: button.bottom + scrollY, detailsTop: details.top + scrollY };
    });
    assert.ok(Math.abs(before - position.buttonTop) < 1, '展开深度分析不得在按钮上方插入内容');
    assert.ok(position.detailsTop >= position.buttonBottom, '详情应从展开按钮下方开始');
    const deep = await view.observe();
    assert.match(deep, /资产结构变化/);
    if (personal) assert.doesNotMatch(deep, /成员归属摘要/);
    else assert.match(deep, /成员归属摘要/);
    await view.click('收起深度分析');
    assert.equal(await view.p.locator('#overview-deep-analysis').count(), 0);
    await view.click('收支分析');
    assert.match(await view.observe(), /固定支出覆盖预估/);
  };
  try {
    const overview = await session('overview');
    const icons = await overview.p.evaluate(() => Array.from(document.head.querySelectorAll('link[rel="apple-touch-icon"]'),
      link => [link.getAttribute('href'), link.getAttribute('sizes')]));
    assert.deepEqual(icons, [['./apple-touch-icon.png', '180x180']]);
    const icon = await fetch(new URL(icons[0][0], url), { redirect: 'error' });
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await icon.arrayBuffer());
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', '主屏幕图标应为 PNG');
    assert.equal(png.toString('ascii', 12, 16), 'IHDR');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [180, 180]);
    passed.push('iPhone 主屏幕图标的相对路径、响应类型与 PNG 尺寸');

    const initialData = JSON.parse(await overview.stored());
    assert.equal(Object.keys(initialData.records).length, 15);
    assert.match(await overview.text('asset-status-title'), /截至 2026年4月末/);
    assert.match(await overview.text('asset-status-title'), /较 2026-02/);
    assert.match(await overview.text('monthly-cashflow-title'), /2026年4月现金流/);
    assert.equal(await overview.p.evaluate(() => document.querySelector('[aria-label="重点家庭目标"]').querySelectorAll('[role="progressbar"]').length), 2);
    assert.equal(await overview.p.getByRole('progressbar', { name: '验收六个月备用金保障进度', exact: true }).evaluate(element => element.getAttribute('aria-valuenow')), '50');
    assert.match(await overview.text('overview-goals-title'), /保障 3\.0／6 个月/);
    assert.match(await overview.text('overview-goals-title'), /金额已达成，保障仍不足/);
    assert.match(await overview.text('overview-goals-title'), /另有 1 个/);
    assert.doesNotMatch(await overview.text('overview-goals-title'), /验收暂缓旅行计划/);
    assert.equal(await overview.p.evaluate(() => document.querySelector('section[aria-labelledby="overview-check-title"] details').open), false);
    assert.match(await overview.text('overview-check-title'), /尚未导出备份/);
    await layout(overview);
    passed.push('历史月份就近展示、跨月比较与变化解释前置', '应急保障主进度、重点目标数量和核对分层');
    const screenshot = path.join(output, `overview-${width}.jpg`);
    await fs.writeFile(screenshot, await overview.tab.screenshot({ fullPage: false }));

    await checkArchitectureDialog(overview, width, output);
    passed.push('架构图可见节点、箭头、分支与源码，首尾翻页焦点、退出及只读浏览');

    await overview.click('目标');
    assert.equal(await overview.p.locator('#overview-withdrawal-rate').count(), 0);
    await overview.click('财务自由');
    await overview.click('查看财务自由估算与情景');
    assert.match(await overview.text('fire-detail-title'), /估算年可提取金额/);
    await overview.click('分析');
    const explanation = await overview.text('overview-change-title');
    assert.match(explanation, /2026-02 → 2026-04/);
    assert.match(explanation, /净资产变化.*1\.20万.*本期结余.*1\.00万.*跨期未拆分.*¥2,000/s);
    assert.match(explanation, /记录不连续.*不能/s);
    await overview.click('核对本期变化');
    assert.equal(await overview.p.getByLabel('查看已有月份').evaluate(input => input.value), '2026-04');
    await overview.click('分析');
    await openDeep(overview);
    let cashText = await overview.text('cashflow-trend-title');
    assert.match(cashText, /最近一期 · 2026-04/);
    for (const [label, value] of [['收入', '3.00万'], ['支出', '2.00万'], ['结余', '1.00万'], ['储蓄率', '33.3%']]) {
      assert.ok(cashText.includes(label) && cashText.includes(value), `缺少最近一期${label}精确信息`);
    }
    assert.match(await overview.observe(), /2025-04—2026-04 · 12 条记录/);
    await chartLayout(overview, true);
    if (width === 390) {
      const region = overview.p.getByRole('region', { name: '现金流趋势图' });
      await region.press('Home'); await overview.observe();
      assert.equal(await region.evaluate(el => el.scrollLeft), 0);
      await region.press('End'); await overview.observe();
      await chartLayout(overview, true);
    }
    await overview.click('全部记录');
    assert.match(await overview.observe(), /2025-01—2026-04 · 15 条记录/);
    assert.match(lastSnapshot, /缺少月份：2026-03/);
    assert.match(await overview.text('growth-trend-title'), /跨期未拆分/);
    await chartLayout(overview, true); await layout(overview);
    await overview.click('最近 12 条记录'); await overview.click('资产趋势');
    assert.equal(await overview.p.evaluate(() => document.querySelector('#overview-deep-analysis') === null), true);
    assert.deepEqual(JSON.parse(await overview.stored()), initialData, '查看与展开总览不能改变财务数据');
    await overview.click('首页');
    await overview.p.locator('section[aria-labelledby="overview-check-title"] details summary').click(); await overview.observe();
    assert.match(await overview.text('overview-check-title'), /最近三条记录余额不变/);
    await overview.click('导出备份');
    await overview.p.locator('#acceptance-download').waitFor({ state: 'visible', timeoutMs: 10000 });
    const exported = JSON.parse(await overview.p.evaluate(() => document.documentElement.dataset.acceptanceDownload));
    assert.deepEqual(exported.records, initialData.records, '核对区的备份入口复用完整数据导出');
    passed.push('深度分析只向下展开、最近一期金额摘要、12条与全部范围', '多月图表内部滑动与明确提示、就近备份入口');

    const resumed = await session('investor', '-resume');
    await resumed.click('月结');
    const resumeMonth = resumed.p.getByLabel('查看已有月份');
    await resumeMonth.selectOption('2026-11'); await resumed.observe();
    await resumed.click('重新编辑'); await resumed.click('确认重新编辑');
    const resumeFlow = resumed.p.locator('#closing-investment-stock');
    await resumeFlow.fill('300'); await resumeFlow.press('Tab'); await resumed.observe();
    await resumed.p.locator('.saved-text').waitFor({ state: 'attached', timeoutMs: 10000 });
    const resumeBook = JSON.parse(await resumed.stored());
    assert.equal(resumeBook.monthStatus['2026-11'], 'draft');
    assert.equal(resumeBook.monthStatus['2026-12'], 'closed');
    await resumed.click('首页'); await resumed.click('月结');
    assert.equal(await resumeMonth.evaluate(input => input.value), '2026-11', '月结应优先继续尚未重结的历史月份');
    assert.equal(await resumeFlow.evaluate(input => input.value), '300');
    await layout(resumed);
    passed.push('重开历史月并修改净投入后，从首页返回月结优先续编');

    const investor = await session('investor');
    const initialInvestment = JSON.parse(await investor.stored());
    assert.match(await investor.text('overview-goals-title'), /99\.9%[\s\S]*还差 ¥1/);
    assert.match(await investor.text('home-invest-title'), /投资余额[\s\S]*3,000,000[\s\S]*投资损益[\s\S]*-¥300[\s\S]*净投入[\s\S]*-¥150/);
    assert.equal(await investor.p.locator('#asset-status-title').innerText(), '净资产');
    await investor.click('总览金额切换为万元');
    assert.match(await investor.text('asset-status-title'), /-¥450/);
    await investor.click(/^金融资产/);
    assert.match(await investor.text('investment-result'), /净投入合计[\s\S]*-¥150[\s\S]*投资损益[\s\S]*-¥300/);
    assert.match(await investor.text('investment-allocation'), /股票[\s\S]*60\.0%/);
    assert.match(await investor.text('investment-contribution'), /合成股票[\s\S]*-¥450[\s\S]*合成债券[\s\S]*\+¥150/);
    assert.match(await investor.text('investment-result'), /可算 1\/12 月/);
    assert.equal(await investor.p.locator('#portfolio-details').evaluate(el => el.open), false);
    await investor.click('净投入');
    assert.match(await investor.text('portfolio-history'), /2026-12 · 净投入[\s\S]*-¥150/);
    await investor.click('2026-11 净投入 资料不足');
    assert.match(await investor.text('portfolio-history'), /2026-11 · 净投入[\s\S]*资料不足/);
    assert.match(await investor.text('portfolio-history'), /2 户未填净投入/);
    assert.match(await investor.text('investment-contribution'), /2026-11/);
    assert.equal(await investor.p.getByLabel('核对月份').evaluate(el => el.value), '2026-12');
    assert.ok(await investor.p.locator('.portfolio-bars').evaluate(el => el.children.length === 12 && Array.from(el.children).every(item => item.offsetWidth >= 44)));
    await investor.click('投资损益');
    await fs.writeFile(path.join(output, `investor-${width}.jpg`), await investor.tab.screenshot({ fullPage: true }));
    await layout(investor);
    await investor.p.getByLabel('核对月份').selectOption('2026-11'); await investor.observe();
    assert.match(await investor.text('investment-result'), /缺少相邻两个月/);
    assert.match(await investor.text('investment-allocation'), /未分类[\s\S]*100\.0%/);
    await investor.click('资产趋势');
    assert.match(await investor.text('trend-title'), /2026-11.*2026-11/);
    await investor.click('查看账户明细');
    assert.equal(await investor.p.getByLabel('查看已有月份').evaluate(input => input.value), '2026-11');
    await investor.click('返回分析');
    assert.equal(await investor.p.getByLabel('核对月份').evaluate(input => input.value), '2026-11');
    await investor.click('回到最新'); await investor.click('投资表现');
    await investor.click('设置目标比例');
    await investor.p.getByLabel('股票目标比例').fill('50'); await investor.observe();
    assert.match(lastSnapshot, /合计 50%，未应用/);
    assert.match(await investor.p.locator('.save-label').innerText(), /比例未应用/);
    assert.deepEqual(JSON.parse(await investor.stored()), initialInvestment);
    await investor.p.getByLabel('债券目标比例').fill('50'); await investor.observe();
    await investor.p.locator('.saved-text').waitFor({ state: 'attached', timeoutMs: 10000 });
    assert.deepEqual(JSON.parse(await investor.stored()).investmentTargets, { stock: 50, index: 0, bond: 50, gold: 0, other: 0 });
    assert.match(await investor.text('investment-allocation'), /偏离 \+10\.0 个百分点/);
    assert.match(await investor.text('investment-allocation'), /目标金额 ¥1,500,000[\s\S]*差额 \+¥300,000[\s\S]*差额 -¥300,000/);
    await investor.click('配置偏离');
    assert.match(await investor.text('portfolio-history'), /股票配置偏离[\s\S]*\+10\.0 个百分点/);
    await investor.click('目标'); await investor.click('财务自由');
    assert.match(await investor.observe(), /100\.0%[\s\S]*扣除专项资金后[\s\S]*66\.7%/);
    assert.deepEqual(JSON.parse(await investor.stored()).records, initialInvestment.records);
    await investor.click('查看财务自由估算与情景');
    assert.match(await investor.text('fire-detail-title'), /自动保存/);
    assert.match(await investor.text('fire-detail-title'), /已达成/);
    const fireWrites = () => investor.p.evaluate(() => document.documentElement.dataset.acceptanceWrites);
    const beforeBasisChange = await fireWrites();
    await investor.click('扣除专项资金后');
    assert.match(await investor.p.locator('main').innerText(), /财务自由进度\s*66\.7%/);
    const reservedDetail = await investor.text('fire-detail-title');
    assert.match(reservedDetail, /情景推演[\s\S]*扣除专项资金后 ¥2,000,000/);
    assert.doesNotMatch(reservedDetail, /已达成|已覆盖目标/);
    assert.equal(await fireWrites(), beforeBasisChange, '切换推演本金不应写入账本');
    await investor.click('收起财务自由估算');
    await layout(investor);
    await fs.writeFile(path.join(output, `reserved-${width}.jpg`), await investor.tab.screenshot({ fullPage: false }));
    await investor.click('首页');
    assert.equal(await investor.button('总览金额切换为元').isVisible(), true);
    await investor.click('月结'); await investor.click('重新编辑'); await investor.click('确认重新编辑');
    const contribution = investor.p.locator('#closing-investment-stock');
    await contribution.fill('1.234'); await contribution.press('Tab'); await investor.observe();
    await investor.click('结账检查');
    assert.match(await investor.p.getByRole('dialog').innerText(), /净投入尚未确认/);
    assert.equal(await investor.button('确认结账').isEnabled(), false);
    await investor.click('返回并定位');
    assert.equal(await investor.p.evaluate(() => document.activeElement.id), 'closing-investment-stock');
    await contribution.fill('0'); await contribution.press('Enter'); await investor.observe();
    await investor.click('结账检查'); await investor.click('确认结账');
    await investor.p.locator('.saved-text').waitFor({ state: 'attached', timeoutMs: 10000 });
    const reclosed = JSON.parse(await investor.stored());
    assert.deepEqual(reclosed.monthMeta['2026-12'].investmentClasses, initialInvestment.monthMeta['2026-12'].investmentClasses);
    assert.equal(reclosed.monthMeta['2026-12'].investmentFlows.stock, 0);
    assert.equal(reclosed.monthMeta['2026-12'].pendingInvestmentDrafts, undefined);
    await investor.click('分析');
    await investor.p.getByLabel('核对月份').selectOption('2026-11'); await investor.observe();
    await investor.p.getByLabel('选择补录投资账户').selectOption('bond');
    await investor.click('补录净投入');
    assert.match(await investor.p.getByRole('dialog').innerText(), /合成债券/);
    await investor.click('取消');
    assert.deepEqual(JSON.parse(await investor.stored()), reclosed, '取消补录不重开历史月份');
    await investor.click('返回分析'); await investor.p.getByLabel('选择补录投资账户').selectOption('bond');
    await investor.click('补录净投入'); await investor.click('确认重新编辑');
    assert.equal(await investor.p.evaluate(() => document.activeElement.id), 'closing-investment-bond');
    passed.push('投资趋势与贡献、明细折叠、缺项补录定位和取消保护');
    passed.push('净投入草稿阻断、定位、重结快照与明确零值', '小额变化、未达标与真实净投入', '历史截止月、分类快照、明细返回与目标权重校验', '全额与专项扣除进度并排、单位偏好独立于账本');

    const review = await session('review');
    assert.equal(await review.p.evaluate(() => (document.body.innerText.match(/历史调整后需要复核/g) || []).length), 1, '历史复核提醒不得在总览重复堆叠');
    assert.match(await review.text('overview-check-title'), /目标关联账户已不存在/);
    assert.equal(await review.p.locator('section[aria-labelledby="overview-check-title"] details').count(), 0, '没有普通待办时不显示空折叠区');
    assert.equal(await review.button('导出备份').isVisible(), true);
    await review.click('检查目标来源');
    assert.match(await review.observe(), /验收失效来源目标/);
    // 覆盖解锁后 150ms 内快速进入目标页时的延迟回顶。
    await new Promise(resolve => setTimeout(resolve, 180));
    const target = review.p.getByRole('region', { name: '验收失效来源目标' });
    assert.ok(await target.evaluate(card => {
      const rect = card.getBoundingClientRect();
      return document.activeElement === card && rect.top >= 0 && rect.top < innerHeight;
    }), '应直接定位并聚焦异常目标');
    await review.click('编辑资金来源');
    assert.equal(await review.p.evaluate(() => document.activeElement.getAttribute('aria-label')), '解除已删除资金来源 review_deleted_source');
    await review.click('取消');
    const original = await review.stored();
    await review.click('编辑 验收六个月备用金');
    const goalName = review.p.locator('#goal-name');
    await goalName.fill('未提交的目标名称');
    await review.click('更多');
    await review.p.getByRole('menuitem', { name: '账户管理', exact: true }).click();
    assert.match(await review.observe(), /目标草稿尚未提交/);
    await review.click('目标');
    assert.equal(await goalName.evaluate(el => el.value), '未提交的目标名称');
    assert.equal(await review.stored(), original, '跨页保留表单但不提前写入目标');
    await review.click('编辑 验收六个月备用金');
    assert.equal(await goalName.evaluate(el => el.value), '未提交的目标名称');
    await review.click('编辑 验收关联目标当前计划');
    await review.click('继续编辑');
    assert.equal(await goalName.evaluate(el => el.value), '未提交的目标名称');
    await review.click('编辑 验收关联目标当前计划');
    await review.click('放弃并切换');
    assert.equal(await goalName.evaluate(el => el.value), '验收关联目标当前计划');
    await review.click('取消');
    assert.equal(await review.stored(), original, '切换目标不应把表单草稿写入账本');
    passed.push('目标异常定位、同目标保留编辑及切换保护', '跨页保留未提交的目标草稿');
    await review.click('首页'); await review.click('去复核结账');
    assert.equal(await review.p.getByLabel('查看已有月份').evaluate(input => input.value), '2026-02');
    await review.click('分析'); await review.click('查看账户明细');
    assert.equal(await review.p.getByLabel('查看已有月份').evaluate(input => input.value), '2026-01', '分析应定位到最新已复核月份');
    await review.click('首页'); await review.click('查看最近记录与预览');
    assert.equal(await review.p.getByLabel('查看已有月份').evaluate(input => input.value), '2026-03');
    await review.click('分析'); await openDeep(review, true);
    await chartLayout(review, false, true); await layout(review);
    passed.push('关键核对默认可见、复核与本期入口正确分流', '单条正式记录图表自适应手机、不显示多余滑动提示');

    const beforeBrowsing = await overview.stored();
    await overview.click('总览金额切换为万元');
    assert.match(await overview.text('asset-status-title'), /35\.80万/);
    await overview.click('总览金额切换为元');
    assert.match(await overview.text('asset-status-title'), /358,000/);
    await overview.click('分析');
    await overview.click('负债');
    assert.equal(await overview.button('负债').evaluate(button => button.getAttribute('aria-pressed')), 'false');
    await overview.click(/^投资\s*\d/);
    assert.match(await overview.text('allocation-title'), /老公 · 验收长期投资/);
    assert.match(await overview.text('allocation-title'), /老婆 · 验收稳健投资/);
    await overview.click('返回');
    await overview.click('年度复盘');
    await overview.p.getByLabel('查看汇总年份').selectOption('2025');
    assert.match(await overview.observe(), /增长拆解 · 2025年全年/);
    await layout(overview);
    await overview.click('首页'); await overview.click('账户管理');
    const search = overview.p.getByLabel('搜索账户或成员');
    await search.fill('老婆');
    assert.match(await overview.observe(), /验收稳健投资/);
    assert.doesNotMatch(lastSnapshot, /验收长期投资/);
    await search.fill('没有这个账户');
    assert.match(await overview.observe(), /没有匹配/);
    await overview.click('清除搜索');
    assert.match(lastSnapshot, /验收长期投资/);
    assert.equal(await overview.stored(), beforeBrowsing, '切换单位、图表、年份和搜索不能修改账本');
    passed.push('总览金额与图例切换、资产下钻、年度切换与账户搜索');

    await overview.click('月结');
    await overview.click('新建月份');
    if (width === 390) assert.ok(await overview.p.evaluate(() => {
      const amount = document.querySelector('[data-closing-account-id="overview_fund"]').getBoundingClientRect();
      return amount.top >= 0 && amount.bottom < document.querySelector('.app-nav').getBoundingClientRect().top;
    }), '新建月份后首个金额框不应被底栏遮挡');
    const focusAccount = () => overview.p.evaluate(() => document.activeElement.getAttribute('data-closing-account-id'));
    await overview.click('定位待处理');
    assert.equal(await focusAccount(), 'overview_fund');
    const fund = overview.p.locator('[data-closing-account-id="overview_fund"]');
    await fund.fill(''); await fund.press('Tab'); await overview.observe();
    assert.equal(await overview.p.locator('.save-label .saved-text').innerText(), '草稿已保存');
    await overview.click('结账检查');
    const blockedText = await overview.p.getByRole('dialog').innerText();
    assert.match(blockedText, /验收长期投资」金额待填写/);
    assert.equal(blockedText.split('验收长期投资').length - 1, 1, '缺项不应同时作为沿用的零余额列出');
    assert.equal(await overview.p.getByLabel('无净投入 老公 验收长期投资').count(), 0, '余额空白时不能批量填零');
    assert.equal(await overview.p.getByLabel('无净投入 老婆 验收稳健投资').count(), 1, '其他余额有效的账户仍可单独处理');
    assert.equal(await overview.button('确认结账').isEnabled(), false);
    await overview.click('返回并定位');
    await overview.click('恢复原值');
    assert.equal(await fund.evaluate(el => el.value), '184000');
    passed.push('空白金额草稿、单次阻断提示与恢复原值');
    await fund.fill('-'); await fund.press('Enter'); await overview.observe();
    assert.equal(await focusAccount(), 'overview_fund');
    assert.equal(await fund.evaluate(element => element.getAttribute('aria-invalid')), 'true');
    await overview.click('结账检查');
    assert.equal(await overview.button('确认结账').isEnabled(), false);
    await overview.click('返回并定位');
    await fund.fill('-100.5'); await fund.press('Enter'); await overview.observe();
    assert.equal(await focusAccount(), 'overview_income');
    await overview.p.locator('[data-closing-account-id="overview_income"]').press('Enter');
    await overview.observe();
    assert.equal(await focusAccount(), 'overview_bond', '跨成员时应先显示下一组，再聚焦金额');
    const entered = JSON.parse(await overview.stored());
    assert.equal(entered.records['2026-05'].overview_fund, -100.5);
    assert.notEqual(entered.monthStatus['2026-05'], 'closed');
    assert.ok(!entered.monthMeta['2026-05'].reviewedFlowIds?.includes('overview_income'), '跳过初始值不能算作核对');
    await layout(overview);
    passed.push('待填定位、非法输入不跳转、负小数保存、Enter 跨成员且不隐式结账');
    for (const tab of tabs) {
      const errors = await tab.dev.logs({ levels: ['error'], limit: 100 });
      assert.equal(errors.length, 0, JSON.stringify(errors));
    }
    return { width, passed, screenshot };
  } catch (error) {
    try { lastSnapshot = await tabs[tabs.length - 1]?.playwright.domSnapshot(); } catch {}
    throw new Error(`${error.message}\n验收页面状态：\n${lastSnapshot}`, { cause: error });
  } finally {
    await viewport.reset();
    for (const tab of tabs.reverse()) await tab.close();
  }
}
