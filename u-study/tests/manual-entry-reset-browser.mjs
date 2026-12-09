import assert from 'node:assert/strict';
import {authorizedDashboard} from './fixtures/local-access.mjs';

export async function verifyManualEntryReset(context,base,store){
  const previousTasks=store.data.tasks,previousMarks=store.data.manualEntryMarks;
  const page=await context.newPage();page.setDefaultTimeout(5000);
  let finishRequest,requests=0;
  const pending=new Promise(resolve=>{finishRequest=resolve;});
  try{
    store.data.tasks=[];
    await store.rememberManualEntry({courseId:'manual-reset-book',unitId:'test-unit',entryKey:'test-leaf'});
    await page.route(base+'/api/manual-entries/clear',async route=>{
      if(++requests!==1)return route.continue();
      await pending;
      await route.fulfill({status:507,json:{error:'数据未能保存到磁盘，请重试。'}});
    });
    await page.goto(authorizedDashboard(base));
    const tasks=page.locator('.nav-item[data-view=tasks]'),courses=page.locator('.nav-item[data-view=courses]');
    const settings=page.locator('button[data-action=settings]').first(),dialog=page.locator('#settings-dialog');
    const clear=dialog.locator('#clear-manual-entries'),status=dialog.locator('#manual-entry-status');
    await tasks.click();await settings.click();await clear.click();
    await status.filter({hasText:'正在清除手动项目标记'}).waitFor();
    assert.equal(await clear.isDisabled(),true);
    finishRequest();
    await status.filter({hasText:'数据未能保存到磁盘'}).waitFor();
    assert.equal(await dialog.evaluate(el=>el.matches(':modal')),true);
    assert.equal(await clear.isEnabled(),true);
    assert.equal(store.data.manualEntryMarks.length,previousMarks.length+1);
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await dialog.waitFor({state:'hidden'});await courses.click();await tasks.click();

    await settings.click();await clear.click();
    await dialog.waitFor({state:'hidden'});
    await page.locator('#toast.show').filter({hasText:'个标记，下次运行将重新检测'}).waitFor();
    await courses.click();await page.locator('#courses-view').waitFor();
    assert.equal(store.data.manualEntryMarks.length,0);
    assert.equal(requests,2);
  }finally{
    finishRequest();await page.close();
    store.data.tasks=previousTasks;store.data.manualEntryMarks=previousMarks;store.changed({persist:false});
  }
}
