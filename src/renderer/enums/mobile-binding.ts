// Local view choices only; binding facts and commands use the Main contract.
export const MobileBindingTab = { Qr: "qr", Code: "code" } as const;
export type MobileBindingTab =
  (typeof MobileBindingTab)[keyof typeof MobileBindingTab];
