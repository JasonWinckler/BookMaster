'use strict';

const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const csrf = document.querySelector('meta[name=csrf-token]').content;
const svgNS = 'http://www.w3.org/2000/svg';
const money = (n, sign='$') => Number.isFinite(n) ? sign + n.toFixed(2) : '—';
const cap = str => str ? str[0].toUpperCase()+str.slice(1) : '';
const joined = (...values) => values.filter(Boolean).join(' · ');
const dateText = value => {
  const d = new Date(value);
  return Number.isNaN(d.valueOf()) ? '' : d.toLocaleString(undefined, {dateStyle:'medium',timeStyle:'short'});
};
const sizes = [85,100,115,130,150,175,200];
let state, viewKey, gateId, lastContent, lastSteps, lastLearning, lastExports;
let zoom = 1, historyTab = 'decisions', online = false, busy = false, requestSerial = 0, timer;
const noteDrafts = new Map();

// All text from providers, the manuscript and local notes is treated as data.
function el(tag, text, cls) {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  if (cls) item.className = cls;
  return item;
}

function icon(name) {
  const svg = document.createElementNS(svgNS,'svg');
  const use = document.createElementNS(svgNS,'use');
  use.setAttribute('href','#i-'+name);
  svg.setAttribute('aria-hidden','true');
  svg.append(use);
  return svg;
}

function notice(id, text) {
  $(id).textContent = text || '';
  $(id).hidden = !text;
}

function showDialog(id) {
  if (!$(id).open) $(id).showModal();
}

function tab(name) {
  for (const button of all('[data-tab]')) {
    const active = name === button.dataset.tab;
    button.setAttribute('aria-pressed',String(active));
    $(button.dataset.tab).hidden = !active;
  }
  if (name==='library') loadLibrary();
  $('reading').scrollTop = 0;
  if (window.scrollY>60 && !document.body.classList.contains('focus')) {
    $('reading').scrollIntoView({block:'start'});
  }
}

function setSize(index) {
  zoom = Math.max(0, Math.min(sizes.length-1, index));
  $('reading').dataset.size = sizes[zoom];
  $('reset').textContent = sizes[zoom]+'%';
  $('smaller').disabled = zoom === 0;
  $('larger').disabled = zoom === sizes.length-1;
}

function focusMode(value) {
  document.body.classList.toggle('focus',value);
  const label = value ? 'Exit reading mode' : 'Reading mode';
  $('expand').setAttribute('aria-pressed',String(value));
  $('expand').setAttribute('aria-label',label);
  $('expand').title = label;
  $('expand').replaceChildren(icon(value?'focus':'expand'));
  $('expand').focus();
}

// Render a reflowing editorial proof. The actual downloadable editions remain separate.
function renderPage(data, spec, chapter) {
  const paragraphs = data.paragraphs || [];
  const voice = data.voice || spec.voice;
  if (!paragraphs.length) {
    const cover = el('div',null,'front');
    const image = el('img');
    image.src = '/cover.jpg';
    image.alt = 'Codex of Shadows';
    cover.append(image,el('p','The page will appear here after it passes review.'));
    $('draft').replaceChildren(cover);
    return;
  }
  const first = data.first ?? spec.first ?? true;
  const proof = el('article',null,first?'proof':'proof continuation');
  proof.append(el('div',null,first?'crest':'divider'));
  proof.append(el('p',joined(data.part || spec.part,chapter && 'Chapter '+chapter),'rubric'));
  if (first) proof.append(el('h2',data.title || spec.title),el('div',null,'divider'));
  if (data.section && data.section !== data.title) proof.append(el('h3',data.section));
  const body = el('div',null,'body');
  paragraphs.forEach((text,i) => {
    const p = el('p',text);
    if (voice === 'address' || data.number === 3) {
      if (!i) p.className = 'accent';
      else if (i===1) p.className = 'initial';
      else if (i===paragraphs.length-1) p.className = 'tail';
    } else if (voice === 'prayer' || voice === 'psalm') p.className = 'verse';
    else if (!i && ['counsel','rule'].includes(voice)) p.className = voice;
    body.append(p);
  });
  proof.append(body,el('div',String(data.number || spec.number),'folio'));
  const notice = data.working_copy ? [el('p',joined('Claude · Working draft',data.words+' words','Awaiting review'),'working-copy')] : [];
  $('draft').replaceChildren(...notice,proof);
}

function sourceLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol!=='https:' || url.username || url.password || url.port) return null;
    const link = el('a',url.hostname);
    link.href = url.href;
    link.title = 'Open source in a new tab';
    link.rel = 'noopener noreferrer';
    link.target = '_blank';

    return link;
  } catch { return null; }
}

