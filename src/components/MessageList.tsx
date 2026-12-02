import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Cloud, FileText, Inbox, LoaderCircle, Mail, MailOpen, MoreHorizontal, RefreshCw, Search, Shield, Trash2 } from "lucide-react";
import type { Draft, MailSummary, MessageUpdate } from "../types";
import { dateLabel, initials, statusLabel } from "../mailbox";
import MessageContextMenu from "./MessageContextMenu";

type MessageListProps = {
  title: string;
  folder: string;
  mailbox: string;
  domain: string;
  query: string;
  debouncedQuery: string;
  viewingDrafts: boolean;
  messages: MailSummary[];
  drafts: Draft[];
  selectedId: string;
  loading: boolean;
  error: string;
  offset: number;
  hasMore: boolean;
  onSelectMessage(id: string): void;
  onExpandMessage(id: string): void;
  onOpenDraft(draft: Draft): void;
  onPatch(message: MailSummary, update: Record<string, unknown>): void;
  onBulkPatch(ids: string[], changes: MessageUpdate): Promise<boolean>;
  onResetFilters(): void;
  onRefresh(): void;
  onCompose(): void;
  onPrevious(): void;
  onNext(): void;
};

export default function MessageList({
  title, folder, mailbox, domain, query, debouncedQuery, viewingDrafts, messages, drafts, selectedId,
  loading, error, offset, hasMore, onSelectMessage, onOpenDraft, onPatch, onResetFilters,
  onRefresh, onCompose, onPrevious, onNext, onBulkPatch, onExpandMessage,
}: MessageListProps) {
  const [checked, setChecked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [context, setContext] = useState<{ x: number; y: number; ids: string[]; anchor: HTMLElement }>();
  const allCheckbox = useRef<HTMLInputElement>(null);
  const actionPending = useRef(false);
  const selectionTimer = useRef<number | undefined>(undefined);
  const closeMenu = useCallback(() => setContext(undefined), []);
  const selectedIds = messages.filter((message) => checked.includes(message.id)).map((message) => message.id);
  const allChecked = messages.length > 0 && selectedIds.length === messages.length;

  useEffect(() => {
    window.clearTimeout(selectionTimer.current);
    setChecked([]);
    setContext(undefined);
  }, [folder, mailbox, domain, debouncedQuery, offset]);
  useEffect(() => () => window.clearTimeout(selectionTimer.current), []);
  useEffect(() => {
    setChecked((value) => {
      const next = value.filter((id) => messages.some((message) => message.id === id));
      return next.length === value.length ? value : next;
    });
    setContext(undefined);
  }, [messages]);
  useEffect(() => {
    if (allCheckbox.current) allCheckbox.current.indeterminate = selectedIds.length > 0 && !allChecked;
  }, [selectedIds.length, allChecked]);

  async function act(ids: string[], changes: MessageUpdate) {
    if (actionPending.current) return;
    actionPending.current = true;
    window.clearTimeout(selectionTimer.current);
    setBusy(true);
    setContext(undefined);
    try {
      if (await onBulkPatch(ids, changes)) setChecked((value) => value.filter((id) => !ids.includes(id)));
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }

  function openMenu(message: MailSummary, anchor: HTMLElement, x: number, y: number) {
    if (actionPending.current) return;
    window.clearTimeout(selectionTimer.current);
    const ids = selectedIds.includes(message.id) ? selectedIds : [message.id];
    if (!selectedIds.includes(message.id)) setChecked([message.id]);
    setContext({ x, y, ids, anchor });
  }

  return <section className="message-list" aria-label={title}>
    <div className="list-toolbar">
      <div className="list-caption">
        {!viewingDrafts && messages.length > 0 ? <input type="checkbox" ref={allCheckbox}
          aria-label="Select all messages on this page" disabled={busy || loading} checked={allChecked}
          onChange={() => setChecked(allChecked ? [] : messages.map((message) => message.id))} /> : <span className="list-indicator" />}
        {viewingDrafts ? "Saved drafts" : debouncedQuery ? "Matching messages" : "Messages"}
      </div>
      <div className="toolbar-actions">
        {(domain || mailbox || query || offset > 0) && <button className="quiet-button" onClick={onResetFilters}>Reset filters</button>}
        {loading && <LoaderCircle size={14} className="spin" />}
        <button className="icon-button" onClick={onRefresh} aria-label="Refresh mailbox"><RefreshCw size={16} /></button>
      </div>
    </div>
    {!viewingDrafts && selectedIds.length > 0 && <div className="bulk-toolbar" role="toolbar" aria-label="Selected message actions" aria-busy={busy}>
      <span aria-live="polite">{selectedIds.length} selected</span>
      <button className="quiet-button" disabled={busy} onClick={() => void act(selectedIds, { unread: false })}><MailOpen size={15} />Mark as read</button>
      <button className="quiet-button" disabled={busy} onClick={() => void act(selectedIds, { unread: true })}><Mail size={15} />Mark as unread</button>
      <button className="quiet-button" disabled={busy} onClick={() => void act(selectedIds, { folder: "spam" })}><Shield size={15} />Move to spam</button>
      <button className="quiet-button" disabled={busy} onClick={() => void act(selectedIds, { folder: "trash" })}><Trash2 size={15} />Move to trash</button>
      <button className="quiet-button" disabled={busy} onClick={() => setChecked([])}>Clear selection</button>
    </div>}
    <div className="list-scroll">
      {viewingDrafts ? drafts.map((draft) => <button className="message-row" key={draft.id} onClick={() => onOpenDraft(draft)}>
        <span className="avatar draft-avatar"><FileText size={18} /></span>
        <span className="message-preview">
          <span className="message-sender"><span className="draft-tag">Draft</span>{draft.to.join(", ") || "No recipients"}</span>
          <strong>{draft.subject || "(No subject)"}</strong><span>{draft.text.slice(0, 100) || "(Empty draft)"}</span>
        </span>
        <time>{dateLabel(draft.updatedAt || Date.now())}</time>
      </button>) : messages.map((message) => <div className={`message-row mail-message-row ${message.unread ? "unread" : ""} ${selectedId === message.id ? "selected" : ""} ${checked.includes(message.id) ? "checked" : ""}`} key={message.id}
        onContextMenu={(event) => {
          event.preventDefault();
          const anchor = event.currentTarget.querySelector<HTMLButtonElement>(".message-select")!;
          openMenu(message, anchor, event.clientX, event.clientY);
        }}>
        <input className="message-checkbox" type="checkbox" aria-label={`Select ${message.subject}`} disabled={busy}
          checked={checked.includes(message.id)} onChange={(event) => setChecked((value) => event.target.checked ? [...value, message.id] : value.filter((id) => id !== message.id))} />
        <button className="message-select" disabled={busy} aria-label={`Open ${message.subject}`}
          onClick={(event) => {
            window.clearTimeout(selectionTimer.current);
            // Do not move/shrink the clicked row between the two pointer
            // clicks. Keyboard activation is immediate; double-click expands.
            if (event.detail > 1) onExpandMessage(message.id);
            else if (event.detail === 0) onSelectMessage(message.id);
            else selectionTimer.current = window.setTimeout(() => onSelectMessage(message.id), 300);
          }}
          onDoubleClick={() => { window.clearTimeout(selectionTimer.current); onExpandMessage(message.id); }}
          onKeyDown={(event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              const rect = event.currentTarget.getBoundingClientRect();
              openMenu(message, event.currentTarget, rect.left + 16, rect.top + 16);
            }
          }}>
          <span className={`avatar avatar-${message.from_address.length % 4}`}>
            {initials(message.direction === "outbound" ? message.to[0] || message.from_address : message.from_name || message.from_address)}
          </span>
          <span className="message-preview">
            <span className="message-sender">
              {message.direction === "outbound" ? `To: ${message.to.join(", ") || message.cc.join(", ") || "Bcc recipients"}` : message.from_name || message.from_address}
              {!!message.unread && <span className="unread-dot" />}
            </span>
            <strong>{message.subject || "(No subject)"}</strong><span>{message.snippet || "Message is being processed…"}</span>
            {message.direction === "outbound" && <span className={`delivery-status ${message.status.includes("failed") || message.status.includes("unknown") ? "warning-text" : ""}`}>
              {statusLabel(message.status)}
            </span>}
          </span>
        </button>
        <div className="message-meta">
          <time>{dateLabel(message.received_at)}</time>
          <button className={`icon-button star-button ${message.starred ? "is-starred" : ""}`}
            disabled={busy}
            aria-label={message.starred ? "Unstar message" : "Star message"}
            onClick={() => onPatch(message, { starred: !message.starred })}>
            <span aria-hidden="true">★</span>
          </button>
          <button className="icon-button message-more" aria-label={`More actions for ${message.subject}`} aria-haspopup="menu" disabled={busy}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              openMenu(message, event.currentTarget, rect.right, rect.bottom);
            }}><MoreHorizontal size={17} /></button>
        </div>
      </div>)}
      {!loading && error && (viewingDrafts ? drafts.length === 0 : messages.length === 0) &&
        <div className="empty-state"><span className="empty-icon"><Cloud size={30} /></span><h2>Could not load messages</h2>
          <p>Check your connection and try again. If you were sending mail, check Sent before retrying the send.</p>
          <button className="secondary-button" onClick={onRefresh}><RefreshCw size={15} />Try again</button>
        </div>}
      {!loading && !error && (viewingDrafts ? drafts.length === 0 : messages.length === 0) &&
        <div className="empty-state">
          <span className="empty-icon">{debouncedQuery ? <Search size={30} /> : viewingDrafts ? <FileText size={30} /> : <Inbox size={32} />}</span>
          <h2>{debouncedQuery ? "No matching messages" : viewingDrafts ? "No drafts" : "No messages"}</h2>
          <p>{debouncedQuery ? "Try a sender, subject, or word from the message text." : viewingDrafts ? "Saved drafts will appear here." : mailbox ? "No messages for this address in this view. Select All addresses or reset the filters." : folder === "inbox" ? "New mail appears here after processing. Existing mail from other providers is not imported automatically." : "There are no messages in this folder."}</p>
          {folder === "inbox" && !debouncedQuery && <button className="quiet-button" onClick={onCompose}>New message <ArrowRight size={15} /></button>}
        </div>}
    </div>
    <footer className="list-footer">
      <span>{viewingDrafts ? `${drafts.length} drafts` : `${messages.length ? offset + 1 : 0}–${offset + messages.length} messages`}</span>
      <span className="pagination">
        {offset > 0 && <button className="icon-button" aria-label="Previous page" onClick={onPrevious}><ArrowLeft size={15} /></button>}
        {hasMore && !viewingDrafts && <button className="icon-button" aria-label="Next page" onClick={onNext}><ArrowRight size={15} /></button>}
      </span>
      <span><Cloud size={13} />Cloudflare</span>
    </footer>
    {context && <MessageContextMenu x={context.x} y={context.y} count={context.ids.length} returnFocus={context.anchor}
      onClose={closeMenu} onAction={(changes) => void act(context.ids, changes)} />}
  </section>;
}
