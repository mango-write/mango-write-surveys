import { defineComponent, h } from "vue";
import { mount } from "@vue/test-utils";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDarkTheme } from "./useDarkTheme.js";

function mockMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<() => void>();
  const mql = {
    get matches() {
      return matches;
    },
    media: "(prefers-color-scheme: dark)",
    addEventListener: (_: string, cb: () => void) => listeners.add(cb),
    removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
  };
  const original = window.matchMedia;
  window.matchMedia = vi.fn().mockReturnValue(mql) as never;
  return {
    setMatches(next: boolean) {
      matches = next;
      for (const cb of listeners) cb();
    },
    restore() {
      window.matchMedia = original;
    },
  };
}

const Probe = defineComponent({
  setup() {
    const isDark = useDarkTheme();
    return () => h("div", { "data-dark": String(isDark.value) });
  },
});

describe("useDarkTheme", () => {
  let mediaMock: ReturnType<typeof mockMatchMedia> | null = null;

  afterEach(() => {
    document.documentElement.removeAttribute("data-theme");
    mediaMock?.restore();
    mediaMock = null;
  });

  it("responds to both data-theme attribute and prefers-color-scheme: dark", async () => {
    mediaMock = mockMatchMedia(true);
    const wrapper = mount(Probe);
    await flushPromises();
    expect(wrapper.attributes("data-dark")).toBe("true");

    // Explicit light overrides OS dark
    document.documentElement.setAttribute("data-theme", "light");
    await flushPromises();
    expect(wrapper.attributes("data-dark")).toBe("false");

    // Explicit dark overrides OS light
    mediaMock.setMatches(false);
    document.documentElement.setAttribute("data-theme", "dark");
    await flushPromises();
    expect(wrapper.attributes("data-dark")).toBe("true");

    // Removing explicit attribute falls back to OS preference
    document.documentElement.removeAttribute("data-theme");
    await flushPromises();
    expect(wrapper.attributes("data-dark")).toBe("false");

    mediaMock.setMatches(true);
    await flushPromises();
    expect(wrapper.attributes("data-dark")).toBe("true");
    wrapper.unmount();
  });
});
