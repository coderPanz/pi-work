import { spawn } from "node:child_process"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { build } from "esbuild"
import electronBinary from "electron"

async function run(): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "workpi-ui-"))
  const screenshots = path.resolve(".data-test/workpi-ui")
  try {
    await mkdir(screenshots, { recursive: true })
    const main = path.join(root, "check.mjs")
    await build({ entryPoints: [path.resolve("apps/desktop/checks/workpi-ui-e2e-main.ts")], bundle: true, platform: "node", format: "esm", target: "node22", outfile: main, external: ["electron"], logLevel: "silent" })
    const child = spawn(electronBinary as unknown as string, [main], { stdio: "inherit", env: { ...process.env, PI_WORKPI_UI_ROOT: root, PI_WORKPI_UI_SCREENSHOTS: screenshots } })
    const code = await new Promise<number>((resolve, reject) => { child.once("error", reject); child.once("exit", value => resolve(value ?? 1)) })
    if (code !== 0) throw new Error(`WorkPi 桌面界面验证失败（退出码 ${code}）`)
    await rm(path.join(screenshots, "99-failure.png"), { force: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

void run().catch(error => { console.error(error); process.exitCode = 1 })
