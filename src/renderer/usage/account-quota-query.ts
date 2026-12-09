import { queryOptions } from "@tanstack/react-query";
import type { AuthSnapshot } from "../../shared/auth-types";
import {
  accountQuotaRequestSchema,
  type AccountQuotaSnapshot,
} from "../../shared/account-quota";
import { desktopApi } from "../desktop-api";

/** The account epoch changes on sign-in, revocation and helper failure, not token renewal. */
export function quotaResource(auth: AuthSnapshot): string {
  return JSON.stringify(
    auth.providers
      .filter(
        (p) =>
          p.status === "configured" &&
          p.credentialType === "oauth" &&
          p.quotaIdentity !== undefined,
      )
      .map((p) => ({ providerId: p.providerId, identity: p.quotaIdentity }))
      .sort((a, b) => a.providerId.localeCompare(b.providerId)),
  );
}

export function quotaResourceForProvider(resource: string, provider: string): string {
  return JSON.stringify(accountQuotaRequestSchema.parse(JSON.parse(resource)).filter(row => row.providerId === provider));
}

export function accountQuotaQuery(resource: string) {
  return queryOptions({
    queryKey: ["account-quota", resource] as const,
    queryFn: async ({
      signal,
      client,
      queryKey,
    }): Promise<AccountQuotaSnapshot> => {
      signal.throwIfAborted();
      const request = accountQuotaRequestSchema.parse(JSON.parse(resource));
      if (!request.length) return { accounts: [] };
      const result = await desktopApi().accountQuotaRead(request);
      signal.throwIfAborted();
      if (
        result.accounts.length &&
        result.accounts.every((a) => a.status === "error")
      )
        throw new Error("Account quota read failed");
      const previous = client.getQueryData<AccountQuotaSnapshot>(queryKey);
      return {
        accounts: result.accounts.map((account) => {
          const old = previous?.accounts.find(
            (a) =>
              a.providerId === account.providerId &&
              a.identity === account.identity,
          );
          return account.status === "error" && old
            ? { ...old, status: "error" }
            : account;
        }),
      };
    },
    retry: false,
    // Renderer network state does not govern IPC; OMP handles upstream timeouts.
    networkMode: "always",
    staleTime: 60_000,
    gcTime: 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
