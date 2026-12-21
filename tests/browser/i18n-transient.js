async page => {
  const preview = new URL('/?lang=en', page.url()).href;
  await page.goto(preview);
  const settingsModule = await page.evaluate(() => performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname.endsWith('/client/settings.tsx'))?.name);
  const adapters = /(settings-store|host-ui)[.]tsx/;
  const results = [];
  const check = (value, message) => { if (!value) throw new Error(message); };
  const button = name => page.getByRole('button', {name, exact: true});
  const observe = async (name, run) => {
    try { await run(); results.push({name, status: 'passed'}); }
    catch (error) { results.push({name, status: 'failed', message: String(error.message || error)}); }
  };
  const openHarness = async file => {
    const fixture = new URL('../tests/browser/fixtures/' + file, settingsModule).href;
    const harness = new URL('/i18n-transient-' + file + '.html', preview).href;
    await page.route(adapters, route => route.fulfill({contentType: 'text/javascript', body: 'export * from ' + JSON.stringify(fixture)}));
    await page.route(harness, route => route.fulfill({contentType: 'text/html', body: '<meta charset="utf-8"><div id="root"></div><script type="module">import {host} from ' + JSON.stringify(fixture) + ';window.host=host;</script>'}));
    await page.goto(harness);
    await page.waitForFunction(() => !!window.host);
    return async () => { await page.unroute(adapters); await page.unroute(harness); };
  };
  const switchLanguage = async locale => page.evaluate(locale => window.host.setLanguage(locale), locale);
  let cleanup = await openHarness('i18n-errors-host.jsx');
  try {
    await observe('动作库：已知校验提示跟随中英双向切换且保留草稿', async () => {
      for (const locale of ['en', 'zh-CN']) {
        await page.evaluate(locale => window.host.open('library-save', locale, '取消'), locale);
        await button(locale === 'en' ? 'New action' : '新建动作').click();
        await page.getByRole('textbox', {name: locale === 'en' ? 'Prompt text' : '提示内容', exact: true}).fill('user draft 取消 Cancel');
        await button(locale === 'en' ? 'Save action' : '保存动作').click();
        await page.getByRole('alert').waitFor();
        check(await page.getByRole('alert').textContent() === (locale === 'en' ? 'Enter an action name' : '请填写动作名称'), 'initial validation');
        await switchLanguage(locale === 'en' ? 'zh-CN' : 'en');
        await button(locale === 'en' ? '保存动作' : 'Save action').waitFor();
        check(await page.getByRole('alert').textContent() === (locale === 'en' ? '请填写动作名称' : 'Enter an action name'), 'validation froze in initial language');
        check(await page.getByRole('textbox', {name: locale === 'en' ? '提示内容' : 'Prompt text', exact: true}).inputValue() === 'user draft 取消 Cancel', 'draft changed');
      }
    });
    await observe('动作库：远端单行及多行同名错误在切换语言后仍为原文', async () => {
      for (const raw of ['取消', 'Cancel', 'provider details\n取消']) {
        await page.evaluate(raw => window.host.open('library-save', 'en', raw), raw);
        await button('New action').click();
        await page.getByRole('textbox', {name: 'Action name', exact: true}).fill('test');
        await page.getByRole('textbox', {name: 'Prompt text', exact: true}).fill('test');
        await button('Save action').click();
        await page.getByRole('alert').waitFor();
        await switchLanguage('zh-CN');
        await button('保存动作').waitFor();
        const footer = page.getByTestId('rule-editor-footer');
        check(await footer.getByRole('alert').textContent() === raw.split('\n')[0], 'summary lost first untranslated error line');
        check(await page.getByTestId('rule-editor-error-details').textContent() === raw, 'raw library error changed');
      }
    });
    await observe('Webhook：插件成功诊断在中英双向切换时更新', async () => {
      const zh = '测试通知已送达（HTTP 200，耗时 42 ms）';
      const en = 'Test notification delivered (HTTP 200, 42 ms)';
      for (const locale of ['en', 'zh-CN']) {
        await page.evaluate(locale => window.host.open('webhook-success', locale, ''), locale);
        await button(locale === 'en' ? 'Send test notification' : '发送测试通知').click();
        await page.getByText(locale === 'en' ? en : zh, {exact: true}).waitFor();
        await switchLanguage(locale === 'en' ? 'zh-CN' : 'en');
        await button(locale === 'en' ? '发送测试通知' : 'Send test notification').waitFor();
        check(await page.getByText(locale === 'en' ? zh : en, {exact: true}).count() === 1, 'webhook diagnostic froze in initial language');
      }
    });
    await observe('Webhook：RPC异常在中英双向切换时保持原文', async () => {
      for (const locale of ['en', 'zh-CN']) {
        const raw = locale === 'en' ? '取消' : 'Cancel';
        await page.evaluate(({locale, raw}) => window.host.open('webhook', locale, raw), {locale, raw});
        await button(locale === 'en' ? 'Send test notification' : '发送测试通知').click();
        await page.getByRole('alert').waitFor();
        await switchLanguage(locale === 'en' ? 'zh-CN' : 'en');
        await button(locale === 'en' ? '发送测试通知' : 'Send test notification').waitFor();
        check(await page.getByRole('alert').textContent() === raw, 'raw webhook error changed');
      }
    });
    await observe('事件表单：默认时机标签与说明跟随语言，草稿保留原文', async () => {
      await page.evaluate(() => window.host.open('event-form', 'en', ''));
      await page.getByRole('textbox', {name: 'Rule name', exact: true}).waitFor();
      await button('Rule ID and notes').click();
      await page.getByRole('textbox', {name: 'Rule ID', exact: true}).waitFor();
      await page.getByRole('checkbox', {name: 'All providers (*)', exact: true}).waitFor();
      await page.getByRole('textbox', {name: 'Custom session provider', exact: true}).waitFor();
      check(await page.getByRole('button', {name: /^Trigger event:/}).count() === 1, 'default timing label untranslated');
      check(!(await page.locator('body').innerText()).includes('实时轮次成功结束。'), 'timing description untranslated');
      await button('Edit parameters').click();
      check(await page.getByRole('textbox', {name: 'Note text', exact: true}).inputValue() === '取消', 'initial raw note');
      await switchLanguage('zh-CN');
      await page.getByRole('textbox', {name: '规则标识', exact: true}).waitFor();
      await page.getByRole('checkbox', {name: '全部引擎 (*)', exact: true}).waitFor();
      await page.getByRole('textbox', {name: '自定义会话引擎', exact: true}).waitFor();
      check((await page.locator('body').innerText()).includes('实时轮次成功结束。'), 'Chinese timing description missing');
      await switchLanguage('en');
      await page.getByRole('textbox', {name: 'Rule ID', exact: true}).waitFor();
      check(await page.getByRole('textbox', {name: 'Note text', exact: true}).inputValue() === '取消', 'raw note draft changed');
    });
    await observe('事件表单：本地条件与整体校验中英双向更新', async () => {
      for (const locale of ['en', 'zh-CN']) {
        await page.evaluate(locale => window.host.open('event-form', locale, ''), locale);
        await page.getByRole('textbox', {name: locale === 'en' ? 'Rule name' : '规则名称', exact: true}).waitFor();
        const text = await page.locator('body').innerText();
        check(text.includes(locale === 'en' ? 'Invalid regular expression' : '正则表达式无效'), 'condition validation untranslated');
        check(text.includes(locale === 'en' ? 'Enter a session provider scope (* means all providers).' : '请填写会话引擎范围（填写 * 表示全部）。'), 'form validation untranslated');
        await switchLanguage(locale === 'en' ? 'zh-CN' : 'en');
        await page.getByRole('textbox', {name: locale === 'en' ? '规则名称' : 'Rule name', exact: true}).waitFor();
        check((await page.locator('body').innerText()).includes(locale === 'en' ? '正则表达式无效' : 'Invalid regular expression'), 'condition did not update');
      }
    });
  } finally { await cleanup(); }
  cleanup = await openHarness('status-host.jsx');
  try {
    await observe('恢复面板：inspect/retry空错误fallback跟随双向切换，远端同名错误保留', async () => {
      let sequence = 0;
      for (const locale of ['en', 'zh-CN']) for (const kind of ['inspect', 'retry', 'raw']) {
        const id = 'transient-' + (++sequence);
        await page.evaluate(({id, locale}) => { window.host.requests.length = 0; window.host.open(id, locale); }, {id, locale});
        await page.waitForFunction(() => window.host.requests.length === 1);
        await page.evaluate(id => window.host.requests[0].resolve({agentId: id, incidentId: '', phase: 'idle', reason: '', updatedAt: 1}), id);
        await button(locale === 'en' ? 'Inspect status' : '检查状态').waitFor();
        const inspect = kind === 'inspect';
        await button(locale === 'en' ? (inspect ? 'Inspect status' : 'Retry recovery') : (inspect ? '检查状态' : '重试恢复')).click();
        await page.waitForFunction(() => window.host.requests.length === 2);
        const raw = kind === 'raw' ? (locale === 'en' ? '取消' : 'Cancel') : '';
        await page.evaluate(raw => window.host.requests[1].reject(new Error(raw)), raw);
        await page.getByRole('alert').waitFor();
        await switchLanguage(locale === 'en' ? 'zh-CN' : 'en');
        await button(locale === 'en' ? '检查状态' : 'Inspect status').waitFor();
        const expected = raw || (locale === 'en' ? (inspect ? '无法读取恢复状态' : '操作失败') : (inspect ? 'Could not load recovery status' : 'Operation failed'));
        check(await page.getByRole('alert').textContent() === expected, 'action fallback or raw error changed incorrectly: ' + await page.getByRole('alert').textContent());
      }
    });
  } finally { await cleanup(); await page.goto(preview); }
  return results;
}
