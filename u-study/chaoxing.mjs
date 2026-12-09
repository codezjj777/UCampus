import {setTimeout as delay} from 'node:timers/promises';
import {matchAnswer} from './shared/core.mjs';
import {askModel} from './answer-provider.mjs';
import {browserWindowId, createBrowserWindow, createTabInBrowserWindow, showBrowserPage} from './browser-session.mjs';
import {ImageMaterials} from './image-materials.mjs';
import {assessmentDOM, isChaoxing, isChaoxingCatalog, chaoxingCatalogURL, chaoxingSearchParams, courseIdentity} from './chaoxing-dom.mjs';
import {chapterProgress, chaoxingAssessmentKey, findIdleChaoxingCourseTab, frameVisible, openSection, prepareChaoxingAssessment, readChaoxingCourseProgress, sections} from './chaoxing-progress.mjs';
import {createChaoxingProgressReader} from './chaoxing-http.mjs';

export {isChaoxing};

function selectableAssessment(item) {
  return item.completed === false && item.title !== '平台未提供名称' &&
    (item.dueEstimated || !Number.isFinite(item.dueAt) || item.dueAt > Date.now());
}

// Read the course links presented in the user's own course list, including portal frames.
function courseLinks() {
  const cards = document.querySelectorAll('#stuCourseList li, .course-list .course, .course-list li, .courseList .course, .course-item, .courseItem, .course-list .course-info');
  const rows = [];
  const read = node => (node?.innerText || node?.getAttribute('title') || '').trim().slice(0, 300);
  for (const card of cards) {
    const name = card.querySelector('.course-name, .courseName, .course-title, .course_name, h3');
    const metadata = {
      teacher:read(card.querySelector('.course-teacher, .teacher-name, p.line2.color3')),
      school:read(card.querySelector('.course-school, .school-name, p.line2.color2')),
      className:read(card.querySelector('.course-class, .class-name'))
    };
    for (const link of card.querySelectorAll('a[href]')) {
      const title = (name?.getAttribute('title') || name?.textContent || link.title || link.textContent || link.querySelector('img')?.alt || '').trim();
      if (title) rows.push({title:title.slice(0,300),href:link.href,metadata,cardText:card.innerText});
    }
  }
  return rows;
}

export function publicChaoxingCourse({id,title,metadata,progress}) {
  const result = {...progress};
  for (const kind of ['homework','exams']) {
    const metric = progress?.[kind];
    if (!metric?.items) continue;
    const counts = new Map();
    for (const item of metric.items) {
      const key = chaoxingAssessmentKey(item);
      counts.set(key,(counts.get(key) || 0) + 1);
    }
    result[kind] = {...metric,items:metric.items.map(item => {
      const entryKey = chaoxingAssessmentKey(item);
      return {...item,entryKey,selectable:selectableAssessment(item) && counts.get(entryKey) === 1};
    })};
  }
  return {id,title,metadata,progress:result};
}

const windowsByContext = new WeakMap();
const portalURL = 'https://i.chaoxing.com/base';
const isPortalPage = page => isChaoxing(page.url()) && /^(?:i\.|passport\d*\.)chaoxing\.com$/i.test(new URL(page.url()).hostname);
const isCatalogPage = page => isChaoxing(page.url()) && page.frames().some(frame => isChaoxingCatalog(frame.url()));

function chaoxingWindows(context) {
  if (!windowsByContext.has(context)) windowsByContext.set(context, {answerPopups:new WeakSet()});
  return windowsByContext.get(context);
}

async function nativeWindowTabs(context, purpose) {
  const id = chaoxingWindows(context)[purpose];
  if (id === undefined) return [];
  const tabs = await Promise.all(context.pages().map(async page => {
    const currentId = await browserWindowId(page).catch(() => null);
    return currentId === id && !page.isClosed() ? page : null;
  }));
  return tabs.filter(Boolean);
}

