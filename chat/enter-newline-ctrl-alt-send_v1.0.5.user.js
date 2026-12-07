// ==UserScript==
// @name         チャット Enter改行・Ctrl+Alt+Enter送信 (ChatGPT / Gemini / Muse)
// @namespace    https://chatgpt.com/userscripts/
// @version      1.0.5
// @description  ChatGPT・Gemini・Muse・Zetaのチャット入力でEnterを改行、Ctrl+Alt+Enterを送信に統一します。
// @match        https://chatgpt.com/*
// @match        https://www.chatgpt.com/*
// @match        https://chat.openai.com/*
// @match        https://gemini.google.com/*
// @match        https://muse.ai/*
// @match        https://*.muse.ai/*
// @match        https://zeta-ai.io/*
// @match        https://www.zeta-ai.io/*
// @match        https://*.zeta-ai.io/*
// @updateURL    https://raw.githubusercontent.com/dearlylovedxxx-afk/marina-script-misc/main/chat/enter-newline-ctrl-shift-send.user.js
// @downloadURL  https://raw.githubusercontent.com/dearlylovedxxx-afk/marina-script-misc/main/chat/enter-newline-ctrl-shift-send.user.js
// @run-at       document-start
// @noframes
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  // IMPORTANT: Keep @name and @namespace stable. Userscript managers use
  // them as the script identity; changing either turns an update into a
  // separate installation. Supported sites belong in @match/description.

  const host = location.hostname.toLowerCase();
  const SITE =
    host === 'chatgpt.com' || host === 'www.chatgpt.com' || host === 'chat.openai.com'
      ? 'chatgpt'
      : host === 'gemini.google.com'
        ? 'gemini'
        : host === 'muse.ai' || host.endsWith('.muse.ai')
          ? 'muse'
          : host === 'zeta-ai.io' || host.endsWith('.zeta-ai.io')
            ? 'zeta'
            : '';

  if (!SITE) return;

  const EDITABLE_SELECTOR = [
    'textarea',
    '[contenteditable="true"]',
    '[contenteditable="plaintext-only"]',
    '[role="textbox"][contenteditable]'
  ].join(',');

  const SEND_WORDS = /(?:^|\b)(?:send|submit)(?:\b|$)|送信|メッセージを送信|プロンプトを送信/i;
  const BLOCK_WORDS = /stop|cancel|voice|mic|microphone|attach|upload|image|tool|停止|中止|キャンセル|音声|マイク|添付|アップロード/i;

  function eventEditable(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    for (const node of path) {
      if (!(node instanceof Element)) continue;
      if (node.matches?.(EDITABLE_SELECTOR)) return node;
      const found = node.closest?.(EDITABLE_SELECTOR);
      if (found) return found;
    }
    return null;
  }

  function enabledEditable(editor) {
    if (!editor) return false;
    if (editor instanceof HTMLTextAreaElement) return !editor.disabled && !editor.readOnly;
    return editor.isContentEditable || editor.getAttribute('contenteditable') === 'plaintext-only';
  }

  function buttonText(button) {
    return [
      button.getAttribute?.('aria-label'),
      button.getAttribute?.('title'),
      button.getAttribute?.('data-testid'),
      button.getAttribute?.('name'),
      button.textContent
    ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  function usableButton(button) {
    if (!(button instanceof HTMLElement)) return false;
    if (button.matches(':disabled,[aria-disabled="true"]')) return false;
    const text = buttonText(button);
    if (BLOCK_WORDS.test(text)) return false;
    try {
      const style = getComputedStyle(button);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      if (!button.getClientRects().length) return false;
    } catch {}
    return true;
  }

  function sendScore(button) {
    const text = buttonText(button);
    let score = 0;
    if (SEND_WORDS.test(text)) score += 100;
    if (/send-button|send_button|submit-button|submit_button/i.test(text)) score += 60;
    if (button.getAttribute('type') === 'submit') score += 25;
    if (button.matches('[data-testid*="send" i],[aria-label*="send" i],[title*="send" i]')) score += 40;
    if (button.matches('[aria-label*="送信"],[title*="送信"]')) score += 40;
    return score;
  }

  function findSendButtonIn(scope) {
    if (!scope?.querySelectorAll) return null;
    const buttons = [...scope.querySelectorAll('button,[role="button"],input[type="submit"]')]
      .filter(usableButton)
      .map(button => ({ button, score: sendScore(button) }))
      .filter(row => row.score > 0)
      .sort((a, b) => b.score - a.score);
    return buttons[0]?.button || null;
  }

  function nearbySendButton(editor) {
    const directSelectors = SITE === 'chatgpt'
      ? [
          'button[data-testid="send-button"]',
          'button[data-testid*="send" i]',
          'button[aria-label*="Send" i]',
          'button[aria-label*="送信"]'
        ]
      : SITE === 'gemini'
        ? [
            'button[aria-label*="Send message" i]',
            'button[aria-label*="Send" i]',
            'button[aria-label*="送信"]',
            'button.send-button',
            'button[class*="send-button"]'
          ]
        : SITE === 'zeta'
          ? [
              '[data-sentry-component="ChatComposer"] button[aria-label*="Send" i]',
              '[data-sentry-component="ChatComposer"] button[aria-label*="送信"]',
              'button[aria-label*="Send" i]',
              'button[aria-label*="送信"]',
              'button[data-testid*="send" i]',
              'button[class*="send" i]',
              'button[type="submit"]'
            ]
          : [
              'button[aria-label*="Send" i]',
              'button[aria-label*="送信"]',
              'button[data-testid*="send" i]',
              'button[type="submit"]'
            ];

    let node = editor;
    for (let depth = 0; node && depth < 9; depth += 1, node = node.parentElement) {
      for (const selector of directSelectors) {
        const button = node.querySelector?.(selector);
        if (button && usableButton(button)) return button;
      }
      const scored = findSendButtonIn(node);
      if (scored) return scored;
      if (node.tagName === 'FORM') break;
    }

    const form = editor.closest?.('form');
    if (form) {
      const button = findSendButtonIn(form);
      if (button) return button;
    }
    return null;
  }

  function isLikelyComposer(editor) {
    if (!enabledEditable(editor)) return false;

    if (SITE === 'chatgpt') {
      if (editor.id === 'prompt-textarea') return true;
      if (editor.closest?.('[data-testid*="composer" i],form')) {
        if (nearbySendButton(editor)) return true;
      }
    }

    if (SITE === 'gemini') {
      if (editor.closest?.('rich-textarea,[class*="input-area" i],[class*="input_area" i]')) return true;
      if (nearbySendButton(editor)) return true;
    }

    if (SITE === 'muse') {
      if (editor.closest?.('form,[class*="composer" i],[class*="chat-input" i],[class*="chat_input" i],[data-testid*="composer" i]')) return true;
      if (nearbySendButton(editor)) return true;
    }

    if (SITE === 'zeta') {
      // Current Zeta Web uses an explicit ChatComposer component with
      // textarea[name="message"]. Prefer these stable sentry attributes over
      // generic Tailwind/class-name heuristics.
      if (editor.matches?.('textarea[name="message"]') &&
          editor.closest?.('[data-sentry-component="ChatComposer"]')) return true;
      if (editor.closest?.('[data-sentry-component="ChatComposer"]')) return true;
      if (nearbySendButton(editor)) return true;
    }

    return false;
  }

  function fireInput(editor, inputType = 'insertLineBreak') {
    try {
      editor.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        composed: true,
        inputType,
        data: null
      }));
    } catch {
      editor.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
  }

  function insertTextareaNewline(textarea) {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? start;
    textarea.setRangeText('\n', start, end, 'end');
    fireInput(textarea);
  }

  function placeCaretAtEnd(editor) {
    const selection = window.getSelection();
    if (!selection) return null;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    return range;
  }

  function insertContenteditableNewline(editor) {
    editor.focus();

    let selection = window.getSelection();
    let range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!range || !editor.contains(range.commonAncestorContainer)) {
      range = placeCaretAtEnd(editor);
      selection = window.getSelection();
    }

    try {
      if (document.execCommand?.('insertLineBreak', false, null)) return;
    } catch {}

    if (!selection || !range) return;
    range.deleteContents();
    const br = document.createElement('br');
    range.insertNode(br);
    range.setStartAfter(br);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    fireInput(editor);
  }

  function insertNewline(editor) {
    if (editor instanceof HTMLTextAreaElement) insertTextareaNewline(editor);
    else insertContenteditableNewline(editor);
  }

  function nativeEnterFallback(editor) {
    const down = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      composed: true
    });
    editor.dispatchEvent(down);
    const up = new KeyboardEvent('keyup', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      composed: true
    });
    editor.dispatchEvent(up);
  }

  function send(editor) {
    if (SITE === 'zeta' &&
        editor.matches?.('textarea[name="message"]') &&
        editor.closest?.('[data-sentry-component="ChatComposer"]')) {
      // Zeta already owns Enter-to-send on this textarea. Re-dispatch an
      // unmodified synthetic Enter after our trusted Ctrl+Alt+Enter is stopped,
      // so Zeta's own React handler performs the send.
      nativeEnterFallback(editor);
      return true;
    }

    const button = nearbySendButton(editor);
    if (button) {
      button.click();
      return true;
    }

    const form = editor.closest?.('form');
    if (form && typeof form.requestSubmit === 'function') {
      try {
        form.requestSubmit();
        return true;
      } catch {}
    }

    nativeEnterFallback(editor);
    return true;
  }

  function onKeyDown(event) {
    if (!event.isTrusted) return;
    if (event.key !== 'Enter') return;
    if (event.isComposing || event.keyCode === 229) return;

    const editor = eventEditable(event);
    if (!isLikelyComposer(editor)) return;

    const shouldSend = event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    if (shouldSend) {
      if (!event.repeat) send(editor);
      return;
    }

    insertNewline(editor);
  }

  // Zeta registers high-level keyboard handlers. Listen on window capture so
  // plain Enter is stopped before Zeta's own document/React handlers can send.
  // Other supported sites also work correctly at this earlier phase.
  window.addEventListener('keydown', onKeyDown, true);

  if (SITE === 'zeta') {
    window.addEventListener('keypress', event => {
      if (!event.isTrusted || event.key !== 'Enter') return;
      if (event.isComposing || event.keyCode === 229) return;
      const editor = eventEditable(event);
      if (!isLikelyComposer(editor)) return;
      // All trusted Enter keypresses were already handled on keydown:
      // plain Enter became a newline, Ctrl+Alt+Enter initiated send.
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    }, true);
  }
})();
