/**
 * session_bridge.js
 *
 * Gemini Web (https://gemini.google.com/app) のセッション WebView 内で実行される DOM 調査・操作スクリプト。
 * Phase 0 / Phase 2 実測（M1〜M5）に基づき、Gemini Web の DOM セレクタとリモート処理を本ファイルへ集約する。
 *
 * 通信方式: Document Title Bridge (即時通信 + チャンク分割ハンドシェイク Pull)
 */

window.__GEMINI_STORE__ = window.__GEMINI_STORE__ || {};
window.__GEMINI_CACHED_LIMIT__ = window.__GEMINI_CACHED_LIMIT__ || null;
window.__GEMINI_SESSION_VISIBLE__ = window.__GEMINI_SESSION_VISIBLE__ || false;
window.__GEMINI_FETCHING_LIMIT__ = window.__GEMINI_FETCHING_LIMIT__ || false;
window.__GEMINI_LAST_SENT_AT__ = window.__GEMINI_LAST_SENT_AT__ || 0;

/**
 * Gemini Web 用多重化セレクタ定義（M1〜M5 実測確定値 + 英語 UI フォールバック）
 */
const SELECTORS = {
  messageItems: [
    'user-query, model-response'
  ],
  chatInput: [
    'div.ql-editor[role="textbox"]:not(.ql-clipboard)',
    'rich-textarea [contenteditable="true"][role="textbox"]:not(.ql-clipboard)',
    '[role="textbox"][contenteditable="true"]:not(.ql-clipboard)'
  ],
  sendButton: [
    'button[aria-label="プロンプトを送信"]:not([disabled])',
    'button[aria-label="Send message"]:not([disabled])',
    'button[aria-label*="プロンプトを送信"]:not([disabled])',
    'button[aria-label*="Send" i]:not([disabled])',
    'button.send-button:not([disabled])'
  ],
  stopButton: [
    'button[aria-label="回答を停止"]',
    'button[aria-label*="停止"]',
    'button[aria-label*="Stop" i]'
  ],
  modelSelector: [
    'button[data-test-id="bard-mode-menu-button"]',
    'button[aria-label*="モード選択ツール"]',
    'button[aria-label*="mode" i]',
    'button[aria-label*="model" i]'
  ],
  thinkingIndicators: [
    '.thinking-dots-animation',
    'thinking-overlay[aria-busy="true"]',
    'model-thoughts[aria-busy="true"]'
  ],
  toolIndicators: [
    '[class*="tool-call" i]',
    '[class*="tool-execution" i]',
    'code-execution[aria-busy="true"]',
    '[data-test-id*="tool-execution" i]',
    '[data-test-id*="canvas-loading" i]'
  ],
  loggedOutLinks: [
    'a[data-test-id="sidenav-error-action-link"]'
  ]
};

function queryFirst(candidates, root = document) {
  for (const sel of candidates) {
    try {
      const el = root.querySelector(sel);
      if (el) return { el, selector: sel };
    } catch (_) {}
  }
  return { el: null, selector: null };
}

function queryAllFirst(candidates, root = document) {
  for (const sel of candidates) {
    try {
      const list = Array.from(root.querySelectorAll(sel));
      if (list.length > 0) return { list, selector: sel };
    } catch (_) {}
  }
  return { list: [], selector: null };
}

function isElementVisible(el) {
  if (!el) return false;
  let curr = el;
  while (curr && curr.nodeType === 1) {
    if (curr.hidden) return false;
    if (curr.getAttribute && curr.getAttribute('aria-hidden') === 'true') return false;
    if (curr.style && (curr.style.display === 'none' || curr.style.visibility === 'hidden')) return false;
    const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(curr) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
    if (curr === document.body) break;
    curr = curr.parentElement;
  }
  // 実ブラウザ（WebView2 等）でレイアウトが計算されている場合は 0x0 要素を不可視扱いする
  if (
    typeof el.getBoundingClientRect === 'function' &&
    document.body &&
    typeof document.body.getBoundingClientRect === 'function'
  ) {
    const bodyRect = document.body.getBoundingClientRect();
    if (bodyRect.width > 0 || bodyRect.height > 0) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
    }
  }
  return true;
}

function hasOpenDialog() {
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]'));
  return dialogs.some(isElementVisible);
}

function isInsideChatContent(el) {
  return !!el && !!el.closest('user-query, model-response, message-content, div.ql-editor, rich-textarea, textarea');
}

