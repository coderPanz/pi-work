/** 跨文件与沙箱共用的敏感路径规则。 */

export const SENSITIVE_HOME_DIRECTORIES = [
  ".ssh", ".aws", ".gnupg", ".azure", ".kube", ".config/gcloud", ".config/gh",
] as const

/** `.env` / `.env.*` 属于敏感文件；`.env.example` 明确例外。 */
export function isSensitiveDotenvName(name: string): boolean {
  return /^\.env(?:\..+)?$/.test(name) && name !== ".env.example"
}