async function answerWindowPages(context) {
  const tabs = await nativeWindowTabs(context,'answer');
  const windows = chaoxingWindows(context);
  if (windows.answer === undefined) return {tabs,pages:tabs};
  const pages = new Set(tabs);
  // Chaoxing may use its own browser popup for a paper or verification.
  for (const page of context.pages()) {
    if (pages.has(page) || !isChaoxing(page.url())) continue;
    for (let source = page; source; source = await source.opener()) {
      if ((source !== page && pages.has(source)) || windows.answerPopups.has(source)) {
        const id = await browserWindowId(page).catch(() => null);
        if (id !== null && id !== windows.view) {
          pages.add(page);
          windows.answerPopups.add(page);
        }
        break;
      }
    }
  }
  return {tabs,pages:[...pages]};
}

async function viewingWindowTabs(context) {
  const tabs = await nativeWindowTabs(context,'view');
  if (tabs.length) return tabs;
  const {pages:answerPages} = await answerWindowPages(context);
  const candidates = context.pages().filter(page => !answerPages.includes(page));
  const existing = candidates.find(isCatalogPage) ?? candidates.find(isPortalPage);
  if (!existing) return [];
  chaoxingWindows(context).view = await browserWindowId(existing);
  return nativeWindowTabs(context,'view');
}

async function newChaoxingTab(context, purpose, tabs, signal) {
  const anchor = tabs.find(isChaoxingPage) ?? tabs[0];
  if (anchor) return createTabInBrowserWindow(anchor,{signal});
  const page = await createBrowserWindow(context,{signal});
  try {
    signal.throwIfAborted();
    chaoxingWindows(context)[purpose] = await browserWindowId(page);
    return page;
  } catch (error) {
    await page.close().catch(() => {});
    throw error;
  }
}

function isChaoxingPage(page) {
  return isChaoxing(page.url());
}

async function navigateNewTab(context, purpose, tabs, signal, course) {
  const referer = course && chaoxingCatalogURL(context);
  const page = await newChaoxingTab(context,purpose,tabs,signal);
  try {
    await page.goto(course?.href ?? portalURL,{waitUntil:course ? 'commit' : 'domcontentloaded',referer});
    signal.throwIfAborted();
    return page;
  } catch (error) {
    await page.close().catch(() => {});
    throw error;
  }
}

async function showViewingPortal(context, tabs, signal) {
  const page = tabs.find(isCatalogPage) ?? tabs.find(isPortalPage) ?? await navigateNewTab(context,'view',tabs,signal);
  await showBrowserPage(page);
}

const syncBudgetMs = 4500;
const progressKinds = Object.keys(sections);

async function waitWhileActive(work, signal) {
  signal.throwIfAborted();
  let abort;
  const aborted = new Promise((_,reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
  });
  try { return await Promise.race([work(),aborted]); }
  finally { signal.removeEventListener('abort',abort); }
}

async function readCourseCatalog(context, signal) {
  const tabs = await viewingWindowTabs(context);
  const {pages:answerPages} = await answerWindowPages(context);
  const browsingPages = () => context.pages().filter(page => !answerPages.includes(page) && isChaoxingPage(page));
  const catalog = tabs.find(isCatalogPage) ?? browsingPages().find(isCatalogPage);
  if (catalog) await showBrowserPage(catalog);
  else await showViewingPortal(context,tabs,signal);
  signal.throwIfAborted();

  const rows = new Map();
  const frames = browsingPages().flatMap(tab => tab.frames());
  const catalogs = frames.filter(frame => isChaoxingCatalog(frame.url()));
  const snapshots = await Promise.allSettled((catalogs.length ? catalogs : frames.filter(frame => isChaoxing(frame.url())))
    .map(frame => frame.evaluate(courseLinks)));
  signal.throwIfAborted();
  for (const snapshot of snapshots) {
    if (snapshot.status !== 'fulfilled') continue;
    for (const {href,title,metadata,cardText} of snapshot.value) {
      const id = courseIdentity(href);
      if (!id) continue;
      const chapters = chapterProgress(cardText);
      const previous = rows.get(id);
      if (!previous || chapters && !previous.progress.chapters) {
        rows.set(id, {id,title,href,metadata,progress:chapters ? {chapters} : {}});
      }
    }
  }
  if (!rows.size) throw new Error('未读到课程。请在作业查看窗口登录并打开「我学的课」，等课程卡片出现后再同步。');
  return [...rows.values()];
}

