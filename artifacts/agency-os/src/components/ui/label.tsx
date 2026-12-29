import * as React from "react"

import { FieldContext } from "@/components/ui/field-context"
import { cn } from "@/lib/utils"

function Label({ className, htmlFor, onClick, ...props }: React.ComponentProps<"label">) {
  const field = React.useContext(FieldContext)

  // A click on a label also clicks its control, which would open a select. For a select it only moves the focus there.
  const handleClick = (event: React.MouseEvent<HTMLLabelElement>) => {
    onClick?.(event)
    if (event.defaultPrevented) return
    const label = event.currentTarget
    const clicked = event.target
    // A click on something inside the label that has its own job, or in a popup that only React sees as its child.
    if (!(clicked instanceof Element) || !label.contains(clicked) || clicked.closest("a, button, input, select, textarea")) return
    const control = label.control
    if (control instanceof HTMLButtonElement && control.getAttribute("role") === "combobox") {
      event.preventDefault()
      control.focus()
    }
  }

  return (
    <label
      data-slot="label"
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        className
      )}
      {...props}
      htmlFor={htmlFor ?? field?.id}
      onClick={handleClick}
    />
  )
}

export { Label }