// This larger private record belongs to one research or draft checkpoint. Keep it
// out of periodic status requests and discard it when the active page changes.
let libraryKey, libraryRequest, loadedTicket;
async function loadLibrary() {
  if (!state) return;
  const ticket = state.pending?.id || 'current';
  const key = JSON.stringify([state.status,state.page,state.current?.number,ticket]);
  if (libraryKey===key) return;
  const panel = $('library');
  libraryRequest?.abort();
  panel.replaceChildren();
  libraryKey = null;
  if (panel.hidden) return;
  libraryKey = key;
  const request = libraryRequest = new AbortController();
  const timeout = setTimeout(()=>request.abort(),25000);
  panel.setAttribute('aria-busy','true');
  panel.append(el('p','Opening the private library…'));
  try {
    const response = await fetch('/api/knowledge?ticket='+encodeURIComponent(ticket),{
      cache:'no-store',signal:request.signal
    });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!Array.isArray(data.entries)) throw new Error();
    if (request===libraryRequest && key===libraryKey) {
      renderLibrary(data);
      loadedTicket=ticket;
      enable();
    }
  } catch {
    if (request!==libraryRequest || key!==libraryKey) return;
    const retry = el('button','Reload library','library-link');
    retry.onclick = ()=>{libraryKey=null;loadLibrary();};
    panel.replaceChildren(el('h2','Library'),el('p','Unable to open the record for this page. Check the private studio and try again.'),retry);
  } finally {
    clearTimeout(timeout);
    if (request===libraryRequest) panel.removeAttribute('aria-busy');
  }
}

function sourceDetails(item,body) {
  const section = (title,text,kind='p')=>{
    if (text) body.append(el('h4',title),el(kind,text));
  };
  const pageRefs = item.pages?.length && 'Pages '+item.pages.join(', ');
  const metadata = joined(item.id,item.kind,item.locus,pageRefs);
  if (metadata) body.append(el('small',metadata,'source-meta'));
  for (const link of item.links || []) {
    const numbers = link.paragraphs || [];
    const where = numbers.length ? (numbers.length===1?'Paragraph ':'Paragraphs ')+numbers.join(', ') : 'Draft';
    section(where,link.span,'blockquote');
    if (link.reason) body.append(el('p',link.reason));
  }
  section('Source excerpt',item.quote,'blockquote');
  section('Search note excerpt',item.memo,'blockquote');
  section('Source summary',item.summary);
  section('Astra’s reading',item.reading);
  section('Limits',item.limit);
  for (const [i,finding] of (item.findings || []).entries()) {
    body.append(el('h4',joined('Finding '+(i+1),finding.locus)));
    if (finding.claim) body.append(el('p',finding.claim));
    section('Search note excerpt',finding.memo,'blockquote');
    if (finding.limit) body.append(el('p',finding.limit,'limit'));
  }
  section('Record history',item.history);
  const link = sourceLink(item.url);
  if (link) body.append(link);
}

function libraryCard(item,isSource) {
  const detail = el('details',null,'library-card');
  const summary = el('summary');
  // Distinguish studies that share a publisher or search index.
  const ref = isSource && item.roles.includes('Research') && item.reading?.match(/^(WEB-\d+) · (.{1,76}?, PMID \d+|[^·]{1,60}?\(\d{4}\))?/);
  const line = el('span',ref ? joined(ref[1],ref[2] || item.title) : item.title,'entry-title');
  if (isSource) {
    const roles = joined(item.tradition,...item.roles);
    if (roles) line.append(el('small',roles));
  }
  summary.append(line,icon('detail'));
  detail.append(summary);
  detail.ontoggle = ()=>{
    if (!detail.open || detail.children.length>1) return;
    const body = el('div',null,'entry-body');
    if (isSource) sourceDetails(item,body);
    else body.append(el('p',item.text));
    detail.append(body);
  };
  return detail;
}