export async function syncChaoxingCourses(automation, store, signal) {
  const deadline = performance.now() + syncBudgetMs;
  const budget = AbortSignal.timeout(syncBudgetMs);
  const scan = AbortSignal.any([signal,budget]);
  let context, rows;
  try {
    context = await waitWhileActive(() => automation.ensureBrowser(),scan);
    rows = await waitWhileActive(() => readCourseCatalog(context,scan),scan);
  } catch (error) {
    signal.throwIfAborted();
    if (budget.aborted) throw new Error('读取课程列表超时，请确认学习通已登录并打开「我学的课」，再试一次。');
    throw error;
  }

  const read = createChaoxingProgressReader(context.request,chaoxingCatalogURL(context),scan,deadline);
  const results = rows.map(course => ({course,progress:{}}));
  await Promise.allSettled(results.map(({course,progress}) => read(course,progress)));
  const incomplete = results.filter(({progress}) => progressKinds.some(kind => !progress[kind]));
  let next = 0;
  await Promise.all(Array.from({length:Math.min(incomplete.length,4)},async () => {
    while (!scan.aborted && next < incomplete.length) {
      const {course,progress} = incomplete[next++];
      const missing = progressKinds.filter(kind => !progress[kind]);
      const extra = await readChaoxingCourseProgress(context,course,scan,missing).catch(() => null);
      Object.assign(progress,extra);
    }
  }));

  const courses = await store.enqueue(async () => {
    const saved = new Map((store.data.chaoxingCourses || []).map(course => [course.id, course]));
    const courses = results.map(({course,progress}) => {
      const previous = saved.get(course.id);
      const cpi = href => new URL(href).searchParams.get('cpi') || '';
      const retained = previous && courseIdentity(previous.href) === course.id && cpi(previous.href) === cpi(course.href);
      return {...course,progress:{...(retained ? previous.progress : {}),...course.progress,...progress}};
    });
    await store.persist({...store.data,chaoxingCourses:courses});
    store.data.chaoxingCourses = courses;
    return courses;
  });
  signal.throwIfAborted();
  return {courses:courses.map(publicChaoxingCourse),message:'已同步当前列表中的 ' + courses.length + ' 门课程。',details:results.map(({course,progress}) => ({
    id:course.id,refreshed:progressKinds.filter(kind => progress[kind])
  })),timedOut:budget.aborted};
}

export async function refreshChaoxingCourse(automation, store, course, signal) {
  if (!course || courseIdentity(course.href) !== course.id) throw new Error('课程链接已失效，请重新同步。');
  const context = await automation.ensureBrowser();
  const quick = AbortSignal.any([signal,AbortSignal.timeout(syncBudgetMs)]);
  const progress = {};
  const read = createChaoxingProgressReader(context.request,chaoxingCatalogURL(context),quick,performance.now() + syncBudgetMs);
  await read(course,progress);
  const missingKinds = progressKinds.filter(kind => !progress[kind]);
  if (missingKinds.length) Object.assign(progress,await readChaoxingCourseProgress(context,course,signal,missingKinds).catch(() => null));
  signal.throwIfAborted();
  const labels = {chapters:'章节学习',homework:'作业',exams:'考试'};
  const updated = Object.keys(labels).filter(key => progress[key]).map(key => labels[key]);
  if (!updated.length) throw new Error('暂未读取到课程进度，请确认学习通已登录、课程可以打开后重试。');
  const missing = Object.keys(labels).filter(key => !progress[key]).map(key => labels[key]);
  signal.throwIfAborted();
  const row = await store.enqueue(async () => {
    const row = {...course,progress:{...course.progress,...progress}};
    const courses = store.data.chaoxingCourses.map(item => item.id === course.id ? row : item);
    await store.persist({...store.data,chaoxingCourses:courses});
    store.data.chaoxingCourses = courses;
    return row;
  });
  const message = missing.length
    ? '已更新「' + course.title + '」的' + updated.join('、') + '进度。' + missing.join('、') + '暂未读到，保留已有数据。'
    : '已更新「' + course.title + '」的章节学习、作业和考试进度。';
  return {course:publicChaoxingCourse(row),refreshed:Object.keys(progress),message};
}

