import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import type { DiagnosticFailureReference } from "../../shared/application-errors";
import { useDoctor } from "./context";

export function FailureDiagnosisButton({ failure }: { failure?: DiagnosticFailureReference }) {
  const { markHere, submitting } = useDoctor();
  const { t } = useTranslation();
  return <Button size="sm" variant="outline" isDisabled={submitting} onPress={() => void markHere({ kind: "application", ...(failure ? { failure } : {}) })}>
    {t("doctor.openDiagnosis")}
  </Button>;
}
