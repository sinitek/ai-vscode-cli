import { DIALOG_SHELL_STYLES } from "../modalComponents";
import { getMarkdownStyles } from "./markdown";

export const ACCEPTANCE_PLAN_DIALOG_STYLES = `
      [id="acceptancePlanOverlay"] { z-index: 120; }
      [id="acceptancePlanNameOverlay"],
      [id="acceptancePlanDeleteOverlay"] { z-index: 130; }
      .acceptance-plan-delete[hidden] { display: none; }
      .acceptance-plan-modal {
        width: min(520px, 90vw);
        max-height: 85vh;
      }
      .acceptance-plan-modal .action-button,
      .acceptance-plan-name-modal .action-button {
        border: 1px solid transparent;
        border-radius: 4px;
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        padding: 4px 12px;
        cursor: pointer;
        font: inherit;
      }
      .acceptance-plan-modal .secondary,
      .acceptance-plan-name-modal .secondary {
        background: var(--vscode-button-secondaryBackground);
        color: var(--vscode-button-secondaryForeground);
      }
      /* 弹窗自身留白交给内容区，避免外层与内容区叠加出 32px 内缩。 */
      .acceptance-plan-modal > .modal-body,
      .acceptance-plan-modal:has(.acceptance-plan-actions) > .modal-body,
      .acceptance-plan-name-modal > .modal-body {
        padding: 0;
      }
      .acceptance-plan-body {
        display: flex;
        flex-direction: column;
        gap: 12px;
        min-height: 0;
        overflow: auto;
        padding: 12px 16px 16px;
      }
      .acceptance-plan-plan-row {
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: nowrap;
        min-width: 0;
      }
      .acceptance-plan-select {
        flex: 0 1 250px;
        width: 250px;
        max-width: 100%;
        min-width: 0;
        box-sizing: border-box;
        height: auto;
        min-height: 36px;
        line-height: 1.5;
        border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, var(--vscode-widget-border)));
        border-radius: 6px;
        background: var(--vscode-dropdown-background, var(--vscode-input-background));
        color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
        font: inherit;
        padding: 6px 8px;
      }
      .acceptance-plan-select:focus-visible,
      .acceptance-plan-input:focus-visible,
      .acceptance-plan-textarea:focus-visible {
        outline: 1px solid var(--vscode-focusBorder);
        outline-offset: 0;
      }
      .acceptance-plan-save,
      .acceptance-plan-delete {
        flex: 0 0 auto;
        width: auto;
        white-space: nowrap;
      }
      .acceptance-plan-field {
        display: flex;
        flex-direction: column;
        gap: 6px;
        min-width: 0;
      }
      .acceptance-plan-field > label,
      .acceptance-plan-name-desc {
        color: var(--vscode-foreground);
        font-size: 12px;
        font-weight: 600;
      }
      .acceptance-plan-name-desc {
        margin: 0;
        color: var(--vscode-descriptionForeground);
        font-weight: 400;
      }
      .acceptance-plan-input,
      .acceptance-plan-textarea {
        box-sizing: border-box;
        width: 100%;
        min-width: 0;
        border: 1px solid var(--vscode-input-border, var(--vscode-widget-border));
        border-radius: 6px;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        font: inherit;
        padding: 7px 9px;
      }
      .acceptance-plan-textarea {
        resize: vertical;
      }
      .acceptance-plan-checks {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
      }
      .acceptance-plan-check {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        min-width: 0;
        color: var(--vscode-foreground);
        font-size: 13px;
        line-height: 1.45;
      }
      .acceptance-plan-check input[type="checkbox"] {
        flex: 0 0 auto;
        margin: 2px 0 0;
      }
      .acceptance-plan-check label,
      .acceptance-plan-check-text {
        min-width: 0;
        overflow-wrap: anywhere;
        word-break: break-word;
      }
      .acceptance-plan-check-text {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .acceptance-plan-check-baseline label {
        font-weight: 600;
      }
      .acceptance-plan-check-hint {
        color: var(--vscode-descriptionForeground);
        font-size: 11px;
      }
      .acceptance-plan-check input[type="checkbox"]:disabled + .acceptance-plan-check-text label {
        color: var(--vscode-foreground);
        opacity: 1;
      }
      .acceptance-plan-check input[type="checkbox"]:disabled {
        opacity: 0.7;
      }
      .acceptance-plan-other-field {
        padding-left: 24px;
      }
      .acceptance-plan-error {
        color: var(--vscode-errorForeground);
        font-size: 12px;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .acceptance-plan-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
      }
      .acceptance-plan-name-modal {
        width: min(420px, 90vw);
      }
      .acceptance-plan-name-body {
        display: flex;
        flex-direction: column;
        gap: 12px;
        padding: 12px 16px 16px;
      }
      .acceptance-plan-modal.is-saving .acceptance-plan-body {
        opacity: 0.75;
      }
      .acceptance-plan-modal.is-saving .acceptance-plan-input,
      .acceptance-plan-modal.is-saving .acceptance-plan-select,
      .acceptance-plan-modal.is-saving .acceptance-plan-textarea {
        pointer-events: none;
      }
      @media (max-width: 560px) {
        .acceptance-plan-plan-row {
          flex-wrap: nowrap;
          gap: 8px;
        }
        .acceptance-plan-select {
          flex: 1 1 auto;
          width: auto;
          min-width: 0;
        }
        .acceptance-plan-save,
        .acceptance-plan-delete {
          flex: 0 0 auto;
          width: auto;
          white-space: nowrap;
        }
        .acceptance-plan-other-field {
          padding-left: 16px;
        }
      }
`;

