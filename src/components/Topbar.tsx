import { ChevronDown, LockKeyhole, Menu, Search, X } from "lucide-react";
import ThemeControl from "./ThemeControl";

type TopbarProps = {
  domain: string;
  domains: string[];
  query: string;
  searchRef: React.RefObject<HTMLInputElement | null>;
  onQueryChange(value: string): void;
  onOpenNavigation(): void;
  onDomainChange(value: string): void;
};

export default function Topbar({ domain, domains, query, searchRef, onQueryChange, onOpenNavigation, onDomainChange }: TopbarProps) {
  return <header className="topbar">
    <button className="icon-button mobile-menu-button" aria-label="Open navigation" onClick={onOpenNavigation}>
      <Menu size={21} />
    </button>
    <label className="domain-label"><span className="domain-dot" />
      <select aria-label="Filter mail domain" value={domain} onChange={(event) => onDomainChange(event.target.value)}>
        <option value="">All domains</option>
        {domains.map((name) => <option key={name} value={name}>{name}</option>)}
      </select><ChevronDown size={13} />
    </label>
    <div className="search-box">
      <Search size={17} />
      <input ref={searchRef} value={query} onChange={(event) => onQueryChange(event.target.value)}
        placeholder="Search your mail" aria-label="Search your mail" />
      {query
        ? <button className="icon-button" aria-label="Clear search" onClick={() => onQueryChange("")}><X size={15} /></button>
        : <kbd>Ctrl K</kbd>}
    </div>
    <ThemeControl />
    <span className="private-badge"><LockKeyhole size={13} />Private mailbox</span>
  </header>;
}
