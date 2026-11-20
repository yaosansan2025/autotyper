const textInput = document.querySelector('#text');
const count = document.querySelector('#count');
const speedInput = document.querySelector('#speed');
const speedValue = document.querySelector('#speed-value');
const typosInput = document.querySelector('#typos');
const startButton = document.querySelector('#start');
const stopButton = document.querySelector('#stop');
const status = document.querySelector('#status');
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

let tabId;
let documentMode;
let state;
let ready = false;
let busy = false;
let error = '';

function options() {
  return { speed: Number(speedInput.value), typos: typosInput.checked };
}

function render() {
  const typing = state?.phase === 'typing';
  const selecting = state?.phase === 'selecting';
  textInput.disabled = typing || selecting;
  startButton.disabled = !ready || busy || typing || !textInput.value;
  let startLabel = '选择位置并开始 ';
  if (selecting) startLabel = '返回网页选择位置 ';
  if (documentMode) startLabel = '从文档光标开始 ';
  startButton.firstChild.nodeValue = startLabel;
  stopButton.hidden = !typing && !selecting;
  stopButton.disabled = busy;

  status.dataset.error = Boolean(error || state?.phase === 'error');
  const instructions = documentMode
    ? '请先点击文档正文放置光标，再打开此面板开始。'
    : '点击网页上的输入框即可开始，按 Esc 停止。';
  const message = error || state?.message || instructions;
  if (status.textContent !== message) status.textContent = message;
}

function showCount() {
  let length = 0;
  for (const _ of segmenter.segment(textInput.value)) length++;
  count.textContent = `${length} 字`;
}

function showSpeed() {
  const speed = speedInput.value;
  speedValue.value = `${speed} 字/秒`;
  speedInput.setAttribute('aria-valuetext', speedValue.value);
  speedInput.style.setProperty('--fill', `${(speed - 1) / 24 * 100}%`);
}

async function send(command, details = {}) {
  if (tabId === undefined) return;
  return chrome.tabs.sendMessage(tabId, { channel: 'auto-typing', command, ...details }, { frameId: 0 });
}

async function refresh() {
  if (busy) return;
  const nextState = await send('status').catch(() => undefined);
  if (busy) return;
  state = nextState;
  render();
}

textInput.addEventListener('input', () => {
  showCount();
  render();
  void chrome.storage.session.set({ draft: textInput.value }).catch(() => {});
});

function changeOptions() {
  showSpeed();
  const settings = options();
  void chrome.storage.local.set(settings).catch(() => {});
  if (state?.phase === 'typing' || state?.phase === 'selecting') {
    void send('options', { settings }).catch(() => {});
  }
}

speedInput.addEventListener('input', changeOptions);
typosInput.addEventListener('change', changeOptions);

startButton.addEventListener('click', async () => {
  if (state?.phase === 'selecting') {
    window.close();
    return;
  }
  busy = true;
  error = '';
  render();
  try {
    if (tabId === undefined) throw new Error('No active tab');
    await chrome.scripting.executeScript({ target: { tabId }, files: ['document-mode.js', 'typing.js'] });
    const text = textInput.value;
    const settings = options();
    await chrome.storage.session.set({ draft: text });
    state = await send(documentMode ? 'document' : 'select', { text, settings });
    window.close();
  } catch {
    error = '当前标签页无法启动自动打字，请打开一个普通网页后重试。';
  } finally {
    busy = false;
    render();
  }
});

stopButton.addEventListener('click', async () => {
  busy = true;
  render();
  try {
    state = await send('stop');
  } catch {
    state = undefined;
  } finally {
    busy = false;
    render();
  }
});

async function initialize() {
  try {
    const [tabs, preferences, { draft }] = await Promise.all([
      chrome.tabs.query({ active: true, currentWindow: true }),
      chrome.storage.local.get({ speed: 7, typos: true }),
      chrome.storage.session.get({ draft: '' }),
    ]);
    tabId = tabs[0]?.id;
    documentMode = documentModeForUrl(tabs[0]?.url);
    textInput.value = draft;
    speedInput.value = preferences.speed;
    typosInput.checked = preferences.typos;
    showCount();
    showSpeed();
    ready = true;
    await refresh();
    setInterval(refresh, 350);
  } catch {
    error = '无法读取扩展设置，请重新打开控制面板。';
    render();
  }
}

void initialize();
