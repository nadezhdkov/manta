/**
 * The editor's look, part two: settings and colours (editor-theme.ts, code-host.ts) cannot round a corner or leave room
 * between panels, so the daemon adds one small stylesheet to the workbench page it proxies. It is served from the editor's
 * own base path (same origin, so the workbench's Content-Security-Policy allows it), and it only uses the `--vscode-*`
 * variables the colour theme already sets, so it follows the Manta theme. It is cosmetic: if VS Code renames a class, the
 * editor loses a rounded corner, nothing breaks.
 */

export const SKIN_FILE = "_manta/skin.css";

export const skinUrl = (workspaceId: string): string => `/code/${workspaceId}/${SKIN_FILE}`;

/** The page with the stylesheet link added at the end of <head>; the page unchanged when it has no <head>. */
export function injectSkin(html: string, workspaceId: string): string {
  const link = `<link rel="stylesheet" href="${skinUrl(workspaceId)}">`;
  const at = html.search(/<\/head>/i);
  return at < 0 ? html : `${html.slice(0, at)}${link}${html.slice(at)}`;
}

export const SKIN_CSS = `
/* Manta editor skin: rounded panels with room between them. Layout is VS Code's; this only paints. */
.monaco-workbench { background-color: var(--vscode-titleBar-activeBackground, var(--vscode-editor-background)); }
.monaco-workbench .part.sidebar, .monaco-workbench .part.editor, .monaco-workbench .part.panel, .monaco-workbench .part.auxiliarybar {
  clip-path: inset(4px round 12px);
}
.monaco-workbench .part.activitybar, .monaco-workbench .part.statusbar, .monaco-workbench .part.titlebar { border-color: transparent !important; }
.monaco-workbench .part.statusbar { background: transparent !important; }
.monaco-workbench .part.titlebar .window-title, .monaco-workbench .part.titlebar .titlebar-center { visibility: hidden; }

/* Tabs as small pills */
.monaco-workbench .part.editor > .content .editor-group-container > .title .tabs-container > .tab { border-radius: 8px; margin: 4px 2px 4px 4px; border-right-color: transparent; }
.monaco-workbench .part.editor > .content .editor-group-container > .title .tabs-container > .tab.active { background-color: var(--vscode-list-hoverBackground); }

/* Widgets, menus, inputs and buttons */
.monaco-workbench .monaco-menu .monaco-action-bar, .monaco-workbench .context-view .monaco-menu, .monaco-workbench .quick-input-widget, .monaco-workbench .monaco-hover,
.monaco-workbench .editor-widget, .monaco-editor .suggest-widget, .monaco-editor .monaco-hover, .monaco-workbench .notifications-toasts .notification-toast { border-radius: 10px; overflow: hidden; }
.monaco-workbench .monaco-button, .monaco-workbench .monaco-inputbox, .monaco-workbench .monaco-select-box, .monaco-workbench .monaco-custom-toggle { border-radius: 8px; }
.monaco-workbench .monaco-list .monaco-list-row { border-radius: 6px; }
.monaco-workbench .activitybar .action-item .action-label, .monaco-workbench .activitybar .action-item { border-radius: 8px; }
`;
