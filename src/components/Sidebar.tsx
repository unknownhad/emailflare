import { Globe, LogOut, Mail, PenLine, Shield, ShieldCheck } from "lucide-react";
import type { Session } from "../types";
import { folders, initials } from "../mailbox";
import ServiceNavigation from "./ServiceNavigation";

type SidebarProps = {
  session: Session;
  folder: string;
  searching: boolean;
  counts: Record<string, number>;
  mobileMenu: boolean;
  domain: string;
  domains: string[];
  onNavigate(id: string): void;
  onCompose(): void;
  onSpamRules(): void;
  onDomainChange(value: string): void;
};

export default function Sidebar({ session, folder, searching, counts, mobileMenu, domain, domains, onNavigate, onCompose, onSpamRules, onDomainChange }: SidebarProps) {
  return <aside className={`sidebar ${mobileMenu ? "mobile-visible" : ""}`}>
    <a className="brand" href="/" aria-label="Flaremail inbox">
      <span className="brand-mark"><Mail size={23} /></span>
      <span>flare<span className="brand-light">mail</span><small>WEBMAIL ON CLOUDFLARE</small></span>
    </a>
    <button className="primary-button compose-button" onClick={onCompose}>
      <PenLine size={18} />Compose<span className="compose-plus">+</span>
    </button>
    <ServiceNavigation />
    <section className="domain-navigation" aria-label="Configured mail domains">
      <span className="section-label">DOMAINS</span>
      <nav aria-label="Mail domains">
        <button className={`nav-item ${domain === "" ? "active" : ""}`} aria-pressed={domain === ""} onClick={() => onDomainChange("")}>
          <Globe size={17} /><span>All domains</span>
        </button>
        {domains.map((name) => <button key={name} className={`nav-item ${domain === name ? "active" : ""}`}
          aria-label={`Filter domain ${name}`} aria-pressed={domain === name} title={name} onClick={() => onDomainChange(name)}>
          <Globe size={17} /><span className="domain-name">{name}</span>
        </button>)}
      </nav>
    </section>
    <span className="section-label">MAIL</span>
    <nav aria-label="Mailbox folders">
      {folders.map((item) => <button key={item.id}
        className={`nav-item ${folder === item.id && !searching ? "active" : ""}`}
        onClick={() => onNavigate(item.id)}>
        <item.icon size={18} /><span>{item.label}</span>
        {!!counts[item.id] && <span className="nav-count">{counts[item.id]}</span>}
      </button>)}
    </nav>
    <button className="nav-item spam-rules-button" onClick={onSpamRules}>
      <Shield size={18} /><span>Spam rules</span>
    </button>
    <div className="sidebar-bottom">
      <div className="privacy-note">
        <span className="privacy-icon"><ShieldCheck size={19} /></span>
        <div><strong>Owner-only access</strong><p>Signed in through<br />Cloudflare Access.</p></div>
      </div>
      <div className="account">
        <span className="avatar owner-avatar">{initials(session.owner)}</span>
        <div><strong>Signed in as</strong><small>{session.owner}</small></div>
        <a className="icon-button" href="/cdn-cgi/access/logout" aria-label="Sign out"><LogOut size={16} /></a>
      </div>
    </div>
  </aside>;
}
