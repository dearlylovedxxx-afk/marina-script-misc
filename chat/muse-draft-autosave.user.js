// ==UserScript==
// @name         Muse チャット下書き自動保存
// @namespace    https://chatgpt.com/userscripts/
// @version      1.0.0
// @description  Museのチャット入力中テキストをブラウザに自動保存し、更新・再訪問後に会話ごとに復元します。送信後は下書きを自動削除します。
// @match        https://muse.ai/*
// @match        https://www.muse.ai/*
// @match        https://*.muse.ai/*
// @updateURL    https://raw.githubusercontent.com/dearlylovedxxx-afk/marina-script-misc/main/chat/muse-draft-autosave.user.js
// @downloadURL  https://raw.githubusercontent.com/dearlylovedxxx-afk/marina-script-misc/main/chat/muse-draft-autosave.user.js
// @run-at       document-start
// @noframes
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  // Keep @name and @namespace stable: userscript managers use them as identity.
  const PREFIX = 'marina:muse-draft:v1:';
  const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
  const SAVE_DELAY_MS = 250;
  const RESTORE_RETRY_MS = 350;
  const RESTORE_MAX_MS = 15000;

  let currentEditor = null;
  let currentRouteKey = routeKey();
  let saveTimer = null;
  let restoreStartedAt = 0;
  let restoreTimer = null;

  function routeKey() {
    // Hash is included because some SPA side chats may be hash-routed.
    return location.pathname + location.search + location.hash;
  }

  function storageKey(route = currentRouteKey) {
    return PREFIX + route;
  }

  function cleanupOldDrafts() {
    const now = Date.now();
    const rows = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      try {
        const item = JSON.parse(localStorage.getItem(key) || 'null');
        const at = Number(item?.updatedAt || 0);
        if (!item?.text || !at || now - at > MAX_AGE_MS) {
          localStorage.removeItem(key);
          continue;
        }
        rows.push({ key, at });
      } catch {
        localStorage.removeItem(key);
      }
    }
    // Keep storage bounded even if Muse generates many route-specific chats.
    rows.sort((a, b) => b.at - a.at);
    for (const row of rows.slice(50)) localStorage.removeItem(row.key);
  }

  function isEditable(node) {
    if (!(node instanceof HTMLElement)) return false;
    if (node instanceof HTMLTextAreaElement) return !node.disabled && !node.readOnly;
    const ce = node.getAttribute('contenteditable');
    return node.isContentEditable || ce === 'true' || ce === 'plaintext-only';
  }

  function editorText(editor) {
    if (!isEditable(editor)) return '';
    if (editor instanceof HTMLTextAreaElement) return editor.value || '';
    return (editor.innerText ?? editor.textContent ?? '').replace(/\r\n?/g, '\n');
  }

  function buttonLabel(button) {
    return [
      button.getAttribute?.('aria-label'),
      button.getAttribute?.('title'),
      button.getAttribute?.('data-testid'),
      button.getAttribute?.('name'),
      button.textContent
    ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  function nearbySendButton(editor) {
    let node = editor;
    for (let depth = 0; node && depth < 9; depth++, node = node.parentElement) {
      const buttons = [...(node.querySelectorAll?.('button,[role="button"],input[type="submit"]') || [])];
      const send = buttons.find(button => {
        if (button.matches?.(':disabled,[aria-disabled="true"]')) return false;
        const label = buttonLabel(button);
        return /send|submit|送信/i.test(label) &&
          !/stop|cancel|voice|mic|attach|upload|停止|中止|音声|マイク|添付/i.test(label);
      });
      if (send) return send;
      if (node.tagName === 'FORM') break;
    }
    return null;
  }

  function editorScore(editor) {
    if (!isEditable(editor)) return -Infinity;
    const rect = editor.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 24) return -Infinity;

    let score = 0;
    const descriptor = [
      editor.id,
      editor.className,
      editor.getAttribute('placeholder'),
      editor.getAttribute('aria-label'),
      editor.getAttribute('data-testid')
    ].filter(Boolean).join(' ');

    if (/message|prompt|chat|composer|ask|type|input/i.test(descriptor)) score += 35;
    if (editor.closest('form')) score += 20;
    if (editor.closest('[class*="composer" i],[class*="chat" i],[class*="prompt" i],[data-testid*="composer" i]')) score += 30;
    if (nearbySendButton(editor)) score += 55;

    // Chat composers are usually in the lower half of the viewport.
    const centerY = rect.top + rect.height / 2;
    if (centerY > innerHeight * 0.55) score += 20;
    if (centerY > innerHeight * 0.75) score += 15;

    if (/search|filter|title|name/i.test(descriptor)) score -= 60;
    return score;
  }

  function findComposer() {
    const candidates = [...document.querySelectorAll(
      'textarea,[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"][contenteditable]'
    )].filter(isEditable);
    return candidates
      .map(editor => ({ editor, score: editorScore(editor) }))
      .filter(row => row.score >= 20)
      .sort((a, b) => b.score - a.score)[0]?.editor || null;
  }

  function fireInput(editor) {
    try {
      editor.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        composed: true,
        inputType: 'insertText',
        data: null
      }));
    } catch {
      editor.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
  }

  function setTextareaValue(textarea, value) {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    if (descriptor?.set) descriptor.set.call(textarea, value);
    else textarea.value = value;
    textarea.setSelectionRange(value.length, value.length);
    fireInput(textarea);
  }

  function setContenteditableValue(editor, value) {
    editor.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    selection?.removeAllRanges();
    selection?.addRange(range);

    let inserted = false;
    try {
      inserted = !!document.execCommand?.('insertText', false, value);
    } catch {}

    if (!inserted) {
      editor.replaceChildren();
      const lines = String(value).split('\n');
      lines.forEach((line, index) => {
        if (index) editor.append(document.createElement('br'));
        if (line) editor.append(document.createTextNode(line));
      });
      fireInput(editor);
    }

    try {
      const end = document.createRange();
      end.selectNodeContents(editor);
      end.collapse(false);
      selection?.removeAllRanges();
      selection?.addRange(end);
    } catch {}
  }

  function setEditorText(editor, value) {
    if (editor instanceof HTMLTextAreaElement) setTextareaValue(editor, value);
    else setContenteditableValue(editor, value);
  }

  function readDraft(route = currentRouteKey) {
    try {
      const item = JSON.parse(localStorage.getItem(storageKey(route)) || 'null');
      if (!item?.text || Date.now() - Number(item.updatedAt || 0) > MAX_AGE_MS) return '';
      return String(item.text);
    } catch {
      return '';
    }
  }

  function writeDraft(text, route = currentRouteKey) {
    const key = storageKey(route);
    if (!text) {
      localStorage.removeItem(key);
      return;
    }
    localStorage.setItem(key, JSON.stringify({
      text,
      updatedAt: Date.now()
    }));
  }

  function saveNow(editor = currentEditor, route = currentRouteKey) {
    if (!isEditable(editor)) return;
    writeDraft(editorText(editor), route);
  }

  function scheduleSave(editor) {
    currentEditor = editor;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveNow(editor), SAVE_DELAY_MS);
  }

  function bindEditor(editor) {
    if (!isEditable(editor)) return;
    if (editor.dataset.marinaMuseDraftBound === '1') {
      currentEditor = editor;
      return;
    }
    editor.dataset.marinaMuseDraftBound = '1';
    currentEditor = editor;

    editor.addEventListener('input', () => scheduleSave(editor), true);
    editor.addEventListener('blur', () => saveNow(editor), true);
  }

  function restoreIfPossible() {
    const editor = findComposer();
    if (!editor) return false;
    bindEditor(editor);

    // Never overwrite something the user already typed after page load.
    if (editorText(editor).trim()) return true;

    const draft = readDraft();
    if (!draft) return true;

    setEditorText(editor, draft);
    return true;
  }

  function beginRestoreLoop() {
    clearInterval(restoreTimer);
    restoreStartedAt = Date.now();
    restoreIfPossible();
    restoreTimer = setInterval(() => {
      if (restoreIfPossible() || Date.now() - restoreStartedAt > RESTORE_MAX_MS) {
        clearInterval(restoreTimer);
        restoreTimer = null;
      }
    }, RESTORE_RETRY_MS);
  }

  function routeChanged() {
    const next = routeKey();
    if (next === currentRouteKey) return;

    // Save the old conversation before switching keys.
    clearTimeout(saveTimer);
    saveNow(currentEditor, currentRouteKey);

    currentRouteKey = next;
    currentEditor = null;
    beginRestoreLoop();
  }

  function patchHistory() {
    for (const method of ['pushState', 'replaceState']) {
      const original = history[method];
      if (typeof original !== 'function') continue;
      history[method] = function(...args) {
        clearTimeout(saveTimer);
        saveNow(currentEditor, currentRouteKey);
        const result = original.apply(this, args);
        queueMicrotask(routeChanged);
        return result;
      };
    }
    addEventListener('popstate', () => queueMicrotask(routeChanged));
    addEventListener('hashchange', () => queueMicrotask(routeChanged));
  }

  function observeComposer() {
    const observer = new MutationObserver(() => {
      const editor = findComposer();
      if (editor) bindEditor(editor);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  addEventListener('pagehide', () => {
    clearTimeout(saveTimer);
    saveNow();
  });
  addEventListener('beforeunload', () => {
    clearTimeout(saveTimer);
    saveNow();
  });

  cleanupOldDrafts();
  patchHistory();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      observeComposer();
      beginRestoreLoop();
    }, { once: true });
  } else {
    observeComposer();
    beginRestoreLoop();
  }
})();
