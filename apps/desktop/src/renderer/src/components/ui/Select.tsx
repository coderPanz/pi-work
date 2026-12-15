import type { ComponentProps } from "react"

import { Select as BaseSelect } from "../../../../subapp-ui-kit/Select.tsx"
import "../../styles/components.css"

export type SelectProps = ComponentProps<typeof BaseSelect>
export type { SelectOption } from "../../../../subapp-ui-kit/Select.tsx"

/** Reuse the existing picker navigation and search with the WorkPi visual treatment. */
export function Select({ className = "", ...props }: SelectProps) {
  return <BaseSelect {...props} className={`workpi-select ${className}`} />
}
