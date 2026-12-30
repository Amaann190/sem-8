import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { mustConfirmClose, type UnsavedChanges } from "@/lib/unsaved-changes"

/**
 * The root behind Dialog and Sheet when they are given `unsavedChanges`. Escape, a click on the backdrop and the X
 * then ask before typed work is thrown away. A form's own Cancel and Save buttons set `open` themselves and never ask.
 *
 * The question is its own dialog, not useConfirm: it has to disappear when the form closes underneath it (a save that
 * finishes meanwhile) and to hand the focus back to the field, which the shared confirmation offers no way to do.
 */
export function GuardedDialogRoot({
  unsavedChanges,
  onOpenChange,
  actionsRef,
  ...props
}: DialogPrimitive.Root.Props & { unsavedChanges: UnsavedChanges }) {
  const ownActions = React.useRef<DialogPrimitive.Root.Actions | null>(null)
  const actions = actionsRef ?? ownActions
  const [asking, setAsking] = React.useState(false)
  const formOpen = props.open !== false

  // The form closed or was saved while the question was on screen: there is nothing left to ask, now or later.
  if (asking && (!formOpen || !(typeof unsavedChanges === "function" ? unsavedChanges() : unsavedChanges))) setAsking(false)

  // A press on the backdrop takes the focus off the field before the question comes up, so the last one is remembered.
  const lastFocused = React.useRef<HTMLElement | null>(null)
  const returnTo = React.useRef<HTMLElement | null>(null)
  React.useEffect(() => {
    if (!formOpen || asking) return undefined
    const remember = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) lastFocused.current = event.target
    }
    document.addEventListener("focusin", remember)
    return () => document.removeEventListener("focusin", remember)
  }, [formOpen, asking])

  return (
    <>
      <DialogPrimitive.Root
        {...props}
        actionsRef={actions}
        onOpenChange={(open, details) => {
          if (mustConfirmClose(open, details.reason, unsavedChanges)) {
            details.cancel()
            if (asking) return
            const active = document.activeElement
            returnTo.current = active instanceof HTMLElement && active !== document.body ? active : lastFocused.current
            setAsking(true)
            return
          }
          onOpenChange?.(open, details)
        }}
      />
      <AlertDialog open={asking && formOpen} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (returnTo.current?.isConnected) returnTo.current.focus()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Discard changes?</AlertDialogTitle>
            <AlertDialogDescription>What you entered has not been saved.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive-solid text-white hover:bg-destructive-solid/90"
              onClick={() => {
                returnTo.current = null
                // Closing this way reports back through onOpenChange, with a reason that is not asked about again.
                actions.current?.close()
              }}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
