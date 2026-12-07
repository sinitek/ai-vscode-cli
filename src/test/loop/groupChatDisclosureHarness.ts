import assert = require("node:assert/strict");
import * as vm from "node:vm";

/** Exercise the generated delegated click handler, including clicks on its SVG. */
export function assertBottomArrowClickCollapsesCurrentBubble(html: string): void {
  const disclosures = html.match(/<details\b[^]*?<\/details>/gu) ?? [];
  assert.ok(disclosures.length >= 2, "fixture includes an adjacent disclosure");
  for (const disclosure of disclosures) {
    assert.doesNotMatch(disclosure, /^<details[^>]*\sopen(?:[\s=>])/u);
    assert.match(disclosure, /<button class="disclosure-collapse" type="button" data-action="collapseDisclosure" aria-label="收起此消息"[^>]*><svg[^>]*aria-hidden="true"[^]*?<\/svg><\/button>\s*<\/details>$/u,
      "accessible arrow is the last control beneath the expanded content");
  }

  const start = html.indexOf('document.addEventListener("click", (event) => {');
  const end = html.indexOf("function isLoopGroupChatHostMessage", start);
  assert.ok(start >= 0 && end > start, "generated document click listener exists");
  type Target = { closest: (selector: string) => unknown };
  let click: ((event: { target: Target }) => void) | undefined;
  const document = {
    activeElement: null as unknown,
    addEventListener: (name: string, handler: typeof click) => {
      assert.equal(name, "click");
      click = handler;
    },
  };
  vm.runInNewContext(html.slice(start, end), {
    document,
    handleChatImageClick: () => false,
    handleChatLinkClick: () => false,
  });
  assert.ok(click);

  for (const siblingOpen of [false, true]) {
    const sibling = { open: siblingOpen };
    let focusCalls = 0;
    const summary = {
      focus: (options: { preventScroll: boolean }) => {
        assert.equal(options.preventScroll, true);
        document.activeElement = summary;
        focusCalls++;
      },
    };
    const current = {
      open: true,
      querySelector: (selector: string) => {
        assert.equal(selector, "summary");
        return summary;
      },
    };
    const button = {
      getAttribute: (name: string) => name === "data-action" ? "collapseDisclosure" : null,
      closest: (selector: string): unknown => {
        if (selector === "[data-action]") return button;
        assert.equal(selector, "details[open]");
        return current.open ? current : null;
      },
    };
    const svg = { closest: (selector: string) => {
      assert.equal(selector, "[data-action]");
      return button;
    } };
    for (const target of [button, svg]) {
      current.open = true;
      document.activeElement = button;
      click({ target });
      assert.equal(current.open, false, "clicking the bottom arrow closes its own bubble");
      assert.equal(sibling.open, siblingOpen, "adjacent bubble keeps its open/closed state");
      assert.equal(document.activeElement, summary, "focus returns to the current title");
    }
    assert.equal(focusCalls, 2);
    click({ target: button });
    assert.equal(focusCalls, 2, "a repeated click on a closed disclosure is harmless");
  }
}