function renderLibrary(data) {
  const panel = $('library');
  const saved = data.retrospective || (state.pending?.content || state.current)?.retrospective;
  const before = !saved && (state.pending?.phase==='research'||(!state.pending && state.current?.approved_study));
  const direct = before || (!state.pending && state.current?.approved_study) ? ['Assigned','Research','Context'] :
    ['Mapped','Assigned','Research','Context','Selected','Discovered'];
  const relevant = item=>direct.some(role=>item.roles.includes(role));
  const priority = item=>direct.findIndex(role=>item.roles.includes(role));
  const pageEntries = data.entries.filter(relevant).sort((a,b)=>priority(a)-priority(b));
  const shelves = [
    ['entries','Sources'],['guidance','Directions'],['inspiration','Inspiration'],['rounds','Draft history']
  ];
  const headings = {
    guidance:'Author directions and editorial guidance',
    inspiration:'Earlier drafts and inspiration',
    rounds:'Drafts and editorial history'
  };
  const header = el('div',null,'library-top');
  const conclusions = el('button','View conclusions','library-link');

  conclusions.onclick = ()=>tab('research');
  header.append(el('p',joined('Library',data.page && 'Page '+data.page),'label'),conclusions);
  panel.replaceChildren(header,el('h2',state.current?.approved_study && !state.pending?'Approved research':saved?'Saved inputs':before?'Before drafting':'Page library'));
  if (data.update) {
    const update = el('aside',null,'author-update');
    update.setAttribute('role','note');
    update.append(el('h3','Author update'),el('p',data.update));
    panel.append(update);
  }
  if (data.summary) panel.append(el('p',state.current?.approved_study && !state.pending?
    'You approved these sources. Directions shows the request prepared for Claude. Draft history and mapped passages cover the earlier attempt.' : data.summary,'library-summary'));
  const nav = el('nav',null,'shelves');
  nav.setAttribute('aria-label','Library sections');
  const title = el('h3');
  const search = el('input');
  search.id='library-search';
  search.type='search';
  search.setAttribute('aria-label','Search the selected library section');
  const filters = el('div',null,'library-filters');
  const role = el('select'), tradition = el('select');
  role.id='library-role';
  tradition.id='library-tradition';
  role.setAttribute('aria-label','Filter by source role');
  tradition.setAttribute('aria-label','Filter by tradition');
  filters.append(role,tradition);
  const scopes = el('div',null,'scopes');
  const context = el('small',null,'library-context');
  const status = el('div',null,'row library-status');
  const count = el('small');
  count.setAttribute('role','status');
  const reset = el('button','Clear filters','library-link');
  status.append(count,reset);
  const results = el('div');
  results.id='library-results';
  panel.append(nav,title,scopes,context,search,filters,status,results);
  let shelf = 'entries', scope = pageEntries.length ? 'page' : 'all';
  const choices = (select,field,defaultText)=>{
    const totals = new Map();
    for (const item of data.entries) {
      for (const name of field(item)) if (name) totals.set(name,1+(totals.get(name)||0));
    }
    select.append(new Option(defaultText,''));
    for (const name of [...totals.keys()].sort()) select.append(new Option(name+' ('+totals.get(name)+')',name));
  };
  choices(role,item=>item.roles,'All roles');
  choices(tradition,item=>[item.tradition],'All traditions');
  const normalized = text=>text.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
  const values = item=>item && typeof item==='object' ? Object.values(item).map(values).join(' ') : String(item ?? '');
  const texts = new Map();
  const searchable = item=>{
    if (!texts.has(item)) texts.set(item, normalized(values(item)));
    return texts.get(item);
  };
  function show() {
    const sources = shelf==='entries';
    const rows = sources && scope==='page' ? pageEntries : data[shelf] || [];
    const words = normalized(search.value.trim()).split(/\s+/).filter(Boolean);
    const matches = item=>(!sources || (
      (!role.value || item.roles.includes(role.value)) &&
      (!tradition.value || item.tradition===tradition.value)
    )) && words.every(word=>searchable(item).includes(word));
    const hits = rows.filter(matches);
    for (const button of nav.children) button.setAttribute('aria-pressed',String(button.dataset.shelf===shelf));
    for (const button of scopes.children) button.setAttribute('aria-pressed',String(button.dataset.scope===scope));
    title.hidden = sources;
    title.textContent = headings[shelf] || '';
    filters.hidden = scopes.hidden = context.hidden = !sources;
    const roleHelp = {
      Context:'These records provide background for Astra’s analysis.',
      Mapped:before?'These links refer to the earlier draft. Open an entry to inspect the passage.':
        'Open an entry to see the exact draft passage and its connection to this source.',
      Assigned:'These sources were assigned to this page for analysis.',
      'Writer archive':'These summaries informed Claude’s earlier attempt. They are kept for reference.',
      Reviewed:'Astra checked these records in the last review pass.',
      Selected:'Astra selected these records for closer review in one or more passes.',
      Discovered:'Astra retained these web findings from a prior review. Check their qualifications.'
    };
    context.textContent = Object.hasOwn(roleHelp,role.value) ? roleHelp[role.value] : scope==='page'
      ? before ? 'Inspect the assigned sources, context and research for this page.' :
        'Mapped entries show exact draft passages and the sources behind them.'
      : data.extras ? data.indexed+' indexed sources and '+data.extras+' additional study records. Review alone does not establish a claim.'
        : 'All indexed sources. A work can be reviewed without appearing in the draft.';
    search.placeholder = sources?'Find a title, source ID or phrase':'Search this section';
    reset.hidden = !words.length && !role.value && !tradition.value;
    count.textContent = hits.length+' of '+rows.length+' '+(sources?'sources':'records');
    results.replaceChildren(...hits.map(row=>libraryCard(row,sources)));
    if (!hits.length) results.append(el('p',rows.length?'No matching records.':'No records in this section yet.','limit'));
    if (sources && scope==='page' && !hits.length) {
      const elsewhere = data.entries.filter(matches).length;
      if (elsewhere) {
        const expand = el('button','See matches in the entire library ('+elsewhere+')','library-link');
        expand.onclick = ()=>{scope='all';show();};
        results.append(expand);
      }
    }
  }
  function clearFilters() {
    search.value = role.value = tradition.value = '';
    show();
  }
  for (const [key,label] of shelves) {
    const button = el('button',label);
    button.dataset.shelf = key;
    button.append(el('span',String(data[key]?.length || 0)));
    button.onclick = ()=>{shelf=key;clearFilters();};
    nav.append(button);
  }
  for (const [key,label,rows] of [['page',before?'Draft inputs':'This page',pageEntries],['all','Entire library',data.entries]]) {
    const button = el('button',label+' ('+rows.length+')');
    button.dataset.scope = key;
    button.onclick = ()=>{scope=key;show();};
    scopes.append(button);
  }
  role.onchange = tradition.onchange = ()=>{
    if (before && role.value && !direct.includes(role.value)) scope='all';
    if (scope==='page' && !pageEntries.some(item=>(!role.value || item.roles.includes(role.value))
        && (!tradition.value || item.tradition===tradition.value))) scope='all';
    show();
  };
  search.oninput=show;
  reset.onclick=clearFilters;
  show();
}

