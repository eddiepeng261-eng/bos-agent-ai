import {
  BookOpen,
  Code2,
  FileText,
  Layers3,
  Search,
  Sparkles,
} from "lucide-react";

const icons = {
  office: FileText,
  code: Code2,
  research: Search,
  writing: BookOpen,
  design: Sparkles,
  product: Layers3,
};
export function skillIconType(category: string): keyof typeof icons {
  return category === "tech"
    ? "code"
    : category === "academic"
      ? "research"
      : category === "content-creation"
        ? "writing"
        : category === "design"
          ? "design"
          : "office";
}
export function skillIcon(category: string) {
  return icons[skillIconType(category)];
}
