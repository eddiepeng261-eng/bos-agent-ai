import { CubeIcon } from "./CubeIcon";
import { pixelFileType } from "./file-type";

/** Cube Work/FileType uses one Figma-defined solid color per type. */
export function FileTypeIcon({ name, size = 16, className = "", monochrome = true }: {
  name: string;
  size?: number;
  className?: string;
  monochrome?: boolean;
}) {
  const type = pixelFileType(name);
  if (!type) return <CubeIcon name="document" size={size} className={className} aria-hidden="true" />;
  if (monochrome) return (
    <span data-file-type={type} className={`file-type-icon file-type-icon-monochrome ${className}`}
      style={{ width: size, height: size, maskImage: `url("assets/file-types/light/${type}.svg")` }}
      aria-hidden="true" />
  );
  return (
    <span className={`file-type-icon ${className}`} style={{ width: size, height: size }} aria-hidden="true">
      <img className="file-type-icon-light" src={`assets/file-types/light/${type}.svg`} width={size} height={size} alt="" />
      <img className="file-type-icon-dark" src={`assets/file-types/dark/${type}.svg`} width={size} height={size} alt="" />
    </span>
  );
}