function renderResearch(data) {
  const panel = $('research');
  const study = data.analysis || {};
  const sources = data.sources || [];
  const conclusions = data.conclusions || [];
  const index = new Map();
  const filter = el('input');
  filter.type='search';
  filter.placeholder='Find a source or keyword';
  filter.setAttribute('aria-label','Find a source or keyword');
  const found = el('small',null,'source-count');
  found.setAttribute('role','status');
  filter.oninput = () => {
    let count = 0;
    const term = filter.value.trim().toLowerCase();
    for (const source of index.values()) {
      source.hidden = !source.textContent.toLowerCase().includes(term);
      if (!source.hidden) count++;
    }
    found.textContent = term ? count+' of '+sources.length+' shown' : '';
  };
  const header = el('div',null,'library-top');
  const inputs = el('button','View inputs','library-link');
  inputs.append(icon('arrow'));
  inputs.onclick = ()=>tab('library');
  header.append(el('p','Astra · Evidence','label'),inputs);
  panel.replaceChildren(header,el('h2','Research'));
  if (!study.core && !conclusions.length && !sources.length) {
    panel.append(el('p','The research record will appear when source analysis finishes.'));
    return;
  }
  if (study.core) panel.append(el('p',study.core));
  for (const [field,label] of [['situation','Underlying situation'],['limits','Limits of interpretation'],['web_use','Use of online evidence']]) {
    if (study[field]) panel.append(el('h3',label),el('p',study[field]));
  }
  if (conclusions.length) panel.append(el('h3','Conclusions'));
  for (const row of conclusions) {
    const block = el('div',null,'reading-item');
    block.append(el('p',row.claim));
    if (row.limit) block.append(el('p',row.limit,'limit'));
    if (row.ids?.length) {
      const links = el('div',null,'witnesses');
      for (const id of row.ids) {
        const button = el('button',id);
        button.title = 'Read source '+id;
        button.onclick = () => {
          const target = index.get(id);
          if (!target) return;
          filter.value = '';
          filter.oninput();
          target.open = true;
          target.scrollIntoView({block:'start'});
          target.querySelector('summary').focus({preventScroll:true});
        };
        links.append(button);
      }
      block.append(links);
    }
    panel.append(block);
  }
  if (sources.length) panel.append(el('h3','Sources · '+sources.length),filter,found);
  for (const source of sources) {
    const detail = el('details');
    index.set(source.id,detail);
    detail.append(el('summary',joined(source.id,source.title)));
    if (source.summary) detail.append(el('p',source.summary));
    if (source.limit) detail.append(el('p',source.limit,'limit'));
    if (source.review_findings?.length) {
      detail.append(el('h3','Review findings'));
      for (const note of source.review_findings) {
        detail.append(el('p',note.claim));
        if (note.limit) detail.append(el('p',note.limit,'limit'));
      }
    }
    const link = sourceLink(source.url);
    if (link) detail.append(link);
    panel.append(detail);
  }
}

