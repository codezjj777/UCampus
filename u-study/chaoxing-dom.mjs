export function isChaoxing(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && /(^|\.)chaoxing\.com$/i.test(parsed.hostname);
  } catch {
    return false;
  }
}

export function isChaoxingCatalog(url) {
  return isChaoxing(url) && /\/visit\/interaction\/?$/i.test(new URL(url).pathname);
}

export function chaoxingSearchParams(href) {
  return new URLSearchParams([...new URL(href).searchParams].map(([key,value]) => [key.toLowerCase(), value]));
}

export function courseIdentity(href, isAdditionalCourseView) {
  if (!isChaoxing(href)) return '';
  const url = new URL(href);
  const entryPath = /(?:\/visit\/(?:stu|interaction)|\/mycourse\/(?:stu\/?$|studentcourse|studyingcourse)|\/mooc2[-\w]*\/.*course|\/course\/\d+\.html)/i;
  if (url.username || url.password || !entryPath.test(url.pathname) && !isAdditionalCourseView?.(url.pathname)) return '';
  const params = chaoxingSearchParams(href);
  const course = params.get('courseid') || url.pathname.match(/\/course\/(\d+)\.html/)?.[1];
  const group = params.get('clazzid') || params.get('classid') || '';
  return /^\d+$/.test(course) && /^\d*$/.test(group) ? course + ':' + group : '';
}

export function chaoxingCatalogURL(context) {
  return context.pages().flatMap(page => page.frames()).map(frame => frame.url()).find(isChaoxingCatalog);
}

