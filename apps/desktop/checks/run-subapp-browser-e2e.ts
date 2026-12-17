import { spawn } from "node:child_process"
import { access, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import electronBinary from "electron"
import { build } from "esbuild"

async function run(): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "pi-subapp-browser-build-"))
  const output = path.resolve("apps/desktop/checks/.subapp-browser-e2e.mjs")
  try {
    const common = { bundle: true, platform: "node" as const, target: "node22", external: ["electron"], logLevel: "silent" as const }
    await Promise.all([
      build({ ...common, entryPoints: [path.resolve("apps/desktop/src/preload/index.ts")], format: "cjs", outfile: path.join(root, "host.cjs") }),
      build({ ...common, entryPoints: [path.resolve("apps/desktop/src/preload/overlay.ts")], format: "cjs", outfile: path.join(root, "overlay.cjs") }),
      build({ ...common, entryPoints: [path.resolve("apps/desktop/src/subapp-preload/index.ts")], format: "cjs", outfile: path.join(root, "subapp.cjs") }),
      build({ ...common, external: ["electron", "@earendil-works/*"], entryPoints: [path.resolve("apps/desktop/checks/subapp-browser-e2e-main.ts")], format: "esm", outfile: output }),
    ])
    const done = path.join(root, "done")
    const child = spawn(electronBinary as unknown as string, [output], { stdio: "inherit", env: { ...process.env, PI_BROWSER_HOST_PRELOAD: path.join(root, "host.cjs"), PI_BROWSER_OVERLAY_PRELOAD: path.join(root, "overlay.cjs"), PI_BROWSER_SUBAPP_PRELOAD: path.join(root, "subapp.cjs"), PI_BROWSER_DONE: done } })
    const code = await new Promise<number>(resolve => child.once("exit", value => resolve(value ?? 1)))
    if (code !== 0) throw new Error(`SubApp 浏览器验证失败（退出码 ${code}）`)
    await access(done).catch(() => { throw new Error("SubApp 浏览器验证未执行完毕。") })
  } finally {
    await rm(output, { force: true })
    await rm(root, { recursive: true, force: true })
  }
}

void run().catch(error => { console.error(error); process.exitCode = 1 })
