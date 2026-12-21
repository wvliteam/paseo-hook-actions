async page => {
  const preview = new URL('/?lang=en', page.url()).href;
  await page.goto(preview);
  const settingsModule = await page.evaluate(() => performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname.endsWith('/client/settings.tsx'))?.name);
  const adapters = /(settings-store|host-ui)[.]tsx/;
  const results = [];
  const check = (value, message) => { if (!value) throw new Error(message); };
  const button = name => page.getByRole('button', {name, exact: true});
  const observe = async (name, run) => {
    try { const evidence = await run(); results.push({name, status: 'passed', ...(evidence ? {evidence} : {})}); }
    catch (error) { results.push({name, status: 'failed', message: String(error.message || error)}); }
  };
  const openHarness = async file => {
    const fixture = new URL('../tests/browser/fixtures/' + file, settingsModule).href;
    const harness = new URL('/audit-round5-' + file + '.html', preview).href;
    await page.route(adapters, route => route.fulfill({contentType: 'text/javascript', body: 'export * from ' + JSON.stringify(fixture)}));
    await page.route(harness, route => route.fulfill({contentType: 'text/html', body: '<meta charset="utf-8"><div id="root"></div><script type="module">import {host} from ' + JSON.stringify(fixture) + ';window.host=host;</script>'}));
    await page.goto(harness);
    await page.waitForFunction(() => !!window.host);
    return async () => { await page.unroute(adapters); await page.unroute(harness); };
  };
  const switchLanguage = async locale => page.evaluate(locale => window.host.setLanguage(locale), locale);
  let cleanup = await openHarness('i18n-errors-host.jsx');
  try {
    for (const kind of ['revision', 'save-false-raw', 'non-error']) {
      await observe('动作库相邻分支：' + kind + ' 在保留状态时双向更新', async () => {
        const raw = 'provider details\n取消';
        await page.evaluate(({kind, raw}) => {
          window.host.open(kind === 'save-false-raw' ? 'library-save-message' : 'library-save', 'en', raw);
          if (kind === 'non-error') window.host.library.save = async () => { throw 42; };
        }, {kind, raw});
        await button('New action').click();
        await page.getByRole('textbox', {name: 'Action name', exact: true}).fill('取消');
        await page.getByRole('textbox', {name: 'Prompt text', exact: true}).fill('Cancel {{text}}');
        if (kind === 'revision') await page.evaluate(() => { window.host.library.revision = '2'; });
        await button('Save action').click();
        await page.getByRole('alert').waitFor();
        const messages = [];
        const footer = page.getByTestId('rule-editor-footer');
        for (const locale of ['en', 'zh-CN', 'en']) {
          await switchLanguage(locale);
          await button(locale === 'en' ? 'Save action' : '保存动作').waitFor();
          const summary = await footer.getByRole('alert').textContent();
          const actual = await page.getByTestId('rule-editor-error-details').textContent();
          messages.push({locale, actual});
          const expected = kind === 'revision' ? (locale === 'en' ? 'The action list changed. Reopen this action before saving.' : '动作列表已更新，请重新打开此动作后再保存。')
            : kind === 'save-false-raw' ? (locale === 'en' ? 'Could not save the action. Check the message and try again.' : '动作保存失败，请查看提示后重试。') + '\n' + raw
            : locale === 'en' ? 'Could not save the action' : '动作保存失败';
          check(summary === expected.split('\n')[0], 'unexpected alert summary: ' + JSON.stringify({summary, expected: expected.split('\n')[0]}));
          check(actual === expected, 'unexpected alert: ' + JSON.stringify({actual, expected}));
          check(await page.getByRole('textbox', {name: locale === 'en' ? 'Action name' : '动作名称', exact: true}).inputValue() === '取消', 'raw name draft changed');
        }
        return messages;
      });
    }
    await observe('TimingPicker 显式 label 原文及默认说明按来源区分', async () => {
      await page.evaluate(() => {
        window.host.open('event-form', 'en', '');
        const scene = window.host.scene, children = scene.props.children;
        window.host.scene = {...scene, props: {...scene.props, children: [{...children[0], props: {...children[0].props, label: '取消'}}, children[1]]}};
        window.host.setLanguage('en');
      });
      const messages = [];
      for (const locale of ['en', 'zh-CN', 'en']) {
        await switchLanguage(locale);
        await page.getByRole('textbox', {name: locale === 'en' ? 'Rule name' : '规则名称', exact: true}).waitFor();
        check(await page.getByRole('button', {name: /^取消: /}).count() === 1, 'explicit label was rewritten');
        const chineseDescription = (await page.locator('body').innerText()).includes('实时轮次成功结束。');
        check(chineseDescription === (locale === 'zh-CN'), 'description did not use active language');
        messages.push({locale, explicitLabel: '取消', chineseDescription});
      }
      return messages;
    });
  } finally { await cleanup(); }
  cleanup = await openHarness('status-host.jsx');
  try {
    await observe('恢复面板相邻分支：首次读取、cancel、release 的空错误及原文边界', async () => {
      const messages = []; let sequence = 0;
      for (const locale of ['en', 'zh-CN']) for (const kind of ['query', 'cancel', 'release', 'release-raw']) {
        const id = 'boundary-' + (++sequence);
        await page.evaluate(({id, locale}) => { window.host.requests.length = 0; window.host.open(id, locale); }, {id, locale});
        await page.waitForFunction(() => window.host.requests.length === 1);
        if (kind === 'query') await page.evaluate(() => window.host.requests[0].reject(new Error('')));
        else {
          await page.evaluate(id => window.host.requests[0].resolve({agentId: id, incidentId: 'incident', phase: 'awaiting_permission', workflowId: 'work', workflowKind: 'recovery', reason: '取消', updatedAt: 1}), id);
          await button(locale === 'en' ? 'Inspect status' : '检查状态').waitFor();
          const isCancel = kind === 'cancel';
          await button(locale === 'en' ? (isCancel ? 'Cancel automatic continuation' : 'Inspect and release workflow') : (isCancel ? '取消自动续执行' : '核对并解除占用')).click();
          await page.waitForFunction(() => window.host.requests.length === 2);
          await page.evaluate(raw => window.host.requests[1].reject(new Error(raw)), kind === 'release-raw' ? '取消' : '');
        }
        await page.getByRole('alert').waitFor();
        const next = locale === 'en' ? 'zh-CN' : 'en';
        await switchLanguage(next);
        await button(next === 'en' ? 'Inspect status' : '检查状态').waitFor();
        const expected = kind === 'release-raw' ? '取消' : kind === 'query' ? (next === 'en' ? 'Could not load recovery status' : '无法读取恢复状态') : next === 'en' ? 'Operation failed' : '操作失败';
        const actual = await page.getByRole('alert').textContent();
        check(actual === expected, 'unexpected action/query message: ' + JSON.stringify({kind, actual, expected}));
        messages.push({locale, next, kind, actual});
      }
      return messages;
    });
  } finally { await cleanup(); await page.goto(preview); }
  return results;
}
