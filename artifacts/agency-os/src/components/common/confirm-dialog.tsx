import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export interface ConfirmOptions {
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button. Defaults to true; pass false for non-destructive confirmations. */
  destructive?: boolean;
}

export interface PromptOptions extends ConfirmOptions {
  inputLabel?: string;
  inputPlaceholder?: string;
  /** When true the dialog cannot be confirmed with an empty value. */
  required?: boolean;
}

type DialogState = (ConfirmOptions & Partial<PromptOptions> & { withInput: boolean }) | null;

interface ConfirmApi {
  /** Resolves true when the user confirms, false on Cancel / Escape / outside click. */
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  /** Resolves the entered text when confirmed, or null when the user cancels. */
  promptText: (options: PromptOptions) => Promise<string | null>;
}

const ConfirmContext = createContext<ConfirmApi | null>(null);

/**
 * One shared confirmation dialog (built on ui/alert-dialog) for every
 * destructive or irreversible action.
 *
 *   const confirm = useConfirm();
 *   if (!(await confirm({ title: "Delete client?", description: "..." }))) return;
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<DialogState>(null);
  const [text, setText] = useState("");
  const resolver = useRef<((value: { confirmed: boolean; text: string }) => void) | null>(null);

  const open = useCallback((options: DialogState) => {
    // A second request while one is open cancels the first.
    resolver.current?.({ confirmed: false, text: "" });
    setText("");
    setState(options);
    return new Promise<{ confirmed: boolean; text: string }>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const api = useMemo<ConfirmApi>(
    () => ({
      confirm: async (options) => (await open({ ...options, withInput: false })).confirmed,
      promptText: async (options) => {
        const result = await open({ ...options, withInput: true });
        return result.confirmed ? result.text : null;
      },
    }),
    [open],
  );

  const settle = (confirmed: boolean) => {
    resolver.current?.({ confirmed, text });
    resolver.current = null;
    setState(null);
  };

  const destructive = state?.destructive !== false;
  const blocked = !!state?.withInput && !!state.required && text.trim() === "";

  return (
    <ConfirmContext.Provider value={api}>
      {children}
      <AlertDialog
        open={state !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) settle(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{state?.title}</AlertDialogTitle>
            {state?.description ? (
              <AlertDialogDescription asChild>
                <div>{state.description}</div>
              </AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          {state?.withInput ? (
            <div className="space-y-1.5">
              {state.inputLabel ? <label className="text-sm font-medium">{state.inputLabel}</label> : null}
              <Textarea aria-label={state.inputLabel || "Details"}
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={state.inputPlaceholder}
                rows={3}
              />
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{state?.cancelLabel ?? "Cancel"}</AlertDialogCancel>
            <AlertDialogAction
              disabled={blocked}
              className={cn(destructive && "bg-destructive text-white hover:bg-destructive/90")}
              onClick={(e) => {
                e.preventDefault();
                if (!blocked) settle(true);
              }}
            >
              {state?.confirmLabel ?? (destructive ? "Delete" : "Confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmContext.Provider>
  );
}

function useConfirmApi(): ConfirmApi {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error("useConfirm must be used inside <ConfirmProvider>");
  return ctx;
}

export function useConfirm(): ConfirmApi["confirm"] {
  return useConfirmApi().confirm;
}

export function usePromptText(): ConfirmApi["promptText"] {
  return useConfirmApi().promptText;
}
