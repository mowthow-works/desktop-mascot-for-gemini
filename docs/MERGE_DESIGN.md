# Desktop Mascot 合流アーキテクチャ設計書（Muse 版統合・2マスコット同時起動対応）

- **関連 Issue**: #8（Refs #1）
- **対象リポジトリ（設計策定）**: `mowthow-works/desktop-mascot-for-gemini`（Phase 2 完了時点 `main` `283e209`）
- **最終統合先（本体）**: `mowthow-works/desktop-mascot-for-muse`（現行 v1.5.0 ベース）
- **連携先リポジトリ**: `mowthow-works/LocalTTSBridge`（現行 v0.3.1）、`mowthow-works/LocalSTTBridge`（現行 v0.2.0）
- **アプリ名有力候補**: `Desktop Mascot for PersonalAI`（※正式決定前のため、**現時点でコード上のリネームは行わない**）
- **ステータス**: 設計フェーズ（実装は承認後、最終本体である Muse 版および LocalTTSBridge 側で段階的に実施）

---

## 1. 背景・合流方針・前提

### 1.1 合流の目的と意思決定の前提

`desktop-mascot-for-gemini` は Phase 1（識別子・MCP・ホットキー・ホスト許可リスト分離）および Phase 2（Gemini Web ブリッジ本体・擬似 5 状態判定・モデル名表示・専用 Gem URL・実機検証修正：PR #4〜#7、`main` `283e209`）を完了した。

ここで Phase 3 の最適化を Muse 版と Gemini 版で二重に継続すると、共通機能（同期サイクル、吹き出し、アバター／リップシンク、MCP 基盤、スリープ復帰、TTS/STT 連携、CI/Release 等）の保守コストとデグレードリスクが倍増する。そのため以下の方針で合流設計を先行する。

1. **最終本体は Muse 版**：合流設計を Gemini 側（本書）で策定・合意したうえで、実装は最終本体となる Muse 版リポジトリへ統合する。
2. **切替だけでなく 2 マスコット同時起動を要件化**：1 つのアプリ（単一ビルド／単一配布物）から、Muse 用と Gemini 用の 2 つのマスコットを同時に常駐起動できることを必須要件とする。
3. **最上位制約は「利用者のアカウント安全」**：WebView セッションの DOM 読み書き＋MCP 自動送信はサービス側から自動化・ボット利用と見なされるリスクを伴う（特に Google アカウントは生活インフラ全体に影響する）。安全制約をすべての設計判断の上位に置く。
4. **プロバイダ差分の局所化**：DOM 操作は薄いアダプタ層に閉じ込め、設定画面は共通枠組み＋プロバイダ固有セクションとし、それ以外は可能な限り共通化する。
5. **データフォルダの完全分離・既存パス維持**：コードは合流しても、プロファイル（WebView2 セッション）・設定・アバター素材はプロバイダ別に完全分離し、既存ユーザーのログイン済みセッションを壊さない。
6. **モデル選択は手動維持**：Gemini Web のモデル切替は利用者手動とし、MCP 経由のモデル指定など自動切替機能は作らない（ネームプレート表示のみ）。

### 1.2 現行コードベース実測差分サマリ（Muse 版 v1.5.0 vs Gemini 版 v0.1.0）

設計策定前に両リポジトリの現行ソースを比較した実測結果は以下の通りである。

| ファイル（リポジトリ相対パス） | 現行差分規模 | 差分の実態 |
| :--- | :--- | :--- |
| `src-tauri/src/session_bridge.js` | 大（+605 / -1100 行） | **10 個のブリッジアクションと Title Bridge 通信構造は既に共通**。実質差分はセレクタ・抽出・送信・状態判定・接頭辞（`__MUSE_*` / `__GEMINI_*`） |
| `src/main.js` | 中（+271 / -195 行） | 利用枠（Muse） vs モデル名／3 状態枠色（Gemini）、ライブつぶやき暫定無効化フラグ、ホットキー／既定名 |
| `src-tauri/src/lib.rs` | 小〜中（+168 / -58 行） | 初期 URL・許可ホスト・既定ホットキー・既定アバター名・`default_session_url`・`__GEMINI_*` 文字列。**約 18 個のプロセスグローバル静的変数（`OnceLock`/`Atomic`）を保持** |
| `src-tauri/src/mcp_server.rs` | 小（+121 / -63 行） | 既定ポート（`18765` vs `18766`）・ツール名（`muse_*` vs `gemini_*`）・エラー文言・`mcp-job-completed` 通知 |
| `src/settings.html` / `src/settings.js` | 小（+35/-18, +64/-9 行） | アバター名（読取専用同期 vs 手動編集）、専用 Gem URL カード、MCP スニペットのキー名・既定ポート |
| `src/stt_audio.js` | **差分 0 行** | 完全一致 |
| `src-tauri/tauri.conf.json` / `Cargo.toml` | 極小（各 4 行） | `productName`・`identifier`・パッケージ名 |

また共有ローカルブリッジの実コード確認により以下が判明している。

- `LocalTTSBridge/server.py`（v0.3.1）：`POST /tts` は現在 VOICEVOX の `speaker` 上書き（クエリ `?speaker=N` または JSON `{"text": "...", "speaker": N}`）にのみ対応しており、**Irodori-TTS の参照音声（`voice`）および `caption` のリクエスト単位上書きには未対応**。また発話優先度キューやクライアント再生重なり調停も未実装。
- `LocalSTTBridge`（v0.2.0）：`POST /stt` はステートレスに WAV を受け取り文字起こし JSON を返す構造。録音開始はマスコット側フロントエンドのマイクボタン／フォーカス時 PTT キーで制御されている。

---

## 2. 同時起動方式の比較検討（A案 vs B案）

2 マスコット同時起動を実現する 2 つのアーキテクチャ案を比較検討する。

- **A案（1 プロセス・2 インスタンス内蔵）**：1 つのプロセス内に Muse 用・Gemini 用の 2 組のウィンドウ群（`main`/`session`/`settings`）と 2 組の状態・MCP サーバーを同居させる方式。
- **B案（1 exe・起動引数による 2 プロセス分離）**：配布バイナリ（`.exe`）は 1 つに統一し、ショートカットの起動引数 `--provider=muse` / `--provider=gemini` でプロバイダを切り替えて別プロセスとして同時起動する方式（引数省略時は既定 `muse` として既存ショートカットと後方互換を維持）。

### 2.1 観点別比較表

