import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Archive, Mail, MailOpen, Shield, Trash2 } from "lucide-react";
import type { MessageUpdate } from "../types";

type Props = {
  x: number;
  y: number;
  count: number;
  returnFocus: HTMLElement;
  onClose(): void;
  onAction(changes: MessageUpdate): void;
};

export default function MessageContextMenu({ x, y, count, returnFocus, onClose, onAction }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const bounds = menu.current!.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(x, innerWidth - bounds.width - 8)),
      top: Math.max(8, Math.min(y, innerHeight - bounds.height - 8)),
    });
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [x, y]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) onClose();
    };
    const close = () => onClose();
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
      if (returnFocus.isConnected && (menu.current?.contains(document.activeElement) || document.activeElement === document.body)) returnFocus.focus();
    };
  }, [onClose, returnFocus]);

  const actions = [
    { label: "Mark as read", icon: MailOpen, changes: { unread: false } },
    { label: "Mark as unread", icon: Mail, changes: { unread: true } },
    { label: "Archive", icon: Archive, changes: { folder: "archive" } },
    { label: "Move to spam", icon: Shield, changes: { folder: "spam" } },
    { label: "Move to trash", icon: Trash2, changes: { folder: "trash" } },
  ];
  return createPortal(<div className="message-context-menu" role="menu" aria-label="Message actions" ref={menu}
    style={position} onContextMenu={(event) => event.preventDefault()} onKeyDown={(event) => {
      const buttons = [...menu.current!.querySelectorAll<HTMLButtonElement>("button")];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "Escape" || event.key === "Tab") {
        if (event.key === "Escape") event.preventDefault();
        onClose();
      } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
          (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus();
      }
    }}>
    <span className="context-menu-caption">{count} selected message{count === 1 ? "" : "s"}</span>
    {actions.map((action) => <button key={action.label} role="menuitem" onClick={() => onAction(action.changes)}>
      <action.icon size={15} />{action.label}
    </button>)}
  </div>, document.body);
}