const openedCourses = new WeakMap();
export async function openChaoxing(automation, course, signal = new AbortController().signal) {
  if (course && courseIdentity(course.href) !== course.id) throw new Error('课程链接已失效，请重新同步。');
  const context = await automation.ensureBrowser();
  const tabs = await viewingWindowTabs(context);
  if (!course) {
    await showViewingPortal(context,tabs,signal);
    return {windowOpen:true,message:'已打开作业查看窗口。可进入「我学的课」查看作业与考试。'};
  }
  const page = await findIdleChaoxingCourseTab(tabs,course,signal) ?? await navigateNewTab(context,'view',tabs,signal,course);
  await showBrowserPage(page);
  const list = await openSection(page,course.id,'homework',signal);
  return {windowOpen:true,message:list ? '已在作业查看窗口打开「' + course.title + '」的作业。'
    : '请在作业查看窗口打开「' + course.title + '」的「作业」。'};
}

export async function openChaoxingAnswer(automation, course, signal = new AbortController().signal) {
  if (course && courseIdentity(course.href) !== course.id) throw new Error('课程链接已失效，请重新同步。');
  const context = await automation.ensureBrowser();
  const {tabs,pages} = await answerWindowPages(context);
  const candidates = pages.filter(page => isAnswerFrame(page.mainFrame())).reverse();
  let page;
  if (course) {
    const cpi = chaoxingSearchParams(course.href).get('cpi');
    for (const candidate of candidates) {
      const currentCpi = chaoxingSearchParams(candidate.url()).get('cpi');
      if (cpi && currentCpi && cpi !== currentCpi) continue;
      if (await belongsToCourse(candidate,candidate.mainFrame(),course.id)) {
        page = candidate;
        break;
      }
    }
  } else page = candidates[0];
  page ??= await navigateNewTab(context,'answer',tabs,signal,course);
  if (course) openedCourses.set(page,course.id);
  await showBrowserPage(page);
  const where = course ? '答题窗口的「' + course.title + '」' : '答题窗口';
  return {windowOpen:true,message:'请在' + where + '进入正式答题页，再点击「开始填答」。'};
}

function courseReference(frame, courseId) {
  // A different course explicitly named by the assessment takes precedence over the opener.
  const [course, group] = courseId.split(':');
  let matchedCourse = false;
  for (let current = frame; current; current = current.parentFrame()) {
    const params = chaoxingSearchParams(current.url());
    if (params.has('courseid') && params.get('courseid') !== course) return false;
    const classId = params.get('clazzid') || params.get('classid');
    if (group && classId && classId !== group) return false;
    if (params.get('courseid') === course && (!group || classId === group)) matchedCourse = true;
  }
  return matchedCourse ? true : null;
}

async function belongsToCourse(page, frame, courseId) {
  const direct = courseReference(frame, courseId);
  if (direct !== null) return direct;
  for (let tab = page; tab; tab = await tab.opener()) {
    const id = courseIdentity(tab.url()) || openedCourses.get(tab);
    if (id) return id === courseId;
  }
  return false;
}

function isAnswerFrame(frame) {
  if (!isChaoxing(frame.url())) return false;
  for (let current = frame; current; current = current.parentFrame()) {
    const url = current.url();
    if (isChaoxing(url) && /\/preview\/?$/i.test(new URL(url).pathname)) return false;
  }
  return true;
}

