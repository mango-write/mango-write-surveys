import { onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, type Ref } from "vue";

export function readIsDarkTheme(root?: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false;
  const scoped = root?.closest("[data-theme]")?.getAttribute("data-theme");
  const docTheme = scoped ?? document.documentElement.getAttribute("data-theme");
  if (docTheme === "dark") return true;
  if (docTheme === "light") return false;
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : false;
}

export function useDarkTheme(rootRef?: Ref<HTMLElement | null>) {
  const isDarkTheme = ref(readIsDarkTheme(rootRef?.value ?? null));
  let observer: MutationObserver | null = null;
  let media: MediaQueryList | null = null;

  const update = () => {
    isDarkTheme.value = readIsDarkTheme(rootRef?.value ?? null);
  };

  const attach = () => {
    update();
    if (typeof document !== "undefined" && typeof MutationObserver !== "undefined" && !observer) {
      observer = new MutationObserver(update);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
      const scopedEl = rootRef?.value?.closest("[data-theme]");
      if (scopedEl && scopedEl !== document.documentElement) {
        observer.observe(scopedEl, {
          attributes: true,
          attributeFilter: ["data-theme"],
        });
      }
    }
    if (typeof window !== "undefined" && typeof window.matchMedia === "function" && !media) {
      media = window.matchMedia("(prefers-color-scheme: dark)");
      media.addEventListener("change", update);
    }
  };

  const detach = () => {
    observer?.disconnect();
    observer = null;
    media?.removeEventListener("change", update);
    media = null;
  };

  onMounted(attach);
  onActivated(attach);
  onDeactivated(detach);
  onBeforeUnmount(detach);

  return isDarkTheme;
}
