"use strict";

this.sidebarFocus = class extends ExtensionAPI {
  getAPI(context) {
    const { extension } = context;
    const id = `${extension.id.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}-sidebar-action`;
    const windowFor = (windowId) => {
      const win = extension.windowManager.get(windowId, context).window;
      return extension.canAccessWindow(win) ? win : null;
    };
    const isOpen = (win) => win.SidebarController.isOpen && win.SidebarController.currentID == id;
    return {
      sidebarFocus: {
        async focus(windowId) {
          windowFor(windowId)?.SidebarController.browser.contentDocument
            ?.getElementById("webext-panels-browser")
            ?.focus();
        },
        async open(windowId) {
          const win = windowFor(windowId);
          if (win && !isOpen(win)) await win.SidebarController.show(id);
        },
        async toggle(windowId) {
          const win = windowFor(windowId);
          if (!win) return false;
          if (isOpen(win)) {
            win.SidebarController.hide();
            return false;
          }
          await win.SidebarController.show(id);
          return true;
        },
      },
    };
  }
};
