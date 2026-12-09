import { useState, useRef, useLayoutEffect, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { formatUserFacingError } from "../../shared/user-error";

export function useQueueFeedback(activeKey: string) {
  const { t } = useTranslation();
  const [queueFailure, setQueueFailure] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const queueTarget = useRef(activeKey);
  const queueOperation = useRef(0);
  const queueMounted = useRef(true);
  useLayoutEffect(() => {
    queueTarget.current = activeKey;
    queueOperation.current++;
    setQueueFailure(null);
  }, [activeKey]);
  useEffect(() => {
    queueMounted.current = true;
    return () => {
      queueMounted.current = false;
    };
  }, []);
  const startQueueOperation = () => {
    setQueueFailure(null);
    return ++queueOperation.current;
  };
  const reportQueueFailure = (
    key: string,
    operation: number,
    error: unknown,
  ) => {
    if (
      queueMounted.current &&
      queueTarget.current === key &&
      queueOperation.current === operation
    )
      setQueueFailure({
        key,
        message: formatUserFacingError(error, (key) => t(key)),
      });
  };
  return {
    queueFailure,
    setQueueFailure,
    startQueueOperation,
    reportQueueFailure,
  };
}
