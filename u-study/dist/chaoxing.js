(() => {
  const element = name => document.getElementById('chaoxing-' + name);
  const nav = [...document.querySelectorAll('[data-cx-view]')];
  const metrics = [
    ['chapters', '章节学习进度', '暂无任务点'],
    ['homework', '作业进度', '暂无作业'],
    ['exams', '考试进度', '暂无考试']
  ];
  const assessmentTypes = [['homework','作业'],['exams','考试']];
  const selectedAssessments = new Set();
  const statusOrder = {pending:0,unknown:1,complete:2};
  const beijingDate = new Intl.DateTimeFormat('zh-CN', {
    timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', hourCycle:'h23'
  });
  let courses = [], controller, batch, synced = false, deadlineOrder = 1;

  function show(view) {
    for (const button of nav) {
      const active = button.dataset.cxView === view;
      element(button.dataset.cxView).hidden = !active;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    const label = view === 'courses' ? '我的课程' : '自动答题';
    element('breadcrumb').textContent = label;
    document.title = '学习通 · ' + label;
  }
  nav.forEach(button => button.onclick = () => show(button.dataset.cxView));

  function renderMetric([key, name, empty], progress) {
    const row = document.createElement('div');
    row.className = 'cx-course-metric';
    row.innerHTML = '<div class="progress-label"><span></span><strong></strong></div><div class="progress-track"><span></span></div>';
    row.querySelector('.progress-label span').textContent = name;
    const metric = progress?.[key];
    const bar = row.querySelector('.progress-track');
    const value = row.querySelector('strong');
    if (metric?.total > 0 && Number.isInteger(metric.completed)) {
      const ratio = metric.completed * 100 / metric.total;
      const percentage = Math.floor(ratio);
      value.textContent = metric.completed + '/' + metric.total + ' · ' + percentage + '%';
      bar.firstElementChild.style.width = ratio + '%';
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-label', name);
      bar.setAttribute('aria-valuenow', percentage);
      bar.setAttribute('aria-valuetext', value.textContent);
    } else {
      value.textContent = metric?.total > 0 ? '待确认 · ' + metric.total + ' 项' : metric ? empty : '未读取';
      bar.setAttribute('aria-hidden', 'true');
    }
    return row;
  }

  function renderAssessmentList(name, metric) {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    heading.textContent = name + (metric?.items?.length ? ' · ' + metric.items.length + ' 项' : '');
    section.append(heading);
    if (!metric?.items?.length) {
      const note = document.createElement('p');
      note.className = 'cx-assessment-note';
      note.textContent = metric?.total === 0 ? '暂无' + name : '尚未读取' + name + '明细';
      section.append(note);
      return section;
    }
    const list = document.createElement('ul');
    for (const {title,status} of metric.items) {
      const item = document.createElement('li');
      const label = document.createElement('strong');
      const state = document.createElement('span');
      label.textContent = title;
      state.textContent = status || '状态未提供';
      item.append(label, state);
      list.append(item);
    }
    section.append(list);
    return section;
  }

  function assessmentStatus(item) {
    if (item.completed === true) return 'complete';
    if (item.completed === false) return 'pending';
    return 'unknown';
  }

  function remainingTime(dueAt, now) {
    const delay = dueAt - now;
    if (delay <= 0) return '已截止';
    const minutes = Math.floor(delay / 60000);
    if (!minutes) return '不足 1 分钟';
    const hours = Math.floor(minutes / 60);
    return '剩余 ' + (hours ? hours + ' 小时 ' : '') + minutes % 60 + ' 分钟';
  }

  function updateAssessmentTimes() {
    const overview = element('assessments');
    if (document.hidden || document.body.dataset.platform !== 'chaoxing' || overview.hidden || !overview.open) return;
    const now = Date.now();
    for (const cell of element('assessment-rows').querySelectorAll('[data-due-at]')) {
      cell.textContent = remainingTime(Number(cell.dataset.dueAt), now);
    }
  }

  function assessmentRow(item, now) {
    const cell = (text, tag = 'td') => {
      const node = document.createElement(tag);
      node.setAttribute('role', tag === 'th' ? 'rowheader' : 'cell');
      node.textContent = text;
      return node;
    };
    const row = document.createElement('tr');
    row.setAttribute('role', 'row');
    const choice = cell('');
    choice.className = 'cx-assessment-choice';
    if (item.selectable) {
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.selectionKey = item.selectionKey;
      checkbox.setAttribute('aria-label', '选择「' + item.title + '」');
      checkbox.onchange = () => {
        if (checkbox.checked) selectedAssessments.add(item.selectionKey);
        else selectedAssessments.delete(item.selectionKey);
        updateAssessmentSelection();
      };
      choice.append(checkbox);
    }
    const name = cell(item.title, 'th');
    name.scope = 'row';
    const status = cell(item.status || '状态未提供');
    status.dataset.status = item.state;
    const expired = /^(已过期|已截止|已结束)$/.test(item.status?.trim());
    const deadline = cell('暂无时间');
    const remaining = cell(expired ? '已截止' : '—');
    if (Number.isFinite(item.dueAt)) {
      const time = document.createElement('time');
      time.dateTime = new Date(item.dueAt).toISOString();
      time.textContent = beijingDate.format(item.dueAt).replaceAll('/', '-');
      deadline.replaceChildren(time);
      if (item.dueEstimated) deadline.append('（估算）');
      if (!expired) {
        remaining.textContent = remainingTime(item.dueAt, now);
        remaining.dataset.dueAt = String(item.dueAt);
      }
    }
    row.append(choice, cell(item.subject), cell(item.type), name, status, deadline, remaining);
    return row;
  }

  function orderedAssessments() {
    const rows = courses.flatMap(course => assessmentTypes.flatMap(([kind,type]) =>
      (course.progress?.[kind]?.items || []).map(item => ({
        ...item, kind, type, courseId:course.id, subject:course.title, state:assessmentStatus(item),
        selectionKey:JSON.stringify([course.id,kind,item.entryKey])
      }))));
    return rows.sort((a,b) => {
      const state = statusOrder[a.state] - statusOrder[b.state];
      if (state) return state;
      if (a.dueAt == null || b.dueAt == null) return Number(a.dueAt == null) - Number(b.dueAt == null);
      return (a.dueAt - b.dueAt) * deadlineOrder;
    });
  }

  function assessmentCheckboxes() {
    return [...element('assessment-rows').querySelectorAll('input[data-selection-key]')];
  }

  function updateAssessmentSelection() {
    const checkboxes = assessmentCheckboxes();
    const locked = !!controller || !!batch;
    for (const checkbox of checkboxes) {
      checkbox.checked = selectedAssessments.has(checkbox.dataset.selectionKey);
      checkbox.disabled = locked;
    }
    const checked = checkboxes.filter(checkbox => checkbox.checked).length;
    const all = element('select-visible');
    all.checked = !!checked && checked === checkboxes.length;
    all.indeterminate = checked > 0 && !all.checked;
    all.disabled = locked || !checkboxes.length;
    const count = selectedAssessments.size;
    element('selected-count').textContent = '已选 ' + count + ' 项';
    element('clear-selection').disabled = locked || !count;
    const start = element('run-selection');
    start.textContent = batch?.waiting ? '继续答题' : '批量自动答题';
    start.disabled = !!controller || (batch ? !batch.waiting : !count);
    element('skip-item').hidden = !batch?.waiting || !!controller;
    element('stop-selection').hidden = !batch;
  }

  function renderAssessments() {
    const overview = element('assessments');
    overview.hidden = !courses.length;
    const rows = orderedAssessments();
    const selectable = new Set(rows.filter(item => item.selectable).map(item => item.selectionKey));
    for (const key of selectedAssessments) if (!selectable.has(key)) selectedAssessments.delete(key);
    if (overview.hidden) return;
    const courseFilter = element('assessment-course').value;
    const typeFilter = element('assessment-type').value;
    const statusFilter = element('assessment-status').value;
    const shown = rows.filter(item => (!courseFilter || item.courseId === courseFilter) &&
      (!typeFilter || item.kind === typeFilter) && (!statusFilter || item.state === statusFilter));
    const homework = rows.filter(item => item.kind === 'homework').length;
    const withDeadline = rows.filter(item => Number.isFinite(item.dueAt)).length;
    element('assessment-counts').textContent = '已读取 ' + rows.length + ' 条 · 当前显示 ' + shown.length +
      ' 条 · 作业 ' + homework + ' · 考试 ' + (rows.length - homework) + ' · 有截止时间 ' + withDeadline + ' 条';
    const now = Date.now();
    const fragment = document.createDocumentFragment();
    for (const item of shown) fragment.append(assessmentRow(item, now));
    element('assessment-rows').replaceChildren(fragment);

    element('assessment-filters').hidden = !rows.length;
    element('batch-tools').hidden = !rows.length;
    if (rows.some(item => item.completed === false && typeof item.selectable !== 'boolean')) {
      const status = element('batch-status');
      status.textContent = '安全退出并重新打开工作台后即可使用批量答题。';
      status.hidden = false;
    }
    updateAssessmentSelection();
    element('assessment-table').hidden = !shown.length;
    const empty = element('assessment-empty');
    empty.hidden = !!shown.length;
    if (empty.hidden) return;
    const incomplete = courses.some(course => assessmentTypes.some(([kind]) => !Array.isArray(course.progress?.[kind]?.items)));
    empty.textContent = rows.length ? '没有符合当前筛选条件的作业或考试。'
      : !element('scan-progress').hidden ? '正在读取作业和考试明细…'
      : incomplete ? '同步课程后可查看作业和考试明细。' : '暂无作业或考试。';
  }

  function renderCards() {
    const search = element('search').value.trim().toLocaleLowerCase();
    const grid = element('grid');
    const openDetails = new Set([...grid.querySelectorAll('.cx-assessment-details[open]')].map(details => details.dataset.courseId));
    const cards = document.createDocumentFragment();
    for (const [index, course] of courses.entries()) {
      const {title, metadata, progress} = course;
      const byline = [metadata?.school, metadata?.teacher].filter(Boolean).join(' · ');
      if (![title, metadata?.className, byline].join(' ').toLocaleLowerCase().includes(search)) continue;
      const card = element('card').content.firstElementChild.cloneNode(true);
      const heading = card.querySelector('h2');
      heading.textContent = heading.title = title;
      const group = card.querySelector('.course-group');
      group.hidden = !metadata?.className && !byline;
      group.firstElementChild.textContent = metadata?.className || '';
      group.lastElementChild.textContent = byline;
      const book = title.split(/[·（(]/)[0].trim() || title;
      card.insertAdjacentHTML('afterbegin', UStudyCourseCover({title, book, english:'', volume:'学习通 · 课程学习'}, index));
      card.querySelector('.cx-course-progress').append(...metrics.map(metric => renderMetric(metric, progress)));
      const details = card.querySelector('.cx-assessment-details');
      details.dataset.courseId = course.id;
      details.open = openDetails.has(course.id);
      const lists = details.querySelector('.cx-assessment-lists');
      const showLists = () => {
        if (details.open && !lists.childElementCount) {
          lists.append(renderAssessmentList('作业',progress?.homework),renderAssessmentList('考试',progress?.exams));
        }
      };
      showLists();
      details.addEventListener('toggle', showLists);
      details.querySelector('summary').addEventListener('click', () => {
        if (!details.open && !controller && ['homework','exams'].some(kind => !Array.isArray(progress?.[kind]?.items))) {
          void perform('progress', course.id, 'courses');
        }
      });
      card.querySelectorAll('button').forEach(button => button.disabled = !!controller || !!batch);
      const refresh = card.querySelector('[data-cx-refresh]');
      refresh.setAttribute('aria-label', '刷新进度 · ' + title);
      refresh.onclick = () => perform('progress', course.id, 'courses');
      card.querySelector('[data-cx-open]').onclick = () => perform('open', course.id, 'courses');
      const answer = card.querySelector('[data-cx-answer]');
      answer.prepend(nav.find(button => button.dataset.cxView === 'tasks').querySelector('svg').cloneNode(true));
      answer.onclick = () => {
        element('course').value = course.id;
        show('tasks');
        void perform('open-answer', course.id, 'tasks');
      };
      cards.append(card);
    }
    element('empty').hidden = cards.childElementCount > 0;
    grid.replaceChildren(cards);
    element('empty-title').textContent = courses.length ? '没有匹配的课程' : '尚未同步学习通课程';
    element('empty').querySelector('p').textContent = courses.length ? '试试其他课程名称。' : '在学习通打开「我学的课」，回到这里同步当前列表。';
    element('home').hidden = !!courses.length;
    element('catalog').hidden = !courses.length;
  }

  function setCourses(list) {
    courses = list;
    element('count').textContent = String(list.length);
    element('count').hidden = false;
    const select = element('course'), previous = select.value;
    select.replaceChildren(new Option('使用答题窗口中的题页', ''), ...list.map(row => new Option(row.title, row.id)));
    if (list.some(row => row.id === previous)) select.value = previous;
    const assessmentCourse = element('assessment-course');
    const previousFilter = assessmentCourse.value;
    assessmentCourse.replaceChildren(new Option('全部科目', ''), ...list.map(row => new Option(row.title, row.id)));
    if (list.some(row => row.id === previousFilter)) assessmentCourse.value = previousFilter;
    renderAssessments();
    renderCards();
  }
  function setBusy(busy, action) {
    const locked = busy || !!batch;
    for (const id of ['sync','home','catalog','run','open','course']) element(id).disabled = locked;
    element('grid').querySelectorAll('button').forEach(button => button.disabled = locked);
    element('stop').hidden = !busy || action !== 'run';
    element('stop-sync').hidden = !busy || action !== 'sync';
    updateAssessmentSelection();
  }

  async function request(action, courseId, signal, details) {
    const response = await UStudyService.fetchLocal('/chaoxing/' + action, {
      method:'POST', headers:{'Content-Type':'application/json','X-UStudy':'1'}, body:JSON.stringify({courseId,...details}), signal
    });
    if (response.status === 404 && ['run-item','open-answer'].includes(action)) {
      const feature = action === 'open-answer' ? '答题窗口' : '批量答题';
      throw Object.assign(new Error('请重新启动工作台以加载' + feature + '。'),{code:'RESTART_REQUIRED'});
    }
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error || '操作失败，请检查学习通窗口。'), {status:response.status});
    if (action === 'progress' && !Array.isArray(result.refreshed)) {
      throw Object.assign(new Error('后台需要重新启动才能读取课程明细。请安全退出后重新打开工作台。'), {code:'RESTART_REQUIRED'});
    }
    return result;
  }

  function updateCourse(course) {
    synced = true;
    courses = courses.map(previous => previous.id === course.id ? course : previous);
    renderAssessments();
    renderCards();
  }

  async function syncAllCourses(signal) {
    const startedAt = performance.now();
    const progress = element('scan-progress');
    const report = element('scan-report');
    const log = element('scan-log');
    progress.removeAttribute('value');
    progress.hidden = false;
    report.hidden = true;
    log.replaceChildren();
    try {
      const {courses:list,details,timedOut} = await request('sync', undefined, signal);
      if (!Array.isArray(details)) throw new Error('请重新启动工作台以加载新版课程同步。');
      synced = true;
      setCourses(list);
      const byCourse = new Map(details.map(({id,refreshed}) => [id,refreshed]));
      let finished = 0, warnings = 0;
      log.replaceChildren(...list.map(course => {
        const refreshed = byCourse.get(course.id) || [];
        const readAssessments = assessmentTypes.every(([kind]) => refreshed.includes(kind));
        const missingChapters = !refreshed.includes('chapters');
        if (readAssessments) finished++;
        if (!readAssessments || missingChapters) warnings++;
        const detail = assessmentTypes.map(([kind,label]) => refreshed.includes(kind)
          ? label + ' ' + course.progress[kind].items.length + ' 条' : label + '暂未读到');
        if (missingChapters) detail.push('章节暂未读到');
        const entry = document.createElement('li');
        entry.toggleAttribute('data-warning', !readAssessments || missingChapters);
        entry.textContent = [course.title,...detail].join(' · ');
        return entry;
      }));
      report.hidden = !list.length;
      const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
      return '已同步 ' + list.length + ' 门课程，' + finished + ' 门已读取作业和考试明细。用时 ' + seconds +
        ' 秒 · ' + warnings + ' 条提示。' + (timedOut && warnings ? '部分页面响应超时，已保留上次读取的明细。' : '');
    } finally {
      progress.hidden = true;
    }
  }

  async function perform(action, courseId, view) {
    if (controller || batch) return;
    controller = new AbortController();
    setBusy(true, action);
    const status = element(view === 'courses' ? 'course-status' : 'status');
    status.textContent = {
      open:'正在打开作业查看窗口…',
      'open-answer':'正在打开答题窗口…',
      sync:'正在同步课程进度、作业和考试明细…',
      progress:'正在读取所选课程的章节学习、作业和考试进度…',
      run:'正在逐题填答，可在答题窗口查看进度。'
    }[action];
    if (view === 'tasks') element('phase').textContent = action === 'open-answer' ? '正在打开窗口' : '正在填答';
    try {
      if (action === 'sync') {
        status.textContent = await syncAllCourses(controller.signal);
        return;
      }
      const result = await request(action, courseId, controller.signal);
      if (result.course) updateCourse(result.course);
      if (view === 'tasks') element('phase').textContent = action === 'open-answer' ? '等待进入题页' : '填答结果';
      status.textContent = result.message;
    } catch (error) {
      if (view === 'tasks') element('phase').textContent = controller.signal.aborted ? '已停止' : '需要处理';
      status.textContent = controller.signal.aborted
        ? action === 'sync' ? '已停止同步，已读取的课程明细已保留。' : '已停止，请在学习通查看已填内容。'
        : error.message;
    } finally {
      controller = null;
      setBusy(false);
    }
  }

  function addBatchResult(item, message, warning = false) {
    const entry = document.createElement('li');
    entry.textContent = item.title + ' · ' + message;
    entry.toggleAttribute('data-warning', warning);
    element('batch-log').append(entry);
    element('batch-report').hidden = false;
  }

  function batchProgress(item) {
    return '第 ' + (batch.index + 1) + '/' + batch.items.length + ' 项「' + item.title + '」';
  }

  window.addEventListener('ustudy-chaoxing-phase', ({detail:operation}) => {
    if (!batch || !controller || controller.signal.aborted) return;
    const item = batch.items[batch.index];
    if (!item || item.courseId !== operation.courseId || item.entryKey !== operation.entryKey) return;
    const message = {
      verification:'请在答题窗口完成人机验证。每秒检查一次，进入答题页后自动续答。',
      answering:'已进入答题页，正在填答…'
    }[operation.phase];
    if (message) element('batch-status').textContent = batchProgress(item) + ' · ' + message;
  });

  async function performBatch(skip = false) {
    if (controller) return;
    const status = element('batch-status');
    if (!batch) {
      const items = orderedAssessments().filter(item => item.selectable && selectedAssessments.has(item.selectionKey));
      if (!items.length) return;
      batch = {items,index:0,filled:0,waiting:false};
      element('batch-report').hidden = true;
      element('batch-log').replaceChildren();
    }
    if (skip && batch.waiting) {
      const item = batch.items[batch.index++];
      addBatchResult(item, '已跳过，请在学习通核对此项。', true);
      selectedAssessments.delete(item.selectionKey);
    }
    batch.waiting = false;
    controller = new AbortController();
    const {signal} = controller;
    setBusy(true, 'batch');
    status.hidden = false;
    try {
      while (batch.index < batch.items.length) {
        signal.throwIfAborted();
        const item = batch.items[batch.index];
        const progress = batchProgress(item);
        status.textContent = '正在处理' + progress + '…';
        try {
          const result = await request('run-item',item.courseId,signal,{kind:item.kind,entryKey:item.entryKey});
          if (result.status === 'manual' || result.status === 'confirm') {
            batch.waiting = true;
            status.textContent = progress + ' · ' + result.message;
            return;
          }
          const filled = result.status === 'review' || result.status === 'submitted';
          if (filled) batch.filled++;
          addBatchResult(item,result.message,!filled);
          selectedAssessments.delete(item.selectionKey);
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof TypeError || [401,409,503].includes(error.status) ||
              ['LOCAL_AUTH_REQUIRED','SERVICE_UNAVAILABLE','RESTART_REQUIRED'].includes(error.code)) throw error;
          addBatchResult(item,error.message,true);
        }
        batch.index++;
      }
      status.textContent = '已填答 ' + batch.filled + '/' + batch.items.length + ' 项。请查看批量答题结果。';
      batch = null;
    } catch (error) {
      if (signal.aborted) {
        batch = null;
        status.textContent = '已停止批量答题，已填内容可在学习通核对。';
      } else {
        batch.waiting = true;
        status.textContent = '批量答题已暂停。' + error.message;
      }
    } finally {
      controller = null;
      setBusy(false);
    }
  }

  element('select-visible').onchange = event => {
    for (const checkbox of assessmentCheckboxes()) {
      if (event.target.checked) selectedAssessments.add(checkbox.dataset.selectionKey);
      else selectedAssessments.delete(checkbox.dataset.selectionKey);
    }
    updateAssessmentSelection();
  };
  element('clear-selection').onclick = () => {
    selectedAssessments.clear();
    updateAssessmentSelection();
  };
  element('run-selection').onclick = () => performBatch();
  element('skip-item').onclick = () => performBatch(true);
  element('stop-selection').onclick = () => {
    if (controller) controller.abort();
    else {
      batch = null;
      element('batch-status').textContent = '已停止批量答题，已填内容可在学习通核对。';
      setBusy(false);
    }
  };
  element('search').oninput = renderCards;
  for (const filter of ['course','type','status']) element('assessment-' + filter).onchange = renderAssessments;
  element('deadline-sort').onclick = () => {
    deadlineOrder *= -1;
    element('deadline-sort').parentElement.setAttribute('aria-sort', deadlineOrder === 1 ? 'ascending' : 'descending');
    element('deadline-direction').textContent = deadlineOrder === 1 ? '升序' : '降序';
    renderAssessments();
  };
  element('assessments').ontoggle = updateAssessmentTimes;
  document.addEventListener('visibilitychange', updateAssessmentTimes);
  setInterval(updateAssessmentTimes, 30000);
  element('sync').onclick = () => perform('sync', undefined, 'courses');
  element('catalog').onclick = element('home').onclick = () => perform('open', undefined, 'courses');
  element('open').onclick = () => perform('open-answer', element('course').value, 'tasks');
  element('run').onclick = () => perform('run', element('course').value, 'tasks');
  element('stop').onclick = () => controller?.abort();
  element('stop-sync').onclick = () => controller?.abort();
  window.addEventListener('ustudy-shutdown', () => controller?.abort());
  UStudyService.fetchLocal('/chaoxing/courses', {}).then(async response => {
    if (!response.ok) return;
    const result = await response.json();
    if (!synced) setCourses(result.courses);
  }).catch(() => {});
})();
