(() => {
  if (globalThis.autoTypingLoaded) return;
  globalThis.autoTypingLoaded = true;

  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const textInputTypes = new Set(['text', 'search', 'url', 'tel', 'email']);
  const keyboardRows = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
  let state = { phase: 'idle' };
  let current;

  function readSettings(settings) {
    return {
      speed: Math.min(25, Math.max(1, Number(settings.speed) || 7)),
      typos: Boolean(settings.typos),
    };
  }

  function makeOverlay() {
    const host = document.createElement('auto-typing-controls');
    host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
    const shadow = host.attachShadow({ mode: 'closed' });
    const styles = new CSSStyleSheet();
    styles.replaceSync(`
      .outline {
        position: fixed;
        border-radius: 4px;
        outline: 2px solid #167450;
        outline-offset: 2px;
        box-shadow: 0 0 0 5px #a7e8cb;
      }
      .bar {
        position: fixed;
        display: flex;
        align-items: center;
        gap: 12px;
        left: 50%;
        bottom: 16px;
        transform: translateX(-50%);
        width: max-content;
        max-width: calc(100vw - 24px);
        box-sizing: border-box;
        border: 1px solid #c5e6d6;
        border-radius: 10px;
        padding: 7px 8px 7px 12px;
        background: #115342;
        color: #fff;
        box-shadow: 0 4px 16px #0003;
        font: 14px/1.5 system-ui, sans-serif;
      }
      button {
        pointer-events: auto;
        padding: 5px 10px;
        border: 1px solid #a7e8cb;
        border-radius: 6px;
        background: #fff;
        color: #115342;
        font: inherit;
        font-weight: 700;
        cursor: pointer;
      }
    `);
    shadow.adoptedStyleSheets = [styles];
    const outline = document.createElement('div');
    outline.className = 'outline';
    outline.hidden = true;
    const bar = document.createElement('div');
    bar.className = 'bar';
    const message = document.createElement('span');
    const stopButton = document.createElement('button');
    stopButton.type = 'button';
    stopButton.textContent = '停止';
    stopButton.addEventListener('pointerdown', event => event.preventDefault());
    stopButton.addEventListener('click', () => stop());
    bar.append(message, stopButton);
    shadow.append(outline, bar);
    document.documentElement.append(host);
    return { host, outline, message };
  }

  function publish(session, phase, message) {
    state = { phase, message };
    if (session.overlay.message.textContent !== message) session.overlay.message.textContent = message;
  }

  function editableTarget(event) {
    const hit = event.composedPath().find(node => node instanceof HTMLElement);
    if (hit instanceof HTMLInputElement || hit instanceof HTMLTextAreaElement) {
      const supported = hit instanceof HTMLTextAreaElement || textInputTypes.has(hit.type);
      return supported && !hit.matches(':disabled, [readonly]') ? hit : null;
    }
    if (!hit?.isContentEditable) return null;
    let target = hit;
    while (target.parentElement?.isContentEditable) target = target.parentElement;
    return target;
  }

  function activeTarget(target) {
    if (!target.isConnected) return false;
    const active = target.getRootNode().activeElement;
    return target.contains(active);
  }

  function editableSelection(target) {
    const selection = target.getRootNode().getSelection();
    if (selection?.anchorNode && target.contains(selection.anchorNode) && target.contains(selection.focusNode)) {
      return selection;
    }
    return null;
  }

  function edit(target, command, text = null) {
    if (!activeTarget(target)) return false;
    if (target.isContentEditable && !editableSelection(target)) return false;
    let changed = false;
    const onInput = () => { changed = true; };
    target.addEventListener('input', onInput);
    try {
      // Chrome's editing commands respect the caret and produce native input/undo events.
      document.execCommand(command, false, text);
    } finally {
      target.removeEventListener('input', onInput);
    }
    return changed;
  }

  function fitsField(target, character) {
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return true;
    const { maxLength, value, selectionStart, selectionEnd } = target;
    if (maxLength < 0 || selectionStart === null) return true;
    return value.length - (selectionEnd - selectionStart) + character.length <= maxLength;
  }

  function captureCaret(target) {
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      const { value, selectionStart, selectionEnd } = target;
      if (selectionStart === null || selectionStart !== selectionEnd) return null;
      return () => target.value === value && target.selectionStart === selectionStart
        && target.selectionEnd === selectionEnd;
    }
    const selection = editableSelection(target);
    if (!selection?.isCollapsed) return null;
    const { anchorNode, anchorOffset } = selection;
    const text = target.textContent;
    return () => {
      const actual = editableSelection(target);
      return actual?.isCollapsed && actual.anchorNode === anchorNode && actual.anchorOffset === anchorOffset
        && target.textContent === text;
    };
  }

  function typoFor(character) {
    const lower = character.toLowerCase();
    const row = keyboardRows.find(keys => keys.includes(lower));
    if (row) {
      const index = row.indexOf(lower);
      const neighbors = row.slice(Math.max(0, index - 1), index) + row.slice(index + 1, index + 2);
      const typo = neighbors[Math.floor(Math.random() * neighbors.length)];
      return lower === character ? typo : typo.toUpperCase();
    }
    if (/^\p{Script=Han}$/u.test(character)) {
      const alternatives = '的一了是在有和'.replace(character, '');
      return alternatives[Math.floor(Math.random() * alternatives.length)];
    }
    return null;
  }

  function fixTypo(session) {
    const caretMatches = session.mistake;
    session.mistake = null;
    return !caretMatches || (caretMatches() && edit(session.target, 'delete'));
  }

  function finish(session, phase, message) {
    if (current !== session) return;
    current = undefined;
    session.controller.abort();
    try {
      if (!fixTypo(session)) message += ' 请检查最后一个字。';
    } finally {
      session.overlay.host.remove();
      state = { phase, message };
    }
  }

  function stop() {
    if (!current) return;
    finish(current, 'stopped', current.target ? '已停止打字。' : '已取消选择位置。');
  }

  function delay(ms, signal) {
    if (signal.aborted) return Promise.resolve();
    return new Promise(resolve => {
      function end() {
        clearTimeout(timer);
        signal.removeEventListener('abort', end);
        resolve();
      }
      const timer = setTimeout(end, ms);
      signal.addEventListener('abort', end, { once: true });
    });
  }

  async function typeText(session) {
    const { target, characters, controller: { signal } } = session;
    const showProgress = count => publish(session, 'typing', `打字中 · ${count} / ${characters.length} 字`);
    showProgress(0);
    await delay(120, signal);
    let count = 0;
    for (const character of characters) {
      if (signal.aborted) return;
      if (!activeTarget(target)) {
        stop();
        return;
      }
      if (!fitsField(target, character)) {
        finish(session, 'error', '已达到输入框的字数限制。');
        return;
      }

      const typo = session.settings.typos && Math.random() < 0.15 && captureCaret(target) && typoFor(character);
      if (typo && edit(target, 'insertText', typo) && !signal.aborted) {
        session.mistake = captureCaret(target);
        await delay(Math.max(110, 900 / session.settings.speed), signal);
        if (signal.aborted) return;
        if (!session.mistake || !fixTypo(session)) {
          finish(session, 'error', '网页没有接受退格修正，请检查最后一个字。');
          return;
        }
        await delay(Math.max(55, 450 / session.settings.speed), signal);
      }
      if (signal.aborted) return;
      if (!edit(target, 'insertText', character)) {
        finish(session, 'error', '网页没有接受下一字，请检查输入框和字数限制。');
        return;
      }
      if (signal.aborted) return;
      count++;
      showProgress(count);
      if (count < characters.length) {
        await delay((750 + Math.random() * 500) / session.settings.speed, signal);
      }
    }
    finish(session, 'done', `打字完成 · 共 ${characters.length} 字。`);
  }

  function selectLocation(text, settings) {
    if (current?.target || !text) return;
    stop();
    const controller = new AbortController();
    const { signal } = controller;
    const overlay = makeOverlay();
    const session = { settings: readSettings(settings), controller, overlay };
    current = session;
    publish(session, 'selecting', '点击要打字的输入框 · Esc 取消');

    const selectionController = new AbortController();
    const selectionEvents = { capture: true, signal: selectionController.signal };
    signal.addEventListener('abort', () => selectionController.abort(), { once: true });
    const events = { capture: true, signal };
    const inOverlay = event => event.composedPath().includes(overlay.host);

    function choose(event) {
      if (!event.isTrusted || inOverlay(event)) return;
      const target = editableTarget(event);
      if (event.type === 'keydown' && (event.key !== 'Enter' || !target || event.isComposing)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!target) {
        publish(session, 'selecting', '请选择可编辑的文本框 · Esc 取消');
        return;
      }
      if (target instanceof HTMLInputElement && /[\r\n]/.test(text)) {
        publish(session, 'selecting', '这段文字含有换行，请选择多行文本框。');
        return;
      }
      if (!activeTarget(target)) target.focus({ preventScroll: true });
      selectionController.abort();
      overlay.outline.hidden = true;
      session.target = target;
      session.characters = Array.from(segmenter.segment(text), item => item.segment);

      const stopOnInput = inputEvent => {
        if (inputEvent.isTrusted && !inOverlay(inputEvent)) stop();
      };
      window.addEventListener('pointerdown', stopOnInput, events);
      window.addEventListener('keydown', stopOnInput, events);
      void typeText(session).catch(() => finish(session, 'error', '网页输入已中断。'));
    }

    window.addEventListener('pointermove', event => {
      const target = editableTarget(event);
      overlay.outline.hidden = !target;
      if (target) {
        const { top, left, width, height } = target.getBoundingClientRect();
        Object.assign(overlay.outline.style, {
          top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px`,
        });
      }
    }, selectionEvents);
    window.addEventListener('scroll', () => { overlay.outline.hidden = true; }, selectionEvents);
    window.addEventListener('click', choose, selectionEvents);
    window.addEventListener('keydown', choose, selectionEvents);
    window.addEventListener('keydown', event => {
      if (!event.isTrusted || event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      stop();
    }, events);
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || message?.channel !== 'auto-typing') return;
    if (message.command === 'select') selectLocation(message.text, message.settings);
    if (message.command === 'options' && current) current.settings = readSettings(message.settings);
    if (message.command === 'stop') stop();
    respond(state);
  });
})();
