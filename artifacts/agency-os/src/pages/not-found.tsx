import { useEffect } from "react";
import { Link } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { AlertCircle } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export default function NotFound() {
  useEffect(() => {
    document.title = "Page not found | Agency OS";
  }, []);
  return (
    <div className="min-h-[60dvh] w-full flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardContent className="pt-6">
          <div className="flex items-center mb-4 gap-2">
            <AlertCircle className="h-8 w-8 text-destructive shrink-0" aria-hidden="true" />
            <h1 className="text-2xl font-bold text-foreground">Page not found</h1>
          </div>

          <p className="text-sm text-muted-foreground">
            The page you are looking for does not exist or has moved.
          </p>
          <Link href="/" className={cn(buttonVariants({ variant: "default" }), "mt-5 inline-flex")}>
            Go to the dashboard
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
