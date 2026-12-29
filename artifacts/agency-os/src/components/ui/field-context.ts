import * as React from "react"

/** What a Field tells the label and the control inside it. Its own file, so Label and Field do not import each other. */
export interface FieldContextValue {
  /** The id of the control. The label points at it. */
  id: string
  /** Ids of the hint and the error that are on screen, separated by a space. */
  describedBy: string | undefined
  invalid: boolean
  required: boolean
}

/** Null outside a Field. */
export const FieldContext = React.createContext<FieldContextValue | null>(null)

type ControlProps = Pick<
  React.AriaAttributes,
  "aria-describedby" | "aria-invalid" | "aria-required"
> & { id?: string }

/**
 * Links a control to the Field around it: id, description, invalid and required. The control's own id, aria-invalid
 * and aria-required win; its own aria-describedby is kept in front. Outside a Field the props come back unchanged.
 */
export function useFieldControl<P extends ControlProps>(props: P): P {
  const field = React.useContext(FieldContext)
  if (!field) return props
  return {
    ...props,
    id: props.id ?? field.id,
    "aria-describedby": [props["aria-describedby"], field.describedBy].filter(Boolean).join(" ") || undefined,
    "aria-invalid": props["aria-invalid"] ?? (field.invalid || undefined),
    "aria-required": props["aria-required"] ?? (field.required || undefined),
  }
}
