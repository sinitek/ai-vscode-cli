import { CLARIFICATION_DIALOG_STYLES, DIALOG_SHELL_STYLES } from "./modalComponents";
import { DISABLED_BUTTON_STYLES } from "./viewContentStyles/disabledButtons";
import { getResponsiveMarkdownTableStyles } from "./viewContentStyles/markdown";
import { ACCEPTANCE_PLAN_DIALOG_STYLES } from "./viewContentStyles/overlaysModals";

/** 放在通用 Markdown 表格规则之后，避免验收表继续使用宽表横向滚动。 */
export const ACCEPTANCE_REVIEW_TABLE_STYLES = `
      .message.acceptance-result .acceptance-review-wrap {
        max-width: 100%;
        overflow: visible;
      }
      .message.acceptance-result .acceptance-review-table {
        width: 100%;
        min-width: 0;
        max-width: 100%;
        table-layout: fixed;
      }
      .message.acceptance-result .acceptance-review-title {
        width: 8em;
      }
      .message.acceptance-result .acceptance-review-table th,
      .message.acceptance-result .acceptance-review-table td,
      .message.acceptance-result .acceptance-review-table a,
      .message.acceptance-result .acceptance-review-table code {
        min-width: 0;
        overflow-wrap: anywhere;
        word-break: break-word;
      }
      .message.acceptance-result .acceptance-review-table :not(pre) > code {
        white-space: pre-wrap;
      }
`;
export const LOOP_GROUP_CHAT_PANEL_STYLES = `      :root {
        --radius: 8px;
        --gap: 12px;
      }
      * {
        box-sizing: border-box;
      }
      html,
      body {
        width: 100%;
        height: 100%;
      }
      body {
        margin: 0;
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size);
        line-height: 1.5;
        color: var(--vscode-editor-foreground);
        background: var(--vscode-editor-background);
      }
      button {
        font: inherit;
      }
      [hidden],
      .model-choice[hidden] {
        display: none !important;
      }
      .shell {
        width: 100%;
        height: 100vh;
        display: flex;
        flex-direction: column;
      }
      .group-chat-loading {
        position: fixed;
        inset: 64px 0 0;
        z-index: 20;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-wrap: wrap;
        gap: var(--gap);
        padding: 24px;
        background: var(--vscode-editor-background);
        color: var(--vscode-editor-foreground);
      }
      @media (prefers-reduced-motion: reduce) {
        .group-chat-loading .typing-dots span { animation: none; }
      }
      .topbar {
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--gap);
        padding: 12px 16px;
        border-bottom: 1px solid var(--vscode-widget-border);
        background: var(--vscode-editor-background);
      }
      .title {
        min-width: 0;
      }
      .title h1 {
        overflow-wrap: anywhere;
        margin: 0;
        font-size: 15px;
        font-weight: 600;
        letter-spacing: 0;
      }
      .title p {
        margin: 2px 0 0;
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
        overflow-wrap: anywhere;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        justify-content: flex-end;
      }
      .action-slot {
        display: contents;
      }
      .button {
        border: 1px solid var(--vscode-button-border, var(--vscode-widget-border));
        border-radius: 4px;
        padding: 5px 10px;
        color: var(--vscode-button-secondaryForeground);
        background: var(--vscode-button-secondaryBackground);
        cursor: pointer;
      }
      .progress-controls {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }
      .task-progress {
        --progress-color: var(--vscode-descriptionForeground);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 68px;
        padding: 2px 10px;
        border: 1px solid color-mix(in srgb, var(--progress-color) 55%, var(--vscode-editor-background));
        border-radius: 4px;
        color: var(--vscode-editor-foreground);
        background: color-mix(in srgb, var(--progress-color) 18%, var(--vscode-editor-background));
        font-size: 18px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .task-progress[data-progress-band="1"] {
        --progress-color: var(--vscode-charts-blue, var(--vscode-focusBorder));
      }
      .task-progress[data-progress-band="2"] {
        --progress-color: var(--vscode-charts-purple, var(--vscode-textLink-foreground));
      }
      .task-progress[data-progress-band="3"] {
        --progress-color: var(--vscode-terminal-ansiCyan, var(--vscode-charts-blue, var(--vscode-focusBorder)));
      }
      .task-progress[data-progress-band="4"] {
        --progress-color: var(--vscode-charts-green, var(--vscode-testing-iconPassed));
      }
      .button:hover {
        background: var(--vscode-button-secondaryHoverBackground);
      }
      .button.primary {
        color: var(--vscode-button-foreground);
        background: var(--vscode-button-background);
      }
      .button.primary:hover {
        background: var(--vscode-button-hoverBackground);
      }
      .button.danger {
        border-color: var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
        color: var(--vscode-statusBarItem-errorForeground, var(--vscode-button-foreground));
        background: var(--vscode-statusBarItem-errorBackground, var(--vscode-errorForeground));
      }
      .button.danger:hover {
        background: color-mix(
          in srgb,
          var(--vscode-statusBarItem-errorBackground, var(--vscode-errorForeground)) 88%,
          var(--vscode-statusBarItem-errorForeground, var(--vscode-button-foreground)) 12%
        );
      }
${DIALOG_SHELL_STYLES}
      .completion-report-dialog {
        width: min(860px, 90vw);
      }
      .completion-report-body {
        display: block;
      }
      .completion-report-body .markdown-body {
        overflow-wrap: anywhere;
      }
      .supplement-tabs[hidden], .supplement-history[hidden], #supplementSubmitPanel[hidden], #continueDialogConfirm[hidden] {
        display: none;
      }
      .supplement-tabs {
        display: flex;
        flex: 0 0 auto;
        gap: 4px;
        margin: -12px -16px 12px;
        padding: 0 16px;
        border-bottom: 1px solid var(--vscode-panel-border);
      }
      .supplement-tab {
        padding: 8px 10px;
        border: 0;
        border-bottom: 2px solid transparent;
        background: transparent;
        color: var(--vscode-foreground);
        font: inherit;
        cursor: pointer;
      }
      .supplement-tab.active {
        border-bottom-color: var(--vscode-button-background, var(--vscode-focusBorder));
      }
      .supplement-tab:focus-visible {
        outline: 1px solid var(--vscode-focusBorder);
        outline-offset: -1px;
      }
      .supplement-history-item {
        padding: 10px 0;
        border-bottom: 1px solid var(--vscode-panel-border);
      }
      .supplement-history-item time, .supplement-history-status {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
      }
      .supplement-history-status { margin: 8px 0; }
      .supplement-history-text {
        margin-top: 4px;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        line-height: 1.5;
      }
      .dialog-label {
        display: block;
        margin-bottom: 8px;
        font-size: 12px;
        font-weight: 600;
      }
      .dialog-textarea {
        width: 100%;
        min-height: 120px;
        resize: vertical;
        border: 1px solid var(--vscode-input-border, var(--vscode-widget-border));
        border-radius: 4px;
        padding: 10px 12px;
        box-sizing: border-box;
        color: var(--vscode-input-foreground);
        background: var(--vscode-input-background);
        font: inherit;
        line-height: 1.5;
      }
      .dialog-textarea:focus {
        outline: 1px solid var(--vscode-focusBorder);
        outline-offset: 0;
      }
      .dialog-error {
        min-height: 18px;
        padding-top: 8px;
        color: var(--vscode-inputValidation-errorForeground, var(--vscode-errorForeground));
        font-size: 12px;
      }
      .ask-chat-dialog {
        width: min(760px, 90vw);
        max-width: 90vw;
        height: min(720px, 85vh);
        max-height: 85vh;
        display: flex;
        flex-direction: column;
      }
      .ask-chat-log {
        flex: 1;
        min-height: 220px;
        overflow: auto;
        display: flex;
        flex-direction: column;
        gap: 12px;
        padding: 14px 16px;
        background: var(--vscode-editor-background);
      }
      .ask-chat-empty {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
      }
      .ask-chat-message {
        display: flex;
        min-width: 0;
      }
      .ask-chat-message.user {
        flex-direction: column;
        align-items: flex-end;
        gap: 6px;
      }
      .ask-chat-queued {
        display: flex;
        align-items: center;
        gap: 8px;
        max-width: 85%;
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
        line-height: 1.5;
      }
      .ask-chat-queued > span:last-child {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .ask-chat-backdrop .typing-dots span {
        animation-play-state: paused;
      }
      .ask-chat-backdrop.visible:not(.page-hidden) .typing-dots span {
        animation-play-state: running;
      }
      .ask-chat-queued .typing-dots {
        flex-shrink: 0;
      }
      @media (prefers-reduced-motion: reduce) {
        .ask-chat-backdrop .typing-dots span,
        .continue-loading.typing-dots span {
          animation: none;
        }
      }
      .ask-chat-message.user .ask-chat-bubble {
        max-width: 85%;
        background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-secondaryBackground));
        color: var(--vscode-button-secondaryForeground);
        border: 1px solid var(--vscode-widget-border, var(--vscode-input-border));
        border-radius: 16px 16px 4px 16px;
        padding: 10px 14px;
        white-space: normal;
        overflow-wrap: anywhere;
      }
      .ask-chat-message.assistant .ask-chat-bubble,
      .ask-chat-message.system .ask-chat-bubble {
        width: 100%;
        background: transparent;
        color: var(--vscode-editor-foreground);
        border: 1px solid var(--vscode-widget-border, var(--vscode-input-border));
        border-radius: var(--radius);
        padding: 12px;
        white-space: normal;
        overflow-wrap: anywhere;
      }
      .ask-chat-bubble.markdown-body > :first-child {
        margin-top: 0;
      }
      .ask-chat-bubble.markdown-body > :last-child {
        margin-bottom: 0;
      }
${getResponsiveMarkdownTableStyles(".ask-chat-bubble.markdown-body")}
      .ask-chat-message.waiting {
        justify-content: flex-start;
      }
      .ask-chat-message.waiting .ask-chat-bubble {
        display: inline-flex;
        align-items: center;
        min-height: 28px;
        padding: 8px 12px;
        border: 1px solid var(--vscode-widget-border, var(--vscode-input-border));
        border-radius: var(--radius);
        background: var(--vscode-editorWidget-background);
        color: var(--vscode-descriptionForeground);
      }
      .ask-chat-composer {
        border-top: 1px solid var(--vscode-widget-border);
        padding: 12px 16px 16px;
      }
      .ask-chat-composer .dialog-textarea {
        min-height: 72px;
      }
      .ask-chat-header {
        position: relative;
        display: flex;
        align-items: flex-start;
      }
      .ask-chat-heading {
        min-width: 0;
        padding-right: 36px;
      }
      .ask-chat-actions {
        display: flex;
        justify-content: flex-end;
        align-items: center;
        gap: 8px;
        margin-top: 8px;
      }
      .ask-chat-busy {
        min-width: 0;
        color: var(--vscode-errorForeground);
        font-size: 12px;
        overflow-wrap: anywhere;
      }
      .ask-chat-actions .icon-button {
        flex-shrink: 0;
      }
      .ask-chat-dialog .icon-button {
        width: 26px;
        height: 26px;
        padding: 4px;
        border: none;
        border-radius: 4px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        color: var(--vscode-icon-foreground);
        background: transparent;
        opacity: 0.85;
      }
      .ask-chat-dialog .icon-button:hover {
        background: var(--vscode-toolbar-hoverBackground);
        opacity: 1;
      }
      .ask-chat-dialog .icon-button:focus-visible {
        outline: 1px solid var(--vscode-focusBorder);
        outline-offset: 1px;
      }
      .ask-chat-dialog .icon-button .icon {
        width: 16px;
        height: 16px;
      }
      .ask-chat-dialog .ask-chat-close {
        position: absolute;
        top: 8px;
        right: 8px;
      }
      .ask-chat-dialog .send-icon-button {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        opacity: 1;
      }
      .ask-chat-dialog .send-icon-button:hover {
        background: var(--vscode-button-hoverBackground);
      }
      .ask-chat-dialog .stop-button {
        background: var(--vscode-errorForeground);
        color: var(--vscode-button-foreground);
        opacity: 1;
      }
      .ask-chat-dialog .stop-button:hover {
        background: var(--vscode-inputValidation-errorBackground, var(--vscode-errorForeground));
      }
      .dialog-answer {
        margin: 0 0 14px;
        max-height: min(52vh, 420px);
        overflow: auto;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 4px;
        padding: 10px 12px;
        color: var(--vscode-editor-foreground);
        background: var(--vscode-editor-background);
        font: inherit;
        line-height: 1.5;
      }
      .ask-answer-backdrop {
        z-index: 110;
      }
      .model-choice {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-bottom: 12px;
      }
      .model-switch-field {
        display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
        align-items: end; gap: 12px; margin-bottom: 14px;
      }
      .model-switch-control { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
      .model-switch-select {
        width: 100%; min-width: 0; padding: 8px;
        color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background);
        border: 1px solid var(--vscode-dropdown-border, var(--vscode-widget-border)); border-radius: 4px;
        font: inherit;
      }
      .model-switch-select:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
      .model-choice-option {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        margin: 0;
        padding: 8px;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 4px;
        cursor: pointer;
      }
      .model-choice-option input {
        margin-top: 3px;
      }
      .model-choice-title,
      .model-choice-detail {
        display: block;
      }
      .model-choice-title {
        font-weight: 600;
      }
      .model-choice-detail {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
      }
      .layout {
        position: relative;
        width: 100%;
        min-width: 0;
        display: grid;
        grid-template-columns: minmax(240px, 300px) minmax(0, 1fr);
        min-height: 0;
        flex: 1 1 auto;
        overflow: hidden;
      }
      .sidebar {
        min-width: 0;
        border-right: 1px solid var(--vscode-widget-border);
        background: var(--vscode-sideBar-background);
        padding: 14px;
        overflow: auto;
      }
      .sidebar-toggle,
      .sidebar-backdrop {
        display: none;
      }
	      .main {
	        min-width: 0;
	        width: 100%;
	        position: relative;
	        overflow: auto;
	        padding: 18px;
	      }
	      .scroll-to-bottom-wrap {
	        position: sticky;
	        bottom: 16px;
	        width: 100%;
	        max-width: 960px;
	        height: 0;
	        margin: 0 auto;
	        display: flex;
	        justify-content: flex-end;
	        pointer-events: none;
	        z-index: 3;
	      }
	      .scroll-to-bottom-button {
	        width: 34px;
	        height: 34px;
	        border-radius: 999px;
	        border: 1px solid var(--vscode-button-border, var(--vscode-button-background));
	        background: var(--vscode-button-background, var(--vscode-focusBorder));
	        color: var(--vscode-button-foreground, var(--vscode-editor-background));
	        display: inline-flex;
	        align-items: center;
	        justify-content: center;
	        cursor: pointer;
	        opacity: 0;
	        transform: translateY(6px);
	        pointer-events: none;
	        transition: opacity 0.15s ease, transform 0.15s ease;
	        box-shadow: 0 1px 3px color-mix(in srgb, var(--vscode-editor-foreground) 18%, transparent);
	      }
	      .scroll-to-bottom-button.visible {
	        opacity: 1;
	        transform: translateY(0);
	        pointer-events: auto;
	      }
	      .scroll-to-bottom-button:hover {
	        background: var(--vscode-button-hoverBackground, var(--vscode-button-background));
	      }
	      .scroll-to-bottom-button .icon {
	        width: 14px;
	        height: 14px;
	      }
      .panel {
        border: 1px solid var(--vscode-widget-border);
        border-radius: var(--radius);
        background: var(--vscode-editorWidget-background);
        padding: 12px;
        margin-bottom: 12px;
      }
      .panel h2 {
        margin: 0 0 10px;
        font-size: 13px;
        font-weight: 600;
      }
      .meta-grid {
        display: grid;
        gap: 8px;
      }
      .meta-row {
        display: grid;
        grid-template-columns: 88px minmax(0, 1fr);
        gap: 8px;
        font-size: 12px;
      }
      .meta-label {
        color: var(--vscode-descriptionForeground);
      }
      .meta-value {
        overflow-wrap: anywhere;
      }
      .roster {
        display: grid;
        gap: 16px;
      }
      .dispatch-limit-control {
        min-width: 0;
        padding: 0 4px;
      }
      .dispatch-limit-heading, .dispatch-limit-scale {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .dispatch-limit-heading { font-size: 12px; }
      .dispatch-limit-heading output { font-variant-numeric: tabular-nums; }
      .dispatch-limit-control input[type="range"] {
        display: block;
        width: 100%;
        min-width: 0;
        height: 24px;
        margin: 4px 0 0;
        accent-color: var(--vscode-button-background);
        cursor: pointer;
      }
      .dispatch-limit-control input:focus-visible {
        outline: 1px solid var(--vscode-focusBorder);
        outline-offset: 2px;
      }
      .dispatch-limit-control input:disabled { cursor: default; opacity: 0.5; }
      .dispatch-limit-scale, .dispatch-limit-source {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
      }
      .roster-group {
        display: grid;
        gap: 8px;
      }
      .roster-group h3 {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 0;
        font-size: 12px;
        font-weight: 600;
        color: var(--vscode-sideBarSectionHeader-foreground, var(--vscode-foreground));
      }
      .roster-group h3::after {
        content: "";
        flex: 1;
        border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, var(--vscode-descriptionForeground)));
      }
      .member-business-progress {
        margin: 2px 4px 0 40px;
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
        overflow-wrap: anywhere;
      }
      .member-business-progress span { color: var(--vscode-foreground); }
      .member {
        display: grid;
        grid-template-columns: 28px minmax(0, 1fr);
        gap: 8px;
        align-items: center;
        width: 100%;
        padding: 4px;
      }
      .loop-plus-activity {
        grid-template-columns: max-content minmax(0, 1fr);
        margin-bottom: 8px;
      }
      .loop-plus-status-summary {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .loop-plus-review-toggle {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-top: 8px;
        color: var(--vscode-descriptionForeground);
        font-size: 11px;
        cursor: pointer;
      }
      .loop-plus-review-toggle input {
        appearance: none;
        position: relative;
        flex: none;
        width: 30px;
        height: 16px;
        margin: 0;
        border: 1px solid var(--vscode-checkbox-border, var(--vscode-widget-border));
        border-radius: 8px;
        background: var(--vscode-checkbox-background);
        cursor: pointer;
      }
      .loop-plus-review-toggle input::after {
        content: "";
        position: absolute;
        top: 2px;
        left: 2px;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: var(--vscode-checkbox-foreground, var(--vscode-foreground));
      }
      .loop-plus-review-toggle input:checked {
        background: var(--vscode-checkbox-selectBackground, var(--vscode-focusBorder));
        border-color: var(--vscode-checkbox-selectBorder, var(--vscode-focusBorder));
      }
      .loop-plus-review-toggle input:checked::after { left: 16px; }
      .loop-plus-review-toggle input:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
      .loop-plus-review-capability {
        margin-top: 8px;
        color: var(--vscode-descriptionForeground);
        font-size: 11px;
      }
      .loop-plus-status-tag {
        border-radius: 3px;
        padding: 1px 6px;
        color: var(--vscode-badge-foreground);
        background: var(--vscode-badge-background);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
      }
      .loop-plus-status-tag[data-loop-plus-tone="pending"] {
        --loop-plus-status-accent: var(--vscode-charts-orange, var(--vscode-editorWarning-foreground));
      }
      .loop-plus-status-tag[data-loop-plus-tone="blocked"] {
        --loop-plus-status-accent: var(--vscode-charts-red, var(--vscode-errorForeground));
      }
      .loop-plus-status-tag[data-loop-plus-tone="completed"] {
        --loop-plus-status-accent: var(--vscode-charts-green, var(--vscode-testing-iconPassed));
      }
      .loop-plus-status-tag[data-loop-plus-tone]:not([data-loop-plus-tone="empty"]) {
        background: color-mix(in oklch,
          oklch(from var(--vscode-badge-background) calc(l * 0.95) 0 none) 15%,
          oklch(from var(--loop-plus-status-accent, var(--vscode-badge-background)) none c h));
      }
      .loop-plus-status-tag[data-loop-plus-tone="empty"] {
        background: oklch(from var(--vscode-badge-background) calc(l * 0.86) 0 0);
      }
      .member-conversation-link,
      .member-acceptance-link {
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      .member-conversation-link:hover,
      .member-acceptance-link:hover {
        background: var(--vscode-list-hoverBackground);
      }
      .member-conversation-link:focus-visible,
      .member-acceptance-link:focus-visible,
      .acceptance-anchor:focus {
        outline: 2px solid var(--vscode-focusBorder);
        outline-offset: 2px;
      }
      .acceptance-anchor {
        scroll-margin-block: 24px;
      }
      .avatar {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        color: var(--vscode-badge-foreground);
        background: var(--vscode-badge-background);
        font-size: 12px;
        font-weight: 600;
        flex: 0 0 auto;
      }
      .member-name {
        font-weight: 600;
        font-size: 12px;
        overflow-wrap: anywhere;
      }
      .member-meta {
        color: var(--vscode-descriptionForeground);
        font-size: 11px;
        overflow-wrap: anywhere;
      }
      .member-status-line {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        max-width: 100%;
        white-space: nowrap;
        vertical-align: middle;
      }
      .member-resume-button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 20px;
        width: 20px;
        min-width: 20px;
        height: 18px;
        margin: 0;
        padding: 0;
        border: 1px solid var(--vscode-button-border, transparent);
        border-radius: 3px;
        color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
        background: var(--vscode-button-secondaryBackground, var(--vscode-editorWidget-background));
        font: inherit;
        font-size: 12px;
        line-height: 1;
        cursor: pointer;
      }
      .member-resume-button:hover:not(:disabled) {
        background: var(--vscode-button-secondaryHoverBackground, var(--vscode-toolbar-hoverBackground));
      }
      .member-resume-button:focus-visible {
        outline: 1px solid var(--vscode-focusBorder);
        outline-offset: 1px;
      }
      .member-resume-button:disabled {
        opacity: 0.65;
        cursor: wait;
      }
      .member-status-running,
      .member-status-reviewing,
      [data-loop-plus-activity="reviewing"],
      [data-loop-plus-status="reviewing"] [data-loop-plus-field="activity"] .meta-value {
        color: var(--vscode-charts-blue, var(--vscode-textLink-foreground, var(--vscode-focusBorder)));
      }
      .member-status-passed {
        color: var(--vscode-charts-green, var(--vscode-testing-iconPassed, var(--vscode-focusBorder)));
      }
      .member-status-pending,
      .member-status-repairing,
      .member-status-failed {
        color: var(--vscode-charts-orange, var(--vscode-editorWarning-foreground, var(--vscode-focusBorder)));
      }
      .member-status-inactive {
        color: var(--vscode-descriptionForeground);
      }
      .timeline {
        width: 100%;
        max-width: 960px;
        margin: 0 auto;
        display: grid;
        gap: 12px;
      }
      .notice {
        border: 1px solid var(--vscode-widget-border);
        border-radius: var(--radius);
        background: var(--vscode-editorWidget-background);
        color: var(--vscode-descriptionForeground);
        padding: 14px;
      }
      .message {
        width: 100%;
        min-width: 0;
        display: grid;
        grid-template-columns: 32px minmax(0, 1fr);
        gap: 10px;
        align-items: start;
      }
      .message.no-avatar {
        grid-template-columns: minmax(0, 1fr);
      }
      .message.user-message {
        display: flex;
        justify-content: flex-end;
      }
      .message.user-message .bubble {
        width: min(85%, 760px);
        border-color: var(--vscode-charts-green, var(--vscode-testing-iconPassed, var(--vscode-focusBorder)));
        background: var(--vscode-button-secondaryBackground, var(--vscode-editorWidget-background));
      }
      .bubble {
        min-width: 0;
        width: 100%;
        border: 1px solid var(--vscode-widget-border);
        border-radius: var(--radius);
        background: var(--vscode-editorWidget-background);
        overflow: hidden;
      }
      .message.main-turn .bubble,
      .message.closed .bubble {
        border-color: var(--vscode-focusBorder);
        background: var(--vscode-peekViewResult-background, var(--vscode-editorWidget-background));
      }
      .message.subtask-joined .bubble {
        background: var(--vscode-sideBar-background);
      }
      .message.error .bubble {
        border-color: var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
        background: var(--vscode-inputValidation-errorBackground, var(--vscode-editorWidget-background));
      }
      .message.error .bubble-header {
        color: var(--vscode-errorForeground);
      }
      .message.system .bubble,
      .message.task-event .bubble,
      .message.rules .bubble {
        background: var(--vscode-sideBar-background);
      }
      .bubble-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        border-bottom: 1px solid var(--vscode-widget-border);
      }
      .message-text, .ask-chat-log { -webkit-user-select: text; user-select: text; }
      .speaker {
        font-weight: 600;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .tag {
        color: var(--vscode-descriptionForeground);
        font-size: 11px;
        white-space: nowrap;
      }
      .acceptance-disclosure-summary {
        cursor: pointer;
        list-style-position: inside;
        padding: 8px 10px;
        overflow-wrap: anywhere;
      }
      .acceptance-disclosure-summary:hover {
        background: var(--vscode-list-hoverBackground);
      }
      .acceptance-disclosure-summary:focus-visible {
        outline: 2px solid var(--vscode-focusBorder);
        outline-offset: -2px;
      }
      .disclosure-collapse {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        margin: 2px 8px 8px auto;
        padding: 4px;
        border: 1px solid var(--vscode-widget-border);
        border-radius: 4px;
        color: var(--vscode-descriptionForeground);
        background: transparent;
        cursor: pointer;
      }
      .disclosure-collapse:hover {
        color: var(--vscode-foreground);
        background: var(--vscode-list-hoverBackground);
      }
      .disclosure-collapse:focus-visible {
        outline: 2px solid var(--vscode-focusBorder);
        outline-offset: 1px;
      }
      .disclosure-collapse svg {
        width: 16px;
        height: 16px;
      }
      .acceptance-disclosure-summary .member-status-passed,
      .acceptance-disclosure-summary .member-status-failed {
        margin-inline: 2px 4px;
        font-weight: 600;
      }
	      .message-text {
	        min-width: 0;
	        margin: 0;
	        padding: 10px;
	        white-space: pre-wrap;
	        word-break: break-word;
	        overflow-wrap: anywhere;
	        font-family: var(--vscode-font-family);
	      }
	      .peer-message-recipients {
	        margin-bottom: 4px;
	        color: var(--vscode-descriptionForeground);
	      }
	      .decision-json-summary {
	        display: flex;
	        flex-wrap: wrap;
	        gap: 4px 12px;
	        padding: 8px 10px 0;
	        color: var(--vscode-descriptionForeground);
	        font-size: 12px;
	        line-height: 1.4;
	      }
	      .decision-json-summary + .message-text {
	        padding-top: 6px;
	      }
	      .thinking-text {
	        display: flex;
	        align-items: center;
	        gap: 6px;
	        color: var(--vscode-descriptionForeground);
	      }
	      .typing-dots {
	        display: inline-flex;
	        align-items: center;
	        gap: 3px;
	      }
	      .continue-loading {
	        margin-inline-start: 6px;
	        vertical-align: middle;
	      }
	      .typing-dots span {
	        width: 4px;
	        height: 4px;
	        border-radius: 50%;
	        background: currentColor;
	        animation: typingPulse 1.2s ease-in-out infinite;
	      }
	      .typing-dots span:nth-child(2) {
	        animation-delay: 0.16s;
	      }
	      .typing-dots span:nth-child(3) {
	        animation-delay: 0.32s;
	      }
	      @keyframes typingPulse {
	        0%,
	        80%,
	        100% {
	          opacity: 0.35;
	          transform: translateY(0);
	        }
	        40% {
	          opacity: 1;
	          transform: translateY(-2px);
	        }
	      }
	      .empty {
	        color: var(--vscode-descriptionForeground);
	        font-style: italic;
	      }
	      .communication-file-link {
	        display: inline;
	        margin: 0;
	        padding: 0;
	        border: 0;
	        border-radius: 0;
	        color: var(--vscode-textLink-foreground);
	        background: transparent;
	        font: inherit;
	        line-height: inherit;
	        text-align: inherit;
	        text-decoration: underline;
	        cursor: pointer;
	        overflow-wrap: anywhere;
	      }
	      .communication-file-link:hover,
	      .communication-file-link:focus {
	        color: var(--vscode-textLink-activeForeground);
	      }
	      .file-preview-backdrop {
	        z-index: 110;
	      }
	      .file-preview-dialog {
	        width: min(920px, 90vw);
	        max-width: 90vw;
	        max-height: 85vh;
	        display: flex;
	        flex-direction: column;
	      }
	      .file-preview-body {
	        min-height: 0;
	        overflow: auto;
	        max-height: min(68vh, 720px);
	        padding-bottom: 16px;
	      }
	      .markdown-body {
	        overflow-wrap: anywhere;
	      }
	      .markdown-body > :first-child {
	        margin-top: 0;
	      }
	      .markdown-body h1,
	      .markdown-body h2,
	      .markdown-body h3,
	      .markdown-body h4 {
	        margin: 1em 0 0.4em;
	        line-height: 1.3;
	      }
	      .markdown-body h1 {
	        font-size: 1.35em;
	      }
	      .markdown-body h2 {
	        font-size: 1.2em;
	      }
	      .markdown-body h3,
	      .markdown-body h4 {
	        font-size: 1.05em;
	      }
	      .markdown-body p,
	      .markdown-body ul,
	      .markdown-body ol,
	      .markdown-body pre,
	      .markdown-body blockquote {
	        margin: 0.6em 0;
	      }
	      .markdown-body ul,
	      .markdown-body ol {
	        padding-left: 1.4em;
	      }
	      .markdown-body code {
	        font-family: var(--vscode-editor-font-family, var(--vscode-font-family));
	        font-size: 0.92em;
	      }
	      .markdown-body pre {
	        overflow: auto;
	        padding: 10px 12px;
	        border-radius: 4px;
	        background: var(--vscode-textCodeBlock-background);
	      }
	      .markdown-body pre code {
	        background: transparent;
	      }
	      .markdown-body :not(pre) > code {
	        padding: 0 0.25em;
	        border-radius: 3px;
	        background: var(--vscode-textCodeBlock-background);
	      }
	      .markdown-body a {
	        color: var(--vscode-textLink-foreground);
	      }
	      .markdown-body blockquote {
	        margin-left: 0;
	        padding-left: 12px;
	        border-left: 3px solid var(--vscode-textBlockQuote-border);
	        color: var(--vscode-textBlockQuote-foreground, var(--vscode-descriptionForeground));
	      }
      @media (max-width: 780px) {
        .topbar {
          align-items: stretch;
          flex-direction: column;
        }
        .actions {
          justify-content: flex-start;
        }
        .layout {
          --sidebar-drawer-width: min(300px, calc(100% - 48px));
          grid-template-columns: 1fr;
          grid-template-rows: minmax(0, 1fr);
        }
        .sidebar {
          position: absolute;
          inset: 0 auto 0 0;
          width: var(--sidebar-drawer-width);
          z-index: 11;
          visibility: hidden;
          overscroll-behavior: contain;
        }
        .sidebar-open .sidebar {
          visibility: visible;
        }
        .sidebar-toggle {
          position: absolute;
          top: 50%;
          left: 0;
          z-index: 12;
          display: flex;
          align-items: center;
          justify-content: center;
          width: 19.6px;
          height: 48px;
          padding: 0;
          transform: translateY(-50%);
          border: 2px solid currentColor;
          border-left: 0;
          border-radius: 0 var(--radius) var(--radius) 0;
          color: var(--vscode-button-background, var(--vscode-focusBorder));
          background: var(--vscode-sideBar-background, var(--vscode-editor-background));
          box-shadow: 2px 2px 6px var(--vscode-widget-shadow, color-mix(in srgb, var(--vscode-editor-foreground) 18%, transparent));
          cursor: pointer;
        }
        .sidebar-toggle:hover {
          background: var(--vscode-toolbar-hoverBackground);
        }
        .sidebar-toggle:focus-visible {
          outline: 2px solid var(--vscode-focusBorder);
          outline-offset: -2px;
        }
        .sidebar-open .sidebar-toggle {
          left: var(--sidebar-drawer-width);
        }
        .sidebar-open .sidebar-toggle .icon {
          transform: rotate(180deg);
        }
        .sidebar-backdrop:not([hidden]) {
          position: absolute;
          inset: 0;
          z-index: 10;
          display: block;
          padding: 0;
          border: 0;
          background: transparent;
          cursor: default;
        }
        .main {
          padding: 12px;
        }
      }

${CLARIFICATION_DIALOG_STYLES}
${ACCEPTANCE_PLAN_DIALOG_STYLES}
${DISABLED_BUTTON_STYLES}
`;
