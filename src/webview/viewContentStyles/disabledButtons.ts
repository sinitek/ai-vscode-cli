// 配置中心的组件和宿主都有 !important 主题规则。状态层确保禁用时也能覆盖悬停、主操作及危险色。
export const DISABLED_BUTTON_STYLES = `
      @layer disabled-buttons {
        button:disabled,
        :is(button, [role="button"], .ant-btn)[aria-disabled="true"],
        :is(button, [role="button"]).is-loading,
        .ant-btn-disabled,
        .ant-btn-loading {
          --button-neutral-text: var(--vscode-editor-foreground);
          --button-neutral-base: var(--vscode-editor-background);
          color: color-mix(in srgb, var(--button-neutral-text) 78%, var(--button-neutral-base)) !important;
          background: color-mix(in srgb, var(--button-neutral-text) 5%, var(--button-neutral-base)) !important;
          border-color: var(--vscode-contrastBorder, color-mix(in srgb, var(--button-neutral-text) 22%, var(--button-neutral-base))) !important;
          opacity: 1 !important;
          filter: grayscale(1) !important;
          box-shadow: none !important;
          transition: none !important;
        }
        button:disabled,
        :is(button, [role="button"], .ant-btn)[aria-disabled="true"],
        .ant-btn-disabled {
          cursor: not-allowed !important;
        }
      }
`;
