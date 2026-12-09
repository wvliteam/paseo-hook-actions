async page => {
  const base = new URL('/', page.url()).href;
  const keys = ['paseo-recovery-h5-preview-v1', 'paseo-action-templates-h5-preview-v1'];
  await page.goto(base + '?lang=en');
  const original = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
  const results = [];
  const observe = async (name, run) => {
    try { await run(); results.push({name, status:'passed'}); }
    catch (error) { results.push({name, status:'failed', message:String(error.message || error)}); }
  };
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const providers = ['取消', 'Cancel', '全部', 'All', '未配置', '按条件匹配'];
  const button = name => page.getByRole('button', {name, exact:typeof name === 'string'});
  try {
    await page.evaluate(({keys, providers}) => {
      const rule = (id, conditions, providers = ['*']) => ({id,enabled:true,providers,trigger:{errorCodes:[],messageContains:[]},conditions,actions:[{type:'command',command:'compact'}]});
      localStorage.setItem(keys[0], JSON.stringify({rules:[...providers.map((value,i)=>rule('raw-provider-'+i,[[{field:'provider',op:'equal',value}]])),rule('fallback-all',[[{field:'error.code',op:'equal',value:'sample'}]]),rule('fallback-condition',[[{field:'provider',op:'contains',value:'co'}]])],hookRules:[],actionLists:[],targets:[]}));
      localStorage.setItem(keys[1], JSON.stringify({templates:[]}));
    }, {keys, providers});
    await page.reload();
    await button('Edit rule list').waitFor();
    await page.getByText('raw-provider-0',{exact:true}).waitFor();
    for (const locale of ['en','zh-CN']) {
      if(locale === 'zh-CN') await page.getByRole('button',{name:/^(Switch language|切换语言)$/}).evaluate(el=>el.click());
      await button(locale==='en'?'Edit rule list':'编辑规则列表').waitFor();
      await observe(locale + ': provider原文与固定fallback标签按来源显示', async () => {
        const prefix = locale==='en'?'Provider: ':'会话引擎：';
        const providerCell = id => page.getByText(id,{exact:true}).locator('..').locator('..');
        for(const [index,value] of providers.entries()) {
          await providerCell('raw-provider-'+index).getByText(prefix+value,{exact:true}).waitFor();
        }
        await providerCell('fallback-condition').getByText(prefix+(locale==='en'?'Match by conditions':'按条件匹配'),{exact:true}).waitFor();
        await providerCell('fallback-all').getByText(prefix+(locale==='en'?'All providers':'全部引擎'),{exact:true}).waitFor();
      });
    }
    await page.goto(base+'?lang=en');
    const settingsModule = await page.evaluate(() => performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname.endsWith('/client/settings.tsx'))?.name);
    if(!settingsModule) throw new Error('settings module not found');
    const fixture = new URL('../tests/browser/fixtures/status-host.jsx',settingsModule).href;
    const adapters = /(settings-store|host-ui)[.]tsx/;
    const harness = new URL('/i18n-source-test.html',base).href;
    await page.route(adapters,route=>route.fulfill({contentType:'text/javascript',body:'export * from '+JSON.stringify(fixture)}));
    const raw = ['取消','provider details\n取消','Cancel','provider details\nCancel','paused'];
    const html = '<meta charset="utf-8"><div id="root"></div><script type="module">import {host} from '+JSON.stringify(fixture)+'; window.host=host; host.history='+JSON.stringify(raw.map((reason,i)=>({id:'raw-'+i,ruleId:'raw-'+i,event:'completed',source:'event',startedAt:100-i,updatedAt:100-i,reason,state:'failed',steps:[{type:'note',stepId:'取消',state:reason}]})))+';host.open("A","en");</script>';
    await page.route(harness,route=>route.fulfill({contentType:'text/html',body:html}));
    try {
      await page.goto(harness);
      await page.waitForFunction(()=>window.host?.requests.length>0);
      await page.evaluate(()=>window.host.requests[0].resolve({agentId:'A',incidentId:'',phase:'paused',reason:'取消',updatedAt:1}));
      await button(/raw-0 ·/).waitFor();
      for(const locale of ['en','zh-CN']) {
        await page.evaluate(locale=>window.host.setLanguage(locale),locale);
        await page.getByRole('button',{name:locale==='en'?'All':'全部',exact:true,pressed:true}).waitFor();
        await observe(locale+': 历史reason和步骤state原文保持单行、多行及phase同名值',async()=>{
          for(let i=0;i<raw.length;i++) {
            const rowButton=button(new RegExp('raw-'+i+' ·'));
            const label=await rowButton.getAttribute('aria-label');
            check(label.endsWith(' · '+raw[i]),'reason changed: '+JSON.stringify({raw:raw[i],label}));
            await rowButton.click();
            const bodyText = await page.locator('body').textContent();
            check(bodyText.includes('note') && bodyText.includes('· 取消') && bodyText.includes('· '+raw[i]),'step state changed: '+JSON.stringify(raw[i]));
            await rowButton.click();
          }
        });
        await observe(locale+': 固定状态标签翻译且状态reason保持原文',async()=>{
          await page.getByText(locale==='en'?'Automatic recovery paused':'自动恢复已暂停',{exact:true}).waitFor();
          check(await page.getByText('取消',{exact:true}).count()>=1,'status reason changed');
        });
      }
      await page.evaluate(()=>window.host.setLanguage('en'));
      await button('Inspect status').click();
      await page.waitForFunction(()=>window.host.requests.length>1);
      await page.evaluate(()=>window.host.requests[1].reject(new Error('取消')));
      await observe('en: RPC错误恰好命中UI字典时保持原文',async()=>{
        await page.getByRole('alert').waitFor();
        check(await page.getByRole('alert').textContent()==='取消','RPC error translated: '+await page.getByRole('alert').textContent());
      });
    } finally {
      await page.unroute(adapters);
      await page.unroute(harness);
    }
    return results;
  } finally {
    await page.goto(base);
    await page.evaluate(({keys,original})=>keys.forEach((key,i)=>original[i]===null?localStorage.removeItem(key):localStorage.setItem(key,original[i])),{keys,original});
    await page.reload();
  }
}
