export const VIBE_DELEGATION_STYLES = `
      .vibe-request {
        min-width: 0;
        box-sizing: border-box;
        margin-block: 8px;
        padding: 9px 11px;
        border: 1px solid var(--vscode-widget-border, var(--vscode-input-border));
        border-radius: var(--radius-md);
        background: var(--vscode-editorWidget-background);
        line-height: 1.5;
        overflow-wrap: anywhere;
      }
      .vibe-request-heading, .vibe-request li {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .vibe-request-heading { font-weight: 600; }
      .vibe-request-heading svg { flex: none; color: var(--vscode-textLink-foreground); }
      .vibe-request-heading span, .vibe-request-note {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
        font-weight: 400;
      }
      .vibe-request-heading span { margin-left: auto; }
      .vibe-request-note.is-invalid { color: var(--vscode-editorWarning-foreground); }
      .message.assistant .bubble .vibe-request ul {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 6px;
        margin: 7px 0 0;
        padding: 7px 0 0;
        list-style: none;
        border-top: 1px solid var(--vscode-widget-border, var(--vscode-input-border));
      }
      .vibe-request li { flex-wrap: wrap; row-gap: 2px; font-size: 12px; }
      .vibe-request:first-child { margin-top: 0; }
      .vibe-request:last-child { margin-bottom: 0; }
      .vibe-request-model {
        margin-left: auto;
        max-width: 100%;
        color: var(--vscode-descriptionForeground);
        font-family: var(--vscode-editor-font-family, monospace);
      }
      @media (max-width: 420px) {
        .vibe-request-model { flex-basis: 100%; margin-left: 0; }
      }
      .vibe-request-prompt { margin-top: 7px; font-size: 12px; }
      .vibe-request-prompt summary { cursor: pointer; color: var(--vscode-textLink-foreground); }
      .vibe-request-prompt summary:hover { color: var(--vscode-textLink-activeForeground); }
      .vibe-request-prompt summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
      .vibe-request-prompt > div {
        white-space: pre-wrap;
        margin-top: 5px;
        padding: 7px;
        background: var(--vscode-textCodeBlock-background, var(--vscode-editor-background));
        max-height: 16em;
        overflow: auto;
      }
      .vibe-request-target {
        background: var(--vscode-badge-background);
        color: var(--vscode-badge-foreground);
        min-width: 4em;
        max-width: 100%;
        box-sizing: border-box;
        padding: 1px 7px;
        text-align: center;
        border-radius: var(--radius-md);
        font-weight: 600;
      }
      #vibeDelegationManage[hidden],
      .vibe-delegation-actions [hidden],
      .vibe-delegation-unanchored[hidden] {
        display: none;
      }
      #vibeDelegationManage {
        align-self: flex-start;
      }
      .vibe-delegation-card {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        padding: 8px;
        border: 1px solid var(--vscode-widget-border, var(--vscode-input-border));
        border-radius: var(--radius-md);
        background: var(--vscode-editorWidget-background);
        overflow-wrap: anywhere;
      }
      .vibe-delegation-write-scope,
      .vibe-delegation-reprompt {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        margin-top: 6px;
        color: var(--vscode-input-foreground);
        background: var(--vscode-input-background);
        border: 1px solid var(--vscode-input-border, var(--vscode-widget-border));
        border-radius: var(--radius-sm);
        padding: 4px;
        font: inherit;
        resize: vertical;
      }
      .vibe-delegation-heading,
      .vibe-delegation-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
      .vibe-delegation-heading {
        justify-content: space-between;
      }
      .vibe-delegation-task > .vibe-delegation-actions,
      .vibe-delegation-details > .vibe-delegation-actions {
        margin-top: 6px;
      }
      .vibe-delegation-note,
      .vibe-delegation-status,
      .vibe-delegation-error {
        font-size: 12px;
        margin: 4px 0 0;
      }
      .vibe-delegation-note,
      .vibe-delegation-status {
        color: var(--vscode-descriptionForeground);
      }
      .vibe-delegation-error {
        color: var(--vscode-errorForeground);
      }
      .vibe-delegation-task-list {
        list-style: none;
        margin: 6px 0 0;
        padding: 0;
      }
      .vibe-delegation-task {
        padding-top: 6px;
        margin-top: 6px;
        border-top: 1px solid var(--vscode-widget-border, var(--vscode-input-border));
      }
      .vibe-delegation-details > summary {
        cursor: pointer;
        margin-top: 4px;
        color: var(--vscode-textLink-foreground);
      }
      .vibe-delegation-details > pre {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        max-height: 240px;
        overflow-y: auto;
        font-family: var(--vscode-editor-font-family, monospace);
        margin: 3px 0;
        padding: 6px;
        background: var(--vscode-textCodeBlock-background, var(--vscode-editor-background));
      }
      .vibe-delegation-unanchored:not([hidden]) {
        display: grid;
        gap: 6px;
        padding: 0 var(--panel-content-padding) 8px;
      }
`;
