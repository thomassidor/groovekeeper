// The frame of a page that is not the main window: opening, checking what was found, the import report, export.
// The same markup as the drawings in scripts/identity/screens.mjs; the styles are in components.css.
import { useEffect, useRef, type ReactNode } from 'react';
import { Icon, Num } from './components.tsx';
import { lockup } from './icons.ts';

/** The mark and the name side by side, as the top of a page has them. */
export function Lockup() {
  return <svg xmlns="http://www.w3.org/2000/svg" className="lockup" width={lockup.width} height={lockup.height} viewBox={lockup.viewBox} role="img" aria-label="Groovekeeper" dangerouslySetInnerHTML={{ __html: lockup.inner }} />;
}

/** What keeps the two ends of a row apart: what comes after it stands at the right, or at the bottom of a column. */
export function Space() {
  return <span className="w-sp" />;
}

export interface PageProps {
  /** How the body is laid out: two columns, the welcome's two, a column and a side, the report's three, the settings'. */
  kind?: 'welcome' | 'side' | 'report' | 'settings';
  /** After the lockup, in the bar at the top. */
  bar?: ReactNode;
  children: ReactNode;
  foot?: ReactNode;
  /** What the page's cross does. With it, Escape does the same. */
  onClose?: () => void;
}

const kinds = { welcome: 'is-welcome', side: 'has-side', report: 'is-report', settings: 'is-settings' } as const;

/** A whole page: the bar with the lockup, the body, and a foot with what goes on from here. */
export function Page({ kind, bar, children, foot, onClose }: PageProps) {
  // Escape closes the page, unless what has the focus took the key for itself. A list of choices that is open
  // closes on Escape: that press is the list's.
  const close = useRef(onClose);
  close.current = onClose;
  const closes = !!onClose;
  useEffect(() => {
    if (!closes) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest('select')) return;
      event.preventDefault();
      close.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closes]);
  return (
    <div className={`w-page ${kind ? kinds[kind] : ''}`}>
      <header className="w-bar">
        <Lockup />
        {bar}
      </header>
      <main className="w-body">{children}</main>
      {foot && <footer className="w-foot">{foot}</footer>}
    </div>
  );
}

export interface ReportLine {
  text: string;
  /** What more there is to say of it, in a smaller line. */
  more?: string;
}

/** One of the three lists of an import report: what was carried over, what was changed on the way, what was left out. */
export function ReportList({ kind, title, items }: { kind: 'kept' | 'changed' | 'out'; title: string; items: readonly ReportLine[] }) {
  return (
    <section className={kind === 'kept' ? 'w-rep' : kind === 'changed' ? 'w-rep is-warn' : 'w-rep is-off'}>
      <h2 className="w-h2">
        <Icon name={kind === 'kept' ? 'check' : kind === 'changed' ? 'triangle-alert' : 'x'} size={18} />
        {title}
        <Num>{String(items.length)}</Num>
      </h2>
      <ul>
        {items.map((item, i) => (
          <li key={i}>
            <span>{item.text}</span>
            {item.more && <p>{item.more}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