function isStopButtonElement(btn) {
  if (!btn) return false;
  const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''}`.trim();
  if (!label) return false;
  return /停止/.test(label) || /(?:^|[\s_-])stop(?:$|[\s_-])/i.test(label);
}

/**
 * 回答生成中の停止ボタンが有効・可視状態で存在するか検出する (M1 実測: aria-label="回答を停止")
 */
function findActiveStopButton() {
  for (const sel of SELECTORS.stopButton) {
    try {
      const candidates = document.querySelectorAll(sel);
      for (const btn of candidates) {
        if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
        if (!isElementVisible(btn)) continue;
        if (isStopButtonElement(btn)) return btn;
      }
    } catch (_) {}
  }
  const buttons = document.querySelectorAll('button[aria-label], button[title]');
  for (const btn of buttons) {
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
    if (!isElementVisible(btn)) continue;
    if (isStopButtonElement(btn)) return btn;
  }
  return null;
}

/**
 * 思考中インジケータ（M2 実測: .thinking-dots-animation, .processing-state-visible, 可視 thinking-overlay 等）
 */
function isThinkingActive() {
  for (const sel of SELECTORS.thinkingIndicators) {
    try {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (isElementVisible(node)) return true;
      }
    } catch (_) {}
  }
  return false;
}

/**
 * ツール実行インジケータ（Canvas / コード実行 / 外部ツール実行中）
 */
function isToolExecutionActive() {
  for (const sel of SELECTORS.toolIndicators) {
    try {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (isElementVisible(node)) return true;
      }
    } catch (_) {}
  }
  return false;
}

/**
 * 現在選択中の Gemini モデル名を取得する（M5 実測: button[data-test-id="bard-mode-menu-button"]）
 * 日本語 UI 前提＋英語フォールバック
 */
function extractModelName() {
  try {
    const { el } = queryFirst(SELECTORS.modelSelector);
    if (!el) return null;

    // 1. aria-label 内の明示表記（例: "モード選択ツールを開く（現在のモデル: Neon）"）
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (aria) {
      const jpMatch = aria.match(/現在のモデル\s*[:：]\s*([^）)]+)/);
      if (jpMatch && jpMatch[1] && jpMatch[1].trim()) {
        return jpMatch[1].trim();
      }
      const enMatch = aria.match(/current\s+(?:model|mode)\s*[:：]\s*([^）)]+)/i);
      if (enMatch && enMatch[1] && enMatch[1].trim()) {
        return enMatch[1].trim();
      }
    }

    // 2. ボタン自身の表示テキスト（例: "Neon", "Pro", "Thinking", "自動モード"）
    const clone = el.cloneNode(true);
    clone.querySelectorAll('mat-icon, svg, .cdk-visually-hidden, .sr-only').forEach((n) => n.remove());
    const text = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    if (text && text.length <= 40) {
      return text;
    }
  } catch (_) {}
  return null;
}

/**
 * セッション状態判定（M5 実測: 未ログインでも div.ql-editor は存在するため、ログイン導線で判定）
 * @returns {'logged_out' | 'generating' | 'ready'}
 */
function detectSessionState() {
  try {
    const host = (typeof window !== 'undefined' && window.location && window.location.hostname || '').toLowerCase();
    if (host === 'accounts.google.com') {
      return 'logged_out';
    }

    // 1. サイドバーの未ログイン専用エラーリンク
    for (const sel of SELECTORS.loggedOutLinks) {
      const el = document.querySelector(sel);
      if (el && isElementVisible(el)) {
        return 'logged_out';
      }
    }

    // 2. ヘッダー・サイドバーの可視「ログイン」「Sign in」ボタン／リンク（チャット本文内は除外）
    const authControls = document.querySelectorAll('button, a');
    for (const el of authControls) {
      if (isInsideChatContent(el)) continue;
      if (!isElementVisible(el)) continue;
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (/^(?:ログイン|サインイン|sign\s*in|log\s*in)$/i.test(text)) {
        return 'logged_out';
      }
    }

    // 3. 生成中判定
    if (findActiveStopButton() || isThinkingActive() || isToolExecutionActive()) {
      return 'generating';
    }

    // 4. 入力欄が存在すれば待機状態
    const { el: inputEl } = queryFirst(SELECTORS.chatInput);
    if (inputEl) {
      return 'ready';
    }

    // 入力欄がなく読み込み完了していればセッション切れ扱い
    if (document.readyState === 'complete') {
      return 'logged_out';
    }
  } catch (_) {}
  return 'ready';
}

/**
 * Quill エディタ (div.ql-editor) の現在テキストを改行保持で読み取る
 */
function readEditorText(editor) {
  if (!editor) return '';
  if ('value' in editor && typeof editor.value === 'string') {
    return editor.value;
  }
  const paragraphs = Array.from(editor.querySelectorAll(':scope > p'));
  if (paragraphs.length > 0) {
    return paragraphs.map((p) => (p.textContent || '').replace(/\u200B/g, '')).join('\n');
  }
  if (typeof editor.innerText === 'string' && editor.innerText.length > 0) {
    return editor.innerText.replace(/\r\n/g, '\n');
  }
  return (editor.textContent || '').replace(/\r\n/g, '\n');
}

/**
 * テキストがエディタへ崩れず反映されたか検証する (M4: 長文・改行・コードブロック保護)
 */
function isInjectedTextPreserved(editor, expectedText) {
  const actual = readEditorText(editor);
  const normExpected = expectedText.replace(/\r\n/g, '\n');
  const normActual = actual.replace(/\r\n/g, '\n');
  if (!normActual.trim()) return false;
  if (normActual === normExpected || normActual.trim() === normExpected.trim()) return true;

  const expectedNewlines = (normExpected.match(/\n/g) || []).length;
  const actualNewlines = (normActual.match(/\n/g) || []).length;
  if (expectedNewlines > 0 && actualNewlines < Math.floor(expectedNewlines * 0.8)) {
    return false;
  }
  return normActual.trim().length >= Math.floor(normExpected.trim().length * 0.9);
}

/**
 * キャレットをエディタ内へ維持したまま選択・クリアする（Quill の Selection を壊さないため removeChild は使わない）
 */
function focusAndSelectEditorContent(editor) {
  try {
    if (typeof editor.focus === 'function') {
      editor.focus({ preventScroll: true });
    }
    if (typeof window.getSelection === 'function' && typeof document.createRange === 'function') {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  } catch (_) {}
}

/**
 * Trusted Types 安全なエディタ内容クリア（Tier 3 DOM 直接構築時のみノードを除去）
 */
function clearEditorContent(editor, removeNodes = false) {
  focusAndSelectEditorContent(editor);
  try {
    if (readEditorText(editor).length > 0 && typeof document.execCommand === 'function') {
      document.execCommand('delete', false, null);
    }
  } catch (_) {}
  if (removeNodes) {
    while (editor.firstChild) {
      editor.removeChild(editor.firstChild);
    }
  }
}

/**
 * Quill エディタへ長文＋改行＋コードブロックを安全に注入する（非同期検証付き 3 段フォールバック）
 * 1) execCommand('insertText') ＋ 30ms 待機後の反映検証（Quill の非同期 DOM 更新を考慮）
 * 2) ClipboardEvent('paste') + DataTransfer('text/plain') 合成 ＋ 60ms 待機後の反映検証（二重入力防止）
 * 3) Trusted Types 安全な <p> ノード構築 ＋ input イベント発火（jsdom / 最終フォールバック）
 */
async function injectTextIntoGeminiEditor(editor, text) {
  const normalized = text.replace(/\r\n/g, '\n');

  // Tier 1: execCommand('insertText') — キャレットを維持したまま実行
  clearEditorContent(editor, false);
  focusAndSelectEditorContent(editor);
  let inserted = false;
  try {
    if (typeof document.execCommand === 'function') {
      inserted = document.execCommand('insertText', false, normalized);
    }
  } catch (_) {
    inserted = false;
  }
  if (inserted) {
    await new Promise((r) => setTimeout(r, 30));
  }
  if (isInjectedTextPreserved(editor, normalized)) {
    return 'execCommand';
  }

  // Tier 2: ClipboardEvent('paste') 合成 — Quill の非同期 paste 反映を待ってから判定（二重入力防止）
  clearEditorContent(editor, false);
  focusAndSelectEditorContent(editor);
  let dispatchedPaste = false;
  try {
    if (typeof DataTransfer === 'function' && typeof ClipboardEvent === 'function') {
      const dt = new DataTransfer();
      dt.setData('text/plain', normalized);
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      });
      editor.dispatchEvent(pasteEvent);
      dispatchedPaste = true;
    }
  } catch (_) {}
  if (dispatchedPaste) {
    await new Promise((r) => setTimeout(r, 60));
  }
  if (isInjectedTextPreserved(editor, normalized)) {
    return 'paste';
  }

  // Tier 3: Trusted Types 安全な <p> 行ノード構築（Tier 1/2 で一切反映されなかった場合のみ実行）
  clearEditorContent(editor, true);
  const lines = normalized.split('\n');
  for (const line of lines) {
    const p = document.createElement('p');
    if (line.length === 0) {
      p.appendChild(document.createElement('br'));
    } else {
      p.textContent = line;
    }
    editor.appendChild(p);
  }
  if (editor.classList) {
    editor.classList.remove('ql-blank');
  }
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  editor.dispatchEvent(new Event('change', { bubbles: true }));
  return 'dom_paragraphs';
}

/**
 * <user-query> から重複テキストを除去してユーザー発言本文を抽出する (M3 実測)
 */
function extractUserQueryText(el) {
  if (!el) return '';
  // 1. 最優先: 最初の .query-text コンテナ内の p.query-text-line を改行結合（空行・インデント完全保持）
  const primaryQueryText = el.querySelector('.query-text');
  const lineScope = primaryQueryText || el;
  const lineNodes = Array.from(lineScope.querySelectorAll('.query-text-line'));
  if (lineNodes.length > 0) {
    return lineNodes
      .map((p) => (p.textContent || '').replace(/\r\n/g, '\n'))
      .join('\n')
      .replace(/^[\r\n]+|[\r\n]+$/g, '');
  }

  // 2. フォールバック: クローンから非表示・ボタン・重複ノードを除去
  const clone = (primaryQueryText || el).cloneNode(true);
  clone.querySelectorAll('.cdk-visually-hidden, .sr-only, button, [role="button"], mat-icon').forEach((n) => n.remove());
  const raw = (typeof clone.innerText === 'string' && clone.innerText.length > 0)
    ? clone.innerText
    : (clone.textContent || '');
  const trimmed = raw
    .replace(/\r\n/g, '\n')
    .replace(/^[\s\uFEFF\xA0\u3000]+|[\s\uFEFF\xA0\u3000]+$/g, '');

  // 同一テキストが2重に並んでいる場合の重複除去ガード
  if (trimmed.length >= 2 && trimmed.length % 2 === 0) {
    const half = trimmed.length / 2;
    if (trimmed.slice(0, half) === trimmed.slice(half)) {
      return trimmed.slice(0, half);
    }
  }
  const lines = trimmed.split('\n');
  if (lines.length >= 2 && lines.length % 2 === 0) {
    const mid = lines.length / 2;
    const firstHalf = lines.slice(0, mid).join('\n').trim();
    const secondHalf = lines.slice(mid).join('\n').trim();
    if (firstHalf && firstHalf === secondHalf) {
      return firstHalf;
    }
  }
  return trimmed;
}

/**
 * <model-response> からノイズを除外して応答本文とフォローアップ選択肢を抽出する (M3 実測)
 * - <message-content> 内の <elicitations>（フォローアップ提案）と .code-block-decoration（コピーボタン等）を除外
 * - コードブロックのインデントを破壊しない
 */
function extractModelResponse(el) {
  if (!el) return { text: '', options: [] };
  const contentRoot = el.querySelector('message-content') || el.querySelector('.markdown') || el;

  // フォローアップ提案チップ (<elicitations> 内の button.elicitation-item) を先に抽出
  const options = [];
  const chipBtns = Array.from(contentRoot.querySelectorAll('elicitations button.elicitation-item, elicitations button'));
  for (const btn of chipBtns) {
    const cloneBtn = btn.cloneNode(true);
    cloneBtn.querySelectorAll('mat-icon, svg, .cdk-visually-hidden, .sr-only').forEach((n) => n.remove());
    const label = (cloneBtn.textContent || '').replace(/\s+/g, ' ').trim();
    if (label.length >= 1 && label.length <= 120 && !options.includes(label)) {
      options.push(label);
    }
  }

  const clone = contentRoot.cloneNode(true);
  clone
    .querySelectorAll(
      'elicitations, .code-block-decoration, thinking-overlay, model-thoughts, ' +
      'sources-list, source-footnote, message-actions, .response-container-header, ' +
      '.response-container-footer, .cdk-visually-hidden, .sr-only, button, mat-icon'
    )
    .forEach((n) => n.remove());

  const raw = (typeof clone.innerText === 'string' && clone.innerText.length > 0)
    ? clone.innerText
    : (clone.textContent || '');

  // 外側の前後空白のみ除去し、コードブロック内の行頭インデントは保持する
  const text = raw
    .replace(/\r\n/g, '\n')
    .replace(/^[\s\uFEFF\xA0\u3000]+/, '')
    .replace(/[\s\uFEFF\xA0\u3000]+$/, '');

  return { text, options };
}

window.__GEMINI_BRIDGE__ = {
  /**
   * 選択中のモデル名を取得する (Phase 2)
   */
  extractModelName,

  /**
   * セッション状態を取得する ('ready' | 'generating' | 'logged_out')
   */
  detectSessionState,

  /**
   * アバター名称（Gemini 版ではモデル名または null を返す）
   */
  extractAvatarName() {
    return null;
  },

  /**
   * アバター状態（State）の擬似 5 状態判定 (Issue #1 Phase 2)
   * - making_something: ツール実行インジケータ表示中
   * - working: 停止ボタン表示中 または thinking-overlay / 思考中インジケータ表示中
   * - waking: 送信直後の短時間遷移（停止ボタン出現前）
   * - idle: 待機中（milestone_level_up は MCP ジョブ完了イベント側で限定発火）
   */
  async getAvatarState() {
    try {
      const modelName = extractModelName();
      const stopBtn = findActiveStopButton();
      const thinking = isThinkingActive();
      const toolActive = isToolExecutionActive();
      const sessionState = detectSessionState();

      if (toolActive) {
        return {
          state: 'making_something',
          statusText: 'ツールを実行中...',
          is_generating: true,
          session_state: 'generating',
          model_name: modelName,
          source: 'gemini_tool'
        };
      }

      if (stopBtn || thinking) {
        return {
          state: 'working',
          statusText: thinking && !stopBtn ? '思考中...' : '回答を生成中...',
          is_generating: true,
          session_state: 'generating',
          model_name: modelName,
          source: stopBtn ? 'gemini_stop_btn' : 'gemini_thinking'
        };
      }

      const lastSentAt = Number(window.__GEMINI_LAST_SENT_AT__) || 0;
      if (lastSentAt > 0 && (Date.now() - lastSentAt) < 2500) {
        return {
          state: 'waking',
          statusText: '送信中...',
          is_generating: true,
          session_state: 'generating',
          model_name: modelName,
          source: 'gemini_waking'
        };
      }

      return {
        state: 'idle',
        statusText: sessionState === 'logged_out' ? '未ログイン' : '待機中',
        is_generating: false,
        session_state: sessionState,
        model_name: modelName,
        source: 'gemini_idle'
      };
    } catch (_) {
      return {
        state: 'idle',
        statusText: '',
        is_generating: false,
        session_state: 'ready',
        model_name: null,
        source: 'error'
      };
    }
  },

  /**
   * 起動時・定期ヘルスチェック (R2 / R3 / モデル名 / セッション状態)
   */
  async checkHealth() {
    const mFound = queryAllFirst(SELECTORS.messageItems);
    const iFound = queryFirst(SELECTORS.chatInput);
    const modelName = extractModelName();
    const avatarStateInfo = await this.getAvatarState();
    const sessionState = avatarStateInfo.session_state || detectSessionState();

    return {
      avatar_name: null,
      avatar_state: avatarStateInfo.state,
      model_name: modelName,
      session_state: sessionState,
      avatar_src: '',
      r1_avatar: {
        ok: false,
        selector: 'local-video-pack'
      },
      r2_messages: {
        ok: sessionState !== 'logged_out' && (mFound.list.length > 0 || !!iFound.el),
        count: mFound.list.length,
        selector: mFound.selector || 'none'
      },
      r3_input: {
        ok: sessionState !== 'logged_out' && !!iFound.el,
        selector: iFound.selector || 'none'
      },
      r5_limit: {
        ok: !!modelName || sessionState === 'ready' || sessionState === 'generating',
        cached: false,
        selector: modelName ? 'bard-mode-menu-button' : 'none'
      }
    };
  },

  /**
   * 1. アバター動画取得（Gemini Web には動画要素がないため明示エラー）
   */
  async getAvatarVideoBase64() {
    throw new Error("UNSUPPORTED_DOM: Gemini Web にはアバター動画要素がありません（ローカル動画を使用します）");
  },

  /**
   * 2. メインチャットのメッセージ一覧読み取り (R2: user-query / model-response 走査)
   */
  collectAllMessages() {
    const { list: messageEls } = queryAllFirst(SELECTORS.messageItems);
    const { el: inputEl } = queryFirst(SELECTORS.chatInput);
    const sessionState = detectSessionState();

    if (messageEls.length === 0 && (!inputEl || sessionState === 'logged_out')) {
      throw new Error("UNSUPPORTED_OR_UNAUTH: Gemini チャットの画面構造が見つからないか未ログイン状態です");
    }

    const messages = [];
    for (const el of messageEls) {
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'user-query') {
        const text = extractUserQueryText(el);
        if (text.length > 0) {
          messages.push({ role: 'user', text });
        }
      } else if (tag === 'model-response') {
        const { text, options } = extractModelResponse(el);
        if (text.length > 0) {
          const msgObj = { role: 'assistant', text };
          if (options.length > 0) {
            msgObj.options = options;
          }
          messages.push(msgObj);
        }
      }
    }
    return messages;
  },

  async getMessages(limit = 5) {
    const messages = this.collectAllMessages();
    const parsedLimit = Number(limit) || 5;
    return messages.slice(-parsedLimit);
  },

  async getMessagesMeta(limit = 5, includeMessages = false) {
    const allMessages = this.collectAllMessages();
    const parsedLimit = Number(limit) || 5;

    let assistantCount = 0;
    let userCount = 0;
    let lastUserIndex = -1;
    let lastAssistantIndex = -1;
    let latestAssistant = null;

    for (let i = 0; i < allMessages.length; i++) {
      const m = allMessages[i];
      if (m.role === 'user') {
        userCount += 1;
        lastUserIndex = i;
      } else if (m.role === 'assistant') {
        assistantCount += 1;
        lastAssistantIndex = i;
        latestAssistant = m;
      }
    }

    const pathname = (typeof window !== 'undefined' && window.location && window.location.pathname) || '';
    const url = (typeof window !== 'undefined' && window.location && window.location.href) || '';

    return {
      total_count: allMessages.length,
      assistant_count: assistantCount,
      user_count: userCount,
      last_user_index: lastUserIndex,
      last_assistant_index: lastAssistantIndex,
      latest_assistant: latestAssistant,
      messages: includeMessages ? allMessages.slice(-parsedLimit) : [],
      pathname,
      url
    };
  },

  /**
   * 2.1 最新メッセージ調査
   */
  async inspectLatestMessage() {
    const { list: messageEls } = queryAllFirst(SELECTORS.messageItems);
    const modelName = extractModelName();
    const sessionState = detectSessionState();
    return {
      url: window.location.href,
      pathname: window.location.pathname,
      modelName,
      sessionState,
      stopButtonActive: !!findActiveStopButton(),
      thinkingActive: isThinkingActive(),
      toolActive: isToolExecutionActive(),
      messageCount: messageEls.length,
      recent: this.collectAllMessages().slice(-5)
    };
  },

  /**
   * 3. メインチャットへのメッセージ入力・送信 (R3) ＋ 長文対応 ＋ 非リトライ反映検証
   */
  async sendMessage(text, options = {}) {
    if (!text || typeof text !== 'string' || !text.trim()) {
      throw new Error("Message text is empty");
    }

    if (detectSessionState() === 'logged_out') {
      throw new Error("UNAUTH: Gemini Web にログインしていません");
    }

    const { el: editor } = queryFirst(SELECTORS.chatInput);
    if (!editor) {
      throw new Error("UNSUPPORTED_DOM: 未対応の画面構造です（入力欄が見つかりません）");
    }

    const beforeUserCount = document.querySelectorAll('user-query').length;
    const beforeTotalCount = queryAllFirst(SELECTORS.messageItems).list.length;
    const beforePathname = (typeof window !== 'undefined' && window.location && window.location.pathname) || '';

    try {
      window.dispatchEvent(new Event('online'));
    } catch (_) {}

    const injectMethod = await injectTextIntoGeminiEditor(editor, text);

    const postInjectWaitMs = Math.max(10, Number(options?.postInjectWaitMs) || 180);
    await new Promise((r) => setTimeout(r, postInjectWaitMs));

    // 送信ボタン探索（停止ボタンは絶対に押さない）
    let clickedSend = false;
    const { el: sendBtn } = queryFirst(SELECTORS.sendButton);
    if (sendBtn && !isStopButtonElement(sendBtn) && !sendBtn.disabled && isElementVisible(sendBtn)) {
      sendBtn.click();
      clickedSend = true;
    } else {
      editor.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })
      );
    }

    window.__GEMINI_LAST_SENT_AT__ = Date.now();

    // 送信反映検証（M4 実測で長文送信時は約 1.8 秒要するため既定 5000ms 待機）
    // 大原則: タイムアウトしても二重送信防止のため絶対に自動再送信しない
    const verifyIntervalMs = Math.max(10, Number(options?.verifyIntervalMs) || 200);
    const verifyTimeoutMs = Math.max(verifyIntervalMs, Number(options?.verifyTimeoutMs) || 5000);
    const maxSteps = Math.ceil(verifyTimeoutMs / verifyIntervalMs);

    for (let i = 0; i < maxSteps; i++) {
      await new Promise((r) => setTimeout(r, verifyIntervalMs));
      const afterUserCount = document.querySelectorAll('user-query').length;
      const afterTotalCount = queryAllFirst(SELECTORS.messageItems).list.length;
      const currentEditorText = readEditorText(editor).trim();
      const stopNow = !!findActiveStopButton();
      const currentPathname = (typeof window !== 'undefined' && window.location && window.location.pathname) || '';

      if (
        afterUserCount > beforeUserCount ||
        afterTotalCount > beforeTotalCount ||
        currentEditorText === '' ||
        stopNow ||
        (beforePathname && currentPathname && currentPathname !== beforePathname)
      ) {
        return {
          success: true,
          verified: true,
          injectMethod,
          clickedSend,
          textSent: text
        };
      }
    }

    throw new Error("SEND_VERIFY_FAILED: 送信後にメッセージの反映を確認できませんでした（二重送信防止のため再送信しません）");
  },

  /**
   * 4. モデル名・セッション状態取得（R5 の利用枠モーダル遷移は PR 2b で完全置換）
   */
  async fetchUsageLimit() {
    const modelName = extractModelName();
    const sessionState = detectSessionState();
    return {
      plan_name: modelName || 'Gemini',
      model_name: modelName,
      session_state: sessionState,
      used_percent: null,
      remaining_percent: null,
      reset_text: sessionState === 'logged_out' ? '未ログイン（セッション画面でログインしてください）' : ''
    };
  },

  /**
   * チャット画面の準備状態およびURL一致判定
   */
  async checkChatReady(expectedUrl) {
    const getNormPath = (u) => {
      try {
        const parsed = new URL(u);
        return (parsed.origin + parsed.pathname).replace(/\/+$/, '').toLowerCase();
      } catch (_) {
        return (u || '').trim().split('?')[0].split('#')[0].replace(/\/+$/, '').toLowerCase();
      }
    };
    const currentNorm = getNormPath(window.location.href);
    const { el: editor } = queryFirst(SELECTORS.chatInput);
    const docReady = document.readyState === 'complete' || document.readyState === 'interactive';
    const sessionState = detectSessionState();
    const ready = docReady && !!editor && sessionState !== 'logged_out';

    let urlMatched = true;
    if (expectedUrl) {
      const expNorm = getNormPath(expectedUrl);
      urlMatched = currentNorm === expNorm;
    }

    return {
      ready,
      urlMatched,
      sessionState,
      currentUrl: window.location.href
    };
  },

  /**
   * 自動リロード実行前の DOM 安全性チェック
   */
  inspectReloadSafety() {
    const isGenerating = !!findActiveStopButton() || isThinkingActive() || isToolExecutionActive();
    const { el: editor } = queryFirst(SELECTORS.chatInput);
    const trimmedDraft = readEditorText(editor).trim();
    const isDialogOpen = hasOpenDialog();
    const visibilityState = typeof document.visibilityState === 'string' ? document.visibilityState : 'unknown';
    const hasFocus = typeof document.hasFocus === 'function' ? !!document.hasFocus() : false;
    return {
      isGenerating,
      hasDraft: trimmedDraft.length > 0,
      draftLength: trimmedDraft.length,
      isDialogOpen,
      visibilityState,
      hasFocus,
      currentUrl: window.location.href
    };
  },

  /**
   * Title Bridge アクション実行ディスパッチャー
   */
  async executeAction(action, args, nonce) {
    let payload;
    try {
      let result;
      switch (action) {
        case 'check_health':
          result = await this.checkHealth();
          break;
        case 'get_avatar':
          result = await this.getAvatarVideoBase64();
          break;
        case 'get_avatar_state':
          result = await this.getAvatarState();
          break;
        case 'get_messages':
          result = await this.getMessages(args?.limit);
          break;
        case 'get_messages_meta':
          result = await this.getMessagesMeta(args?.limit, !!args?.includeMessages);
          break;
        case 'inspect_latest':
          result = await this.inspectLatestMessage();
          break;
        case 'check_chat_ready':
          result = await this.checkChatReady(args?.expectedUrl);
          break;
        case 'inspect_reload_safety':
          result = this.inspectReloadSafety();
          break;
        case 'send_message':
          result = await this.sendMessage(args?.text, args?.options);
          break;
        case 'fetch_limit':
          result = await this.fetchUsageLimit();
          break;
        default:
          throw new Error(`Unknown action: ${action}`);
      }
      payload = { ok: true, data: result };
    } catch (err) {
      payload = {
        ok: false,
        error: (err && err.message) ? err.message : String(err),
        stack: (err && err.stack) ? err.stack : null
      };
    }

    const encoded = encodeURIComponent(JSON.stringify(payload));
    const CHUNK_SIZE = 2800;

    if (encoded.length <= CHUNK_SIZE) {
      document.title = `__GEMINI_RES__:${nonce}:${encoded}`;
    } else {
      window.__GEMINI_STORE__[nonce] = encoded;
      const total = Math.ceil(encoded.length / CHUNK_SIZE);
      document.title = `__GEMINI_CHUNK_READY__:${nonce}:${total}`;
    }
  },

  serveChunk(nonce, idx) {
    const data = window.__GEMINI_STORE__[nonce];
    if (!data) {
      document.title = `__GEMINI_CHUNK__:${nonce}:${idx}:ERROR_NO_DATA`;
      return;
    }
    const CHUNK_SIZE = 2800;
    const start = idx * CHUNK_SIZE;
    const chunk = data.slice(start, start + CHUNK_SIZE);
    document.title = `__GEMINI_CHUNK__:${nonce}:${idx}:${chunk}`;
  },

  cleanup(nonce) {
    delete window.__GEMINI_STORE__[nonce];
    if (document.title.startsWith('__GEMINI_')) {
      document.title = 'Gemini - Session';
    }
  }
};

function isDomainOrSub(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

function isSessionAllowedHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    isDomainOrSub(h, 'gemini.google.com') ||
    h === 'accounts.google.com'
  );
}

function shouldOpenExternally(rawHref, baseHref) {
  if (!rawHref || typeof rawHref !== 'string') return null;
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  let parsed;
  try {
    parsed = new URL(trimmed, baseHref || (typeof window !== 'undefined' && window.location ? window.location.href : 'https://gemini.google.com/'));
  } catch (_) {
    return null;
  }
  const protocol = (parsed.protocol || '').toLowerCase();
  if (protocol === 'mailto:' || protocol === 'tel:') {
    return parsed.href;
  }
  if (protocol === 'http:' || protocol === 'https:') {
    if (!isSessionAllowedHost(parsed.hostname)) {
      return parsed.href;
    }
  }
  return null;
}

function notifyOpenExternalUrl(url) {
  if (!url || typeof document === 'undefined') return;
  const prevTitle = document.title && !document.title.startsWith('__GEMINI_')
    ? document.title
    : 'Gemini - Session';
  document.title = `__GEMINI_OPEN_URL__:${url}`;
  setTimeout(() => {
    if (document.title.startsWith('__GEMINI_OPEN_URL__:')) {
      document.title = prevTitle;
    }
  }, 100);
}

function installExternalLinkInterceptor() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__GEMINI_EXTERNAL_LINK_HOOKED__) return;
  window.__GEMINI_EXTERNAL_LINK_HOOKED__ = true;

  document.addEventListener(
    'click',
    (e) => {
      if (!e || e.defaultPrevented) return;
      if (typeof e.button === 'number' && e.button !== 0 && e.button !== 1) return;
      const target = e.target;
      const anchor = target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
      if (!anchor) return;
      const rawHref = anchor.getAttribute('href');
      const extUrl = shouldOpenExternally(rawHref);
      if (!extUrl) return;
      e.preventDefault();
      e.stopPropagation();
      notifyOpenExternalUrl(extUrl);
    },
    true
  );

  if (typeof window.open === 'function') {
    const origOpen = window.open.bind(window);
    window.open = function (url, target, features) {
      if (typeof url === 'string' && url.length > 0) {
        const extUrl = shouldOpenExternally(url);
        if (extUrl) {
          notifyOpenExternalUrl(extUrl);
          return null;
        }
      }
      return origOpen(url, target, features);
    };
  }
}

installExternalLinkInterceptor();