async function locateAssessment(context, courseId, signal) {
  const {pages} = await answerWindowPages(context);
  const found = [];
  for (const page of pages.filter(isChaoxingPage)) {
    for (const frame of page.frames().filter(isAnswerFrame)) {
      signal.throwIfAborted();
      if (!await frameVisible(frame)) continue;
      if (courseId && !await belongsToCourse(page, frame, courseId)) continue;
      const snapshot = await frame.evaluate(assessmentDOM).catch(() => null);
      if (snapshot?.questions.length) found.push({page, frame, snapshot});
    }
  }
  signal.throwIfAborted();
  if (!found.length) throw new Error('答题窗口中未找到正式答题页。请点击「打开答题窗口」，进入要处理的作业或考试。');
  if (found.length > 1) throw new Error('答题窗口中有多份题页，请只保留本次要处理的一份。');
  return found[0];
}

export async function runChaoxing(automation, store, signal, courseId) {
  const context = await automation.ensureBrowser();
  return fillChaoxingAssessment(store, signal, await locateAssessment(context,courseId,signal));
}

function submissionReceipt(frame) {
  return frame.getByText(/^(?:作业提交成功|试卷提交成功|提交成功|交卷成功)[！!。]?$/).first();
}

const imageMaterials = new ImageMaterials();

async function fillChaoxingAssessment(store, signal, {page,frame,snapshot:initial}, matches = () => true) {
  const {settings} = store.data;
  const index = store.getBankIndex();
  const apiKey = store.keyEndpoint === settings.endpoint ? store.apiKey : '';
  let snapshot = initial, count = 0;
  const seen = new Set();
  const pause = message => ({status:'manual',answered:count,message});
  function check() {
    signal.throwIfAborted();
    if (!isChaoxing(page.url()) || !isAnswerFrame(frame)) throw new Error('已离开学习通答题页，请在答题窗口重新打开作业或考试。');
    if (!matches(frame)) throw new Error('题页已切换到其他项目，请在学习通核对。');
  }
  while (true) {
    check();
    const pageKey = JSON.stringify(snapshot.questions);
    if (seen.has(pageKey)) throw new Error('翻页后遇到重复题页，请检查学习通窗口。');
    seen.add(pageKey);
    if (snapshot.unsupported >= 0) throw new Error('本页第 ' + (snapshot.unsupported + 1) + ' 题的材料或控件暂未适配，请在学习通处理。');
    const answers = [];
    for (const [i, question] of snapshot.questions.entries()) {
      check();
      let answer = matchAnswer(question, index);
      if (question.images?.length) {
        if (!settings.aiEnabled || !apiKey) {
          return pause('当前题含公式或图片。请配置支持识图的 AI 模型，再点击「继续答题」。');
        }
        if (question.images.length > 12) return pause('当前题的图片超过识图限制，请在学习通作答并翻到下一题，再点击「继续答题」。');
        try {
          const referrer = frame.url();
          const images = [];
          for (const record of question.images) {
            check();
            // A fallback capture may temporarily render the image in this frame.
            images.push(await imageMaterials.capture({...record,frame,referrer},{context:page.context(),signal}));
          }
          check();
          if ((await frame.evaluate(assessmentDOM)).signature !== snapshot.signature) throw new Error('读取图片期间题页已变化，请在学习通核对。');
          answer = await askModel({...question,images},settings,apiKey,signal,{beforeAttempt:check});
        } catch (error) {
          signal.throwIfAborted();
          if (error.code === 'IMAGE_READ_UNAVAILABLE' || error.code === 'IMAGE_CHANGED') {
            return pause('当前题的图片未能完整读取。请确认题页和图片已显示，再点击「继续答题」。');
          }
          if (['AI_VISION_REQUEST_ERROR','AI_IMAGE_MISSING','AI_MISSING_MATERIAL'].includes(error.code)) {
            return pause(error.message + '处理后点击「继续答题」。');
          }
          throw error;
        }
      } else if (!answer && settings.aiEnabled && apiKey) answer = await askModel(question, settings, apiKey, signal);
      if (!answer) throw new Error('第 ' + (count + 1) + ' 题未匹配到答案，请检查题库或 AI 设置。');
      check();
      const written = await frame.evaluate(assessmentDOM, {action:'write', signature:snapshot.signature, index:i, answer});
      if (!written) throw new Error('第 ' + (count + 1) + ' 题未能确认写入，请在学习通检查已填内容。');
      answers.push(answer);
      count++;
    }
    check();
    const result = await frame.evaluate(assessmentDOM, {action:'finish', signature:snapshot.signature, answers, count, submit:settings.autoSubmit});
    const summary = '已填答并核对 ' + count + ' 题。';
    if (result === 'review') return {status:'review',answered:count,message:summary + '请在学习通核对整份答卷并提交。'};
    if (result === 'submit') {
      try { await submissionReceipt(frame).waitFor({state:'visible', timeout:4000}); }
      catch { return {status:'confirm',answered:count,message:summary + '已点击提交，请在学习通完成确认或查看提交结果。'}; }
      return {status:'submitted',answered:count,message:summary + '学习通已显示提交成功。'};
    }
    const deadline = Date.now() + 10000;
    let next;
    do {
      await delay(200, undefined, {signal});
      check();
      next = await frame.evaluate(assessmentDOM).catch(() => null);
      if (next?.questions.length && next.signature !== snapshot.signature) break;
    } while (Date.now() < deadline);
    if (!next?.questions.length || next.signature === snapshot.signature) throw new Error(summary + '请确认是否已经翻页，再继续处理。');
    snapshot = next;
  }
}

