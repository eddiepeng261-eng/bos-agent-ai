declare module "../../../../node_modules/@amaster.ai/pi-image-gen/dist/providers/index.js" {
  export function getAdapter(api: string): {
    generate: (...args: never[]) => Promise<unknown>;
  };
}
