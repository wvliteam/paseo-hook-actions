async page => {
  const base=new URL('/?lang=en', page.url()).href;
  await page.goto(base);
  const keys=['paseo-recovery-h5-preview-v1','paseo-action-templates-h5-preview-v1'];
  const original=await page.evaluate(keys=>keys.map(key=>localStorage.getItem(key)),keys);
  const results=[];
  const check=(value,message)=>{if(!value)throw new Error(message);};
  const observe=async(name,run)=>{try{await run();results.push({name,status:'passed'});}catch(error){results.push({name,status:'failed',message:String(error.message||error)});}};
  const button=(root,name)=>root.getByRole('button',{name,exact:typeof name==='string'});
  const switchLanguage=()=>page.getByRole('button',{name:/^(Switch language|切换语言)$/}).evaluate(el=>el.click());
  try {
    await page.evaluate(keys=>{
      localStorage.setItem(keys[0],JSON.stringify({rules:[],hookRules:[],actionLists:[],targets:[]}));
      localStorage.setItem(keys[1],JSON.stringify({templates:[{id:'type-probe',name:'取消',action:{type:'prompt',prompt:'保持原文'}}]}));
    },keys);
    await page.reload();
    await page.getByRole('radio',{name:/^Actions & targets /}).click();
    await button(page,'New action').waitFor();
    await observe('英文动作列表类型badge跟随locale，用户名称保持原文',async()=>{
      check(await page.getByText('Send prompt',{exact:true}).count()>0,'persisted action badge stayed Chinese');
      check(await page.getByText('取消',{exact:true}).count()>0,'user action name changed');
    });
    await button(page,'New action').click();
    const dialog=page.getByRole('dialog');
    await page.getByRole('textbox',{name:'Action name',exact:true}).fill('取消');
    await page.getByRole('textbox',{name:'Prompt text',exact:true}).fill('保存规则 {{text}}');
    const typeButton=button(dialog,/^Action type[:：]/);
    await typeButton.click();
    let menu=dialog.getByTestId('rule-select-options');
    await menu.waitFor();
    await observe('所有动作类型及说明均使用英文', async () => {
      const options = await menu.getByRole('button').all();
      const expectedLabels = ['Set worktree option', 'Require path', 'Deny operation', 'Set launch wrapper'];
      for (const label of expectedLabels) {
        await button(menu, label).waitFor();
      }
      check(!/[㐀-鿿]/u.test(await menu.innerText()),'action type menu still contains Chinese');
      check((await typeButton.textContent()).includes('Send prompt'),'selected label stayed Chinese');
      for (const option of options) {
        await option.focus();
        await page.getByTestId('rule-select-hint').waitFor();
        check(!/[㐀-鿿]/u.test(await page.getByTestId('rule-select-hint').innerText()),'action type description stayed Chinese');
      }
    });
    await switchLanguage();
    await button(dialog,/^动作类型[:：]/).waitFor();
    menu=dialog.getByTestId('rule-select-options');
    await menu.waitFor();
    await observe('打开的类型菜单随中英切换刷新并保留动作草稿',async()=>{
      await page.getByTestId('rule-select-hint').waitFor({state:'hidden',timeout:3000});
      check(/[㐀-鿿]/u.test(await menu.innerText()),'Chinese menu did not update');
      check(await page.getByRole('textbox',{name:'动作名称',exact:true}).inputValue()==='取消','draft name lost on Chinese switch');
      check(await page.getByRole('textbox',{name:'提示内容',exact:true}).inputValue()==='保存规则 {{text}}','draft prompt lost');
      await switchLanguage();
      await button(dialog,/^Action type[:：]/).waitFor();
      menu=dialog.getByTestId('rule-select-options');
      check(!/[㐀-鿿]/u.test(await menu.innerText()),'open type menu failed to switch back to English');
      check(await page.getByRole('textbox',{name:'Action name',exact:true}).inputValue()==='取消','English switch rewrote user name');
    });
    return results;
  } finally {
    await page.evaluate(({keys,original})=>keys.forEach((key,i)=>original[i]===null?localStorage.removeItem(key):localStorage.setItem(key,original[i])),{keys,original});
    await page.goto(base);
  }
}
