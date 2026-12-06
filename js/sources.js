const vendor = new URL('../vendor/sources/', import.meta.url);
const maxFileSize = 12 * 1024 * 1024;
const maxPageBytes = 2 * 1024 * 1024;
const maxSourceChars = 7000;
const maxTotalChars = 12000;
const maxSources = 5;
let mammothReady;

function clean(value) {
  return value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[\t ]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function excerpt(value, limit, truncated = false) {
  const text = clean(value);
  let end = limit;
  if (text.length > limit) {
    const boundary = Math.max(text.lastIndexOf('\n', limit), text.lastIndexOf(' ', limit));
    if (boundary > limit * 0.9) end = boundary;
  }
  return {text: text.slice(0, end).trimEnd(), truncated: truncated || text.length > limit};
}

async function pdfText(file, limit) {
  const pdfjs = await import(new URL('pdf.min.mjs', vendor));
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', vendor).href;
  const task = pdfjs.getDocument({data: await file.arrayBuffer(), isEvalSupported: false});
  try {
    const pdf = await task.promise;
    const pages = [];
    let length = 0;
    let pageNumber = 1;
    for (; pageNumber <= Math.min(pdf.numPages, 60) && length <= limit; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = clean(content.items.map(item => item.str ? item.str + (item.hasEOL ? '\n' : ' ') : '').join(''));
      if (text) {
        const section = `Seite ${pageNumber}\n${text}`;
        pages.push(section);
        length += section.length + 2;
      }
    }
    if (!pages.length) throw new Error('Das PDF enthält keinen lesbaren Text. Bei Scans bitte zuerst eine Texterkennung durchführen.');
    return excerpt(pages.join('\n\n'), limit, pageNumber <= pdf.numPages);
  } finally {
    await task.destroy();
  }
}

function getMammoth() {
  mammothReady ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('mammoth.browser.min.js', vendor).href;
    script.onload = () => resolve(window.mammoth);
    script.onerror = () => reject(new Error('Der DOCX-Reader konnte nicht geladen werden.'));
    document.head.append(script);
  }).catch(error => {
    mammothReady = undefined;
    throw error;
  });
  return mammothReady;
}

async function readFile(file, limit) {
  if (file.size > maxFileSize) throw new Error('Die Datei ist größer als 12 MB.');
  const extension = file.name.split('.').pop().toLowerCase();
  if (extension === 'pdf') return pdfText(file, limit);
  if (extension === 'docx') {
    const mammoth = await getMammoth();
    const result = await mammoth.extractRawText({arrayBuffer: await file.arrayBuffer()});
    return excerpt(result.value, limit);
  }
  if (['txt', 'md', 'csv'].includes(extension)) return excerpt(await file.text(), limit);
  throw new Error('Bitte PDF, DOCX, TXT, Markdown oder CSV wählen.');
}

function pageUrl(value) {
  const url = new URL(value.trim());
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Bitte einen öffentlichen HTTP- oder HTTPS-Link ohne Zugangsdaten eingeben.');
  }
  url.hash = '';
  return url;
}

function pageIdentity(value) {
  const url = pageUrl(value);
  return url.hostname.toLowerCase().replace(/^www\./, '') + url.pathname.replace(/\/$/, '') + url.search;
}