function renderReview(data) {
  const panel = $('review');
  panel.replaceChildren(el('p','Astra · Editorial check','label'), el('h2','Review'));
  if (data.approved_study) {
    if (data.working_copy) panel.append(el('h3','Working draft'),el('p','Claude’s text is available in Draft. The page review and the chapter scan must both pass before you can decide.'));
    panel.append(el('h3','Research approved'),el('p','Your source selection is saved. The next decision will appear after a complete draft passes review. Earlier findings are in the Library under Draft history.'));
    return;
  }
  if (!data.review && !data.scan) {
    panel.append(el('p','Astra’s findings will appear here when the draft passes review.'));
    return;
  }
  if (data.rounds) panel.append(el('small',joined(data.rounds+' reviewed '+(data.rounds===1?'draft':'drafts'),
      data.library_count && data.library_count+' library entries checked')));
  if (data.review) panel.append(el('h3','Page review'),el('p',data.review));
  if (data.scan) panel.append(el('h3','Chapter scan'),el('p',data.scan));
  panel.append(el('h3','Author decisions'));
  const choices = (state.decisions||[]).filter(d=>d.page===data.number);
  if (!choices.length) panel.append(el('p','No decisions recorded for this page.'));
  else panel.append(...choices.map(eventRow));
}

function renderDesk(s, data, spec) {
  const key = JSON.stringify([data,s.decisions,s.plan]);
  if (lastContent !== key) {
    lastContent = key;
    const chapter = s.plan.filter(item=>item.first && item.number<=spec.number).length;
    renderPage(data,spec,chapter);
    renderResearch(data);
    renderReview(data);
  }
  const id = s.pending?.id || [data.number,!!data.paragraphs?.length].join('-');
  if (id !== viewKey) {
    viewKey = id;
    tab(s.pending?.phase==='research'||(data.approved_study&&!data.working_copy)?'library':(data.paragraphs?.length || !data.analysis?'draft':'research'));
  }
  if (libraryKey) loadLibrary();
}

function progress(s) {
  const key = JSON.stringify([s.pending?.phase,s.phase,s.round,s.status,s.page,!!s.current?.paragraphs]);
  if (key===lastSteps) return;
  lastSteps = key;
  const phase = s.phase || '';
  const n = s.round;
  const steps = [
    ['Research','Astra · Sources'],
    ['Research decision','Your approval'],
    ['Writing','Claude · Draft and edit'],
    ['Review','Astra · Verification'],
    ['Page decision','Your approval'],
    ['Finalise','Save the checked page']
  ];
  let position = -1;
  if (s.pending) position = s.pending.phase==='draft'?4:1;
  else if (s.status==='complete') position = 6;
  else if (s.status!=='idle') {
    const last = s.decisions.at(-1);
    if (phase==='Review research') position = 1;
    else if (phase==='Review draft') position = 4;
    else if (phase==='Checking saved work' && last?.page===s.page) {
      if (last.phase==='draft') position = last.action==='accept'?5:2;
      else position = last.action==='accept'?2:0;
    }
    else if (/export|page checked|finalis/i.test(phase)) position = 5;
    else if (/review|scan|recheck|evidence/i.test(phase)) position = 3;
    else if (/writ|draft|claude/i.test(phase)) position = 2;
    else position = 0;
  }
  $('current-number').textContent = 'P. '+(s.pending?.page || s.page || 3);
  $('steps').replaceChildren(...steps.map(([title,sub],i)=>{
    const step = el('li',null,'step');
    const mark = el('span',String(i+1),'mark');
    const words = el('div');
    if (position>i) {
      step.classList.add('done');
      mark.replaceChildren(icon('done'));
      mark.setAttribute('aria-label','Done');
    } else if (position===i) {
      step.classList.add('active');
      step.setAttribute('aria-current','step');
      if (n && (i===2 || i===3)) sub = joined(i===2?'Claude':'Astra','Pass '+n);
    }
    words.append(el('strong',title),el('small',sub));
    step.append(mark,words);
    return step;
  }));
}

function fillMeter(meter,used,limit) {
  meter.max = limit || 1;
  meter.value = Math.max(0,used || 0);
}

function budget(b) {
  const usd = b.openai_limit, claude = b.claude_limit;
  notice('budget-warning',b.min_search && Math.min(usd-b.openai,100-b.usd,(100-b.eur)/1.15)<b.min_search
    ? 'A new search needs at least '+money(b.min_search)+' in both provider and project headroom. You can still review saved work.'
    : '');
  $('astra-cost').textContent = money(b.openai)+' / $'+usd;
  $('claude-cost').textContent = money(b.claude)+' / '+money(claude);
  fillMeter($('astra-meter'), b.openai, usd);
  fillMeter($('claude-meter'), b.claude, claude);
  for (const target of ['run-budget','ledger-details']) {
    const entries = [
      ['OpenAI',b.openai,usd,'$'],['Claude',b.claude,claude,'$'],
      ['Project · USD',b.usd,100,'$'],['Project · EUR',b.eur,100,'€']
    ];
    $(target).replaceChildren(...entries.map(([label,used,limit,currency])=>{
      const block = el('div',null,'meter');
      const line = el('div',null,'row');
      const meter = el('progress');
      meter.setAttribute('aria-label',label+' budget used');
      fillMeter(meter,used,limit);
      line.append(el('span',label),el('span',money(used,currency)+' / '+money(limit,currency)));
      block.append(line,meter);
      return block;
    }));
  }
  $('authorization').textContent = 'I authorize paid calls up to cumulative limits of $'+usd+' for OpenAI and $'+
    claude+' for Claude, subject to both project limits of $100 and €100.';
}

