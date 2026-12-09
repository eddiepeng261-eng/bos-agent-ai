type RequestHandler = (
  details: Electron.OnBeforeRequestListenerDetails,
  callback: (response: Electron.CallbackResponse) => void,
) => void;

const partitions = new WeakMap<Electron.Session, Map<number, RequestHandler>>();

/** Electron supports one request listener per partition. Route through the page's owner. */
export function guardBrowserRequests(contents: Electron.WebContents, handle: RequestHandler): void {
  const partition = contents.session;
  let handlers = partitions.get(partition);
  if (!handlers) {
    const registered = new Map<number, RequestHandler>();
    partitions.set(partition, registered);
    handlers = registered;
    partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    partition.setPermissionCheckHandler(() => false);
    partition.on("will-download", (event) => event.preventDefault());
    partition.webRequest.onBeforeRequest((details, callback) => {
      const handler = details.webContentsId === undefined ? undefined : registered.get(details.webContentsId);
      if (handler) handler(details, callback);
      else callback({ cancel: true });
    });
  }
  const id = contents.id;
  handlers.set(id, handle);
  contents.once("destroyed", () => handlers.delete(id));
}
