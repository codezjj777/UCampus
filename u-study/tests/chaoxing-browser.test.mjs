import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {buildBankIndex} from '../shared/core.mjs';
import {openChaoxing, openChaoxingAnswer, runChaoxing, runSelectedChaoxing, isChaoxing} from '../chaoxing.mjs';
import {assessmentDOM} from '../chaoxing-dom.mjs';
import {readChaoxingCourseProgress} from '../chaoxing-progress.mjs';
import {browserWindowId} from '../browser-session.mjs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store} from '../store.mjs';
import {createApp} from '../server.mjs';
import {accessToken, authorizedDashboard} from './fixtures/local-access.mjs';

// Route every URL locally. No account, live assessment, or AI service is used.
test('学习通作业与考试的浏览器流程', async t => {
  const browser = await chromium.launch({channel:'msedge', headless:true, chromiumSandbox:true});
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  const origin = 'https://mooc1.chaoxing.com';
  const courseView = '/mooc2-ans/mycourse/stu';
  const examNotesPath = '/exam-ans/exam/test/examcode/examnotes';
  const shell = '<iframe width="900" height="600" src="/work"></iframe>';
  const homework = `<div class="TiMu"><h3 class="Zy_TItle">【多选题】选择偶数</h3>
    <label><input type="checkbox" checked>一</label><label><input type="checkbox">二</label><label><input type="checkbox">四</label></div>
    <a href="/exam">下一页</a>`;
  const exam = `<p>共 3 道题</p><div class="questionLi"><h3 class="mark_name">2. <span class="colorShallow">(单选题)</span>选择首都</h3>
    <div class="answerBg" role="radio" aria-checked="false" onclick="this.setAttribute('aria-checked','true')"><span class="num_option">A</span><div class="answer_p">北京</div></div>
    <div class="answerBg" role="radio" aria-checked="false"><span class="num_option">B</span><div class="answer_p">上海</div></div></div>
    <div class="questionLi"><h3 class="mark_name">3. 写出两种颜色</h3><textarea></textarea><textarea></textarea></div>
    <button onclick="document.body.innerHTML='<p>交卷成功</p>'">交卷</button>`;
  const fixtures = {'/':shell, '/work':homework, '/exam':exam};
  fixtures['/visit/interaction'] = `<ul id="stuCourseList">
    <li><h3>英语阅读</h3><p class="class-name">英语阅读 A班</p><p class="line2 color3">王老师</p>
      <p>任务点进度: 4/10</p><a href="/visit/stucoursemiddle?courseid=101&clazzid=7&cpi=42&enc=catalog">进入课程</a></li>
    <li><h3>基础写作</h3><a href="/visit/stucoursemiddle?courseid=102&clazzid=8">进入课程</a></li>
  </ul>`;
  const batchHomework = '<p>共 1 道题</p>' + homework.replace('<a href="/exam">下一页</a>',
    `<button onclick="document.body.innerHTML='<p>作业提交成功</p>'">提交作业</button>`);
  const batchExam = exam.replace('共 3 道题', '共 2 道题');
  let examStatusAvailable = true;
  let examListAvailable = true;
  async function routePage(route) {
    const {pathname,searchParams} = new URL(route.request().url());
    const course = searchParams.get('courseid') || '101', group = course === '101' ? '7' : '8';
    const query = '?courseid=' + course + '&clazzid=' + group;
    let body = fixtures[pathname];
    if (pathname === '/visit/stucoursemiddle' || pathname === courseView) {
      if (pathname === '/visit/stucoursemiddle' && route.request().headers().referer !== origin + '/visit/interaction') {
        return route.fulfill({status:403,body:'课程入口需要来自课程列表'});
      }
      const initialSection = pathname === courseView ? '/exam-ans/mooc2/exam/exam-list' + query : '/work';
      body = `<nav id="boxscrollleft">
        <a href="/mooc2-ans/mycourse/studentcourse${query}" target="content">章节</a>
        <a href="/mooc2/work/list${query}" target="content">作业</a>
        <a href="/exam-ans/mooc2/exam/exam-list${query}" target="content">考试</a>
      </nav><iframe name="content" width="900" height="600" src="${initialSection}"></iframe>`;
    } else if (pathname === '/mooc2-ans/mycourse/studentcourse') {
      body = course === '101' ? '<h2>已完成任务点：<span>8</span>/10</h2>' : '<p>暂无任务点</p>';
    } else if (pathname === '/mooc2/work/list') {
      const row = (title,status,timing = '',target = '') => `<li onclick="goTask(this);" data-target="${target}"><p class="overHidden2 fl">${title}</p><p class="status fl">${status}</p><p>${timing}</p></li>`;
      const showAll = searchParams.has('all');
      const filter = `<div class="filter">
        <a href="${query}&all=1" role="radio" aria-checked="${showAll}">全部</a>
        <span role="radio" aria-checked="${!showAll}">已完成</span>
      </div>`;
      if (course === '102') {
        body = `<p>作业完成进度 <span>1/1</span></p><ul>${row('AI+物理案例-角动量守恒','待批阅 <a href="#analysis">智能分析</a>')}</ul>`;
      } else if (!showAll) {
        body = `${filter}<ul>${row('阅读作业一','已提交')}</ul>`;
      } else if (searchParams.has('pageNum')) {
        body = `${filter}<p>作业完成进度 2/3</p><ul>
          ${row('阅读作业二','未提交','截止时间（北京时间）：2099年12月06日 21:59','/batch-work' + query + '&workid=202')}
          ${row('阅读作业三','待批阅')}</ul>
          <div id="page" class="pageDiv"><ul><li>1</li><li class="xl-active">2</li><li class="xl-nextPage xl-disabled" style="height:18px"></li></ul></div>`;
      } else {
        body = `${filter}<p>作业完成进度 2/3</p><ul>${row('阅读作业一','已提交')}</ul>
          <div id="page" class="pageDiv"><ul><li class="xl-active">1</li><li>2</li>
            <li class="xl-nextPage" style="height:18px" onclick="
              document.querySelector('.xl-active').classList.remove('xl-active');
              this.previousElementSibling.classList.add('xl-active');
              if (!window.switchingPage) {
                window.switchingPage = true;
                setTimeout(() => location.href='${query}&all=1&pageNum=2', 600);
              }"></li>
          </ul></div>`;
      }
      body += '<script>function goTask(row) { if (row.dataset.target) location.href = row.dataset.target; }</script>';
    } else if (pathname === '/exam-ans/mooc2/exam/exam-list') {
      const item = (title, status, windowStatus, timing = '', target = '') => `<li data="${target}" onclick="goExam(this);"><div><div class="right-content">
        <p class="overHidden2 fl">${title}</p><p class="status fl">${status}</p><p>${windowStatus}</p><p>${timing}</p>
      </div></div></li>`;
      if (course === '102') {
        body = '<table><thead><tr><th>考试名称</th><th>作答状态</th><th>截止时间</th><th>考试时间</th></tr></thead><tbody>' +
          Array.from({length:9}, (_, index) => {
            const end = index === 0 ? '<time datetime="2099-12-01T01:05:00Z">09:05</time>' : '';
            const period = index === 1 ? '2099-12-02 16:00 至 18:15' : '开考剩余时间 6 小时 · 考试时长 90 分钟';
            return '<tr><td>25级-大学物理-课后测试' + (index + 1) + '</td><td>已完成</td><td>' + end + '</td><td>' + period + '</td></tr>';
          }).join('') + '</tbody></table>';
      } else {
        body = examListAvailable ? `<div class="has-content"><ul>
          ${item('期中测试',examStatusAvailable ? '已完成' : '状态核验中','已结束')}
          ${examStatusAvailable ? item('随堂测试','未作答','已结束','结束时间：2020-01-02 03:04') : item('随堂测试','已过期','已结束')}
          ${item('期末考试','待做','未开始','<span class="time notOver">剩余54小时45分钟</span>',examNotesPath + query + '&examid=301')}
        </ul></div>` : '<p>列表加载异常</p>';
      }
      body += '<script>function goExam(row) { const target = row.getAttribute("data"); if (target) window.open(target, "_blank"); }</script>';
    } else if (pathname === examNotesPath) {
      body = `<table><tr><th>考试名称</th><td>期末　考试</td></tr>
        <tr><th>考试时长（分钟）</th><td>20 分钟</td></tr></table>
        <p><strong>考试说明：</strong><span>离开答题界面后计时继续。</span></p>
        <label class="face_agreement"><input type="checkbox" id="exam-agreement"><span>我已阅读并同意</span></label>
        <button id="startBtn" value="start" disabled>进入考试</button>
        <div id="consent-overlay" style="position:fixed;inset:0;z-index:10"></div>
        <div id="confirmEnterWin" class="maskDiv" hidden><div class="popDiv">
          <p>提示</p><p>本次考试答题时长为20分钟，进入考试后开始计时。确认进入考试？</p>
          <a href="#" role="button" id="tabIntoexam2" class="confirm">进入考试</a><button type="button">取消</button>
        </div></div>
        <dialog id="verification" aria-labelledby="verification-title"><h2 id="verification-title">请完成安全验证</h2>
          <p>向右拖动滑块填充拼图</p><a href="/batch-exam${query}&amp;examid=301">完成模拟验证</a>
        </dialog>
        <script>
          const consent = document.querySelector('#exam-agreement');
          const enter = document.querySelector('#startBtn');
          const confirmation = document.querySelector('#confirmEnterWin');
          const confirm = document.querySelector('#tabIntoexam2');
          const verification = document.querySelector('#verification');
          window.checksAfterConfirmation = 0;
          window.verificationPolls = [];
          const innerText = Object.getOwnPropertyDescriptor(HTMLElement.prototype,'innerText').get;
          Object.defineProperty(document.body,'innerText',{get() {
            if (confirm.dataset.clicks) window.checksAfterConfirmation++;
            if (verification.open) window.verificationPolls.push(performance.now());
            return innerText.call(this);
          }});
          consent.addEventListener('change', () => {
            consent.dataset.clicks = Number(consent.dataset.clicks || 0) + 1;
            enter.disabled = !consent.checked;
          });
          enter.addEventListener('click', event => {
            event.preventDefault();
            if (enter.disabled) return;
            enter.dataset.clicks = Number(enter.dataset.clicks || 0) + 1;
            setTimeout(() => { confirmation.hidden = false; }, 100);
          });
          confirm.addEventListener('click', event => {
            event.preventDefault();
            confirm.dataset.clicks = Number(confirm.dataset.clicks || 0) + 1;
            confirmation.hidden = true;
          });
        </script>`;
    } else if (pathname === '/batch-exam') {
      body = batchExam;
    } else if (pathname === '/batch-work') {
      body = batchHomework;
    }
    await route.fulfill({contentType:'text/html; charset=utf-8', body:body || ''});
  }
  await context.route('**/*', routePage);
  const automation = {ensureBrowser:async () => context};
  const rows = [
    {question:'选择偶数', answer:['二','四']}, {question:'选择首都', answer:['北京']},
    {question:'写出两种颜色', answer:['红','蓝']}
  ];
  const settings = {autoSubmit:false};
  const store = {data:{settings}, getBankIndex:() => buildBankIndex(rows)};
  const run = () => runChaoxing(automation, store, new AbortController().signal);
  await t.test('核对考试说明页的试卷名称、原有同意控件和平台禁用状态', async () => {
    const inspect = examTitle => page.evaluate(assessmentDOM,{examTitle,examIdMatched:true});
    await page.goto(origin + examNotesPath + '?courseid=101&clazzid=7&examid=301');
    assert.deepEqual(await inspect('期末考试'),{stage:'entrance',step:'consent',actionable:true,questions:[]});
    assert.deepEqual(await inspect('其他试卷'),{stage:'entrance',step:'notes',actionable:false,questions:[]});
    await page.locator('#exam-agreement').evaluate(box => { box.checked = true; });
    assert.deepEqual(await inspect('期末考试'),{stage:'entrance',step:'enter',actionable:false,questions:[]});

    fixtures['/legacy-exam-notes'] = `<table><tr><td>考试名称</td><td>期末考试</td></tr></table>
      <h2>考试说明：</h2><div class="face_agreement" role="radio"><i class="agree_check"></i><span>我已阅读并同意</span></div>
      <a class="opa40" href="#">进入考试</a>`;
    await page.goto(origin + '/legacy-exam-notes');
    assert.deepEqual(await inspect('期末考试'),{stage:'entrance',step:'consent',actionable:true,questions:[]});
  });
  const portalURL = 'https://i.chaoxing.com/base';
  await openChaoxingAnswer(automation);
  const answerPage = context.pages().find(tab => tab.url() === portalURL);
  assert.ok(answerPage);
  await t.test('只有答题窗口中的正式题页可以填答', async t => {
    const previewPath = '/exam-ans/mooc2/exam/preview';
    const titleOnlyPath = '/paper-example';
    fixtures[previewPath] = '<iframe width="900" height="600" src="/work"></iframe>' + exam;
    fixtures[titleOnlyPath] = '<title>整卷预览</title>' + exam;
    await openChaoxing(automation);
    const viewer = context.pages().find(tab => tab !== answerPage && tab.url() === portalURL);
    assert.ok(viewer);
    t.after(() => viewer.close());
    assert.notEqual(await browserWindowId(viewer), await browserWindowId(answerPage));

    await viewer.goto(origin + '/exam');
    await viewer.evaluate(() => { document.cookie = 'ustudy_mock_login=fixture; path=/'; });
    await answerPage.goto(origin + previewPath);
    assert.match(await answerPage.evaluate(() => document.cookie), /ustudy_mock_login=fixture/);
    await assert.rejects(run(), /答题窗口中未找到正式答题页/);
    assert.equal(await answerPage.getByRole('radio').first().getAttribute('aria-checked'), 'false');
    assert.deepEqual(await answerPage.frameLocator('iframe').getByRole('checkbox').evaluateAll(boxes => boxes.map(box => box.checked)), [true,false,false]);

    const [preview] = await Promise.all([
      answerPage.waitForEvent('popup'),
      answerPage.evaluate(url => { window.open(url,'_blank'); },origin + titleOnlyPath)
    ]);
    t.after(() => preview.close());
    await answerPage.goto(origin);
    assert.match((await run()).message, /核对 3 题/);
    for (const tab of [viewer,preview]) {
      assert.equal(await tab.getByRole('radio').first().getAttribute('aria-checked'), 'false');
      assert.equal(await tab.locator('textarea').first().inputValue(), '');
      assert.ok(await tab.getByRole('button',{name:'交卷'}).isVisible());
    }
  });
  await t.test('默认逐页填答，保留最终提交按钮', async () => {
    await answerPage.goto(origin);
    assert.match((await run()).message, /核对 3 题.*核对整份/);
    const frame = answerPage.frames().find(f => f.url().endsWith('/exam'));
    assert.equal(await frame.getByRole('radio').first().getAttribute('aria-checked'), 'true');
    assert.deepEqual(await frame.locator('textarea').evaluateAll(fields => fields.map(el => el.value)), ['红','蓝']);
  });
  await t.test('从第一页运行后按总题数提交并识别回执', async () => {
    settings.autoSubmit = true;
    await answerPage.goto(origin);
    assert.match((await run()).message, /学习通已显示提交成功/);
  });
  await t.test('从中间页开始时保留答卷', async () => {
    await answerPage.goto(origin + '/exam');
    assert.match((await run()).message, /核对 2 题.*核对整份/);
    assert.ok(await answerPage.getByRole('button', {name:'交卷'}).isVisible());
  });
  await t.test('未匹配与含图题不提交', async () => {
    rows.pop();
    await assert.rejects(run(), /未匹配到答案/);
    await answerPage.locator('h3').first().evaluate(el => el.append(document.createElement('img')));
    await assert.rejects(run(), /暂未适配/);
    assert.ok(await answerPage.getByRole('button', {name:'交卷'}).isVisible());
    assert.equal(isChaoxing('https://chaoxing.com.example.org'), false);
  });
  await answerPage.close();
  await t.test('继续已打开的逐题试卷，识别图片选项并保留末题供核对', async t => {
    const title = '统计练习';
    const query = '?courseId=103&classId=8';
    const answerPath = '/exam-ans/exam/test/reVersionTestStartNew';
    const answerURL = answerPath + query + '&tId=301&id=401';
    const examListPath = '/exam-ans/mooc2/exam/exam-list';
    const before = new Set(context.pages());
    const png = '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aakEAAAAASUVORK5CYII=">';
    const gif = '<img src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==">';
    const choice = (material, multiple) => `<div class="answerBg" role="${multiple ? 'checkbox' : 'radio'}" onclick="
      if (!${multiple}) this.parentElement.querySelectorAll('.check_answer').forEach(el => el.classList.remove('check_answer'));
      this.firstElementChild.classList.toggle('${multiple ? 'check_answer_dx' : 'check_answer'}');
    "><span class="${multiple ? 'num_option_dx' : 'num_option'}">${material === png ? 'A' : 'B'}</span><div class="answer_p">${material}</div></div>`;
    const paper = (number, heading, fields, controls) => `<!doctype html><title>考试</title>
      <div id="fanyaMarking" class="FullfanyaMarking TiMu">
        <div id="tabMarkingLeft" class="marking_left_280"><h2 class="h2_subject" role="option">${title}</h2><div>题量: 3</div></div>
        <div class="marking_content"><div class="mark_table"><div class="whiteDiv questionLi singleQuesId" data="question-${number}">
          <h3 class="mark_name">${number}. <span class="colorShallow">(${['单选题','多选题','填空题'][number - 1]}, 10.0 分)</span>${heading}</h3>
          <div class="stem_answer">${fields}</div><div class="nextDiv">${controls}</div>
        </div></div></div>
      </div>`;
    const pageRoute = async route => {
      const {pathname,searchParams} = new URL(route.request().url());
      if (searchParams.get('courseId') !== '103' && searchParams.get('courseid') !== '103') return route.fallback();
      let body;
      if (pathname === examListPath) {
        body = `<ul class="exam-list"><li><div onclick="window.open('/formula-exam-entry${query}')">
          <p class="overHidden2">${title}</p><p class="status">未作答</p></div></li></ul>`;
      } else if (pathname === '/formula-exam-entry') {
        body = `<p>请完成安全验证</p><a href="${answerURL}&amp;p=1">完成模拟验证</a>`;
      } else if (pathname === answerPath) {
        const number = Number(searchParams.get('p'));
        const next = `<a href="${answerURL}&amp;p=${number + 1}">下一题</a>`;
        body = number === 3 ? paper(number,'写出一种颜色', '<textarea></textarea>', '<button>下一步</button>')
          : paper(number,'选择图片 ' + png.repeat(number === 2 ? 13 : 1),choice(png,number === 2) + choice(gif,number === 2),next);
      } else return route.fallback();
      await route.fulfill({contentType:'text/html; charset=utf-8',body});
    };
    await context.route('**/*',pageRoute);
    t.after(async () => {
      await context.unroute('**/*',pageRoute);
      for (const tab of context.pages().filter(tab => !before.has(tab))) await tab.close();
    });
    const catalog = await context.newPage();
    await catalog.goto(origin + '/visit/interaction');
    const course = {id:'103:8',href:origin + '/visit/stucoursemiddle?courseid=103&clazzid=8',progress:{
      exams:{items:[{title,status:'未作答',completed:false}]}
    }};
    const visionSettings = {autoSubmit:true,aiEnabled:false,endpoint:'https://vision.example.test/v1/chat/completions',model:'vision-test'};
    const visionStore = {data:{settings:visionSettings},apiKey:'test-key',keyEndpoint:visionSettings.endpoint,
      getBankIndex:() => buildBankIndex([{question:'写出一种颜色',answer:['蓝']}])};
    const runItem = (signal = AbortSignal.timeout(20000), options) =>
      runSelectedChaoxing(automation,visionStore,course,{kind:'exams',entryKey:'title:' + title},signal,options);
    const wait = async (signal = AbortSignal.timeout(20000)) => {
      let watching;
      const started = new Promise(resolve => { watching = resolve; });
      const running = runItem(signal,{onPhase:phase => { if (phase === 'verification') watching(); }});
      await Promise.race([started,running.then(() => assert.fail('工作台应等待验证'))]);
      return {running};
    };
    const canceled = new AbortController();
    const {running:stopped} = await wait(canceled.signal);
    canceled.abort();
    await assert.rejects(stopped,{name:'AbortError'});
    const {running:resuming} = await wait();
    const tab = context.pages().find(tab => new URL(tab.url()).pathname === '/formula-exam-entry');
    await tab.getByRole('link',{name:'完成模拟验证'}).click();
    const needsVision = await resuming;
    assert.equal(needsVision.status,'manual');
    assert.match(needsVision.message,/识图/);
    assert.equal(await tab.locator('.check_answer').count(),0);

    const originalFetch = globalThis.fetch;
    const sent = [];
    t.mock.method(globalThis,'fetch',async (url,options) => {
      if (url !== visionSettings.endpoint) return originalFetch(url,options);
      const content = JSON.parse(options.body).messages[1].content;
      const prompt = JSON.parse(content[0].text);
      sent.push({prompt,images:content.slice(1).map(part => part.image_url.url)});
      const answers = prompt.type === 'multiple' ? prompt.options : prompt.options.slice(1);
      return Response.json({choices:[{message:{content:JSON.stringify({answers})}}]});
    });
    visionSettings.aiEnabled = true;
    const result = await runItem();
    assert.equal(result.status,'review');
    assert.equal(result.answered,3);
    assert.equal(sent.length,2);
    assert.deepEqual(sent.map(request => request.images.length),[2,2]);
    assert.deepEqual(sent.map(request => request.prompt.type),['single','multiple']);
    assert.deepEqual(sent[0].prompt.options,['[图片 1]','[图片 2]']);
    assert.equal(new URL(tab.url()).searchParams.get('p'),'3');
    assert.equal(await tab.locator('textarea').inputValue(),'蓝');
    assert.ok(await tab.getByRole('button',{name:'下一步'}).isVisible());
  });
  await t.test('所有学习通课程读取作业与考试明细，切换平台保留子页和填答任务', async t => {
    let slowExamList = false;
    t.mock.method(context.request,'get',async (url,{headers,timeout}) => {
      const requested = new URL(url);
      const {pathname,searchParams} = requested;
      if (slowExamList && pathname.endsWith('/exam/exam-list') && searchParams.get('courseid') === '101') {
        await new Promise(resolve => setTimeout(resolve,timeout));
        throw new Error('模拟考试列表超时');
      }
      const paginatedHomework = pathname.endsWith('/work/list') && searchParams.get('courseid') === '101';
      if (paginatedHomework) searchParams.set('all','1');
      let response;
      await routePage({
        request:() => ({url:() => requested.href,headers:() => headers}),
        fulfill:async ({status = 200,body}) => {
          const html = paginatedHomework && !searchParams.has('pageNum')
            ? body + '<script>paging({pageNum:2,callback:function(num){location.href="' + pathname + requested.search + '&pageNum=" + num;}});</script>'
            : body;
          response = {status:() => status, ok:() => status === 200, text:async () => html, dispose:async () => {}};
        }
      });
      return response;
    });
    const directory = await mkdtemp(path.join(tmpdir(), 'ustudy-xxt-test-'));
    const local = await new Store(directory, {env:{}}).load();
    local.data.bank = [...rows, {question:'写出两种颜色', answer:['红','蓝']}];
    const server = createApp({store:local, automation, accessToken});
    const dashboard = await browser.newPage({timezoneId:'America/New_York'});
    try {
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      await page.goto('about:blank');
      await dashboard.goto(authorizedDashboard('http://127.0.0.1:' + server.address().port));
      const platform = name => dashboard.getByRole('group', {name:'切换学习平台'}).getByRole('button', {name, exact:true});
      assert.equal(await dashboard.locator('#chaoxing-run').isVisible(), false);
      await dashboard.locator('#study-time-nav').click();
      await platform('学习通').click();
      assert.equal(await dashboard.locator('#study-time-view').isVisible(), false);
      assert.equal(await dashboard.locator('#courses-view').isVisible(), false);
      assert.ok(await dashboard.locator('#chaoxing-courses').isVisible());
      const sync = dashboard.getByRole('button', {name:'同步课程',exact:true});
      const courseStatus = dashboard.locator('#chaoxing-course-status');
      const initialPages = context.pages().length;
      await sync.click();
      await courseStatus.filter({hasText:'未读到课程'}).waitFor();
      const home = context.pages().find(tab => tab.url() === 'https://i.chaoxing.com/base');
      assert.ok(home);
      assert.equal(context.pages().length, initialPages + 1);
      await home.close();

      await page.goto(origin);
      const catalog = await context.newPage();
      await catalog.goto(origin + '/visit/interaction');
      const session = await context.newCDPSession(catalog);
      try {
        await session.send('Emulation.setFocusEmulationEnabled', {enabled:false});
      } finally {
        await session.detach();
      }
      await page.bringToFront();
      assert.equal(await catalog.evaluate(() => document.hasFocus()), false);
      const backgroundPages = context.pages().length;
      const scanStarted = Date.now();
      const [scanResponse] = await Promise.all([
        dashboard.waitForResponse('**/api/chaoxing/sync'),sync.click()
      ]);
      assert.deepEqual((await scanResponse.json()).details?.map(detail => detail.refreshed),[
        ['chapters','homework','exams'],['chapters','homework','exams']
      ]);
      await courseStatus.filter({hasText:'2 门已读取作业和考试明细'}).waitFor();
      assert.ok(Date.now() - scanStarted < 5000,'批量同步应在 5 秒内读完课程和分页');
      assert.match(await courseStatus.innerText(), /用时 \d+\.\d 秒 · 0 条提示/);
      assert.equal(await catalog.evaluate(() => document.hasFocus()), true);
      const table = dashboard.getByRole('table', {name:'作业与考试汇总'});
      const assessment = name => table.getByRole('row').filter({has:dashboard.getByRole('rowheader',{name,exact:true})});
      const summaries = dashboard.locator('#chaoxing-assessment-counts');
      assert.equal(await summaries.innerText(), '已读取 16 条 · 当前显示 16 条 · 作业 4 · 考试 12 · 有截止时间 5 条');
      assert.deepEqual((await table.getByRole('rowheader').allTextContents()).slice(0,3), ['随堂测试','期末考试','阅读作业二']);
      assert.equal(await assessment('阅读作业二').locator('time').innerText(), '2099-12-06 21:59');
      assert.equal(await assessment('25级-大学物理-课后测试1').locator('time').innerText(), '2099-12-01 09:05');
      assert.equal(await assessment('25级-大学物理-课后测试2').locator('time').innerText(), '2099-12-02 18:15');
      assert.equal(await assessment('25级-大学物理-课后测试3').getByText('暂无时间',{exact:true}).count(), 1);
      assert.equal(await assessment('随堂测试').getByText('已截止',{exact:true}).count(), 1);
      assert.match(await assessment('期末考试').innerText(), /（估算）.*剩余/s);
      const estimatedEnd = Date.parse(await assessment('期末考试').locator('time').getAttribute('datetime'));
      const remaining = (2 * 24 * 60 + 6 * 60 + 45) * 60000;
      assert.ok(estimatedEnd >= scanStarted + remaining && estimatedEnd <= Date.now() + remaining);
      await dashboard.locator('#chaoxing-assessment-course').selectOption('101:7');
      await dashboard.locator('#chaoxing-assessment-type').selectOption('exams');
      await dashboard.locator('#chaoxing-assessment-status').selectOption('pending');
      assert.match(await summaries.innerText(), /当前显示 2 条/);
      await dashboard.locator('#chaoxing-deadline-sort').click();
      assert.deepEqual(await table.getByRole('rowheader').allTextContents(), ['期末考试','随堂测试']);
      await dashboard.locator('#chaoxing-deadline-sort').click();
      for (const filter of ['course','type','status']) await dashboard.locator('#chaoxing-assessment-' + filter).selectOption('');
      await dashboard.locator('#chaoxing-scan-report summary').click();
      assert.equal(await dashboard.locator('#chaoxing-scan-log li').last().innerText(), '基础写作 · 作业 1 条 · 考试 9 条');

      slowExamList = true;
      const slowScanStarted = Date.now();
      const [partialResponse] = await Promise.all([
        dashboard.waitForResponse('**/api/chaoxing/sync'),sync.click()
      ]);
      const partial = await partialResponse.json();
      assert.equal(partial.timedOut,true);
      assert.deepEqual(partial.details[0].refreshed,['chapters','homework']);
      assert.equal(partial.courses[0].progress.exams.items.length,3);
      await courseStatus.filter({hasText:'部分页面响应超时'}).waitFor();
      assert.ok(Date.now() - slowScanStarted < 5000,'慢页面应在 5 秒内返回已读结果');
      assert.equal(await assessment('期末考试').count(),1);
      slowExamList = false;

      const beforeBatch = new Set(context.pages());
      const savedCourse = local.data.chaoxingCourses.find(item => item.id === '101:7');
      const reading = dashboard.locator('#chaoxing-grid article').filter({has:dashboard.getByRole('heading',{name:'英语阅读',exact:true})});
      await reading.getByRole('button',{name:'查看作业'}).click();
      await courseStatus.filter({hasText:'已在作业查看窗口打开「英语阅读」的作业'}).waitFor();
      const viewer = context.pages().find(tab => !beforeBatch.has(tab));
      const viewerFrame = viewer.frames().find(frame => new URL(frame.url()).pathname === '/mooc2/work/list');
      assert.equal(await browserWindowId(viewer), await browserWindowId(catalog));
      assert.ok(await viewerFrame.getByText('阅读作业一').isVisible());
      await openChaoxing(automation,savedCourse);
      assert.deepEqual(context.pages().filter(tab => !beforeBatch.has(tab)),[viewer]);

      const selectAll = dashboard.getByRole('checkbox',{name:'全选当前筛选'});
      const selectedCount = dashboard.locator('#chaoxing-selected-count');
      const assessmentType = dashboard.locator('#chaoxing-assessment-type');
      await assessmentType.selectOption('exams');
      assert.equal(await assessment('随堂测试').getByRole('checkbox').count(),0);
      await selectAll.check();
      assert.equal(await selectedCount.innerText(),'已选 1 项');
      await assessmentType.selectOption('homework');
      await selectAll.check();
      assert.equal(await selectedCount.innerText(),'已选 2 项');
      const openedExam = context.waitForEvent('page',{predicate:tab => new URL(tab.url()).pathname === examNotesPath});
      await dashboard.getByRole('button',{name:'批量自动答题',exact:true}).click();
      const batchStatus = dashboard.locator('#chaoxing-batch-status');
      const verificationStatus = '请在答题窗口完成人机验证。每秒检查一次';
      const examTab = await openedExam;
      const courseTab = await examTab.opener();
      const answerWindow = await browserWindowId(courseTab);
      assert.notEqual(answerWindow,await browserWindowId(viewer));
      assert.equal(await browserWindowId(examTab),answerWindow);
      const verification = examTab.getByRole('dialog',{name:'请完成安全验证'});
      const consent = examTab.getByRole('checkbox',{name:'我已阅读并同意'});
      await batchStatus.filter({hasText:'请在答题窗口勾选「我已阅读并同意」'}).waitFor({timeout:9000});
      assert.equal(await consent.isChecked(),false);
      await examTab.locator('#consent-overlay').evaluate(overlay => overlay.remove());
      await dashboard.getByRole('button',{name:'继续答题',exact:true}).click();
      await examTab.waitForFunction(() => window.checksAfterConfirmation >= 2,null,{polling:100,timeout:5000});
      assert.equal(await consent.getAttribute('data-clicks'),'1');
      assert.ok(await consent.isChecked());
      assert.equal(await examTab.locator('#startBtn').getAttribute('data-clicks'),'1');
      assert.equal(await examTab.locator('#tabIntoexam2').getAttribute('data-clicks'),'1');
      const examSession = await context.newCDPSession(examTab);
      try {
        await examSession.send('Emulation.setFocusEmulationEnabled',{enabled:false});
      } finally {
        await examSession.detach();
      }
      await courseTab.bringToFront();
      assert.equal(await examTab.evaluate(() => document.hasFocus()),false);
      assert.ok(!(await batchStatus.innerText()).includes(verificationStatus));
      await examTab.locator('#verification').evaluate(dialog => dialog.showModal());
      await batchStatus.filter({hasText:verificationStatus}).waitFor();
      await examTab.waitForFunction(() => document.hasFocus(),null,{polling:100,timeout:5000});
      await examTab.waitForFunction(() => window.verificationPolls.length >= 2,null,{polling:100,timeout:5000});
      const [firstPoll,secondPoll] = await examTab.evaluate(() => window.verificationPolls);
      assert.ok(secondPoll - firstPoll >= 900 && secondPoll - firstPoll < 1800,'人机验证应约每秒检查一次');
      assert.ok(await verification.isVisible());
      const openPaths = context.pages().flatMap(tab => tab.frames().map(frame => new URL(frame.url()).pathname));
      assert.ok(!openPaths.includes('/batch-exam') && !openPaths.includes('/batch-work'));
      await courseTab.bringToFront();
      const checks = await examTab.evaluate(() => window.verificationPolls.length);
      await examTab.waitForFunction(count => window.verificationPolls.length > count,checks,{polling:100,timeout:5000});
      assert.equal(await examTab.evaluate(() => document.hasFocus()),false,'轮询验证应保留答题窗口当前选中的标签页');
      await verification.getByRole('link',{name:'完成模拟验证'}).click();
      await batchStatus.filter({hasText:'已填答 2/2 项'}).waitFor();
      assert.match(await dashboard.locator('#chaoxing-batch-log').innerText(),/期末考试.*核对 2 题[\s\S]*阅读作业二.*核对 1 题/);
      assert.equal(await examTab.getByRole('radio').first().getAttribute('aria-checked'),'true');
      assert.ok(await examTab.getByRole('button',{name:'交卷',exact:true}).isVisible());
      const workFrame = context.pages().flatMap(tab => tab.frames()).find(frame => new URL(frame.url()).pathname === '/batch-work');
      assert.ok(workFrame);
      assert.equal(workFrame.page(),courseTab);
      assert.deepEqual(context.pages().filter(tab => !beforeBatch.has(tab)),[viewer,courseTab,examTab]);
      assert.deepEqual(await workFrame.getByRole('checkbox').evaluateAll(boxes => boxes.map(box => box.checked)),[false,true,true]);
      assert.ok(await workFrame.getByRole('button',{name:'提交作业',exact:true}).isVisible());
      const refreshed = await readChaoxingCourseProgress(context,savedCourse,AbortSignal.timeout(10000),['chapters']);
      assert.deepEqual(refreshed.chapters,{completed:8,total:10});
      assert.deepEqual(await workFrame.getByRole('checkbox').evaluateAll(boxes => boxes.map(box => box.checked)),[false,true,true]);
      assert.equal(new URL(viewerFrame.url()).pathname,'/mooc2/work/list');
      assert.ok(await viewerFrame.getByText('阅读作业一').isVisible());
      assert.deepEqual(await page.frameLocator('iframe').getByRole('checkbox').evaluateAll(boxes => boxes.map(box => box.checked)),[true,false,false]);
      assert.equal(await selectedCount.innerText(),'已选 0 项');
      for (const tab of context.pages().filter(tab => !beforeBatch.has(tab))) await tab.close();
      await assessmentType.selectOption('');
      let releaseRequest;
      const heldRequest = new Promise(resolve => {releaseRequest = resolve;});
      const routeBatch = async route => {
        await heldRequest;
        await route.abort().catch(() => {});
      };
      await dashboard.route('**/api/chaoxing/run-item',routeBatch);
      try {
        await assessment('阅读作业二').getByRole('checkbox').check();
        await Promise.all([
          dashboard.waitForRequest('**/api/chaoxing/run-item',{timeout:5000}),
          dashboard.getByRole('button',{name:'批量自动答题',exact:true}).click()
        ]);
        await dashboard.getByRole('button',{name:'停止批量答题',exact:true}).click();
        await batchStatus.filter({hasText:'已停止批量答题'}).waitFor();
        assert.equal(await selectedCount.innerText(),'已选 1 项');
      } finally {
        releaseRequest();
        await dashboard.unroute('**/api/chaoxing/run-item',routeBatch);
      }
      await dashboard.getByRole('button',{name:'清空选择',exact:true}).click();

      const writing = dashboard.locator('#chaoxing-grid article').filter({has:dashboard.getByRole('heading',{name:'基础写作',exact:true})});
      assert.ok(await reading.locator('.course-cover').isVisible());
      assert.match(await reading.innerText(),/英语阅读 A班/);
      await reading.getByText('8/10 · 80%',{exact:true}).waitFor();
      assert.match(await reading.innerText(),/作业进度\s*2\/3 · 66%/);
      assert.match(await reading.innerText(),/考试进度\s*1\/3 · 33%/);
      assert.equal(context.pages().length,backgroundPages);
      await reading.locator('summary').click();
      assert.deepEqual(await reading.locator('.cx-assessment-lists section').first().locator('li').allTextContents(),
        ['阅读作业一已提交','阅读作业二未提交','阅读作业三待批阅']);
      await writing.locator('summary').click();
      assert.match(await writing.innerText(),/暂无任务点[\s\S]*1\/1 · 100%[\s\S]*9\/9 · 100%/);
      assert.equal(await writing.locator('.cx-assessment-lists section').first().locator('li').innerText(), 'AI+物理案例-角动量守恒\n待批阅');
      assert.equal(await writing.locator('.cx-assessment-lists section').last().locator('li').count(), 9);
      assert.ok(await writing.getByText('25级-大学物理-课后测试9',{exact:true}).isVisible());
      examStatusAvailable = false;
      await reading.getByRole('button',{name:/刷新进度/}).click();
      await reading.getByText('状态核验中',{exact:true}).waitFor();
      assert.deepEqual(await assessment('随堂测试').getByRole('cell').allTextContents(),
        ['','英语阅读','考试','已过期','暂无时间','已截止']);
      assert.match(await summaries.innerText(), /有截止时间 4 条/);
      await reading.locator('.cx-course-metric').filter({hasText:'考试进度'})
        .getByText('待确认 · 3 项',{exact:true}).waitFor();
      examStatusAvailable = true;
      examListAvailable = false;
      await reading.getByRole('button',{name:/刷新进度/}).click();
      await dashboard.locator('#chaoxing-course-status').filter({hasText:'考试暂未读到'}).waitFor();
      assert.ok(await reading.getByText('状态核验中',{exact:true}).isVisible());
      examListAvailable = true;
      await dashboard.locator('#chaoxing-search').fill('阅读');
      assert.equal(await dashboard.locator('#chaoxing-grid article').count(), 1);
      await dashboard.locator('#chaoxing-grid article').getByRole('button',{name:'自动答题'}).click();
      await dashboard.locator('#chaoxing-status').filter({hasText:'英语阅读'}).waitFor();
      assert.equal(await dashboard.locator('#chaoxing-course').inputValue(),'101:7');
      assert.equal(await dashboard.locator('#chaoxing-open').innerText(), '打开答题窗口');
      assert.ok(await dashboard.getByRole('navigation',{name:'学习通导航'}).getByRole('button',{name:'自动答题'}).getAttribute('aria-current'));
      await dashboard.locator('[data-platform-only="chaoxing"] [data-action="settings"]').first().click();
      assert.equal(await dashboard.locator('#oral-mode').isVisible(), false);
      assert.ok(await dashboard.getByRole('heading', {name:'自动提交答卷'}).isVisible());
      await dashboard.getByRole('button', {name:'取消',exact:true}).click();
      let releaseRun;
      const gate = new Promise(resolve => { releaseRun = resolve; });
      await dashboard.route('**/api/chaoxing/run', async route => {await gate; await route.continue();});
      await dashboard.getByRole('button', {name:'开始填答',exact:true}).click();
      await platform('U校园').click();
      assert.ok(await dashboard.locator('#study-time-view').isVisible());
      assert.equal(await dashboard.locator('#chaoxing-stop').isVisible(), false);
      const savedPlatform = dashboard.waitForResponse(response => new URL(response.url()).pathname === '/api/platform' &&
        response.request().postDataJSON()?.platform === 'chaoxing');
      await platform('学习通').click();
      await dashboard.keyboard.press('/');
      assert.ok(await dashboard.locator('#chaoxing-stop').isVisible());
      releaseRun();
      await dashboard.locator('#chaoxing-status').filter({hasText:'核对 3 题'}).waitFor();
      assert.ok(await dashboard.getByRole('button', {name:'开始填答',exact:true}).isEnabled());
      assert.equal((await savedPlatform).status(),200);
      await dashboard.reload();
      await dashboard.locator('#chaoxing-courses').waitFor();
      await dashboard.locator('#chaoxing-count').filter({hasText:'2'}).waitFor();
      await assessment('阅读作业二').locator('time').waitFor();
      assert.equal(await assessment('阅读作业二').locator('time').innerText(), '2099-12-06 21:59');
      await reading.getByText('2/3 · 66%',{exact:true}).waitFor();
      await writing.locator('summary').click();
      await writing.getByText('25级-大学物理-课后测试9',{exact:true}).waitFor();
      assert.equal(await writing.locator('.cx-assessment-lists section').last().locator('li').count(), 9);
      assert.equal(await platform('学习通').getAttribute('aria-pressed'), 'true');
      const restored = await new Store(directory,{env:{}}).load();
      assert.equal(restored.data.platform, 'chaoxing');
      assert.equal(restored.data.chaoxingCourses[0].progress.homework.items[1].dueAt, Date.parse('2099-12-06T21:59:00+08:00'));
      assert.equal(restored.data.chaoxingCourses[0].progress.exams.items[2].dueEstimated, true);
      assert.equal(restored.data.chaoxingCourses[0].progress.exams.items[2].entryId,'examid:301');
      await dashboard.setViewportSize({width:390,height:844});
      await platform('U校园').click();
      await platform('学习通').click();
      assert.ok(await dashboard.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await dashboard.getByRole('navigation',{name:'学习通导航'}).getByRole('button',{name:'自动答题'}).click();
      assert.ok(await dashboard.locator('#chaoxing-open').isVisible());
      assert.ok(await dashboard.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally {
      await dashboard.close();
      await server.shutdown();
      await rm(directory, {recursive:true, force:true});
    }
  });
});
