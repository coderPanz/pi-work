import {
  AppWindow, ArrowUp, BookOpen, Box, Check, ChevronRight, CircleAlert, CircleEllipsis, Clock3, Ellipsis, FileDiff, FileText, Folder, FolderOpen, GitBranch,
  Globe, Hand, LayoutGrid, Link, Minimize2, MessageSquare, Paperclip, Pencil, Pin, Plus,
  RefreshCcw, RotateCcw, Search, Settings, ShieldCheck, Sparkles, Square, SquarePen, TerminalSquare, Upload, Copy,
  Trash2, X,
} from "lucide-react"
import type { ComponentProps } from "react"

function PanelLeftRounded(props: ComponentProps<"svg">) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <rect x="2" y="3" width="20" height="18" rx="4" />
    <path d="M9 3v18" />
  </svg>
}

const ICONS = {
  sparkles: Sparkles,
  hand: Hand,
  thinking: CircleEllipsis,
  clock: Clock3,
  changes: FileDiff,
  subapp: LayoutGrid,
  "app-window": AppWindow,
  knowledge: BookOpen,
  file: FileText,
  folder: Folder,
  "folder-open": FolderOpen,
  search: Search,
  upload: Upload,
  copy: Copy,
  message: MessageSquare,
  "new-conversation": SquarePen,
  plus: Plus,
  branch: GitBranch,
  compress: Minimize2,
  reset: RotateCcw,
  "arrow-up": ArrowUp,
  attachment: Paperclip,
  stop: Square,
  check: Check,
  chevron: ChevronRight,
  tool: TerminalSquare,
  shield: ShieldCheck,
  alert: CircleAlert,
  model: Box,
  refresh: RefreshCcw,
  trash: Trash2,
  more: Ellipsis,
  pin: Pin,
  pencil: Pencil,
  close: X,
  gear: Settings,
  "panel-left": PanelLeftRounded,
  globe: Globe,
  link: Link,
} as const

export type IconName = keyof typeof ICONS

/** 统一的线性图标；交互控件的名称由外层文字或 aria-label 提供。 */
export function Icon({ name, className = "" }: { readonly name: IconName; readonly className?: string }) {
  const Glyph = ICONS[name]
  return <Glyph className={`size-4 shrink-0 ${className}`} strokeWidth={1.75} aria-hidden="true" focusable="false" />
}