const selectedAssessments = new WeakMap();

function entryReference(frame, item) {
  const [name,value] = item.entryId?.split(':') || [];
  if (!name || name === 'row') return null;
  let found = false;
  for (let current = frame; current; current = current.parentFrame()) {
    const params = [...new URL(current.url()).searchParams].filter(([key]) => key.toLowerCase() === name);
    if (params.some(([,id]) => id !== value)) return false;
    found ||= params.length > 0;
  }
  return found ? true : null;
}

function inSelectedFrame(session, page, frame) {
  if (page !== session.sourcePage || page.url() !== session.sourceURL) return true;
  for (let current = frame; current; current = current.parentFrame()) {
    if (current === session.sourceFrame) return true;
  }
  return false;
}

async function inspectSelectedAssessment(session, courseId, signal, {resumed,examTitle}) {
  const found = [];
  const entrances = [];
  for (const page of session.pages.keys()) {
    if (page.isClosed() || !isChaoxing(page.url())) continue;
    for (const frame of page.frames()) {
      signal.throwIfAborted();
      if (!inSelectedFrame(session,page,frame) || !isAnswerFrame(frame) ||
          !await frameVisible(frame) || !await belongsToCourse(page, frame, courseId)) continue;
      const reference = entryReference(frame, session.item);
      if (reference === false) continue;
      const needsTitle = resumed && reference !== true && session.questionURL !== frame.url();
      const examIdMatched = !!examTitle && reference === true && courseReference(frame,courseId) === true;
      const snapshot = await frame.evaluate(assessmentDOM,{examTitle,examIdMatched,
        assessmentTitle:needsTitle ? session.item.title : undefined}).catch(() => null);
      if (snapshot?.stage === 'verification') return {page,stage:'verification'};
      if (snapshot?.stage === 'entrance') {
        const {step} = snapshot;
        entrances.push({page,frame,stage:'entrance',step,examIdMatched,
          actionable:snapshot.actionable && !session.entrySteps.has(step)});
        continue;
      }
      if (!snapshot?.questions.length || needsTitle && !snapshot.matchesTitle) continue;
      found.push({page,frame,snapshot});
    }
  }
  const candidates = found.length ? found : entrances;
  if (candidates.length > 1) throw new Error('同一入口打开了多个考试或作业页面，请在学习通核对后继续。');
  return candidates[0];
}

const verificationIntervalMs = 1000;
const examEntryMessages = {
  notes:'已打开考试说明页。请在答题窗口核对考试名称，进入所选考试后再点击「继续答题」。',
  consent:'请在答题窗口勾选「我已阅读并同意」，进入考试后再点击「继续答题」。',
  enter:'请确认考试已开放，在答题窗口进入考试后再点击「继续答题」。',
  confirm:'请在答题窗口核对计时提示，确认进入考试后再点击「继续答题」。'
};

