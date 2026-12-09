import type { UiRequestView as UiRequest } from "../../shared/agent";

export type ApprovalChoice = NonNullable<UiRequest["choices"]>[number] & {
  disabled?: boolean;
};

/** Prefer session approval when offered and enabled; preserve the scope menu. */
export function splitApprovalChoices(request: Pick<UiRequest, "choices">): {
  primary?: ApprovalChoice;
  scopes: ApprovalChoice[];
  menuChoices: ApprovalChoice[];
  deny?: ApprovalChoice;
} {
  const choices: readonly ApprovalChoice[] = request.choices ?? [];
  const deny = choices.find((choice) => choice.id === "deny");
  const allowed = choices.filter((choice) => choice !== deny);
  const once = allowed.find((choice) => choice.id === "allow-once");
  const primary =
    allowed.find((choice) => choice.id === "allow-session" && !choice.disabled) ??
    once ?? allowed[0];
  const scopes = allowed.filter(
    (choice) =>
      choice.id === "allow-session" || choice.id === "allow-workspace",
  );
  return {
    primary,
    scopes,
    menuChoices:
      once && scopes.length > 0
        ? [once, ...scopes]
        : [],
    deny,
  };
}
