import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bridgeScriptPath = path.resolve(__dirname, '../../src-tauri/src/session_bridge.js');
const bridgeScriptContent = fs.readFileSync(bridgeScriptPath, 'utf-8');

describe('session_bridge.js Gemini Web DOM & Guardrails Suite (Phase 2)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.title = 'Google Gemini';
    window.history.replaceState({}, '', '/app');
    delete window.__GEMINI_BRIDGE__;
    delete window.__GEMINI_STORE__;
    delete window.__GEMINI_CACHED_LIMIT__;
    delete window.__GEMINI_SESSION_VISIBLE__;
    delete window.__GEMINI_FETCHING_LIMIT__;
    delete window.__GEMINI_LAST_SENT_AT__;
    delete window.__GEMINI_EXTERNAL_LINK_HOOKED__;

    const fn = new Function(bridgeScriptContent);
    fn();
  });

  afterEach(() => {
    delete window.__GEMINI_LAST_SENT_AT__;
  });

  it('collectAllMessages / getMessagesMeta: user-query と model-response を DOM 順に走査し、elicitations・code-block-decoration 等のノイズ除去とコードインデント保持・pathname 返却を行う', async () => {
    window.history.replaceState({}, '', '/app/01c13dcbd3e0e4c8');
    document.body.innerHTML = `
      <main>
        <user-query>
          <div class="query-text">
            <p class="query-text-line" aria-hidden="true"><span>レビュー依頼です</span></p>
            <p class="query-text-line" aria-hidden="true"></p>
            <p class="query-text-line" aria-hidden="true"><span>\`\`\`rust</span></p>
            <p class="query-text-line" aria-hidden="true"><span>    fn main() {}</span></p>
            <p class="query-text-line" aria-hidden="true"><span>\`\`\`</span></p>
          </div>
          <button>開く</button>
        </user-query>
        <model-response>
          <thinking-overlay style="display:none">内部思考ログ</thinking-overlay>
          <message-content>
            <div class="markdown">
              <p>確認しました。以下のコードを見てください。</p>
              <response-element>
                <code-block>
                  <div class="code-block-decoration">
                    <span>Rust</span>
                    <button aria-label="コードをコピー" data-test-id="gem-copy-button">コピー</button>
                  </div>
                  <pre><code>    let x = 1;\n        println!("{}", x);</code></pre>
                </code-block>
              </response-element>
              <response-element>
                <elicitations>
                  <div>このあとどう進めようか？</div>
                  <button class="elicitation-item">テストコードを書く</button>
                  <button class="elicitation-item">リファクタ案を出す</button>
                </elicitations>
              </response-element>
            </div>
          </message-content>
          <sources-list style="display:none">ソース</sources-list>
          <message-actions><button aria-label="コピー">コピー</button></message-actions>
        </model-response>
      </main>
      <div class="ql-editor" role="textbox" contenteditable="true"></div>
    `;

    const meta = await window.__GEMINI_BRIDGE__.getMessagesMeta(5, true);
    expect(meta.pathname).toBe('/app/01c13dcbd3e0e4c8');
    expect(meta.total_count).toBe(2);
    expect(meta.user_count).toBe(1);
    expect(meta.assistant_count).toBe(1);
    expect(meta.last_user_index).toBe(0);
    expect(meta.last_assistant_index).toBe(1);

    // user-query: 空行・インデント保持・「開く」ボタン除外
    expect(meta.messages[0].role).toBe('user');
    expect(meta.messages[0].text).toContain('レビュー依頼です\n\n```rust\n    fn main() {}\n```');
    expect(meta.messages[0].text).not.toContain('開く');

    // model-response: elicitations・code-block-decoration・thinking-overlay 除外＆コードインデント保持
    expect(meta.messages[1].role).toBe('assistant');
    expect(meta.messages[1].text).toContain('確認しました。');
    expect(meta.messages[1].text).toContain('    let x = 1;');
    expect(meta.messages[1].text).toContain('        println!("{}", x);');
    expect(meta.messages[1].text).not.toContain('このあとどう進めようか？');
    expect(meta.messages[1].text).not.toContain('コードをコピー');
    expect(meta.messages[1].text).not.toContain('内部思考ログ');
    expect(meta.messages[1].options).toEqual(['テストコードを書く', 'リファクタ案を出す']);
  });

  it('collectAllMessages: user-query 内に視覚非表示重複テキストがあっても重複除去する', () => {
    document.body.innerHTML = `
      <user-query>
        <span class="cdk-visually-hidden">重複テスト</span>
        <div>重複テスト</div>
      </user-query>
      <div class="ql-editor" role="textbox" contenteditable="true"></div>
    `;
    const messages = window.__GEMINI_BRIDGE__.collectAllMessages();
    expect(messages).toEqual([{ role: 'user', text: '重複テスト' }]);
  });

  it('getAvatarState / detectSessionState / extractModelName: 擬似5状態・モデル名（日英）・未ログイン検出（M5）が正確に動作する', async () => {
    // 1. ログイン済み・待機状態 + モデル選択ボタン (M5 実測)
    document.body.innerHTML = `
      <div class="ql-editor" role="textbox" contenteditable="true"></div>
      <button data-test-id="bard-mode-menu-button" aria-label="モード選択ツールを開く（現在のモデル: Neon）">Neon</button>
    `;
    let st = await window.__GEMINI_BRIDGE__.getAvatarState();
    expect(st.state).toBe('idle');
    expect(st.session_state).toBe('ready');
    expect(st.model_name).toBe('Neon');
    expect(st.is_generating).toBe(false);

    // 英語 UI フォールバック
    document.querySelector('[data-test-id="bard-mode-menu-button"]').setAttribute(
      'aria-label',
      'Open mode picker (Current model: Pro)'
    );
    expect(window.__GEMINI_BRIDGE__.extractModelName()).toBe('Pro');

    // 2. 停止ボタン表示中 -> working / generating (M1 実測)
    const stopBtn = document.createElement('button');
    stopBtn.setAttribute('aria-label', '回答を停止');
    document.body.appendChild(stopBtn);
    st = await window.__GEMINI_BRIDGE__.getAvatarState();
    expect(st.state).toBe('working');
    expect(st.session_state).toBe('generating');
    expect(st.is_generating).toBe(true);

    // 3. ツール実行インジケータ表示中 -> making_something (M2)
    const toolEl = document.createElement('div');
    toolEl.className = 'tool-execution-indicator';
    document.body.appendChild(toolEl);
    st = await window.__GEMINI_BRIDGE__.getAvatarState();
    expect(st.state).toBe('making_something');
    expect(st.is_generating).toBe(true);
    toolEl.remove();
    stopBtn.remove();

    // 4. 思考ドット (.thinking-dots-animation) 表示中 -> working (M2 実測)
    const dots = document.createElement('div');
    dots.className = 'thinking-dots-animation';
    document.body.appendChild(dots);
    st = await window.__GEMINI_BRIDGE__.getAvatarState();
    expect(st.state).toBe('working');
    dots.remove();

    // 4b. 応答完了後に残存する素の <thinking-overlay>・.processing-state-visible・親非表示要素では working に張り付かないこと
    const residual = document.createElement('thinking-overlay');
    document.body.appendChild(residual);
    const completedResp = document.createElement('div');
    completedResp.className = 'model-response-text has-thoughts processing-state-visible';
    document.body.appendChild(completedResp);
    const hiddenParent = document.createElement('div');
    hiddenParent.style.display = 'none';
    const hiddenDots = document.createElement('div');
    hiddenDots.className = 'thinking-dots-animation';
    hiddenParent.appendChild(hiddenDots);
    document.body.appendChild(hiddenParent);
    st = await window.__GEMINI_BRIDGE__.getAvatarState();
    expect(st.state).toBe('idle');
    expect(st.session_state).toBe('ready');
    residual.remove();
    completedResp.remove();
    hiddenParent.remove();

    // 5. 送信直後 (2.5秒以内) -> waking
    window.__GEMINI_LAST_SENT_AT__ = Date.now();
    st = await window.__GEMINI_BRIDGE__.getAvatarState();
    expect(st.state).toBe('waking');
    window.__GEMINI_LAST_SENT_AT__ = 0;

    // 6. 未ログイン状態 (M5 実測: div.ql-editor は存在したまま sidenav-error-action-link / ログインボタンが出現)
    const loginLink = document.createElement('a');
    loginLink.setAttribute('data-test-id', 'sidenav-error-action-link');
    loginLink.textContent = 'ログイン';
    document.body.appendChild(loginLink);
    st = await window.__GEMINI_BRIDGE__.getAvatarState();
    expect(st.state).toBe('idle');
    expect(st.session_state).toBe('logged_out');
  });

  it('detectSessionState: チャット本文内に「ログイン」という単語があっても未ログインと誤判定しない', () => {
    document.body.innerHTML = `
      <div class="ql-editor" role="textbox" contenteditable="true"></div>
      <model-response>
        <message-content><button>ログイン</button></message-content>
      </model-response>
    `;
    expect(window.__GEMINI_BRIDGE__.detectSessionState()).toBe('ready');
  });

  it('sendMessage: 3500文字超＋改行＋コードブロックを崩さず注入し、送信反映を検証して成功する (M4)', async () => {
    document.body.innerHTML = `
      <div class="ql-editor ql-blank" role="textbox" contenteditable="true"></div>
      <button aria-label="プロンプトを送信" id="send-btn">送信</button>
    `;

    const editor = document.querySelector('div.ql-editor');
    const sendBtn = document.getElementById('send-btn');
    let capturedBeforeClear = '';
    sendBtn.addEventListener('click', () => {
      capturedBeforeClear = Array.from(editor.querySelectorAll('p'))
        .map((p) => p.textContent || '')
        .join('\n');
      // 送信反映をシミュレート: エディタクリア + user-query 追加 + 停止ボタン出現
      while (editor.firstChild) editor.removeChild(editor.firstChild);
      const uq = document.createElement('user-query');
      const qt = document.createElement('div');
      qt.className = 'query-text';
      for (const line of capturedBeforeClear.split('\n')) {
        const p = document.createElement('p');
        p.className = 'query-text-line';
        p.textContent = line;
        qt.appendChild(p);
      }
      uq.appendChild(qt);
      document.body.appendChild(uq);
    });

    const longBody = [
      '# レビュー依頼',
      '',
      '以下の Rust コードをレビューしてください。',
      '```rust',
      'pub fn greet(name: &str) -> String {',
      '    if name.is_empty() {',
      '        return "Hello".to_string();',
      '    }',
      '    format!("Hello, {}", name)',
      '}',
      '```',
      '',
      '詳細説明: '.repeat(600)
    ].join('\n');
    expect(longBody.length).toBeGreaterThan(3500);

    const res = await window.__GEMINI_BRIDGE__.sendMessage(longBody, {
      postInjectWaitMs: 10,
      verifyIntervalMs: 10,
      verifyTimeoutMs: 500
    });
    expect(res.success).toBe(true);
    expect(res.verified).toBe(true);
    expect(capturedBeforeClear).toBe(longBody);
  });

  it('sendMessage: 送信反映が確認できない場合は自動再送信せず SEND_VERIFY_FAILED で失敗させる（非リトライ原則）', async () => {
    document.body.innerHTML = `
      <div class="ql-editor" role="textbox" contenteditable="true"></div>
      <button aria-label="プロンプトを送信" id="send-btn">送信</button>
    `;
    let clickCount = 0;
    document.getElementById('send-btn').addEventListener('click', () => {
      clickCount += 1;
      // 反映が起きない（エディタもクリアされず user-query も増えない）状態を再現
    });

    await expect(
      window.__GEMINI_BRIDGE__.sendMessage('二重送信テスト', {
        postInjectWaitMs: 10,
        verifyIntervalMs: 10,
        verifyTimeoutMs: 60
      })
    ).rejects.toThrow(/SEND_VERIFY_FAILED/);
    expect(clickCount).toBe(1);
  });

  it('sendMessage: Quill の非同期 paste 反映を待ってから判定し、Tier 3 と競合して本文が 2 重入力されないこと', async () => {
    document.body.innerHTML = `
      <div class="ql-editor ql-blank" role="textbox" contenteditable="true"><p><br></p></div>
      <button aria-label="プロンプトを送信" id="send-btn">送信</button>
    `;

    const origDataTransfer = window.DataTransfer;
    const origClipboardEvent = window.ClipboardEvent;
    window.DataTransfer = class MockDataTransfer {
      constructor() { this.map = {}; }
      setData(k, v) { this.map[k] = v; }
      getData(k) { return this.map[k] || ''; }
    };
    window.ClipboardEvent = class MockClipboardEvent extends Event {
      constructor(type, init = {}) {
        super(type, init);
        this.clipboardData = init.clipboardData;
      }
    };

    try {
      const editor = document.querySelector('div.ql-editor');
      const sendBtn = document.getElementById('send-btn');
      let sentText = '';

      // Quill 同様に paste イベントを 15ms 遅延で非同期反映するリスナーを再現
      editor.addEventListener('paste', (e) => {
        const pasted = e.clipboardData?.getData('text/plain') || '';
        setTimeout(() => {
          const p = document.createElement('p');
          p.textContent = pasted;
          editor.appendChild(p);
        }, 15);
      });

      sendBtn.addEventListener('click', () => {
        sentText = Array.from(editor.querySelectorAll('p'))
          .map((p) => p.textContent || '')
          .filter(Boolean)
          .join('\n');
        while (editor.firstChild) editor.removeChild(editor.firstChild);
      });

      const res = await window.__GEMINI_BRIDGE__.sendMessage('明日の天気は？', {
        postInjectWaitMs: 10,
        verifyIntervalMs: 10,
        verifyTimeoutMs: 500
      });
      expect(res.success).toBe(true);
      expect(res.injectMethod).toBe('paste');
      expect(sentText).toBe('明日の天気は？');
    } finally {
      window.DataTransfer = origDataTransfer;
      window.ClipboardEvent = origClipboardEvent;
    }
  });

  it('getMessagesMeta (limit 超過): limit を超える件数でも総件数と末尾インデックスを正確に返す', async () => {
    const blocks = [];
    for (let i = 0; i < 8; i++) {
      blocks.push(`<user-query><div class="query-text"><p class="query-text-line">U${i}</p></div></user-query>`);
      blocks.push(`<model-response><message-content><p>A${i}</p></message-content></model-response>`);
    }
    document.body.innerHTML = `<main>${blocks.join('')}</main><div class="ql-editor" role="textbox"></div>`;

    const meta = await window.__GEMINI_BRIDGE__.getMessagesMeta(3, true);
    expect(meta.total_count).toBe(16);
    expect(meta.user_count).toBe(8);
    expect(meta.assistant_count).toBe(8);
    expect(meta.last_user_index).toBe(14);
    expect(meta.last_assistant_index).toBe(15);
    expect(meta.latest_assistant.text).toBe('A7');
    expect(meta.messages).toHaveLength(3);
  });

  it('installExternalLinkInterceptor (Issue #85): Google 認証系ホストでは外部ブラウザを起動せず、一般外部リンクのみ __GEMINI_OPEN_URL__ を通知する', () => {
    document.body.innerHTML = `
      <a id="ext-link" href="https://github.com/mowthow-works/desktop-mascot-for-gemini">GitHub</a>
      <a id="auth-link" href="https://accounts.google.com/o/oauth2/auth">Google Auth</a>
      <a id="gemini-link" href="https://gemini.google.com/gem/abc123">Gem</a>
    `;

    document.getElementById('auth-link').click();
    expect(document.title.startsWith('__GEMINI_OPEN_URL__:')).toBe(false);

    document.getElementById('gemini-link').click();
    expect(document.title.startsWith('__GEMINI_OPEN_URL__:')).toBe(false);

    document.getElementById('ext-link').click();
    expect(document.title).toBe('__GEMINI_OPEN_URL__:https://github.com/mowthow-works/desktop-mascot-for-gemini');
  });
});
