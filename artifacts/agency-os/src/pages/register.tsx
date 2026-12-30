import { useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import { CompanyLogo } from "@/components/common/CompanyLogo";
import { useRegister } from "@workspace/api-client-react";
import { serverMessage } from "@/lib/server-error";

interface RegisterForm {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
}

export default function RegisterPage() {
  const [, navigate] = useLocation();
  const [showPass, setShowPass] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  useEffect(() => {
    document.title = "Create an account | Agency OS";
  }, []);

  const { register, handleSubmit, formState: { errors }, watch } = useForm<RegisterForm>({
    defaultValues: { name: "", email: "", password: "", confirmPassword: "" },
  });

  const password = watch("password");

  const registerMutation = useRegister({
    mutation: {
      onSuccess: (data) => {
        const message = data && typeof data === "object" && "message" in data && typeof data.message === "string" ? data.message : "";
        toast.success(message || "Registration successful! Please wait for admin approval before logging in.");
        navigate("/login");
      },
      onError: (error: unknown) => toast.error(serverMessage(error, "Registration failed. Please try again.")),
    },
  });

  const onSubmit = (values: RegisterForm) => {
    if (registerMutation.isPending) return;
    registerMutation.mutate({
      data: { name: values.name.trim(), email: values.email.trim(), password: values.password },
    });
  };

  return (
    <div className="min-h-dvh flex items-center justify-center premium-gradient-bg p-4">
      <div className="w-full max-w-md space-y-6 animated-fade-in">
        <div className="flex justify-center pb-2">
          <CompanyLogo variant="login" size={60} />
        </div>

        <Card className="border-border/60 shadow-xl">
          <CardHeader className="pb-4">
            <CardTitle className="text-xl">Create account</CardTitle>
            <CardDescription>Sign up to get started with the platform</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
              <Field id="name" label="Full Name" error={errors.name?.message}>
                <Input
                  type="text"
                  placeholder="John Doe"
                  data-testid="name-input"
                  {...register("name", { validate: (v) => v.trim().length > 0 || "Full name is required" })}
                  autoComplete="name"
                />
              </Field>

              <Field id="email" label="Email" error={errors.email?.message}>
                <Input
                  type="email"
                  placeholder="you@agency.com"
                  data-testid="email-input"
                  {...register("email", {
                    required: "Email is required",
                    validate: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) || "Enter a valid email",
                  })}
                  autoComplete="email"
                />
              </Field>

              <Field id="password" label="Password" error={errors.password?.message}>
                <div className="relative">
                  <Input
                    type={showPass ? "text" : "password"}
                    placeholder="••••••••"
                    data-testid="password-input"
                    autoComplete="new-password"
                    {...register("password", {
                      required: "Password is required",
                      minLength: { value: 8, message: "Password must be at least 8 characters" },
                    })}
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
              </Field>

              <Field id="confirmPassword" label="Confirm Password" error={errors.confirmPassword?.message}>
                <div className="relative">
                  <Input
                    type={showConfirm ? "text" : "password"}
                    placeholder="••••••••"
                    data-testid="confirm-password-input"
                    autoComplete="new-password"
                    {...register("confirmPassword", {
                      required: "Please confirm your password",
                      validate: (value) => value === password || "Passwords do not match",
                    })}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm((s) => !s)}
                    aria-label={showConfirm ? "Hide password" : "Show password"}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </Field>

              <Button
                type="submit"
                className="w-full btn-micro-anim"
                data-testid="register-button"
                disabled={registerMutation.isPending}
              >
                {registerMutation.isPending ? "Creating account..." : "Create account"}
              </Button>
            </form>

            <div className="mt-4 text-center text-sm text-muted-foreground">
              Already have an account?{" "}
              <button
                type="button"
                onClick={() => navigate("/login")}
                className="font-medium text-primary hover:underline"
              >
                Sign in
              </button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