// Runs in the selected assessment frame. Each write re-identifies the entire page.
export function assessmentDOM(command = {}) {
  // #fanyaMarking wraps the whole exam, including its name, timer and controls.
  const rootSelector = '.questionLi, .singleQuesId, .TiMu:not(#fanyaMarking)';
  const choiceMarker = '.num_option, .num_option_dx';
  const platformHost = /(^|\.)chaoxing\.com$/i;
  const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
  const clean = value => (value || '').replace(/\s+/g, ' ').trim();
  if (location.protocol !== 'https:' || !platformHost.test(location.hostname)) throw new Error('已离开学习通。');
  const preview = /\/preview\/?$/i.test(location.pathname) ||
    /^(?:整卷预览|试卷预览|考试预览|作业预览|查看(?:作业|试卷|答卷))(?:\s*[-·｜|]\s*学习通)?$/.test(clean(document.title));
  if (preview) {
    if (command.action) throw new Error('请在答题窗口打开正式答题页。');
    if (command.checkActive) return true;
    return command.examControl ? null : {stage:'preview',questions:[]};
  }
  const bodyText = document.body?.innerText || '';
  const lines = bodyText.split('\n');
  const notesRoute = /\/exam\/test\/examcode\/examnotes\/?$/i.test(location.pathname);
  const examText = value => clean(value).normalize('NFKC').replace(/\s/g, '');
  const instructions = notesRoute || lines.some(line => /^(?:考试说明|考试须知):?$/.test(examText(line)));
  const verification = lines.some(line =>
    /^(?:请(?:先)?(?:完成|进行)(?:安全|人机)验证|(?:向右)?拖动滑块(?:填充|完成)拼图|人机验证|安全验证)[。！!]?\s*[×✕]?$/.test(line.trim())) ||
    [...document.querySelectorAll('#captcha iframe, iframe[title="安全验证"], iframe[title="人机验证"]')].some(node =>
      visible(node) && node.offsetWidth > 0 && node.offsetHeight > 0);
  if (command.checkActive) {
    return verification || instructions ||
      [...document.querySelectorAll(rootSelector)].some(visible);
  }
  if (verification) {
    if (command.action) throw new Error('请在学习通完成人机验证后继续。');
    return command.examControl ? null : {stage:'verification',questions:[]};
  }

  function examControls(title, examIdMatched) {
    if (!instructions) return null;
    const names = [];
    for (const label of document.querySelectorAll('th, td, dt, [role=rowheader]')) {
      const value = label.nextElementSibling;
      if (value && visible(label) && visible(value) && /^考试名称:?$/.test(examText(label.innerText))) {
        const name = examText(value.innerText);
        if (name) names.push(name);
      }
    }
    if (names.length ? names.length !== 1 || names[0] !== examText(title) : !(notesRoute && examIdMatched)) return null;

    const entries = [...document.querySelectorAll('button, a, input[type=button], input[type=submit], [role=button], [onclick], #startBtn, #tabIntoexam2')]
      .filter(node => visible(node) && [node.getAttribute('aria-label'), node.matches('input') ? node.value : node.innerText]
        .some(label => examText(label) === '进入考试'));
    const dialogSelector = '#confirmEnterWin, dialog, [role=dialog], [aria-modal=true], .popDiv';
    const dialogs = [...document.querySelectorAll(dialogSelector)].filter(node => {
      if (!visible(node)) return false;
      const description = examText(node.innerText);
      return /(?:确认|确定|是否)(?:要)?进入考试/.test(description) &&
        (node.id === 'confirmEnterWin' || /开始计时|答题时长/.test(description));
    });
    const enabled = node => !node.closest(':disabled, [disabled], [inert], [aria-disabled=true], .disabled, .opa40, .opa40_freeze');
    if (dialogs.length) {
      const confirms = entries.filter(node => dialogs.some(dialog => dialog.contains(node)) && enabled(node));
      return {step:'confirm',control:confirms.length === 1 ? confirms[0] : null};
    }
    const buttons = entries.filter(node => !node.closest(dialogSelector));
    const consentName = /^我已阅读并?同意(?:(?:以上)?考试(?:说明|须知))?[。!]?$/;
    const named = node => node && visible(node) && consentName.test(examText(node.getAttribute('aria-label') || node.innerText));
    const checks = 'input[type=checkbox], [role=checkbox]';
    const consents = [...document.querySelectorAll(checks)].flatMap(box => {
      if (box.querySelector(checks)) return [];
      const labels = [...(box.labels || [])];
      const group = box.closest('.face_agreement');
      const target = labels.find(named) ?? (visible(box) ? box : group);
      const checked = box.matches('input') ? box.checked : {true:true,false:false}[box.getAttribute('aria-checked')];
      const identified = [box,...labels,group,box.nextElementSibling,box.parentElement].some(named);
      return target && visible(target) && identified && typeof checked === 'boolean' ? [{box,target,checked}] : [];
    });
    for (const target of document.querySelectorAll('.face_agreement')) {
      const marker = target.querySelector('.agree_check');
      if (marker && named(target) && !consents.some(consent => target.contains(consent.box))) {
        consents.push({box:target,target,checked:marker.classList.contains('agree_checked')});
      }
    }
    if (consents.length !== 1 || buttons.length !== 1) return null;
    const [{box,target,checked}] = consents;
    if (!checked) return {step:'consent',control:enabled(box) && enabled(target) ? target : null};
    return {step:'enter',control:enabled(buttons[0]) ? buttons[0] : null};
  }

  const entrance = command.examTitle && examControls(command.examTitle,command.examIdMatched);
  if (command.examControl) return entrance?.step === command.examControl ? entrance.control : null;
  if (entrance || notesRoute) {
    if (command.action) throw new Error('当前是考试说明页，请进入正式答题页。');
    return {stage:'entrance',step:entrance?.step ?? 'notes',actionable:!!entrance?.control,questions:[]};
  }
  const roots = [...document.querySelectorAll(rootSelector)].filter(node =>
    visible(node) && !node.parentElement?.closest(rootSelector));

  function matchesTitle(title) {
    const normalize = value => clean(value?.normalize('NFKC'));
    const expected = normalize(title);
    const examNames = [...document.querySelectorAll('.marking_left_280 .h2_subject')].filter(visible);
    if (examNames.length) return examNames.length === 1 && normalize(examNames[0].innerText) === expected;
    return normalize(document.title) === expected ||
      [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role=heading]')].some(node =>
        visible(node) && !node.closest(rootSelector) && normalize(node.innerText) === expected);
  }

  function inspect(root) {
    const images = new Map();
    const unreadImages = new Set([...root.querySelectorAll('img')].filter(visible));
    let invalidImage = false;

    function readText(node, omit) {
      if (!node) return '';
      const copy = node.cloneNode(true);
      const originals = [...node.querySelectorAll('img')];
      for (const [i, placeholder] of [...copy.querySelectorAll('img')].entries()) {
        const image = originals[i];
        if (!visible(image) || image.closest(omit)) { placeholder.remove(); continue; }
        unreadImages.delete(image);
        const attr = image.hasAttribute('src') ? 'src' : 'srcset';
        const value = image.getAttribute(attr);
        const src = URL.parse(image.currentSrc || (value && image.src));
        if (!value || !src || src.username || src.password ||
            !(src.protocol === 'https:' && platformHost.test(src.hostname) ||
              /^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src.href))) {
          invalidImage = true;
          continue;
        }
        let record = images.get(src.href);
        if (!record) {
          const label = '图片 ' + (images.size + 1);
          const selector = `img[${attr}="${CSS.escape(value)}"]`;
          const index = [...document.querySelectorAll(selector)].indexOf(image);
          record = {label,src:src.href,selector:selector + ' >> nth=' + index};
          images.set(src.href,record);
        }
        placeholder.replaceWith(document.createTextNode(' [' + record.label + '] '));
      }
      copy.querySelectorAll(omit).forEach(node => node.remove());
      return clean(copy.textContent);
    }

    const heading = root.querySelector('.mark_name, .Zy_TItle, .Cy_TItle, .question-title');
    const question = readText(heading,'.colorShallow').replace(/^\d+[.、．]\s*/, '')
      .replace(/^[【\[(（](?:单选|多选|判断|填空|简答|问答)题[^】\])）]*[】\])）]\s*/, '');
    const candidates = [...root.querySelectorAll('.answerBg, li[onclick], [role=radio], [role=checkbox], input[type=radio], input[type=checkbox]')];
    const choices = candidates.filter(node => !candidates.some(other => other !== node && other.contains(node)) &&
      (visible(node) || node.labels?.[0] && visible(node.labels[0])));
    const fields = [...root.querySelectorAll('textarea, input[type=text], [contenteditable=true], .edui-editor-iframeholder iframe')]
      .filter(visible).map(node => node.tagName === 'IFRAME' ? node.contentDocument?.body : node);
    const options = choices.map(node => {
      const box = node.closest('.answerBg, li, label') || node;
      const label = node.querySelector('.answer_p, a.fl.after') || box.querySelector('.answer_p, a.fl.after') || node.labels?.[0] || box;
      const text = readText(label,choiceMarker).replace(/^[A-Z][.、．]\s*/, '');
      const value = box.querySelector(choiceMarker)?.getAttribute('data');
      return text || ({true:'正确',false:'错误'})[value] || '';
    });
    const multiple = heading?.textContent.includes('多选') || choices.some(node => node.matches('[role=checkbox],input[type=checkbox]') || node.querySelector('[role=checkbox],input[type=checkbox]'));
    const type = choices.length ? (multiple ? 'multiple' : 'single') : 'text';
    const descriptor = {id:root.id || root.getAttribute('data') || '', heading:clean(heading?.textContent), question, type, options, targets:fields.map(() => ({kind:'text'}))};
    if (images.size) descriptor.images = [...images.values()];
    const unsupported = !question || invalidImage || unreadImages.size || root.querySelector('audio, video, .font-cxsecret, input[type=file], select') ||
      (choices.length ? choices.length < 2 || options.some(option => !option) || fields.length : !fields.length) ||
      fields.some(node => !node || node.disabled || node.readOnly || (!('value' in node) && !node.isContentEditable));
    return {descriptor, choices, fields, unsupported:!!unsupported};
  }

  function selected(node) {
    const native = node.matches('input') ? node : node.querySelector('input[type=radio],input[type=checkbox]');
    if (native) return native.checked;
    const aria = node.getAttribute('aria-checked') ?? node.querySelector('[aria-checked]')?.getAttribute('aria-checked');
    if (aria === 'true' || aria === 'false') return aria === 'true';
    const marker = node.querySelector(choiceMarker);
    if (marker) return [node, marker].some(el => el.matches('.check_answer,.check_answer_dx,.check_answer_d,.check_answer_duo,.selected,.checked'));
    throw new Error('无法读取选项的勾选状态，请在学习通核对。');
  }
  const items = roots.map(inspect);
  const questions = items.map(item => item.descriptor);
  const signature = JSON.stringify([location.href, questions]);
  if (!command.action) return {signature, questions, unsupported:items.findIndex(item => item.unsupported),
    matchesTitle:!!command.assessmentTitle && matchesTitle(command.assessmentTitle)};
  if (command.signature !== signature || items.some(item => item.unsupported)) throw new Error('题页已变化，请重新开始。');
  function apply(index, answer, write) {
    const {choices, fields, descriptor} = items[index];
    if (choices.length) {
      choices.forEach((node, i) => {
        const wanted = answer.indexes.includes(i);
        if (write && selected(node) !== wanted && (wanted || descriptor.type === 'multiple')) node.click();
      });
      return choices.every((node, i) => selected(node) === answer.indexes.includes(i));
    }
    return fields.every((node, i) => {
      const value = () => 'value' in node ? node.value : node.innerText;
      const wanted = answer.answers[i];
      if (write && value() !== wanted) {
        node.focus();
        if ('value' in node) node.value = wanted;
        else node.innerText = wanted;
        for (const event of ['input','change']) node.dispatchEvent(new Event(event, {bubbles:true}));
        node.blur();
      }
      return value() === wanted;
    });
  }
  if (command.action === 'write') return apply(command.index, command.answer, true);
  if (!command.answers.every((answer, index) => apply(index, answer, false))) throw new Error('页面答案与填答结果不一致，请核对后继续。');
  const controls = [...document.querySelectorAll('button, a, input[type=button], input[type=submit], [role=button]')].filter(node =>
    visible(node) && !node.disabled && !node.matches('.disabled,[aria-disabled=true]'));
  const find = pattern => controls.filter(node => pattern.test(clean(node.value || node.textContent)));
  const next = find(/^(下一题|下一页)$/);
  if (next.length === 1) { next[0].click(); return 'next'; }
  if (next.length) throw new Error('页面有多个翻页按钮，请手动翻页。');
  if (!command.submit) return 'review';
  const submit = find(/^(提交作业|提交试卷|交卷|提交)$/);
  const totals = [...bodyText.matchAll(/共\s*(\d+)\s*(?:道题|题)/g)].map(match => Number(match[1]));
  if (submit.length !== 1 || !totals.includes(command.count) || totals.some(total => total !== command.count)) return 'review';
  submit[0].click();
  return 'submit';
}
