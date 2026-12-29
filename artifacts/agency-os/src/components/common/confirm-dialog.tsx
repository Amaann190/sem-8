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
  // What the dialog shows. It is kept after closing, so the words do not change while the dialog fades out.
  const [shown, setShown] = useState<DialogState>(null);
  const [text, setText] = useState("");
  const resolver = useRef<((value: { confirmed: boolean; text: string }) => void) | null>(null);

  const open = useCallback((options: DialogState) => {
    // A second request while one is open cancels the first.
    resolver.current?.({ confirmed: false, text: "" });
    setText("");
    setShown(options);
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

  const destructive = shown?.destructive !== false;
  const blocked = !!shown?.withInput && !!shown.required && text.trim() === "";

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
            <AlertDialogTitle>{shown?.title}</AlertDialogTitle>
            {shown?.description ? (
              <AlertDialogDescription asChild>
                <div>{shown.description}</div>
              </AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          {shown?.withInput ? (
            <div className="space-y-1.5">
              {shown.inputLabel ? <label className="text-sm font-medium">{shown.inputLabel}</label> : null}
              <Textarea aria-label={shown.inputLabel || "Details"}
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={shown.inputPlaceholder}
                rows={3}
              />
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{shown?.cancelLabel ?? "Cancel"}</AlertDialogCancel>
            <AlertDialogAction
              disabled={blocked}
              className={cn(destructive && "bg-destructive text-white hover:bg-destructive/90")}
              onClick={(e) => {
                e.preventDefault();
                if (!blocked) settle(true);
              }}
            >
              {shown?.confirmLabel ?? (destructive ? "Delete" : "Confirm")}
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
