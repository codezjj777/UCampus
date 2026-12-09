import {parseHTML} from 'linkedom';
import {isChaoxing} from './chaoxing-dom.mjs';
import {chapterProgress, mergeChaoxingListSnapshots, readChaoxingListSnapshot, sections} from './chaoxing-progress.mjs';

const courseShell = /\/(?:visit\/stucoursemiddle|mycourse\/stu)\/?$/i;
const modules = {chapters:'zj',homework:'zy',exams:'ks'};
const pageFields = new Set(['courseId','classId','cpi','enc','status','topicId']);

function query(href) {
  return new URLSearchParams([...new URL(href).searchParams].map(([key,value]) => [key.toLowerCase(),value]));
}

function courseURL(href, course, path) {
  if (!isChaoxing(href)) return false;
  const url = new URL(href);
  if (url.username || url.password || !path.test(url.pathname)) return false;
  const params = [...query(href)];
  const [id,group] = course.id.split(':');
  const matches = (keys,expected) => {
    const values = params.filter(([key]) => keys.includes(key)).map(([,value]) => value);
    return values.length > 0 && values.every(value => value === expected);
  };
  const cpi = query(course.href).get('cpi');
  return matches(['courseid','moocid'],id) && (!group || matches(['classid','clazzid'],group)) &&
    (!cpi || !url.searchParams.has('cpi') || matches(['cpi'],cpi));
}

function field(doc, id) {
  return doc.getElementById(id)?.getAttribute('value') ?? '';
}

function sectionURLs(doc, href, course) {
  const links = {};
  const navigation = [...doc.querySelectorAll('#boxscrollleft a, li[id^=nav_] a, nav a, [role=tab]')];
  for (const [kind,{label,path}] of Object.entries(sections)) {
    const anchors = navigation.filter(node => (node.getAttribute('title') || node.getAttribute('aria-label') ||
      node.textContent).trim().replace(/\s+NEW$/,'') === label);
    if (anchors.length !== 1) continue;
    const [anchor] = anchors;
    const destination = URL.parse(anchor.getAttribute('href') ?? '#',href);
    if (destination && courseURL(destination.href,course,path)) {
      links[kind] = destination.href;
      continue;
    }
    // The standard student navigation publishes the route and fields used by its list tabs.
    const item = anchor.closest('li[dataname]');
    const raw = anchor.getAttribute('data-url');
    const url = raw && URL.parse(raw,href);
    if (!url || item?.getAttribute('dataname') !== modules[kind] || !isChaoxing(url.href) || !path.test(url.pathname)) continue;
    const params = url.searchParams;
    const homework = kind === 'homework';
    params.set(homework ? 'courseId' : 'courseid',field(doc,'courseid'));
    params.set(homework ? 'classId' : 'clazzid',field(doc,'clazzid'));
    params.set('cpi',field(doc,'cpi'));
    params.set('ut','s');
    params.set('t',field(doc,'t'));
    params.set('stuenc',field(doc,'enc'));
    if (!homework) {
      params.set('userId',field(doc,'userId'));
      params.set('enc2',field(doc,'enc2'));
    }
    if (homework) params.set('enc',field(doc,'workEnc'));
    if (kind === 'exams') {
      params.set('enc',field(doc,'examEnc'));
      params.set('openc',field(doc,'openc'));
    }
    const topic = field(doc,'microTopicId');
    if (item.hasAttribute('isMicroNodeUrl') && topic && kind !== 'chapters') params.set(homework ? 'topicId' : 'topicid',topic);
    if (courseURL(url.href,course,path)) links[kind] = url.href;
  }
  return links;
}

