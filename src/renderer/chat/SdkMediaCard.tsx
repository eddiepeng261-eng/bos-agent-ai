import { useTranslation } from "react-i18next";
import type { SdkMedia } from "../../shared/sdk-media";

export function SdkMediaCard({ media }: { media: SdkMedia }) {
  const { t } = useTranslation();
  return <span>{media.name || t(`message.sdkMedia.${media.type === 1 ? "image" : media.type === 4 ? "video" : "file"}`)}</span>;
}