async function findSelectedAssessment(session, courseId, signal, options) {
  const deadline = Date.now() + 7500;
  while (true) {
    signal.throwIfAborted();
    const found = await inspectSelectedAssessment(session,courseId,signal,options);
    const ready = found && (found.stage !== 'entrance' || found.actionable);
    if (ready || !session.pages.size || Date.now() >= deadline) return found ?? null;
    await delay(200,undefined,{signal});
  }
}

async function clickExamEntryStep(session, {frame,step,examIdMatched}, signal) {
  signal.throwIfAborted();
  const url = frame.url();
  const handle = await frame.evaluateHandle(assessmentDOM,{examTitle:session.item.title,examIdMatched,examControl:step}).catch(() => null);
  if (!handle) return false;
  try {
    const control = handle.asElement();
    if (!control || url !== frame.url()) return false;
    signal.throwIfAborted();
    try { await control.click({timeout:3000}); }
    catch {
      signal.throwIfAborted();
      return false;
    }
    session.entrySteps.add(step);
    return true;
  } finally { await handle.dispose().catch(() => {}); }
}

async function waitForAssessmentAfterEntry(session, courseId, signal, {assessment, confirmedPage, examTitle, onPhase}) {
  let verificationPage;
  while (true) {
    signal.throwIfAborted();
    if (assessment?.snapshot) return {assessment,verificationPage};
    if (assessment?.stage === 'verification' && assessment.page !== verificationPage) {
      const firstVerification = !verificationPage;
      verificationPage = assessment.page;
      await showBrowserPage(verificationPage).catch(() => {});
      signal.throwIfAborted();
      if (firstVerification) onPhase('verification');
    }
    const page = verificationPage ?? confirmedPage;
    if (page.isClosed() || !isChaoxing(page.url())) return {assessment:null,verificationPage};
    await delay(verificationIntervalMs,undefined,{signal});
    // Match the selected paper's question view even if the verification dialog has disappeared.
    assessment = await inspectSelectedAssessment(session,courseId,signal,{resumed:true,examTitle});
  }
}

