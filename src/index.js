// ============================================================
//  CodeShare — Cloudflare Worker
//  code.dhirajbalakrishnan.dev
//
//  Routes:
//    GET  /        → Create form (homepage)
//    POST /new     → Create snippet, returns { id, url }
//    GET  /:id     → View snippet (read-only)
//
//  Storage: Cloudflare KV (binding: SNIPPETS)
//  TTL:     30 days auto-expiry
// ============================================================

const TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

/** Language metadata → CodeMirror mode + CDN file name */
const LANG_META = {
  java:       { label: 'Java',       mode: 'text/x-java',     cdnFile: 'clike'      },
  python:     { label: 'Python',     mode: 'text/x-python',   cdnFile: 'python'     },
  cpp:        { label: 'C++',        mode: 'text/x-c++src',   cdnFile: 'clike'      },
  javascript: { label: 'JavaScript', mode: 'text/javascript', cdnFile: 'javascript' },
  sql:        { label: 'SQL',        mode: 'text/x-sql',      cdnFile: 'sql'        },
};

// ─── Entry point ─────────────────────────────────────────────

export default {
  async fetch(request, env) {
    const url    = new URL(request.url);
    const method = request.method;
    const path   = url.pathname;

    try {
      if (method === 'GET'  && path === '/')        return htmlRes(createPage(env));
      if (method === 'POST' && path === '/new')     return handleCreate(request, env, url);

      // View snippet: /[6-10 alphanumeric chars]
      const viewMatch = path.match(/^\/([a-z0-9]{6,10})$/i);
      if (method === 'GET' && viewMatch)            return handleView(viewMatch[1], env, url);

      return new Response('Not found', { status: 404 });
    } catch (err) {
      console.error('Worker error:', err);
      return new Response('Something went wrong. Try again.', { status: 500 });
    }
  },
};

// ─── Handlers ────────────────────────────────────────────────

async function handleCreate(request, env, url) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonRes({ error: 'Invalid JSON body' }, 400);
  }

  const { code, title = '', language } = body;

  if (!code || typeof code !== 'string' || code.trim().length === 0) {
    return jsonRes({ error: 'code is required and must be a non-empty string' }, 400);
  }
  if (!LANG_META[language]) {
    return jsonRes({ error: `language must be one of: ${Object.keys(LANG_META).join(', ')}` }, 400);
  }
  if (code.length > 100_000) {
    return jsonRes({ error: 'Snippet too large (max 100 KB)' }, 413);
  }

  const id      = generateId();
  const payload = JSON.stringify({
    code:      code.trim(),
    title:     title.trim().slice(0, 120),
    language,
    createdAt: Date.now(),
  });

  await env.SNIPPETS.put(id, payload, { expirationTtl: TTL_SECONDS });

  return jsonRes({ id, url: `${url.origin}/${id}` }, 201);
}

async function handleView(id, env, url) {
  const raw = await env.SNIPPETS.get(id);
  if (!raw) return htmlRes(notFoundPage(env), 404);

  const snippet    = JSON.parse(raw);
  const expiresAt  = new Date(snippet.createdAt + TTL_SECONDS * 1000);
  const expiresStr = expiresAt.toLocaleDateString('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric',
  });

  return htmlRes(viewPage(snippet, id, expiresStr, url.origin, env));
}

// ─── Utility ─────────────────────────────────────────────────

/** Generate a 7-char lowercase alphanumeric ID (crypto-random) */
function generateId() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(7)))
    .map(b => chars[b % chars.length])
    .join('');
}

function htmlRes(body, status = 200) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html;charset=UTF-8' },
  });
}

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// ─── Shared HTML assets ──────────────────────────────────────

const CDN = 'https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16';

