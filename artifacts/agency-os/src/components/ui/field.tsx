import * as React from "react"

import { FieldContext } from "@/components/ui/field-context"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"

export interface FieldProps {
  label?: React.ReactNode
  /** The message under the control. The control is marked invalid while there is one. */
  error?: string
  /** Help text under the control. */
  hint?: React.ReactNode
  /** Draws a star next to the label and sets aria-required. The form still checks the value itself. */
  required?: boolean
  /** The id of the control. Made up when left out. */
  id?: string
  className?: string
  labelClassName?: string
  children: React.ReactNode
}

/**
 * One label, one control, and its hint and error, linked for screen readers. Put exactly one Input, Textarea or
 * SelectTrigger inside: they pick up the id and the messages by themselves. Give an explicit id to the Field, not to
 * the control.
 */
function Field({ label, error, hint, required = false, id: idProp, className, labelClassName, children }: FieldProps) {
  const ownId = React.useId()
  const id = idProp ?? ownId
  const invalid = !!error
  const hasHint = hint !== undefined && hint !== null && hint !== false && hint !== ""
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const describedBy = [hasHint && hintId, invalid && errorId].filter(Boolean).join(" ") || undefined
  const context = React.useMemo(() => ({ id, describedBy, invalid, required }), [id, describedBy, invalid, required])

  const labelElement = label ? <Label className={labelClassName}>{label}</Label> : null

  return (
    <FieldContext.Provider value={context}>
      <div data-slot="field" className={cn("space-y-1.5", className)}>
        {labelElement && required ? (
          <div className="flex items-center gap-1">
            {labelElement}
            {/* Beside the label, not in it: the star is no part of the name of the control. */}
            <span aria-hidden="true" className="text-sm leading-none font-medium text-destructive">*</span>
          </div>
        ) : (
          labelElement
        )}
        {children}
        {hasHint ? <p id={hintId} className="text-xs text-muted-foreground">{hint}</p> : null}
        {invalid ? <p id={errorId} role="alert" className="text-xs text-destructive">{error}</p> : null}
      </div>
    </FieldContext.Provider>
  )
}

export { Field }
