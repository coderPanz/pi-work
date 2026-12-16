export type FatalErrorSource = "stdout" | "stderr" | "uncaughtException" | "unhandledRejection"

export interface FatalErrorActions {
  showDialog: (title: string, message: string, detail: string) => void
  exit: (code: number) => void
}

const SOURCE_LABELS: Record<FatalErrorSource, string> = {
  stdout: "标准输出",
  stderr: "标准错误输出",
  uncaughtException: "未捕获异常",
  unhandledRejection: "未处理的 Promise 拒绝",
}

const MAX_DETAIL_LENGTH = 3000

const stringify = (value: unknown): string => {
  try {
    return String(value)
  } catch {
    return "未知错误"
  }
}

const errorCode = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined
  const code = error.code
  return typeof code === "string" ? code : undefined
}

const truncate = (value: string): string =>
  value.length > MAX_DETAIL_LENGTH ? `${value.slice(0, MAX_DETAIL_LENGTH)}\n…` : value

/** 生成不会再次写 stdout/stderr 的致命错误文案，避免 EPIPE 错误框循环。 */
export const formatFatalError = (error: unknown, source: FatalErrorSource): { title: string; message: string; detail: string } => {
  const brokenPipe = errorCode(error) === "EPIPE"
  const summary = error instanceof Error ? `${error.name}: ${error.message}` : stringify(error)
  const stack = error instanceof Error && error.stack !== undefined ? error.stack : ""
  const detail = [
    `错误来源：${SOURCE_LABELS[source]}`,
    `错误信息：${summary}`,
    stack === "" ? undefined : `调用栈：\n${stack}`,
    "关闭此提示后，WorkPi 将立即退出。",
  ].filter((line): line is string => line !== undefined).join("\n\n")

  return {
    title: "WorkPi 需要退出",
    message: brokenPipe ? "日志输出通道已断开，WorkPi 无法继续运行。" : "WorkPi 主进程发生未处理的错误。",
    detail: truncate(detail),
  }
}

/**
 * 接管主进程致命错误：无论同时收到多少个错误，只展示一次原生弹窗并强制退出。
 * 处理函数内禁止使用 console，否则已断开的输出管道会再次触发 EPIPE。
 */
export const installFatalErrorHandlers = (process: NodeJS.Process, actions: FatalErrorActions): (() => void) => {
  let handling = false
  const handle = (error: unknown, source: FatalErrorSource): void => {
    if (handling) return
    handling = true
    const content = formatFatalError(error, source)
    try {
      actions.showDialog(content.title, content.message, content.detail)
    } finally {
      actions.exit(1)
    }
  }

  const onStdoutError = (error: Error): void => { handle(error, "stdout") }
  const onStderrError = (error: Error): void => { handle(error, "stderr") }
  const onUncaughtException = (error: Error): void => { handle(error, "uncaughtException") }
  const onUnhandledRejection = (reason: unknown): void => { handle(reason, "unhandledRejection") }

  process.stdout.on("error", onStdoutError)
  process.stderr.on("error", onStderrError)
  process.on("uncaughtException", onUncaughtException)
  process.on("unhandledRejection", onUnhandledRejection)

  return () => {
    process.stdout.off("error", onStdoutError)
    process.stderr.off("error", onStderrError)
    process.off("uncaughtException", onUncaughtException)
    process.off("unhandledRejection", onUnhandledRejection)
  }
}
