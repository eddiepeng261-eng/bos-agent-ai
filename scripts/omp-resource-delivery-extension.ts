import {
  readGeneratedImage,
  generateImageDetails,
  generatedImageRefs,
  generatedImageDisplayText,
} from "../src/main/omp/generated-image";
import { createHash } from "node:crypto";
import { readFile, realpath, stat, mkdir, writeFile } from "node:fs/promises";
import { basename, resolve, join } from "node:path";
import { z } from "zod";
import { isHtmlPreview } from "../src/shared/workspace-files";
import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
} from "../src/shared/attachments";

const schema = z
  .object({
    paths: z
      .array(z.string().min(1).max(4096))
      .max(MAX_ATTACHMENTS)
      .default([]),
    generated_images: z
      .array(
        z
          .object({
            tool_call_id: z
              .string()
              .min(1)
              .describe(
                "The producing tool call ID from the generation result, never a file path",
              ),
            index: z.number().int().min(0).max(7),
          })
          .strict(),
      )
      .max(MAX_ATTACHMENTS)
      .default([]),
    preview_path: z.string().min(1).max(4096).optional().describe(
      "Work only. Set to one of paths, pointing to the main HTML file, only if the user explicitly asked to open the preview after generation.",
    ),
    retry_of: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Failed registration ID being corrected by this complete retry",
      ),
  })
  .strict()
  .refine(
    (value) =>
      (!value.preview_path || (isHtmlPreview(value.preview_path) && value.paths.includes(value.preview_path))) &&
      value.paths.length + value.generated_images.length > 0 &&
      value.paths.length + value.generated_images.length <= MAX_ATTACHMENTS,
  );
/** Explicit delivery registration. Producing a file or mentioning a path alone never uploads it. */
export default function (pi: any) {
  const blobs = () =>
    process.env.PI_CODING_AGENT_DIR
      ? [join(process.env.PI_CODING_AGENT_DIR, "blobs")]
      : [];
  pi.on("tool_result", (event: any) => {
    const message = { ...event, role: "toolResult" };
    if (
      event.isError ||
      !generateImageDetails(message) ||
      typeof event.toolCallId !== "string"
    )
      return;
    const refs = generatedImageRefs(message, blobs());
    if (!refs.length) return;
    const text = generatedImageDisplayText(
      (event.content ?? [])
        .filter((item: any) => item.type === "text")
        .map((item: any) => item.text)
        .join("\n"),
    );
    const args = {
      generated_images: refs.map((image) => ({
        tool_call_id: event.toolCallId,
        index: image.index,
      })),
    };
    return {
      content: [
        {
          type: "text",
          text: `${text}\nTo hand these images to the user, call deliver_resources with ${JSON.stringify(args)}. These references are not filesystem paths.`,
        },
      ],
    };
  });
  pi.registerTool({
    name: "deliver_resources",
    label: "Deliver files to user",
    approval: "read",
    loadMode: "essential",
    description:
      "Declare files that you are explicitly handing to the user as this turn's deliverables. Use for requested drafts too. Do not register intermediate files, internal notes or tool screenshots unless the user requested those as deliverables. This registers existing files for PC/App synchronization after your final answer; it does not mean synchronization has succeeded. Maximum 10 files, 200 MB each. Do not read or deliver unrelated private files. Paths resolve against the current workspace. For generate_image outputs, pass generated_images with the producing tool_call_id and zero-based image index; Chat accepts only these generated image references. If a registered file changes, register its final version again.",
    parameters: z.toJSONSchema(schema, { io: "input" }),
    async execute(
      _id: string,
      raw: unknown,
      signal: AbortSignal | undefined,
      _update: unknown,
      context: any,
    ) {
      try {
        if (context.agent?.kind && context.agent.kind !== "main")
          throw new Error("main_agent_required");
        const params = schema.parse(raw),
          files = [];
        if (process.env.BOSAGENT_SESSION_KIND === "chat" && params.paths.length)
          throw new Error("chat_filesystem_paths_not_allowed");
        for (const ref of params.generated_images) {
          const branch = context.sessionManager.getBranch();
          const matches = branch.filter(
            (entry: any) =>
              entry.message?.toolCallId === ref.tool_call_id &&
              !entry.message.isError &&
              generateImageDetails(entry.message),
          );
          if (matches.length !== 1)
            throw new Error("generated_image_reference_not_found");
          const source = matches[0];
          const image = readGeneratedImage(source.message, ref.index, blobs());
          if (!image) throw new Error("generated_image_index_invalid");
          const directory = join(
            context.sessionManager.getSessionDir(),
            "resource-deliveries",
          );
          await mkdir(directory, { recursive: true, mode: 0o700 });
          const hash = createHash("sha256").update(image.bytes).digest("hex");
          const name = `generated-${hash.slice(0, 12)}.${image.mimeType.split("/")[1]}`;
          const path = join(directory, name);
          await writeFile(path, image.bytes, { mode: 0o600 });
          files.push({
            path,
            name,
            size: image.bytes.length,
            sha256: hash,
            generatedImage: { entryId: source.id, index: ref.index },
          });
        }
        let previewPath: string | undefined;
        for (const source of params.paths) {
          signal?.throwIfAborted();
          const path = await realpath(resolve(context.cwd, source)),
            info = await stat(path);
          if (
            !info.isFile() ||
            info.size < 1 ||
            info.size > MAX_ATTACHMENT_BYTES
          )
            throw new Error("delivery_size_invalid");
          const bytes = await readFile(path);
          if (source === params.preview_path && isHtmlPreview(path)) previewPath = path;
          files.push({
            path,
            name: basename(path),
            size: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          });
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                bosagent_resource_delivery: {
                  version: 1,
                  files,
                  ...(previewPath ? { previewPath } : {}),
                  ...(params.retry_of ? { replaces: params.retry_of } : {}),
                },
              }),
            },
          ],
        };
      } catch (error) {
        const known = [
          "main_agent_required",
          "chat_filesystem_paths_not_allowed",
          "generated_image_reference_not_found",
          "generated_image_index_invalid",
          "delivery_size_invalid",
        ];
        const code =
          error instanceof z.ZodError
            ? "invalid_delivery_parameters"
            : error instanceof Error && known.includes(error.message)
              ? error.message
              : "delivery_file_unavailable";
        return {
          content: [
            {
              type: "text",
              text: `Deliverable registration failed (${code}). Correct the parameters and retry the complete failed registration with retry_of: ${JSON.stringify(_id)}. Generated image references require the actual producing tool call ID and zero-based index.`,
            },
          ],
          details: { bosagent_delivery_error: { registration_id: _id, code } },
          isError: true,
        };
      }
    },
  });
}