async function fetchPage(url, signal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), credentials: 'omit', referrerPolicy: 'no-referrer'
  });
  const type = response.headers.get('content-type') || '';
  if (!response.ok || !response.body || !/^(text\/(html|plain)|application\/xhtml\+xml)\b/i.test(type)) {
    throw new Error('Die Seite liefert keinen lesbaren Webtext.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let raw = '';
  let bytes = 0;
  let truncated = false;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      const available = maxPageBytes - bytes;
      if (value.length > available) truncated = true;
      raw += decoder.decode(value.subarray(0, available), {stream: true});
      bytes += value.length;
      if (truncated) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  raw += decoder.decode();
  if (/^text\/plain\b/i.test(type)) return {text: clean(raw), truncated, name: url.hostname};

  // A template keeps page scripts, embedded frames and external images inert.
  const template = document.createElement('template');
  template.innerHTML = raw;
  const name = clean(template.content.querySelector('title')?.textContent || url.hostname);
  template.content.querySelectorAll('script,style,noscript,nav,header,footer,aside,form,template,svg,iframe,[hidden]').forEach(node => node.remove());
  const main = template.content.querySelector('main, [role="main"], article') || template.content;
  main.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,br,section,div,td,tr').forEach(node => node.append('\n'));
  return {text: clean(main.textContent), name, truncated};
}

async function readPage(url, limit, signal, research) {
  try {
    const page = await fetchPage(url, signal);
    if (!page.text) throw new Error('Die Seite enthält keinen auslesbaren Text.');
    return {...excerpt(page.text, limit, page.truncated), name: page.name, url: url.href};
  } catch {
    signal.throwIfAborted();
  }
  try {
    const prompt = `Lies genau diese öffentliche Webseite und fasse ihren Inhalt faktengetreu zusammen. Gib die angegebene Seite als Quelle an. Falls sie nicht zugänglich ist, keine Ersatzseite verwenden: ${url.href}`;
    const result = await research(prompt, signal);
    if (result?.searched !== true || !Array.isArray(result.sources) || typeof result.text !== 'string') throw new Error();
    const match = result.sources.find(source => {
      try { return pageIdentity(source.url) === pageIdentity(url.href); }
      catch { return false; }
    });
    if (!match) throw new Error();
    return {...excerpt(result.text, limit), name: match.title || url.hostname, url: url.href, summary: true};
  } catch {
    signal.throwIfAborted();
    throw new Error('Die Webseite ließ sich nicht verlässlich lesen. Kopiere den gewünschten Text in das Feld „Text einfügen“.');
  }
}

export function setupSources(meeting, research) {
  const get = id => document.getElementById(id);
  const panel = get('sourcePanel');
  const input = get('sourceFile');
  const urlInput = get('sourceUrl');
  const textInput = get('sourceText');
  const list = get('sourceList');
  const status = get('sourceStatus');
  let serial = 0;
  let pending = null;

  function render() {
    list.replaceChildren();
    get('sourceCount').textContent = String(meeting.sources.length);
    for (const source of meeting.sources) {
      const item = document.createElement('li');
      const details = document.createElement('details');
      const title = document.createElement('summary');
      title.textContent = `${source.id} · ${source.name}${source.summary ? ' · Web-Zusammenfassung' : ''}${source.truncated ? ' · Auszug' : ''}`;
      const preview = document.createElement('pre');
      preview.textContent = source.text;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Entfernen';
      remove.addEventListener('click', () => {
        if (meeting.busy || pending) return;
        meeting.sources = meeting.sources.filter(entry => entry !== source);
        status.textContent = 'Quelle entfernt.';
        render();
      });
      details.append(title);
      if (source.url) {
        const link = document.createElement('a');
        link.href = source.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Webseite öffnen';
        details.append(link);
      }
      details.append(preview, remove);
      item.append(details);
      list.append(item);
    }
    updateControls();
  }

  function updateControls() {
    for (const field of panel.querySelectorAll('input, textarea, button')) field.disabled = meeting.busy || !!pending;
  }

  async function add(read, defaultName) {
    if (meeting.busy || pending) return;
    const available = maxTotalChars - meeting.sources.reduce((length, source) => length + source.text.length, 0);
    if (meeting.sources.length >= maxSources || available < 300) {
      status.textContent = 'Quellenlimit erreicht. Entferne eine Quelle, um eine weitere hinzuzufügen.';
      return;
    }
    const controller = new AbortController();
    pending = controller;
    updateControls();
    status.textContent = 'Quelle wird gelesen …';
    try {
      const limit = Math.min(maxSourceChars, available);
      const source = await read(limit, controller.signal);
      if (controller.signal.aborted) return;
      if (meeting.busy) throw new Error('Das Gespräch läuft bereits. Bitte füge die Quelle nach dem laufenden Beitrag hinzu.');
      if (!source.text) throw new Error('Diese Quelle enthält keinen lesbaren Text.');
      meeting.sources.push({...source, id: `Q${++serial}`, name: (source.name || defaultName).slice(0, 150)});
      status.textContent = source.truncated ? 'Auszug hinzugefügt. Über die Quelle kannst du den verwendeten Text prüfen.' : 'Quelle hinzugefügt.';
      render();
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.message || 'Die Quelle konnte nicht gelesen werden.';
    } finally {
      if (pending === controller) pending = null;
      updateControls();
    }
  }

  input.addEventListener('change', () => {
    const file = input.files[0];
    input.value = '';
    if (file) void add(limit => readFile(file, limit), file.name);
  });
  get('sourceLoadUrl').addEventListener('click', () => {
    let url;
    try {
      if (urlInput.value.length > 2000) throw new Error();
      url = pageUrl(urlInput.value);
    } catch {
      status.textContent = 'Bitte einen gültigen öffentlichen HTTP- oder HTTPS-Link eingeben.';
      return;
    }
    void add((limit, signal) => readPage(url, limit, signal, research), url.hostname);
  });
  get('sourceAddText').addEventListener('click', () => {
    const text = textInput.value;
    void add(limit => excerpt(text, limit), 'Eingefügter Text');
  });
  meeting.addEventListener('status', updateControls);
  meeting.addEventListener('change', updateControls);
  meeting.addEventListener('reset', () => {
    pending?.abort();
    pending = null;
    serial = 0;
    input.value = urlInput.value = textInput.value = status.textContent = '';
    render();
  });
}
