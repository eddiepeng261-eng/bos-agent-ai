import { CredentialStore } from "./credential-store.js";
import { LocalSecretStore, type LocalSecretObserver } from "./local-secret-store.js";
import { OmpOAuthVault } from "./omp/oauth-vault.js";

export function createLocalSecretStore(directory: string, observe?: LocalSecretObserver): LocalSecretStore {
  return new LocalSecretStore(directory, observe);
}

export function createLocalCredentialStore(directory: string): CredentialStore {
  return new CredentialStore(createLocalSecretStore(directory));
}

export function createLocalOAuthVault(directory: string): OmpOAuthVault {
  return new OmpOAuthVault(createLocalSecretStore(directory));
}
