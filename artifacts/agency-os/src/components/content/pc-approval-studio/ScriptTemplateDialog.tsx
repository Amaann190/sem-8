import { RefreshCw, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useStudio } from "./studio-context";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  topic: string;
  onTopicChange: (topic: string) => void;
}

/**
 * Inserts the server's fixed script / scene / shot-list template into the post. It is a template with sample
 * wording, not AI output, and the dialog says so.
 */
export function ScriptTemplateDialog({ open, onOpenChange, topic, onTopicChange }: Props) {
  const { actions, api } = useStudio();
  const pending = api.applyScriptTemplate.isPending;

  const insert = async () => {
    if (await actions.applyScript(topic)) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-primary" />
            Script & Shot-List Template
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <p className="text-xs text-muted-foreground">
            Inserts a generic placeholder structure: a hook, a scene table and a few shot directions. It is a fixed
            template, not AI-written, and its wording is sample text. Edit it before it is used for a shoot.
          </p>
          <div className="space-y-1">
            <label className="text-xs font-bold">Topic or Inspiration Reference</label>
            <Input aria-label="Topic or Inspiration Reference"
              placeholder="e.g. 3 secret agency frameworks for 10x ROI"
              value={topic}
              onChange={(e) => onTopicChange(e.target.value)}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
          <Button onClick={insert} disabled={pending} className="font-bold">
            {pending ? <RefreshCw className="h-4 w-4 mr-1.5 animate-spin" /> : <Sparkles className="h-4 w-4 mr-1.5" />}
            Insert Template
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
