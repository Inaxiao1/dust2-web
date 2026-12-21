import {
  isBiliToyApp,
  isToyHostContainer as isSharedToyHostContainer,
  mountToyContainer,
  requestToyLandscapeImmersive,
} from '../scripts/maps/mode-ui/toy-container.js';
import { getStaticRuntime } from '../shared/static-runtime.js';

export { isBiliToyApp, mountToyContainer, requestToyLandscapeImmersive };

/**
 * Detects whether the current match page is running inside a Bilibili Toy container
 * (Bilibili mobile App / HarmonyOS App / bilibilitoy.com iframe), where Bilibili
 * renders floating top-left author badge & top-right gamepad/share/close capsule.
 */
export function isToyHostContainer(
  win = globalThis.window,
  doc = globalThis.document,
  nav = globalThis.navigator,
) {
  return Boolean(
    isSharedToyHostContainer(win, doc, nav) ||
    getStaticRuntime(),
  );
}

export function mountToySafeArea(options = {}) {
  const controller = mountToyContainer({
    ...options,
    autoLandscapeImmersive: options.autoLandscapeImmersive ?? false,
  });
  return controller.dispose;
}
