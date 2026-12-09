import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { api } from '../api/client';
import { useResource } from '../api/resource';
import { liveFlows } from '../flows/visible';
import { HOSTED } from '../hosted/auth';
import { focusOnMount } from '../ui-kit/focus';
import { Icon, type IconName } from '../ui-kit/Icon';
import { Link, useRouter } from './router';
import './command-menu.css';

type Destination = { to: string; name: string; icon: IconName };
const PAGES: Destination[] = [
  { to: '/', name: 'Flows', icon: 'flows' },
  { to: '/inbox', name: 'Needs you', icon: 'inbox' },
  { to: '/runs', name: 'Runs and results', icon: 'runs' },
  ...(HOSTED
    ? [
        { to: '/apps', name: 'Apps', icon: 'console' as const },
        { to: '/apps/writers-block', name: 'Writers Block', icon: 'pencil' as const },
      ]
    : []),
  { to: '/office', name: 'The office', icon: 'sparkles' },
  { to: '/office?view=team', name: 'Your team', icon: 'sparkles' },
  { to: '/hood', name: 'Under the hood', icon: 'logs' },
  { to: '/site', name: 'Your site', icon: 'external' },
  { to: '/projects', name: 'Projects', icon: 'file' },
  { to: '/spend', name: 'Spend', icon: 'spend' },
  { to: '/setup', name: 'Get started', icon: 'done' },
  { to: '/settings', name: 'Settings', icon: 'settings' },
];

/** Search existing destinations and the account's flows without sending page text to a model. */
export function CommandMenu({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fieldId = useId();
  const [query, setQuery] = useState('');
  const { go } = useRouter();
  const flows = useResource('command:flows', () => api.supervisor(), ['runs', 'cards']);
  const destinations = [
    ...PAGES,
    ...liveFlows(flows.data?.flows ?? []).map((flow) => ({
      to: `/flows/${encodeURIComponent(flow.key)}`,
      name: flow.name,
      icon: 'flow' as const,
    })),
  ].filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    const modal = dialog.current!;
    const previous = document.activeElement;
    modal.showModal();
    focusOnMount(modal.querySelector<HTMLInputElement>('input'));
    return () => {
      modal.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' && destinations[0]) {
      event.preventDefault();
      onClose();
      go(destinations[0].to);
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      dialog.current?.querySelector<HTMLAnchorElement>('.command-result')?.focus();
    }
  }

  return (
    <dialog
      ref={dialog}
      className="command-dialog"
      aria-label="Search FlowWeb"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
        }
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        )
          onClose();
      }}
    >
      <div className="command-search">
        <Icon name="search" size={20} />
        <label className="visually-hidden" htmlFor={fieldId}>
          Find a page or flow
        </label>
        <input
          id={fieldId}
          type="search"
          placeholder="Find a page or flow"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKey}
        />
        <button type="button" className="icon-btn" aria-label="Close search" onClick={onClose}>
          <Icon name="x" size={18} />
        </button>
      </div>
      <ul className="command-results" aria-label="Pages and flows">
        {destinations.map((item) => (
          <li key={item.to}>
            <Link to={item.to} className="command-result" onClick={onClose}>
              <Icon name={item.icon} size={18} />
              {item.name}
              <Icon name="arrow-right" size={15} />
            </Link>
          </li>
        ))}
      </ul>
      {!destinations.length && (
        <p className="command-empty" role="status">
          No matching pages or flows.
        </p>
      )}
      <p className="command-hint small muted">
        Enter opens the first match. Tab moves through results. Esc closes.
      </p>
    </dialog>
  );
}