| 比較観点 | A案（1 プロセス・2 インスタンス内蔵） | B案（1 exe・`--provider` による 2 プロセス分離） |
| :--- | :--- | :--- |
| **改修量・回帰リスク** | **特大**：`src-tauri/src/lib.rs`（約 6,280 行）のプロセスグローバル静的変数 約 18 個、全約 60 個の Tauri コマンド引数、`src-tauri/src/mcp_server.rs` のランタイム／ジョブストア、ウィンドウラベル、クリック透過ループを全面マルチインスタンス化する必要がある | **小〜中**：1 プロセス＝1 プロバイダの前提を維持できる。起動時に `ProviderSpec` を確定し、コマンドや静的状態のほとんどをそのまま流用可能 |
| **障害分離（片方の異常の波及）** | **弱い**：Rust バックエンドのパニック、Tokio ランタイムの詰まり、ブリッジロック停滞、設定 IO 異常がもう片方のマスコットへ直接波及する | **完全（OS プロセス境界）**：Gemini 側の障害・クラッシュ・フリーズが Muse 側へ波及しない（逆も同様）。片方だけ安全に再起動できる |
| **プロファイル／WebView2 分離** | ウィンドウ生成時に各インスタンスの `data_directory` を明示指定して分離 | 起動時にプロバイダ別データフォルダを決定し、`main` / `session` / `settings` 全 3 ウィンドウへ `data_directory` を明示指定して完全分離（※要注意点あり、§2.3 参照） |
| **ホットキー分離（M / G）** | 1 プロセス内で 2 個のグローバルショートカット（`Ctrl+Shift+M` / `Ctrl+Shift+G`）を登録 | 各プロセスが自分のプロバイダ既定ホットキー（`Ctrl+Shift+M` / `Ctrl+Shift+G`）を独立登録。衝突なし |
| **MCP ポート分離（18765 / 18766）** | 1 プロセス内で 2 本の `TcpListener` と 2 組の `JobStore` を管理する改修が必要 | 各プロセスが既存 `mcp_server.rs` をそのままプロバイダ別既定ポート（`18765` / `18766`）で起動 |
| **アバター素材・設定の分離** | コマンドごとに `provider_id` を受け取りパス解決を分岐 | プロセス起動時に確定したデータフォルダ配下（`config.json`, `avatars/` 等）をそのまま参照 |
| **トレイアイコン・使い勝手** | トレイ 1 つに集約できるが、メニュー階層が深くなり状態把握が複雑化する | プロバイダ別にトレイアイコンが 1 つずつ出る。**「今どちらが起動しているか」が一目で分かる利点**があり、トレイメニューに「もう片方のマスコットを起動」を置くことで起動導線も確保できる |
| **TTS / STT 調停** | プロセス内メモリで完結可能 | プロセス間調停が必要になるが、**TTS キューは共有ブリッジ（`LocalTTSBridge`）側へ寄せる設計**、**STT 排他と再生ターンフォールバックは OS Named Mutex** で疎結合かつ堅牢に解決できる |

### 2.2 採用方針

**B案（1 exe・起動引数 `--provider=muse / --provider=gemini` による 2 プロセス分離方式）を採用する。**

- 現行コードベースの静的構造と Phase 1 分離済み資産を活かしつつ、最小の改修量・最小の回帰リスクで 2 マスコット同時起動と完全な障害分離を実現できる。
- 引数なし起動は `--provider=muse` 相当にフォールバックさせ、既存の Muse 版利用者がアップグレードしても従来通りの体験・ショートカットが壊れない後方互換を保つ。

### 2.3 B案で必須となる技術設計（落とし穴対策）

B案を安全に成立させるため、以下の 7 点を必須設計とする。

1. **`main` / `session` / `settings` 全ウィンドウの WebView2 データフォルダ明示分離（最重要）**
   - Tauri 2 で `src-tauri/tauri.conf.json` に静的な `main` ウィンドウを定義すると、同一 `identifier` の 2 プロセスが同じ既定 `EBWebView` フォルダ（`%LOCALAPPDATA%\<identifier>\EBWebView`）を取り合い、ロック競合や WebView2 初期化エラーの原因となる。また `settings` ウィンドウに `data_directory` を明示しないと、設定画面の WebView2 が既定領域で競合する穴が残る。
   - **対策**：`tauri.conf.json` の `app.windows` から静的 `main` 定義を外し、`lib.rs` の `setup()` 内で `main` ウィンドウを動的生成して `data_directory(provider_data_dir.join("EBWebView"))` を明示指定する。さらに **`settings` ウィンドウ生成時にも同一の `provider_data_dir.join("EBWebView")` を明示指定** し、`session` ウィンドウには `provider_data_dir.join("webview2_session")` を明示指定する（全 3 ウィンドウで既定ディレクトリ任せを禁止）。
   - これにより Muse 側は既存の `%LOCALAPPDATA%\works.mowthow.muse.gadgets\EBWebView` と `webview2_session` を無痛で引き継ぎ、Gemini 側は `%LOCALAPPDATA%\works.mowthow.gemini.gadgets\EBWebView` と `webview2_session` を使うため、完全分離と既存互換を両立できる。
2. **同一プロバイダの多重起動防止と既存ウィンドウ前面化（プロバイダ単位 Mutex）**
   - Muse と Gemini の同時起動は許可しつつ、「Muse を 2 重起動」「Gemini を 2 重起動」は防止する。
   - 起動時に Windows Named Mutex `Local\DesktopMascot_Instance_<provider>`（例：`Local\DesktopMascot_Instance_muse`, `Local\DesktopMascot_Instance_gemini`）を取得する。
   - 既に他プロセスが保持中だった場合は単にサイレント終了せず、**既存プロセスのウィンドウを前面化（最小化・隠蔽状態なら復元＋フォーカス要求）** してから後発プロセスを終了する（実装方式：プロバイダ別の固有ウィンドウタイトル／ウィンドウクラス検索＋`ShowWindow(SW_RESTORE)`・`SetForegroundWindow`、または軽量なローカル単一インスタンス通知）。
3. **トレイアイコン識別と相互起動メニュー**
   - トレイアイコン・ツールチップをプロバイダ別に区別する（例：ツールチップにプロバイダ名を明記し、アイコンも将来的に識別しやすいバッジ／色分けを用意）。
   - トレイ右クリックメニューに **「Gemini マスコットを起動」／「Muse マスコットを起動」** を配置し、同一実行ファイル（`std::env::current_exe()`）を相手側 `--provider=<other>` 引数付きで起動できるようにする。
4. **スタートアップ自動起動のプロバイダ別登録**
   - `tauri-plugin-autostart` の標準挙動は `productName` 単位で 1 つのレジストリ値（`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`）しか持てないため、B案では Muse と Gemini の自動起動が上書き競合する。
   - **対策**：Windows レジストリ `Run` エントリ名をプロバイダ別（例：Muse は既存の互換エントリ名、Gemini は `<AppName> (Gemini)` で `"<exe>" --provider=gemini --autostart`）に分離管理する専用ヘルパーを実装し、それぞれのマスコットから独立して自動起動 ON/OFF できるようにする。
