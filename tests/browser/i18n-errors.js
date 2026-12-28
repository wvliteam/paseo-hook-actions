async page => {
  const preview = new URL('/?lang=en', page.url()).href;
  await page.goto(preview);
  const settingsModule = await page.evaluate(() => performance.getEntriesByType('resource').find(entry=>new URL(entry.name).pathname.endsWith('/client/settings.tsx'))?.name);
  const fixture = new URL('../tests/browser/fixtures/i18n-errors-host.jsx',settingsModule).href;
  const harness = new URL('/i18n-errors-test.html',preview).href;
  const adapters = /(settings-store|host-ui)[.]tsx/;
  const results = [];
  const check = (value,message) => { if(!value) throw new Error(message); };
  const button = name => page.getByRole('button',{name,exact:true});
  const observe = async (name,run) => {
    try { await run(); results.push({name,status:'passed'}); }
    catch(error) { results.push({name,status:'failed',message:String(error.message||error)}); }
  };
  await page.route(adapters,route=>route.fulfill({contentType:'text/javascript',body:'export * from '+JSON.stringify(fixture)}));
  await page.route(harness,route=>route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><div id="root"></div><script type="module">import {host} from '+JSON.stringify(fixture)+';window.host=host;</script>'}));
  try {
    await page.goto(harness);
    await page.waitForFunction(()=>!!window.host);
    await observe('settings-save: 规则写入错误只显示本地化指导而不展示底层细节',async()=>{
      const raw='EACCES: permission denied /tmp/hook-actions-fixture/recovery.json requestType=plugin.rpc.invoke.request';
      for(const locale of ['en','zh-CN']) {
        await page.evaluate(({locale,raw})=>window.host.open('settings-save',locale,raw),{locale,raw});
        const message = locale==='en'?'Failed to save rules. Try again.':'规则保存失败，请重试。';
        await page.getByRole('alert').filter({hasText:message}).waitFor();
        check(!(await page.locator('body').textContent()).includes(raw),'raw settings write error visible');
      }
    });
    for(const kind of ['library-load','timeline-recovery','timeline-hook']) {
      await observe(kind+': 中英双向、单行和多行远端/历史字符串原文保留',async()=>{
        for(const locale of ['en','zh-CN']) for(const raw of ['取消','provider details\n取消','Cancel','provider details\nCancel']) {
          await page.evaluate(({kind,locale,raw})=>window.host.open(kind,locale,raw),{kind,locale,raw});
          await page.waitForFunction(raw=>document.body.textContent.includes(raw),raw);
          if(kind==='library-load') check(await page.getByRole('alert').textContent()===raw,'error changed for '+kind);
          else check((await page.getByText(raw,{exact:true}).allTextContents()).every(value=>value===raw),'timeline text changed');
        }
      });
    }
    for(const kind of ['library-save','library-save-message']) {
      await observe(kind+': 异常和保存错误不被通用页脚二次翻译',async()=>{
        for(const locale of ['en','zh-CN']) {
          const raw=locale==='en'?'取消':'Cancel';
          await page.evaluate(({kind,locale,raw})=>window.host.open(kind,locale,raw),{kind,locale,raw});
          await button(locale==='en'?'New action':'新建动作').click();
          await page.getByRole('textbox',{name:locale==='en'?'Action name':'动作名称',exact:true}).fill('test');
          await page.getByRole('textbox',{name:locale==='en'?'Prompt text':'提示内容',exact:true}).fill('test');
          await button(locale==='en'?'Save action':'保存动作').click();
          await page.getByRole('alert').waitFor();
          const details = await page.getByTestId('rule-editor-error-details').textContent();
          check(details.endsWith(raw),'save error changed: '+details);
        }
      });
    }
    await observe('webhook: RPC抛错保持原文，发送按钮仍按语言翻译',async()=>{
      for(const locale of ['en','zh-CN']) {
        const raw=locale==='en'?'取消':'Cancel';
        await page.evaluate(({locale,raw})=>window.host.open('webhook',locale,raw),{locale,raw});
        await button(locale==='en'?'Send test notification':'发送测试通知').click();
        await page.getByRole('alert').waitFor();
        check(await page.getByRole('alert').textContent()===raw,'webhook RPC exception changed');
      }
    });
    await observe('固定本地校验消息仍按语言显示',async()=>{
      await page.evaluate(()=>window.host.open('library-save','en','取消'));
      await button('New action').click();
      await button('Save action').click();
      await page.getByRole('alert').waitFor();
      check(await page.getByRole('alert').textContent()==='Enter an action name','local validation untranslated');
    });
    await observe('SetupPanel 加载与可用态保持折叠，停用与两类检查失败保持可辨识且可读', async () => {
      const minimumTextContrast = 4.5;
      await page.evaluate(() => window.host.open('setup-panel', 'zh-CN', ''));
      const open = button('打开安装体检');
      await open.waitFor();
      check(await button('检查当前 daemon').count() === 0, 'loading 不应自动展开体检内容');
      const unchecked = page.getByText('尚未检查 daemon', { exact: true });
      const neutral = await unchecked.evaluate(element => getComputedStyle(element).color);
      await page.evaluate(() => window.host.updateSetupAvailability('ready', 'ready'));
      check(await button('检查当前 daemon').count() === 0, 'ready 后应保持紧凑折叠状态');
      await open.click();
      await page.getByText('规则设置：可读', { exact: true }).waitFor();
      await button('检查当前 daemon').click();
      const off = page.getByText('daemon 可用，但自动规则已关闭', { exact: true });
      await off.waitFor();
      const warning = await off.evaluate(element => getComputedStyle(element).color);
      check(warning !== neutral, '已检查的停用状态不应与未检查使用同一中性色');
      const failures = [
        {
          setupError: false,
          message: 'daemon 无法读取有效设置，请检查配置与动作库',
        },
        {
          setupError: true,
          message: '无法确认 daemon 状态，请检查 Paseo 连接后重试',
        },
      ];
      for (const failure of failures) {
        await page.evaluate(({ setupError }) => {
          window.host.setupResult = { effective: 'unavailable' };
          window.host.setupError = setupError;
        }, failure);
        await button('检查当前 daemon').click();
        const error = page.getByText(failure.message, { exact: true });
        await error.waitFor();
        const appearance = await error.evaluate(element => {
          const foreground = getComputedStyle(element).color;
          const surface = element.closest('[data-testid="setup-fixture"]');
          const background = getComputedStyle(surface).backgroundColor;
          return { foreground, contrast: window.host.contrastRatio(foreground, background) };
        });
        check(appearance.foreground !== neutral, failure.message + '应与未检查使用不同颜色');
        check(appearance.foreground !== warning, failure.message + '应与停用状态使用不同颜色');
        check(appearance.contrast >= minimumTextContrast, failure.message + '文字对比度不足 4.5:1');
      }
    });
    return results;
  } finally {
    await page.unroute(adapters);
    await page.unroute(harness);
    await page.goto(preview);
  }
}
