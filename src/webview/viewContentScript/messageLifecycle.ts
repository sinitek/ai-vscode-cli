// Shared lifecycle operations for conversation message events.
export const VIEW_CONTENT_SCRIPT_MESSAGE_LIFECYCLE = `      function createConversationMessageLifecycle(data, message) {
        const tabId = typeof data.tabId === "string" ? data.tabId : getActiveConversationTabId();
        const hasContent = Boolean(String(message && message.content || "").trim());
        return {
          tabId,
          hasContent,
          syncError: () => syncTabErrorFromMessage(tabId, message, data.type),
          shouldRender: () => shouldHandleTabScopedEvent(data),
          settlePromptSubmission: () => {
            if (hasContent) {
              settlePromptSubmission(tabId, null, true);
            }
          },
          recoverError: (source = data.type) => {
            if (hasContent) {
              setTabErrored(tabId, false, source, message);
            }
          },
        };
      }
`;
