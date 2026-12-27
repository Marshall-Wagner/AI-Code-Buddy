// @ts-check
/* Chat view for AI Code Buddy. Talks to the extension host via postMessage. */
(function () {
  // @ts-ignore - provided by VS Code
  const vscode = acquireVsCodeApi();
  /** @param {string} id */
  const $ = (id) => /** @type {any} */ (document.getElementById(id));

  const ui = {
    profileSelect: $('profileSelect'),
    settingsBtn: $('settingsBtn'),
    modelSelect: $('modelSelect'),
    refreshBtn: $('refreshBtn'),
    modelStatus: $('modelStatus'),
    meterFill: $('meterFill'),
    meterMark: $('meterMark'),
    meter: $('meter'),
    ctxLabel: $('ctxLabel'),
    ctxSource: $('ctxSource'),
    compactBtn: $('compactBtn'),
    contextBox: $('contextBox'),
    settingsPanel: $('settingsPanel'),
    closeSettings: $('closeSettings'),
    pfPreset: $('pfPreset'),
    pfPresetNote: $('pfPresetNote'),
    pfKeyLink: $('pfKeyLink'),
    pfReasoning: $('pfReasoning'),
    pfName: $('pfName'),
    pfKind: $('pfKind'),
    pfUrl: $('pfUrl'),
    pfUrlHint: $('pfUrlHint'),
    pfKey: $('pfKey'),
    pfKeyStatus: $('pfKeyStatus'),
    pfKeyClear: $('pfKeyClear'),
    pfCtx: $('pfCtx'),
    pfSave: $('pfSave'),
    pfTest: $('pfTest'),
    pfNew: $('pfNew'),
    pfDelete: $('pfDelete'),
    pfStatus: $('pfStatus'),
    stCompact: $('stCompact'),
    stThreshold: $('stThreshold'),
    stThresholdVal: $('stThresholdVal'),
    stDefaultCtx: $('stDefaultCtx'),
    stMaxOut: $('stMaxOut'),
    openVsSettings: $('openVsSettings'),
    messages: $('messages'),
    emptyState: $('emptyState'),
    input: $('input'),
    modeBtn: $('modeBtn'),
    modeLabel: $('modeLabel'),
    modeMenu: $('modeMenu'),
    costBtn: $('costBtn'),
    stSmall: $('stSmall'),
    stTimes: $('stTimes'),
    stSmallHint: $('stSmallHint'),
    priceSection: $('priceSection'),
    prModel: $('prModel'),
    prSource: $('prSource'),
    prIn: $('prIn'),
    prCached: $('prCached'),
    prOut: $('prOut'),
    prUnit: $('prUnit'),
    prCurrency: $('prCurrency'),
    prDisplay: $('prDisplay'),
    prRates: $('prRates'),
    prRatesHint: $('prRatesHint'),
    prSave: $('prSave'),
    prFree: $('prFree'),
    prClear: $('prClear'),
    prStatus: $('prStatus'),
    newTaskBtn: $('newTaskBtn'),
    sendBtn: $('sendBtn'),
    stopBtn: $('stopBtn'),
    aaRead: $('aaRead'),
    aaWrite: $('aaWrite'),
    aaCmd: $('aaCmd'),
    saveBtn: $('saveBtn'),
    savePanel: $('savePanel'),
    closeSave: $('closeSave'),
    svFolder: $('svFolder'),
    svBrowse: $('svBrowse'),
    svName: $('svName'),
    svFormat: $('svFormat'),
    svSave: $('svSave'),
    svStatus: $('svStatus'),
    svStatusText: $('svStatusText'),
    svOpen: $('svOpen'),
    svAuto: $('svAuto'),
    svAutoInfo: $('svAutoInfo'),
    slashMenu: $('slashMenu'),
    quoteBox: $('quoteBox'),
    attachments: $('attachments'),
    attachWarn: $('attachWarn'),
    attachBtn: $('attachBtn'),
    composer: $('composer'),
    app: $('app'),
    slotInfo: $('slotInfo'),
    openModels: $('openModels'),
    openWizard: $('openWizard'),
    onboarding: $('onboarding'),
    obStart: $('obStart'),
    obSkip: $('obSkip'),
    obPreset: $('obPreset'),
    obPresetNote: $('obPresetNote'),
    obKeyLink: $('obKeyLink'),
    obUrl: $('obUrl'),
    obKey: $('obKey'),
    obTest: $('obTest'),
    obStatus: $('obStatus'),
    obBack1: $('obBack1'),
    obSaveProvider: $('obSaveProvider'),
    obUseExisting: $('obUseExisting'),
    obSeparatePlan: $('obSeparatePlan'),
    obFallback: $('obFallback'),
    obFallbackAfter: $('obFallbackAfter'),
    obAddProvider: $('obAddProvider'),
    obModelsStatus: $('obModelsStatus'),
    obBack2: $('obBack2'),
    obFinish: $('obFinish'),
    obClose: $('obClose'),
    trustGate: $('trustGate'),
    trustPath: $('trustPath'),
    trustBtn: $('trustBtn'),
    restrictedBtn: $('restrictedBtn'),
    restrictedBanner: $('restrictedBanner'),
    bannerTrust: $('bannerTrust'),
    projectInfo: $('projectInfo'),
    showRules: $('showRules'),
    // Auto-approve
    aaToggle: $('aaToggle'),
    aaPanel: $('aaPanel'),
    aaSummary: $('aaSummary'),
    aaWeb: $('aaWeb'),
    aaPush: $('aaPush'),
    aaSteps: $('aaSteps'),
    aaNoLimit: $('aaNoLimit'),
    // History
    historyPanel: $('historyPanel'),
    closeHistory: $('closeHistory'),
    historySearch: $('historySearch'),
    historyHere: $('historyHere'),
    historyList: $('historyList'),
    historyEmpty: $('historyEmpty'),
    historyClear: $('historyClear'),
    recentBox: $('recentBox'),
    recentList: $('recentList'),
    viewAllHistory: $('viewAllHistory'),
    // Saved connections
    pfDuplicate: $('pfDuplicate'),
    obSaved: $('obSaved'),
    obKeyHint: $('obKeyHint'),
    // Wizard: saving chats
    obChatFolder: $('obChatFolder'),
    obChatBrowse: $('obChatBrowse'),
    obChatName: $('obChatName'),
    obChatPreview: $('obChatPreview'),
    obChatFormat: $('obChatFormat'),
    obChatAuto: $('obChatAuto'),
    obChatStatus: $('obChatStatus'),
    obBack3: $('obBack3'),
    obChatSave: $('obChatSave'),
    obChatSkip: $('obChatSkip'),
    // System prompt
    stPrompt: $('stPrompt'),
    stPromptMode: $('stPromptMode'),
    stPromptSave: $('stPromptSave'),
    stPromptStatus: $('stPromptStatus'),
    stPromptHint: $('stPromptHint'),
    obPrompt: $('obPrompt'),
    obPromptMode: $('obPromptMode'),
    // History encryption
    lockGate: $('lockGate'),
    lockUnlock: $('lockUnlock'),
    lockForgot: $('lockForgot'),
    encStatus: $('encStatus'),
    encSetup: $('encSetup'),
    encUnlock: $('encUnlock'),
    encLock: $('encLock'),
    encChange: $('encChange'),
    encOff: $('encOff'),
    encRemember: $('encRemember'),
    encRememberRow: $('encRememberRow'),
    obEncrypt: $('obEncrypt'),
    obEncryptRow: $('obEncryptRow'),
    // Queue
    procBox: $('procBox'),
    procTitle: $('procTitle'),
    procList: $('procList'),
    queueBox: $('queueBox'),
    queueTitle: $('queueTitle'),
    queueResume: $('queueResume'),
    queueList: $('queueList'),
    // Icon
    iconGrid: $('iconGrid'),
    iconCustom: $('iconCustom'),
    iconHint: $('iconHint'),
    welcomeIcon: $('welcomeIcon'),
  };

  // Chat history
  /** @type {any[]} */
  let historyEntries = [];
  let historyEnabled = true;
  let historyLocked = false;
  /** Entry whose Delete button was clicked once (a second click deletes). */
  let historyConfirmId = '';
  /** @type {any} */
  let historyConfirmTimer = 0;

  /** The settings form is a copy of this profile: its API key is copied on save. */
  let copyKeyFrom = '';
  /** Workspace name, for the file name preview in the wizard. */
  let chatWorkspaceName = '';
  /** The system prompt box in the settings has unsaved changes. */
  let promptDirty = false;

  // Setup wizard state
  /** @type {Map<string, {models: any[], error?: string, loading?: boolean}>} */
  const obModels = new Map();
  let obStep = 'welcome';
  let obShownOnce = false;
  let obWaitingForSave = false;
  /** Profile created/edited in this wizard run (so saving twice does not create duplicates). */
  let obProfileId = '';
  /** Unsaved model choices, kept while the user adds another provider. @type {any} */
  let obDraft = null;

  // Attached images: { name, dataUrl (downscaled, for the model), thumb (for the UI) }
  /** @type {{name: string, dataUrl: string, thumb: string}[]} */
  let attachments = [];
  const MAX_IMAGES = 6;
  const MAX_IMAGE_SIDE = 1568;

  // The message quoted in the input box (whole or a selected part): { text, from } — sent along with the next message.
  /** @type {{text: string, from: 'user' | 'assistant'} | null} */
  let quote = null;

  // Slash command menu
  /** @type {any[]} */
  let slashMatches = [];
  let slashIndex = 0;

  // Save panel state
  let saveSuggestedBase = '';
  let saveFolderEdited = false;
  let lastSavedPath = '';

  /** @type {any} */
  let state = null;
  /** @type {Map<string, {item: any, node: HTMLElement}>} */
  const items = new Map();
  const renderQueue = new Set();
  let renderScheduled = false;

  // Settings form state
  let formProfileId = /** @type {string | null} */ (null);
  let editingNew = false;
  let formDirty = false;

  const SOURCE_LABELS = {
    override: 'Context window: set manually',
    loaded: 'Context window: detected from LM Studio (loaded model)',
    remembered: 'Context window: as LM Studio last loaded the model (not loaded right now)',
    learned: 'Context window: learned from a server error',
    server: 'Context window: reported by the server',
    'model-max': "Context window: the model's maximum",
    preset: 'Context window: assumed for this provider',
    default: 'Context window: estimated (not reported by the server)',
  };
  const STATUS_LABELS = {
    running: 'running',
    approval: 'needs approval',
    done: 'done',
    error: 'error',
    rejected: 'rejected',
  };

  // ------------------------------------------------------------------------------------------
  // Helpers

  /** @param {unknown} s */
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => /** @type {any} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  /** @param {number} n */
  function fmt(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(n >= 1e5 ? 0 : 1) + 'k';
    return String(Math.round(n));
  }

  function isNearBottom() {
    const m = ui.messages;
    return m.scrollHeight - m.scrollTop - m.clientHeight < 80;
  }

  function scrollToBottom() {
    ui.messages.scrollTop = ui.messages.scrollHeight;
  }

  /** @param {any} msg */
  function post(msg) {
    vscode.postMessage(msg);
  }

  // ------------------------------------------------------------------------------------------
  // Markdown (small, safe subset: everything is escaped first)

  /** @param {string} text */
  function inline(text) {
    /** @type {string[]} */
    const codes = [];
    let s = text.replace(/`([^`\n]+)`/g, (_m, c) => {
      codes.push(c);
      return '\u0000' + (codes.length - 1) + '\u0000';
    });
    s = escapeHtml(s);
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
    s = s.replace(/\n/g, '<br>');
    s = s.replace(/\u0000(\d+)\u0000/g, (_m, n) => '<code>' + escapeHtml(codes[Number(n)]) + '</code>');
    return s;
  }

  /** @param {string} code @param {string} lang */
  function codeBlock(code, lang) {
    return (
      '<div class="codeblock"><div class="codebar"><span>' +
      escapeHtml(lang || 'code') +
      '</span><button class="copy-btn" title="Copy">Copy</button></div><pre><code>' +
      escapeHtml(code) +
      '</code></pre></div>'
    );
  }

  /** @param {string} line */
  function splitRow(line) {
    return line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
  }

  /** @param {string} src */
  function renderMarkdown(src) {
    if (!src) return '';
    const lines = src.replace(/\r\n/g, '\n').split('\n');
    /** @type {string[]} */
    const out = [];
    /** @type {string[]} */
    let para = [];
    /** @type {{type: string, items: string[]} | null} */
    let list = null;
    const flushPara = () => {
      if (para.length) out.push('<p>' + inline(para.join('\n')) + '</p>');
      para = [];
    };
    const flushList = () => {
      if (list) out.push('<' + list.type + '>' + list.items.map((t) => '<li>' + inline(t) + '</li>').join('') + '</' + list.type + '>');
      list = null;
    };
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/.exec(line);
      if (fence) {
        flushPara();
        flushList();
        const marker = fence[1];
        const code = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(marker)) code.push(lines[i++]);
        i++;
        out.push(codeBlock(code.join('\n'), fence[2]));
        continue;
      }
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        flushPara();
        flushList();
        const level = Math.min(heading[1].length + 2, 6);
        out.push('<h' + level + '>' + inline(heading[2]) + '</h' + level + '>');
        i++;
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
        flushPara();
        flushList();
        const head = splitRow(line);
        const rows = [];
        i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(splitRow(lines[i++]));
        out.push(
          '<table><thead><tr>' +
            head.map((c) => '<th>' + inline(c) + '</th>').join('') +
            '</tr></thead><tbody>' +
            rows.map((r) => '<tr>' + r.map((c) => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('') +
            '</tbody></table>',
        );
        continue;
      }
      const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
      const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (ul || ol) {
        flushPara();
        const type = ul ? 'ul' : 'ol';
        if (list && list.type !== type) flushList();
        if (!list) list = { type, items: [] };
        list.items.push(/** @type {RegExpExecArray} */ (ul || ol)[1]);
        i++;
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        flushPara();
        flushList();
        const quote = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push('<blockquote>' + inline(quote.join('\n')) + '</blockquote>');
        continue;
      }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        flushPara();
        flushList();
        out.push('<hr>');
        i++;
        continue;
      }
      if (!line.trim()) {
        flushPara();
        flushList();
        i++;
        continue;
      }
      if (list && /^\s{2,}\S/.test(line)) {
        list.items[list.items.length - 1] += '\n' + line.trim();
        i++;
        continue;
      }
      flushList();
      para.push(line);
      i++;
    }
    flushPara();
    flushList();
    return out.join('');
  }

  // ------------------------------------------------------------------------------------------
  // Times

  /** When an item was created: its id starts with the time in base 36 (addItem in agent.ts). @param {any} item */
  function itemTime(item) {
    const m = /^([0-9a-z]+)-/.exec(String((item && item.id) || ''));
    const t = m ? parseInt(m[1], 36) : NaN;
    // Between 2020 and tomorrow; anything else is not a time.
    return t > 1577836800000 && t < Date.now() + 86400000 ? t : undefined;
  }

  /** "3:09 PM" today, "Yesterday, 3:09 PM", "Dec 18, 3:09 PM", "Dec 18, 2025, 3:09 PM". @param {number} t */
  function shortTime(t) {
    const d = new Date(t);
    const now = new Date();
    const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return time;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday, ' + time;
    /** @type {Intl.DateTimeFormatOptions} */
    const day = d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' };
    return d.toLocaleDateString(undefined, day) + ', ' + time;
  }

  /** "Saturday, December 20, 2026 at 3:09:46 PM". @param {number} t */
  function fullTime(t) {
    return new Date(t).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'medium' });
  }

  /** "40 ms", "3.3 s", "12 s", "2 min 5 s", "1 h 3 min". @param {number} ms */
  function duration(ms) {
    if (ms < 1000) return Math.max(0, Math.round(ms)) + ' ms';
    const s = ms / 1000;
    if (s < 10) return s.toFixed(1) + ' s';
    const total = Math.round(s);
    if (total < 60) return total + ' s';
    const min = Math.floor(total / 60);
    if (min < 60) return min + ' min ' + (total % 60) + ' s';
    return Math.floor(min / 60) + ' h ' + (min % 60) + ' min';
  }

  /** Fills an item's time label; a tool card's tooltip also says how long it took. @param {HTMLElement} el @param {any} item */
  function setTime(el, item) {
    const t = itemTime(item);
    el.hidden = !t;
    if (!t) return;
    el.textContent = shortTime(t);
    let title = fullTime(t);
    if (item.type === 'tool') {
      const start = item.started || t;
      if (item.ended && item.ended >= start) title += '\nTook ' + duration(item.ended - start);
      else if (item.status === 'running') title += '\nRunning';
    }
    el.title = title;
  }

  /** A new time label. @param {any} item @param {string} [extra] class */
  function timeLabel(item, extra = '') {
    const el = document.createElement('span');
    el.className = 'item-time' + (extra ? ' ' + extra : '');
    setTime(el, item);
    return el;
  }

  // ------------------------------------------------------------------------------------------
  // Conversation items

  /** @param {any} item @param {boolean} [autoScroll] */
  function addItem(item, autoScroll = true) {
    ui.emptyState.hidden = true;
    const nearBottom = isNearBottom();
    const node = document.createElement('div');
    node.className = 'item item-' + item.type;
    ui.messages.appendChild(node);
    items.set(item.id, { item, node });
    renderItem(item.id);
    if (autoScroll && nearBottom) scrollToBottom();
  }

  /** @param {string} id @param {any} patch */
  function updateItem(id, patch) {
    const entry = items.get(id);
    if (!entry) return;
    Object.assign(entry.item, patch);
    scheduleRender(id);
  }

  /** @param {string} id @param {string} field @param {string} delta */
  function appendItem(id, field, delta) {
    const entry = items.get(id);
    if (!entry) return;
    entry.item[field] = (entry.item[field] || '') + delta;
    scheduleRender(id);
  }

  /** @param {string} id */
  function removeItem(id) {
    const entry = items.get(id);
    if (!entry) return;
    entry.node.remove();
    items.delete(id);
    renderQueue.delete(id);
    if (!items.size) ui.emptyState.hidden = false;
  }

  /** @param {any[]} list */
  function resetItems(list) {
    for (const { node } of items.values()) node.remove();
    items.clear();
    renderQueue.clear();
    // A quoted draft belongs to the old conversation: /new, a history load or a task switch drops it.
    setQuote(null);
    for (const item of list) addItem(item, false);
    ui.emptyState.hidden = list.length > 0;
    scrollToBottom();
  }

  /** @param {string} id */
  function scheduleRender(id) {
    renderQueue.add(id);
    if (renderScheduled) return;
    renderScheduled = true;
    requestAnimationFrame(() => {
      renderScheduled = false;
      const nearBottom = isNearBottom();
      const ids = [...renderQueue];
      renderQueue.clear();
      ids.forEach(renderItem);
      if (nearBottom) scrollToBottom();
    });
  }

  /** @param {string} id */
  function renderItem(id) {
    const entry = items.get(id);
    if (!entry) return;
    const { item, node } = entry;
    switch (item.type) {
      case 'user': {
        node.innerHTML = '<div class="bubble"></div>';
        const bubble = /** @type {HTMLElement} */ (node.firstChild);
        // What the message quoted, above the question (shortened; a click shows all of it).
        if (item.quote && item.quote.text) bubble.appendChild(sentQuote(item.quote));
        if (item.text) {
          const text = document.createElement('div');
          text.className = 'bubble-text';
          text.textContent = item.text;
          bubble.appendChild(text);
        }
        if (item.images && item.images.length) {
          const row = document.createElement('div');
          row.className = 'user-images';
          for (const img of item.images) {
            const el = document.createElement('img');
            el.src = img.thumb;
            el.alt = img.name;
            el.title = img.name;
            row.appendChild(el);
          }
          bubble.appendChild(row);
        }
        // The Quote button and the time, under the bubble.
        const row = document.createElement('div');
        row.className = 'item-actions';
        row.append(quoteButton(item), timeLabel(item, 'block-time'));
        node.appendChild(row);
        break;
      }
      case 'assistant':
        renderAssistant(item, node);
        break;
      case 'tool':
        renderTool(item, node);
        break;
      case 'notice': {
        node.className = 'item item-notice level-' + item.level;
        node.innerHTML =
          '<div class="notice-text">' +
          escapeHtml(item.text).replace(/\n/g, '<br>') +
          '</div>' +
          (item.details ? '<details><summary>Details</summary><div class="md">' + renderMarkdown(item.details) + '</div></details>' : '');
        /** @type {HTMLElement} */ (node.querySelector('.notice-text')).appendChild(timeLabel(item, 'inline-time'));
        const actions = [...(item.action ? [item.action] : []), ...(item.actions || [])];
        if (actions.length) {
          const row = document.createElement('div');
          row.className = 'notice-actions';
          for (const action of actions) {
            const button = document.createElement('button');
            button.className = 'notice-action' + (action === actions[0] ? '' : ' secondary');
            button.textContent = action.label;
            button.addEventListener('click', () => {
              for (const b of row.querySelectorAll('button')) /** @type {HTMLButtonElement} */ (b).disabled = true;
              post({ type: 'noticeAction', id: item.id, action: action.id });
            });
            row.appendChild(button);
          }
          node.appendChild(row);
        }
        break;
      }
    }
  }

  /** @param {any} item @param {HTMLElement} node */
  function renderAssistant(item, node) {
    if (!node.firstChild) {
      node.innerHTML =
        '<details class="reasoning" hidden><summary>Thinking</summary><div class="reasoning-body"></div></details><div class="md"></div>';
      const row = document.createElement('div');
      row.className = 'item-actions';
      row.append(quoteButton(item), timeLabel(item, 'block-time'));
      node.appendChild(row);
    }
    const details = /** @type {HTMLDetailsElement} */ (node.querySelector('.reasoning'));
    const body = /** @type {HTMLElement} */ (node.querySelector('.reasoning-body'));
    const md = /** @type {HTMLElement} */ (node.querySelector('.md'));
    details.hidden = !item.reasoning;
    if (item.reasoning) {
      body.textContent = item.reasoning;
      /** @type {HTMLElement} */ (details.querySelector('summary')).textContent = item.streaming && !item.text ? 'Thinking…' : 'Thoughts';
    }
    md.innerHTML = renderMarkdown(item.text) + (item.streaming ? '<span class="cursor"></span>' : '');
    if (item.streaming) {
      const status = generationStatus(item);
      if (status) {
        const label = document.createElement('span');
        label.className = 'gen-status';
        label.textContent = status;
        md.appendChild(label);
      }
    }
    // Nothing of the reply yet after a while: the server may be busy with other requests, reading a long
    // prompt or loading the model. Saying so keeps it from looking stuck.
    if (item.streaming && !item.text && !item.reasoning && item.waiting >= 10) {
      const wait = document.createElement('div');
      wait.className = 'reply-wait';
      wait.textContent = `Waiting for the server: ${waitDuration(item.waiting)}. It may be busy with another request, reading a long prompt or loading the model.`;
      md.appendChild(wait);
    }
    node.classList.toggle('streaming', !!item.streaming);
  }

  /**
   * What the cursor of a reply that is still coming says: "Thinking…" until the model writes, then how
   * fast it writes ("35 tokens/s"), and what (its thinking, a tool call, or the answer).
   * @param {any} item
   */
  function generationStatus(item) {
    const speed = typeof item.speed === 'number' && item.speed > 0 ? (item.speed >= 10 ? Math.round(item.speed) : item.speed.toFixed(1)) + ' tokens/s' : '';
    if (!item.writing) return item.text || item.reasoning ? speed : 'Thinking…';
    if (item.writing === 'thinking') return speed ? 'Thinking… ' + speed : 'Thinking…';
    if (item.writing === 'tool') return speed ? 'Writing a tool call… ' + speed : 'Writing a tool call…';
    return speed;
  }

  /** "45s", "2 min 5s". @param {number} seconds */
  function waitDuration(seconds) {
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)} min ${seconds % 60}s`;
  }

  /** Tools that run a command: their cards show it as plain text, its live output, and Stop / Continue buttons. */
  const COMMAND_TOOLS = new Set(['run_command', 'start_process']);

  /** The command of a run_command or start_process card, as plain text ('' for other tools). @param {any} item */
  function commandOf(item) {
    if (!item || !COMMAND_TOOLS.has(item.name)) return '';
    try {
      const args = JSON.parse(item.args || '{}');
      return typeof args.command === 'string' ? args.command : '';
    } catch {
      return item.summary || '';
    }
  }

  /** The item shown by a message node. @param {HTMLElement} node */
  function entryItem(node) {
    for (const { item, node: n } of items.values()) if (n === node) return item;
    return undefined;
  }

  /** Timers that show a running command's buttons (quick commands finish before they appear). */
  const runButtonTimers = new WeakMap();

  /** @param {any} item @param {HTMLElement} node */
  function showRunButtons(item, node) {
    const row = /** @type {HTMLElement} */ (node.querySelector('.tool-run'));
    if (!COMMAND_TOOLS.has(item.name) || item.status !== 'running') {
      row.hidden = true;
      return;
    }
    if (!row.hidden || runButtonTimers.has(node)) return;
    runButtonTimers.set(
      node,
      setTimeout(() => {
        runButtonTimers.delete(node);
        const current = entryItem(node);
        if (!current || current.status !== 'running') return;
        const follow = isNearBottom();
        row.querySelectorAll('button').forEach((b) => (b.disabled = false));
        row.hidden = false;
        if (follow) scrollToBottom();
      }, 1500),
    );
  }

  /** @param {any} item @param {HTMLElement} node */
  function renderTool(item, node) {
    if (!node.firstChild) {
      node.innerHTML =
        '<div class="tool-head"><span class="tool-name"></span><span class="tool-summary"></span>' +
        '<button class="link-btn tool-copy" title="Copy the command" hidden>Copy</button><span class="item-time tool-time"></span><span class="badge"></span></div>' +
        '<div class="tool-images" hidden></div>' +
        '<div class="approval" hidden><div class="approval-note"></div>' +
        '<textarea class="feedback" rows="2" placeholder="Optional feedback for the agent"></textarea>' +
        '<div class="buttons"><button class="approve">Approve</button><button class="secondary reject">Reject</button></div></div>' +
        '<details class="tool-details"><summary>Details</summary>' +
        '<div class="label cmd-label" hidden>Command</div><pre class="cmdline" hidden></pre>' +
        '<div class="label">Arguments</div><pre class="args"></pre>' +
        '<div class="label out-label">Output</div><pre class="output"></pre>' +
        '<button class="link-btn tool-full" hidden title="Shortened here to save memory. Opens the whole output in an editor tab.">Show full output</button></details>' +
        // Below the live output, which keeps the chat scrolled to the bottom.
        '<div class="buttons tool-run" hidden>' +
        '<button class="secondary run-stop" title="Stop this command. The agent goes on with the output so far.">Stop command</button>' +
        '<button class="secondary run-keep" title="Let the command keep running in the background (for example a server) and let the agent go on.">Continue while running</button></div>';
      /** @type {HTMLElement} */ (node.querySelector('.tool-copy')).addEventListener('click', (ev) => {
        const button = /** @type {HTMLElement} */ (ev.currentTarget);
        const command = commandOf(entryItem(node));
        if (!command) return;
        post({ type: 'copy', text: command });
        button.textContent = 'Copied';
        setTimeout(() => (button.textContent = 'Copy'), 1200);
      });
      /** @type {HTMLElement} */ (node.querySelector('.tool-full')).addEventListener('click', () => post({ type: 'showFullOutput', id: item.id }));
      /** @param {'stop' | 'keep'} action */
      const control = (action) => {
        post({ type: 'commandControl', id: item.id, action });
        node.querySelectorAll('.tool-run button').forEach((b) => (/** @type {HTMLButtonElement} */ (b).disabled = true));
      };
      /** @type {HTMLElement} */ (node.querySelector('.run-stop')).addEventListener('click', () => control('stop'));
      /** @type {HTMLElement} */ (node.querySelector('.run-keep')).addEventListener('click', () => control('keep'));
      /** @param {boolean} approved */
      const respond = (approved) => {
        const feedback = /** @type {HTMLTextAreaElement} */ (node.querySelector('.feedback')).value;
        post({ type: 'approval', id: item.id, approved, feedback });
        /** @type {HTMLElement} */ (node.querySelector('.approval')).hidden = true;
      };
      /** @type {HTMLElement} */ (node.querySelector('.approve')).addEventListener('click', () => respond(true));
      /** @type {HTMLElement} */ (node.querySelector('.reject')).addEventListener('click', () => respond(false));
    }
    node.className = 'item item-tool status-' + item.status;
    /** @type {HTMLElement} */ (node.querySelector('.tool-name')).textContent = item.name;
    const summary = /** @type {HTMLElement} */ (node.querySelector('.tool-summary'));
    summary.textContent = item.summary;
    summary.title = item.summary;
    /** @type {HTMLElement} */ (node.querySelector('.badge')).textContent = /** @type {any} */ (STATUS_LABELS)[item.status] || item.status;
    setTime(/** @type {HTMLElement} */ (node.querySelector('.tool-time')), item);

    const approval = /** @type {HTMLElement} */ (node.querySelector('.approval'));
    approval.hidden = item.status !== 'approval';
    if (item.status === 'approval') {
      const note = /** @type {HTMLElement} */ (node.querySelector('.approval-note'));
      const warning = item.approvalWarning ? '<div class="approval-warning"></div>' : '';
      if (item.approvalKind === 'command') {
        note.innerHTML = 'Run this command?<pre class="cmd"></pre>';
        /** @type {HTMLElement} */ (note.querySelector('.cmd')).textContent = item.approvalNote || item.summary;
      } else if (item.approvalKind === 'write') {
        note.textContent = (item.approvalNote || 'Change a file') + '. Review the diff in the editor, then approve or reject.';
      } else {
        note.textContent = (item.approvalNote || 'Read') + '?';
      }
      if (warning) {
        note.insertAdjacentHTML('afterbegin', warning);
        /** @type {HTMLElement} */ (note.querySelector('.approval-warning')).textContent = '⚠ ' + item.approvalWarning;
      }
    }
    /** @type {HTMLElement} */ (node.querySelector('.args')).textContent = item.args || '{}';
    // Commands also appear as plain text (the arguments are JSON, with escaped quotes and backslashes).
    const command = commandOf(item);
    /** @type {HTMLElement} */ (node.querySelector('.tool-copy')).hidden = !command;
    /** @type {HTMLElement} */ (node.querySelector('.cmd-label')).hidden = !command;
    const cmdline = /** @type {HTMLElement} */ (node.querySelector('.cmdline'));
    cmdline.hidden = !command;
    cmdline.textContent = command;
    const output = /** @type {HTMLElement} */ (node.querySelector('.output'));
    output.textContent = item.output || '';
    output.hidden = !item.output;
    /** @type {HTMLElement} */ (node.querySelector('.out-label')).hidden = !item.output;
    /** @type {HTMLElement} */ (node.querySelector('.tool-full')).hidden = !item.shortened;
    // Screenshots the tool sent to the model (small versions).
    const imageBox = /** @type {HTMLElement} */ (node.querySelector('.tool-images'));
    const images = item.images || [];
    if (imageBox.childElementCount !== images.length) {
      imageBox.innerHTML = '';
      for (const im of images) {
        const img = document.createElement('img');
        img.src = im.thumb;
        img.alt = im.name;
        img.title = im.name + ' (sent to the model)';
        imageBox.appendChild(img);
      }
    }
    imageBox.hidden = !images.length;
    showRunButtons(item, node);
    // Show live command output while it runs.
    if (COMMAND_TOOLS.has(item.name) && item.status === 'running' && item.output) {
      /** @type {HTMLDetailsElement} */ (node.querySelector('.tool-details')).open = true;
      output.scrollTop = output.scrollHeight;
    }
  }

  // ------------------------------------------------------------------------------------------
  // Header, context meter and settings

  function activeProfile() {
    return state && state.profiles.find((/** @type {any} */ p) => p.id === state.activeProfileId);
  }

  /** @param {any} m */
  function modelLabel(m) {
    const bits = [];
    if (m.loaded) bits.push('loaded');
    if (m.loadedContext) bits.push(fmt(m.loadedContext) + ' ctx');
    else if (m.maxContext) bits.push('max ' + fmt(m.maxContext) + ' ctx');
    return bits.length ? m.id + '  (' + bits.join(', ') + ')' : m.id;
  }

  /** @param {HTMLElement} el */
  function isFocused(el) {
    return document.activeElement === el;
  }

  function renderState() {
    if (!state) return;
    const profile = activeProfile();

    // Profiles and models (the ones used by the current mode). The lists are only rebuilt when they changed:
    // rebuilding a list while the user has it open closes it and loses the choice being made.
    const current = state.activeModel;
    /** @type {Array<[string, string]>} */
    const profileOptions = state.profiles.map((/** @type {any} */ p) => [p.id, profileLabel(p)]);
    /** @type {Array<[string, string]>} */
    const modelOptions = [];
    if (state.modelsLoading) {
      modelOptions.push([current || '', 'Loading models…']);
    } else {
      if (!state.models.length && !current) modelOptions.push(['', state.modelsError ? 'No models (connection failed)' : 'No models found']);
      if (current && !state.models.some((/** @type {any} */ m) => m.id === current)) modelOptions.push([current, current + '  (not listed by the server)']);
      for (const m of state.models) modelOptions.push([m.id, modelLabel(m)]);
      modelOptions.push(['__enter__', 'Enter a model name…']);
    }
    setOptions(ui.profileSelect, profileOptions, state.activeProfileId);
    setOptions(ui.modelSelect, modelOptions, current || '');
    ui.profileSelect.disabled = state.busy;
    ui.modelSelect.disabled = state.busy || state.modelsLoading;
    ui.refreshBtn.disabled = state.modelsLoading;

    // Which model the header shows, and the fallback model.
    const infoBits = [];
    if (state.modelSetup && state.modelSetup.separatePlan) infoBits.push(state.slotRole === 'plan' ? 'Plan model' : 'Act model');
    if (state.fallbackLabel && state.settings.mode === 'act') infoBits.push('Fallback: ' + state.fallbackLabel);
    ui.slotInfo.hidden = !infoBits.length;
    ui.slotInfo.textContent = infoBits.join(' · ');

    if (state.modelsError) {
      showStatus(ui.modelStatus, false, state.modelsError);
    } else if (state.modelWarnings && state.modelWarnings.length) {
      showStatus(ui.modelStatus, false, state.modelWarnings.join('\n'), 'warn');
    } else {
      ui.modelStatus.hidden = true;
    }

    // Settings controls
    const s = state.settings;
    setModeLabel(s.mode);
    ui.aaRead.checked = s.autoApproveReads;
    ui.aaWrite.checked = s.autoApproveWrites;
    ui.aaCmd.checked = s.autoApproveCommands;
    ui.aaWeb.checked = !!s.autoApproveWeb;
    ui.aaPush.value = s.autoApproveGitPush || 'ask';
    const steps = typeof s.maxToolSteps === 'number' ? s.maxToolSteps : 25;
    ui.aaNoLimit.checked = steps === 0;
    ui.aaSteps.disabled = steps === 0;
    if (!isFocused(ui.aaSteps)) ui.aaSteps.value = steps === 0 ? '' : String(steps);
    ui.aaSteps.placeholder = steps === 0 ? 'no limit' : '';
    renderAutoApproveSummary();
    ui.stCompact.checked = s.compactionEnabled;
    if (!isFocused(ui.stThreshold)) ui.stThreshold.value = String(Math.round(s.compactionThreshold * 100));
    ui.stThresholdVal.textContent = ui.stThreshold.value;
    if (!isFocused(ui.stDefaultCtx)) ui.stDefaultCtx.value = String(s.defaultContextWindow);
    if (!isFocused(ui.stMaxOut)) ui.stMaxOut.value = String(s.maxOutputTokens);
    ui.stSmall.value = s.smallContextMode || 'auto';
    ui.stTimes.checked = s.showTimestamps !== false;
    document.body.classList.toggle('no-times', s.showTimestamps === false);
    if (!isFocused(ui.prDisplay)) setCurrencyOptions(ui.prDisplay, s.costCurrency || 'USD');
    // The system prompt box keeps unsaved typing.
    if (!promptDirty) {
      ui.stPrompt.value = s.systemPrompt || '';
      ui.stPromptMode.value = s.systemPromptMode || 'add';
    }
    ui.stPromptHint.textContent =
      state.systemPromptSource === 'workspace'
        ? "This workspace's .vscode/settings.json sets the system prompt, so it is used here and changes are saved there."
        : 'Sent with every request. Environment details, project rules and context-management notes are always included.';

    // Busy state
    // While busy, Send queues the message: it reaches the model after the current tool step.
    ui.sendBtn.textContent = state.busy ? 'Queue' : 'Send';
    ui.sendBtn.title = state.busy ? 'Queue this message: the agent gets it after its current step' : 'Send (Enter)';
    ui.stopBtn.hidden = !state.busy;
    ui.compactBtn.disabled = state.busy;
    renderProcesses();
    renderQueued();

    // Settings form
    if (!ui.settingsPanel.hidden) {
      if (!editingNew && !formDirty) {
        const p = state.profiles.find((/** @type {any} */ x) => x.id === formProfileId) || profile;
        fillForm(p, false);
      } else {
        updateFormHints();
      }
      // The price editor follows the model in use unless it was opened for a particular model.
      const t = defaultPriceTarget();
      if (priceFollowsModel && t && (!priceTarget || t.profileId !== priceTarget.profileId || t.model !== priceTarget.model)) {
        loadPrice(t.profileId, t.model);
      }
    }
    renderUsage();
    updateVisionWarning();

    // Workspace trust: the trust screen comes before everything else, including the setup wizard.
    const trust = state.trust || { trusted: true, restricted: false };
    const trustGate = !trust.trusted && !trust.restricted;
    // Then an encrypted, locked chat history: nothing is shown until it is unlocked.
    const enc = state.historyLock || { enabled: false, locked: false, remembered: false };
    const lockGate = !trustGate && enc.enabled && enc.locked;
    const gate = trustGate || lockGate;
    ui.trustGate.hidden = !trustGate;
    ui.lockGate.hidden = !lockGate;
    ui.app.classList.toggle('trust-mode', gate);
    ui.trustPath.textContent = trust.folder || '';
    ui.restrictedBanner.hidden = trust.trusted || !trust.restricted;
    renderEncryption(enc);
    if (!gate && state.needsOnboarding && !obShownOnce) {
      obShownOnce = true;
      showOnboarding('welcome');
    }

    // Loaded rules and skills (settings panel).
    const project = state.project || { rules: [], skills: [], truncated: false };
    const ruleTokens = project.rules.reduce((/** @type {number} */ s, /** @type {any} */ r) => s + r.tokens, 0);
    ui.projectInfo.textContent =
      (project.rules.length
        ? `${project.rules.length} rule file${project.rules.length === 1 ? '' : 's'} (~${fmt(ruleTokens)} tokens per request): ${project.rules.map((/** @type {any} */ r) => r.label).join(', ')}.`
        : 'No rules loaded. Add AGENTS.md, .clinerules or .ai-code-buddy/rules/*.md to the project, or ~/.ai-code-buddy/rules/*.md for all projects.') +
      (project.truncated ? ' Cut off to fit the context window.' : '') +
      ` ${project.skills.length ? `Skills: ${project.skills.map((/** @type {any} */ s) => s.name).join(', ')}.` : 'No skills installed.'}` +
      (trust.trusted ? '' : ' (Project rules and skills are off until you trust this folder.)');

    // Keep the wizard's provider lists current (e.g. after adding a provider). A slot waiting for a
    // provider that was just saved selects it as soon as it shows up, and loads its models.
    if (!ui.onboarding.hidden && obStep === 'models') {
      for (const name of ['act', 'plan', 'fallback']) {
        const el = slotEl(name);
        const pSel = /** @type {HTMLSelectElement | null} */ (el.querySelector('.ob-profile'));
        if (pSel && fillProfileOptions(pSel, pSel.dataset.pending || pSel.value)) loadSlotModels(el, el.dataset.want || '');
      }
    }
  }

  /** @param {HTMLSelectElement} select @param {string} value @param {string} label */
  function addOption(select, value, label) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    select.appendChild(opt);
  }

  /**
   * Puts these options into a list and selects `value`, leaving the list alone when it already has them.
   * @param {HTMLSelectElement} select @param {Array<[string, string]>} options @param {string} value
   */
  function setOptions(select, options, value) {
    const key = JSON.stringify(options);
    if (select.dataset.options !== key) {
      select.innerHTML = '';
      for (const [v, label] of options) addOption(select, v, label);
      select.dataset.options = key;
    }
    if (select.value !== value) select.value = value;
  }

  /**
   * A connection's name for the pickers. Two connections with the same name (an LM Studio on another
   * computer saved as "LM Studio (local)" next to the built-in one) are told apart by their address.
   * @param {any} p
   */
  function profileLabel(p) {
    const same = state.profiles.filter((/** @type {any} */ o) => o.name.toLowerCase() === p.name.toLowerCase());
    if (same.length < 2) return p.name;
    try {
      return p.name + ' · ' + new URL(p.baseUrl).host;
    } catch {
      return p.name + ' · ' + p.baseUrl;
    }
  }

  function renderUsage() {
    if (!state) return;
    const u = state.usage;
    const ratio = u.contextWindow ? u.promptTokens / u.contextWindow : 0;
    ui.meterFill.style.width = Math.min(100, ratio * 100).toFixed(1) + '%';
    ui.meterMark.hidden = !u.autoCompact;
    ui.meterMark.style.left = (u.threshold * 100).toFixed(1) + '%';
    ui.meter.classList.toggle('warn', ratio >= u.threshold * 0.75 && ratio < u.threshold);
    ui.meter.classList.toggle('danger', ratio >= u.threshold);
    ui.ctxLabel.textContent = '~' + fmt(u.promptTokens) + ' / ' + fmt(u.contextWindow) + ' tokens (' + Math.round(ratio * 100) + '%)';
    const small = smallContextActive();
    ui.ctxSource.textContent =
      (/** @type {any} */ (SOURCE_LABELS)[u.source] || '') + (u.compactions ? ' · compacted ' + u.compactions + '×' : '') + (small ? ' · small-context mode' : '');
    ui.stSmallHint.textContent =
      (small ? 'Active now' : 'Not active') +
      ' (context window ' + fmt(u.contextWindow) + ' tokens). When active, long tool output is cut to an excerpt the agent can fetch in full, large files come back as an outline, older tool output is hidden during compaction, and tool descriptions are shorter.';
    ui.contextBox.title =
      u.description + '\n' + (u.autoCompact ? 'Auto-compaction starts at ' + Math.round(u.threshold * 100) + '% of the window.' : 'Auto-compaction is off.');
    renderCost(u.cost);
  }

  /** The small context optimizations apply to the current model (same rule as the extension: 48K or less). */
  function smallContextActive() {
    if (!state) return false;
    const mode = state.settings.smallContextMode || 'auto';
    return mode === 'on' || (mode === 'auto' && state.usage.contextWindow > 0 && state.usage.contextWindow <= 49152);
  }

  // ---------- cost ----------

  /** The chat's estimated cost next to the context meter. @param {any} c */
  function renderCost(c) {
    if (!c || !c.text) {
      ui.costBtn.hidden = true;
      return;
    }
    ui.costBtn.hidden = false;
    ui.costBtn.textContent = c.text;
    ui.costBtn.classList.toggle('unpriced', !!c.unpriced);
    const lines = [];
    if (c.free) lines.push('Free: every model in this chat runs on your own computer or network.');
    else lines.push('Estimated cost of this chat' + (c.estimated ? ' (some token counts are estimates, so the total is approximate)' : '') + '.');
    if (c.unpriced) lines.push('"≥": some models have no price yet, so their tokens are not included.');
    if (c.missingRates && c.missingRates.length) {
      lines.push(`Enter the exchange rate for ${c.missingRates.join(' and ')} under Model prices to see one total in ${c.currency}.`);
    }
    if (c.details) lines.push('', c.details);
    lines.push('', 'Click to see or set model prices.');
    ui.costBtn.title = lines.join('\n');
    ui.costBtn.setAttribute('aria-label', 'Chat cost ' + c.text + '. Set model prices');
    ui.costBtn.classList.toggle('unpriced', !!c.unpriced || !!(c.missingRates && c.missingRates.length));
    renderRates();
  }

  // ---------- currencies ----------

  /** Currencies offered in the lists (any other code can be set in settings.json). */
  const CURRENCIES = ['USD', 'CNY', 'JPY', 'EUR', 'GBP', 'KRW', 'INR', 'CAD', 'AUD', 'NZD', 'CHF', 'HKD', 'SGD', 'TWD', 'BRL', 'MXN', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'TRY', 'RUB', 'UAH', 'IDR', 'THB', 'VND', 'MYR', 'PHP', 'ZAR', 'ILS', 'AED', 'SAR'];
  /** @type {Intl.DisplayNames | undefined} */
  let currencyNames;
  try {
    currencyNames = new Intl.DisplayNames(['en'], { type: 'currency' });
  } catch {
    currencyNames = undefined;
  }

  /** @param {string} code */
  function currencyLabel(code) {
    const name = currencyNames ? currencyNames.of(code) : '';
    return name && name !== code ? `${code} – ${name}` : code;
  }

  /** Fills a currency list once, and selects `value` (adding it when it isn't one of the usual ones). @param {HTMLSelectElement} select @param {string} value */
  function setCurrencyOptions(select, value) {
    if (!select.options.length) for (const code of CURRENCIES) addOption(select, code, currencyLabel(code));
    if (value && !Array.from(select.options).some((o) => o.value === value)) addOption(select, value, currencyLabel(value));
    select.value = value || 'USD';
  }

  /** An amount with its currency sign, e.g. $0.15, CN¥1.00, ¥15. @param {number} n @param {string} currency */
  function money(n, currency) {
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 6 }).format(n);
    } catch {
      return `${n} ${currency}`;
    }
  }

  function costSettings() {
    const s = state ? state.settings : {};
    return { display: s.costCurrency || 'USD', rates: /** @type {Record<string, number>} */ (s.exchangeRates || {}) };
  }

  /**
   * One "1 USD = … CNY" field for each currency that needs a rate: the currency costs are shown in, the
   * currency being typed into the price editor, any the cost is waiting for, and those that have a rate.
   */
  function renderRates() {
    if (!state || ui.settingsPanel.hidden) return;
    if (ui.prRates.contains(document.activeElement)) return; // keep what is being typed
    const { display, rates } = costSettings();
    const cost = state.usage && state.usage.cost;
    const codes = new Set([display, ui.prCurrency.value, ...((cost && cost.missingRates) || []), ...Object.keys(rates)]);
    codes.delete('USD');
    codes.delete('');
    ui.prRates.innerHTML = '';
    ui.prRatesHint.hidden = !codes.size;
    for (const code of [...codes].sort()) {
      const row = document.createElement('label');
      row.className = 'rate-row';
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.step = 'any';
      input.placeholder = 'rate';
      input.value = rates[code] ? String(rates[code]) : '';
      input.setAttribute('aria-label', `How much ${code} one US dollar buys`);
      input.addEventListener('change', () => {
        const next = { ...costSettings().rates };
        const n = Number(input.value.replace(',', '.'));
        if (input.value.trim() && Number.isFinite(n) && n > 0) next[code] = n;
        else delete next[code];
        post({ type: 'setting', key: 'exchangeRates', value: next });
      });
      row.append('1 USD = ', input, ` ${code}`);
      if (!rates[code]) {
        const warn = document.createElement('span');
        warn.className = 'rate-missing';
        warn.textContent = 'not set';
        row.append(warn);
      }
      ui.prRates.append(row);
    }
  }

  /** Model the price editor is showing (profile id and model id). @type {{ profileId: string, model: string } | undefined} */
  let priceTarget;
  /** @type {any} */
  let priceInfo;
  /** The editor shows the model in use (not one picked from the cost or a notice). */
  let priceFollowsModel = true;

  /** Opens the settings panel at the price editor, for one model. @param {string} profileId @param {string} model */
  function openPrices(profileId, model) {
    if (ui.settingsPanel.hidden) openSettings();
    const t = defaultPriceTarget();
    priceFollowsModel = !!t && t.profileId === profileId && t.model === model;
    loadPrice(profileId, model);
    ui.priceSection.scrollIntoView({ block: 'start' });
    ui.prIn.focus();
  }

  /** @param {string} profileId @param {string} model */
  function loadPrice(profileId, model) {
    priceTarget = profileId && model ? { profileId, model } : undefined;
    priceInfo = undefined;
    ui.prStatus.textContent = '';
    renderPriceEditor();
    if (priceTarget) post({ type: 'getPrice', profileId, model });
  }

  /** The model the editor shows when the settings panel opens: the one in use. */
  function defaultPriceTarget() {
    if (!state) return undefined;
    return state.activeModel ? { profileId: state.activeProfileId, model: state.activeModel } : undefined;
  }

  function priceUnit() {
    return Number(ui.prUnit.value) || 1_000_000;
  }

  /** A price per million tokens shown in the chosen unit. @param {number | undefined} perMillion */
  function showPrice(perMillion) {
    if (perMillion === undefined || perMillion === null) return '';
    const v = (perMillion * priceUnit()) / 1_000_000;
    return String(Number(v.toPrecision(6)));
  }

  /** @param {any} p */
  function priceText(p) {
    const unit = priceUnit() === 1000 ? 'per thousand tokens' : 'per million tokens';
    const cur = p.currency || 'USD';
    const m = (/** @type {number} */ v) => money(Number(showPrice(v)), cur);
    return m(p.input) + ' in' + (p.cachedInput !== undefined ? ', ' + m(p.cachedInput) + ' cached' : '') + ', ' + m(p.output) + ' out, ' + unit;
  }

  function renderPriceEditor() {
    const disabled = !priceTarget;
    for (const el of [ui.prIn, ui.prCached, ui.prOut, ui.prSave, ui.prFree]) el.disabled = disabled;
    if (!priceTarget) {
      ui.prModel.textContent = 'Choose a model first.';
      ui.prSource.textContent = '';
      ui.prClear.hidden = true;
      ui.prIn.value = ui.prCached.value = ui.prOut.value = '';
      return;
    }
    const info = priceInfo;
    ui.prModel.textContent = priceTarget.model + (info ? ' · ' + info.profileName : '');
    if (!info) {
      ui.prSource.textContent = 'Loading…';
      ui.prClear.hidden = true;
      return;
    }
    renderPriceNotes();
    const p = info.price;
    ui.prIn.value = p ? showPrice(p.input) : '';
    ui.prCached.value = p && p.cachedInput !== undefined ? showPrice(p.cachedInput) : '';
    ui.prOut.value = p ? showPrice(p.output) : '';
    // Prices are shown in their own currency (provider lists are in US dollars). A model without a price is
    // typed in the currency costs are shown in, which is usually the one the provider bills in.
    const currency = p ? p.currency || 'USD' : info.source === 'unknown' ? costSettings().display : 'USD';
    setCurrencyOptions(ui.prCurrency, currency);
    ui.prClear.hidden = info.source !== 'custom';
    ui.prClear.textContent = info.listed ? "Use the provider's prices" : 'Remove my prices';
    renderRates();
  }

  /** Where the price comes from (the listed price is shown in the chosen unit). */
  function renderPriceNotes() {
    const info = priceInfo;
    if (!info) return;
    /** @type {string[]} */
    const notes = [];
    if (info.source === 'custom') notes.push('Using the prices you entered.' + (info.listed ? ' ' + info.profileName + ' lists ' + priceText(info.listed) + '.' : ''));
    else if (info.source === 'provider') notes.push('Prices from ' + info.profileName + "'s model list. Enter your own to override them.");
    else if (info.source === 'local') notes.push('Free: this model runs on LM Studio or a server on your computer or network. Enter prices if it costs you something.');
    else notes.push(info.profileName + " doesn't list a price for this model. Copy it from the provider's pricing page.");
    if (info.reportsCost) notes.push('This server also reports the cost of each reply, and that amount is used where it is available.');
    ui.prSource.textContent = notes.join(' ');
  }

  /** A typed price converted to a price per million tokens; undefined when empty, NaN when invalid. @param {HTMLInputElement} el */
  function readPrice(el) {
    const raw = el.value.trim();
    if (!raw) return undefined;
    const n = Number(raw.replace(/^[^\d.,-]+/, '').replace(',', '.'));
    if (!Number.isFinite(n) || n < 0) return NaN;
    return (n * 1_000_000) / priceUnit();
  }

  function savePrices() {
    if (!priceTarget) return;
    const input = readPrice(ui.prIn);
    const output = readPrice(ui.prOut);
    const cached = readPrice(ui.prCached);
    if (input === undefined || output === undefined) {
      ui.prStatus.textContent = 'Enter both the input and the output price.';
      return;
    }
    if ([input, output, cached].some((v) => v !== undefined && Number.isNaN(v))) {
      ui.prStatus.textContent = 'Prices must be numbers of 0 or more.';
      return;
    }
    /** @type {any} */
    const price = { input, output, currency: ui.prCurrency.value || 'USD' };
    if (cached !== undefined) price.cachedInput = cached;
    post({ type: 'setPrice', profileId: priceTarget.profileId, model: priceTarget.model, price });
    ui.prStatus.textContent = 'Saved.';
  }

  // ---------- mode picker ----------

  const MODE_LABELS = /** @type {Record<string, string>} */ ({ plan: 'Plan', act: 'Act', chat: 'Chat' });
  let currentMode = 'act';

  /** @param {string} mode */
  function setModeLabel(mode) {
    currentMode = MODE_LABELS[mode] ? mode : 'act';
    ui.modeLabel.textContent = MODE_LABELS[currentMode];
    for (const opt of /** @type {HTMLElement[]} */ (Array.from(ui.modeMenu.querySelectorAll('.mode-opt')))) {
      opt.setAttribute('aria-selected', String(opt.dataset.mode === currentMode));
    }
  }

  function openModeMenu() {
    ui.modeMenu.hidden = false;
    ui.modeBtn.setAttribute('aria-expanded', 'true');
    const selected = ui.modeMenu.querySelector('.mode-opt[data-mode="' + currentMode + '"]') || ui.modeMenu.querySelector('.mode-opt');
    if (selected) selected.focus();
  }

  /** @param {boolean} focusButton */
  function closeModeMenu(focusButton) {
    if (ui.modeMenu.hidden) return;
    ui.modeMenu.hidden = true;
    ui.modeBtn.setAttribute('aria-expanded', 'false');
    if (focusButton) ui.modeBtn.focus();
  }

  /** @param {string} mode */
  function chooseMode(mode) {
    closeModeMenu(true);
    if (mode === currentMode) return;
    setModeLabel(mode);
    post({ type: 'switchMode', mode });
  }

  /** @param {HTMLElement} el @param {boolean} ok @param {string} text @param {string} [cls] */
  function showStatus(el, ok, text, cls) {
    el.hidden = false;
    el.textContent = text;
    el.className = 'status-line ' + (cls || (ok ? 'ok' : 'err'));
  }

  // ---------- Save chat panel ----------

  /** @param {string} format */
  function extFor(format) {
    return format === 'json' ? '.json' : '.md';
  }

  function updateNamePlaceholder() {
    ui.svName.placeholder = saveSuggestedBase ? saveSuggestedBase + extFor(ui.svFormat.value) : '';
  }

  // ---------- Chat history encryption ----------

  /** @param {{enabled: boolean, locked: boolean, remembered: boolean}} enc */
  function renderEncryption(enc) {
    ui.encStatus.textContent = !enc.enabled
      ? 'Off: the chat history is stored as plain text on this computer.'
      : enc.locked
        ? 'On, locked: enter the passphrase to open the chats in this window.'
        : enc.remembered
          ? 'On, unlocked. The passphrase is remembered on this computer.'
          : 'On, unlocked. The passphrase is asked for each time VSCodium starts.';
    ui.encSetup.hidden = enc.enabled;
    ui.encUnlock.hidden = !enc.enabled || !enc.locked;
    ui.encLock.hidden = !enc.enabled || enc.locked;
    ui.encChange.hidden = !enc.enabled;
    ui.encOff.hidden = !enc.enabled;
    ui.encRememberRow.hidden = !enc.enabled || enc.locked;
    ui.encRemember.checked = enc.remembered;
    // The wizard only offers to turn it on.
    ui.obEncryptRow.hidden = enc.enabled;
  }

  /** @param {string} action */
  const encryption = (action) => post({ type: 'historyEncryption', action });
  ui.encSetup.addEventListener('click', () => encryption('setup'));
  ui.encUnlock.addEventListener('click', () => encryption('unlock'));
  ui.encLock.addEventListener('click', () => encryption('lock'));
  ui.encChange.addEventListener('click', () => encryption('change'));
  ui.encOff.addEventListener('click', () => encryption('disable'));
  ui.encRemember.addEventListener('change', () => encryption(ui.encRemember.checked ? 'remember' : 'forget'));
  ui.lockUnlock.addEventListener('click', () => encryption('unlock'));
  ui.lockForgot.addEventListener('click', () => encryption('reset'));

  // ---------- Auto-approve ----------

  function renderAutoApproveSummary() {
    const on = [];
    if (ui.aaRead.checked) on.push('Read');
    if (ui.aaWrite.checked) on.push('Edit');
    if (ui.aaCmd.checked) on.push('Commands');
    if (ui.aaWeb.checked) on.push('Web');
    const push = ui.aaPush.value;
    if (push === 'auto') on.push('Git push');
    let text = on.length ? on.join(', ') : 'None';
    if (push === 'block') text += ' · push blocked';
    if (ui.aaNoLimit.checked) text += ' · never pauses';
    ui.aaSummary.textContent = text;
    ui.aaToggle.title = 'Auto-approve: ' + text + (push === 'ask' ? ' · git push asks' : '');
  }

  /** @param {boolean} [open] */
  function toggleAutoApprove(open) {
    const show = open === undefined ? ui.aaPanel.hidden : open;
    ui.aaPanel.hidden = !show;
    ui.aaToggle.setAttribute('aria-expanded', String(show));
    ui.aaToggle.classList.toggle('open', show);
  }

  // ---------- Chat history ----------

  /** @param {number} t */
  function shortDate(t) {
    const d = new Date(t);
    const now = new Date();
    const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return time;
    const yesterday = new Date(now.getTime() - 86_400_000);
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday ' + time;
    return d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
  }

  /** @param {any} e @param {boolean} compact */
  function historyRow(e, compact) {
    const row = document.createElement('div');
    row.className = 'history-item' + (e.current ? ' current' : '');
    row.setAttribute('role', 'listitem');
    row.tabIndex = 0;
    row.title = e.title + (e.workspacePath ? '\nWorkspace: ' + e.workspacePath : '') + '\nLast used: ' + new Date(e.updated).toLocaleString();

    const top = document.createElement('div');
    top.className = 'history-top';
    const title = document.createElement('div');
    title.className = 'history-title';
    title.textContent = e.title;
    const date = document.createElement('span');
    date.className = 'history-date';
    date.textContent = shortDate(e.updated);
    top.append(title, date);
    row.append(top);

    const meta = document.createElement('div');
    meta.className = 'history-meta';
    if (e.workspaceName) {
      const ws = document.createElement('span');
      ws.className = 'history-ws' + (e.sameWorkspace ? ' here' : '');
      ws.textContent = (e.sameWorkspace ? '● ' : '') + e.workspaceName;
      meta.append(ws);
    } else {
      const ws = document.createElement('span');
      ws.className = 'history-ws';
      ws.textContent = 'No folder';
      meta.append(ws);
    }
    const bits = [];
    if (e.current) bits.push('open now');
    if (!compact && e.model) bits.push(e.model);
    bits.push(e.messages + (e.messages === 1 ? ' message' : ' messages'));
    if (!compact && e.tokens) bits.push('~' + fmt(e.tokens) + ' tokens');
    if (e.cost) bits.push(e.cost);
    const info = document.createElement('span');
    info.textContent = bits.join(' · ');
    meta.append(info);
    row.append(meta);

    const open = () => {
      post({ type: 'openHistoryTask', id: e.id });
      closeHistory();
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && ev.target === row) open();
    });

    if (!compact) {
      const actions = document.createElement('div');
      actions.className = 'history-actions';
      if (e.workspaceName && !e.sameWorkspace) {
        const ws = document.createElement('button');
        ws.className = 'link-btn';
        ws.textContent = 'Open workspace';
        ws.disabled = !e.canOpenWorkspace;
        ws.title = e.canOpenWorkspace
          ? 'Open ' + (e.workspacePath || e.workspaceName) + ' (in a new window when this one has a folder open) and continue this chat there'
          : 'The folder or workspace file no longer exists: ' + (e.workspacePath || '');
        ws.addEventListener('click', (ev) => {
          ev.stopPropagation();
          post({ type: 'openHistoryWorkspace', id: e.id });
        });
        actions.append(ws);
      }
      const del = document.createElement('button');
      del.className = 'link-btn danger';
      del.textContent = historyConfirmId === e.id ? 'Click again to delete' : 'Delete';
      del.title = 'Delete this chat from the history';
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (historyConfirmId === e.id) {
          historyConfirmId = '';
          post({ type: 'deleteHistory', id: e.id });
          return;
        }
        historyConfirmId = e.id;
        clearTimeout(historyConfirmTimer);
        historyConfirmTimer = setTimeout(() => {
          historyConfirmId = '';
          renderHistory();
        }, 4000);
        renderHistory();
      });
      actions.append(del);
      row.append(actions);
    }
    return row;
  }

  function renderHistory() {
    // Start screen: the latest chats.
    const recent = historyEntries.filter((e) => !e.current).slice(0, 3);
    ui.recentBox.hidden = !historyEnabled || !recent.length;
    ui.recentList.innerHTML = '';
    for (const e of recent) ui.recentList.append(historyRow(e, true));

    if (ui.historyPanel.hidden) return;
    const q = ui.historySearch.value.trim().toLowerCase();
    const here = ui.historyHere.checked;
    const shown = historyEntries.filter(
      (e) =>
        (!here || e.sameWorkspace) &&
        (!q || e.title.toLowerCase().includes(q) || (e.workspaceName || '').toLowerCase().includes(q) || (e.model || '').toLowerCase().includes(q)),
    );
    ui.historyList.innerHTML = '';
    for (const e of shown) ui.historyList.append(historyRow(e, false));
    ui.historyEmpty.hidden = shown.length > 0;
    ui.historyEmpty.textContent = !historyEnabled
      ? 'The chat history is off (setting aiCodeBuddy.chatHistory.maxEntries is 0).'
      : historyLocked
        ? 'The chat history is encrypted and locked. Unlock it with your passphrase (⚙ → Chat history encryption).'
        : historyEntries.length
        ? 'No chats match.'
        : 'No saved chats yet. Chats appear here after the first reply.';
    ui.historyClear.hidden = !historyEntries.some((e) => !e.current);
  }

  function openHistory() {
    closeSettings();
    closeSave();
    ui.historyPanel.hidden = false;
    post({ type: 'listHistory' }); // other windows may have added chats
    renderHistory();
    ui.historySearch.focus();
  }

  function closeHistory() {
    ui.historyPanel.hidden = true;
  }

  // ---------- Icon ----------

  const ICON_HINT = ui.iconHint.textContent;

  /** @param {any} view */
  function renderIcon(view) {
    // Preset SVGs are generated by the extension; a custom image is only ever shown as an <img>.
    ui.welcomeIcon.innerHTML = '';
    if (view.choice === 'custom' && view.customUrl) {
      const img = document.createElement('img');
      img.src = view.customUrl;
      img.alt = '';
      ui.welcomeIcon.append(img);
    } else if (view.startSvg) {
      ui.welcomeIcon.innerHTML = view.startSvg;
    }
    ui.iconGrid.innerHTML = '';
    const options = [...view.presets];
    if (view.customUrl) options.push({ id: 'custom', label: 'Your image', url: view.customUrl });
    for (const p of options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'icon-choice' + (p.id === view.choice ? ' selected' : '');
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(p.id === view.choice));
      b.title = p.label;
      if (p.url) {
        const img = document.createElement('img');
        img.src = p.url;
        img.alt = '';
        b.append(img);
      } else {
        b.innerHTML = p.svg;
      }
      const label = document.createElement('span');
      label.textContent = p.label;
      b.append(label);
      b.addEventListener('click', () => post({ type: 'setIcon', choice: p.id }));
      ui.iconGrid.append(b);
    }
    ui.iconHint.textContent = view.problem
      ? view.problem
      : view.reloadNeeded
        ? 'Reload the window (Developer: Reload Window) to show the new icon in the activity bar.'
        : ICON_HINT;
    ui.iconHint.classList.toggle('warn-text', !!(view.problem || view.reloadNeeded));
  }

  ui.iconCustom.addEventListener('click', () => post({ type: 'pickCustomIcon' }));

  function openSave() {
    closeSettings();
    closeHistory();
    ui.savePanel.hidden = false;
    ui.svStatus.hidden = true;
    saveFolderEdited = false;
    post({ type: 'getSaveDefaults' });
  }

  function closeSave() {
    ui.savePanel.hidden = true;
  }

  /** @param {boolean} ok @param {string} text @param {string} [path] */
  function showSaveStatus(ok, text, path) {
    ui.svStatus.hidden = false;
    ui.svStatus.className = 'status-line ' + (ok ? 'ok' : 'err');
    ui.svStatusText.textContent = text;
    lastSavedPath = path || '';
    ui.svOpen.hidden = !path;
  }

  /** @param {any} msg */
  function applySaveDefaults(msg) {
    if (!saveFolderEdited || !ui.svFolder.value.trim()) ui.svFolder.value = msg.folder;
    saveSuggestedBase = msg.suggestedBase;
    ui.svFormat.value = msg.format;
    updateNamePlaceholder();
    ui.svSave.disabled = !msg.hasItems;
    ui.svAuto.checked = msg.autoSave;
    ui.svAutoInfo.textContent = msg.autoSave
      ? msg.autoSavePath
        ? 'Auto-saving to ' + msg.autoSavePath
        : 'This chat will be saved automatically after the next reply.'
      : 'Each chat session gets its own file in the folder above. New task starts a new file.';
    if (!msg.hasItems && ui.svStatus.hidden) showSaveStatus(false, 'There is nothing to save yet. Send a message first.');
  }

  function saveNow() {
    if (ui.svSave.disabled) return;
    const fileName = ui.svName.value.trim() || ui.svName.placeholder;
    post({ type: 'saveChat', folder: ui.svFolder.value, fileName, format: ui.svFormat.value });
    showSaveStatus(true, 'Saving…');
  }

  function openSettings() {
    closeSave();
    closeHistory();
    ui.settingsPanel.hidden = false;
    fillForm(activeProfile(), true);
    const t = defaultPriceTarget();
    priceFollowsModel = true;
    loadPrice(t ? t.profileId : '', t ? t.model : '');
    ui.pfName.focus();
  }

  function closeSettings() {
    ui.settingsPanel.hidden = true;
    editingNew = false;
    formDirty = false;
    resetPromptFields(); // unsaved prompt edits are dropped, so reopening shows what is really used
  }

  /** @param {string} id */
  function presetById(id) {
    return state && state.presets ? state.presets.find((/** @type {any} */ x) => x.id === id) : undefined;
  }

  /** Which preset a profile corresponds to (stored id, else matched by address). @param {any} p */
  function presetFor(p) {
    if (!p) return 'custom';
    if (p.preset && presetById(p.preset)) return p.preset;
    const match = state && state.presets ? state.presets.find((/** @type {any} */ x) => x.baseUrl && x.baseUrl === p.baseUrl) : undefined;
    return match ? match.id : p.kind === 'lmstudio' ? 'lmstudio' : 'custom';
  }

  function renderPresetOptions() {
    if (!state || !state.presets || ui.pfPreset.options.length) return;
    for (const x of state.presets) addOption(ui.pfPreset, x.id, x.label);
  }

  /** Fills the form from a preset when the user picks one. */
  function applyPreset() {
    const x = presetById(ui.pfPreset.value);
    if (!x) return;
    const names = (state.presets || []).map((/** @type {any} */ y) => y.label);
    if (!ui.pfName.value.trim() || names.includes(ui.pfName.value) || ui.pfName.value === 'OpenAI-compatible server') ui.pfName.value = x.label;
    ui.pfKind.value = x.kind;
    if (x.baseUrl || x.id === 'custom') ui.pfUrl.value = x.baseUrl;
    ui.pfReasoning.checked = !!x.sendReasoning;
    formDirty = true;
    updateFormHints();
  }

  /** @param {any} p @param {boolean} resetStatus */
  function fillForm(p, resetStatus) {
    renderPresetOptions();
    editingNew = !p;
    formProfileId = p ? p.id : null;
    ui.pfPreset.value = presetFor(p);
    ui.pfName.value = p ? p.name : 'OpenAI-compatible server';
    ui.pfKind.value = p ? p.kind : 'openai';
    ui.pfUrl.value = p ? p.baseUrl : '';
    ui.pfCtx.value = p && p.contextWindowOverride ? String(p.contextWindowOverride) : '';
    ui.pfReasoning.checked = !!(p && p.sendReasoning);
    if (resetStatus) {
      ui.pfKey.value = '';
      ui.pfStatus.hidden = true;
    }
    formDirty = false;
    updateFormHints();
  }

  function updateFormHints() {
    const preset = presetById(ui.pfPreset.value);
    ui.pfPresetNote.textContent = preset ? preset.note : '';
    ui.pfKeyLink.hidden = !(preset && preset.keyUrl);
    const kind = ui.pfKind.value;
    ui.pfUrl.placeholder = kind === 'lmstudio' ? 'http://localhost:1234/v1' : 'https://api.openai.com/v1';
    ui.pfUrlHint.textContent =
      kind === 'lmstudio'
        ? 'LM Studio server address (Developer tab → Start Server). Default: http://localhost:1234/v1'
        : 'Base URL including /v1, e.g. https://api.openai.com/v1, http://localhost:8000/v1 (vLLM), http://localhost:11434/v1 (Ollama), https://openrouter.ai/api/v1';
    if (!editingNew) copyKeyFrom = '';
    const hasKey = !!(formProfileId && state && state.keyStatus[formProfileId]);
    const copied = editingNew && copyKeyFrom && state ? state.profiles.find((/** @type {any} */ p) => p.id === copyKeyFrom) : undefined;
    ui.pfKey.placeholder = hasKey || copied ? '•••••••• (saved)' : 'Paste the API key';
    ui.pfKeyStatus.textContent = copied
      ? 'The API key saved for "' + copied.name + '" is copied to the new profile. Type a key to use a different one.'
      : hasKey
        ? 'A key is saved in VS Code secret storage. Type a new key to replace it.'
        : kind === 'lmstudio'
          ? 'Optional: only needed when authentication is enabled in LM Studio.'
          : 'No key saved.';
    ui.pfKeyClear.hidden = !hasKey;
    ui.pfDelete.hidden = editingNew || !state || state.profiles.length <= 1;
    ui.pfDuplicate.hidden = editingNew || !formProfileId;
    ui.pfSave.textContent = editingNew ? 'Create profile' : 'Save';
  }

  function formData() {
    const ctx = Number(ui.pfCtx.value);
    return {
      id: editingNew ? undefined : formProfileId || undefined,
      name: ui.pfName.value,
      kind: ui.pfKind.value,
      baseUrl: ui.pfUrl.value,
      contextWindowOverride: ctx > 0 ? ctx : undefined,
      preset: ui.pfPreset.value,
      sendReasoning: ui.pfReasoning.checked,
    };
  }

  // ------------------------------------------------------------------------------------------
  // Events

  ui.profileSelect.addEventListener('change', () => {
    formProfileId = ui.profileSelect.value;
    editingNew = false;
    formDirty = false;
    post({ type: 'selectProfile', id: ui.profileSelect.value });
  });
  ui.modelSelect.addEventListener('change', () => {
    if (ui.modelSelect.value === '__enter__') post({ type: 'enterModel' });
    else if (ui.modelSelect.value) post({ type: 'selectModel', model: ui.modelSelect.value });
  });
  ui.refreshBtn.addEventListener('click', () => post({ type: 'refreshModels' }));
  ui.settingsBtn.addEventListener('click', () => (ui.settingsPanel.hidden ? openSettings() : closeSettings()));
  ui.closeSettings.addEventListener('click', closeSettings);
  ui.compactBtn.addEventListener('click', () => post({ type: 'compact' }));

  for (const el of [ui.pfName, ui.pfUrl, ui.pfCtx]) el.addEventListener('input', () => (formDirty = true));
  ui.pfReasoning.addEventListener('change', () => (formDirty = true));
  ui.pfPreset.addEventListener('change', applyPreset);
  ui.pfKeyLink.addEventListener('click', () => {
    const x = presetById(ui.pfPreset.value);
    if (x && x.keyUrl) post({ type: 'openLink', url: x.keyUrl });
  });
  ui.pfKind.addEventListener('change', () => {
    formDirty = true;
    if (ui.pfKind.value === 'lmstudio' && !ui.pfUrl.value.trim()) ui.pfUrl.value = 'http://localhost:1234/v1';
    updateFormHints();
  });
  ui.pfSave.addEventListener('click', () => {
    const apiKey = ui.pfKey.value.trim();
    const copy = editingNew && copyKeyFrom ? copyKeyFrom : undefined;
    post({ type: 'saveProfile', profile: formData(), apiKey: apiKey || undefined, copyKeyFrom: copy });
    ui.pfKey.value = '';
    formDirty = false;
    showStatus(ui.pfStatus, true, 'Saving…');
  });
  ui.pfTest.addEventListener('click', () => {
    const copy = editingNew && copyKeyFrom ? copyKeyFrom : undefined;
    post({ type: 'testConnection', profile: formData(), apiKey: ui.pfKey.value.trim() || undefined, copyKeyFrom: copy });
    showStatus(ui.pfStatus, true, 'Testing the connection…');
  });
  ui.pfNew.addEventListener('click', () => {
    copyKeyFrom = '';
    fillForm(null, true);
    ui.pfName.focus();
    ui.pfName.select();
  });
  // A new profile with the same address and API key (the key is copied by the extension, never shown here).
  ui.pfDuplicate.addEventListener('click', () => {
    const source = state && state.profiles.find((/** @type {any} */ p) => p.id === formProfileId);
    if (!source) return;
    fillForm(source, true);
    editingNew = true;
    formProfileId = null;
    copyKeyFrom = state.keyStatus[source.id] ? source.id : '';
    ui.pfName.value = source.name + ' (copy)';
    formDirty = true;
    updateFormHints();
    ui.pfName.focus();
    ui.pfName.select();
  });
  ui.pfDelete.addEventListener('click', () => {
    if (formProfileId) post({ type: 'deleteProfile', id: formProfileId });
  });
  ui.pfKeyClear.addEventListener('click', () => {
    if (!formProfileId) return;
    post({ type: 'saveProfile', profile: formData(), clearKey: true });
    showStatus(ui.pfStatus, true, 'Removing the saved key…');
  });

  ui.stCompact.addEventListener('change', () => post({ type: 'setting', key: 'compactionEnabled', value: ui.stCompact.checked }));
  ui.stThreshold.addEventListener('input', () => (ui.stThresholdVal.textContent = ui.stThreshold.value));
  ui.stThreshold.addEventListener('change', () => post({ type: 'setting', key: 'compactionThreshold', value: Number(ui.stThreshold.value) / 100 }));
  ui.stDefaultCtx.addEventListener('change', () => {
    const v = Number(ui.stDefaultCtx.value);
    if (v >= 1024) post({ type: 'setting', key: 'defaultContextWindow', value: Math.floor(v) });
  });
  ui.stMaxOut.addEventListener('change', () => {
    const v = Number(ui.stMaxOut.value);
    if (v >= 0) post({ type: 'setting', key: 'maxOutputTokens', value: Math.floor(v) });
  });
  ui.stSmall.addEventListener('change', () => {
    post({ type: 'setting', key: 'smallContextMode', value: ui.stSmall.value });
    if (state) {
      state.settings.smallContextMode = ui.stSmall.value;
      renderUsage();
    }
  });
  ui.stTimes.addEventListener('change', () => {
    post({ type: 'setting', key: 'showTimestamps', value: ui.stTimes.checked });
    document.body.classList.toggle('no-times', !ui.stTimes.checked);
  });
  ui.openVsSettings.addEventListener('click', () => post({ type: 'openVsSettings' }));

  // System prompt
  /** @param {string} text @param {string} mode */
  function saveSystemPrompt(text, mode) {
    post({ type: 'setting', key: 'systemPrompt', value: text.trim() });
    post({ type: 'setting', key: 'systemPromptMode', value: mode === 'replace' ? 'replace' : 'add' });
  }
  const markPromptDirty = () => {
    promptDirty = true;
    ui.stPromptStatus.textContent = 'Not saved yet';
  };
  ui.stPrompt.addEventListener('input', markPromptDirty);
  ui.stPromptMode.addEventListener('change', markPromptDirty);
  ui.stPromptSave.addEventListener('click', () => {
    if (ui.stPromptMode.value === 'replace' && !ui.stPrompt.value.trim()) {
      ui.stPromptStatus.textContent = 'Enter a prompt first: an empty prompt cannot replace the built-in one.';
      return;
    }
    saveSystemPrompt(ui.stPrompt.value, ui.stPromptMode.value);
    promptDirty = false;
    const where = state && state.systemPromptSource === 'workspace' ? " in this workspace's settings (.vscode/settings.json)" : '';
    ui.stPromptStatus.textContent = ui.stPrompt.value.trim() ? `Saved${where}. Used from the next request.` : `Saved${where}: no system prompt.`;
  });

  /** Shows the saved system prompt (dropping unsaved edits). */
  function resetPromptFields() {
    promptDirty = false;
    ui.stPromptStatus.textContent = '';
    if (!state) return;
    ui.stPrompt.value = state.settings.systemPrompt || '';
    ui.stPromptMode.value = state.settings.systemPromptMode || 'add';
  }

  ui.costBtn.addEventListener('click', () => {
    const c = state && state.usage && state.usage.cost;
    const t = (c && c.target) || defaultPriceTarget();
    if (t) openPrices(t.profileId, t.model);
    else openSettings();
  });
  $('backupExport').addEventListener('click', () => post({ type: 'backup', action: 'export' }));
  $('backupImport').addEventListener('click', () => post({ type: 'backup', action: 'import' }));
  ui.prSave.addEventListener('click', savePrices);
  ui.prCurrency.addEventListener('change', () => {
    ui.prStatus.textContent = '';
    renderRates();
  });
  ui.prDisplay.addEventListener('change', () => {
    post({ type: 'setting', key: 'costCurrency', value: ui.prDisplay.value });
    if (state) state.settings.costCurrency = ui.prDisplay.value;
    renderRates();
  });
  for (const el of [ui.prIn, ui.prCached, ui.prOut]) {
    el.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        savePrices();
      }
    });
    el.addEventListener('input', () => (ui.prStatus.textContent = ''));
  }
  ui.prFree.addEventListener('click', () => {
    if (!priceTarget) return;
    post({ type: 'setPrice', profileId: priceTarget.profileId, model: priceTarget.model, price: { input: 0, output: 0 } });
    ui.prStatus.textContent = 'Saved as free.';
  });
  ui.prClear.addEventListener('click', () => {
    if (!priceTarget) return;
    post({ type: 'setPrice', profileId: priceTarget.profileId, model: priceTarget.model });
    ui.prStatus.textContent = 'Removed.';
  });
  ui.prUnit.addEventListener('change', () => {
    // The typed numbers change unit with the selection, so the same price is still shown.
    const old = ui.prUnit.dataset.unit ? Number(ui.prUnit.dataset.unit) : 1_000_000;
    for (const el of [ui.prIn, ui.prCached, ui.prOut]) {
      const n = Number(el.value);
      if (el.value.trim() && Number.isFinite(n)) el.value = String(Number(((n * priceUnit()) / old).toPrecision(6)));
    }
    ui.prUnit.dataset.unit = ui.prUnit.value;
    saveViewState({ priceUnit: ui.prUnit.value });
    renderPriceNotes();
  });

  // Mode picker: a menu that opens upward inside the view. (A native drop-down is drawn by the system
  // and can hang below the window, because the picker sits at the bottom of the view.)
  ui.modeBtn.addEventListener('click', () => (ui.modeMenu.hidden ? openModeMenu() : closeModeMenu(false)));
  ui.modeBtn.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      openModeMenu();
    }
  });
  ui.modeMenu.addEventListener('click', (/** @type {MouseEvent} */ e) => {
    const opt = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('.mode-opt'));
    if (opt) chooseMode(opt.dataset.mode || 'act');
  });
  ui.modeMenu.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    const opts = /** @type {HTMLElement[]} */ (Array.from(ui.modeMenu.querySelectorAll('.mode-opt')));
    const i = opts.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = i < 0 ? 0 : (i + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length;
      opts[next].focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (i >= 0) chooseMode(opts[i].dataset.mode || 'act');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeModeMenu(true);
    } else if (e.key === 'Tab') {
      closeModeMenu(false);
    }
  });
  document.addEventListener('mousedown', (e) => {
    const t = /** @type {HTMLElement | null} */ (e.target instanceof Element ? e.target : null);
    if (!ui.modeMenu.hidden && !(t && t.closest('.mode-picker'))) closeModeMenu(false);
  });
  window.addEventListener('blur', () => closeModeMenu(false));
  ui.aaRead.addEventListener('change', () => post({ type: 'setting', key: 'autoApproveReads', value: ui.aaRead.checked }));
  ui.aaWrite.addEventListener('change', () => post({ type: 'setting', key: 'autoApproveWrites', value: ui.aaWrite.checked }));
  ui.aaCmd.addEventListener('change', () => post({ type: 'setting', key: 'autoApproveCommands', value: ui.aaCmd.checked }));
  ui.aaWeb.addEventListener('change', () => post({ type: 'setting', key: 'autoApproveWeb', value: ui.aaWeb.checked }));
  ui.aaPush.addEventListener('change', () => post({ type: 'setting', key: 'autoApproveGitPush', value: ui.aaPush.value }));
  for (const el of [ui.aaRead, ui.aaWrite, ui.aaCmd, ui.aaWeb, ui.aaPush, ui.aaNoLimit]) el.addEventListener('change', renderAutoApproveSummary);
  // Tool steps before pausing; 0 = never pause.
  ui.aaSteps.addEventListener('change', () => {
    const v = Math.floor(Number(ui.aaSteps.value));
    if (v >= 1) post({ type: 'setting', key: 'maxToolSteps', value: Math.min(v, 100000) });
  });
  ui.aaNoLimit.addEventListener('change', () => {
    ui.aaSteps.disabled = ui.aaNoLimit.checked;
    const v = Math.floor(Number(ui.aaSteps.value));
    post({ type: 'setting', key: 'maxToolSteps', value: ui.aaNoLimit.checked ? 0 : v >= 1 ? v : 25 });
  });
  ui.aaToggle.addEventListener('click', () => toggleAutoApprove());

  // History
  ui.viewAllHistory.addEventListener('click', openHistory);
  ui.closeHistory.addEventListener('click', closeHistory);
  ui.historySearch.addEventListener('input', renderHistory);
  ui.historyHere.addEventListener('change', renderHistory);
  ui.historyClear.addEventListener('click', () => post({ type: 'clearHistory' }));

  // ---------- Setup wizard ----------

  /** @param {string} [step] */
  function showOnboarding(step) {
    closeSettings();
    closeSave();
    ui.app.classList.add('onboarding-mode');
    ui.onboarding.hidden = false;
    goStep(step || 'welcome');
  }

  function hideOnboarding() {
    ui.onboarding.hidden = true;
    ui.app.classList.remove('onboarding-mode');
    obDraft = null;
  }

  /** @param {string} step */
  function goStep(step) {
    obStep = step;
    for (const el of ui.onboarding.querySelectorAll('.ob-step')) /** @type {HTMLElement} */ (el).hidden = /** @type {HTMLElement} */ (el).dataset.step !== step;
    if (step === 'provider') prepareProviderStep();
    if (step === 'models') prepareModelsStep();
    if (step === 'chats') prepareChatsStep();
  }

  function prepareProviderStep() {
    if (!ui.obPreset.options.length && state) for (const x of state.presets) addOption(ui.obPreset, x.id, x.label);
    if (!ui.obPreset.value) ui.obPreset.value = 'lmstudio';
    fillSavedConnections();
    applyObPreset(!ui.obUrl.value);
    ui.obKey.value = '';
    ui.obStatus.hidden = true;
    updateObKeyHint();
  }

  /** "Start from": a new connection, or one saved earlier (its address and API key are reused). */
  function fillSavedConnections() {
    ui.obSaved.innerHTML = '';
    addOption(ui.obSaved, '', 'New connection');
    for (const p of state ? state.profiles : []) {
      const key = state.keyStatus[p.id] ? ' · key saved' : '';
      addOption(ui.obSaved, p.id, p.name + ' (' + p.baseUrl + ')' + key);
    }
    ui.obSaved.value = obProfileId && state.profiles.some((/** @type {any} */ p) => p.id === obProfileId) ? obProfileId : '';
  }

  function updateObKeyHint() {
    const saved = obProfileId && state ? state.profiles.find((/** @type {any} */ p) => p.id === obProfileId) : undefined;
    const hasKey = !!(saved && state.keyStatus[saved.id]);
    ui.obKeyHint.hidden = !saved;
    ui.obKeyHint.textContent = hasKey
      ? 'The API key saved for "' + saved.name + '" is used. Type a key only to replace it.'
      : 'No API key is saved for "' + (saved ? saved.name : '') + '".';
    if (hasKey) ui.obKey.placeholder = '•••••••• (saved)';
  }

  ui.obSaved.addEventListener('change', () => {
    const p = state && state.profiles.find((/** @type {any} */ x) => x.id === ui.obSaved.value);
    obProfileId = p ? p.id : '';
    if (p) {
      ui.obPreset.value = presetFor(p);
      applyObPreset(false);
      ui.obUrl.value = p.baseUrl;
    } else {
      applyObPreset(true);
    }
    ui.obKey.value = '';
    ui.obStatus.hidden = true;
    updateObKeyHint();
  });

  /** @param {boolean} resetUrl */
  function applyObPreset(resetUrl) {
    const x = presetById(ui.obPreset.value);
    if (!x) return;
    if (resetUrl) ui.obUrl.value = x.baseUrl;
    ui.obPresetNote.textContent = x.note;
    ui.obKeyLink.hidden = !x.keyUrl;
    ui.obKey.placeholder = x.kind === 'lmstudio' ? 'Not needed unless authentication is enabled in LM Studio' : 'Paste the API key';
  }

  /** @param {string} url */
  function normUrl(url) {
    return String(url || '').trim().replace(/\/+$/, '').toLowerCase();
  }

  /** @param {string} url */
  function hostLabel(url) {
    try {
      const h = new URL(url.trim()).hostname;
      return h === 'localhost' || /^127\./.test(h) ? 'local' : h;
    } catch {
      return '';
    }
  }

  function obProfileForm() {
    const x = presetById(ui.obPreset.value);
    const kind = x ? x.kind : 'openai';
    // Saving the same server again updates its profile instead of adding a copy.
    const same = state
      ? obProfileId
        ? state.profiles.find((/** @type {any} */ p) => p.id === obProfileId)
        : state.profiles.find((/** @type {any} */ p) => p.kind === kind && normUrl(p.baseUrl) === normUrl(ui.obUrl.value))
      : undefined;
    const host = kind === 'lmstudio' ? hostLabel(ui.obUrl.value) : '';
    // A saved connection keeps its name unless its address was changed here.
    const keepName = same && normUrl(same.baseUrl) === normUrl(ui.obUrl.value) && same.id !== 'lmstudio-local';
    return {
      id: obProfileId || (same ? same.id : undefined),
      name: keepName ? same.name : x ? (host ? `${x.label} (${host})` : x.label) : 'Provider',
      kind,
      baseUrl: ui.obUrl.value,
      preset: x ? x.id : 'custom',
      sendReasoning: !!(x && x.sendReasoning),
    };
  }

  /** @param {string} name */
  function slotEl(name) {
    return /** @type {HTMLElement} */ (ui.onboarding.querySelector('.ob-slot[data-slot="' + name + '"]'));
  }

  /** Adds provider/model pickers to a slot box (once). @param {HTMLElement} el */
  function ensureSlotControls(el) {
    if (el.querySelector('.ob-profile')) return;
    const title = /** @type {HTMLElement} */ (el.querySelector('.ob-slot-title'));
    const pSel = document.createElement('select');
    pSel.className = 'ob-profile';
    pSel.setAttribute('aria-label', 'Provider');
    const mSel = document.createElement('select');
    mSel.className = 'ob-model';
    mSel.setAttribute('aria-label', 'Model');
    const custom = document.createElement('input');
    custom.className = 'ob-model-name';
    custom.type = 'text';
    custom.placeholder = 'Model ID, e.g. deepseek-flash';
    custom.hidden = true;
    const status = document.createElement('div');
    status.className = 'hint ob-slot-status';
    title.after(pSel, mSel, custom, status);
    pSel.addEventListener('change', () => loadSlotModels(el, ''));
    // The choice is what the list shows again when it is redrawn (a model list arriving, "Try again"):
    // without this, a redraw put back the model the setup was opened with.
    mSel.addEventListener('change', () => {
      custom.hidden = mSel.value !== '__custom__';
      el.dataset.want = mSel.value === '__custom__' ? custom.value.trim() : mSel.value;
      if (!custom.hidden) custom.focus();
    });
    custom.addEventListener('input', () => (el.dataset.want = custom.value.trim()));
  }

  /**
   * Fills a provider picker. A profile the view does not know yet (just saved) is remembered and selected
   * when a later state includes it. Returns true when the selection changed.
   * @param {HTMLSelectElement} pSel @param {string} selectedId
   */
  function fillProfileOptions(pSel, selectedId) {
    const before = pSel.value;
    pSel.innerHTML = '';
    for (const p of state.profiles) addOption(pSel, p.id, profileLabel(p));
    const known = state.profiles.some((/** @type {any} */ p) => p.id === selectedId);
    if (known || !selectedId) delete pSel.dataset.pending;
    else pSel.dataset.pending = selectedId;
    pSel.value = known ? selectedId : state.activeProfileId;
    return pSel.value !== before;
  }

  /** @param {HTMLElement} el @param {string} wantModel */
  function loadSlotModels(el, wantModel) {
    const pid = /** @type {HTMLSelectElement} */ (el.querySelector('.ob-profile')).value;
    el.dataset.want = wantModel;
    const entry = obModels.get(pid);
    // Ask again after a failed or empty answer: the server may have come up since.
    if (pid && (!entry || (!entry.loading && (entry.error || !entry.models.length)))) {
      obModels.set(pid, { models: entry ? entry.models : [], loading: true });
      post({ type: 'listModels', profileId: pid });
    }
    renderSlotModels(el);
  }

  /** @param {HTMLElement} el */
  function renderSlotModels(el) {
    const pid = /** @type {HTMLSelectElement} */ (el.querySelector('.ob-profile')).value;
    const mSel = /** @type {HTMLSelectElement} */ (el.querySelector('.ob-model'));
    const custom = /** @type {HTMLInputElement} */ (el.querySelector('.ob-model-name'));
    const status = /** @type {HTMLElement} */ (el.querySelector('.ob-slot-status'));
    const entry = obModels.get(pid) || { models: [], loading: true };
    const want = el.dataset.want || (mSel.value !== '__custom__' ? mSel.value : '');
    mSel.innerHTML = '';
    if (entry.loading) addOption(mSel, '', 'Loading models…');
    else if (!entry.models.length) addOption(mSel, '', 'No models found');
    for (const m of entry.models) addOption(mSel, m.id, modelLabel(m));
    addOption(mSel, '__custom__', 'Enter a model name…');
    if (want && entry.models.some((/** @type {any} */ m) => m.id === want)) mSel.value = want;
    else if (want && !entry.loading) {
      mSel.value = '__custom__';
      custom.value = want;
    } else if (!want && entry.models.length) {
      mSel.value = (entry.models.find((/** @type {any} */ m) => m.loaded) || entry.models[0]).id;
    }
    custom.hidden = mSel.value !== '__custom__';
    status.textContent = entry.error || '';
    status.classList.toggle('warn-text', !!entry.error);
    if (entry.error) {
      const retry = document.createElement('button');
      retry.className = 'link-btn';
      retry.type = 'button';
      retry.textContent = 'Try again';
      retry.addEventListener('click', () => {
        obModels.delete(pid);
        loadSlotModels(el, el.dataset.want || '');
        // Other slots showing this provider wait for the same answer.
        for (const name of ['act', 'plan', 'fallback']) {
          const other = slotEl(name);
          const ps = /** @type {HTMLSelectElement | null} */ (other.querySelector('.ob-profile'));
          if (other !== el && ps && ps.value === pid) renderSlotModels(other);
        }
      });
      status.append(' ', retry);
    }
  }

  /** @param {HTMLElement} el */
  function slotValue(el) {
    const pid = /** @type {HTMLSelectElement} */ (el.querySelector('.ob-profile')).value;
    const mSel = /** @type {HTMLSelectElement} */ (el.querySelector('.ob-model'));
    const model = mSel.value === '__custom__' ? /** @type {HTMLInputElement} */ (el.querySelector('.ob-model-name')).value.trim() : mSel.value;
    return pid && model ? { profileId: pid, model } : undefined;
  }

  function captureDraft() {
    return {
      act: slotValue(slotEl('act')),
      plan: slotValue(slotEl('plan')),
      fallback: slotValue(slotEl('fallback')),
      separatePlan: ui.obSeparatePlan.checked,
      fallbackEnabled: ui.obFallback.checked,
      fallbackAfter: Number(ui.obFallbackAfter.value) || 3,
    };
  }

  function prepareModelsStep() {
    const setup = obDraft || state.modelSetup || {};
    for (const name of ['act', 'plan', 'fallback']) {
      const el = slotEl(name);
      ensureSlotControls(el);
      const slot = /** @type {any} */ (setup)[name] || (name !== 'act' ? setup.act : undefined);
      fillProfileOptions(/** @type {HTMLSelectElement} */ (el.querySelector('.ob-profile')), slot ? slot.profileId : state.activeProfileId);
      loadSlotModels(el, slot ? slot.model : '');
    }
    ui.obSeparatePlan.checked = !!setup.separatePlan;
    ui.obFallback.checked = !!setup.fallbackEnabled;
    ui.obFallbackAfter.value = String(setup.fallbackAfter || 3);
    slotEl('plan').hidden = !ui.obSeparatePlan.checked;
    slotEl('fallback').hidden = !ui.obFallback.checked;
    ui.obModelsStatus.hidden = true;
  }

  ui.obStart.addEventListener('click', () => goStep('provider'));
  ui.obSkip.addEventListener('click', () => {
    post({ type: 'onboardingDone' });
    hideOnboarding();
  });
  // A restored backup brings the connections and models with it, so the wizard closes once it is imported.
  $('obRestore').addEventListener('click', () => post({ type: 'backup', action: 'import' }));
  ui.obPreset.addEventListener('change', () => {
    // Another provider type means a new connection, not a change to the saved one.
    obProfileId = '';
    ui.obSaved.value = '';
    applyObPreset(true);
    updateObKeyHint();
  });
  ui.obKeyLink.addEventListener('click', () => {
    const x = presetById(ui.obPreset.value);
    if (x && x.keyUrl) post({ type: 'openLink', url: x.keyUrl });
  });
  ui.obTest.addEventListener('click', () => {
    post({ type: 'testConnection', profile: obProfileForm(), apiKey: ui.obKey.value.trim() || undefined });
    showStatus(ui.obStatus, true, 'Testing the connection…');
  });
  ui.obSaveProvider.addEventListener('click', () => {
    obWaitingForSave = true;
    post({ type: 'saveProfile', profile: obProfileForm(), apiKey: ui.obKey.value.trim() || undefined });
    showStatus(ui.obStatus, true, 'Saving…');
  });
  ui.obUseExisting.addEventListener('click', () => goStep('models'));
  ui.obBack1.addEventListener('click', () => goStep(obDraft ? 'models' : 'welcome'));
  ui.obBack2.addEventListener('click', () => goStep('provider'));
  ui.obSeparatePlan.addEventListener('change', () => (slotEl('plan').hidden = !ui.obSeparatePlan.checked));
  ui.obFallback.addEventListener('change', () => (slotEl('fallback').hidden = !ui.obFallback.checked));
  ui.obAddProvider.addEventListener('click', () => {
    obDraft = captureDraft();
    obProfileId = '';
    ui.obUrl.value = '';
    ui.obPreset.value = 'openai';
    goStep('provider');
  });
  ui.obFinish.addEventListener('click', () => {
    const draft = captureDraft();
    const error = !draft.act
      ? 'Choose a provider and a model for Act mode.'
      : draft.separatePlan && !draft.plan
        ? 'Choose a model for Plan mode, or untick "Use a different model for Plan mode".'
        : draft.fallbackEnabled && !draft.fallback
          ? 'Choose a fallback model, or untick the fallback option.'
          : '';
    if (error) return showStatus(ui.obModelsStatus, false, error);
    post({
      type: 'saveModelSetup',
      setup: {
        ...draft,
        plan: draft.separatePlan ? draft.plan : undefined,
        fallback: draft.fallbackEnabled ? draft.fallback : undefined,
      },
    });
    showStatus(ui.obModelsStatus, true, 'Saving…');
  });
  ui.obClose.addEventListener('click', hideOnboarding);

  // Step 3: saving chats
  function prepareChatsStep() {
    ui.obChatStatus.hidden = true;
    post({ type: 'getSaveDefaults' });
  }

  /** @param {any} msg */
  function fillChatsStep(msg) {
    ui.obChatFolder.value = msg.folder;
    ui.obChatName.value = msg.fileNameTemplate;
    ui.obChatFormat.value = msg.format;
    ui.obChatAuto.checked = msg.autoSave;
    chatWorkspaceName = msg.workspaceName || '';
    updateChatPreview();
    if (state) {
      ui.obPrompt.value = state.settings.systemPrompt || '';
      ui.obPromptMode.value = state.settings.systemPromptMode || 'add';
    }
  }

  /** Mirrors suggestFileBase in chatExport.ts for the example under the pattern. */
  function updateChatPreview() {
    const d = new Date();
    const p2 = (/** @type {number} */ n) => String(n).padStart(2, '0');
    const slug = (/** @type {string} */ s, /** @type {number} */ words) =>
      s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').split('-').filter(Boolean).slice(0, words).join('-');
    /** @type {Record<string, string>} */
    const values = {
      date: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`,
      time: `${p2(d.getHours())}${p2(d.getMinutes())}`,
      title: 'fix-the-login-bug',
      workspace: slug(chatWorkspaceName || 'my-project', 4),
    };
    const name =
      (ui.obChatName.value.trim() || 'chat-{date}-{time}-{title}')
        .replace(/\{(date|time|title|workspace)\}/gi, (/** @type {string} */ _m, /** @type {string} */ k) => values[k.toLowerCase()])
        .replace(/[<>:"/\\|?*]/g, '-')
        .replace(/([-_ .])[-_ .]+/g, '$1')
        .replace(/^[-_ .]+|[-_ .]+$/g, '') || 'chat';
    ui.obChatPreview.textContent = name + (ui.obChatFormat.value === 'json' ? '.json' : '.md');
  }

  ui.obChatName.addEventListener('input', updateChatPreview);
  ui.obChatFormat.addEventListener('change', updateChatPreview);
  ui.obChatBrowse.addEventListener('click', () => post({ type: 'pickSaveFolder', current: ui.obChatFolder.value }));
  ui.obBack3.addEventListener('click', () => goStep('models'));
  ui.obChatSkip.addEventListener('click', () => goStep('done'));
  ui.obChatSave.addEventListener('click', () => {
    if (ui.obPromptMode.value === 'replace' && !ui.obPrompt.value.trim()) {
      showStatus(ui.obChatStatus, false, 'Enter a system prompt, or choose "Add to the agent\'s built-in instructions".');
      return;
    }
    saveSystemPrompt(ui.obPrompt.value, ui.obPromptMode.value);
    // VS Code's own password boxes ask for the passphrase (it never passes through this view).
    if (ui.obEncrypt.checked && !(state && state.historyLock && state.historyLock.enabled)) encryption('setup');
    post({
      type: 'saveChatSetup',
      folder: ui.obChatFolder.value,
      fileNameTemplate: ui.obChatName.value,
      format: ui.obChatFormat.value,
      autoSave: ui.obChatAuto.checked,
    });
    showStatus(ui.obChatStatus, true, 'Saving…');
  });
  ui.openModels.addEventListener('click', () => showOnboarding('models'));
  ui.trustBtn.addEventListener('click', () => post({ type: 'trustFolder' }));
  ui.bannerTrust.addEventListener('click', () => post({ type: 'trustFolder' }));
  ui.restrictedBtn.addEventListener('click', () => post({ type: 'continueRestricted' }));
  ui.showRules.addEventListener('click', () => {
    closeSettings();
    post({ type: 'send', text: '/rules' });
  });
  ui.openWizard.addEventListener('click', () => showOnboarding('welcome'));

  // ---------- Image attachments ----------

  /** @param {string} src @returns {Promise<HTMLImageElement>} */
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not read the image.'));
      img.src = src;
    });
  }

  /** @param {HTMLImageElement} img @param {number} maxSide @param {string} type @param {number} [quality] */
  function scaleImage(img, maxSide, type, quality) {
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    if (type === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL(type, quality);
  }

  /** Downscales large images (vision models resize anyway) and makes a thumbnail. @param {string} name @param {string} dataUrl */
  async function addImage(name, dataUrl) {
    if (attachments.length >= MAX_IMAGES) {
      showAttachWarning('You can attach up to ' + MAX_IMAGES + ' images per message.');
      return;
    }
    try {
      const img = await loadImage(dataUrl);
      const tooBig = Math.max(img.naturalWidth, img.naturalHeight) > MAX_IMAGE_SIDE;
      const keepOriginal = !tooBig && /^data:image\/(png|jpeg);/.test(dataUrl) && dataUrl.length < 4_000_000;
      const isJpeg = /^data:image\/jpeg;/.test(dataUrl);
      const full = keepOriginal ? dataUrl : scaleImage(img, MAX_IMAGE_SIDE, isJpeg ? 'image/jpeg' : 'image/png', 0.9);
      const thumb = scaleImage(img, 160, 'image/jpeg', 0.75);
      attachments.push({ name: name || 'image.png', dataUrl: full, thumb });
      renderAttachments();
    } catch (e) {
      showAttachWarning((name || 'Image') + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** @param {File} file */
  function addImageFile(file) {
    if (!/^image\//.test(file.type)) return;
    const reader = new FileReader();
    reader.onload = () => void addImage(file.name || 'pasted-image.png', String(reader.result));
    reader.readAsDataURL(file);
  }

  /** @param {string} text */
  function showAttachWarning(text) {
    ui.attachWarn.textContent = text;
    ui.attachWarn.hidden = false;
  }

  function renderAttachments() {
    ui.attachments.innerHTML = '';
    attachments.forEach((a, i) => {
      const wrap = document.createElement('div');
      wrap.className = 'thumb';
      const img = document.createElement('img');
      img.src = a.thumb;
      img.alt = a.name;
      img.title = a.name;
      const remove = document.createElement('button');
      remove.className = 'thumb-remove';
      remove.title = 'Remove';
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        attachments.splice(i, 1);
        renderAttachments();
      });
      wrap.append(img, remove);
      ui.attachments.appendChild(wrap);
    });
    ui.attachments.hidden = attachments.length === 0;
    updateVisionWarning();
  }

  function updateVisionWarning() {
    const profile = activeProfile();
    const model = state && profile && state.models.find((/** @type {any} */ m) => m.id === profile.model);
    if (attachments.length && model && model.vision === false) {
      showAttachWarning('LM Studio reports that the selected model does not support images. Load a vision model to use them.');
    } else {
      ui.attachWarn.hidden = true;
    }
  }

  // ---------- Quoted message ----------
  // A quoted message (whole, or a selected part of it) rides along with the next message: the extension puts
  // it in front of the question for the model, and the sent bubble shows it above the question.

  /** Why the quote is still in the box (after a slash command, which does not use it). */
  let quoteNote = '';

  /** Shows the chip above the input box when something is quoted, and keeps it across reloads. */
  function renderQuoteChip() {
    ui.quoteBox.innerHTML = '';
    saveViewState({ quote: quote || undefined });
    if (!quote) {
      quoteNote = '';
      ui.quoteBox.hidden = true;
      return;
    }
    const label = document.createElement('span');
    label.className = 'quote-label';
    label.textContent = quote.from === 'user' ? 'Quoted from your message' : 'Quoted from the reply';
    const text = document.createElement('span');
    text.className = 'quote-text';
    const flat = quote.text.replace(/\s+/g, ' ').trim();
    text.textContent = flat.length > 140 ? flat.slice(0, 139) + '…' : flat;
    text.title = quote.text;
    const remove = document.createElement('button');
    remove.className = 'quote-remove';
    remove.title = 'Remove the quote';
    remove.setAttribute('aria-label', 'Remove the quote');
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      quote = null;
      renderQuoteChip();
    });
    ui.quoteBox.append(label, text, remove);
    if (quoteNote) {
      const note = document.createElement('span');
      note.className = 'quote-note';
      note.textContent = quoteNote;
      ui.quoteBox.append(note);
    }
    ui.quoteBox.hidden = false;
  }

  /** @param {{text: string, from: 'user' | 'assistant'} | null} q */
  function setQuote(q) {
    quote = q;
    quoteNote = '';
    renderQuoteChip();
  }

  /** The quote of a sent message, above its question. @param {{text: string, from: string}} q */
  function sentQuote(q) {
    const box = document.createElement('div');
    box.className = 'sent-quote';
    const label = document.createElement('div');
    label.className = 'sent-quote-label';
    label.textContent = q.from === 'user' ? 'Quoted from your message' : 'Quoted from the reply';
    const text = document.createElement('div');
    text.className = 'sent-quote-text';
    text.textContent = q.text;
    box.append(label, text);
    // Long quotes are cut to a few lines; a click opens or closes the rest.
    if (q.text.length > 240 || q.text.split('\n').length > 4) {
      box.classList.add('long');
      box.title = 'Click to show or hide the whole quote';
      box.addEventListener('click', () => {
        // Selecting text inside it should not fold it.
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && box.contains(sel.anchorNode)) return;
        box.classList.toggle('open');
      });
    }
    return box;
  }

  /**
   * The part of the selection inside `el`, as the selection would copy it (line breaks kept). A selection
   * that runs on into other messages is cut at this message's edges.
   * @param {HTMLElement} el
   */
  function selectedTextIn(el) {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return '';
    const range = sel.getRangeAt(0);
    if (!range.intersectsNode(el)) return '';
    const startsIn = el.contains(range.startContainer);
    const endsIn = el.contains(range.endContainer);
    if (startsIn && endsIn) return sel.toString();
    // Selected from before this message to after it: the whole message is meant.
    if (!startsIn && !endsIn) return '';
    const part = range.cloneRange();
    if (!el.contains(part.startContainer)) part.setStart(el, 0);
    if (!el.contains(part.endContainer)) part.setEnd(el, el.childNodes.length);
    // Selection.toString keeps the line breaks between paragraphs (Range.toString does not), so the
    // shortened range is selected: that also shows what was quoted.
    sel.removeAllRanges();
    sel.addRange(part);
    return sel.toString();
  }

  /** Quotes a message (or the selected part of it) into the input box. @param {any} item */
  function quoteItem(item) {
    const entry = [...items.values()].find((e) => e.item === item);
    if (!entry) return;
    let from = item.type === 'user' ? 'user' : 'assistant';
    // A selection inside this message quotes just that part; otherwise the whole message is quoted.
    const content = /** @type {HTMLElement | null} */ (entry.node.querySelector(item.type === 'user' ? '.bubble' : '.md'));
    let text = content ? selectedTextIn(content) : '';
    if (!text) {
      text = item.text || '';
      // A message that was only a quote: quoting it quotes that quote again.
      if (!text.trim() && item.quote && item.quote.text) {
        text = item.quote.text;
        from = item.quote.from;
      }
    }
    text = text.trim();
    if (!text) return;
    setQuote({ text, from: from === 'user' ? 'user' : 'assistant' });
    ui.input.focus();
  }

  /** The Quote button under a message. @param {any} item */
  function quoteButton(item) {
    const btn = document.createElement('button');
    btn.className = 'quote-btn';
    btn.title = 'Quote this message (or the selected part of it) to ask about it';
    btn.textContent = 'Quote';
    // Pressing the button must not clear the text selected in the message.
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => quoteItem(item));
    return btn;
  }

  ui.attachBtn.addEventListener('click', () => post({ type: 'pickImages' }));
  ui.input.addEventListener('paste', (/** @type {ClipboardEvent} */ e) => {
    const files = [...(e.clipboardData ? e.clipboardData.items : [])]
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    files.forEach((f) => addImageFile(/** @type {File} */ (f)));
  });
  ui.composer.addEventListener('dragover', (/** @type {DragEvent} */ e) => {
    if (e.dataTransfer && [...e.dataTransfer.items].some((it) => it.kind === 'file')) {
      e.preventDefault();
      ui.composer.classList.add('dragging');
    }
  });
  ui.composer.addEventListener('dragleave', () => ui.composer.classList.remove('dragging'));
  ui.composer.addEventListener('drop', (/** @type {DragEvent} */ e) => {
    ui.composer.classList.remove('dragging');
    const files = e.dataTransfer ? [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/')) : [];
    if (!files.length) return;
    e.preventDefault();
    files.forEach(addImageFile);
  });

  // ---------- Slash command menu ----------

  function hideSlashMenu() {
    ui.slashMenu.hidden = true;
    slashMatches = [];
  }

  function updateSlashMenu() {
    const m = /^\/([\w-]*)$/.exec(ui.input.value);
    if (!m || !state || !state.commands) return hideSlashMenu();
    const query = m[1].toLowerCase();
    slashMatches = state.commands.filter((/** @type {any} */ c) => c.name.startsWith(query));
    if (!slashMatches.length) return hideSlashMenu();
    slashIndex = Math.min(slashIndex, slashMatches.length - 1);
    ui.slashMenu.innerHTML = '';
    slashMatches.forEach((c, i) => {
      const row = document.createElement('div');
      row.className = 'slash-item' + (i === slashIndex ? ' active' : '');
      row.setAttribute('role', 'option');
      const name = document.createElement('span');
      name.className = 'slash-name';
      name.textContent = '/' + c.name;
      const args = document.createElement('span');
      args.className = 'slash-args';
      args.textContent = c.args ? ' ' + c.args : '';
      const desc = document.createElement('div');
      desc.className = 'slash-desc';
      desc.textContent = c.description;
      row.append(name, args, desc);
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        acceptSlash(i);
      });
      ui.slashMenu.appendChild(row);
    });
    ui.slashMenu.hidden = false;
  }

  /** @param {number} i */
  function acceptSlash(i) {
    const c = slashMatches[i];
    if (!c) return;
    ui.input.value = '/' + c.name + (c.args ? ' ' : '');
    ui.input.focus();
    slashIndex = 0;
    updateSlashMenu();
  }

  /** Handles keys while the menu is open. Returns true if the key was used. @param {KeyboardEvent} e */
  function slashMenuKey(e) {
    if (ui.slashMenu.hidden || !slashMatches.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      slashIndex = (slashIndex + (e.key === 'ArrowDown' ? 1 : -1) + slashMatches.length) % slashMatches.length;
      updateSlashMenu();
      return true;
    }
    if (e.key === 'Escape') {
      hideSlashMenu();
      return true;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
      // Enter on a complete command without arguments sends it.
      const exact = slashMatches[slashIndex] && ui.input.value === '/' + slashMatches[slashIndex].name;
      if (e.key === 'Enter' && exact) {
        hideSlashMenu();
        return false;
      }
      acceptSlash(slashIndex);
      return true;
    }
    return false;
  }

  function autoResize() {
    ui.input.style.height = 'auto';
    ui.input.style.height = Math.min(ui.input.scrollHeight, 240) + 'px';
  }

  function send() {
    const text = ui.input.value.trim();
    // While the agent works the message is queued by the extension and runs afterwards.
    // A quote alone can be sent too: the model explains it.
    if (!text && !attachments.length && !quote) return;
    // Slash commands make their own prompt and do not use the quote: it stays for the next message.
    const command = /^\/[a-z][\w-]*(\s|$)/i.test(text);
    post({ type: 'send', text, images: attachments, quote: (!command && quote) || undefined });
    ui.input.value = '';
    attachments = [];
    renderAttachments();
    if (command && quote) {
      quoteNote = 'Not used by the command. It stays here for your next message.';
      renderQuoteChip();
    } else {
      setQuote(null);
    }
    hideSlashMenu();
    saveViewState({ draft: '' });
    autoResize();
  }

  /** Keeps the view's state across reloads (the draft, the price unit). @param {Record<string, unknown>} patch */
  function saveViewState(patch) {
    vscode.setState({ ...(vscode.getState() || {}), ...patch });
  }

  ui.input.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    if (e.isComposing) return;
    if (slashMenuKey(e)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });
  ui.input.addEventListener('input', () => {
    saveViewState({ draft: ui.input.value });
    autoResize();
    updateSlashMenu();
  });
  ui.input.addEventListener('blur', () => setTimeout(hideSlashMenu, 150));
  ui.saveBtn.addEventListener('click', () => (ui.savePanel.hidden ? openSave() : closeSave()));
  ui.closeSave.addEventListener('click', closeSave);
  ui.svFolder.addEventListener('input', () => (saveFolderEdited = true));
  ui.svBrowse.addEventListener('click', () => post({ type: 'pickSaveFolder', current: ui.svFolder.value }));
  ui.svFormat.addEventListener('change', updateNamePlaceholder);
  ui.svSave.addEventListener('click', saveNow);
  ui.svName.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveNow();
    }
  });
  ui.svAuto.addEventListener('change', () =>
    post({ type: 'setAutoSave', enabled: ui.svAuto.checked, folder: ui.svFolder.value, format: ui.svFormat.value }),
  );
  ui.svOpen.addEventListener('click', () => {
    if (lastSavedPath) post({ type: 'openPath', path: lastSavedPath });
  });
  ui.sendBtn.addEventListener('click', send);
  ui.stopBtn.addEventListener('click', () => post({ type: 'cancel' }));
  ui.newTaskBtn.addEventListener('click', () => post({ type: 'newTask' }));

  // ---------- Copying selected text ----------
  // VS Code catches Ctrl+C in webviews and copies on the view's behalf, which does not reliably copy a
  // selection made in this view. The view copies the selection itself and hands it to the extension,
  // which puts it on the clipboard.

  /**
   * @param {Element | null} el
   * @returns {el is HTMLInputElement | HTMLTextAreaElement}
   */
  function isTextField(el) {
    return !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT');
  }

  /** The text selected inside a text box ('' when none). @param {any} el */
  function fieldSelection(el) {
    if (!isTextField(el) || el.type === 'password') return '';
    const start = el.selectionStart;
    const end = el.selectionEnd;
    return typeof start === 'number' && typeof end === 'number' && end > start ? String(el.value).slice(start, end) : '';
  }

  /**
   * The last text selected on the page (in a reply, a code block…), kept because VS Code moves the focus
   * back to the last focused text box (usually the input box) before it runs Copy from the right-click
   * menu. That replaces the page selection with the empty one in the input box, so nothing would be copied.
   * @type {{ range: Range, text: string } | undefined}
   */
  let pageSelection;

  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount && !isTextField(document.activeElement)) {
      pageSelection = { range: sel.getRangeAt(0).cloneRange(), text: sel.toString() };
    } else if (!isTextField(document.activeElement)) {
      // A click on the page cleared the selection. (Focus moving into a text box keeps it: that is the
      // case above.)
      pageSelection = undefined;
    }
  });
  // Clicking or typing in a text box yourself, or moving to one with Tab, means the page selection is no
  // longer what you'd copy.
  for (const type of ['mousedown', 'input']) {
    document.addEventListener(type, (e) => {
      if (isTextField(/** @type {Element} */ (e.target))) pageSelection = undefined;
    }, true);
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') pageSelection = undefined;
  }, true);

  /** A page selection to copy while a text box has the focus but nothing selected in it. */
  function remembered() {
    return pageSelection && pageSelection.range.startContainer.isConnected && pageSelection.text ? pageSelection : undefined;
  }

  /** Puts the remembered page selection back on screen (VS Code moved the focus away from it). */
  function restorePageSelection() {
    const kept = remembered();
    if (!kept) return;
    setTimeout(() => {
      const el = /** @type {HTMLElement | null} */ (document.activeElement);
      if (isTextField(el) && !fieldSelection(el)) el.blur();
      const sel = window.getSelection();
      if (!sel) return;
      sel.removeAllRanges();
      sel.addRange(kept.range);
    }, 0);
  }

  /** Selected text: in a text box, or anywhere in the view. */
  function selectedText() {
    const el = document.activeElement;
    if (isTextField(el)) {
      const own = fieldSelection(el);
      if (own) return own;
      const kept = remembered();
      return kept ? kept.text : '';
    }
    const sel = window.getSelection();
    return sel && !sel.isCollapsed ? sel.toString() : '';
  }

  /**
   * Plain text for the clipboard: no-break spaces become spaces, and a single line loses its trailing line
   * break, so a command pasted into a terminal waits for Enter instead of running at once.
   * @param {string} text
   */
  function clipboardText(text) {
    const t = text.replace(/\u00a0/g, ' ');
    const body = t.replace(/\r?\n+$/, '');
    return body.includes('\n') ? t : body;
  }

  window.addEventListener(
    'keydown',
    (/** @type {KeyboardEvent} */ e) => {
      const key = (e.key || '').toLowerCase();
      // keyCode 67 is the C key on any keyboard layout (VS Code checks it the same way).
      const isC = key === 'c' || e.keyCode === 67;
      const isCopy = ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && isC) || (e.ctrlKey && key === 'insert');
      if (!isCopy) return;
      const text = selectedText();
      if (!text) return; // nothing selected: leave the key to VS Code
      e.preventDefault();
      e.stopImmediatePropagation();
      post({ type: 'copy', text: clipboardText(text) });
      if (isTextField(document.activeElement) && !fieldSelection(document.activeElement)) restorePageSelection();
    },
    true,
  );

  // Copy from the right-click menu (VS Code runs it as a copy command): the same clean-up, and the page
  // selection even when VS Code has just moved the focus into the input box.
  document.addEventListener('copy', (/** @type {ClipboardEvent} */ e) => {
    if (!e.clipboardData) return;
    const el = document.activeElement;
    let text = '';
    if (isTextField(el)) {
      if (fieldSelection(el)) return; // text selected in a text box: copied as usual
      const kept = remembered();
      if (!kept) return;
      text = kept.text;
      restorePageSelection();
    } else {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return;
      text = sel.toString();
    }
    e.clipboardData.setData('text/plain', clipboardText(text));
    e.preventDefault();
  });

  // ---------- Queued messages ----------

  /** Programs the agent started with start_process that still run: each with Output and Stop. */
  function renderProcesses() {
    const list = (state && state.processes) || [];
    ui.procBox.hidden = !list.length;
    ui.procList.innerHTML = '';
    if (!list.length) return;
    ui.procTitle.textContent = list.length === 1 ? 'Running in the background' : `${list.length} running in the background`;
    for (const p of list) {
      const row = document.createElement('div');
      row.className = 'queued proc';
      row.setAttribute('role', 'listitem');
      const text = document.createElement('span');
      text.className = 'proc-text';
      const name = document.createElement('span');
      name.className = 'proc-name';
      name.textContent = p.name;
      const detail = document.createElement('span');
      detail.className = 'proc-detail';
      detail.textContent = p.urls && p.urls.length ? p.urls[0] : p.command;
      text.append(name, detail);
      text.title = `${p.command}${p.pid ? ` (process ${p.pid})` : ''}${p.urls && p.urls.length ? '\n' + p.urls.join('\n') : ''}`;
      const output = document.createElement('button');
      output.className = 'link-btn';
      output.textContent = 'Output';
      output.title = 'Open its output in an editor tab';
      output.addEventListener('click', () => post({ type: 'showProcessOutput', name: p.name }));
      const stop = document.createElement('button');
      stop.className = 'link-btn';
      stop.textContent = 'Stop';
      stop.title = 'Stop it and the programs it started. The agent is told.';
      stop.addEventListener('click', () => {
        stop.disabled = true;
        stop.textContent = 'Stopping…';
        post({ type: 'stopProcess', name: p.name });
      });
      row.append(text, output, stop);
      ui.procList.append(row);
    }
  }

  function renderQueued() {
    const queue = (state && state.queue) || [];
    ui.queueBox.hidden = !queue.length;
    ui.queueList.innerHTML = '';
    if (!queue.length) return;
    // Plain messages go to the model after the current tool step; a slash command waits for the end.
    const waitsForEnd = /^\/[a-z][\w-]*(\s|$)/i.test(((queue[0] && queue[0].text) || '').trim());
    ui.queueTitle.textContent = state.queuePaused
      ? `${queue.length} queued, paused`
      : !state.busy
        ? `${queue.length} queued`
        : waitsForEnd
          ? `${queue.length} queued: ${queue.length === 1 ? 'runs' : 'run'} when the agent is done`
          : `${queue.length} queued: sent after the current step`;
    ui.queueResume.hidden = !state.queuePaused || state.busy;
    for (const q of queue) {
      const row = document.createElement('div');
      row.className = 'queued';
      row.setAttribute('role', 'listitem');
      const text = document.createElement('span');
      text.className = 'queued-text';
      const extras = [];
      if (q.quoted) extras.push('quote');
      if (q.images) extras.push(`${q.images} image${q.images === 1 ? '' : 's'}`);
      text.textContent = q.text ? q.text + (extras.length ? `  (+${extras.join(', ')})` : '') : `(${extras.join(', ')})`;
      text.title = 'Click to edit: moves the message back into the input box';
      // Back into the input box to change it, images included; it is sent (or queued) again from there.
      text.addEventListener('click', () => post({ type: 'editQueued', id: q.id }));
      const remove = document.createElement('button');
      remove.className = 'icon-btn';
      remove.title = 'Remove from the queue';
      remove.setAttribute('aria-label', 'Remove from the queue');
      remove.textContent = '✕';
      remove.addEventListener('click', () => post({ type: 'removeQueued', id: q.id }));
      row.append(text, remove);
      ui.queueList.append(row);
    }
  }

  ui.queueResume.addEventListener('click', () => post({ type: 'resumeQueue' }));

  ui.messages.addEventListener('click', (/** @type {MouseEvent} */ e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const copy = target.closest('.copy-btn');
    if (copy) {
      const code = copy.closest('.codeblock')?.querySelector('code');
      if (code) post({ type: 'copy', text: code.textContent || '' });
      copy.textContent = 'Copied';
      setTimeout(() => (copy.textContent = 'Copy'), 1200);
      return;
    }
    const link = target.closest('a');
    if (link) {
      e.preventDefault();
      post({ type: 'openLink', url: link.getAttribute('href') || '' });
    }
  });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'init': {
        // After a reload the quote in the input box comes back, as the draft does (if the chat is still there).
        const kept = (vscode.getState() || {}).quote;
        state = msg.state;
        resetItems(msg.items);
        if (kept && typeof kept.text === 'string' && kept.text && msg.items.length) {
          setQuote({ text: kept.text, from: kept.from === 'user' ? 'user' : 'assistant' });
        }
        renderState(); // shows the trust screen or, after it, the setup wizard
        break;
      }
      case 'openOnboarding':
        showOnboarding(msg.step);
        break;
      case 'modelList':
        obModels.set(msg.profileId, { models: msg.models, error: msg.error });
        for (const name of ['act', 'plan', 'fallback']) {
          const el = slotEl(name);
          const pSel = /** @type {HTMLSelectElement | null} */ (el.querySelector('.ob-profile'));
          if (pSel && pSel.value === msg.profileId) renderSlotModels(el);
        }
        break;
      case 'setupResult':
        if (!msg.ok) {
          showStatus(ui.obModelsStatus, false, msg.message);
        } else {
          // The models are saved, so setup counts as done even if the last step is skipped.
          post({ type: 'onboardingDone' });
          obDraft = null;
          goStep('chats');
        }
        break;
      case 'chatSetupResult':
        if (msg.ok) goStep('done');
        else showStatus(ui.obChatStatus, false, msg.message);
        break;
      case 'history':
        historyEntries = msg.entries || [];
        historyEnabled = msg.enabled !== false;
        historyLocked = !!msg.locked;
        renderHistory();
        break;
      case 'openHistory':
        openHistory();
        break;
      case 'icon':
        renderIcon(msg.icon);
        break;
      case 'restoreDraft': {
        // A message given back (edited from the queue, or not accepted): text and images return to the input.
        const typed = ui.input.value.trim();
        ui.input.value = typed ? msg.text + '\n' + ui.input.value : msg.text;
        for (const img of msg.images || []) {
          if (attachments.length < MAX_IMAGES) attachments.push({ name: img.name, dataUrl: img.dataUrl, thumb: img.thumb });
        }
        renderAttachments();
        setQuote(msg.quote && typeof msg.quote.text === 'string' ? { text: msg.quote.text, from: msg.quote.from === 'user' ? 'user' : 'assistant' } : null);
        autoResize();
        ui.input.focus();
        break;
      }
      case 'state':
        state = msg.state;
        renderState();
        break;
      case 'usage':
        if (state) {
          state.usage = msg.usage;
          renderUsage();
        }
        break;
      case 'item/add':
        addItem(msg.item);
        break;
      case 'item/update':
        updateItem(msg.id, msg.patch);
        break;
      case 'item/append':
        appendItem(msg.id, msg.field, msg.delta);
        break;
      case 'item/remove':
        removeItem(msg.id);
        break;
      case 'items/reset':
        resetItems(msg.items);
        if (!ui.savePanel.hidden) post({ type: 'getSaveDefaults' });
        break;
      case 'openSave':
        openSave();
        break;
      case 'saveDefaults':
        if (!ui.onboarding.hidden && obStep === 'chats') fillChatsStep(msg);
        else applySaveDefaults(msg);
        break;
      case 'imagesPicked':
        for (const f of msg.files) void addImage(f.name, f.dataUrl);
        break;
      case 'saveFolderPicked':
        if (!ui.onboarding.hidden && obStep === 'chats') {
          ui.obChatFolder.value = msg.folder;
        } else {
          ui.svFolder.value = msg.folder;
          saveFolderEdited = true;
        }
        break;
      case 'saveResult':
        showSaveStatus(msg.ok, msg.message, msg.path);
        break;
      case 'connectionResult':
        if (!ui.onboarding.hidden) showStatus(obStep === 'models' ? ui.obModelsStatus : ui.obStatus, msg.ok, msg.message);
        else if (!ui.settingsPanel.hidden) showStatus(ui.pfStatus, msg.ok, msg.message);
        else if (!msg.ok) showStatus(ui.modelStatus, false, msg.message);
        break;
      case 'profileSaved':
        editingNew = false;
        formDirty = false;
        formProfileId = msg.id;
        copyKeyFrom = '';
        if (obWaitingForSave) {
          // A provider saved from the wizard: continue to the model step with it selected for Act
          // (or keep the earlier choices when it was added as an extra provider).
          obWaitingForSave = false;
          obProfileId = msg.id;
          obModels.delete(msg.id);
          if (!obDraft) {
            // The same connection saved again keeps its model; a new one starts with the loaded model.
            const act = state.modelSetup && state.modelSetup.act;
            obDraft = { ...(state.modelSetup || {}), act: { profileId: msg.id, model: act && act.profileId === msg.id ? act.model : '' } };
          }
          goStep('models');
        }
        break;
      case 'openSettings':
        openSettings();
        break;
      case 'backupImported':
        if (msg.hasConnections && !ui.onboarding.hidden) hideOnboarding();
        break;
      case 'priceInfo':
        // Only the model the editor shows (a late reply for another model is ignored).
        if (priceTarget && msg.info.profileId === priceTarget.profileId && msg.info.model === priceTarget.model) {
          priceInfo = msg.info;
          renderPriceEditor();
        }
        break;
      case 'openPrices':
        openPrices(msg.profileId, msg.model);
        break;
    }
  });

  const saved = vscode.getState();
  if (saved && saved.draft) {
    ui.input.value = saved.draft;
    autoResize();
  }
  if (saved && (saved.priceUnit === '1000' || saved.priceUnit === '1000000')) ui.prUnit.value = saved.priceUnit;
  ui.prUnit.dataset.unit = ui.prUnit.value;
  post({ type: 'ready' });
})();
