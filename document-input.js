importScripts('document-mode.js');

const sessions = new Map();
const iframeOptions = {
  autoAttach: true,
  waitForDebuggerOnStart: false,
  flatten: true,
  filter: [{ type: 'iframe' }],
};

// Runs inside the editor's frame. Keep the selected element and the frame's
// input listeners together so changing focus cannot redirect later keystrokes.
function watchEditor(mode) {
  let page = document;
  const frames = [];
  if (mode === 'google' && !page.activeElement?.matches('iframe.docs-texteventtarget-iframe')) return null;
  while (page.activeElement?.tagName === 'IFRAME' && page.activeElement.contentDocument) {
    frames.push({ page, frame: page.activeElement });
    page = page.activeElement.contentDocument;
  }
  const target = page.activeElement;
  if (!page.hasFocus() || !target) return null;
  if (mode === 'google' && !frames.length) return null;
  if (mode === 'word') {
    const editable = target.editContext || target.isContentEditable
      || (target.tagName === 'TEXTAREA' && !target.readOnly && !target.disabled);
    if (!editable || target.closest('[role="toolbar"], [role="dialog"], [role="search"], [role="combobox"]')) {
      return null;
    }
  }

  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  let stopReason;
  let expectedText;
  let receivedText;
  function observeInput(event) {
    if (event.isTrusted && (event.data ?? event.text) === expectedText) receivedText = true;
  }
  for (const type of ['beforeinput', 'input', 'textInput']) page.addEventListener(type, observeInput, options);
  target.editContext?.addEventListener('textupdate', observeInput, options);
  for (const eventPage of [page, ...frames.map(item => item.page)]) {
    eventPage.addEventListener('pointerdown', event => {
      if (event.isTrusted && !event.composedPath().some(node => node.localName === 'auto-typing-controls')) {
        stopReason = 'pointer';
      }
    }, options);
    eventPage.addEventListener('keydown', event => {
      if (!event.isTrusted || event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        stopReason ||= 'escape';
      } else if (event.key !== 'Enter' && event.key !== 'Backspace') {
        stopReason ||= 'keyboard';
      }
    }, options);
  }

  return {
    status(cleanup, expected) {
      if (stopReason && !(cleanup && stopReason === 'escape')) return 'stopped';
      if (page.hidden || !target.isConnected || page.activeElement !== target) return 'stopped';
      if (frames.some(item => item.page.activeElement !== item.frame)) return 'stopped';
      if (target.disabled || target.readOnly || target.closest('[aria-readonly="true"]')) return 'stopped';
      if (!page.hasFocus()) return 'paused';
      expectedText = expected;
      receivedText = false;
      return 'ready';
    },
    received() { return receivedText; },
    close() { controller.abort(); },
  };
}

function command(target, method, params) {
  return chrome.debugger.sendCommand(target, method, params);
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const session = sessions.get(source.tabId);
  if (session?.mode !== 'word') return;
  if (method === 'Runtime.executionContextCreated') {
    const { context } = params;
    if (context.auxData?.isDefault && URL.canParse(context.origin) && isWordEditor(new URL(context.origin))) {
      session.contexts.push({ frame: source, uniqueContextId: context.uniqueId });
    }
  }
  if (method === 'Target.attachedToTarget') {
    const child = { tabId: source.tabId, sessionId: params.sessionId };
    const setup = discoverFrames(child).catch(() => {});
    session.pendingFrames.add(setup);
    void setup.then(() => session.pendingFrames.delete(setup));
  }
});

chrome.debugger.onDetach.addListener(source => {
  const session = sessions.get(source.tabId);
  if (session) session.attached = false;
});

async function openEditor(session) {
  await chrome.debugger.attach(session.tab, '1.3');
  session.attached = true;
  if (session.mode === 'word') {
    await discoverFrames(session.tab);
    while (session.pendingFrames.size) await Promise.all(session.pendingFrames);
  }
  const contexts = session.mode === 'google' ? [{ frame: session.tab }] : session.contexts;
  for (const { frame, uniqueContextId } of contexts) {
    const result = await command(frame, 'Runtime.evaluate', {
      expression: `(${watchEditor})(${JSON.stringify(session.mode)})`,
      uniqueContextId,
    }).catch(() => null);
    if (result?.result?.objectId) {
      session.watcher = { frame, objectId: result.result.objectId };
      return 'ok';
    }
  }
  return 'place-caret';
}

