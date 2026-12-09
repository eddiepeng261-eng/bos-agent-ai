import {
  Component,
  createContext,
  createRef,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  animate,
  motion,
  useSpring,
  useTransform,
  useMotionValue,
  type MotionValue,
} from "motion/react";

type Mode = "work" | "chat";
type ModeMotion = Readonly<{
  blend: MotionValue<number>;
  pill: MotionValue<number>;
  reduced: boolean;
  ready: boolean;
}>;

const preference = "(prefers-reduced-motion: reduce)";
const readPreference = () => window.matchMedia(preference).matches;
const serverPreference = () => false;
const subscribePreference = (notify: () => void) => {
  const query = window.matchMedia(preference);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};
const ModeMotionContext = createContext<ModeMotion | null>(null);

export function WorkspaceModeProvider({
  mode,
  ready,
  children,
}: {
  mode: Mode;
  ready: boolean;
  children: ReactNode;
}) {
  const target = mode === "chat" ? 1 : 0;
  const reduced = useSyncExternalStore(
    subscribePreference,
    readPreference,
    serverPreference,
  );
  const blend = useMotionValue(target);
  const pill = useSpring(target, {
    mass: 1,
    stiffness: 1024,
    damping: 64,
    restDelta: 0.0003,
    restSpeed: 0.008,
  });
  useLayoutEffect(() => {
    if (reduced) pill.jump(target);
    else pill.set(target);
  }, [target, reduced, pill]);
  useLayoutEffect(() => {
    if (!ready) return;
    if (reduced) {
      blend.jump(target);
      return;
    }
    // One continuous dissolve for both regions; hold the old composition while
    // its replacement loads. Retarget from the currently visible blend.
    const animation = animate(blend, target, {
      duration: 0.22,
      ease: [0.2, 0.8, 0.2, 1],
    });
    return () => animation.stop();
  }, [target, ready, reduced, blend]);
  const value = useMemo(
    () => ({ blend, pill, reduced, ready }),
    [blend, pill, reduced, ready],
  );
  return (
    <ModeMotionContext.Provider value={value}>
      {children}
    </ModeMotionContext.Provider>
  );
}

function useModeMotion() {
  const value = useContext(ModeMotionContext);
  if (!value) throw new Error("Workspace mode motion provider is missing");
  return value;
}

export function WorkspaceModeIndicator() {
  const { pill } = useModeMotion();
  const x = useTransform(pill, (value) => `${value * 53}px`);
  const width = useTransform(pill, (value) => `${73 - value * 3}px`);
  return (
    <motion.span
      className="workspace-mode-pill"
      aria-hidden="true"
      style={{ x, width }}
    />
  );
}

type FrozenLayer = {
  mode: Mode;
  node: HTMLDivElement;
  scrolls: { node: Element; top: number; left: number }[];
};
type LayerProps = {
  mode: Mode;
  motion: ModeMotion;
  children: ReactNode;
  className?: string;
};

/** Capture before React replaces a page. The departing DOM has no React
 * handlers, subscriptions or data reads; it exists only until the dissolve completes. */
class ModeLayers extends Component<
  LayerProps,
  Record<string, never>,
  FrozenLayer | null