5. **更新チェック・更新通知の競合回避**
   - 2 プロセスが同時に GitHub Releases の更新確認・更新吹き出し表示・ダウンロードページ起動を行うと、重複通知や設定競合の事故につながる。
   - **対策**：
     - 更新チェック・更新通知は **代表プロバイダ（`muse` 側）が主担当** とする。
     - 同時起動中は `gemini` 側で更新チェックおよび更新吹き出し表示を抑止する（`Local\DesktopMascot_Instance_muse` の存在確認により判定）。
     - `gemini` 単独起動時のみフォールバックで更新チェックを許可し、チェック実行前後も Windows Named Mutex（`Local\DesktopMascot_UpdateCheck`）で排他制御することで、二重確認・二重通知を構造的に防止する。
6. **ログファイルのプロバイダ別完全分離**
   - 2 プロセスが同一ログファイルへ同時書込して内容破損・ロックエラーを起こすのを防ぐため、リカバリログ・チャレンジ検知ログ・レート制限ログは **すべて各プロバイダ専用データフォルダ配下（`<provider_data_dir>/logs/`）へ分離出力** する（ポータブルモード時も `<exe_dir>/data/<provider>/logs/` へ分離）。
7. **インストーラでのショートカット 2 本作成**
   - NSIS インストーラでは、スタートメニュー／デスクトップに「Muse 用（`--provider=muse`）」と「Gemini 用（`--provider=gemini`）」のショートカットを作成できるようにする（デスクトップショートカットは任意選択または Muse 既定＋Gemini オプション）。

---

## 3. システム全体アーキテクチャ

```mermaid
flowchart TB
  subgraph Launch["起動導線（1 exe / 起動引数で分岐）"]
    SC_M["ショートカット: Muse 用\napp.exe --provider=muse"]
    SC_G["ショートカット: Gemini 用\napp.exe --provider=gemini"]
  end

  subgraph ProcMuse["プロセス1: Provider = muse"]
    M_MAIN["main / settings WebView\n共通UI + Muse固有設定\n(EBWebView: muse領域)"]
    M_CORE["Rust 共通基盤\nProviderSpec::Muse\nRateLimiter / ChallengeGate\nMCP Server (:18765)\nTray + Hotkey (Ctrl+Shift+M)"]
    M_SES["session WebView\nmuse.ai\nbridge_core.js + muse_adapter.js\n(webview2_session: muse領域)"]
    M_DIR[("%LOCALAPPDATA%\\\nworks.mowthow.muse.gadgets")]
  end

  subgraph ProcGemini["プロセス2: Provider = gemini"]
    G_MAIN["main / settings WebView\n共通UI + Gemini固有設定\n(EBWebView: gemini領域)"]
    G_CORE["Rust 共通基盤\nProviderSpec::Gemini\nRateLimiter / ChallengeGate\nMCP Server (:18766)\nTray + Hotkey (Ctrl+Shift+G)"]
    G_SES["session WebView\ngemini.google.com\nbridge_core.js + gemini_adapter.js\n(webview2_session: gemini領域)"]
    G_DIR[("%LOCALAPPDATA%\\\nworks.mowthow.gemini.gadgets")]
  end

  subgraph Shared["共有ローカル基盤"]
    TTS["LocalTTSBridge (:8080)\n優先度付き直列キュー\nvoice/caption/speaker 上書き\n装飾タグ除去正規化\n再生ターンリース"]
    STT["LocalSTTBridge (:8081)\nfaster-whisper (ja 固定)"]
    MUTEX["OS Named Mutex / 共有ターン\nSTT 録音排他 / 独り言吹き出し間引き\nTTS 再生フォールバック / 更新チェック排他\nプロバイダ別多重起動防止＋前面化"]
  end

  SC_M --> ProcMuse
  SC_G --> ProcGemini
  M_MAIN <--> M_CORE <--> M_SES
  M_CORE --- M_DIR
  G_MAIN <--> G_CORE <--> G_SES
  G_CORE --- G_DIR
  M_CORE --> TTS
  G_CORE --> TTS
  M_CORE --> STT
  G_CORE --> STT
  M_CORE -.-> MUTEX
  G_CORE -.-> MUTEX
```

---

## 4. プロバイダ境界設計（「プロバイダ差分／共通」の切り分け）

関数・定数・設定項目を追加・改修する際は、必ず **「これは共通基盤か、プロバイダ差分か」** を判定し、差分側は差し替え可能な境界（`ProviderSpec` / DOM アダプタ / 設定画面のプロバイダ固有セクション）の内側に閉じ込める。

### 4.1 共通基盤 vs プロバイダ差分マトリクス

| レイヤー／機能領域 | 共通基盤（プロバイダ固有分岐を入れない） | プロバイダ差分（境界の内側に閉じ込める） |
| :--- | :--- | :--- |
| **接続・ナビゲーション** | WebView2 生成、外部リンク既定ブラウザ起動、スリープ復帰リカバリ、URL 正規化基盤 | 初期接続先 URL、許可ホスト一覧、任意カスタム起動 URL の検証規則（Gemini のみ `/app` `/gem/...`） |
| **DOM 通信（Session Bridge）** | Title Bridge 通信（`__MASCOT_RES__` / チャンク分割 / `cleanup`）、外部リンククリック横取り、`executeAction` ディスパッチャ | セレクタ定義、メッセージ抽出、入力注入・送信検証、状態判定（擬似 5 状態 vs 動画 blob 判定）、モデル名／利用枠取得、チャレンジ画面検知 |
| **マスコット UI・同期** | 同期サイクル、ルパン風吹き出し、未読バッジ、アバター動画クロスフェード・リップシンク、クリック透過、クイック入力バー、サイズ／スケール切替 | ネームプレートの補助表示モード（利用枠 % ゲージ vs モデル名＋3 状態枠色）、アバター名の自動同期有無、アバター動画のリモート取得有無 |
| **MCP サーバー** | HTTP/JSON-RPC 2.0 サーバ、Host/Origin/Bearer 検証、セッション透過維持、ジョブ状態機械・完了判定、**共通レートリミッター**、チャレンジ停止連携 | 既定ポート（`18765` / `18766`）、サーバー名、ツール名（`muse_*` / `gemini_*`）およびツール説明文 |
| **設定画面・設定保存** | 設定ファイルの読み書き、タイマー、プラグイン動画・セリフ、リップシンク、効果音、TTS/STT 基本設定、MCP 共通設定、アップデート通知 | プロバイダ固有カードの表示切替（`capabilities` 駆動）、既定値（既定アバター名・既定ホットキー・既定ポート） |
| **アカウント安全** | 送信レート上限強制（MCP / 自動ウェイク）、チャレンジ検知時の即停止・ロック・通知・ログ、明示解除フロー | 各サービス固有のチャレンジ／ログイン切れ DOM・URL 判定ルール |
| **TTS / STT 連携** | TTS 文分割・先読み・音量・ステータス表示・優先度付与、STT 録音（`src/stt_audio.js`）・WAV 送信・排他制御 | プロバイダ別（インスタンス別）に保存される音声設定（`voice` / `caption` / `speaker`） |