const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style>
    .bg{fill:#EEF1F4}.ink{stroke:#0F151C}.bar{fill:#C2381B}
    @media (prefers-color-scheme:dark){.bg{fill:#0C1117}.ink{stroke:#E3EAF2}.bar{fill:#F2714E}}
  </style><rect class="bg ink" x="2" y="2" width="60" height="60" rx="3" fill="none" stroke-width="3"/><g class="ink" fill="none" stroke-width="3.4" stroke-linejoin="miter"><path transform="translate(8.5 0)" d="M0 23h4a9 9 0 0 1 0 18h-4z"/><path transform="translate(25.5 0)" d="M13 23H0V32H13V41H0"/><path transform="translate(42.5 0)" d="M0 23H8Q12 23 12 27.5Q12 32 8 32H0M8 32Q13 32 13 36.5Q13 41 8 41H0V23"/></g><rect class="bar" x="8.5" y="48" width="47" height="3"/></svg>`;

const FONTS = `
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(FAVICON)}">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wght@500;600;700&family=JetBrains+Mono:wght@400;500;600&family=Source+Sans+3:ital,wght@0,400;0,600;1,400&display=swap">
  <meta name="theme-color" content="#EEF1F4" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#0C1117" media="(prefers-color-scheme: dark)">`;

/** Returns link + script tags for CodeMirror + required language modes.
 *  The editor colours come from our own tokens (see css()), so no CodeMirror theme file is loaded. */
function cmAssets(languages) {
  const modeFiles   = [...new Set(languages.map(l => LANG_META[l]?.cdnFile).filter(Boolean))];
  const modeScripts = modeFiles
    .map(f => `  <script src="${CDN}/mode/${f}/${f}.min.js"><\/script>`)
    .join('\n');
  return `
  <link rel="stylesheet" href="${CDN}/codemirror.min.css">
  <script src="${CDN}/codemirror.min.js"><\/script>
${modeScripts}`;
}

/** Brand tokens: cool drafting paper, hairline rules, mono legends, one vermilion accent. */
function css() {
  return `
    :root {
      --bg:#EEF1F4; --surface:#F8FAFB; --surface-2:#E4E9EE;
      --ink:#0F151C; --ink-2:#495768; --ink-3:#7E8B9B;
      --rule:#CBD4DD; --rule-soft:#DDE4EA;
      --accent:#C2381B; --on-accent:#FFFFFF; --ok:#2E6F4E;
      --font-display:"Archivo","Helvetica Neue",Helvetica,Arial,sans-serif;
      --font-body:"Source Sans 3",system-ui,-apple-system,"Segoe UI",sans-serif;
      --font-mono:"JetBrains Mono",ui-monospace,"SF Mono",Menlo,Consolas,monospace;
      --maxw:1080px; --gutter:20px; --nav-h:58px;
    }
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) {
        --bg:#0C1117; --surface:#141B23; --surface-2:#1C242E;
        --ink:#E3EAF2; --ink-2:#9FADBD; --ink-3:#6B7A8B;
        --rule:#27313C; --rule-soft:#1D2630;
        --accent:#F2714E; --on-accent:#190D09; --ok:#5FBF8C;
        color-scheme: dark;
      }
    }
    :root[data-theme="dark"] {
      --bg:#0C1117; --surface:#141B23; --surface-2:#1C242E;
      --ink:#E3EAF2; --ink-2:#9FADBD; --ink-3:#6B7A8B;
      --rule:#27313C; --rule-soft:#1D2630;
      --accent:#F2714E; --on-accent:#190D09; --ok:#5FBF8C;
      color-scheme: dark;
    }

    *, *::before, *::after { box-sizing: border-box; }
    html { -webkit-text-size-adjust: 100%; }
    [id] { scroll-margin-top: calc(var(--nav-h) + 16px); }
    body {
      margin: 0; background: var(--bg); color: var(--ink);
      font-family: var(--font-body); font-size: 17px; line-height: 1.65;
      -webkit-font-smoothing: antialiased; overflow-x: hidden;
      min-height: 100vh; display: flex; flex-direction: column;
    }
    h1, h2, h3 { font-family: var(--font-display); font-weight: 600; letter-spacing: -.022em; line-height: 1.14; margin: 0; text-wrap: balance; }
    p { margin: 0; }
    a { color: inherit; text-decoration: none; }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 2px; }
    ::selection { background: var(--accent); color: var(--on-accent); }
    button, input, select { font: inherit; color: inherit; }

    .wrap {
      max-width: var(--maxw); margin-inline: auto;
      padding-left: max(var(--gutter), env(safe-area-inset-left, 0px));
      padding-right: max(var(--gutter), env(safe-area-inset-right, 0px));
    }
    .legend { font-family: var(--font-mono); font-size: 11px; font-weight: 500; letter-spacing: .16em; text-transform: uppercase; color: var(--ink-3); }
    .num { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }

    body::before { content: ""; position: fixed; inset: 0 0 auto; height: env(safe-area-inset-top, 0px); background: var(--bg); z-index: 60; }
    .site-head {
      position: sticky; top: env(safe-area-inset-top, 0px); z-index: 50;
      background: color-mix(in srgb, var(--bg) 88%, transparent);
      backdrop-filter: saturate(1.4) blur(10px);
      border-bottom: 1px solid var(--rule);
    }
    .site-head .wrap { display: flex; align-items: center; justify-content: space-between; gap: 16px; height: var(--nav-h); }
    .brand { display: flex; align-items: center; gap: 10px; font-family: var(--font-display); font-weight: 600; font-size: 16px; }
    .brand .mark { font-family: var(--font-mono); font-size: 11px; font-weight: 600; letter-spacing: .08em; border: 1px solid var(--ink); padding: 3px 6px; border-radius: 2px; }
    .brand .host { font-family: var(--font-mono); font-size: 11px; font-weight: 400; letter-spacing: .06em; color: var(--ink-3); }
    @media (max-width: 640px) { .brand .host { display: none; } }
    .head-right { display: flex; align-items: center; gap: 10px; }

    .theme-btn {
      width: 34px; height: 34px; display: inline-grid; place-items: center; background: none;
      border: 1px solid var(--rule); border-radius: 2px; color: var(--ink); cursor: pointer;
      transition: border-color .15s ease, background .15s ease;
    }
    .theme-btn:hover { border-color: var(--ink); background: var(--surface); }
    .theme-btn svg { width: 16px; height: 16px; }
    .theme-btn .i-sun { display: none; }
    :root[data-theme="dark"] .theme-btn .i-sun { display: block; }
    :root[data-theme="dark"] .theme-btn .i-moon { display: none; }
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) .theme-btn .i-sun { display: block; }
      :root:not([data-theme="light"]) .theme-btn .i-moon { display: none; }
    }

    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 8px;
      font-family: var(--font-mono); font-size: 11.5px; letter-spacing: .11em; text-transform: uppercase;
      padding: 11px 16px; border-radius: 2px; background: none; cursor: pointer;
      border: 1px solid var(--rule); color: var(--ink);
      transition: background .15s ease, border-color .15s ease, color .15s ease;
    }
    .btn:hover:not(:disabled) { border-color: var(--ink); background: var(--surface); }
    .btn:disabled { opacity: .5; cursor: not-allowed; }
    .btn-primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
    .btn-primary:hover:not(:disabled) { background: var(--accent); border-color: var(--accent); filter: brightness(1.08); }

    main.wrap { flex: 1; padding-block: clamp(32px, 5vw, 60px); width: 100%; }
    .sec-head { display: flex; align-items: baseline; gap: 14px; padding-bottom: 14px; margin-bottom: 22px; border-bottom: 1px solid var(--rule); }
    .sec-head h1, .sec-head h2 { font-size: clamp(22px, 3.4vw, 34px); flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .sec-head .idx { font-family: var(--font-mono); font-size: 12px; font-weight: 500; color: var(--accent); letter-spacing: .08em; }
    .sec-head .aside { font-family: var(--font-mono); font-size: 11px; letter-spacing: .1em; text-transform: uppercase; color: var(--ink-3); white-space: nowrap; }
    @media (max-width: 560px) { .sec-head .aside { display: none; } }

    .lede { color: var(--ink-2); max-width: 60ch; margin-bottom: 26px; }

    .fields { display: flex; align-items: flex-end; gap: 16px; flex-wrap: wrap; padding-bottom: 20px; }
    .form-group { display: flex; flex-direction: column; gap: 7px; }
    label { font-family: var(--font-mono); font-size: 10.5px; letter-spacing: .11em; text-transform: uppercase; color: var(--ink-3); }
    input[type="text"], select {
      background: var(--surface); border: 1px solid var(--rule); border-radius: 2px;
      font-size: 15px; padding: 9px 11px; min-width: 0; transition: border-color .15s ease;
    }
    input[type="text"]:focus, select:focus { outline: none; border-color: var(--ink); }
    input[type="text"]:focus-visible, select:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
    select option { background: var(--surface); color: var(--ink); }

    .editor-box { border: 1px solid var(--rule); border-radius: 2px; overflow: hidden; }
    .CodeMirror {
      height: 460px !important; background: var(--surface); color: var(--ink);
      font-family: var(--font-mono); font-size: 13.5px; line-height: 1.65; font-variant-numeric: tabular-nums;
    }
    @media (max-width: 640px) { .CodeMirror { height: 380px !important; font-size: 13px; } }
    .CodeMirror-gutters { background: var(--surface-2); border-right: 1px solid var(--rule); }
    .CodeMirror-linenumber { color: var(--ink-3); }
    .CodeMirror-cursor { border-left: 2px solid var(--accent); }
    .CodeMirror-selected, .CodeMirror-focused .CodeMirror-selected { background: color-mix(in srgb, var(--accent) 22%, transparent); }
    .CodeMirror-activeline-background { background: var(--surface-2); }
    .cm-s-default .cm-keyword, .cm-s-default .cm-builtin { color: var(--ink); font-weight: 600; }
    .cm-s-default .cm-comment { color: var(--ink-3); font-style: italic; }
    .cm-s-default .cm-string, .cm-s-default .cm-string-2 { color: var(--ink-2); }
    .cm-s-default .cm-number, .cm-s-default .cm-atom { color: var(--accent); }
    .cm-s-default .cm-def, .cm-s-default .cm-variable-2, .cm-s-default .cm-variable-3, .cm-s-default .cm-type { color: var(--ink); }
    .cm-s-default .cm-operator, .cm-s-default .cm-meta, .cm-s-default .cm-bracket { color: var(--ink-2); }
    .CodeMirror-matchingbracket { color: var(--ink) !important; outline: 1px solid var(--ink-3); }

    .actions { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin-top: 20px; }
    .msg { font-family: var(--font-mono); font-size: 12px; letter-spacing: .04em; color: var(--accent); }

    .url-box { display: none; margin-top: 26px; border-top: 1px solid var(--rule); padding-top: 20px; gap: 14px; align-items: center; flex-wrap: wrap; }
    .url-box.visible { display: flex; }
    .url-box .legend { color: var(--ok); }
    .url-box a { font-family: var(--font-mono); font-size: 14px; word-break: break-all; flex: 1; min-width: 200px; text-decoration: underline; text-decoration-color: var(--accent); text-decoration-thickness: 1.5px; text-underline-offset: 3px; }

    .spinner { display: none; width: 12px; height: 12px; border: 2px solid currentColor; border-top-color: transparent; border-radius: 50%; animation: spin .7s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 2s; } }

    .specs { display: flex; flex-wrap: wrap; gap: 0 36px; margin-bottom: 22px; }
    .spec { display: flex; flex-direction: column; gap: 4px; padding-block: 4px; }
    .spec .k { font-family: var(--font-mono); font-size: 10.5px; letter-spacing: .11em; text-transform: uppercase; color: var(--ink-3); }
    .spec .v { font-family: var(--font-mono); font-size: 13px; font-variant-numeric: tabular-nums; }

    .foot { border-top: 1px solid var(--rule); padding-block: 24px; display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    .foot a { text-decoration: underline; text-decoration-color: var(--accent); text-underline-offset: 3px; }

    .centered { max-width: 560px; }
    .centered .lede { margin-bottom: 24px; }
  `;
}

const MOON = `<svg class="i-moon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z"/></svg>`;
const SUN  = `<svg class="i-sun" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="3.1"/><path d="M8 1v1.6M8 13.4V15M15 8h-1.6M2.6 8H1M12.9 3.1l-1.1 1.1M4.2 11.8l-1.1 1.1M12.9 12.9l-1.1-1.1M4.2 4.2 3.1 3.1"/></svg>`;

function header(env, extra = '') {
  return `
  <header class="site-head">
    <div class="wrap">
      <a href="/" class="brand"><span class="mark" aria-hidden="true">DSB</span><span>CodeShare</span>${env && env.SITE_DOMAIN ? `<span class="host">${escHtml(env.SITE_DOMAIN)}</span>` : ''}</a>
      <div class="head-right">
        ${extra}
        <button class="theme-btn" id="themeToggle" type="button" aria-label="Switch colour theme" onclick="toggleTheme()">${MOON}${SUN}</button>
      </div>
    </div>
  </header>`;
}

function footer(env) {
  return `
  <footer class="wrap foot">
    <span class="legend">Built for DSA and DE classes</span>
    <a class="legend" href="https://${escHtml(env.ROOT_DOMAIN)}">${escHtml(env.ROOT_DOMAIN)}</a>
  </footer>`;
}

/**
 * Theme toggle. The theme follows the system until the reader picks one; the pick is stored
 * under the same 'theme' key the main site uses. CodeMirror is coloured by CSS variables,
 * so nothing else needs to change when the theme flips.
 */
function themeScript() {
  return `
    window.toggleTheme = function () {
      var root = document.documentElement;
      var cur = root.getAttribute('data-theme') ||
        (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      var next = cur === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('theme', next); } catch (e) {}
    };
  `;
}

// Inline script for head: applies a saved choice before first paint, otherwise defers to the system.
const FOUC_GUARD = `<script>try{var t=localStorage.getItem('theme');if(t==='dark'||t==='light')document.documentElement.setAttribute('data-theme',t)}catch(e){}<\/script>`;

// ─── Page templates ──────────────────────────────────────────

function createPage(env) {
  const allLangs = Object.keys(LANG_META);
  const options  = allLangs.map(l =>
    `<option value="${l}">${LANG_META[l].label}</option>`
  ).join('\n            ');

  const modeMap = JSON.stringify(
    Object.fromEntries(allLangs.map(l => [l, LANG_META[l].mode]))
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CodeShare | Share code with students</title>
  <meta name="description" content="Paste code, pick a language, send the link. Snippets are deleted after 30 days.">
  ${FONTS}
  ${FOUC_GUARD}
  ${cmAssets(allLangs)}
  <style>${css()}</style>
</head>
<body>
  ${header(env)}

  <main class="wrap">
    <div class="sec-head">
      <span class="idx">01</span>
      <h1>New snippet</h1>
      <span class="aside num">Deleted after 30 days</span>
    </div>
    <p class="lede">Paste the code, pick a language, share the link with the class.</p>

    <div class="fields">
      <div class="form-group" style="flex:1;min-width:220px;">
        <label for="title">Title</label>
        <input type="text" id="title" placeholder="BFS solution, session 12" maxlength="120" autocomplete="off">
      </div>
      <div class="form-group">
        <label for="language">Language</label>
        <select id="language">${options}</select>
      </div>
    </div>

    <div class="editor-box"><div id="editor"></div></div>

    <div class="actions">
      <button class="btn btn-primary" id="shareBtn" onclick="shareSnippet()">
        <span class="spinner" id="spinner"></span>
        <span id="btnText">Share</span>
      </button>
      <span class="msg" id="msg" role="alert"></span>
    </div>

    <div class="url-box" id="urlBox">
      <span class="legend">Link ready</span>
      <a href="#" id="snippetLink" target="_blank" rel="noopener">link</a>
      <button class="btn" onclick="copyUrl(event)">Copy link</button>
    </div>
  </main>

  ${footer(env)}

  <script>
    ${themeScript()}

    const MODES = ${modeMap};

    const editor = CodeMirror(document.getElementById('editor'), {
      mode:           'text/x-java',
      lineNumbers:    true,
      indentUnit:     4,
      tabSize:        4,
      indentWithTabs: false,
      lineWrapping:   false,
      autofocus:      true,
      extraKeys:      { Tab: cm => cm.execCommand('insertSoftTab') },
    });
    window._editors = [editor];

    document.getElementById('language').addEventListener('change', function () {
      editor.setOption('mode', MODES[this.value]);
    });

    async function shareSnippet() {
      const msg  = document.getElementById('msg');
      const code = editor.getValue().trim();
      msg.textContent = '';
      if (!code) { msg.textContent = 'Paste some code first.'; return; }

      const btn     = document.getElementById('shareBtn');
      const spinner = document.getElementById('spinner');
      const btnText = document.getElementById('btnText');

      btn.disabled           = true;
      spinner.style.display  = 'block';
      btnText.textContent    = 'Sharing';

      try {
        const res  = await fetch('/new', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({
            code,
            title:    document.getElementById('title').value,
            language: document.getElementById('language').value,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Server error');

        const linkEl       = document.getElementById('snippetLink');
        linkEl.href        = data.url;
        linkEl.textContent = data.url;

        const urlBox = document.getElementById('urlBox');
        urlBox.classList.add('visible');
        urlBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        spinner.style.display = 'none';
        btnText.textContent = 'Shared';
      } catch (err) {
        msg.textContent = 'Could not share: ' + err.message;
        btn.disabled          = false;
        spinner.style.display = 'none';
        btnText.textContent   = 'Share';
      }
    }

    function copyUrl(event) {
      const url = document.getElementById('snippetLink').href;
      navigator.clipboard.writeText(url).then(() => {
        const btn = event.target;
        btn.textContent = 'Copied';
        setTimeout(() => btn.textContent = 'Copy link', 2000);
      });
    }
  <\/script>

</body>
</html>`;
}

function viewPage(snippet, id, expiresStr, origin, env) {
  const lang     = LANG_META[snippet.language] || LANG_META.java;
  const title    = snippet.title || 'Untitled snippet';
  const shareUrl = `${origin}/${id}`;
  const lines    = snippet.code.split('\n').length;
  // Safely embed code as a JSON string (handles all special chars / XSS)
  const codeJson = JSON.stringify(snippet.code).replace(/</g, '\\u003c');
  const modeJson = JSON.stringify(lang.mode);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escHtml(title)} | CodeShare</title>
  <meta property="og:title"       content="${escHtml(title)}">
  <meta property="og:description" content="Code snippet shared via CodeShare">
  ${FONTS}
  ${FOUC_GUARD}
  ${cmAssets([snippet.language])}
  <style>${css()}
    .CodeMirror-cursor { display: none !important; }
  </style>
</head>
<body>
  ${header(env, '<a href="/" class="btn">New snippet</a>')}

  <main class="wrap">
    <div class="sec-head">
      <span class="idx">${escHtml(lang.label)}</span>
      <h1>${escHtml(title)}</h1>
    </div>

    <div class="specs">
      <div class="spec"><span class="k">Language</span><span class="v">${escHtml(lang.label)}</span></div>
      <div class="spec"><span class="k">Lines</span><span class="v">${lines}</span></div>
      <div class="spec"><span class="k">Expires</span><span class="v">${escHtml(expiresStr)}</span></div>
    </div>

    <div class="editor-box"><div id="viewer"></div></div>

    <div class="actions">
      <button class="btn" onclick="copyCode(event)">Copy code</button>
      <button class="btn" onclick="copyLink(event)">Copy link</button>
      <span class="legend">Save the code locally before it expires</span>
    </div>
  </main>

  ${footer(env)}

  <script>
    ${themeScript()}

    const code     = ${codeJson};
    const shareUrl = ${JSON.stringify(shareUrl)};

    const viewer = CodeMirror(document.getElementById('viewer'), {
      value:        code,
      mode:         ${modeJson},
      lineNumbers:  true,
      readOnly:     true,
      lineWrapping: false,
    });
    window._editors = [viewer];

    function flash(event, label) {
      const btn = event.target;
      btn.textContent = 'Copied';
      setTimeout(() => btn.textContent = label, 2000);
    }
    function copyCode(event) { navigator.clipboard.writeText(code).then(() => flash(event, 'Copy code')); }
    function copyLink(event) { navigator.clipboard.writeText(shareUrl).then(() => flash(event, 'Copy link')); }
  <\/script>

</body>
</html>`;
}

function notFoundPage(env) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Snippet not found | CodeShare</title>
  ${FONTS}
  ${FOUC_GUARD}
  <style>${css()}</style>
</head>
<body>
  ${header(env)}
  <main class="wrap">
    <div class="centered">
      <div class="sec-head">
        <span class="idx">404</span>
        <h1>Snippet not found</h1>
      </div>
      <p class="lede">It may have expired, since snippets are deleted after 30 days, or the link is wrong.</p>
      <a href="/" class="btn btn-primary">Create a new snippet</a>
    </div>
  </main>
  ${footer(env)}
  <script>${themeScript()}<\/script>
</body>
</html>`;
}

// Escape HTML special chars for safe interpolation into HTML attributes / text
function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

