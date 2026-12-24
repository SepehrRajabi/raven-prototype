/** Shown when the pointer or the keyboard is on the row, and where there is no pointer to hover with. */
export const ON_ROW = "hidden group-focus-within/row:flex group-hover/row:flex [@media(hover:none)]:flex";
/** Gives its place up to what `ON_ROW` shows. */
export const OFF_ROW = "group-focus-within/row:hidden group-hover/row:hidden [@media(hover:none)]:hidden";

/** One thing a room's menu offers. Later entries (room settings) go on the end of the list. */
export interface RowMenuItem {
  label: string;
  icon: import("react").ReactNode;
  onSelect: () => void;
}
