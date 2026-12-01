(() => {
  'use strict';

  const SNAPSHOT_KEY = 'voyage.snapshot.v1';
  const DRAFTS_KEY = 'voyage.drafts.v1';
  const MAX_SNAPSHOT_BYTES = 4.5 * 1024 * 1024;

  const $ = (id) => document.getElementById(id);
  const els = {
    app: $('app'),
    syncLabel: $('syncLabel'),
    netStatus: $('netStatus'),
    promptsBtn: $('promptsBtn'),
    promptCount: $('promptCount'),
    importBtn: $('importBtn'),
    topHelpBtn: $('topHelpBtn'),
    fileInput: $('fileInput'),
    sidebar: $('sidebar'),
    search: $('search'),
    sessionList: $('sessionList'),
    emptyState: $('emptyState'),
    emptyImport: $('emptyImport'),
    chatView: $('chatView'),
    chatTitle: $('chatTitle'),
    chatMeta: $('chatMeta'),
    messages: $('messages'),
    jumpBottom: $('jumpBottom'),
    draft: $('draft'),
    draftState: $('draftState'),
    copyDraft: $('copyDraft'),
    promptsView: $('promptsView'),
    promptsMeta: $('promptsMeta'),
    promptList: $('promptList'),
    copyAllBtn: $('copyAllBtn'),
    exportBtn: $('exportBtn'),
    backBtn: $('backBtn'),
    mobileTitle: $('mobileTitle'),
    helpBtn: $('helpBtn'),
    sheet: $('sheet'),
    sheetTitle: $('sheetTitle'),
    sheetBody: $('sheetBody'),
    sheetClose: $('sheetClose'),
    toast: $('toast'),
    sessionRowTpl: $('sessionRowTpl'),
  };

  const state = {
    snapshot: null,
    drafts: {},
    selectedId: null,
    view: 'chat',
    filter: '',
    saveTimer: null,
    toastTimer: null,
    pendingExport: null,
  };

  /* ---------- storage ---------- */

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      toast('Stockage plein : retire un ancien instantané.');
      console.warn('localStorage write failed', error);
      return false;
    }
  }

  function normalizeSnapshot(raw) {
    if (!raw || raw.app !== 'openchamber-voyage' || !Array.isArray(raw.sessions)) {
      throw new Error("Ce fichier n'est pas un instantané Voyage.");
    }
    const sessions = raw.sessions
      .filter((s) => s && typeof s.id === 'string' && Array.isArray(s.messages))
      .map((s) => ({
        id: s.id,
        title: typeof s.title === 'string' && s.title.trim() ? s.title.trim() : 'Discussion',
        directory: typeof s.directory === 'string' ? s.directory : '',
        agent: typeof s.agent === 'string' ? s.agent : null,
        model:
          s.model && typeof s.model === 'object' && s.model.providerID && (s.model.modelID || s.model.id)
            ? {
                providerID: s.model.providerID,
                modelID: s.model.modelID || s.model.id,
                variant: s.model.variant || undefined,
              }
            : null,
        updatedAt: Number(s.updatedAt) || 0,
        messages: s.messages
          .filter((m) => m && typeof m.text === 'string' && m.text.trim())
          .map((m) => ({
            role: m.role === 'user' ? 'user' : 'assistant',
            text: m.text,
            time: Number(m.time) || 0,
          })),
      }))
      .filter((s) => s.messages.length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt);

    if (!sessions.length) throw new Error('Cet instantané ne contient aucune discussion lisible.');

    return {
      app: 'openchamber-voyage',
      version: 1,
      generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : new Date().toISOString(),
      sessions,
    };
  }

  function load() {
    state.snapshot = readJSON(SNAPSHOT_KEY, null);
    state.drafts = readJSON(DRAFTS_KEY, {}) || {};
    if (state.snapshot) {
      try {
        state.snapshot = normalizeSnapshot(state.snapshot);
      } catch {
        state.snapshot = null;
      }
    }
    if (state.snapshot && !state.selectedId) {
      state.selectedId = state.snapshot.sessions[0].id;
    }
  }

  /* ---------- helpers ---------- */

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function richText(text) {
    const escaped = escapeHtml(text);
    return escaped
      .split(/```/)
      .map((part, index) => {
        if (index % 2 === 1) {
          return `<pre><code>${part.replace(/^\n/, '')}</code></pre>`;
        }
        return part
          .replace(/`([^`\n]+)`/g, '<code>$1</code>')
          .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
      })
      .join('');
  }

  function oneLine(text, max = 160) {
    const clean = String(text).replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
  }

  function formatDay(ms) {
    if (!ms) return '';
    const date = new Date(ms);
    const now = new Date();
    const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / 86400000);
    if (diffDays === 0) {
      return date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    }
    if (diffDays === 1) return 'hier';
    if (diffDays > 1 && diffDays < 7) {
      return date.toLocaleDateString('fr-FR', { weekday: 'short' });
    }
    return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  }

  function formatLong(ms) {
    if (!ms) return '';
    return new Date(ms).toLocaleDateString('fr-FR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function toast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2400);
  }

  async function copyText(text) {
    if (!text) {
      toast('Rien à copier.');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast('Copié.');
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand('copy');
        toast('Copié.');
      } catch {
        toast('Copie impossible.');
      }
      area.remove();
    }
  }

  function download(filename, text, type = 'application/json') {
    const blob = new Blob([text], { type: `${type};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function selectedSession() {
    return state.snapshot?.sessions.find((s) => s.id === state.selectedId) || null;
  }

  function draftEntries() {
    if (!state.snapshot) return [];
    return state.snapshot.sessions
      .map((session) => ({ session, text: (state.drafts[session.id] || '').trim() }))
      .filter((entry) => entry.text);
  }

  /* ---------- rendering ---------- */

  function render() {
    renderChrome();
    renderSessionList();
    renderPrompts();
    renderView();
  }

  function renderChrome() {
    const hasSnapshot = Boolean(state.snapshot);
    const count = draftEntries().length;

    els.promptCount.textContent = String(count);
    els.promptCount.hidden = count === 0;
    if (hasSnapshot) {
      const generated = new Date(state.snapshot.generatedAt);
      els.syncLabel.textContent = `instantané du ${generated.toLocaleDateString('fr-FR', {
        day: 'numeric',
        month: 'short',
      })} · ${state.snapshot.sessions.length} discussions`;
    } else {
      els.syncLabel.textContent = 'aucun instantané';
    }

    const online = navigator.onLine;
    els.netStatus.textContent = online ? 'en ligne' : 'hors-ligne prêt';
    els.netStatus.dataset.tone = online ? 'ok' : 'muted';
  }

  function renderSessionList() {
    els.sessionList.innerHTML = '';
    if (!state.snapshot) return;

    const query = state.filter.trim().toLowerCase();
    const sessions = state.snapshot.sessions.filter((session) => {
      if (!query) return true;
      const haystack = `${session.title} ${session.directory} ${session.messages.map((m) => m.text).join(' ')}`.toLowerCase();
      return haystack.includes(query);
    });

    if (!sessions.length) {
      const empty = document.createElement('div');
      empty.className = 'prompts-empty';
      empty.textContent = 'Aucune discussion ne correspond.';
      els.sessionList.appendChild(empty);
      return;
    }

    for (const session of sessions) {
      const row = els.sessionRowTpl.content.firstElementChild.cloneNode(true);
      row.dataset.id = session.id;
      row.setAttribute('aria-selected', String(session.id === state.selectedId));
      row.querySelector('.session-title').textContent = session.title;
      row.querySelector('.session-date').textContent = formatDay(session.updatedAt);
      const last = session.messages[session.messages.length - 1];
      row.querySelector('.session-preview').textContent = oneLine(last?.text || '', 90);
      row.querySelector('.draft-dot').hidden = !(state.drafts[session.id] || '').trim();
      row.addEventListener('click', () => selectSession(session.id));
      els.sessionList.appendChild(row);
    }
  }

  function renderView() {
    const hasSnapshot = Boolean(state.snapshot);
    const showPrompts = state.view === 'prompts';

    els.emptyState.hidden = hasSnapshot || showPrompts;
    els.chatView.hidden = !hasSnapshot || showPrompts;
    els.promptsView.hidden = !showPrompts;
    els.promptsBtn.setAttribute('aria-pressed', String(showPrompts));

    if (showPrompts) {
      els.mobileTitle.textContent = 'Mes prompts';
      els.app.classList.add('show-reader');
      return;
    }

    if (!hasSnapshot) {
      els.mobileTitle.textContent = 'Voyage';
      els.app.classList.add('show-reader');
      els.backBtn.hidden = true;
      return;
    }

    els.backBtn.hidden = false;
    const session = selectedSession();
    if (session) {
      els.mobileTitle.textContent = session.title;
    }
  }

  function renderChat() {
    const session = selectedSession();
    if (!session) return;

    els.chatTitle.textContent = session.title;
    const project = session.directory ? session.directory.split(/[\\/]/).filter(Boolean).pop() : '';
    els.chatMeta.textContent = [project, `${session.messages.length} messages`, formatLong(session.updatedAt)]
      .filter(Boolean)
      .join(' · ');

    els.messages.innerHTML = '';
    for (const message of session.messages) {
      const wrapper = document.createElement('div');
      wrapper.className = `msg ${message.role}`;

      const role = document.createElement('span');
      role.className = 'msg-role';
      role.textContent = message.role === 'user' ? 'Toi' : 'Agent';

      const body = document.createElement('div');
      body.className = 'msg-body';
      body.innerHTML = richText(message.text);

      wrapper.append(role, body);
      els.messages.appendChild(wrapper);
    }
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function renderPrompts() {
    const entries = draftEntries();
    els.promptsMeta.textContent = entries.length
      ? `${entries.length} prompt${entries.length > 1 ? 's' : ''} en attente.`
      : 'Tout ce que tu as préparé pendant le voyage.';

    els.promptList.innerHTML = '';

    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'prompts-empty';
      empty.innerHTML = state.snapshot
        ? "Aucun prompt pour l'instant.<br>Ouvre une discussion et écris ce que tu veux envoyer en rentrant."
        : "Importe d'abord un instantané de tes discussions.";
      els.promptList.appendChild(empty);
      els.copyAllBtn.disabled = true;
      els.exportBtn.disabled = true;
      return;
    }

    els.copyAllBtn.disabled = false;
    els.exportBtn.disabled = false;

    for (const { session, text } of entries) {
      const card = document.createElement('article');
      card.className = 'prompt-card';

      const head = document.createElement('div');
      head.className = 'prompt-card-head';
      const title = document.createElement('strong');
      title.textContent = session.title;
      const when = document.createElement('span');
      when.className = 'when';
      when.textContent = formatDay(session.updatedAt);
      head.append(title, when);

      const body = document.createElement('div');
      body.className = 'prompt-text';
      body.textContent = text;

      const foot = document.createElement('div');
      foot.className = 'prompt-card-foot';

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn ghost small';
      remove.textContent = 'Retirer';
      remove.addEventListener('click', () => {
        delete state.drafts[session.id];
        writeJSON(DRAFTS_KEY, state.drafts);
        render();
        toast('Prompt retiré.');
      });

      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn ghost small';
      open.textContent = 'Ouvrir';
      open.addEventListener('click', () => {
        state.view = 'chat';
        selectSession(session.id);
      });

      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'btn small';
      copy.textContent = 'Copier';
      copy.addEventListener('click', () => copyText(text));

      foot.append(remove, open, copy);
      card.append(head, body, foot);
      els.promptList.appendChild(card);
    }
  }

  function selectSession(id) {
    flushDraft();
    state.selectedId = id;
    state.view = 'chat';
    els.app.classList.add('show-reader');
    render();
    renderChat();
    els.draft.value = state.drafts[id] || '';
    setDraftState('—');
    requestAnimationFrame(() => els.messages.scrollTo({ top: els.messages.scrollHeight }));
  }

  function setDraftState(text, tone) {
    els.draftState.textContent = text;
    if (tone) els.draftState.dataset.tone = tone;
    else delete els.draftState.dataset.tone;
  }

  function flushDraft() {
    clearTimeout(state.saveTimer);
    if (!state.selectedId) return;
    const value = els.draft.value;
    if (value.trim()) state.drafts[state.selectedId] = value;
    else delete state.drafts[state.selectedId];
    writeJSON(DRAFTS_KEY, state.drafts);
  }

  function scheduleDraftSave() {
    if (!state.selectedId) return;
    const value = els.draft.value;
    if (value.trim()) state.drafts[state.selectedId] = value;
    else delete state.drafts[state.selectedId];
    setDraftState('enregistrement…');
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      writeJSON(DRAFTS_KEY, state.drafts);
      setDraftState('enregistré', 'ok');
      renderChrome();
      renderSessionList();
      renderPrompts();
    }, 350);
  }

  /* ---------- import / export ---------- */

  function applySnapshot(snapshot, { confirmReplace = true } = {}) {
    if (confirmReplace && state.snapshot && !confirm('Remplacer l’instantané actuel ? Tes prompts restent enregistrés.')) {
      return false;
    }
    state.snapshot = snapshot;
    state.selectedId = snapshot.sessions[0].id;
    state.view = 'chat';
    writeJSON(SNAPSHOT_KEY, snapshot);
    els.app.classList.add('show-reader');
    render();
    renderChat();
    els.draft.value = state.drafts[state.selectedId] || '';
    setDraftState('—');
    return true;
  }

  async function importFile(file) {
    if (!file) return;
    if (file.size > MAX_SNAPSHOT_BYTES) {
      toast('Fichier trop gros pour le stockage du navigateur.');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const snapshot = normalizeSnapshot(parsed);
      if (!applySnapshot(snapshot)) return;
      toast(`Instantané importé : ${snapshot.sessions.length} discussions.`);
    } catch (error) {
      toast(error.message || "Impossible de lire ce fichier.");
    } finally {
      els.fileInput.value = '';
    }
  }

  function exportPrompts() {
    const entries = draftEntries();
    if (!entries.length) {
      toast('Aucun prompt à exporter.');
      return;
    }
    const payload = {
      app: 'openchamber-voyage',
      version: 1,
      exportedAt: new Date().toISOString(),
      snapshotGeneratedAt: state.snapshot?.generatedAt || null,
      prompts: entries.map(({ session, text }) => ({
        sessionId: session.id,
        title: session.title,
        directory: session.directory,
        agent: session.agent || null,
        model: session.model || null,
        text,
      })),
    };
    const date = new Date().toISOString().slice(0, 10);
    const name = `prompts-voyage-${date}.json`;
    const json = JSON.stringify(payload, null, 2);
    const file = new File([json], name, { type: 'application/json' });
    const canShare = typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });

    state.pendingExport = { name, json, file };

    const preview = escapeHtml(json.length > 2500 ? `${json.slice(0, 2500)}\n…` : json);
    openSheet(
      'Exporter mes prompts',
      `<p>Enregistre ce fichier dans <code>OneDrive/Voyage</code>. Sur le PC, lance ensuite <code>Rentrer</code> : chaque prompt partira dans sa discussion.</p>
       <div class="sheet-actions">
         <button class="btn small" type="button" data-action="download-export">Télécharger</button>
         ${canShare ? '<button class="btn small" type="button" data-action="share-export">Partager…</button>' : ''}
         <button class="btn ghost small" type="button" data-action="copy-export">Copier le JSON</button>
       </div>
       <pre class="json-preview">${preview}</pre>
       <p class="note">Si le téléchargement ne s'ouvre pas, utilise <strong>Partager…</strong> puis « Enregistrer dans Fichiers » et choisis OneDrive.</p>`
    );
  }

  function allPromptsMarkdown() {
    const entries = draftEntries();
    if (!entries.length) return '';
    return entries
      .map(({ session, text }) => `## ${session.title}\n\n${text}`)
      .join('\n\n---\n\n');
  }

  /* ---------- sheet ---------- */

  const HELP_HTML = `
    <h3>1 · Sur le PC, avant de partir</h3>
    <ol>
      <li>Double-clique sur <code>Partir</code> (raccourci sur le Bureau).</li>
      <li>Il dépose <code>snapshot.json</code> dans <code>OneDrive/Voyage</code>.</li>
      <li>Laisse OneDrive finir la synchronisation, puis éteins le PC.</li>
    </ol>
    <h3>2 · Sur l'iPad</h3>
    <ol>
      <li>Ouvre cette page et touche <strong>Importer</strong>.</li>
      <li>Choisis <code>snapshot.json</code> dans OneDrive.</li>
      <li>Lis les discussions et écris tes prompts. Tout est gardé sur l'iPad, même hors-ligne.</li>
    </ol>
    <h3>3 · Au retour</h3>
    <ol>
      <li>Dans <strong>Mes prompts</strong>, touche <strong>Exporter</strong>.</li>
      <li>Enregistre <code>prompts-voyage-…json</code> dans OneDrive.</li>
      <li>Sur le PC, lance <code>Rentrer</code> pour les envoyer dans les bonnes discussions.</li>
    </ol>
    <p class="note">Astuce : ajoute cette page à l'écran d'accueil (Safari → Partager → Sur l'écran d'accueil). Elle s'ouvrira comme une app et restera disponible hors-ligne.</p>
    <div class="sheet-actions">
      <button class="btn ghost small" type="button" data-action="clear-snapshot">Effacer l'instantané</button>
      <button class="btn ghost small" type="button" data-action="clear-drafts">Effacer mes prompts</button>
    </div>
  `;

  function openSheet(title, html) {
    els.sheetTitle.textContent = title;
    els.sheetBody.innerHTML = html;
    els.sheet.hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeSheet() {
    els.sheet.hidden = true;
    document.body.style.overflow = '';
  }

  els.sheetBody.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    if (action === 'download-export') {
      if (!state.pendingExport) return;
      download(state.pendingExport.name, state.pendingExport.json);
      toast('Téléchargement lancé.');
    }
    if (action === 'share-export') {
      if (!state.pendingExport) return;
      if (typeof navigator.share !== 'function') {
        toast('Partage indisponible : utilise Copier le JSON.');
        return;
      }
      navigator
        .share({ files: [state.pendingExport.file], title: 'Prompts Voyage' })
        .then(() => toast('Fichier partagé.'))
        .catch((error) => {
          if (error?.name !== 'AbortError') toast('Partage impossible : utilise Copier le JSON.');
        });
    }
    if (action === 'copy-export') {
      if (state.pendingExport) copyText(state.pendingExport.json);
    }
    if (action === 'clear-snapshot') {
      if (!confirm('Effacer l’instantané et les prompts ?')) return;
      localStorage.removeItem(SNAPSHOT_KEY);
      localStorage.removeItem(DRAFTS_KEY);
      state.snapshot = null;
      state.drafts = {};
      state.selectedId = null;
      state.view = 'chat';
      els.app.classList.remove('show-reader');
      closeSheet();
      render();
      toast('Instantané effacé.');
    }
    if (action === 'clear-drafts') {
      if (!confirm('Effacer tous les prompts en attente ?')) return;
      state.drafts = {};
      writeJSON(DRAFTS_KEY, state.drafts);
      render();
      toast('Prompts effacés.');
    }
  });

  /* ---------- events ---------- */

  els.importBtn.addEventListener('click', () => els.fileInput.click());
  els.emptyImport.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', (event) => importFile(event.target.files?.[0]));

  els.search.addEventListener('input', (event) => {
    state.filter = event.target.value;
    renderSessionList();
  });

  els.promptsBtn.addEventListener('click', () => {
    flushDraft();
    state.view = state.view === 'prompts' ? 'chat' : 'prompts';
    render();
    if (state.view === 'chat') renderChat();
  });

  els.backBtn.addEventListener('click', () => {
    if (state.view === 'prompts') {
      state.view = 'chat';
      render();
      if (selectedSession()) renderChat();
      return;
    }
    els.app.classList.remove('show-reader');
  });

  els.draft.addEventListener('input', scheduleDraftSave);
  els.draft.addEventListener('blur', () => {
    flushDraft();
    setDraftState('enregistré', 'ok');
  });

  els.copyDraft.addEventListener('click', () => copyText(els.draft.value.trim()));

  els.copyAllBtn.addEventListener('click', () => {
    const text = allPromptsMarkdown();
    if (!text) return toast('Aucun prompt à copier.');
    copyText(text);
  });

  els.exportBtn.addEventListener('click', exportPrompts);

  els.jumpBottom.addEventListener('click', () => {
    els.messages.scrollTo({ top: els.messages.scrollHeight, behavior: 'smooth' });
  });

  els.helpBtn.addEventListener('click', () => openSheet('Comment ça marche', HELP_HTML));
  els.topHelpBtn.addEventListener('click', () => openSheet('Comment ça marche', HELP_HTML));
  els.sheetClose.addEventListener('click', closeSheet);
  els.sheet.addEventListener('click', (event) => {
    if (event.target === els.sheet) closeSheet();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !els.sheet.hidden) closeSheet();
  });

  window.addEventListener('online', renderChrome);
  window.addEventListener('offline', renderChrome);
  window.addEventListener('beforeunload', flushDraft);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushDraft();
  });

  /* ---------- start ---------- */

  load();
  if (state.snapshot) {
    els.draft.value = state.drafts[state.selectedId] || '';
  }
  render();
  if (state.snapshot && selectedSession()) {
    renderChat();
  }

  const loadUrl = new URLSearchParams(location.search).get('load');
  if (loadUrl) {
    fetch(loadUrl, { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((raw) => {
        const snapshot = normalizeSnapshot(raw);
        applySnapshot(snapshot, { confirmReplace: false });
        toast(`Instantané chargé : ${snapshot.sessions.length} discussions.`);
      })
      .catch((error) => toast(`Chargement impossible : ${error.message}`));
  }

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((error) => {
        console.warn('Service worker registration failed', error);
      });
    });
  }
})();