function pagination(doc, href, snapshot, accepts) {
  const scripts = [...doc.querySelectorAll('script:not([src])')].map(node => node.textContent);
  const callbacks = scripts.flatMap(script => [...script.matchAll(/\bpageNum\s*:\s*(\d+)\s*,[\s\S]{0,430}?\bcallback\s*:\s*function\s*\(\s*(\w+)\s*\)\s*\{\s*location\.href\s*=\s*([^;]+);/g)]);
  if (!callbacks.length) {
    const control = doc.querySelector('#page .xl-nextPage:not(.xl-disabled), .pagination a[rel=next]');
    const pagingScript = scripts.some(script => /\bpageNum\s*:/.test(script));
    return snapshot.pageCount > 1 || snapshot.numberedPagesRemain || control || pagingScript ? null : [];
  }
  if (callbacks.length !== 1) return null;
  const [,count,value,expression] = callbacks[0];
  const terms = [];
  const term = /\s*(?:"([^"\\]*)"|'([^'\\]*)'|(\w+))\s*(\+|$)/gy;
  for (let offset = 0; offset < expression.length;) {
    const token = term.exec(expression);
    if (!token || token[3] && token[3] !== value && !pageFields.has(token[3])) return null;
    terms.push({text:token[1] ?? token[2],name:token[3]});
    offset = term.lastIndex;
  }
  const pages = Number(count);
  if (pages < 1 || pages > 1000 || !terms.some(token => token.name === value)) return null;
  const urls = [];
  for (let number = 2; number <= pages; number++) {
    const raw = terms.map(token => token.text ?? (token.name === value ? number : field(doc,token.name))).join('');
    const url = URL.parse(raw,href);
    if (!url || url.origin !== new URL(href).origin || !accepts(url.href) || query(url.href).get('pagenum') !== String(number)) return null;
    urls.push(url.href);
  }
  return urls;
}

function allAssessments(kind, {doc,href}) {
  if ([query(href).get('status'),field(doc,'status')].some(status => status && status !== '0')) return null;
  const data = readChaoxingListSnapshot(kind,doc,href);
  return data && !data.filtered ? data : null;
}

function limitRequests(max) {
  const waiting = [];
  let active = 0;
  return async work => {
    if (active === max) await new Promise(resolve => waiting.push(resolve));
    else active++;
    try { return await work(); }
    finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

export function createChaoxingProgressReader(client, referer, signal, deadline) {
  const limit = limitRequests(16);

  async function getDocument(href, accepts, from) {
    return limit(async () => {
      let url = href;
      for (let hop = 0; hop <= 3 && accepts(url); hop++) {
        const timeout = Math.floor(deadline - performance.now());
        if (signal.aborted || timeout <= 0) return null;
        let response;
        try {
          const origin = from && new URL(from).origin;
          const routeReferer = origin && origin !== new URL(url).origin ? origin + '/' : from;
          response = await client.get(url,{timeout,maxRedirects:0,headers:routeReferer ? {referer:routeReferer} : {}});
          if ([301,302,303,307,308].includes(response.status())) {
            const location = response.headers().location;
            url = location && URL.parse(location,url)?.href;
            continue;
          }
          if (!response.ok() || signal.aborted) return null;
          const html = await response.text();
          if (!html || html.length > 2_000_000 || signal.aborted) return null;
          return {doc:parseHTML(html).document,href:url};
        } catch { return null; }
        finally { await response?.dispose().catch(() => {}); }
      }
      return null;
    });
  }

  return async function readCourse(course, progress) {
    const shell = await getDocument(course.href,href => courseURL(href,course,courseShell),referer);
    if (!shell) return;
    const links = sectionURLs(shell.doc,shell.href,course);
    await Promise.allSettled(Object.entries(links).map(async ([kind,href]) => {
      const accepts = url => courseURL(url,course,sections[kind].path);
      const first = await getDocument(href,accepts,shell.href);
      if (!first) return;
      if (kind === 'chapters') {
        const metric = chapterProgress(first.doc.body?.innerText || first.doc.documentElement?.innerText);
        if (metric) progress.chapters = metric;
        return;
      }
      const data = allAssessments(kind,first);
      if (!data) return;
      const following = pagination(first.doc,first.href,data,accepts);
      if (!following) return;
      const remaining = await Promise.all(following.map(async href => {
        const next = await getDocument(href,accepts,first.href);
        const snapshot = next && allAssessments(kind,next);
        return snapshot?.items.length && query(next.href).get('pagenum') === query(href).get('pagenum') ? snapshot : null;
      }));
      if (remaining.some(snapshot => !snapshot) || signal.aborted) return;
      const snapshots = [data,...remaining];
      if (new Set(snapshots.map(snapshot => JSON.stringify(snapshot.rowKeys))).size !== snapshots.length) return;
      const metric = mergeChaoxingListSnapshots(snapshots);
      if (metric) progress[kind] = metric;
    }));
  };
}
