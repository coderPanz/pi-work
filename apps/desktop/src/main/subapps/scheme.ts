/** SubApp 自定义协议名；主进程入口只需这个小模块即可在 app ready 前注册。 */
import { protocol } from "electron"

export const subappScheme = "pi-subapp"
let schemeRegistered = false

/** 必须在 app.whenReady() 前调用；否则 Electron 不会把自定义 scheme 当成安全标准 origin。 */
export const registerSubappScheme = (): void => {
  if (schemeRegistered) return
  protocol.registerSchemesAsPrivileged([{
    scheme: subappScheme,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  }])
  schemeRegistered = true
}
