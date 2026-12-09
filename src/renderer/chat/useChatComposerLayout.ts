import { useLayoutEffect, useRef, useState, type RefObject } from "react";

export function useChatComposerLayout(wrapper: RefObject<HTMLDivElement | null>, owner: string, text: string) {
  const [expanded, setExpanded] = useState(false);
  const previous = useRef({ owner, text, width: 0 });

  useLayoutEffect(() => {
    const element = wrapper.current?.querySelector<HTMLElement>(".chat-editor");
    if (!element) return;
    const last = previous.current;
    const width = last.owner === owner ? last.width : 0;
    previous.current = { owner, text, width };
    if (!text || (last.owner !== owner && expanded)) {
      setExpanded(false);
      return;
    }
    if (!expanded || !width) {
      if (element.scrollHeight > 30) {
        previous.current.width = element.clientWidth;
        setExpanded(true);
      }
      return;
    }
    if (last.owner === owner && text.length >= last.text.length) return;
    const measure = element.cloneNode(true) as HTMLElement;
    Object.assign(measure.style, {
      position: "fixed", left: "-10000px", top: "0", visibility: "hidden",
      width: `${width}px`, height: "auto", maxHeight: "none",
    });
    document.body.append(measure);
    const fits = measure.scrollHeight <= 30;
    measure.remove();
    if (fits) setExpanded(false);
  }, [expanded, owner, text, wrapper]);

  return expanded;
}
