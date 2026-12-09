import { quotaJa } from "./account-quota";
import { replyErrorsJa } from "./reply-errors";
import { usageJa } from "./usage";
import { doctorWorkflowJa } from "./doctor-workflow";
/**
 * Locale dictionaries for the renderer. Static, bundled resources only —
 * no machine translation, no remote dictionaries, no HTTP backends.
 * Main-process code imports the dictionaries directly (no i18next there).
 */
import { enUS } from "./en-US";
import { mcpJa } from "./mcp-ja";
import { settingsJa } from "./settings-surface";
import { zhCN, type Dictionary } from "./zh-CN";

export type { Dictionary } from "./zh-CN";
export { zhCN, enUS };

export const localeResources = {
  "zh-CN": { translation: zhCN },
  "en-US": { translation: enUS },
  "ja-JP": {
    translation: {
      ...enUS,
      replyErrors: replyErrorsJa,
      usage: usageJa,
      accountQuota: quotaJa,
      settingsSurface: settingsJa,
      mcp: mcpJa,
      sessionList: {
        ...enUS.sessionList,
        sidebarMore: "展開して表示",
        sidebarLoading: "読み込み中…",
        projectPinUnconfirmed: "SDK からプロジェクトのピン留め更新結果を取得できませんでした。",
        projectOrderChanged: "プロジェクト一覧が変更されました。再読み込み後にドラッグしてください。",
        projectOrderUnconfirmed: "一部のプロジェクトで並び順の変更を確認できませんでした",
        projectOrderOverflow: "プロジェクトの並び順が安全な整数の範囲を超えました。",
        sidebarRetry: "再試行",
      },
      settings: {
        ...enUS.settings,
        about: {
          ...enUS.settings.about,
          title: "BosAgent について",
          tagline: "パソコンから離れても、作業を把握できます。",
          appTagline: "ローカルで作業し、自分で管理。",
          version: "バージョン",
          information: "アプリ情報",
          runtime: "ランタイム",
          runtimeDescription: "組み込みエージェントランタイム",
          update: "アプリの更新",
          updateUnavailable: "更新サービスはまだ接続されていません。",
          checkUpdates: "更新を確認",
          documentation: "ドキュメント",
          documentationUnavailable: "ドキュメントはまだ接続されていません。",
          openDocumentation: "ドキュメントを開く",
          feedback: "フィードバック",
          feedbackUnavailable: "フィードバック機能はまだ接続されていません。",
          sendFeedback: "フィードバックを送信",
        },
        title: "設定",
        categoriesAria: "設定カテゴリ",
        categories: {
          ...enUS.settings.categories,
          general: {
            label: "一般",
            description: settingsJa.generalDescription,
          },
          model: {
            label: "モデルと認証情報",
            description: enUS.settings.categories.model.description,
          },
          about: {
            label: "アプリについて",
            description: enUS.settings.categories.about.description,
          },
          mcp: {
            label: "MCP",
            description: "MCP サーバーを設定して、モデルが利用できるツールを追加します。",
          },
          archived: {
            label: "アーカイブ済みチャット",
            description: enUS.settings.categories.archived.description,
          },
          runtime: {
            label: "ランタイム環境",
            description: enUS.settings.categories.runtime.description,
          },
        },
      },
      doctor: {
        ...doctorWorkflowJa,
        title: "Doctor",
        privacyNotice: "端末にのみ保存。パスワードやキーは入力しないでください。",
        targetLabel: "関連する対象",
        withoutSession: "会話を関連付けずに続ける",
        targetApplication: "アプリ全体",
        targetSession: "セッション：{{title}}",
        targetMissing: "以前選択したセッションが一覧にありません。選び直してください。",
        noteLabel: "問題の説明",
        notePlaceholder: "問題を説明してください（任意）",
        captureAction: "記録を保存",
        capturing: "保存中…",
        loadingRecords: "ローカルの問題記録を読み取り中…",
        savedTitle: "この端末に保存しました",
        savedTime: "保存日時",
        archiveNotice: "記録を保存しました。ZIPは別途確認して保存してください。送信していません。",
        archiveHelp: "問題の説明と診断参照です。診断パッケージではありません。",
        savedLocationTitle: "保存場所",
        savedLocationBody: "現在のアプリデータフォルダー内の相対パス：",
        status_partial: "一部の手がかりあり",
        status_unavailable: "手がかりなし",
        statusUnavailable: "現在ローカルの記録を読み取れません",
        viewDetails: "調査の手がかり",
        newIssue: "新規記録",
        done: "完了",
        historyTitle: "履歴",
        historyEmpty: "保存した問題の記録はまだありません",
        noNote: "問題の説明なし",
        draftResume: "下書きを再開",
        technicalTitle: "技術情報",
        notRecorded: "未記録",
        notApplicable: "該当なし",
        noRuntime: "ランタイム識別子を取得できませんでした",
        caseId: "記録 ID",
        evidenceId: "手がかり ID",
        caseWatermark: "記録の境界（Watermark）",
        caseSessionRef: "セッションハッシュ参照",
        caseBootId: "起動 ID",
        caseBuildRef: "ビルド参照",
        caseRuntimeRef: "ランタイム参照",
        detailsTitle: "調査の手がかり",
        eventsTitle: "記録されたアクティビティ",
        eventsEmpty: "このページに一致するアクティビティはありません",
        eventsUnavailableTitle: "現在アクティビティを読み取れません",
        loadingEvents: "保存済みのアクティビティを読み取り中…",
        eventFields: "元のフィールド",
        eventSequence: "#{{seq}}",
        pageLabel: "{{page}} ページ · {{count}} 件",
        filterLabel: "アクティビティを絞り込む",
        filterAll: "すべてのアクティビティ",
        pagePrev: "前へ",
        pageNext: "次へ",
        firstPage: "最初のページから読み直す",
        retry: "再試行",
        back: "戻る",
        close: "閉じる",
        gapsTitle: "記録の制限",
        sensitiveNoteRecovery:
          "機密情報を削除してから保存し直してください。すべての機密情報を自動検出できるとは限りません。",
        aboutFeedbackDescription:
          "Doctor で問題を記録し、ローカルの調査の手がかりを確認します",
        eventNames: {
          ...doctorWorkflowJa.hostEventNames,
          provenance_gap: "出所情報の欠落",
          execution_observed: "実行の出所",
          execution_input: "実行への入力受信",
          execution_ended: "実行終了の記録",
          message_observed: "メッセージの変化",
          tool_observed: "ツールの変化",
          input_consumed: "入力の読み取り",
          history_appended: "履歴への追記",
          diagnostics_loss: "診断記録の欠落",
        },
        issues: {
          missing: "この部分の診断記録が見つかりません",
          expired: "この部分の診断記録は期限切れです",
          cleared: "この部分の診断記録は削除されています",
          corrupt: "この部分の診断記録は破損しているため読み取れません",
          unsupported: "現在のバージョンではこの資料を読み取れません",
          unsealed: "診断記録は正常に確定しておらず、不完全な可能性があります",
          scan_limit: "走査上限に達したため読み取りを停止しました",
          not_recorded: "この対象のアクティビティは記録されていません",
          writer_unavailable: "診断記録の書き込み機能を現在利用できません",
          unavailable: "現在診断サービスまたはストレージにアクセスできません",
          capacity: "診断ストレージの容量上限に達しています",
          pending: "一部の診断記録はまだ処理中です",
          host_not_covered: "ホストシステムのアクティビティは記録していません",
          renderer_not_covered: "レンダラーのアクティビティは記録していません",
          native_history_not_read: "ネイティブの業務履歴は読み取っていません",
          previous_boots_not_included: "以前のアプリ起動時の記録は含まれません",
          object_identity_unconfirmed: "元の対象を確認できません。セッション範囲を保持し、現在の対象を元の現場とは扱いません。",
        },
        errors: {
          sensitive_note:
            "説明にキー、トークン、パスワードなどが含まれる可能性があるため、今回は保存していません。",
          conflict:
            "ローカルの記録が変更されたため、操作を完了できませんでした。ローカルの記録を更新してから保存し直してください。",
          missing: "この問題の記録が見つかりません。履歴に戻り、別の記録を選んでください。",
          busy: "ローカルの記録を処理中です。少し待ってから再試行してください。",
          capacity:
            "診断記録を保存できません。ストレージを確認して再試行してください。",
          storage_capacity: "診断記録の保存容量が不足しています。ディスクの空き容量を確認してください。既存の記録は保持されています。",
      unavailable: "現在ローカルの問題記録にアクセスできません。後で再試行してください。",
          invalid: "このリクエストを処理できませんでした。問題の記録に戻って再試行してください。",
          unknown: "操作を完了できませんでした。再試行してください。",
        },
      } satisfies Dictionary["doctor"],
    },
  },
} as const;
