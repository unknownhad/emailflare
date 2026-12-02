import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, LockKeyhole, Mail, ShieldCheck, X } from "lucide-react";
import { api, jsonRequest } from "./api";
import Compose from "./Compose";
import MessageReader from "./components/MessageReader";
import MessageList from "./components/MessageList";
import SpamRules from "./components/SpamRules";
import Sidebar from "./components/Sidebar";
import Topbar from "./components/Topbar";
import { folders } from "./mailbox";
import type { Draft, FullMessage, MailSummary, MessageUpdate, Session } from "./types";

export default function App() {
  const [session, setSession] = useState<Session>();
  const [sessionError, setSessionError] = useState("");
  const [folder, setFolder] = useState("inbox");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [mailbox, setMailbox] = useState("");
  const [domain, setDomain] = useState("");
  const [messages, setMessages] = useState<MailSummary[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [selected, setSelected] = useState<FullMessage>();
  const [selectedId, setSelectedId] = useState("");
  const [readerExpanded, setReaderExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [composer, setComposer] = useState<{ draft?: Draft }>();
  const [spamRulesOpen, setSpamRulesOpen] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const messagesRef = useRef<MailSummary[]>([]);
  const listScope = useRef("");
  const searchRef = useRef<HTMLInputElement>(null);

  function markSummaryRead(id: string, messageFolder: string) {
    const current = messagesRef.current;
    const item = current.find((entry) => entry.id === id);
    if (!item?.unread) return;
    const next = current.map((entry) => entry.id === id ? { ...entry, unread: 0 } : entry);
    messagesRef.current = next;
    setMessages(next);
    if (messageFolder === "inbox") {
      setCounts((value) => ({ ...value, inbox: Math.max(0, (value.inbox || 0) - 1) }));
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    api<Session>("/api/session", { signal: controller.signal }).then((value) => {
      if (controller.signal.aborted) return;
      setSession((previous) => JSON.stringify(previous) === JSON.stringify(value) ? previous : value);
      setSessionError("");
    }).catch((err) => {
      if (!controller.signal.aborted) setSessionError(err.message);
    });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query);
      setOffset(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const refreshVisible = () => {
      if (!document.hidden) setRefresh((value) => value + 1);
    };
    const timer = window.setInterval(refreshVisible, 10000);
    window.addEventListener("focus", refreshVisible);
    window.addEventListener("online", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshVisible);
      window.removeEventListener("online", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 6000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const { signal } = controller;
    const params = new URLSearchParams({ folder: debouncedQuery ? "all" : folder, offset: String(offset) });
    const scope = new URLSearchParams();
    if (domain) { params.set("domain", domain); scope.set("domain", domain); }
    if (debouncedQuery) params.set("q", debouncedQuery);
    if (mailbox) { params.set("mailbox", mailbox); scope.set("mailbox", mailbox); }
    if (listScope.current !== params.toString()) {
      listScope.current = params.toString();
      messagesRef.current = [];
      setMessages([]);
      setDrafts([]);
      setCounts({});
      setHasMore(false);
    }
    const load = folder === "drafts" && !debouncedQuery
      ? api<{ drafts: Draft[] }>(`/api/drafts?${scope}`, { signal }).then((value) => {
        if (!signal.aborted) setDrafts(value.drafts);
      })
      : api<{ messages: MailSummary[]; hasMore: boolean }>(`/api/messages?${params}`, { signal }).then((value) => {
        if (!Array.isArray(value.messages)) throw new Error("The mailbox returned an invalid message list. Reload to reconnect.");
        if (!signal.aborted) {
          messagesRef.current = value.messages;
          setMessages(value.messages);
          setHasMore(value.hasMore);
        }
      });
    load.catch((err) => {
      if (!signal.aborted) setError(err.message);
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    api<{ folders: { folder: string; total: number; unread: number }[]; drafts: number }>(`/api/stats?${scope}`, { signal })
      .then((value) => {
        if (signal.aborted) return;
        const next: Record<string, number> = { drafts: value.drafts };
        for (const entry of value.folders) next[entry.folder] = entry.folder === "inbox" ? entry.unread : entry.total;
        setCounts(next);
      }).catch(() => undefined);
    return () => controller.abort();
  }, [session, folder, debouncedQuery, mailbox, domain, refresh, offset]);

  useEffect(() => {
    if (!selectedId) {
      setSelected(undefined);
      return;
    }
    const controller = new AbortController();
    setReading(true);
    setSelected((current) => current?.id === selectedId ? current : undefined);
    api<FullMessage>(`/api/messages/${selectedId}/open`, { ...jsonRequest("POST", {}), signal: controller.signal }).then((message) => {
      if (controller.signal.aborted) return;
      setSelected(message);
      // The open action marks the message read before returning it. Update
      // the visible list from that authoritative response as well.
      if (!message.unread) markSummaryRead(message.id, message.folder);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err.message);
    }).finally(() => {
      if (!controller.signal.aborted) setReading(false);
    });
    return () => controller.abort();
  }, [selectedId, refresh]);

  const patch = useCallback(async (message: MailSummary, update: Record<string, unknown>) => {
    try {
      await api(`/api/messages/${message.id}`, jsonRequest("PATCH", update));
      if (update.folder || update.unread === true) {
        setSelectedId("");
        setToast(update.folder ? `Moved to ${update.folder}.` : "Marked as unread.");
      } else {
        setSelected((value) => value?.id === message.id
          ? { ...value, ...update, starred: update.starred === undefined ? value.starred : Number(update.starred) } as FullMessage
          : value);
      }
      setRefresh((value) => value + 1);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  async function bulkPatch(ids: string[], changes: MessageUpdate) {
    setError("");
    try {
      await api("/api/messages/bulk", jsonRequest("POST", { ids, changes }));
      if (ids.includes(selectedId)) {
        if (changes.folder || changes.unread === true) setSelectedId("");
        else setSelected((value) => value && {
          ...value,
          unread: changes.unread === undefined ? value.unread : Number(changes.unread),
        });
      }
      const action = changes.folder ? `Moved to ${changes.folder}` : changes.unread ? "Marked unread" : "Marked read";
      setToast(`${action}: ${ids.length} message${ids.length === 1 ? "" : "s"}.${changes.folder === "trash" ? " Originals are retained." : ""}`);
      setRefresh((value) => value + 1);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  }

  function navigate(id: string) {
    setFolder(id);
    setOffset(0);
    setSelectedId("");
    setReaderExpanded(false);
    setQuery("");
    setMobileMenu(false);
  }

  function changeDomain(value: string) {
    setDomain(value);
    setMailbox("");
    setOffset(0);
    setSelectedId("");
    setReaderExpanded(false);
    setMobileMenu(false);
  }

  function reply(message: FullMessage) {
    const sender = session!.addresses.includes(message.mailbox) ? message.mailbox : session!.addresses[0];
    const quote = (message.body.text || "").slice(0, 50000).split("\n").map((line) => `> ${line}`).join("\n");
    setComposer({ draft: {
      id: crypto.randomUUID(),
      from: sender,
      to: [message.direction === "outbound" ? message.to[0] || message.cc[0] || message.bcc?.[0] || message.from_address : message.reply_to || message.from_address],
      cc: [],
      bcc: [],
      subject: (/^re:/i.test(message.subject) ? message.subject : `Re: ${message.subject}`).slice(0, 998),
      text: `\n\nOn ${new Date(message.received_at).toLocaleString()}, ${message.from_address} wrote:\n${quote}`,
      ...(message.message_id && { inReplyTo: message.message_id, references: `${message.references_header || ""} ${message.message_id}`.trim().slice(-2000) }),
    } });
  }

  if (!session) return <main className="gate-screen"><div className="gate-card">
    <div className="brand-mark"><Mail size={30} /></div><h1>Flaremail</h1>
    {sessionError
      ? <><p>{sessionError}</p><button className="primary-button" onClick={() => window.location.reload()}>Reload & sign in</button></>
      : <><span className="spin" aria-hidden="true">Loading…</span><p>Loading mailbox…</p></>}
    <span className="gate-caption"><LockKeyhole size={13} /> Protected by Cloudflare Access</span>
  </div></main>;

  const domains = [...new Set(session.addresses.map((address) => address.split("@")[1]))].sort();
  const visibleAddresses = session.addresses.filter((address) => !domain || address.split("@")[1] === domain);
  const title = debouncedQuery ? "Search results" : folders.find((item) => item.id === folder)?.label || "Inbox";
  const viewingDrafts = folder === "drafts" && !debouncedQuery;
  const openComposer = () => {
    setComposer({});
    setMobileMenu(false);
  };

  return <div className={`app ${selectedId ? "message-open" : ""}`}>
    <Sidebar session={session} folder={folder} searching={!!debouncedQuery} counts={counts} mobileMenu={mobileMenu} domain={domain} domains={domains}
      onDomainChange={changeDomain} onNavigate={navigate} onCompose={openComposer} onSpamRules={() => { setSpamRulesOpen(true); setMobileMenu(false); }} />
    {mobileMenu && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setMobileMenu(false)} />}
    <main className="workspace">
      <Topbar domain={domain} domains={domains} onDomainChange={changeDomain} query={query} searchRef={searchRef}
        onQueryChange={(value) => { setQuery(value); setSelectedId(""); setReaderExpanded(false); }}
        onOpenNavigation={() => setMobileMenu(true)} />
      <div className="workspace-heading">
        <div><h1>{title}</h1><p>{debouncedQuery ? `Messages matching “${debouncedQuery}”` : viewingDrafts ? "Drafts saved to your account." : folder === "inbox" ? "Incoming mail for your configured addresses." : "Messages in this folder."}</p></div>
        <label className="mailbox-filter"><Mail size={15} /><select aria-label="Filter mailbox address" value={mailbox}
          onChange={(event) => { setMailbox(event.target.value); setOffset(0); setSelectedId(""); setReaderExpanded(false); }}>
          {["", ...visibleAddresses].map((address) => <option value={address} key={address}>{address || "All addresses"}</option>)}
        </select><ChevronDown size={14} /></label>
      </div>
      {!session.sendingEnabled && <div className="setup-banner"><ShieldCheck size={17} /><span>Sending is disabled. Finish Cloudflare Email Sending setup and confirm permitted use to enable it.</span></div>}
      {sessionError && <div className="error-banner" role="alert"><span>{sessionError}</span><button className="quiet-button" onClick={() => window.location.reload()}>Reload & reconnect</button></div>}
      {error && <div className="error-banner" role="alert">{error}<button className="icon-button" aria-label="Dismiss error" onClick={() => setError("")}><X size={16} /></button></div>}
      <div className={`mail-layout ${selectedId ? "has-reader" : ""} ${selectedId && readerExpanded ? "reader-expanded" : ""}`}>
        <MessageList title={title} folder={folder} mailbox={mailbox} domain={domain} query={query} debouncedQuery={debouncedQuery}
          viewingDrafts={viewingDrafts} messages={messages} drafts={drafts} selectedId={selectedId}
          loading={loading} error={error} offset={offset} hasMore={hasMore}
          onSelectMessage={(id) => { setSelectedId(id); setReaderExpanded(false); }}
          onExpandMessage={(id) => { setSelectedId(id); setReaderExpanded(true); }}
          onOpenDraft={(draft) => setComposer({ draft })} onPatch={patch} onBulkPatch={bulkPatch}
          onResetFilters={() => { changeDomain(""); setQuery(""); setRefresh((value) => value + 1); }}
          onRefresh={() => setRefresh((value) => value + 1)} onCompose={openComposer}
          onPrevious={() => setOffset(Math.max(0, offset - 50))} onNext={() => setOffset(offset + 50)} />
        {selectedId && <MessageReader selected={selected} reading={reading} expanded={readerExpanded}
          onToggleExpanded={() => setReaderExpanded((value) => !value)}
          onClose={() => { setSelectedId(""); setReaderExpanded(false); }} onPatch={patch} onReply={reply} />}
      </div>
      <div className="workspace-footer"><span><LockKeyhole size={12} />Owner-only mailbox</span><span>Storage: D1 and R2</span></div>
    </main>
    {toast && <div className="toast" role="status"><Check size={17} />{toast}<button className="icon-button" aria-label="Dismiss notification" onClick={() => setToast("")}><X size={15} /></button></div>}
    {spamRulesOpen && <SpamRules onClose={() => setSpamRulesOpen(false)} onChanged={() => setRefresh((value) => value + 1)} />}
    {composer && <Compose initial={composer.draft} session={session} defaultFrom={mailbox || visibleAddresses[0]} onClose={() => setComposer(undefined)}
      onSent={(message) => { setComposer(undefined); setToast(message); setRefresh((value) => value + 1); }} />}
  </div>;
}
