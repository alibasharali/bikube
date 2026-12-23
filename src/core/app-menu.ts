/**
 * The macOS application menu's own items: what each menu holds and the command each item sends
 * the main window, where it runs exactly as its shortcut or palette row does. Node-free: main
 * builds the menu from it, the renderer runs the commands.
 */

/** What a menu item asks the main window to do. */
export const MENU_COMMANDS = [
  'settings',
  'palette',
  'openShell',
  'newCard',
  'newWorkspace',
  'openOrchestrator',
  'saveFile',
  'closePane',
  'closeCard',
  'find',
  'copyCommandOutput',
  'togglePanel',
  'view:kanban',
  'view:grid',
  'sidebar:nested',
  'sidebar:split',
  'theme:system',
  'theme:light',
  'theme:dark',
  'back',
  'nextWaiting',
  'agentSetup',
  'messageBoard',
  'architecture',
  'gitView',
  'editDescription',
  'renameCard',
  'openInWindow',
  'splitRight',
  'splitDown',
  'zoomPane',
  'focusNextPane',
  'focusPreviousPane',
  'equalizePanes',
  'previousPrompt',
  'nextPrompt'
] as const
export type MenuCommand = (typeof MENU_COMMANDS)[number]

export const isMenuCommand = (value: unknown): value is MenuCommand =>
  typeof value === 'string' && (MENU_COMMANDS as readonly string[]).includes(value)

export type MenuEntry =
  { label: string; command: MenuCommand } | { label: string; items: MenuEntry[] } | 'separator'

const item = (label: string, command: MenuCommand): MenuEntry => ({ label, command })

/** File, above its Close Window. */
export const FILE_MENU: MenuEntry[] = [
  item('New Terminal', 'openShell'),
  item('New Card…', 'newCard'),
  item('New Workspace…', 'newWorkspace'),
  'separator',
  item('Open Orchestrator', 'openOrchestrator'),
  'separator',
  item('Save File', 'saveFile'),
  'separator',
  item('Close Pane or Tab', 'closePane'),
  item('Close Card', 'closeCard')
]

/** Edit, after the standard undo, cut, copy and paste. */
export const EDIT_MENU: MenuEntry[] = [
  item('Find…', 'find'),
  item('Copy Command Output', 'copyCommandOutput')
]

/** View, above Reload and the zoom items. */
export const VIEW_MENU: MenuEntry[] = [
  item('Command Palette…', 'palette'),
  item('Toggle Side Panel', 'togglePanel'),
  'separator',
  {
    label: 'Board',
    items: [item('Kanban', 'view:kanban'), item('Grid', 'view:grid')]
  },
  {
    label: 'Sidebar',
    items: [item('Nested', 'sidebar:nested'), item('Split', 'sidebar:split')]
  },
  {
    label: 'Theme',
    items: [
      item('System', 'theme:system'),
      item('Light', 'theme:light'),
      item('Dark', 'theme:dark')
    ]
  }
]

/** Workspace: where to go in the active workspace, and the open card. */
export const WORKSPACE_MENU: MenuEntry[] = [
  item('Back to Board', 'back'),
  item('Next Waiting Card', 'nextWaiting'),
  'separator',
  item('Agent Setup', 'agentSetup'),
  item('Message Board', 'messageBoard'),
  item('Architecture Diagram', 'architecture'),
  item('Git', 'gitView'),
  'separator',
  item('Rename Card…', 'renameCard'),
  item('Edit Description…', 'editDescription'),
  item('Open in New Window', 'openInWindow')
]

/** Terminal: the open card's panes and prompts. */
export const TERMINAL_MENU: MenuEntry[] = [
  item('Split Right', 'splitRight'),
  item('Split Down', 'splitDown'),
  'separator',
  item('Zoom Pane', 'zoomPane'),
  item('Next Pane', 'focusNextPane'),
  item('Previous Pane', 'focusPreviousPane'),
  item('Equalize Panes', 'equalizePanes'),
  'separator',
  item('Previous Prompt', 'previousPrompt'),
  item('Next Prompt', 'nextPrompt')
]