> {
  private root = createRef<HTMLDivElement>();
  private live = createRef<HTMLDivElement>();
  private pictures = new Map<Mode, FrozenLayer>();
  private unsubscribe: (() => void)[] = [];

  componentDidMount() {
    this.subscribe();
    this.paint();
  }

  getSnapshotBeforeUpdate(previous: LayerProps): FrozenLayer | null {
    if (
      previous.mode === this.props.mode ||
      !previous.motion.ready ||
      !this.live.current ||
      this.props.motion.reduced
    )
      return null;
    const source = this.live.current;
    const node = source.cloneNode(true) as HTMLDivElement;
    node.inert = true;
    node.setAttribute("aria-hidden", "true");
    node.dataset.modeSnapshot = previous.mode;
    node.classList.remove("workspace-mode-live");
    const original = [source, ...source.querySelectorAll("*")];
    const cloned = [node, ...node.querySelectorAll("*")];
    const scrolls: FrozenLayer["scrolls"] = [];
    original.forEach((element, index) => {
      const copy = cloned[index];
      copy.removeAttribute("id");
      copy.removeAttribute("autofocus");
      if (element.scrollTop || element.scrollLeft) {
        scrolls.push({
          node: copy,
          top: element.scrollTop,
          left: element.scrollLeft,
        });
      }
      if (
        element instanceof HTMLCanvasElement &&
        copy instanceof HTMLCanvasElement
      ) {
        try {
          if (element.width && element.height)
            copy.getContext("2d")?.drawImage(element, 0, 0);
        } catch {
          // A preview that cannot be copied must not interrupt navigation.
        }
      }
      // A visual snapshot must not reload an embedded document or start media.
      if (
        [
          "IFRAME",
          "WEBVIEW",
          "VIDEO",
          "AUDIO",
          "OBJECT",
          "EMBED",
          "SCRIPT",
        ].includes(element.tagName)
      ) {
        const placeholder = document.createElement("div");
        placeholder.className = copy.className;
        placeholder.style.width = `${element.clientWidth}px`;
        placeholder.style.height = `${element.clientHeight}px`;
        copy.replaceWith(placeholder);
      }
    });
    return { mode: previous.mode, node, scrolls };
  }

  componentDidUpdate(
    previous: LayerProps,
    _state: Record<string, never>,
    snapshot: FrozenLayer | null,
  ) {
    if (snapshot) {
      this.pictures.get(snapshot.mode)?.node.remove();
      this.pictures.set(snapshot.mode, snapshot);
      this.root.current?.append(snapshot.node);
      for (const entry of snapshot.scrolls) {
        entry.node.scrollTop = entry.top;
        entry.node.scrollLeft = entry.left;
      }
    }
    if (previous.motion.blend !== this.props.motion.blend) this.subscribe();
    if (this.props.motion.ready) {
      this.pictures.get(this.props.mode)?.node.remove();
      this.pictures.delete(this.props.mode);
    }
    this.paint();
  }

  componentWillUnmount() {
    this.unsubscribe.forEach((remove) => remove());
    this.clearPictures();
  }

  private subscribe() {
    this.unsubscribe.forEach((remove) => remove());
    this.unsubscribe = [this.props.motion.blend].flatMap((value) => [
      value.on("change", this.paint),
      value.on("animationComplete", this.paint),
    ]);
  }

  private clearPictures() {
    this.pictures.forEach((picture) => picture.node.remove());
    this.pictures.clear();
  }

  private paint = () => {
    const {
      mode,
      motion: { blend, ready, reduced },
    } = this.props;
    const target = mode === "chat" ? 1 : 0;
    const settled = Math.abs(blend.get() - target) < 0.0003;
    const a = settled ? target : Math.max(0, Math.min(1, blend.get()));
    const sidebar = this.props.className === "workspace-mode-sidebar";
    const paintLayer = (node: HTMLDivElement, kind: Mode, visible = true) => {
      const amount = kind === "work" ? 1 - a : a;
      // Keep the sidebar's two content weights complementary. CSS adds
      // their premultiplied colors inside an isolated, transparent group.
      node.style.opacity = visible
        ? String(sidebar ? amount : kind === "work" ? 1 : a)
        : "0";
      node.style.transform =
        sidebar && !reduced
          ? `translateY(${kind === "work" ? -4 * a : 4 * (1 - a)}px)`
          : "none";
      node.style.zIndex = kind === "work" ? "0" : "1";
    };
    if (this.live.current) paintLayer(this.live.current, mode, ready);
    this.pictures.forEach(({ node, mode: kind }) => paintLayer(node, kind));
    // Motion emits its final value before clearing the playback handle. Retire
    // the picture on that value rather than waiting for another UI render.
    if (ready && (reduced || settled)) this.clearPictures();
    this.root.current?.toggleAttribute(
      "data-mode-transitioning",
      !settled || this.pictures.size > 0,
    );
  };

  render() {
    const {
      mode,
      motion: { ready },
      className = "",
      children,
    } = this.props;
    return (
      <div
        ref={this.root}
        className={`workspace-mode-region ${className}`}
        aria-busy={!ready || undefined}
      >
        <div
          ref={this.live}
          className="workspace-mode-layer workspace-mode-live"
          data-mode-kind={mode}
          inert={!ready}
          aria-hidden={!ready || undefined}
        >
          {children}
        </div>
      </div>
    );
  }
}

export function WorkspaceModeTransition({
  mode,
  children,
  className,
}: {
  mode: Mode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <ModeLayers mode={mode} motion={useModeMotion()} className={className}>
      {children}
    </ModeLayers>
  );
}