### 4.2 Rust 側プロバイダ定義（`src-tauri/src/provider.rs` 設計案）

プロバイダ固有定数を `lib.rs` や `mcp_server.rs` へ散在させず、単一の宣言的定義（`ProviderSpec`）として起動時に確定する。

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderId {
    Muse,
    Gemini,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderCapabilities {
    /// Web セッション上の利用枠（残量 %）取得に対応するか（Muse: true, Gemini: false）
    pub supports_usage_limit: bool,
    /// モデル名の抽出・ネームプレート表示に対応するか（Muse: false, Gemini: true）
    pub supports_model_name_badge: bool,
    /// セッション DOM からアバター名を自動同期するか（Muse: true, Gemini: false＝手動編集）
    pub syncs_avatar_name_from_session: bool,
    /// セッション DOM からリモートアバター動画を取得するか（Muse: true, Gemini: false＝ローカル動画のみ）
    pub supports_remote_avatar_video: bool,
    /// デフォルト起動先 URL（専用 Gem 等）のカスタマイズを許可するか（Muse: false, Gemini: true）
    pub supports_custom_session_url: bool,
    /// ライブつぶやき（ウェイク方式）を利用可能か（安全ガード＋オプトイン前提）
    pub supports_live_quotes: bool,
}

pub struct ProviderSpec {
    pub id: ProviderId,
    pub key: &'static str,                    // "muse" | "gemini"
    pub display_name: &'static str,           // "Muse" | "Gemini"
    pub default_avatar_name: &'static str,    // "ラッキー" | "Gemini"
    pub default_session_url: &'static str,    // "https://muse.ai/?__pwa=1" | "https://gemini.google.com/app"
    pub default_hotkey: &'static str,         // "Ctrl+Shift+M" | "Ctrl+Shift+G"
    pub default_mcp_port: u16,                // 18765 | 18766
    pub mcp_server_name: &'static str,        // "desktop-mascot-for-muse" | "desktop-mascot-for-gemini"
    pub mcp_tool_prefix: &'static str,        // "muse" | "gemini"（→ *_send_message / *_get_reply）
    pub legacy_data_dir_name: &'static str,   // "works.mowthow.muse.gadgets" | "works.mowthow.gemini.gadgets"
    pub allowed_hosts: &'static [&'static str],
    pub allowed_exact_hosts: &'static [&'static str],
    pub bridge_adapter_js: &'static str,      // include_str!("adapters/muse_adapter.js") 等
    pub capabilities: ProviderCapabilities,
}
```

フロントエンド（`src/main.js`, `src/settings.js`）は起動時に `invoke('get_provider_info')` で `ProviderId`・表示名・`capabilities`・MCP ツール名・既定値を取得し、`if (provider === 'gemini')` のような散発的分岐ではなく **`capabilities` 駆動** で UI と同期挙動を切り替える。

### 4.3 DOM 薄いアダプタ層設計（`bridge_core.js` + `adapters/*_adapter.js`）

現行の `src-tauri/src/session_bridge.js` を「共通通信コア」と「プロバイダ別 DOM アダプタ」の 2 層へ分離する。

```text
src-tauri/src/
├─ bridge_core.js               # 共通: Title Bridge 通信 (__MASCOT_*), チャンク分割, 外部リンク遮断, ディスパッチャ
└─ adapters/
   ├─ muse_adapter.js           # Muse 固有: セレクタ, メッセージ/選択肢抽出, 送信, blob動画状態判定, 利用枠取得, チャレンジ検知
   └─ gemini_adapter.js         # Gemini 固有: セレクタ, Quill 3段注入, 擬似5状態判定, モデル名取得, チャレンジ検知
```

- **注入方式**：Rust 側で `bridge_core.js` と `ProviderSpec.bridge_adapter_js` を結合してセッション WebView へ注入する（`session` WebView へのゼロ・ケイパビリティ原則は不変）。
- **Title Bridge 接頭辞の統一**：`__MUSE_*` / `__GEMINI_*` をプロバイダ非依存の `__MASCOT_BRIDGE__` / `__MASCOT_RES__` / `__MASCOT_CHUNK_READY__` / `__MASCOT_CHUNK__` / `__MASCOT_OPEN_URL__` へ統一する。
- **アダプタ契約（必須インターフェース 12 メソッド）**：

| メソッド名 | 役割 | 戻り値契約（共通スキーマ） |
| :--- | :--- | :--- |
| `isAllowedHost(hostname)` | セッション内遷移許可ホスト判定 | `boolean` |
| `detectChallenge()` *(新規)* | CAPTCHA / bot チェック / 2FA / 本人確認の検知 | `{ detected: boolean, kind: 'captcha'\|'bot_check'\|'mfa'\|'account_verify'\|'none', reason: string, url: string }` |
| `checkHealth()` | 起動時・定期ヘルスチェック | `{ avatar_name, avatar_state, model_name, session_state, r1_avatar, r2_messages, r3_input, r5_limit, challenge }` |
| `getAvatarState()` | アバター状態＋モデル名／状態テキスト取得 | `{ state, statusText, is_generating, session_state, model_name, source }` |
| `getAvatarVideoBase64()` | リモートアバター動画取得（非対応プロバイダは明示エラー） | `string` (Data URL) または `UNSUPPORTED_DOM` エラー |
| `getMessages(limit)` | 最新 N 件メッセージ取得 | `Array<{ role: 'user'\|'assistant', text: string, options?: string[] }>` |
| `getMessagesMeta(limit, includeMessages)` | MCP 完了判定・スレッド切替検知用メタ情報 | `{ total_count, assistant_count, user_count, last_user_index, last_assistant_index, latest_assistant, messages, pathname, url }` |
| `inspectLatestMessage()` | デバッグ診断用スナップショット | 診断オブジェクト |
| `sendMessage(text, options)` | 入力欄注入・送信・反映検証（自動再送禁止） | `{ success: true, verified: true, ... }` |
| `fetchUsageLimit(passiveOnly, options)` | 利用枠またはモデル状態取得 | `{ plan_name, model_name, session_state, used_percent, remaining_percent, reset_text }` |
| `checkChatReady(expectedUrl)` | チャット画面の準備状態・URL 一致判定 | `{ ready, urlMatched, sessionState, currentUrl }` |
| `inspectReloadSafety()` | 自動リロード実行前の DOM 安全性判定 | `{ isGenerating, hasDraft, draftLength, isDialogOpen, visibilityState, hasFocus, currentUrl }` |

### 4.4 設定画面（`src/settings.html` / `src/settings.js`）の切り分け

設定画面は「共通枠組み＋プロバイダ固有セクション」の宣言的構成とする。

- **共通セクション（全プロバイダ表示）**：
  - 動作タイマー・基本設定、プラグイン動画・セリフ管理、PNGTuber リップシンク設定
  - 効果音（SE）・外部 TTS ブリッジ設定（**＋マスコットごとの声質設定欄：`voice` / `caption` / `speaker`**）
  - 外部 STT ブリッジ設定（録音方式・PTT キー・無音検知）
  - 内蔵 MCP サーバー連携（ポート既定値・設定スニペットのキー名 `muse-mascot` / `gemini-mascot`・ツール説明・**送信レート上限の現在値表示**を `ProviderSpec` から動的描画）
  - アップデート通知
- **プロバイダ固有セクション（`data-capability="..."` 属性で表示制御）**：
  - **Muse 固有**：
    - アバター名（読取専用＋「Muse 本体と自動同期」バッジ）
    - 利用枠ゲージ（残量 %）に関する案内
    - ライブつぶやき（ウェイク方式）設定カード
  - **Gemini 固有**：
    - アバター名（手動編集入力欄・最大 24 文字）
    - デフォルト起動先 URL（通常 `/app` または専用 Gem `/gem/...`、「今開いているページを登録」ボタン）
    - モデル表示ポリシー注記（「モデル選択はセッション画面で手動切替してください。ネームプレートには現在の選択モデルを表示します」）

---

## 5. データフォルダ分離・既存環境互換設計

### 5.1 最上位原則：既存データフォルダパスの維持

既存ユーザーのログイン済みセッションが破棄されると再ログインが発生し、それ自体が bot チェックや本人確認を誘発する。したがって、**データフォルダの互換性維持は利便性だけでなくアカウント安全に直結する最上位級の要件**として扱う。

| プロバイダ | 通常モード（インストーラ版）の保存先 | ポータブルモード（`.exe` 隣に `portable.flag` または `avatars/` 配置時） |
| :--- | :--- | :--- |
| **Muse** (`--provider=muse` / 引数なし) | `%LOCALAPPDATA%\works.mowthow.muse.gadgets\` | `<exe_dir>\data\muse\`（既存互換：`<exe_dir>\avatars\` または `<exe_dir>\gadget_config.json` が直下に存在する場合は、`avatars`・設定ファイルとも旧直下配置を Muse 領域として優先読込する） |
| **Gemini** (`--provider=gemini`) | `%LOCALAPPDATA%\works.mowthow.gemini.gadgets\` | `<exe_dir>\data\gemini\` |

各プロバイダフォルダ内部のファイル構成は両者で統一する：

```text
<provider_data_dir>/
├─ gadget_config.json        # ウィンドウ位置・サイズ・ホットキー・MCP設定・起動URL等
├─ avatars/
│  ├─ setting.json           # 動作タイマー・TTS(voice/caption/speaker)・STT・SE設定
│  ├─ *.mp4 / lipsync/       # 基本動画・リップシンク素材（インスタンス別保持）
│  └─ plugin/
│     ├─ quotes.json         # 独り言セリフ・プラグイン動画設定
│     ├─ live_quotes.json    # ライブつぶやきプール
│     └─ *.mp4               # プラグイン動画
├─ EBWebView/                # main / settings ウィンドウ専用 WebView2 データ（B案で明示分離）
├─ webview2_session/         # セッション WebView 専用 Cookie / ログインセッション
└─ logs/                     # リカバリ・チャレンジ検知・レート制限ログ
```

### 5.2 将来リネーム時の安全ポリシー

- 正式名称（有力候補：`Desktop Mascot for PersonalAI`）が決定した際は、**表示名（`productName`・ウィンドウタイトル・ショートカット表示名）のみを変更し、Tauri `identifier` およびプロバイダ別データフォルダパスは据え置く**ことを第一推奨とする。
- 万一将来的に識別子変更や `providers/muse` 形式へのデータ移行を実施する場合は、以下を必須要件とする（直接移動・旧フォルダ削除は禁止）：
  1. 既存フォルダを **コピー** して新フォルダを構築する。
  2. 旧フォルダは削除せず **残置** する（ログインセッション復旧の安全網）。
  3. 検証失敗時は新フォルダを使わず旧フォルダへ自動 **ロールバック** する。
- ※ `providers/<id>` 形式へのディレクトリ整理は、上記安全条件を満たせる場合の任意の後片付けタスクとして将来メモに留める。

---

## 6. アカウント安全設計（最上位制約）

マスコットは利用者本人のログイン済みセッション上で動作する。特に Google アカウントは Gmail・写真・認証基盤まで紐づく生活インフラであり、自動化による誤検知・凍結リスクを最小化するため、以下を **プロバイダ共通の Rust 基盤側で強制** する。

### 6.1 共通送信レートリミッター（`src-tauri/src/rate_limiter.rs` 設計）

すべての自動送信系（MCP 送信・ライブつぶやきウェイク・将来の自動送信機能）は、セッションブリッジ `send_message` を呼ぶ直前に共通の `SendRateLimiter` ゲートを通過させる。

| 送信経路 | レート制限仕様 | 既定状態（オプトイン） |
| :--- | :--- | :--- |
| **MCP 送信** (`*_send_message`) | **最小間隔 10 秒** ／ **1 分あたり最大 3 件** ／ **1 時間あたり最大 30 件**（スライディングウィンドウで厳密評価） | **既定 OFF**（設定画面で明示的に有効化＋Bearer トークン必須） |
| **自動送信系（ライブつぶやきウェイク等）** | 既存ガード維持（**最小間隔 60 分** ／ **1 日最大 6 回** ／ **静穏時間抑止**） | **既定 OFF**（設定画面で明示的に有効化） |
| **手動送信**（クイック入力バー・選択肢ボタンクリック・セッション画面直接入力） | **制限対象外**（人間の操作は縛らない） | — |

- **超過時の挙動**：
  - MCP 経由で上限超過した場合は送信せず、残り待機秒数を含む明示的エラーを MCP クライアントへ返却し、ログへ記録する。
  - 自動送信系で上限超過した場合は静かにスキップし、リトライ連打を行わない。
- **重要原則（擬態の禁止）**：
  - レート上限の目的は **「クライアントやエージェントの暴走・誤連投の防止」** である。
  - サービス側のボット検知を欺く目的の擬態（人間らしく見せるランダム遅延やマウス軌跡偽装等）は **一切実装しない**。

### 6.2 チャレンジ検知・自動停止・本人引き渡し仕様

CAPTCHA・Cloudflare チャレンジ・Google の「異常なトラフィック（Unusual Traffic）」・2FA・本人確認画面等を検知した場合、回避を試みず即座に自動化を完全停止して利用者本人へ引き渡す。

```mermaid
stateDiagram-v2
  [*] --> Normal
  Normal --> ChallengeBlocked: detectChallenge() が検知\n(CAPTCHA / botチェック / 2FA / 本人確認)
  ChallengeBlocked --> ChallengeBlocked: 自動送信・ポーリング・自動リロードを全拒否\n(自動再開は一切行わない)
  ChallengeBlocked --> Normal: 利用者がセッション画面で手動対応後、\nマスコットUI/トレイから明示的に「再開」操作\nかつ detectChallenge() == false を確認
```

- **検知方針（Fail-Safe 原則：「疑わしきは止める」）**：
  - チャレンジ検知は DOM や URL のシグナルに依存するため、誤検知（False Positive）も見逃し（False Negative）も理論上ゼロにはならない。
  - **設計原則として「疑わしきは止める（安全側へ倒す）」を採用する**。止めすぎは本人が手動解除する手間で済むが、見逃しによる自動化継続はアカウント凍結リスクへ直結するためである。
- **検知対象（アダプタ別ルール）**：
  - 共通：reCAPTCHA / hCaptcha / Cloudflare Turnstile 等のチャレンジ iframe・要素・タイトル
  - Gemini アダプタ：`google.com/sorry`、異常トラフィック警告画面、`accounts.google.com` の 2FA／本人確認チャレンジ画面
  - Muse アダプタ：Meta / Muse 認証チャレンジ・セキュリティチェック画面
- **検知時の必須アクション**：
  1. **即停止**：MCP 送信・自動ウェイク・定期ポーリング・自動リロードを即座に全停止し、進行中の MCP ジョブは失敗（理由明記）で終了する。
  2. **自動再開の禁止**：タイマーやページ遷移だけで自動復帰させない。**本人が明示的に解除操作（「連携を再開」ボタン／トレイメニュー）を行うまで停止状態を維持**する。
  3. **事実の可視化と記録**：
     - ログファイル（`logs/`）へ検知時刻・種別・URL・理由を記録する。
     - マスコットの吹き出しで「確認画面（CAPTCHA / 本人確認）を検知したため自動連携を停止しました。セッション画面で手動対応してください」と通知する。
     - マスコット外周の枠色を **警告色（赤）** に固定し、ステータス表示へ「要手動確認（停止中）」を明示する。
  4. **本人へ引き渡し**：回避・自動クリック・自動認証は一切試行せず、利用者がセッション画面を開いて直接操作できる導線のみを提供する。

### 6.3 Gemini Web モデル選択ポリシー（手動限定）

- Gemini Web のモデル選択は **利用者本人がセッション画面で手動切替するもの** とする。
- MCP の `gemini_send_message` へモデル指定パラメータを追加するなど、機械がモデルを自動切替する機能は実装しない。
- マスコットの役割は、現在選択されているモデル名を DOM から読み取りネームプレートへ可視化すること（Phase 2b 仕様）までとする。

### 6.4 README / 配布ページへの注意書き宿題

合流実装フェーズの完了時（README・配布ページ更新タイミング）に、以下の趣旨の注意書きを `README.md` および公式配布ページの目立つ位置へ必ず記載する。

> **自動連携機能・アカウント利用に関するご注意**
> 本アプリは利用者がログインした公式 Web 画面をローカル環境から補助する非公式ツールです。MCP 連携・自動つぶやき等の自動送信機能は既定で無効（オプトイン）となっており、暴走防止のための送信レート上限を備えています。これらの機能の利用は、接続先各サービス（Muse / Google Gemini 等）の利用規約をご確認のうえ、利用者ご自身の判断と責任で行ってください。確認画面（CAPTCHA や本人確認等）が表示された場合は自動処理が停止しますので、画面の案内に従ってご自身で操作してください。

---

## 7. TTS / STT 共有アーキテクチャ

2 マスコット同時起動時、両プロセスは同じローカルブリッジ（TTS `:8080`、STT `:8081`）を共有する。

### 7.1 TTS 共有設計（`LocalTTSBridge` :8080）

#### (1) `LocalTTSBridge` 連携改修要件（後方互換・配布順非依存）

現行 `LocalTTSBridge/server.py`（v0.3.1）に対して以下の拡張を定義する。

1. **リクエスト単位の声質上書き（マスコットごとの声の使い分け）**
   - `POST /tts` の JSON ボディ（および任意クエリ）を以下の通り拡張する：
     ```json
     {
       "text": "読み上げるテキスト",
       "voice": "secretary",
       "caption": "明るい女性の声。落ち着いた話し方。",
       "speaker": 3,
       "priority": "reply",
       "max_wait_sec": 30,
       "client_id": "muse"
     }
     ```
   - `voice` / `caption`（Irodori-TTS 向け）、`speaker`（VOICEVOX 向け）は **未指定または空ならブリッジ側 `config.json` の既定値を使用**（完全後方互換）。
   - 可能であれば `GET /voices`（利用可能な参照音声一覧・VOICEVOX 話者一覧）も提供し、マスコット設定画面から選びやすくする（未実装旧ブリッジでもテキスト入力フォールバックで動作）。
2. **感情タグ・装飾テキストの読み上げ前正規化**
   - `text_normalizer.py` に、感情タグや装飾記法（例：`[happy]`, `(笑)`, `【お知らせ】` 等の対象タグ仕様を定義）を旧モデル・VOICEVOX 等でそのまま読み上げないよう除去・正規化するフィルタを追加する。
3. **優先度付き直列キュー（ブリッジ側集約）**
   - 優先度：`reply`（ユーザー返信：最優先） ＞ `notice`（システム通知・エラー・アップデート通知） ＞ `monologue`（独り言・ライブつぶやき・タッチ反応）。
   - **鮮度切れ破棄（TTL）**：`monologue` はキュー待ち時間が **30 秒（既定 `max_wait_sec=30`）を超過したら合成せず破棄** し、クライアント側での誤リトライを防ぐため **`HTTP 204 No Content`** を返却する（マスコット側は 204 を「鮮度切れスキップ」として扱い、無音で通常継続する）。
   - `priority` / `max_wait_sec` 未指定リクエストは既定 `reply`（または通常優先度）として従来通り処理する。
4. **配布順非依存の互換契約**
   - **旧マスコット ＋ 新 LocalTTSBridge**：`text/plain` 送信でも従来通り既定ボイス・既定優先度で動作する。
   - **新マスコット ＋ 旧 LocalTTSBridge**：
     - 旧ブリッジ（v0.3.1）は `application/json` の未知キー（`voice`, `caption`, `priority`, `max_wait_sec`, `client_id`）を無視して `text` と `speaker` だけを解釈するため、**そのままエラーなく音声合成が通る**（マスコット設定画面では `/health` の機能フラグ／バージョンを見て「声の個別指定は LocalTTSBridge vX.Y.Z 以降で有効」と案内する）。

#### (2) クライアント間音声再生の重なり防止（再生ターン調停）

`LocalTTSBridge` は MP3 バイナリを返却し、実際の音声出力（`HTMLAudioElement`＋リップシンク解析）は各マスコットプロセス側で行う。そのため **合成キューだけでは「マスコット A が 5 秒間の MP3 を再生している途中で、マスコット B の合成が完了して同時に鳴り始める」重なりが発生し得る**。

これを防ぐため、2 段構えの再生ターン調停と明確な割り込み（バージイン）規則を採用する：

- **基本方式（新 LocalTTSBridge 対応時）**：`LocalTTSBridge` に軽量な再生ターンリース API（`POST /tts/playback/acquire` `{ client_id, priority, max_wait_sec, lease_sec }` ／ `POST /tts/playback/renew` `{ lease_id, extend_sec }` ／ `POST /tts/playback/release` `{ lease_id }`）を設ける。
  - マスコットは MP3 取得後、再生直前に `acquire` でターンを取得し、再生終了・停止・キャンセル時に即 `release` する。
  - **再生途中の割り込み防止（リース自動延長）**：初回 `acquire` 時は **再生時間（`audio.duration` が読める場合は `ceil(duration) + 5` 秒、取得前は既定 15 秒）** でリースを要求し、長文再生等で再生が継続している間は **5 秒間隔のハートビート（`/tts/playback/renew`）でリースを延長** する。これにより再生途中で TTL 失効して他方が割り込む事態を確実に防ぎつつ、プロセス異常終了時は未更新 TTL（最大 20〜30 秒）で自動解放されてデッドロックしない。
  - `monologue` は待機中に 30 秒超過したら再生せず静かに破棄する。
- **バージイン（割り込み）規則**：
  - **`monologue` 再生中に `reply`（ユーザー返信）が来た場合：バージイン可（`monologue` を中断して `reply` を即優先）**。
    - `reply` からの `acquire` を受けたブリッジは、現在 `monologue` が保持しているリースに `preempted: true` フラグを立てる。
    - `monologue` 再生側はハートビート応答（または軽量ポーリング）で `preempted: true` を検知した瞬間に `stopTtsPlayback()` を実行して即 `release` し、`reply` 側を待たせずに再生開始させる（`monologue` 側が応答しない場合も短い猶予（例：1 秒）後に `reply` へターンを移譲）。
  - **`reply` 再生中の割り込み：禁止**。`reply` は最後まで喋り切り、後続の `reply` / `notice` は直列待ち、`monologue` は待ち 30 秒超過で破棄とする。
  - **`notice` 再生中**：`monologue` からは割り込めない。`reply` からは完了待ちまたは優先取得（実装簡潔性を優先し、`monologue` のみバージイン対象、`reply`・`notice` は非中断で統一する）。
- **フォールバック方式（旧 LocalTTSBridge 利用時）**：`/tts/playback/acquire` が `404` を返した場合は、マスコット Rust 側で Windows Named Mutex（`Local\DesktopMascot_TTS_Playback`）による簡易直列再生へ自動フォールバックし、旧ブリッジ環境でも 2 マスコットの声が重ならないようにする（`monologue` は待機上限超過でスキップ）。

#### (3) マスコット別の声設定

各マスコットの `avatars/setting.json` の `tts` セクションに以下を追加する（プロバイダ別フォルダに保存されるため自然に分離される）：

```json
"tts": {
  "enabled": false,
  "endpoint_url": "http://127.0.0.1:8080/tts",
  "timeout_sec": 30,
  "voice": "",
  "caption": "",
  "speaker": null
}
```

### 7.2 STT 共有設計（`LocalSTTBridge` :8081）

- **入力振り分け規則**：現行方式を踏襲し、**「マイクボタンを押した側、またはウィンドウフォーカスがある状態で PTT キーを押した側のマスコット」** が音声入力を受け取り、自身のチャットへ入力する。
- **同時録音ブロック（B案プロセス間排他）**：
  - 録音開始直前に Rust 側で Windows Named Mutex（`Local\DesktopMascot_STT_Recording`）を非ブロッキング（待機 0ms）で取得試行する。
  - 既に別マスコットが録音中の場合は取得失敗となり、新規録音を開始せずステータス表示へ固定文言 **「もう片方のマスコットが音声入力中です（終了後にもう一度お試しください）」** を表示して安全にブロックする。
  - 録音終了・キャンセル時に Mutex を解放する。仮に録音中のマスコットがクラッシュしても OS カーネルが `WAIT_ABANDONED` として自動解放するため、他方が永続ロックされることはない。
- **将来メモ（現時点では実装しない）**：グローバルホットキーでどちらのマスコットへ話すか振り分ける機能は、自動化を増やさない方針および現行の操作性との兼ね合いから、今回は実装対象外とする。

### 7.3 2 マスコット間の独り言吹き出し同時発火の排他・間引き設計

TTS を無効（無音運用）にしている場合や TTS 再生調停とは別に、**2 体のマスコットが同時に IDLE 独り言・ライブつぶやきの吹き出しを出すと画面上が騒がしくなる** 問題がある。

- **対象**：自動発火する独り言吹き出し（IDLE 放置アクション・ライブつぶやき）。※ユーザーへのチャット返信、手動クリック反応、エラー・チャレンジ警告通知は対象外（常に即表示）。
- **排他・間引きルール（プロセス間共有クールダウン）**：
  - 共有状態はプロバイダ中立の一時領域である **`%TEMP%\desktop_mascot_monologue_turn.json`** に一本化し、Windows Named Mutex `Local\DesktopMascot_Monologue_Bubble` で保護しつつ `{ "provider": "muse", "shown_at_epoch_ms": ..., "expires_at_epoch_ms": ... }` を記録する（一時クールダウン用途のため OS 再起動で消えて問題なく、特定プロバイダのデータフォルダへの間借りやポータブルモード時の揺れも発生しない）。
  - 片方が独り言吹き出しを発火する直前に共有状態を確認し、**もう片方の独り言表示中、または直前の独り言終了から共有クールダウン時間（既定 45 秒、設定または定数で調整可能）以内** であれば、今回の独り言発火を静かにスキップ（間引き）して次の IDLE 周期へ回す。
  - 共有ファイルが読めない・壊れている場合は通常通り発火へフォールバックし、独り言機能自体が詰まらないようにする。

---

## 8. 段階的合流ロードマップ（実装フェーズ計画）

本設計書の合意後、実装は以下の 5 ステージで段階的に進める（最終本体は `desktop-mascot-for-muse`）。

> **重要（Stage 2 単体リリースと様子見期間）**：既存ユーザーへの回帰リスクが最も高いのは **Stage 2（Muse 版への動的 `main` ウィンドウ導入＋`__MASCOT_*` ブリッジ分離＋安全ゲート導入）** である。Stage 2 は Gemini 合流（Stage 3）と混ぜず **Stage 2 単体でリリースし、既存 Muse 環境での一定期間の実運用・安定確認（様子見期間）を経てから Stage 3 へ進む**。

| Stage | 対象リポジトリ | 実施内容 | 完了条件（ゲート） | ロールバック可否（旧版復帰） |
| :--- | :--- | :--- | :--- | :--- |
| **Stage 0** *(本フェーズ)* | `desktop-mascot-for-gemini` | 合流設計書 `docs/MERGE_DESIGN.md` の策定・Muse レビュー・PR マージ | Muse 合意・ユーザー承認・PR 完了 | **可（影響なし）**：ドキュメントのみのためコード影響ゼロ |
| **Stage 1** | `LocalTTSBridge` | `POST /tts` の `voice` / `caption` / `priority` / `max_wait_sec` 拡張、感情タグ除去正規化、優先度付き直列キュー、再生ターンリース API（`/acquire`・`/renew`・`/release`・バージイン対応、すべて後方互換） | `LocalTTSBridge` 単体テスト全通過＋旧マスコットからの後方互換動作確認 | **可（即時）**：`config.json` 互換維持。旧版 LocalTTSBridge へ戻しても新旧マスコット双方と動作 |
| **Stage 2** | `desktop-mascot-for-muse` | ① `provider.rs`（`ProviderSpec::Muse`）導入 ② `session_bridge.js` を `bridge_core.js` + `adapters/muse_adapter.js`（`__MASCOT_*` 統一）へ分離 ③ 共通 `SendRateLimiter`・`ChallengeGate` 実装 ④ `main`/`session`/`settings` 全ウィンドウ動的 `data_directory` 明示分離 ⑤ STT/TTS 排他・独り言間引き・ボイス設定・ログ分離・多重起動前面化追加 | ① Muse 単体で既存 3 層テスト（`npm test`）全通過 ② **セッション画面リロード／再起動で新ブリッジ（`__MASCOT_*`）が確実に注入されること** ③ **旧設定・旧プロファイル（既存ログインセッション含む）のまま起動して壊れないこと** ④ **Stage 2 単体リリース＋実運用様子見期間で回帰なしを確認** | **可（即時）**：データフォルダパス据え置き、`gadget_config.json` / `setting.json` は追加フィールドのみで旧版は未知キーを無視して安全に読み込み可能 |
| **Stage 3** | `desktop-mascot-for-muse` | ① `adapters/gemini_adapter.js` 合流 ② `ProviderSpec::Gemini`・`--provider=gemini` 引数・プロバイダ別多重起動防止＋前面化・プロバイダ別自動起動登録・更新チェック代表制 ③ Gemini 設定セクション（専用 Gem URL・手動アバター名・モデル表示）④ トレイ相互起動メニュー・インストーラショートカット 2 本 | 3 層自動テスト全通過＋**Muse / Gemini 2 マスコット同時起動の実機＆CUA GUI 検証**（TTS 優先度直列化・バージイン・STT 排他・独り言間引き・MCP 18765/18766 独立稼働・更新チェック非競合・レート制限・チャレンジ停止） | **可（即時）**：Muse / Gemini のデータフォルダは完全独立のため、Stage 2 版 Muse と旧独立版 Gemini へそのまま切り戻し可能 |
| **Stage 4** | `desktop-mascot-for-muse` / `desktop-mascot-for-gemini` / 配布ページ | ① `README.md`・`docs/SPEC.md`・`docs/CUSTOMIZE.md`・公式配布ページへアカウント安全注意書きと 2 マスコット運用ガイドを反映 ② 正式名称確定後に表示名反映（**識別子・データフォルダ据え置き**） ③ `desktop-mascot-for-gemini` リポジトリへ統合先移行案内を記載 | リリース前チェックリスト全通過・Muse へリリース報告 | **可（条件付き）**：表示名のみ変更・識別子据え置きであれば即時ロールバック可（※万一識別子変更を行う場合は §5.2 のコピー＋旧残置ルールによりロールバック担保） |

- **任意オプション（Stage 2 着手前の最小 PoC）**：もし Muse 本体の改修に入る前に境界の妥当性を小規模検証したい場合のみ、`desktop-mascot-for-gemini` 側で `bridge_core.js` + `gemini_adapter.js` 分離の最小 PoC を行う選択肢を許容する（ただし二重メンテを避けるため、本格実装は Stage 2 の Muse 本体側で行う）。

---

## 9. 付録：PR 用「プロバイダ差分／共通」切り分けメモ

本設計フェーズ（Issue #8）で整理した「プロバイダ差分／共通」の最終切り分けサマリは以下の通り。

- **共通側へ寄せるもの**
  - `src-tauri/src/bridge_core.js`（Title Bridge 通信・チャンク分割・外部リンク遮断・ディスパッチャ）
  - `src-tauri/src/rate_limiter.rs`（MCP / 自動ウェイク共通レート上限・擬態禁止原則）
  - チャレンジ検知停止ゲート（自動送信・ポーリング・リロード全停止・明示解除のみ復帰）
  - `src-tauri/src/mcp_server.rs`（HTTP/JSON-RPC・認証・ジョブ状態機械。ポート／ツール名のみ `ProviderSpec` 注入）
  - `src/main.js` の同期サイクル・吹き出し・アバター動画／リップシンク再生・クイック入力・TTS/STT 制御（`src/stt_audio.js` 含む）
  - `src/settings.html` / `src/settings.js` の共通枠組み・永続化エンジン
  - `LocalTTSBridge` 連携（優先度付き直列キュー・再生ターンリース／自動延長・バージイン・タグ除去）、STT プロセス間録音排他（OS Named Mutex）、独り言吹き出しのプロセス間クールダウン間引き、更新チェック代表制・排他制御
- **プロバイダ差分側へ閉じ込めるもの**
  - `src-tauri/src/provider.rs` の各 `ProviderSpec`（初期 URL・許可ホスト・既定ホットキー M/G・既定 MCP ポート 18765/18766・ツール名・既存データフォルダ名・`ProviderCapabilities`）
  - `src-tauri/src/adapters/muse_adapter.js` / `src-tauri/src/adapters/gemini_adapter.js`（DOM セレクタ・メッセージ／選択肢抽出・入力注入・状態判定・利用枠 vs モデル名取得・チャレンジ画面判定）
  - `src/settings.html` / `src/settings.js` の `data-capability` 駆動プロバイダ固有セクション（Muse: 利用枠・自動同期アバター名・ライブつぶやき ／ Gemini: 専用 Gem URL・手動アバター名・モデル手動切替注記）
  - 各プロバイダの永続データフォルダ（`%LOCALAPPDATA%\works.mowthow.muse.gadgets` / `%LOCALAPPDATA%\works.mowthow.gemini.gadgets` 配下のプロファイル・設定・アバター素材・TTS ボイス設定）
