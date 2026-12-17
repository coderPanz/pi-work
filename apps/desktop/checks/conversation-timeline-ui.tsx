import { createRoot } from "react-dom/client"
import { useState } from "react"
import type { ChangeSummaryView, ViewSnapshot } from "@pi/shared-types"

import { MessageList } from "../src/renderer/src/components/MessageList.tsx"
import { isRunning, queuedItems, toolSlots, touchedPaths } from "../src/renderer/src/docs.ts"

declare global {
  interface Window { timelineCheck: { setSnapshot: (snapshot: ViewSnapshot) => void; setChanges: (summary: ChangeSummaryView | undefined) => void; copied: string[]; opened: string[] } }
}

function App() {
  const [snapshot, setSnapshot] = useState<ViewSnapshot>()
  const [summary, setChanges] = useState<ChangeSummaryView>()
  window.timelineCheck.setSnapshot = setSnapshot
  window.timelineCheck.setChanges = setChanges
  return <main style={{ height: "100vh", display: "flex" }}><MessageList snapshot={snapshot} running={snapshot === undefined ? false : isRunning(snapshot)} tools={snapshot === undefined ? [] : toolSlots(snapshot)} queued={snapshot === undefined ? [] : queuedItems(snapshot)} installations={[]} installCandidateId={null} onOpenFile={path => window.timelineCheck.opened.push(path)} onCopyPath={path => window.timelineCheck.copied.push(path)} onEdited={() => {}} onRevert={async () => true} touchedPaths={touchedPaths(snapshot)} changes={{ summary, loadDiff: async () => undefined, round: 0, rounds: 1, setRound: () => {} }} /></main>
}

window.timelineCheck = { setSnapshot: () => {}, setChanges: () => {}, copied: [], opened: [] }
createRoot(document.getElementById("root")!).render(<App />)
