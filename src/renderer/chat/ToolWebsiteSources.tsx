import { useMemo, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { toolWebsiteSources } from "./tool-website-sources";

/** Website identity supplements the Cube action icon. Missing icons occupy no space. */
export function ToolWebsiteSources({
  name,
  output,
}: {
  name: string;
  output: string;
}) {
  const origins = useMemo(
    () => toolWebsiteSources(name, output),
    [name, output],
  );
  return origins.length ? <WebsiteIcons origins={origins} /> : null;
}

function WebsiteIcons({ origins }: { origins: readonly string[] }) {
  const [failed, setFailed] = useState<readonly string[]>([]);
  const icons = useQueries({
    queries: origins.map((origin) => ({
      queryKey: ["website-icon", origin],
      queryFn: () =>
        window.bosagent?.siteIcon?.(origin) ?? Promise.resolve(null),
      staleTime: 3600000,
      gcTime: 3600000,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      networkMode: "always" as const,
    })),
  });
  const available = origins.flatMap((origin, index) => {
    const data = icons[index]?.data;
    return data && !failed.includes(origin) ? [{ origin, data }] : [];
  });
  if (!available.length) return null;
  return (
    <span
      className="work-tool-websites inline-flex shrink-0 items-center gap-1.5"
      data-testid="tool-website-sources"
    >
      {available.slice(0, 3).map(({ origin, data }) => (
        <img
          key={origin}
          src={data}
          alt={new URL(origin).hostname}
          title={new URL(origin).hostname}
          className="h-4 w-4 shrink-0 object-contain"
          width={16}
          height={16}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed((previous) => [...previous, origin])}
        />
      ))}
      {available.length > 3 && (
        <span
          className="text-xs text-muted"
          title={available
            .slice(3)
            .map(({ origin }) => new URL(origin).hostname)
            .join(", ")}
        >
          +{available.length - 3}
        </span>
      )}
    </span>
  );
}
