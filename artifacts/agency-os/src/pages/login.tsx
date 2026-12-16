import { useLogin } from "@workspace/api-client-react";
import { useAuth } from "@/App";
import { useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Eye, EyeOff } from "lucide-react";
import { useState, useEffect } from "react";
import type { AppAuthResponse } from "@/lib/app-user";
import { CompanyLogo } from "@/components/common/CompanyLogo";
import { serverMessage } from "@/lib/server-error";
import { homePath } from "@/lib/route-registry";

interface LoginForm {
  email: string;
  password: string;
}

export default function LoginPage() {
  const { user, login } = useAuth();
  const [, navigate] = useLocation();
  const [showPass, setShowPass] = useState(false);

  useEffect(() => {
    if (user) navigate(homePath(user));
  }, [user, navigate]);

  const { register, handleSubmit, formState: { errors } } = useForm<LoginForm>({
    defaultValues: { email: "", password: "" },
  });

  const loginMutation = useLogin({
    mutation: {
      onSuccess: (response) => {
        const data: AppAuthResponse = response;
        login(data.token, data.user, data.mustChangePassword === true);
        toast.success(`Welcome back, ${data.user.name}!`);
        navigate(homePath(data.user));
      },
      onError: (err: unknown) => {
        const status = err && typeof err === "object" && "status" in err ? (err as { status?: number }).status : undefined;
        const body = err && typeof err === "object" && "data" in err ? (err as { data?: unknown }).data : undefined;
        if (status === 403 && typeof body === "string" && body.includes("<html")) {
          toast.error("Your account has been deactivated. Please contact your administrator.");
          return;
        }
        // 401 keeps the generic text so the form never says which half of the credentials was wrong.
        toast.error(status === 401 ? "Invalid email or password." : serverMessage(err, "Invalid email or password."));
      },
    },
  });

  const onSubmit = (values: LoginForm) => {
    if (loginMutation.isPending) return;
    loginMutation.mutate({ data: { email: values.email.trim(), password: values.password } });
  };

  return (
    <div className="min-h-dvh flex items-center justify-center premium-gradient-bg p-4">
      <div className="w-full max-w-md space-y-6 animated-fade-in">
        <div className="flex justify-center pb-2">
          <CompanyLogo variant="login" size={60} />
        </div>

        <Card className="border-border/60 shadow-xl">
          <CardHeader className="pb-4">
            <CardTitle className="text-xl">Sign in</CardTitle>
            <CardDescription>Enter your credentials to access the platform</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="you@agency.com"
                  data-testid="email-input"
                  {...register("email", { required: "Email is required" })}
                  aria-invalid={!!errors.email}
                  autoComplete="username"
                />
                {errors.email && <p className="text-xs text-destructive">{errors.email.message}</p>}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="password">Password</Label>
                <div className="relative">
                  <Input
                    id="password"
                    type={showPass ? "text" : "password"}
                    placeholder="••••••••"
                    data-testid="password-input"
                    {...register("password", { required: "Password is required" })}
                    aria-invalid={!!errors.password}
                    autoComplete="current-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((s) => !s)}
                    aria-label={showPass ? "Hide password" : "Show password"}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {errors.password && <p className="text-xs text-destructive">{errors.password.message}</p>}
              </div>

              <Button
                type="submit"
                className="w-full btn-micro-anim"
                data-testid="login-button"
                disabled={loginMutation.isPending}
              >
                {loginMutation.isPending ? "Signing in..." : "Sign in"}
              </Button>
            </form>

            <p className="mt-4 text-center text-xs text-muted-foreground">
              Forgot your password? Ask your administrator to reset it for you.
            </p>

            <div className="mt-3 text-center text-sm text-muted-foreground">
              Don't have an account?{" "}
              <button
                type="button"
                onClick={() => navigate("/register")}
                className="font-medium text-primary hover:underline"
              >
                Create account
              </button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