function discoverFrames(target) {
  return Promise.all([
    command(target, 'Runtime.enable'),
    command(target, 'Target.setAutoAttach', iframeOptions),
  ]);
}

async function editorStatus(session, cleanup = false, expected = null) {
  const { frame, objectId } = session.watcher;
  const { result } = await command(frame, 'Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: 'function (cleanup, expected) { return this.status(cleanup, expected); }',
    arguments: [{ value: cleanup }, { value: expected }],
    returnByValue: true,
  });
  return result.value;
}

async function pressKey(tab, key, windowsVirtualKeyCode) {
  const properties = { key, code: key, windowsVirtualKeyCode };
  if (key === 'Enter') {
    await command(tab, 'Input.dispatchKeyEvent', { ...properties, type: 'keyDown', text: '\r', unmodifiedText: '\r' });
  } else {
    await command(tab, 'Input.dispatchKeyEvent', { ...properties, type: 'rawKeyDown' });
  }
  await command(tab, 'Input.dispatchKeyEvent', { ...properties, type: 'keyUp' });
}

async function editDocument(session, action, text) {
  const ready = await editorStatus(session, false, action === 'mistake' ? text : null);
  if (ready === 'paused' && session.mode === 'word') {
    const { result } = await command(session.tab, 'Runtime.evaluate', { expression: 'document.hasFocus()' });
    if (result.value) return 'stopped';
  }
  if (ready !== 'ready') return ready;
  if (action === 'backspace') {
    await pressKey(session.tab, 'Backspace', 8);
    session.mistake = false;
  } else {
    if (text === '\n') await pressKey(session.tab, 'Enter', 13);
    else await command(session.tab, 'Input.insertText', { text });
    if (action === 'mistake') {
      const { frame, objectId } = session.watcher;
      const { result } = await command(frame, 'Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: 'function () { return this.received(); }',
        returnByValue: true,
      });
      if (!result.value) return 'unconfirmed';
      session.mistake = true;
    }
  }
  return 'ok';
}

async function closeEditor(session) {
  if (sessions.get(session.tab.tabId) !== session) return 'ok';
  let restored = !session.mistake;
  if (session.attached) {
    if (session.watcher) {
      if (session.mistake && await editorStatus(session, true).catch(() => '') === 'ready') {
        restored = await pressKey(session.tab, 'Backspace', 8).then(() => true, () => false);
      }
      const { frame, objectId } = session.watcher;
      await command(frame, 'Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: 'function () { this.close(); }',
      }).catch(() => {});
    }
    await chrome.debugger.detach(session.tab).catch(() => {});
  }
  sessions.delete(session.tab.tabId);
  return restored ? 'ok' : 'check-typo';
}

chrome.runtime.onConnect.addListener(port => {
  const { sender } = port;
  if (port.name !== 'document-typing' || sender?.id !== chrome.runtime.id || sender.frameId !== 0) return;
  const tabId = sender.tab?.id;
  const mode = documentModeForUrl(sender.url);
  if (tabId === undefined || !mode || sessions.has(tabId)) {
    port.disconnect();
    return;
  }

  const session = { tab: { tabId }, mode, contexts: [], pendingFrames: new Set() };
  sessions.set(tabId, session);
  let connected = true;
  let pending = Promise.resolve();
  port.onDisconnect.addListener(() => {
    connected = false;
    void pending.then(() => closeEditor(session));
  });
  port.onMessage.addListener(({ id, action, text }) => {
    pending = pending.then(async () => {
      if (!connected) return;
      let result = 'error';
      try {
        if (action === 'open' && !session.attached) result = await openEditor(session);
        if (action === 'close') result = await closeEditor(session);
        if (session.attached && session.watcher && (
          action === 'backspace'
          || (['insert', 'mistake'].includes(action) && typeof text === 'string' && text.length)
        )) result = await editDocument(session, action, text);
      } catch {
        result = 'error';
      }
      if (connected) port.postMessage({ id, result });
    }).catch(() => {});
  });
});
