import { useEffect } from "react";
import { toast } from "@/components/ui/toast";
import { api } from "@/lib/api";

const TOLD_KEY = "raven.passwordStoreTold";

/**
 * Says once that the sign-in is not in the system's password store, because it changes who
 * can read it. Settings › System check keeps saying it while it is so.
 */
export function PasswordStoreNotice({ signedIn, onOpenSystemCheck }: { signedIn: boolean; onOpenSystemCheck: () => void }) {
  useEffect(() => {
    if (!signedIn || !api.passwordStoreFailed()) return;
    try {
      if (localStorage.getItem(TOLD_KEY)) return;
      localStorage.setItem(TOLD_KEY, "1");
    } catch {
      return;
    }
    toast({
      title: "Your sign-in is in Raven’s own files",
      description: "The system’s password store didn’t answer. Any program you run can read the sign-in there.",
      persist: true,
      action: { label: "System check", onClick: onOpenSystemCheck },
    });
  }, [signedIn, onOpenSystemCheck]);
  return null;
}
