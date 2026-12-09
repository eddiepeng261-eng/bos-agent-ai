import { parseFragment, type DefaultTreeAdapterTypes as Tree } from "parse5";
import {
  askQuestionsSchema,
  parseAskAnswers,
  type AskAnswer,
  type AskQuestion,
} from "../shared/ask";

type Element = Tree.Element;
type Node = Tree.ChildNode;
type Field = {
  question: AskQuestion;
  values: Map<string, string>;
  array: boolean;
};
export type OmpForm = {
  questions: AskQuestion[];
  fields: Field[];
  hidden: Record<string, string>;
};
const ignored = new Set([
  "script",
  "style",
  "template",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "head",
  "svg",
  "img",
  "button",
]);
const controls = new Set(["input", "select", "textarea"]);
const textTypes = new Set([
  "text",
  "textarea",
  "number",
  "range",
  "email",
  "url",
  "tel",
  "search",
]);
const element = (node: Node): node is Element => "tagName" in node;
const attr = (node: Element, name: string) =>
  node.attrs.find((item) => item.name === name)?.value;
const has = (node: Element, name: string) => attr(node, name) !== undefined;
const fail = (): never => {
  throw new Error("Unsupported or invalid OMP form");
};
function bounded(value: string, max: number): string {
  if (value.length > max) fail();
  return value;
}
function safeName(value: string): string {
  if (
    !value ||
    ["__proto__", "constructor", "prototype"].includes(value) ||
    /[\u0000-\u001f]/.test(value)
  )
    fail();
  return bounded(value, 200);
}
function text(node: Node, skipControls = true): string {
  if (node.nodeName === "#text") return (node as Tree.TextNode).value;
  if (
    !element(node) ||
    ignored.has(node.tagName) ||
    (skipControls && controls.has(node.tagName))
  )
    return "";
  if (node.tagName === "br") return "\n";
  return node.childNodes.map((child) => text(child, skipControls)).join("");
}
const labelText = (node: Node) => text(node).replace(/\s+/g, " ").trim();
function descendants(node: Element, tag: string): Element[] {
  const found: Element[] = [];
  const walk = (entry: Node) => {
    if (!element(entry) || ignored.has(entry.tagName)) return;
    if (entry.tagName === tag) found.push(entry);
    else entry.childNodes.forEach(walk);
  };
  node.childNodes.forEach(walk);
  return found;
}

/** Parse inert markup in Main's transport only. No DOM, fetch, resources, scripts,
 * CSS or form actions cross to Renderer. Unsupported controls fail the whole form
 * rather than silently submitting a different question or a hidden default. */