export const OVERLAYS_MODALS_STYLES = `      /* Overlays / Modals */
${DIALOG_SHELL_STYLES}
      .scheduled-task-modal {
        width: 560px;
      }
      .scheduled-task-tabs {
        margin-bottom: 12px;
      }
      .scheduled-task-body {
        padding: 0 16px 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        overflow: auto;
      }
      .scheduled-task-panel {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .scheduled-task-panel[hidden] {
        display: none;
      }
      .scheduled-task-field {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .scheduled-task-field .interactive-mode-select {
        align-self: flex-start;
      }
      .scheduled-task-field label {
        color: var(--vscode-foreground);
        font-size: 12px;
        font-weight: 600;
      }
      .scheduled-task-input,
      .scheduled-task-prompt {
        box-sizing: border-box;
        width: 100%;
        border: 1px solid var(--vscode-input-border, var(--vscode-widget-border));
        border-radius: 6px;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        font: inherit;
        padding: 7px 9px;
      }
      .scheduled-task-prompt {
        resize: vertical;
        min-height: 100px;
      }
      .scheduled-task-input:focus,
      .scheduled-task-prompt:focus {
        outline: none;
        border-color: var(--vscode-focusBorder);
      }
      .scheduled-task-file-input {
        color: var(--vscode-foreground);
        font-size: 12px;
      }
      .scheduled-task-attachments {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .scheduled-task-attachment {
        max-width: 100%;
        padding: 3px 8px;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 5px;
        color: var(--vscode-descriptionForeground);
        font-size: 11px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .scheduled-task-error {
        color: var(--vscode-errorForeground);
        font-size: 12px;
        white-space: pre-wrap;
      }
      .scheduled-task-actions {
        display: flex;
        justify-content: flex-end;
      }
      .scheduled-task-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-height: min(440px, 55vh);
        overflow: auto;
      }
      .scheduled-task-empty {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
      }
      .scheduled-task-item {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
        padding: 9px 10px;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 6px;
        background: var(--vscode-editor-background);
      }
      .scheduled-task-meta {
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .scheduled-task-time,
      .scheduled-task-status {
        color: var(--vscode-descriptionForeground);
        font-size: 11px;
      }
      .scheduled-task-text {
        color: var(--vscode-foreground);
        font-size: 12px;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .scheduled-task-delete {
        flex: 0 0 auto;
        padding: 4px 7px;
        font-size: 11px;
      }

${ACCEPTANCE_PLAN_DIALOG_STYLES}
      .run-conflict-modal {
        width: 420px;
      }
      .run-conflict-body {
        padding: 0 16px 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-height: 0;
        overflow: auto;
      }
      .run-conflict-desc {
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
      }
      .run-conflict-preview {
        background: var(--vscode-editor-background);
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        padding: 8px;
        font-size: 12px;
        color: var(--vscode-foreground);
        max-height: 120px;
        overflow: auto;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .run-conflict-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        flex-wrap: wrap;
      }
      .run-conflict-actions [hidden] {
        display: none;
      }

      .add-model-modal {
        width: 400px;
      }
      .add-model-body {
        padding: 0 16px 12px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        min-height: 0;
        overflow: auto;
      }
      .add-model-row {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .add-model-row label {
        font-size: 13px;
        color: var(--vscode-foreground);
      }
      .model-input {
        width: 100%;
        padding: 6px 8px;
        border: 1px solid var(--vscode-input-border);
        border-radius: 4px;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        font-size: 13px;
        font-family: inherit;
      }
      .model-input:focus {
        outline: none;
        border-color: var(--vscode-focusBorder);
      }
      .add-model-error {
        color: var(--vscode-errorForeground);
        font-size: 12px;
        padding: 4px 0;
      }
      .add-model-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        flex-wrap: wrap;
      }
      .model-manager-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-height: 220px;
        overflow: auto;
      }
      .model-manager-empty {
        padding: 10px 12px;
        border: 1px dashed var(--vscode-widget-border);
        border-radius: 8px;
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
      }
      .model-manager-item {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        background: var(--vscode-editor-background);
      }
      .model-manager-meta {
        min-width: 0;
        flex: 1 1 auto;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .model-manager-name {
        min-width: 0;
        color: var(--vscode-foreground);
        font-size: 12px;
        word-break: break-all;
      }
      .model-manager-actions {
        display: inline-flex;
        align-items: center;
        justify-content: flex-end;
        gap: 6px;
        flex: 0 0 auto;
        flex-wrap: wrap;
        max-width: 180px;
      }
      .model-manager-button {
        height: 24px;
        padding: 0 8px;
        font-size: 12px;
      }
      .model-edit-hint {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
      }
      .run-queue-indicator {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 999px;
        padding: 2px 8px;
        background: var(--vscode-editorWidget-background);
        color: var(--vscode-foreground);
        font-size: 12px;
        cursor: pointer;
      }
      .run-queue-indicator:hover {
        background: var(--vscode-toolbar-hoverBackground);
      }
      .run-queue-count {
        color: var(--vscode-descriptionForeground);
      }
      .queue-modal {
        width: 520px;
      }
      .queue-body {
        padding: 12px 16px 16px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-height: 0;
        overflow: auto;
      }
      .queue-footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        flex-wrap: wrap;
      }
      .queue-empty {
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
      }
      .queue-item {
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        padding: 10px;
        background: var(--vscode-editor-background);
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .queue-text {
        font-size: 12px;
        white-space: pre-wrap;
        word-break: break-word;
        min-width: 0;
      }
      .queue-edit-input {
        width: 100%;
        min-height: 88px;
        max-height: 220px;
        resize: vertical;
        box-sizing: border-box;
        border: 1px solid var(--vscode-input-border, var(--vscode-widget-border));
        border-radius: 8px;
        background: var(--vscode-input-background, var(--vscode-editor-background));
        color: var(--vscode-input-foreground, var(--vscode-foreground));
        font-family: inherit;
        font-size: 12px;
        line-height: 1.5;
        padding: 8px;
      }
      .queue-edit-input:focus {
        outline: none;
        border-color: var(--vscode-focusBorder);
        box-shadow: 0 0 0 1px var(--vscode-focusBorder);
      }
      .queue-actions {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        flex-wrap: wrap;
      }
      .queue-edit-button {
        padding: 0 10px;
      }
      .queue-order-button {
        width: 26px;
        height: 26px;
        padding: 0;
        border-radius: 6px;
      }
      .queue-remove-button {
        width: 26px;
        height: 26px;
        padding: 0;
        border-radius: 6px;
      }
      .queue-remove-button .icon {
        width: 14px;
        height: 14px;
      }
      .run-prompt-modal {
        width: 560px;
      }
      .run-prompt-body {
        padding: 12px 16px 16px;
      }
      .run-prompt-preview {
        background: var(--vscode-editor-background);
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        padding: 10px;
        max-height: 360px;
        overflow: auto;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .run-prompt-item {
        padding: 10px;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 6px;
        background: var(--vscode-editorWidget-background);
      }
      .run-prompt-item-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 18px;
        margin-bottom: 6px;
        color: var(--vscode-descriptionForeground);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
      }
      .run-prompt-latest-badge {
        flex: 0 0 auto;
        padding: 1px 7px;
        border: 1px solid var(--vscode-focusBorder);
        border-radius: 999px;
        color: var(--vscode-foreground);
      }
      .run-prompt-item-content {
        color: var(--vscode-foreground);
        font-size: 12px;
        line-height: 1.5;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .run-prompt-empty {
        padding: 16px 8px;
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
        text-align: center;
      }
      .run-stream-modal {
        width: 760px;
      }
      .run-stream-body {
        padding: 12px 16px 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .run-stream-toolbar {
        display: flex;
        justify-content: flex-end;
      }
      .run-stream-preview {
        background: var(--vscode-editor-background);
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        padding: 8px;
        font-size: 12px;
        color: var(--vscode-foreground);
        height: min(56vh, 520px);
        overflow: auto;
        font-family: var(--vscode-editor-font-family, var(--vscode-font-family));
      }
      .run-stream-preview.run-stream-empty {
        color: var(--vscode-descriptionForeground);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .run-stream-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .run-stream-truncation {
        border: 1px solid var(--vscode-widget-border);
        border-radius: 6px;
        padding: 6px 8px;
        color: var(--vscode-descriptionForeground);
        background: var(--vscode-editorWidget-background);
      }
      .run-stream-item {
        border: 1px solid var(--vscode-widget-border);
        border-radius: 6px;
        background: var(--vscode-editorWidget-background);
      }
      .run-stream-item summary {
        list-style: none;
      }
      .run-stream-item summary::-webkit-details-marker {
        display: none;
      }
      .run-stream-item-summary {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        cursor: pointer;
      }
      .run-stream-item-summary:hover {
        background: var(--vscode-list-hoverBackground);
      }
      .run-stream-item-index {
        color: var(--vscode-descriptionForeground);
        white-space: nowrap;
      }
      .run-stream-item-source {
        border: 1px solid var(--vscode-widget-border);
        border-radius: 999px;
        padding: 0 6px;
        color: var(--vscode-descriptionForeground);
        white-space: nowrap;
      }
      .run-stream-item-time {
        color: var(--vscode-descriptionForeground);
        white-space: nowrap;
      }
      .run-stream-item-preview {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .run-stream-item-content {
        margin: 0;
        padding: 0 8px 8px;
        white-space: pre-wrap;
        word-break: break-word;
        color: var(--vscode-foreground);
        border-top: 1px solid var(--vscode-widget-border);
      }
      .run-stream-bottom-gap {
        height: 72px;
      }
      .config-error-modal {
        width: 720px;
      }
      .config-error-body {
        padding: 12px 16px 0;
        display: flex;
        flex-direction: column;
        gap: 12px;
        min-height: 0;
        overflow: auto;
      }
      .config-error-detail {
        margin: 0;
        padding: 12px;
        background: var(--vscode-editor-background);
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        color: var(--vscode-foreground);
        font-size: 12px;
        line-height: 1.5;
        white-space: pre-wrap;
        word-break: break-word;
        max-height: 360px;
        overflow: auto;
      }
      .config-error-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        flex-wrap: wrap;
      }

      .help-modal {
        width: min(640px, 90vw);
      }
${getMarkdownStyles(".help-section")}
      .help-section {
        overflow-wrap: anywhere;
      }
      .help-section table {
        width: 100%;
        table-layout: fixed;
        text-align: left;
        line-height: 1.7;
        margin-bottom: 16px;
      }
      .help-section th,
      .help-section td {
        padding: 12px;
        overflow-wrap: anywhere;
      }
      .help-section th:first-child,
      .help-section td:first-child {
        box-sizing: border-box;
        width: 100px;
      }
      .help-section a {
        color: var(--vscode-textLink-foreground);
        text-underline-offset: 3px;
      }
      .help-section a:hover {
        color: var(--vscode-textLink-activeForeground, var(--vscode-textLink-foreground));
      }
      .help-section a:focus-visible {
        outline: 1px solid var(--vscode-focusBorder);
        outline-offset: 2px;
      }
      .notification-authorization-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin: 16px 0;
      }
      #authorizeNotifications[hidden] {
        display: none;
      }
      #notificationAuthorizationStatus {
        color: var(--vscode-descriptionForeground);
        overflow-wrap: anywhere;
      }
      #helpNotificationMac h3 {
        margin: 24px 0 8px;
        font-size: inherit;
      }

      .session-list, .help-panel {
        min-height: 0;
        overflow: auto;
      }
      .session-list {
        flex: 1 1 auto;
        min-height: 0;
      }

      .history-tabs {
        display: flex;
        gap: 12px;
        padding: 0 16px;
        border-bottom: 1px solid var(--vscode-widget-border);
      }
      .history-search-row {
        padding: 12px 16px 0;
        flex-shrink: 0;
      }
      .history-search-input {
        width: 100%;
        box-sizing: border-box;
        height: 34px;
        margin: 0;
        padding: 4px 10px;
        border: 1px solid var(--vscode-editorWidget-border, var(--vscode-widget-border));
        border-radius: 6px;
        outline: none;
        background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
        color: var(--vscode-editorWidget-foreground, var(--vscode-foreground));
        font: inherit;
        font-size: 13px;
        line-height: 24px;
      }
      .history-search-input:focus {
        border-color: var(--vscode-focusBorder);
      }
      .history-search-input::placeholder {
        color: var(--vscode-input-placeholderForeground, var(--vscode-descriptionForeground));
        opacity: 1;
      }
      .history-panel {
        display: none;
        flex: 1;
        min-height: 0;
      }
      .history-panel.active {
        display: flex;
        flex-direction: column;
      }
      .history-panel.prompts {
        padding: 16px;
        overflow: hidden;
        gap: 10px;
      }
      .history-panel.sessions {
        overflow: hidden;
      }
      .history-panel.sessions > .history-session-mode-tabs {
        display: flex;
        flex-shrink: 0;
        gap: 8px;
        overflow-x: auto;
        padding: 8px 16px 0;
      }
      .history-panel.loop {
        overflow: hidden;
      }
      .history-modal {
        width: 620px;
        height: min(85vh, 640px);
      }
      .history-messages-modal {
        width: 760px;
        height: min(85vh, 720px);
      }
      .human-interaction-history-list {
        display: flex;
        flex-direction: column;
        flex: 1 1 auto;
        min-height: 0;
        gap: 6px;
        padding: 12px 8px 16px;
        overflow-y: auto;
      }
      #humanInteractionHistoryOverlay .modal-body {
        padding: 0;
        overflow: hidden;
      }
      .human-interaction-history-item {
        display: grid;
        grid-template-columns: 20px minmax(0, 1fr) auto;
        align-items: center;
        box-sizing: border-box;
        flex: 0 0 auto;
        gap: 12px;
        min-height: 64px;
        padding: 12px;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        color: var(--vscode-foreground);
        background: var(--vscode-editor-background);
        text-align: left;
      }
      .human-interaction-history-item:hover {
        border-color: var(--vscode-focusBorder);
      }
      .human-interaction-history-icon {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 20px;
        height: 20px;
        color: var(--vscode-descriptionForeground);
      }
      .human-interaction-history-icon.automatic {
        color: var(--vscode-charts-blue, var(--vscode-foreground));
      }
      .human-interaction-history-icon svg {
        display: block;
        width: 20px;
        height: 20px;
      }
      .human-interaction-history-item-title {
        font-weight: 600;
        overflow-wrap: anywhere;
      }
      .human-interaction-history-status {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
      }
      .human-interaction-history-status.automatic {
        color: var(--vscode-charts-blue, var(--vscode-foreground));
      }
      .human-interaction-history-question,
      .human-interaction-history-meta {
        color: var(--vscode-foreground);
        font-size: 12px;
      }
      .human-interaction-history-question {
        display: -webkit-box;
        min-width: 0;
        overflow: hidden;
        overflow-wrap: anywhere;
        line-height: 18px;
        white-space: normal;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
      }
      .human-interaction-history-meta {
        white-space: nowrap;
      }
      .human-interaction-history-empty {
        padding: 24px;
        color: var(--vscode-descriptionForeground);
        text-align: center;
      }
      .human-interaction-history-instruction {
        margin: 4px 8px 12px;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .human-interaction-history-detail-item {
        margin: 0 4px 12px;
        padding: 10px;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        background: var(--vscode-editorWidget-background);
      }
      .human-interaction-history-detail-question {
        font-weight: 600;
        overflow-wrap: anywhere;
      }
      .human-interaction-history-detail-answer {
        margin: 8px 0 0;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font-family: var(--vscode-editor-font-family, var(--vscode-font-family));
      }
      .human-interaction-history-detail-options {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 10px;
      }
      .human-interaction-history-detail-option {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        color: var(--vscode-descriptionForeground);
      }
      .human-interaction-history-detail-option.selected {
        color: var(--vscode-foreground);
        font-weight: 600;
      }
      .human-interaction-history-detail-check {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        flex: 0 0 auto;
        width: 16px;
        height: 16px;
        border: 1px solid var(--vscode-checkbox-border, var(--vscode-widget-border));
        border-radius: 3px;
        background: var(--vscode-checkbox-background, transparent);
        color: var(--vscode-checkbox-foreground, var(--vscode-foreground));
        line-height: 1;
      }
      .human-interaction-history-detail-option.selected .human-interaction-history-detail-check {
        border-color: var(--vscode-checkbox-selectBorder, var(--vscode-focusBorder));
        background: var(--vscode-checkbox-selectBackground, var(--vscode-focusBorder));
      }
      .history-messages-title {
        min-width: 0;
      }
      .history-messages-subtitle {
        margin-top: 4px;
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
        font-weight: 400;
        overflow-wrap: anywhere;
      }
      .history-messages-body {
        padding: 12px 16px 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        flex: 1 1 auto;
        min-height: 0;
        overflow: hidden;
      }
      .history-messages-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .history-messages-status {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
        overflow-wrap: anywhere;
      }
      .history-messages-content {
        background: var(--vscode-editor-background);
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        color: var(--vscode-foreground);
        flex: 1 1 auto;
        min-height: 0;
        overflow: auto;
        padding: 8px;
      }
      .history-messages-content.history-messages-empty {
        color: var(--vscode-descriptionForeground);
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
      }
      .history-message-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .history-message-item {
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        background: var(--vscode-editorWidget-background);
        overflow: hidden;
        min-width: 0;
      }
      .history-message-header {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-bottom: 1px solid var(--vscode-widget-border);
        flex-wrap: wrap;
      }
      .history-message-role {
        font-weight: 600;
      }
      .history-message-kind,
      .history-message-time {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
      }
      .history-message-content {
        margin: 0;
        padding: 8px;
        max-width: 100%;
        max-height: 50vh;
        overflow: auto;
        white-space: pre-wrap;
        word-break: break-word;
        font-family: var(--vscode-editor-font-family, var(--vscode-font-family));
        font-size: 12px;
        line-height: 1.5;
      }

      .rules-modal {
        padding: 0;
        gap: 0;
        overflow: hidden;
      }
      .rules-modal > .modal-body {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .rules-modal > .modal-body > * {
        margin: 0;
      }
      .rules-scope {
        display: flex;
        gap: 12px;
      }
      .rules-row {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .rules-row .cli-select {
        flex: 1;
      }
      .rules-path {
        font-size: 12px;
        opacity: 0.7;
      }

      .help-panel {
        display: none;
        flex: 1;
        min-height: 0;
      }
      .help-panel.active {
        display: block;
      }

      .session-item {
        padding: 10px;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        margin-bottom: 8px;
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 8px;
        background: var(--vscode-editor-background);
      }
      .session-info {
        display: flex;
        flex-direction: column;
        gap: 4px;
        flex: 1;
        min-width: 0;
      }
      .session-item > .session-info {
        flex: 0 1 auto;
        width: 100%;
      }
      .session-label {
        font-size: inherit;
        font-weight: 400;
        flex: 1;
        min-width: 0;
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
        white-space: normal;
        overflow-wrap: anywhere;
        line-height: 1.5;
      }
      .session-title-row {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        min-width: 0;
      }
      .session-status-badge {
        flex: 0 0 auto;
        padding: 2px 8px;
        border-radius: 999px;
        border: 1px solid var(--vscode-widget-border);
        background: var(--vscode-badge-background, var(--vscode-editorWidget-background));
        color: var(--vscode-badge-foreground, var(--vscode-foreground));
        font-size: 11px;
        line-height: 1.2;
      }
      .session-subtitle {
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .session-item:hover {
        border-color: var(--vscode-focusBorder);
      }
      .session-actions {
        display: flex;
        gap: 6px;
        flex-shrink: 0;
        flex-wrap: wrap;
        justify-content: flex-end;
        max-width: 180px;
      }
      .session-item > .session-actions {
        flex-direction: row;
        flex-wrap: nowrap;
        align-items: center;
        justify-content: flex-start;
        width: 100%;
        max-width: none;
        overflow-x: auto;
      }
      .session-item > .session-actions > button.secondary,
      .session-item > .session-actions > button.ghost {
        flex: 0 0 auto;
        white-space: nowrap;
      }

      .prompt-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
      }
      .prompt-history-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        flex-shrink: 0;
      }
      .prompt-history-filter {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--vscode-foreground);
        font-size: 12px;
        user-select: none;
      }
      .prompt-history-summary {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
      }
      .prompt-history-pagination {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
        padding-top: 10px;
        border-top: 1px solid var(--vscode-widget-border);
      }
      .prompt-history-page-info {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        text-align: center;
        overflow-wrap: anywhere;
      }
      .prompt-item {
        padding: 10px;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        background: var(--vscode-editor-background);
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .prompt-item:hover {
        border-color: var(--vscode-focusBorder);
      }
      .prompt-item.favorite {
        border-color: var(--vscode-focusBorder);
      }
      .prompt-header {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
      }
      .prompt-info {
        display: flex;
        flex-direction: column;
        gap: 4px;
        flex: 1 1 180px;
        min-width: 0;
      }
      .prompt-preview {
        font-size: inherit;
        font-weight: 400;
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
        white-space: normal;
        overflow-wrap: anywhere;
        line-height: 1.5;
      }
      .prompt-meta {
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .prompt-actions {
        display: flex;
        gap: 6px;
        flex-shrink: 0;
        flex-wrap: wrap;
        justify-content: flex-end;
        max-width: 100%;
        margin-inline-start: auto;
      }
      .prompt-favorite-button {
        min-width: 28px;
        width: 28px;
        padding: 0;
        color: var(--vscode-descriptionForeground);
      }
      .prompt-favorite-button.is-favorite {
        color: var(--vscode-charts-yellow, var(--vscode-foreground));
      }
      .prompt-global-toggle {
        min-height: 28px;
        align-self: center;
        white-space: nowrap;
      }
      .prompt-global-toggle.is-disabled {
        color: var(--vscode-disabledForeground);
        cursor: default;
      }
      .prompt-full {
        display: none;
        white-space: pre-wrap;
        border-top: 1px dashed var(--vscode-widget-border);
        padding-top: 8px;
        color: var(--vscode-editor-foreground);
      }
      .prompt-item.expanded .prompt-full {
        display: block;
      }

      .modal-body > .scheduled-task-body,
      .modal-body > .run-conflict-body,
      .modal-body > .add-model-body,
      .modal-body > .queue-body,
      .modal-body > .config-error-body,
      .modal-body > .history-messages-body,
      .modal-body > .run-prompt-body,
      .modal-body > .run-stream-body,
      .modal-body > .tool-settings-body,
      .modal-body > .human-interaction-body,
      .modal-body > .common-commands-body,
      .modal-body > .history-tabs,
      .modal-body > .history-search-row,
      .modal-body > .help-tabs,
      .modal-body > .rules-scope,
      .modal-body > .tool-settings-tabs,
      .modal-body .session-list,
      .modal-body .help-panel {
        padding-left: 0;
        padding-right: 0;
      }
      .modal-body > .scheduled-task-body,
      .modal-body > .run-conflict-body,
      .modal-body > .add-model-body,
      .modal-body > .queue-body,
      .modal-body > .config-error-body,
      .modal-body > .history-messages-body,
      .modal-body > .run-prompt-body,
      .modal-body > .run-stream-body,
      .tool-settings-modal .tool-settings-body,
      .human-interaction-modal .human-interaction-body,
      .common-commands-modal .common-commands-body {
        padding: 0;
      }

`;
