export const CONVERSATION_TAB_STRIP_PADDING = 16;
export const CONVERSATION_TAB_PAGER_WIDTH = 22;

export const HEADER_TABS_STYLES = `      /* Header - Minimalist */
      .header {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        padding: 8px 16px;
        border-bottom: 1px solid var(--vscode-widget-border);
        background: var(--vscode-editor-background);
        min-height: 36px;
        position: relative;
        z-index: 5;
      }
      .title {
        font-weight: 600;
        font-size: 13px;
        opacity: 0.9;
      }
      .header-actions {
        display: flex;
        gap: 10px;
      }
      .running-tab-count {
        display: inline-flex;
        align-items: center;
        flex-shrink: 0;
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
        line-height: 1.4;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .icon-button {
        background: transparent;
        border: none;
        color: var(--vscode-icon-foreground);
        cursor: pointer;
        padding: 4px;
        border-radius: var(--radius-sm);
        display: flex;
        align-items: center;
        justify-content: center;
        opacity: 0.8;
        transition: all 0.2s;
      }
      .icon-button:hover {
        background: var(--vscode-toolbar-hoverBackground);
        opacity: 1;
      }
      .icon-action {
        display: block;
        color: var(--vscode-icon-foreground);
        cursor: pointer;
        flex: 0 0 auto;
        opacity: 0.8;
        transition: opacity 0.2s, color 0.2s;
      }
      .icon-action.is-loading {
        animation: spin 0.9s linear infinite;
        cursor: wait;
        pointer-events: none;
      }
      .icon-action:hover,
      .icon-action:focus-visible {
        opacity: 1;
      }
      .icon-action:focus-visible {
        outline: 1px solid var(--vscode-focusBorder);
        outline-offset: 2px;
      }
      .icon-action[aria-disabled="true"] {
        cursor: not-allowed;
        pointer-events: none;
      }
      .header-action-anchor {
        position: relative;
        display: flex;
        align-items: center;
      }
      .header-hover-tooltip {
        position: absolute;
        top: calc(100% + 8px);
        left: 50%;
        z-index: 30;
        transform: translateX(-50%);
        padding: 4px 8px;
        border: 1px solid var(--vscode-widget-border, var(--vscode-input-border));
        border-radius: var(--radius-sm);
        background: var(--vscode-editorWidget-background);
        color: var(--vscode-editorWidget-foreground);
        box-shadow: 0 2px 8px var(--vscode-widget-shadow);
        font-size: 12px;
        line-height: 16px;
        white-space: nowrap;
        pointer-events: none;
      }
      .header-hover-tooltip[hidden] {
        display: none;
      }
      .conversation-tab-summary-tooltip {
        position: fixed;
        transform: none;
        box-sizing: border-box;
        width: max-content;
        max-width: min(280px, calc(100vw - 16px));
        white-space: normal;
        overflow-wrap: anywhere;
        overflow: hidden;
      }
      #chatSearchButton.is-open {
        opacity: 1;
        color: var(--vscode-textLink-foreground, var(--vscode-focusBorder));
      }
      .chat-search-bar {
        position: absolute;
        top: calc(100% + 8px);
        right: 0;
        z-index: 40;
        display: flex;
        align-items: center;
        gap: 2px;
        box-sizing: border-box;
        width: 50vw;
        min-height: 34px;
        padding: 4px 6px 4px 10px;
        border: 1px solid var(--vscode-editorWidget-border, var(--vscode-widget-border));
        border-radius: 6px;
        background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
        color: var(--vscode-editorWidget-foreground, var(--vscode-foreground));
        box-shadow: 0 4px 16px var(--vscode-widget-shadow);
      }
      .chat-search-bar[hidden] {
        display: none;
      }
      .chat-search-bar:focus-within {
        border-color: var(--vscode-focusBorder);
      }
      .chat-search-input {
        flex: 1 1 auto;
        min-width: 0;
        height: 24px;
        margin: 0;
        padding: 0 4px;
        border: none;
        outline: none;
        background: transparent;
        color: inherit;
        font: inherit;
        font-size: 13px;
        line-height: 24px;
      }
      .chat-search-input::placeholder {
        color: var(--vscode-input-placeholderForeground, var(--vscode-descriptionForeground));
        opacity: 1;
      }
      .chat-search-count {
        flex: 0 0 auto;
        margin-left: 8px;
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        line-height: 16px;
        user-select: none;
      }
      .chat-search-divider {
        flex: 0 0 auto;
        width: 1px;
        height: 14px;
        margin: 0 4px 0 8px;
        background: var(--vscode-widget-border, var(--vscode-editorWidget-border));
      }
      .chat-search-nav {
        flex: 0 0 auto;
        width: 22px;
        height: 22px;
        margin: 0;
        padding: 0;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--vscode-icon-foreground, var(--vscode-foreground));
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        opacity: 0.8;
      }
      .chat-search-nav svg {
        width: 14px;
        height: 14px;
        display: block;
      }
      .chat-search-nav:hover,
      .chat-search-nav:focus-visible {
        background: var(--vscode-toolbar-hoverBackground);
        opacity: 1;
      }
      .chat-search-nav:focus-visible {
        outline: 1px solid var(--vscode-focusBorder);
        outline-offset: 1px;
      }
      .send-icon-button {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        opacity: 1;
      }
      .send-icon-button:hover {
        background: var(--vscode-button-hoverBackground);
      }
      .conversation-tabs {
        display: none;
        align-items: flex-end;
        gap: 0;
        padding: 8px ${CONVERSATION_TAB_STRIP_PADDING}px 0;
        overflow: hidden;
        border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-input-border));
      }
      .conversation-tabs.visible {
        display: flex;
      }
      .conversation-tabs-track {
        display: flex;
        align-items: flex-end;
        gap: 1px;
        flex: 1;
        min-width: 0;
      }
      .conversation-tabs-nav {
        flex: none;
        box-sizing: border-box;
        width: ${CONVERSATION_TAB_PAGER_WIDTH}px;
        height: 22px;
        margin-bottom: 4px;
        padding: 0;
        border-radius: 999px;
        border: 1px solid var(--vscode-widget-border, var(--vscode-input-border));
        background: var(--vscode-editor-background);
        color: var(--vscode-editor-foreground);
        line-height: 1;
        font-size: 12px;
      }
      .conversation-tabs-nav:disabled {
        cursor: default;
        opacity: 0.4;
        background: var(--vscode-editor-background);
      }
      .conversation-tab {
        display: inline-flex;
        flex: 1 1 0;
        box-sizing: border-box;
        align-items: center;
        justify-content: center;
        gap: 3px;
        min-width: 0;
        max-width: 86px;
        min-height: 22px;
        margin-bottom: -1px;
        margin-left: -1px;
        padding: 2.5px 5px;
        border-radius: 0;
        border: 1px solid var(--vscode-widget-border, var(--vscode-input-border));
        background: var(--vscode-editorGroupHeader-tabsBackground, var(--vscode-editorWidget-background));
        color: var(--vscode-editor-foreground);
        cursor: pointer;
        position: relative;
        white-space: nowrap;
        z-index: 0;
      }
      .conversation-tab:first-child {
        margin-left: 0;
        border-top-left-radius: 6px;
      }
      .conversation-tab:last-child {
        border-top-right-radius: 6px;
      }
      .conversation-tab:hover {
        background: var(--vscode-tab-hoverBackground, var(--vscode-toolbar-hoverBackground));
      }
      .conversation-tab.active {
        background: var(--vscode-tab-activeBackground, var(--vscode-editor-background));
        color: var(
          --vscode-textLink-foreground,
          var(--vscode-charts-blue, var(--vscode-tab-activeForeground, var(--vscode-editor-foreground)))
        );
        font-weight: 700;
        border-radius: 6px 6px 0 0;
        border-bottom-color: var(--vscode-tab-activeBackground, var(--vscode-editor-background));
        z-index: 2;
      }
      .conversation-tab.disabled {
        cursor: default;
        opacity: 0.6;
      }
      .conversation-tab.running {
        border-color: transparent;
        z-index: 3;
      }
      .conversation-tab.running::after {
        content: "";
        position: absolute;
        inset: -1px;
        border-radius: inherit;
        pointer-events: none;
        background:
          repeating-linear-gradient(90deg, var(--vscode-focusBorder, var(--vscode-textLink-foreground)) 0 8px, transparent 8px 14px) top left / 200% 2px repeat-x,
          repeating-linear-gradient(90deg, var(--vscode-focusBorder, var(--vscode-textLink-foreground)) 0 8px, transparent 8px 14px) bottom left / 200% 2px repeat-x,
          repeating-linear-gradient(0deg, var(--vscode-focusBorder, var(--vscode-textLink-foreground)) 0 8px, transparent 8px 14px) left top / 2px 200% repeat-y,
          repeating-linear-gradient(0deg, var(--vscode-focusBorder, var(--vscode-textLink-foreground)) 0 8px, transparent 8px 14px) right top / 2px 200% repeat-y;
        animation: conversationTabRunningFlow 900ms linear infinite;
      }
      .conversation-tab.completed {
        background-color: var(
          --vscode-diffEditor-insertedTextBackground,
          color-mix(in srgb, var(--vscode-charts-green, var(--vscode-terminal-ansiGreen)) 20%, transparent)
        );
      }
      .conversation-tab.errored {
        border-color: var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
        box-shadow: 0 0 0 1px var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
        z-index: 3;
      }
      .conversation-tab-label {
        width: 100%;
        min-width: 0;
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        align-items: center;
        font-size: 12px;
      }
      .conversation-tab-label-text,
      .conversation-tab-label-width {
        grid-area: 1 / 1;
      }
      .conversation-tab-label-text {
        justify-self: center;
        max-width: 100%;
        overflow: hidden;
      }
      .conversation-tab-label-width {
        overflow: hidden;
        visibility: hidden;
        font-weight: 700;
      }
      .conversation-tab-close {
        flex: none;
        border: none;
        background: transparent;
        color: inherit;
        cursor: pointer;
        font-size: 14px;
        line-height: 1;
        padding: 0;
        width: 14px;
        height: 14px;
      }
      .conversation-tab-close:disabled {
        cursor: default;
      }
      @keyframes conversationTabRunningFlow {
        /* Layer order: top, bottom, left, right. Clockwise flow: top →, bottom ←, left ↑, right ↓. */
        from {
          background-position: 0 0, 0 100%, 0 0, 100% 0;
        }
        to {
          background-position: 28px 0, -28px 100%, 0 -28px, 100% 28px;
        }
      }
      @keyframes spin {
        from {
          transform: rotate(0deg);
        }
        to {
          transform: rotate(360deg);
        }
      }
      .icon {
        width: 16px;
        height: 16px;
      }
      #commonCommandButton span {
        width: 16px;
        height: 16px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-family: var(--vscode-editor-font-family);
        font-size: 13px;
        font-weight: 600;
        line-height: 16px;
      }
      #pathPickerButton span {
        width: 16px;
        height: 16px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 14px;
        font-weight: 600;
        line-height: 16px;
      }

`;
