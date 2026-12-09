import {setTimeout as delay} from 'node:timers/promises';
import {createBackgroundPage} from './browser-session.mjs';
import {assessmentDOM, isChaoxing, chaoxingCatalogURL, chaoxingSearchParams, courseIdentity} from './chaoxing-dom.mjs';
import {readPageActivityFromDOM} from './page-lifecycle.mjs';

export const sections = {
  chapters:{label:'章节', path:/\/mycourse\/(?:studentcourse|studyingcourse)\/?$/i},
  homework:{label:'作业', path:/\/work\/(?:list|worklist)\/?$/i},
  exams:{label:'考试', path:/\/exam\/(?:exam-list|examlist|test\/examcode\/examlist)\/?$/i}
};
const courseShell = /\/(?:visit\/stucoursemiddle|mycourse\/stu)\/?$/i;
const assessmentPath = /\/(?:work|exam(?:-ans)?|test)(?:\/|$)/i;
const nextControl = 'a, button, [role=button], [role=link]';
const nextLabel = /^\s*(下一页|下页|加载更多)\s*$/;
const listFilters = '.filter, .work-filter, .exam-filter';
const listPagers = '#page, .pagination, .pageDiv, .pagePosition, .page-box, .page-nav, [aria-label=分页]';
const datePart = '(\\d{4})[-/.年](\\d{1,2})[-/.月](\\d{1,2})(?:日\\s*|[T\\s]+)';
const clockPart = '(\\d{1,2})\\s*:\\s*(\\d{2})(?:\\s*:\\s*(\\d{2}))?';
const dateTime = new RegExp('^' + datePart + clockPart + '(Z|[+-]\\d{2}:?\\d{2})?(?!\\d)', 'i');
const timeRange = new RegExp(datePart + clockPart + '\\s*(?:至|到|~|—|–|-)\\s*(?:' + datePart + ')?' + clockPart + '(?!\\d)', 'i');
const submitted = /^(已完成|已提交|已交(?:作业|卷)?|已补交|已批阅|待批阅|未批阅|已评阅|待评阅|已评分|已评|待互评|互评中|已互评|已通过)$/;
const pending = /^(未完成|未提交|待提交|未交(?:作业|卷)?|未作答|待作答|未答题|未做|待做|待完成|已保存|作答中|答题中|进行中|未开始|未参加|未开考|缺考|已缺考|待重做|退回重做|重做中|已退回)$/;

function counts(completed, total) {
  if (Number.isSafeInteger(completed) && Number.isSafeInteger(total) && completed >= 0 && completed <= total) {
    return {completed, total};
  }
  return null;
}

function validDeadline(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
}

function assessmentItem({title,status,dueAt,dueEstimated,entryId}) {
  const label = status.normalize('NFKC').replace(/\s*\([^)]*\)\s*$/, '');
  const completed = submitted.test(label) ? true : pending.test(label) ? false : null;
  const item = {title,status,completed};
  if (typeof entryId === 'string' && /^[a-z][a-z0-9-]{0,19}:[\w.-]{1,100}$/i.test(entryId)) item.entryId = entryId;
  if (validDeadline(dueAt)) {
    item.dueAt = dueAt;
    if (dueEstimated === true) item.dueEstimated = true;
  }
  return item;
}

export function chaoxingAssessmentKey(item) {
  return item.entryId ? 'id:' + item.entryId : 'title:' + item.title;
}

