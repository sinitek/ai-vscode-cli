export const CHAT_AREA_STYLES = `      /* Chat Area */
      .chat-area {
        flex: 1;
        overflow-y: auto;
        overflow-anchor: none;
        padding: 20px var(--panel-content-padding);
        margin: 0;
        background: var(--vscode-editor-background);
        min-height: 0;
        box-sizing: border-box;
        border: none;
        border-radius: 0;
        position: relative;
      }
      .chat-area:focus-visible {
        outline: 1px solid var(--vscode-focusBorder);
        outline-offset: -1px;
      }
      .chat-filter-toggle {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
        line-height: 1.4;
        user-select: none;
        cursor: pointer;
        padding: 0 2px;
      }
      .chat-filter-toggle input {
        margin: 0;
        cursor: pointer;
      }
      .scroll-to-bottom-wrap {
        position: sticky;
        bottom: 16px;
        height: 0;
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
      .messages {
        display: flex;
        flex-direction: column;
        gap: 20px;
        max-width: 100%;
        padding-bottom: 10px;
      }
      .conversation-messages-loading {
        min-height: 72px;
        display: flex;
        align-items: center;
        gap: 10px;
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
      }
      .conversation-messages-loading-spinner {
        width: 14px;
        height: 14px;
        flex: 0 0 14px;
        border: 2px solid var(--vscode-widget-border);
        border-top-color: var(--vscode-progressBar-background, var(--vscode-focusBorder));
        border-radius: 50%;
        box-sizing: border-box;
        animation: conversationMessagesSpin 0.8s linear infinite;
      }
      @keyframes conversationMessagesSpin {
        to { transform: rotate(360deg); }
      }
      @media (prefers-reduced-motion: reduce) {
        .conversation-messages-loading-spinner { animation: none; }
      }

`;
