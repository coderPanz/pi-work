/** 共享聊天消息流插槽：宿主只负责挂载 SubApp 传入的节点，不解析内容。 */
export type SharedChatSlotPlacement =
  | { readonly position: "after-entry"; readonly entryId: number }
  | { readonly position: "before-composer" }
  | { readonly position: "after-composer" }

export type SharedChatSlot = {
  /** 稳定标识，SubApp 用它更新/移除插槽。 */
  readonly id: string
  readonly placement: SharedChatSlotPlacement
  /** 节点所有权归 SubApp；宿主不 clone、不重排子树、不改属性。 */
  readonly element: HTMLElement
  /** 无障碍分组名，可选。 */
  readonly label?: string
}
