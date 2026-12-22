import { defineComponent, h } from "vue";
import { describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { useI18n } from "vue-i18n";
import { useConfirm } from "@mango-write/ui-vue/lib/confirm";
import { useNotify } from "@mango-write/ui-vue/lib/notify";

import { useSurveysHost } from "./host.js";
import { mountSurveyWidget, type SurveysHost } from "./mount.js";

const ProbeWidget = defineComponent({
  name: "ProbeWidget",
  props: {
    surveyTitle: { type: String, required: true },
  },
  setup(props) {
    const host = useSurveysHost();
    const { t } = useI18n();
    return () =>
      h("div", { class: "probe-widget" }, [
        h("span", { class: "probe-title" }, props.surveyTitle),
        h("span", { class: "probe-i18n" }, t("surveys.heading")),
        h(
          "button",
          {
            class: "probe-nav",
            onClick: () => host.navigate({ name: "surveys.list" }),
          },
          "go",
        ),
      ]);
  },
});

describe("mountSurveyWidget (dsh / non-Vue host seam)", () => {
  it("mounts a survey component into a raw HTMLElement, updates props, and disposes cleanly", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const navigate = vi.fn();
    const host: SurveysHost = {
      transport: {
        request: vi.fn(async () => ({ items: [] })) as never,
      },
      notify: {
        success: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
      },
      navigate,
      renderMarkdown: (src) => src,
    };

    const mounted = mountSurveyWidget(container, {
      host,
      component: ProbeWidget,
      props: { surveyTitle: "Initial Survey" },
      locale: "en-US",
    });

    try {
      expect(container.querySelector(".probe-title")?.textContent).toBe("Initial Survey");
      expect(container.querySelector(".probe-i18n")?.textContent?.length).toBeGreaterThan(0);

      (container.querySelector(".probe-nav") as HTMLButtonElement).click();
      expect(navigate).toHaveBeenCalledWith({ name: "surveys.list" });

      mounted.updateProps({ surveyTitle: "Updated Survey" });
      await Promise.resolve();
      expect(container.querySelector(".probe-title")?.textContent).toBe("Updated Survey");
    } finally {
      mounted.dispose();
      // Idempotent second dispose
      mounted.dispose();
      expect(container.childNodes.length).toBe(0);
      container.remove();
    }
  });

  it("mounts dedicated ConfirmHost and ToastHost per widget instance", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    let triggerConfirm!: () => void;
    let triggerToast!: () => void;

    const HostProbe = defineComponent({
      name: "HostProbe",
      setup() {
        const confirm = useConfirm();
        const notify = useNotify();
        triggerConfirm = () => {
          confirm.require({
            header: "Confirm action",
            message: "Standalone host confirm message",
          });
        };
        triggerToast = () => {
          notify.add({
            severity: "success",
            summary: "Standalone toast notice",
            life: 0,
          });
        };
        return () => h("div", { class: "host-probe" }, "ready");
      },
    });

    const host: SurveysHost = {
      transport: { request: vi.fn(async () => ({ items: [] })) as never },
      notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
      navigate: vi.fn(),
      renderMarkdown: (src) => src,
    };

    const mounted = mountSurveyWidget(container, {
      host,
      component: HostProbe,
      locale: "en-US",
    });

    try {
      expect(container.querySelector(".mw-toast-host")).toBeTruthy();

      triggerToast();
      await flushPromises();
      expect(container.textContent).toContain("Standalone toast notice");

      triggerConfirm();
      await flushPromises();
      expect(document.body.textContent).toContain("Standalone host confirm message");
    } finally {
      mounted.dispose();
      container.remove();
    }
  });
});