export function parseOmpForm(html: unknown): OmpForm | undefined {
  try {
    if (typeof html !== "string" || Buffer.byteLength(html, "utf8") > 128_000)
      return undefined;
    const document = parseFragment(html);
    let count = 0;
    const all: Element[] = [];
    const inspect = (node: Node, depth: number) => {
      if (++count > 4096 || depth > 40) fail();
      if (!element(node)) return;
      all.push(node);
      node.childNodes.forEach((child) => inspect(child, depth + 1));
    };
    document.childNodes.forEach((node) => inspect(node, 0));
    const roots = all.filter((node) => node.tagName === "form");
    if (roots.length !== 1) return undefined;
    const root = roots[0];
    const fields: Field[] = [];
    const hidden: Record<string, string> = Object.create(null);
    const names = new Map<string, Field | "hidden">();
    const labels = new Map<string, string>();
    for (const node of descendants(root, "label")) {
      const target = attr(node, "for");
      if (target && !labels.has(target)) labels.set(target, labelText(node));
    }
    let caption = "";
    const add = (node: Element, section: string, wrapping?: string) => {
      const name = safeName(attr(node, "name") ?? "");
      const type =
        node.tagName === "input"
          ? (attr(node, "type") ?? "text").toLowerCase()
          : node.tagName;
      if (
        has(node, "disabled") ||
        has(node, "readonly") ||
        has(node, "pattern") ||
        has(node, "form")
      )
        fail();
      const own =
        wrapping ||
        labels.get(attr(node, "id") ?? "") ||
        attr(node, "aria-label") ||
        attr(node, "title") ||
        "";
      const title = bounded(
        own || caption || section || name.replace(/[_-]+/g, " "),
        4000,
      );
      if (type === "hidden") {
        if (names.has(name)) fail();
        hidden[name] = bounded(attr(node, "value") ?? "", 20_000);
        names.set(name, "hidden");
        return;
      }
      const existing = names.get(name);
      if (["radio", "checkbox"].includes(type)) {
        const multi = type === "checkbox";
        if (
          existing &&
          (existing === "hidden" ||
            existing.question.multi !== multi ||
            existing.question.form?.inputType)
        )
          fail();
        let field = existing as Field | undefined;
        if (!field) {
          field = {
            question: {
              id: name,
              question: bounded(caption || section || own || name, 4000),
              options: [],
              multi,
              form: {
                required: has(node, "required"),
                allowCustom: false,
                selected: [],
              },
            },
            values: new Map(),
            array: false,
          };
          fields.push(field);
          names.set(name, field);
        }
        const label = bounded(own || attr(node, "value") || name, 500);
        if (!label || field.values.has(label)) fail();
        field.question.options.push({ label });
        field.values.set(label, bounded(attr(node, "value") ?? "on", 20_000));
        if (has(node, "checked")) field.question.form!.selected!.push(label);
        field.question.form!.required ||= has(node, "required");
        field.array = multi && field.question.options.length > 1;
        field.question.form!.allowCustom =
          field.question.options.length > 1 &&
          !field.question.options.some((option) =>
            /^\s*other\b/i.test(option.label),
          );
        return;
      }
      if (existing) fail();
      const question: AskQuestion = {
        id: name,
        question: title,
        options: [],
        form: { required: has(node, "required"), allowCustom: false },
      };
      const field: Field = { question, values: new Map(), array: false };
      if (type === "select") {
        const options = descendants(node, "option");
        question.multi = has(node, "multiple");
        field.array = question.multi && options.length > 1;
        question.form!.selected = [];
        for (const option of options) {
          const label = bounded(labelText(option), 500);
          if (has(option, "disabled")) continue;
          if (!label || field.values.has(label)) fail();
          question.options.push({ label });
          field.values.set(
            label,
            bounded(attr(option, "value") ?? label, 20_000),
          );
          if (has(option, "selected")) question.form!.selected!.push(label);
        }
        if (!question.options.length) fail();
        if (!question.multi && !question.form!.selected!.length)
          question.form!.selected = [question.options[0].label];
      } else {
        if (!textTypes.has(type)) fail();
        question.form!.inputType = type as NonNullable<
          AskQuestion["form"]
        >["inputType"];
        question.form!.allowCustom = true;
        question.form!.prefill = bounded(
          type === "textarea"
            ? text(node, false).replace(/^\r?\n/, "")
            : (attr(node, "value") ?? ""),
          20_000,
        );
        for (const [attribute, key] of [
          ["min", "min"],
          ["max", "max"],
          ["minlength", "minLength"],
          ["maxlength", "maxLength"],
        ] as const) {
          const raw = attr(node, attribute);
          if (raw === undefined) continue;
          const value = Number(raw);
          if (
            !raw.trim() ||
            !Number.isFinite(value) ||
            (key.endsWith("Length") && (!Number.isInteger(value) || value < 0))
          )
            fail();
          question.form![key] = value;
        }
      }
      fields.push(field);
      names.set(name, field);
      caption = "";
    };
    const walk = (node: Node, section = "", wrapping?: string): void => {
      if (!element(node) || ignored.has(node.tagName)) return;
      if (node.tagName === "fieldset" && has(node, "disabled")) fail();
      if (controls.has(node.tagName)) {
        add(node, section, wrapping);
        return;
      }
      if (node.tagName === "fieldset") {
        const legend = node.childNodes.find(
          (child) => element(child) && child.tagName === "legend",
        );
        const saved = caption;
        caption = "";
        node.childNodes
          .filter((child) => child !== legend)
          .forEach((child) =>
            walk(child, legend ? labelText(legend) : section),
          );
        caption = saved;
        return;
      }
      if (node.tagName === "label") {
        node.childNodes.forEach((child) =>
          walk(child, section, labelText(node)),
        );
        return;
      }
      if (
        ["p", "h1", "h2", "h3", "legend"].includes(node.tagName) &&
        !node.childNodes.some(
          (child) => element(child) && controls.has(child.tagName),
        )
      )
        caption = labelText(node);
      node.childNodes.forEach((child) => walk(child, section, wrapping));
    };
    walk(root);
    if (!fields.length || fields.length > 64 || names.size > 128) fail();
    for (const field of fields)
      if (
        !field.question.multi &&
        (field.question.form?.selected?.length ?? 0) > 1
      )
        fail();
    const questions = askQuestionsSchema.parse(
      fields.map((field) => field.question),
    );
    return { questions, fields, hidden };
  } catch {
    return undefined;
  }
}

/** Only validated answers to this pending form can become native form data. */
export function ompFormData(
  form: OmpForm,
  answers: AskAnswer[],
): Record<string, string | number | string[]> {
  const validated = parseAskAnswers(form.questions, JSON.stringify(answers));
  const data: Record<string, string | number | string[]> = Object.assign(
    Object.create(null),
    form.hidden,
  );
  form.fields.forEach((field, index) => {
    const answer = validated[index];
    const type = field.question.form?.inputType;
    if (type) {
      const value = answer.customInput ?? "";
      data[answer.id] =
        ["number", "range"].includes(type) && value.trim()
          ? Number(value)
          : value;
      return;
    }
    const values = answer.selectedOptions.map(
      (label) => field.values.get(label)!,
    );
    if (answer.customInput) values.push(answer.customInput);
    if (field.array) data[answer.id] = values;
    else if (values.length) data[answer.id] = values[0];
  });
  return data;
}
