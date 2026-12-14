"use server";

import { redirect, RedirectType } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import {
  signInFailureMessages,
  signInWithPasswordOrExplain,
} from "@/lib/auth-password-sign-in";

export type LoginState = {
  error?: string;
  fieldErrors?: {
    email?: string;
    password?: string;
  };
};

export async function login(
  _previousState: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const emailValue = formData.get("email");
  const passwordValue = formData.get("password");
  const email = typeof emailValue === "string" ? emailValue.trim() : "";
  const password = typeof passwordValue === "string" ? passwordValue : "";
  const fieldErrors: LoginState["fieldErrors"] = {};

  if (!email) {
    fieldErrors.email = "Informe seu email.";
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    fieldErrors.email = "Informe um email válido.";
  }

  if (!password) {
    fieldErrors.password = "Informe sua senha.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { fieldErrors };
  }

  const supabase = await createClient();
  const signIn = await signInWithPasswordOrExplain(() =>
    supabase.auth.signInWithPassword({ email, password }),
  );

  if (!signIn.ok) {
    return { error: signInFailureMessages[signIn.reason] };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id")
    .eq("id", signIn.user.id)
    .eq("is_active", true)
    .maybeSingle();

  if (profileError || !profile) {
    await supabase.auth.signOut();

    return {
      error: profileError
        ? "Não foi possível validar seu acesso. Tente novamente."
        : "Seu perfil está inativo. Procure o responsável pelo sistema.",
    };
  }

  redirect("/", RedirectType.replace);
}

export async function logout() {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  redirect("/login");
}
