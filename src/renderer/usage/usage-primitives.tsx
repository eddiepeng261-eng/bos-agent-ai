import { getI18n, useTranslation } from "react-i18next";
import { Pagination } from "@heroui/react";

export const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const format = (value: number) =>
  value.toLocaleString(getI18n()?.resolvedLanguage);
export function modelIdentity(key: string) {
  const separator = key.indexOf("/");
  return separator < 0
    ? { name: key, provider: "—" }
    : { provider: key.slice(0, separator), name: key.slice(separator + 1) };
}
export const dateTime = (ms: number) =>
  ms ? new Date(ms).toLocaleString(getI18n()?.resolvedLanguage) : "—";

export function Metric({
  label,
  value,
  note,
}: {
  label: string;
  value: number | string;
  note: string;
}) {
  return (
    <div className="usage-card usage-metric">
      <span>{label}</span>
      <strong>{typeof value === "number" ? format(value) : value}</strong>
      <small>{note}</small>
    </div>
  );
}

export function Paging({
  page,
  more,
  onPage,
}: {
  page: number;
  more: boolean;
  onPage: (value: number) => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: "usage" });
  if (!page && !more) return null;
  return (
    <Pagination className="usage-paging" aria-label={t("pages")}>
      <Pagination.Summary>{t("page", { page: page + 1 })}</Pagination.Summary>
      <Pagination.Content>
        <Pagination.Item>
          <Pagination.Previous
            isDisabled={!page}
            onPress={() => onPage(page - 1)}
          >
            <Pagination.PreviousIcon /> {t("previous")}
          </Pagination.Previous>
        </Pagination.Item>
        <Pagination.Item>
          <Pagination.Next isDisabled={!more} onPress={() => onPage(page + 1)}>
            {t("next")} <Pagination.NextIcon />
          </Pagination.Next>
        </Pagination.Item>
      </Pagination.Content>
    </Pagination>
  );
}