export async function runSelectedChaoxing(automation, store, course, {kind,entryKey}, signal, {onPhase = () => {}} = {}) {
  if (!['homework','exams'].includes(kind) || typeof entryKey !== 'string' || entryKey.length > 1010) {
    throw new Error('所选作业或考试无效，请重新同步。');
  }
  if (!course || courseIdentity(course.href) !== course.id) throw new Error('课程链接已失效，请重新同步。');
  const matches = (course.progress?.[kind]?.items || []).filter(item => chaoxingAssessmentKey(item) === entryKey);
  const [item] = matches;
  if (matches.length !== 1 || item.title === '平台未提供名称') throw new Error('所选项目已变化，请重新同步。');
  if (item.completed !== false) return {status:'skipped',message:'该项目当前状态为「' + (item.status || '待确认') + '」。'};
  if (!selectableAssessment(item)) return {status:'skipped',message:'已过列表显示的截止时间，请同步后核对状态。'};

  signal.throwIfAborted();
  const context = await automation.ensureBrowser();
  if (!selectedAssessments.has(context)) selectedAssessments.set(context,new Map());
  const sessions = selectedAssessments.get(context);
  const key = JSON.stringify([course.id,new URL(course.href).searchParams.get('cpi'),kind,entryKey]);
  let session = sessions.get(key);
  const reviewClosed = session?.result?.status === 'review' &&
    (session.answerFrame.isDetached() || session.answerFrame.url() !== session.answerURL);
  const resumed = !!session?.pages.size && !reviewClosed;
  if (!resumed) {
    const {tabs} = await answerWindowPages(context);
    const existing = await findIdleChaoxingCourseTab(tabs,course,signal);
    const source = existing ?? await newChaoxingTab(context,'answer',tabs,signal);
    let prepared;
    try { prepared = await prepareChaoxingAssessment(source,course,kind,item,signal,{created:!existing}); }
    catch (error) {
      if (error.code === 'ASSESSMENT_UNAVAILABLE') return {status:'skipped',message:error.message};
      throw error;
    }
    // Keep each assessment's popup tracking on its own pages when reusing a course tab.
    for (const previous of sessions.values()) {
      previous.pages.get(prepared.page)?.();
    }
    session = {item:prepared.item,pages:new Map(),entrySteps:new Set(),sourcePage:prepared.page,
      sourceURL:prepared.page.url(),sourceFrame:prepared.frame};
    sessions.set(key,session);
    const track = page => {
      if (session.pages.has(page)) return;
      const untrack = () => {
        page.off('popup',track);
        page.off('close',untrack);
        session.pages.delete(page);
        if (!session.pages.size && sessions.get(key) === session) sessions.delete(key);
      };
      session.pages.set(page,untrack);
      if (page !== prepared.page) chaoxingWindows(context).answerPopups.add(page);
      openedCourses.set(page,course.id);
      page.on('popup',track);
      page.once('close',untrack);
    };
    track(prepared.page);
    await prepared.open();
  }
  signal.throwIfAborted();

  if (session.result?.status === 'confirm') {
    const received = await submissionReceipt(session.submittedFrame).isVisible().catch(() => false);
    if (received) session.result = {...session.result,status:'submitted',
      message:'已填答并核对 ' + session.result.answered + ' 题。学习通已显示提交成功。'};
  }
  if (session.result) return session.result;

  const options = {resumed,examTitle:kind === 'exams' ? session.item.title : undefined};
  let assessment = await findSelectedAssessment(session,course.id,signal,options);
  let confirmedPage;
  while (assessment?.stage === 'entrance' && assessment.actionable) {
    if (!await clickExamEntryStep(session,assessment,signal)) break;
    if (assessment.step === 'confirm') {
      confirmedPage = assessment.page;
      assessment = await inspectSelectedAssessment(session,course.id,signal,{...options,resumed:true});
      break;
    }
    assessment = await findSelectedAssessment(session,course.id,signal,options);
  }
  let verificationPage;
  if (assessment?.stage === 'verification' || (confirmedPage && !assessment?.snapshot)) {
    ({assessment,verificationPage} = await waitForAssessmentAfterEntry(session,course.id,signal,{
      assessment,confirmedPage,examTitle:options.examTitle,onPhase
    }));
  }
  if (!assessment?.snapshot) {
    const visible = assessment?.page ?? [...session.pages.keys()].reverse().find(page => !page.isClosed() && isChaoxing(page.url()));
    if (visible) await showBrowserPage(visible).catch(() => {});
    if (assessment?.stage === 'entrance') return {status:'manual',message:examEntryMessages[assessment.step]};
    return {status:'manual',message:verificationPage
      ? '验证窗口已关闭或离开学习通。请打开原试卷的答题页，再点击「继续答题」。'
      : confirmedPage ? '答题页暂未加载。请在答题窗口查看考试状态，再点击「继续答题」。'
      : '尚未进入所选项目的答题页。请在答题窗口核对项目并进入答题页，再点击「继续答题」。'};
  }
  signal.throwIfAborted();
  onPhase('answering');
  session.questionURL = assessment.frame.url();
  const originalURL = new URL(session.questionURL);
  const attemptId = /\/exam\/test\/reVersionTestStartNew\/?$/i.test(originalURL.pathname) ? originalURL.searchParams.get('id') : null;
  const stillSelected = frame => {
    if (courseReference(frame, course.id) === false) return false;
    const currentURL = new URL(frame.url());
    if (attemptId && currentURL.searchParams.get('id') !== attemptId) return false;
    const reference = entryReference(frame, session.item);
    return reference === true || reference !== false && currentURL.pathname === originalURL.pathname;
  };
  const result = await fillChaoxingAssessment(store,signal,assessment,stillSelected);
  if (result.status === 'manual') return result;
  session.result = result;
  session.answerFrame = assessment.frame;
  session.answerURL = assessment.frame.url();
  if (result.status === 'confirm') {
    session.submittedFrame = assessment.frame;
    await showBrowserPage(assessment.page).catch(() => {});
  }
  return result;
}