function eventRow(row) {
  const entry = el('li');
  entry.append(el('small',joined(dateText(row.time),row.page && 'Page '+row.page,row.round && 'Pass '+row.round)));
  entry.append(el('strong',joined(cap(row.phase),cap(row.action))));
  if (row.note) entry.append(el('p',row.note));
  return entry;
}

function renderHistory(which) {
  historyTab = which;
  all('[data-history]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.history===which)));
  const entries = [...(state?.[which] || [])].reverse();
  $('events').replaceChildren(...entries.map(eventRow));
  if (!entries.length) $('events').append(el('li',which==='steps'?'No production steps recorded.':'No decisions recorded.'));
}

function renderExports(exports) {
  $('versions').replaceChildren();
  if (!exports.length) $('versions').append(el('p','Versioned files will appear after the first export.'));
  for (const item of [...exports].sort((a,b)=>b.version-a.version)) {
    const row = el('div',null,'version');
    row.append(el('h3','Version '+item.version));
    for (const [field,name] of [['pdf','PDF'],['phone','Phone PDF'],['epub','EPUB']]) {
      const href = item[field];
      if (!/^\/Export\/(?:PDF\/PDF_V[1-9]\d*(?:-Phone)?\.pdf|EPub\/EPub_V[1-9]\d*\.epub)$/.test(href)) continue;
      const link = el('a',name);
      link.href = href;
      link.download = href.split('/').pop();
      link.setAttribute('aria-label','Download version '+item.version+' '+name);
      row.append(link);
    }
    $('versions').append(row);
  }
}

function updateGate(s) {
  const pending = s.pending;
  const running = s.status==='running';
  const live = s.authorized;
  const saved = s.current?.number;
  const number = pending?.page || (s.status==='idle' && saved) || s.page;
  const data = pending?.content || s.current || {};
  const plan = s.plan.find(p=>p.number===number) || {};
  const spec = s.plan.find(p=>p.number===data.number) || plan;
  const reviewing = pending?.phase==='research';
  const sourceCount = data.sources?.length;
  const version = Math.max(0,...s.exports.map(item=>item.version));
  const idle = s.status==='idle';
  const complete = s.status==='complete';
  const caption = joined('Page '+number,plan.part);
  const title = plan.section || plan.title || data.title;
  $('page-caption').textContent = caption;
  $('page-title').textContent = title;
  $('page-facts').textContent = data.working_copy?joined('Working draft',data.words+' words','Research accepted'):data.approved_study?joined('Research accepted',sourceCount+' sources'):(!pending && !complete && !idle && saved)
    ? joined('Showing saved V'+version,'Page '+saved)
    : joined(!pending && version && 'Proof V'+version,data.words && data.words+' words',sourceCount && sourceCount+' sources');
  const stage = {idle:saved?'Saved proof':'Ready to begin',running:live || /Claude|Astra|review sources/.test(s.phase) ? 'Production in progress':'Checking saved work',
    paused:'Production paused',error:'Check required',complete:'Proof ready',waiting:reviewing?'Research decision':'Page decision'};
  const stageTitle = stage[s.status] || 'Studio';
  if ($('stage-label').textContent!==stageTitle) $('stage-label').textContent = stageTitle;
  let message = s.message;
  if (pending) {
    message = reviewing && data.retrospective
      ? 'Review the inputs used for the saved proof. Dismiss requests fresh research. Extend adds sources to the existing findings. Both return here for review.'
      : reviewing ? 'Check the inputs and Astra’s conclusions. Dismiss starts fresh research. Extend adds to the findings. Both return here for your review before Claude writes.'
      : 'The draft passed Astra’s review. Dismiss asks Claude to try again. Extend develops the text within this page’s word limit.';
  } else if (idle) {
    message = saved ? 'Review Astra’s research, then decide whether to accept the checked draft. You can inspect both without paid calls.'
      : 'Start a live run to research your first page. You will review the findings before Claude writes.';
  } else if (running && !message) {
    message = live ? 'Work stops at the next author decision.' : 'Opening the next available checkpoint locally.';
  }
  $('message').textContent = message || '';
  const goal = s.through>number && 'Through page '+s.through;
  notice('phase',running || s.status==='error' ? joined(s.phase,s.round && 'Pass '+s.round,goal) : '');
  document.body.classList.toggle('running',running);
  document.title = joined(stageTitle,title,'BookMaster');
  const bridge=s.bridge;
  $('mode').textContent = !bridge.connected?'Last sync '+dateText(bridge.updated):live?'Live session':'Codex connected';
  const noticeText = bridge.queued ? cap(bridge.queued)+' queued. Waiting for Codex to confirm.' :
    !bridge.connected ? 'Last sync '+dateText(bridge.updated)+'. Open this conversation in Codex to resume. Saved material remains available.' :
    bridge.error || '';
  notice('connection',noticeText);
  if (bridge.queued) $('stage-label').textContent='Waiting for sync';
  $('mode-light').className = live?'live':pending?'attention':'';

  $('decision').hidden = !pending;
  const id = pending?.id || null;
  if (gateId !== id) {
    if (gateId && $('note').value) noteDrafts.set(gateId,$('note').value);
    gateId = id;
    $('note').value = noteDrafts.get(id) || '';
    updateCount();
  }
  if (pending) {
    const next = reviewing && data.retrospective ? 'Accept opens the saved draft without a paid call.'
      : reviewing && !live ? 'Accept saves your choice. Claude will wait for a live run.'
      : reviewing?'Accept keeps these findings and continues to the draft.':'Accept finalises this page for the proof.';
    const cost = live && reviewing && data.retrospective ? 'Dismiss and Extend can start paid work.'
      : live?'Your decision can start paid work under the current limits.':'Any new API work requires a live run.';
    $('effect').textContent = reviewing && !live && !data.retrospective ? next : next+' '+cost;
  }
  const last = s.decisions.at(-1);
  const needsWork = data.approved_study || (s.status==='paused' && last && last.action!=='accept');
  $('local').hidden = !saved || !!pending || running || complete || !!needsWork;
  $('setup').hidden = running || !!(pending && live);
  $('setup').className = pending || !$('local').hidden?'outline':'gold';
  $('setup').querySelector('span').textContent = s.status==='paused'?'Resume live run':'Set up live run';
  $('pause').hidden = !live || !(pending || running);
  $('pause').replaceChildren(icon('pause'),running?'Pause after this call':'Pause session');
  let hint = '';
  if (!$('local').hidden) hint='Saved proof review stays local. A live run can incur API charges.';
  else if (complete) hint='Download the numbered proof in Exports. A live run can continue to the next page.';
  else if (!running && !pending && !s.ready) hint='Provider keys are unavailable. Live production requires both keys.';
  notice('run-hint',hint);
  $('jump').hidden = false;
  $('jump').replaceChildren(joined('Page '+number,pending || !idle?stageTitle:'Page controls'));
  renderDesk(s,data,spec);
}

function updateCount() {
  $('count').textContent = $('note').value.length+' / 400';
}

function render(s) {
  if (!s || !Array.isArray(s.plan) || !s.budget) throw new Error('Invalid local state');
  const old = state;
  state = s;
  if (!old || old.pending?.id!==s.pending?.id || old.status!==s.status) notice('problem','');
  updateGate(s);
  progress(s);
  if (!old || JSON.stringify(old.budget)!==JSON.stringify(s.budget)) budget(s.budget);
  if (lastLearning!==JSON.stringify(s.learning)) {
    lastLearning = JSON.stringify(s.learning);
    $('lessons').replaceChildren(...s.learning.map(tip=>el('li',tip)));
  }
  if (lastExports!==JSON.stringify(s.exports)) {
    lastExports = JSON.stringify(s.exports);
    renderExports(s.exports);
  }
  if ($('history-dialog').open && (!old || old.updated!==s.updated)) renderHistory(historyTab);
}

function setup() {
  if (!state || busy || !online) return;
  const minimum = state.pending?.page || 3;
  const choices = state.plan.filter(p=>p.number>=minimum);
  $('through').replaceChildren(...choices.map(item=>new Option(
    joined('Page '+item.number,item.section || item.title),String(item.number))));
  const goal = Math.max(minimum,state.through || 3);
  $('through').value = String(goal);
  $('allow-transfer').checked = false;
  $('authorize').checked = false;
  $('key-warning').hidden = state.ready;
  notice('start-problem','');
  enable();
  showDialog('start-dialog');
}

function enable() {
  const lock = busy || !online || !state || !!state?.bridge?.queued;
  for (const button of all('[data-action], #setup, #pause, #local')) button.disabled = lock;
  if (state?.pending?.phase==='research' && loadedTicket!==state.pending.id) {
    document.querySelector('[data-action=accept]').disabled = true;
  }
  if (!state?.bridge?.connected) {
    $('local').disabled = $('setup').disabled = true;
    if(state?.authorized) for(const b of all('[data-action]')) b.disabled=true;
  }
  $('start').disabled = lock || !state?.bridge?.connected || !state?.ready || state.status==='running'
    || !$('allow-transfer').checked || !$('authorize').checked;
  $('note').disabled = busy;
  $('actions').setAttribute('aria-busy',String(busy));
}

function goToDesk() {
  if (matchMedia('(max-width:760px)').matches) {
    $('reading').scrollIntoView({block:'start'});
    $('reading').focus({preventScroll:true});
  }
}

// Never retry a submission. A new read reconciles the UI after any ambiguous result.
async function update() {
  clearTimeout(timer);
  if (busy) return;
  const seq = ++requestSerial;
  try {
    const response = await fetch('/api/state',{cache:'no-store',signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw new Error('The private studio is unavailable.');
    const data = await response.json();
    if (seq!==requestSerial) return;
    online = true;
    $('offline').hidden = true;
    const wasRunning = state?.status==='running';
    render(data);
    if (wasRunning && data.pending) goToDesk();
  } catch {
    if (seq!==requestSerial) return;
    online = false;
    $('offline').hidden = false;
    $('mode').textContent = 'Disconnected';
    $('mode-light').className = '';
  } finally {
    if (seq===requestSerial) {
      enable();
      timer = setTimeout(update,document.hidden?30000:state?.bridge?.queued?3000:6500);
    }
  }
}

async function submit(path,body) {
  if (!state || !online || busy) return;
  busy = true;
  ++requestSerial;
  clearTimeout(timer);
  enable();
  notice('problem','');
  notice('start-problem','');
  let error;
  try {
    const response = await fetch('/api/'+path,{method:'POST',
      headers:{'Content-Type':'application/json','X-CSRF-Token':csrf,'X-Studio-Revision':state.bridge.revision},
      body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
    const result = await response.json();
    if (!response.ok || !result.ok) error = result.error || 'The action was not accepted.';
    else {
      if (body.id) {noteDrafts.delete(body.id); $('note').value=''; updateCount();}
      $('start-dialog').close();
    }
  } catch {
    error = 'Could not confirm the action. Check History and the current step before trying again.';
  } finally {
    busy = false;
    await update();
    if (error) notice($('start-dialog').open?'start-problem':'problem',error);
    else if (state.pending) goToDesk();
  }
}

for (const button of all('[data-tab]')) button.onclick = ()=>tab(button.dataset.tab);
for (const button of all('[data-history]')) button.onclick = ()=>renderHistory(button.dataset.history);
for (const button of all('[data-close]')) button.onclick = ()=>button.closest('dialog').close();
for (const button of all('[data-action]')) button.onclick = ()=>{
  if (gateId && state?.pending?.id===gateId) submit('decide',{
    id:gateId,action:button.dataset.action,note:$('note').value.trim(),expected_authorized:state.authorized
  });
};
$('decision').onsubmit = e=>e.preventDefault();
$('note').oninput = updateCount;
$('smaller').onclick = ()=>setSize(zoom-1);
$('larger').onclick = ()=>setSize(zoom+1);
$('reset').onclick = ()=>setSize(1);
$('expand').onclick = ()=>focusMode(!document.body.classList.contains('focus'));
document.addEventListener('keydown',e=>{
  if (e.key==='Escape' && document.body.classList.contains('focus') && !document.querySelector('dialog[open]')) focusMode(false);
});
$('show-cover').onclick = ()=>showDialog('cover-dialog');
$('exports').onclick = ()=>showDialog('export-dialog');
$('history').onclick = ()=>{renderHistory('decisions');showDialog('history-dialog');};
$('log').onclick = ()=>{renderHistory('steps');showDialog('history-dialog');};
$('costs').onclick = ()=>showDialog('budget-dialog');
$('setup').onclick = setup;
$('allow-transfer').onchange = enable;
$('authorize').onchange = enable;
$('start-form').onsubmit = e=>{
  e.preventDefault();
  if (!$('start').disabled && $('allow-transfer').checked && $('authorize').checked)
    submit('start',{through:Number($('through').value),allow_transfer:true,authorized:true});
};
$('local').onclick = ()=>submit('start',{
  through:Math.max(state.current.number,state.page),allow_transfer:false,authorized:false
});
$('pause').onclick = ()=>submit('pause',{});
$('jump').onclick = ()=>{
  $('actions').scrollIntoView({block:'start'});
  $('actions').focus({preventScroll:true});
};
$('return').onclick = goToDesk;
setSize(1);
enable();
update();