function calendarTime(parts, zone) {
  const [year,month,day,hour,minute,second] = parts.map(value => Number(value ?? 0));
  if (year < 1970 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const timestamp = Date.UTC(year,month - 1,day,hour,minute,second);
  if (new Date(timestamp).getUTCDate() !== day) return null;
  if (!zone) return timestamp - 8 * 3600000;
  if (zone.toUpperCase() === 'Z') return timestamp;
  const digits = zone.slice(1).replace(':', '');
  const hours = Number(digits.slice(0, 2)), minutes = Number(digits.slice(2));
  if (hours > 23 || minutes > 59) return null;
  return timestamp - (zone[0] === '+' ? 1 : -1) * (hours * 60 + minutes) * 60000;
}

function remainingMilliseconds(text) {
  const clock = text.match(/^(?:(\d{1,5})\s*天\s*)?(\d{1,5})\s*:\s*([0-5]\d)\s*:\s*([0-5]\d)(?!\d)/);
  if (clock) {
    const [,days,hours,minutes,seconds] = clock;
    return (Number(days || 0) * 86400 + Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000;
  }
  const duration = text.match(/^(?:\d{1,5}\s*(?:天|小时|时|分钟|分|秒)\s*)+/)?.[0];
  if (!duration) return null;
  const seconds = {天:86400,小时:3600,时:3600,分钟:60,分:60,秒:1};
  return [...duration.matchAll(/(\d+)\s*(天|小时|时|分钟|分|秒)/g)]
    .reduce((sum, part) => sum + Number(part[1]) * seconds[part[2]], 0) * 1000;
}

function listDeadline({end, period, details}, readAt) {
  const endLabels = details.matchAll(/(?:截止|截至|结束|到期)(?:(?:时间|日期)(?:\s*\(北京时间\))?\s*:?\s*|\s*:\s*)/g);
  const endTexts = [end, ...Array.from(endLabels, label => details.slice(label.index + label[0].length))];
  for (const text of endTexts) {
    const match = text.match(dateTime);
    const dueAt = match && calendarTime(match.slice(1,7), match[7]);
    if (validDeadline(dueAt)) return {dueAt};
  }
  for (const text of [period, details]) {
    const match = text.match(timeRange);
    if (!match) continue;
    const start = calendarTime(match.slice(1,7));
    const endDate = match[7] ? match.slice(7,10) : match.slice(1,4);
    const dueAt = calendarTime([...endDate,...match.slice(10,13)]);
    if (validDeadline(start) && validDeadline(dueAt) && dueAt >= start) return {dueAt};
  }
  const countdowns = details.matchAll(/(?:距(?:离)?\s*(?:作业|考试)?(?:截止|结束)(?:时间)?\s*(?:还有|还剩|剩余)?|剩余(?:时间)?|还剩)\s*:?\s*约?\s*/g);
  for (const label of countdowns) {
    const prefix = details.slice(0, label.index).trimEnd();
    if (!label[0].startsWith('距') && /(?<!未)(?:开始|开考|开放|作答|答题)(?:时间|时长)?前?[:\s]*$/.test(prefix)) continue;
    const remaining = remainingMilliseconds(details.slice(label.index + label[0].length));
    if (remaining !== null && validDeadline(readAt + remaining)) return {dueAt:readAt + remaining,dueEstimated:true};
  }
  return {};
}

export function normalizeChaoxingProgress(progress) {
  const result = {};
  for (const key of Object.keys(sections)) {
    const entry = progress?.[key];
    const metric = counts(entry?.completed, entry?.total);
    if (metric) result[key] = metric;
    if (key === 'chapters' || !Array.isArray(entry?.items) || entry.items.length !== entry.total) continue;
    const items = entry.items;
    if (items.every(item => typeof item?.title === 'string' && item.title.trim() &&
      item.title.length <= 1000 && typeof item.status === 'string' && item.status.length <= 120)) {
      result[key] = {completed:metric?.completed ?? null, total:items.length, items:items.map(assessmentItem)};
    }
  }
  return result;
}

export function chapterProgress(text) {
  const value = text?.normalize('NFKC') || '';
  const match = value.match(/(?:已完成任务点|任务点进度)\s*:?\s*(\d+)\s*\/\s*(\d+)/);
  if (match) return counts(Number(match[1]), Number(match[2]));
  return /(?:暂无(?:课程)?章节|暂无任务点)/.test(value) ? counts(0, 0) : null;
}

// Only read the status column or status element in the published lists.
// Exam availability (such as 已结束) is separate from the learner's submission.
function readListDOM({kind, filters, pagers, target}, snapshot, href = location.href) {
  const doc = snapshot ?? document;
  if (doc.readyState === 'loading') return null;
  const visible = snapshot
    ? node => !node.closest('[hidden],[aria-hidden=true],[style*="display:none"],[style*="display: none"],[style*="visibility:hidden"],[style*="visibility: hidden"]')
    : node => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
  const display = value => (value || '').replace(/\s+/g, ' ').trim();
  const clean = value => display(value).normalize('NFKC');
  const statusText = node => {
    if (!node) return '';
    const label = node.cloneNode(true);
    label.querySelectorAll('a, button, [role=button], [hidden], [aria-hidden=true]').forEach(child => child.remove());
    return display(label.textContent) || display(node.innerText);
  };
  const text = (snapshot ? doc.body?.innerText || doc.documentElement?.innerText : doc.body?.innerText) || '';
  const body = clean(text);
  const aggregate = body.match(kind === 'homework'
    ? /(?:作业(?:完成|提交)?进度|完成进度|已完成作业|已提交作业)\s*:?\s*(\d+)\s*\/\s*(\d+)/
    : /(?:考试(?:完成|提交)?进度|已完成考试|已交卷)\s*:?\s*(\d+)\s*\/\s*(\d+)/);
  const summary = aggregate && {completed:Number(aggregate[1]),total:Number(aggregate[2])};

  const rows = [];
  const add = (row, title, state, endCell, periodCell) => {
    const name = display(title?.title || title?.innerText);
    const anchor = title?.closest('a[href]') || title?.querySelector('a[href]');
    const sources = [row.getAttribute('data'), row.getAttribute('data-url'), anchor?.getAttribute('href')];
    const fields = kind === 'homework' ? ['workid','taskrefid'] : ['examid','taskrefid','testid'];
    const ids = sources.flatMap(value => [...(value || '').matchAll(/[?&]([a-z]+)=([\w.-]{1,100})(?=$|[&#])/gi)]);
    const match = fields.map(field => ids.find(id => id[1].toLowerCase() === field)).find(Boolean);
    const rowId = row.getAttribute('data-id') || (/^(work|exam|task|test)[-_]/i.test(row.id) ? row.id : '');
    const entryId = match ? match[1].toLowerCase() + ':' + match[2] : /^[\w.-]{1,100}$/.test(rowId) ? 'row:' + rowId : undefined;
    const text = display(row.innerText);
    const status = statusText(state).slice(0,120);
    const deadline = {
      end:clean(endCell?.querySelector('time[datetime]')?.getAttribute('datetime') || endCell?.innerText),
      period:clean(periodCell?.innerText),
      details:clean(text.replace(display(title?.innerText), '')).slice(0, 2000)
    };
    rows.push({
      item:{title:(name || '平台未提供名称').slice(0,1000),status,entryId,deadline},
      key:entryId || JSON.stringify([name,status]),
      action:anchor && row.contains(anchor) ? anchor : title
    });
  };
  for (const table of doc.querySelectorAll('table')) {
    const headings = [...table.querySelectorAll('thead th, tr th')].map(node => clean(node.textContent));
    const column = headings.findIndex(label => /^(作答状态|答题状态|提交状态|完成状态|作业状态)$/.test(label));
    if (column < 0 && !(kind === 'exams' && table.matches('.dataTable'))) continue;
    const nameColumn = headings.findIndex(label => /^(名称|标题|试卷|(?:作业|考试|试卷)(?:名称|标题))$/.test(label));
    const nameIndex = nameColumn >= 0 ? nameColumn : /^(序号|编号)$/.test(headings[0] || '') || column < 0 ? 1 : 0;
    const endColumn = headings.findIndex(label => /(?:截止|结束|到期)(?:时间|日期)?(?:\(北京时间\))?$/.test(label));
    const periodColumn = headings.findIndex(label => /^(?:作业|考试|提交)?(?:时间|起止时间|时间范围)$/.test(label));
    for (const row of table.querySelectorAll('tbody tr, tr.dataTr')) {
      const cells = row.querySelectorAll(':scope > td, :scope > th');
      const cell = cells[column < 0 ? 5 : column];
      if (visible(row) && cell?.tagName === 'TD' && cells.length > 1) {
        add(row, cells[nameIndex], cell, cells[endColumn], cells[periodColumn]);
      }
    }
  }
  const list = kind === 'homework'
    ? 'li[onclick*="goTask("], .work-list > li, li:has(.workTit), li:has(> div[role=option] > .status), li:has(.right-content .overHidden2)'
    : '.ks_list > li, .exam-list > li, li:has(.right-content .overHidden2), li:has(.overHidden2):has(.status)';
  const status = kind === 'homework'
    ? '.work-status, .status, div[role=option] > span'
    : '.ks_state, .answer-status, .exam-answer-status, .status';
  for (const row of doc.querySelectorAll(list)) {
    if (!visible(row)) continue;
    const label = [...row.querySelectorAll(status)].find(visible);
    const title = row.querySelector('.overHidden2, .workTit, .work-title, .exam-title, dt, h3') ||
      [...row.querySelectorAll('p, a')].find(node => node !== label && !node.contains(label) && visible(node));
    add(row, title, label);
  }
  if (target) {
    if (href !== target.url) return null;
    const matches = rows.filter(({item}) => item.title === target.title && (!target.entryId || item.entryId === target.entryId));
    if (matches.length !== 1) return null;
    const {item, action} = matches[0];
    const label = item.status.normalize('NFKC').replace(/\s*\([^)]*\)\s*$/, '');
    return action && visible(action) && !action.closest('[disabled],[aria-disabled=true],.disabled') &&
      new RegExp(target.pending).test(label) ? action : null;
  }
  const filterRoots = [...doc.querySelectorAll(filters)].filter(visible);
  const options = filterRoots.flatMap(root => [...root.querySelectorAll('input:checked,[aria-checked=true],[aria-selected=true],.active,.selected,.checked')]);
  const selectedFilter = options.map(node => clean(node.labels?.[0]?.innerText || node.getAttribute('aria-label') ||
    node.closest('label, .operate-list-group')?.innerText || node.innerText)).find(label => /^(全部|未完成|已完成)$/.test(label));
  const filtered = selectedFilter === '未完成' || selectedFilter === '已完成';
  const empty = kind === 'homework' ? /^(?:暂无|没有|还没有)作业[。！!]?$/ : /^(?:暂无|没有|还没有)考试[。！!]?$/;
  if (!rows.length && !filtered && summary?.total !== 0 && !text.split('\n').some(line => empty.test(clean(line))) &&
      !(snapshot && [...doc.querySelectorAll('p, span')].some(node => visible(node) && empty.test(clean(node.textContent))))) return null;

  const pages = body.match(/(?:共\s*(\d+)\s*页|第\s*\d+\s*\/\s*(\d+)\s*页)/);
  const total = body.match(kind === 'homework' ? /共\s*(\d+)\s*(?:份|项|个|条)\s*(?:作业)?/ : /共\s*(\d+)\s*(?:场|次|项|个|条)\s*(?:考试)?/);
  const pagination = [...doc.querySelectorAll(pagers)].filter(visible);
  const selected = pagination.map(pager => clean(pager.querySelector('.active,.current,.curr,.xl-active,.xl-current,[aria-current=page]')?.innerText))
    .find(value => /^\d+$/.test(value));
  const query = new URL(href).searchParams;
  const pageNumber = selected || query.get('pageNum') || query.get('page') || '';
  const numbered = pagination.flatMap(pager => [...pager.querySelectorAll('a, button, [role=button]')]).filter(visible)
    .map(node => clean(node.innerText)).filter(label => /^\d+$/.test(label)).map(Number);
  const rowKeys = rows.map(row => row.key);
  return {
    items:rows.map(row => row.item),
    rowKeys,
    signature:JSON.stringify([pageNumber,selectedFilter,rowKeys]),
    documentTime:performance.timeOrigin,
    readAt:Date.now(),
    summary,
    filtered,
    expected:summary?.total ?? (total ? Number(total[1]) : null),
    pageCount:Number(pages?.[1] || pages?.[2]) || null,
    numberedPagesRemain:numbered.some(value => value > Number(pageNumber)),
    nextPageNumber:pageNumber && numbered.includes(Number(pageNumber) + 1) ? Number(pageNumber) + 1 : null
  };
}

export function readChaoxingListSnapshot(kind, document, url) {
  return readListDOM({kind,filters:listFilters,pagers:listPagers},document,url);
}

function listItems(data) {
  return data.items.map(({deadline,...item}) => assessmentItem({...item,...listDeadline(deadline,data.readAt)}));
}

function arrayProgress(items, summary) {
  const aggregate = counts(summary?.completed,summary?.total);
  if (aggregate?.total === items.length) return {...aggregate,items};
  const completed = items.some(item => item.completed === null) ? null : items.filter(item => item.completed).length;
  return {completed,total:items.length,items};
}

export function mergeChaoxingListSnapshots(snapshots) {
  const expected = new Set(snapshots.map(data => data.expected).filter(total => total !== null));
  const items = snapshots.flatMap(listItems);
  if (snapshots.some(data => data.filtered || data.pageCount && data.pageCount !== snapshots.length) ||
      expected.size > 1 || expected.size === 1 && !expected.has(items.length)) return null;
  return arrayProgress(items,snapshots[0].summary);
}

function framesInCourse(page, courseId) {
  const [course, group] = courseId.split(':');
  return page.frames().filter(frame => {
    for (let current = frame; current; current = current.parentFrame()) {
      if (!isChaoxing(current.url())) return false;
      const {searchParams} = new URL(current.url().toLowerCase());
      const id = searchParams.get('courseid') || searchParams.get('moocid');
      const classId = searchParams.get('clazzid') || searchParams.get('classid');
      if (id && id !== course || group && classId && classId !== group) return false;
    }
    return true;
  });
}

function isCourseSection(path) {
  return Object.values(sections).some(section => section.path.test(path));
}

export function chaoxingCourseTabs(pages, course) {
  const cpi = chaoxingSearchParams(course.href).get('cpi');
  return pages.filter(page => {
    const href = page.url();
    if (page.isClosed() || courseIdentity(href, isCourseSection) !== course.id) return false;
    const currentCpi = chaoxingSearchParams(href).get('cpi');
    return !cpi || !currentCpi || cpi === currentCpi;
  });
}

export async function frameVisible(frame) {
  if (!frame.parentFrame()) return true;
  const element = await frame.frameElement().catch(() => null);
  if (!element) return false;
  try { return await element.isVisible() && await frameVisible(frame.parentFrame()); }
  catch { return false; }
  finally { await element.dispose().catch(() => {}); }
}

async function hasActiveCourseContent(frame) {
  const href = frame.url();
  if (!isChaoxing(href) || !await frameVisible(frame)) return false;
  const {pathname} = new URL(href);
  if (assessmentPath.test(pathname) && !isCourseSection(pathname)) return true;
  try {
    if (await frame.evaluate(assessmentDOM, {checkActive:true})) return true;
    const {draft,playing} = await frame.evaluate(readPageActivityFromDOM);
    // Course navigation and list filters can have selected choices without a draft.
    return playing || draft && !courseShell.test(pathname) && !isCourseSection(pathname);
  } catch { return true; }
}

export async function findIdleChaoxingCourseTab(pages, course, signal) {
  for (const page of chaoxingCourseTabs(pages, course)) {
    const href = page.url();
    const active = await Promise.all(page.frames().map(hasActiveCourseContent));
    signal.throwIfAborted();
    if (!page.isClosed() && page.url() === href && !active.some(Boolean)) return page;
  }
  return null;
}

async function waitForValue(read, signal, timeout = 6500) {
  const until = Date.now() + timeout;
  do {
    signal.throwIfAborted();
    const value = await read();
    if (value) return value;
    await delay(200, undefined, {signal});
  } while (Date.now() < until);
  return null;
}

async function sectionData(page, courseId, kind, previous) {
  for (const frame of framesInCourse(page, courseId)) {
    const path = new URL(frame.url()).pathname;
    if (!sections[kind].path.test(path) || !await frameVisible(frame)) continue;
    const data = kind === 'chapters'
      ? chapterProgress(await frame.locator('body').innerText({timeout:1500}).catch(() => ''))
      : await frame.evaluate(readListDOM, {kind, filters:listFilters, pagers:listPagers}).catch(() => null);
    if (data && (!previous || data.signature !== previous)) return {frame, data};
  }
  return null;
}

export async function openSection(page, courseId, kind, signal) {
  const existing = await sectionData(page, courseId, kind);
  if (existing) return existing;
  const name = sections[kind].label;
  const control = await waitForValue(async () => {
    for (const frame of framesInCourse(page, courseId)) {
      if (!courseShell.test(new URL(frame.url()).pathname) || !await frameVisible(frame)) continue;
      const options = frame.getByRole('link', {name, exact:true})
        .or(frame.getByRole('tab', {name, exact:true}))
        .or(frame.getByRole('button', {name, exact:true}))
        .and(frame.locator('#boxscrollleft *, li[id^=nav_] *, nav *, [role=tab]'));
      if (await options.count().catch(() => 0) === 1) return options;
    }
    return null;
  }, signal, 5000);
  signal.throwIfAborted();
  if (control) {
    // Activate only the selected list tab, never an item or a start button.
    await control.click({timeout:2800}).catch(() => {});
  }
  return waitForValue(() => sectionData(page, courseId, kind), signal, control ? 6500 : 1200);
}

async function showAllAssessments(page, courseId, kind, first, signal) {
  if (!first?.data.filtered) return first;
  const all = first.frame.locator(listFilters).getByText('全部', {exact:true}).and(first.frame.locator(':visible'));
  if (await all.count() !== 1) return null;
  signal.throwIfAborted();
  await all.click({timeout:2600});
  return waitForValue(async () => {
    const snapshot = await sectionData(page, courseId, kind, first.data.signature);
    return snapshot && !snapshot.data.filtered ? snapshot : null;
  }, signal, 5000);
}

async function nextAssessmentPage(page, courseId, kind, {data,frame}, signal) {
  const enabled = frame.locator(':visible:not([disabled],[aria-disabled=true],.disabled,.disabled *,.xl-disabled,.xl-disabled *,[aria-disabled=true] *)');
  const pager = frame.locator(listPagers);
  // The course lists also use an unlabeled arrow in their shared pagination widget.
  const xlNext = pager.locator('.xl-nextPage:visible');
  let next = pager.locator(nextControl).filter({hasText:nextLabel})
    .or(frame.locator('[aria-label="下一页"],[title="下一页"]')).or(xlNext).and(enabled);
  const atLastPage = await xlNext.count() > 0 && await xlNext.and(enabled).count() === 0;
  if (!await next.count() && !atLastPage && data.nextPageNumber) {
    next = pager.locator(nextControl)
      .filter({hasText:new RegExp('^\\s*' + data.nextPageNumber + '\\s*$')}).and(enabled);
  }
  if (!await next.count()) return {end:true,unreadPages:!atLastPage && data.numberedPagesRemain};
  signal.throwIfAborted();
  await next.first().click({timeout:4800});
  // The widget highlights the next page before the new rows arrive.
  const snapshot = await waitForValue(async () => {
    const candidate = await sectionData(page, courseId, kind, data.signature);
    if (!candidate) return null;
    const keys = candidate.data.rowKeys;
    const rowsChanged = keys.length !== data.rowKeys.length || keys.some((key,index) => key !== data.rowKeys[index]);
    return rowsChanged || candidate.data.documentTime !== data.documentTime ? candidate : null;
  }, signal, 9000);
  return {snapshot};
}

async function listProgress(page, courseId, kind, first, signal) {
  let current = await showAllAssessments(page, courseId, kind, first, signal);
  let expected = null, pageCount = null, summary;
  const items = [];
  const seen = new Set();
  while (current && !seen.has(current.data.signature)) {
    signal.throwIfAborted();
    const {data} = current;
    if (data.filtered) return null;
    seen.add(data.signature);
    items.push(...listItems(data));
    if (expected !== null && data.expected !== null && expected !== data.expected) return null;
    expected = data.expected ?? expected;
    pageCount = data.pageCount ?? pageCount;
    summary ||= data.summary;
    const next = await nextAssessmentPage(page, courseId, kind, current, signal);
    if (next.end) {
      if (expected !== null && expected !== items.length || pageCount !== null && pageCount !== seen.size || next.unreadPages) return null;
      return arrayProgress(items, summary);
    }
    current = next.snapshot;
    // "加载更多" may extend the same list instead of replacing the current page.
    if (current?.data.rowKeys.length > data.rowKeys.length &&
        data.rowKeys.every((key, index) => key === current.data.rowKeys[index])) {
      items.length -= data.items.length;
    }
  }
  return null;
}

async function visitCourse(page, course, referer, signal) {
  signal.throwIfAborted();
  const previous = page.url();
  // The course entry can hand off to another document before DOMContentLoaded.
  const navigationError = await page.goto(course.href, {waitUntil:'commit',timeout:20000,referer}).then(() => null, error => error);
  const ready = await waitForValue(async () => {
    if (isChaoxing(page.url()) && /^passport/i.test(new URL(page.url()).hostname)) return 'login';
    if (navigationError && page.url() === previous) return null;
    const paths = framesInCourse(page, course.id).map(frame => new URL(frame.url()).pathname);
    return paths.some(path => courseShell.test(path) || isCourseSection(path)) ? 'course' : null;
  }, signal, 6500);
  if (ready === 'login') throw new Error('请在学习通专用窗口完成登录，再试一次。');
  if (!ready) {
    const code = navigationError?.message.match(/net::(ERR_[A-Z_]+)/)?.[1];
    throw new Error('学习通课程页加载失败' + (code ? '（' + code + '）' : '') + '，请稍后重试。');
  }
}

export async function readChaoxingCourseProgress(context, course, signal, kinds = Object.keys(sections)) {
  signal.throwIfAborted();
  const referer = chaoxingCatalogURL(context);
  const page = await createBackgroundPage(context,{signal}).catch(cause => {
    signal.throwIfAborted();
    throw new Error('无法打开学习通后台标签页，请打开学习通专用窗口后重试。', {cause});
  });
  const close = () => page.close({runBeforeUnload:false}).catch(() => {});
  const abort = () => { void close(); };
  signal.addEventListener('abort', abort, {once:true});
  try {
    await visitCourse(page, course, referer, signal);
    const progress = {};
    for (const kind of kinds) {
      const result = await openSection(page, course.id, kind, signal).catch(() => null);
      const metric = kind === 'chapters'
        ? result?.data
        : result && await listProgress(page, course.id, kind, result, signal).catch(() => null);
      if (metric) progress[kind] = metric;
      if (signal.aborted) break;
    }
    return progress;
  } finally {
    signal.removeEventListener('abort', abort);
    await close();
  }
}

export async function prepareChaoxingAssessment(page, course, kind, selected, signal, {created} = {}) {
  const referer = chaoxingCatalogURL(page.context());
  const closeIfCreated = async () => {
    if (created) await page.close({runBeforeUnload:false}).catch(() => {});
  };
  const abort = () => { void closeIfCreated(); };
  signal.addEventListener('abort', abort, {once:true});
  try {
    await visitCourse(page, course, referer, signal);
    let first = await openSection(page, course.id, kind, signal);
    if (!first) throw new Error('未能读到该课程的' + sections[kind].label + '列表。');

    let item = selected;
    if (!item.entryId) {
      // Older saved records only have names. Check the entire live list before using one.
      const live = await listProgress(page, course.id, kind, first, signal);
      if (!live) throw new Error('列表未完整加载，无法核对所选项目。');
      const matches = live.items.filter(row => row.title === selected.title);
      if (matches.length !== 1) throw new Error('无法在课程列表中唯一定位该项目，请重新同步。');
      item = matches[0];
      await visitCourse(page, course, referer, signal);
      first = await openSection(page, course.id, kind, signal);
    }

    const seen = new Set();
    let current = await showAllAssessments(page, course.id, kind, first, signal);
    while (current && !current.data.filtered && !seen.has(current.data.signature)) {
      signal.throwIfAborted();
      const {data,frame} = current;
      seen.add(data.signature);
      const matched = data.items.filter(row => row.title === item.title && (!item.entryId || row.entryId === item.entryId));
      if (matched.length > 1) throw new Error('课程列表中存在重复的项目入口，请在学习通核对。');
      if (matched.length === 1) {
        if (assessmentItem(matched[0]).completed !== false) {
          throw Object.assign(new Error('该项目当前状态为「' + (matched[0].status || '待确认') + '」。'),{code:'ASSESSMENT_UNAVAILABLE'});
        }
        const target = {url:frame.url(),title:item.title,entryId:item.entryId,pending:pending.source};
        return {
          page,frame,item,
          async open() {
            signal.throwIfAborted();
            const handle = await frame.evaluateHandle(readListDOM,{kind,filters:listFilters,pagers:listPagers,target});
            try {
              const action = handle.asElement();
              if (!action) throw new Error('项目入口已变化，请重新同步。');
              signal.throwIfAborted();
              await action.click({timeout:4500});
            } finally { await handle.dispose().catch(() => {}); }
          }
        };
      }
      current = (await nextAssessmentPage(page, course.id, kind, current, signal)).snapshot;
    }
    throw new Error('学习通列表中未找到所选项目，请重新同步。');
  } catch (error) {
    await closeIfCreated();
    signal.throwIfAborted();
    throw error;
  } finally { signal.removeEventListener('abort', abort); }
}
